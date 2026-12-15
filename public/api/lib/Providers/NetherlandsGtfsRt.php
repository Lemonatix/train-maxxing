<?php
/**
 * Niederländische Zug-Echtzeit als eine Datei: GTFS-RT "trainUpdates" von
 * OVapi (gtfs.ovapi.nl, offene NDOV-Daten, ohne Schlüssel). Quelle nennen:
 * "OVapi".
 *
 * WOZU: Auf der Live-Karte kennt HAFAS die niederländischen Züge nur nach
 * Fahrplan. Die NS-Schnittstelle (NetherlandsNs) gibt die Verspätung je Zug
 * und war deshalb auf vier Abfragen je Kartenabruf gedeckelt - von 91
 * Zügen um Utrecht hatten 4 eine Farbe, der Rest blieb grau, bis man ihn
 * antippte. Der Feed hat alle Züge des Landes (NS, Arriva, Keolis …) in
 * einer Datei.
 *
 * ZUORDNUNG über die Zugnummer: OVapi schreibt sie in eine eigene
 * Erweiterung des TripDescriptor ("IFF:IC:3256", GtfsRt 'rtid'), dazu den
 * Betriebstag. HAFAS nennt dieselbe Nummer (trainNumber) und den Starttag
 * in der jid ("#DA#151226#").
 *
 * FAIRER UMGANG: rund 2 MB, höchstens einmal je Minute geholt; jede
 * Kartenabfrage liest nur das Verzeichnis aus dem Cache.
 */
final class NetherlandsGtfsRt
{
    private const FEED = 'https://gtfs.ovapi.nl/nl/trainUpdates.pb';

    private Http $http;
    private array $cfg;
    private ?Cache $cache;

    public function __construct(Http $http, array $cfg = [], ?Cache $cache = null)
    {
        $this->http  = $http;
        $this->cfg   = $cfg;
        $this->cache = $cache;
    }

    public function isEnabled(): bool
    {
        return ($this->cfg['enabled'] ?? true) !== false;
    }

    /**
     * Verzeichnis "Zugnummer|JJJJMMTT" -> [ausgefallen, [[Halt-Nr., Ankunft s, Abfahrt s, '', entfällt], ...]].
     * null: Feed nicht erreichbar.
     */
    public function index(): ?array
    {
        $cached = $this->cache?->get('nlrt:index', 60);
        if (is_array($cached)) {
            return $cached;
        }
        if (!$this->isEnabled() || $this->cache?->get('nlrt:fehler', 60) !== null) {
            return null;
        }
        $res = $this->http->request('GET', (string) ($this->cfg['feed'] ?? self::FEED), [
            'User-Agent' => (string) ($this->cfg['user_agent'] ?? 'train-maxxing (Fahrplanwerkzeug)'),
            'Accept'     => 'application/octet-stream',
        ]);
        if (!$res['ok'] || ($res['body'] ?? '') === '') {
            $this->cache?->set('nlrt:fehler', 1);
            return null;
        }
        try {
            $index = self::buildIndex((string) $res['body']);
        } catch (Throwable) {
            $this->cache?->set('nlrt:fehler', 1);
            return null;
        }
        $this->cache?->set('nlrt:index', $index);
        return $index;
    }

    /**
     * GTFS-RT von OVapi -> Verzeichnis (siehe index()). Die Halte bekommen
     * ihre Reihenfolge als Nummer: OVapi lässt stop_sequence weg, und auch
     * Durchfahrten stehen drin (als entfallen markiert).
     */
    public static function buildIndex(string $bin): array
    {
        $index = [];
        foreach (GtfsRt::trips($bin) as $f) {
            if (!preg_match('/^IFF:[^:]*:(\d{1,6})$/', (string) ($f['rtid'] ?? ''), $m)
                || !preg_match('/^\d{8}$/', (string) $f['date']) || $f['stops'] === []) {
                continue;
            }
            $halte = [];
            foreach (array_values($f['stops']) as $n => $s) {
                $halte[] = [$n + 1, $s[1], $s[2], '', $s[4]];
            }
            $index[$m[1] . '|' . $f['date']] = [$f['cancelled'], $halte];
        }
        return $index;
    }

    /**
     * Verspätung eines Zuges der Live-Karte in Minuten.
     * null: keine Meldung, Fahrt fällt aus oder kein Starttag in der jid.
     */
    public static function liveDelay(array $index, string $number, string $jid, int $now): ?int
    {
        if (!preg_match('/#DA#(\d{5,6})#/', $jid, $d)) {
            return null;
        }
        $tag = str_pad($d[1], 6, '0', STR_PAD_LEFT);   // ddmmyy
        $datum = '20' . substr($tag, 4, 2) . substr($tag, 2, 2) . substr($tag, 0, 2);
        $f = $index[ltrim($number, '0') . '|' . $datum] ?? $index[$number . '|' . $datum] ?? null;
        if ($f === null || $f[0] || $f[1] === []) {
            return null;
        }
        return GtfsRt::delayAt($f[1], SwissGtfsRt::position($jid, $f[1], $now));
    }
}
