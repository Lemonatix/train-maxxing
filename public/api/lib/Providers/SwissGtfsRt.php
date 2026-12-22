<?php
/**
 * Schweizer Echtzeit als eine Datei: GTFS-RT Trip Updates von
 * opentransportdata.swiss (eigener Token, 'gtfsrt_token' in config.local.php).
 * Quelle nennen: "opentransportdata.swiss".
 *
 * WOZU: Auf der Live-Karte kennt HAFAS (ÖBB) viele Schweizer S-Bahnen und
 * Regionalzüge nur nach Fahrplan (S 11 Winterthur, S 6 Zürich: "delay":
 * null). Der Feed hat jede Schweizer Fahrt mit Meldung, rund 17 000.
 *
 * ZUORDNUNG: HAFAS nennt bei S-Bahnen nur die Linie ("S 11"), nicht die
 * Zugnummer. Gemeinsam haben beide die Abfahrt am ersten Halt (jid
 * "#1T#1516#", Feed start_time "15:16:00") und den ersten Halt (jid
 * "#1S#8500207#", Feed Halt Nummer 1, "ch:1:sloid:207:…"). Ist der Zug
 * unterwegs, fehlen im Feed die passierten Halte - dann zählt der letzte
 * Halt (jid "#LS#8508100#").
 *
 * EINDEUTIG WIRD ES ERST MIT DER LINIE: Um 23:05 fahren die S 36 aus Waldshut
 * und die S 41 aus Winterthur los, beide nach Bülach. Die Linie steht im Feed
 * in der route_id ("91-36-j27-1"), die Zugnummer in der sjyid
 * ("ch:1:sjyid:100046:23995-001"), in der jid beides unter "#ZE#".
 *
 * FAIRER UMGANG: Die Datei ist rund 3 MB groß. Höchstens einmal je Minute
 * geholt; das Verzeichnis liegt im Cache, jede Kartenabfrage liest nur das.
 */
final class SwissGtfsRt
{
    private const FEED = 'https://api.opentransportdata.swiss/la/gtfs-rt?format=binary';

    private Http $http;
    private array $cfg;
    private ?Cache $cache;

    public function __construct(Http $http, array $cfg, ?Cache $cache = null)
    {
        $this->http  = $http;
        $this->cfg   = $cfg;
        $this->cache = $cache;
    }

    public function isConfigured(): bool
    {
        return trim((string) ($this->cfg['gtfsrt_token'] ?? '')) !== '';
    }

    /**
     * Verzeichnis: 'F' -> Fahrten [ausgefallen, [[Halt-Nr., Ankunft s,
     * Abfahrt s, '', entfällt], ...], Linie], dazu die Schlüssel (HHMM:
     * Abfahrt am ersten Halt) -> Platz in 'F'. -1: mehrere Fahrten passen.
     *   "N<Zugnummer>|HHMM", "L<UIC letzter Halt>|HHMM|<Linie>",
     *   "S<UIC erster Halt>|HHMM", "Z<UIC letzter Halt>|HHMM"
     * null: Feed nicht erreichbar.
     */
    public function index(): ?array
    {
        $cached = $this->cache?->get('chrt:index2', 60);
        if (is_array($cached)) {
            return $cached;
        }
        if (!$this->isConfigured()) {
            return null;
        }
        // Nicht jeder Kartenabruf soll es neu versuchen, wenn der Feed hängt.
        if ($this->cache?->get('chrt:fehler', 60) !== null) {
            return null;
        }
        $res = $this->http->request('GET', self::FEED, [
            'Authorization' => 'Bearer ' . trim((string) $this->cfg['gtfsrt_token']),
            'User-Agent'    => (string) ($this->cfg['user_agent'] ?? 'train-maxxing (Fahrplanwerkzeug)'),
            'Accept'        => 'application/octet-stream',
        ]);
        if (!$res['ok'] || ($res['body'] ?? '') === '') {
            $this->cache?->set('chrt:fehler', 1);
            return null;
        }
        try {
            $index = self::buildIndex((string) $res['body']);
        } catch (Throwable) {
            $this->cache?->set('chrt:fehler', 1);
            return null;
        }
        $this->cache?->set('chrt:index2', $index);
        return $index;
    }

    /** GTFS-RT der Schweiz -> Verzeichnis (siehe index()). */
    public static function buildIndex(string $bin): array
    {
        $index = ['F' => []];
        $merke = static function (string $k, int $i) use (&$index): void {
            $index[$k] = isset($index[$k]) ? -1 : $i;
        };
        foreach (GtfsRt::trips($bin) as $f) {
            $start = GtfsRt::minutes($f['start']);
            if ($start === null || $f['stops'] === []) {
                continue;
            }
            // Erster Halt nur, solange der Zug noch nicht los ist: danach
            // lässt der Feed die passierten Halte weg. Der letzte bleibt.
            $erster = $f['stops'][0][0] === 1 ? self::uic($f['stops'][0][3]) : null;
            $letzter = self::uic($f['stops'][count($f['stops']) - 1][3]);
            $halte = [];
            foreach ($f['stops'] as $s) {
                $halte[] = [$s[0], $s[1], $s[2], '', $s[4]];
            }
            $hhmm = sprintf('%02d%02d', intdiv($start, 60) % 24, $start % 60);
            // "91-…" ist die Bahn; Bus und Tram haben eigene Linien.
            $linie = preg_match('/^91-0*(\d{1,3})(?:-|$)/', (string) $f['route'], $m) ? $m[1] : '';
            $nummer = preg_match('/:sjyid:\d+:0*(\d{1,6})-\d+$/', (string) $f['extra'], $m) ? $m[1] : '';
            $i = count($index['F']);
            $index['F'][] = [$f['cancelled'], $halte, $linie];
            if ($nummer !== '' && ($linie !== '' || str_starts_with((string) $f['route'], '91-'))) {
                $merke('N' . $nummer . '|' . $hhmm, $i);
            }
            if ($erster !== null) {
                $merke('S' . $erster . '|' . $hhmm, $i);
            }
            if ($letzter !== null) {
                $merke('Z' . $letzter . '|' . $hhmm, $i);
                if ($linie !== '') {
                    $merke('L' . $letzter . '|' . $hhmm . '|' . $linie, $i);
                }
            }
        }
        return $index;
    }

    /**
     * Verspätung eines Zuges der Live-Karte in Minuten, aus seiner HAFAS-jid.
     * null: keine Meldung, Fahrt fällt aus oder jid ohne Start.
     */
    public static function liveDelay(array $index, string $jid, int $now): ?int
    {
        if (!preg_match('/#1S#(\d{7})#1T#(\d{3,4})#/', $jid, $m)) {
            return null;
        }
        $hhmm = str_pad($m[2], 4, '0', STR_PAD_LEFT);
        $ziel = preg_match('/#LS#(\d{7})#/', $jid, $z) ? $z[1] : '';
        $f = self::fahrt($index, $jid, $m[1], $ziel, $hhmm);
        if ($f === null || $f[0] || $f[1] === []) {
            return null;
        }
        return GtfsRt::delayAt($f[1], self::position($jid, $f[1], $now));
    }

    /** Die Fahrt im Verzeichnis: erst Zugnummer und Linie, dann Start oder Ziel allein. */
    private static function fahrt(array $index, string $jid, string $start, string $ziel, string $hhmm): ?array
    {
        // Bei S-Bahnen ist "#ZE#" die Linie, bei IR und IC die Zugnummer.
        $ze = preg_match('/#ZE#0*(\d{1,6})#/', $jid, $z) ? $z[1] : '';
        $hole = static fn(string $k): ?array => $index['F'][$index[$k] ?? -1] ?? null;
        $f = $ze === '' ? null
            : (strlen($ze) > 2 || preg_match('/#CA#(EC|ECE|IC|ICE|RJX?|TGV|NJ|EN)#/i', $jid) ? $hole('N' . $ze . '|' . $hhmm) : null)
                ?? $hole('L' . $ziel . '|' . $hhmm . '|' . $ze);
        if ($f !== null) {
            return $f;
        }
        $f = $hole('S' . $start . '|' . $hhmm) ?? $hole('Z' . $ziel . '|' . $hhmm);
        // Dieselbe Minute, dasselbe Ziel, aber eine andere Linie: nicht dieser Zug.
        return $f !== null && strlen($ze) <= 2 && $ze !== '' && $f[2] !== '' && $f[2] !== $ze ? null : $f;
    }

    /** Halt-Nummer, an der die Fahrt gerade ist (siehe GtfsRt::position). */
    public static function position(string $jid, array $halte, int $now): float
    {
        $letzter = max(array_column($halte, 0));
        $ab = preg_match('/#FT#(\d{3,4})#/', $jid, $a) ? GtfsRt::minutes(str_pad($a[1], 4, '0', STR_PAD_LEFT)) : null;
        $an = preg_match('/#TT#(\d{3,6})#/', $jid, $z) ? GtfsRt::minutes(substr(str_pad($z[1], 4, '0', STR_PAD_LEFT), -4)) : null;
        if ($ab === null || $an === null) {
            return 1.0;
        }
        $jetzt = (int) (new DateTimeImmutable('@' . $now))->setTimezone(new DateTimeZone('Europe/Zurich'))->format('G') * 60
            + (int) (new DateTimeImmutable('@' . $now))->setTimezone(new DateTimeZone('Europe/Zurich'))->format('i');
        return GtfsRt::position($ab, $an, $jetzt, 1, $letzter);
    }

    /** "ch:1:sloid:207:1:1" -> "8500207" (Dienststellen-Nummer -> UIC). */
    public static function uic(string $stopId): ?string
    {
        if (preg_match('/^ch:1:sloid:(\d{1,5})(?::|$)/', $stopId, $m)) {
            return '85' . str_pad($m[1], 5, '0', STR_PAD_LEFT);
        }
        // Ältere Form "8503000:0:7"
        return preg_match('/^(85\d{5})\b/', $stopId, $m) ? $m[1] : null;
    }
}
