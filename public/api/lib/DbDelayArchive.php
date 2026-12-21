<?php
/**
 * Verspätung am Ziel je Zug und Tag - aus dem Archiv der DB-Fahrplandaten,
 * jede Nacht von einer GitHub Action vorgerechnet (bin/db_daily_delays.py,
 * .github/workflows/db-delays.yml).
 *
 * WARUM SO: Das Archiv (piebro/deutsche-bahn-data, Daten der DB unter
 * CC BY 4.0) hat je Tag rund 140 MB Parquet. Das kann PHP nicht lesen, und
 * auf einen Shared-Webspace gehört es auch nicht. Die Action macht daraus
 * eine kleine Datei je Tag; hier wird sie bei Bedarf geholt und gemerkt -
 * ohne Cron-Job auf dem Webspace.
 *
 * DATEI: {"date": "2026-11-22", "trains": {"ICE 618": [11, 36], "RB 17178": [0], ...}}
 *   [Minuten] oder [Minuten, Grund-Code]; ausgefallen: ["x"].
 *
 * SCHWEIZ: Dieselbe Form unter ch/<Tag>.json und ch/stops/, aus den
 * Ist-Daten von opentransportdata.swiss (bin/ch_daily_delays.py). Kennen
 * beide Quellen einen Zug, gewinnt am Ziel die DB (sie misst bis zum echten
 * Ziel), an Schweizer Halten die Schweiz. Einträge tragen src 'db' oder 'ch'.
 *
 * ÖSTERREICH: at/<Tag>.json aus den Zuglaufdaten der ÖBB-Infrastruktur
 * (bin/at_daily_delays.py), Schlüssel nur die Nummer - die ÖBB nennen keine
 * Gattung. Darum nur, wenn weder DB noch Schweiz den Zug kennen (src 'at').
 * Etwa zwei Wochen hinter heute: die letzten Tage fehlen.
 */
final class DbDelayArchive
{
    /** Wo die Tagesdateien liegen; überschreibbar in config (providers.delayarchive.base). */
    private const BASE = 'https://raw.githubusercontent.com/Lemonatix/train-maxxing/db-delays/';

    private Http $http;
    private Cache $cache;
    private string $base;

    public function __construct(Http $http, Cache $cache, array $cfg = [])
    {
        $this->http  = $http;
        $this->cache = $cache;
        $this->base  = rtrim((string) ($cfg['base'] ?? self::BASE), '/') . '/';
    }

    /**
     * Die Tage der letzten $n Tage für einen Zug, im Format von
     * Punctuality::days(): [{d, v, r?}] - ausgefallene Tage fehlen.
     *
     * @return array<int,array{d:string,v:int,r?:string}>
     */
    public function days(string $category, string $number, int $n = 7, ?string $heute = null): array
    {
        return array_values(array_filter(
            $this->daysWithCancellations($category, $number, $n, $heute),
            static fn($e) => isset($e['v'])
        ));
    }

    /**
     * Wie days(), aber ausgefallene Tage stehen mit drin: {d, x: 1}. Für das
     * Diagramm - "fiel aus" ist eine Auskunft, kein fehlender Wert.
     *
     * @return array<int,array{d:string,v?:int,r?:string,x?:int}>
     */
    public function daysWithCancellations(string $category, string $number, int $n = 7, ?string $heute = null): array
    {
        $number = trim($number);
        if ($number === '') {
            return [];
        }
        $heute ??= date('Y-m-d');
        $out = [];
        // Fehlt der Zug an einem Tag, gibt es zwei Gründe: Er fuhr laut
        // Fahrplan nicht (ICE 611 am Wochenende), oder das Archiv hat den
        // Tag nur lückenhaft (1.12.: drei Abrufe statt fünf, 15.000 statt
        // 35.000 Züge). Unterscheiden lässt sich das an der Größe des Tages:
        // Ist er vollständig und der Zug fehlt, fuhr er nicht ({d, nf: 1}).
        // Je Quelle (DB, Schweiz) getrennt: Fehlt an einem Tag die Schweizer
        // Datei, ist der DB-Teil trotzdem vollständig - und umgekehrt.
        $fehlt = [];
        $groesse = ['db' => [], 'ch' => [], 'at' => []];
        $gesehen = [];
        $alle = [];
        for ($i = $n - 1; $i >= 0; $i--) {
            $tag = date('Y-m-d', strtotime("$heute -$i days"));
            // SOFORT AUF DIESEN EINEN ZUG KÜRZEN. Alle Züge aller 30 Tage
            // gleichzeitig im Speicher sprengten 128 MB, und die
            // Pünktlichkeit fehlte dann ganz.
            foreach ($this->dayParts($tag) as $q => $zuege) {
                $alle[$tag][$q] = [
                    count($zuege),
                    $q === 'at' ? ($zuege[$number] ?? null) : self::lookup($zuege, $category, $number),
                ];
            }
            unset($zuege);
        }
        // Österreich kennt nur Nummern: Kennen DB oder Schweiz den Zug an
        // irgendeinem Tag, ist er nicht der österreichische mit derselben
        // Nummer (RB 5823 der DB gegen REX 5823 der ÖBB).
        $nurNummer = true;
        foreach ($alle as $teile) {
            if ($teile['db'][1] !== null || $teile['ch'][1] !== null) {
                $nurNummer = false;
                break;
            }
        }
        foreach ($alle as $tag => $teile) {
            if (!$nurNummer) {
                $teile['at'] = [0, null];
            }
            $wert = null;
            $quelle = null;
            foreach ($teile as $q => [$anzahl, $w]) {
                if ($anzahl > 0) {
                    $groesse[$q][$tag] = $anzahl;
                }
                if ($wert === null && $w !== null) {
                    [$wert, $quelle] = [$w, $q];
                }
            }
            if ($wert === null) {
                $fehlt[] = $tag;
                continue;
            }
            $gesehen[$quelle] = true;
            if (is_array($wert) && ($wert[0] ?? null) === 'x') {
                $out[] = ['d' => $tag, 'x' => 1, 'src' => $quelle];
                continue;
            }
            // Mehr als fünf Minuten zu früh am Ziel kommt praktisch nicht
            // vor - dann fehlte die letzte Meldung (das Archiv fragt nur alle
            // sechs Stunden) oder der Zug endete woanders. ICE 1060 stand
            // so am 22.11. mit -29 im Archiv.
            if ($wert === null || !is_int($wert[0] ?? null) || $wert[0] < -5) {
                continue;
            }
            $e = ['d' => $tag, 'v' => $wert[0], 'src' => $quelle];
            $grund = isset($wert[1]) ? (DbApi::reasonText((int) $wert[1]) ?? null) : null;
            if ($grund !== null) {
                $e['r'] = $grund;
            }
            $out[] = $e;
        }
        // Nur für Züge, die das Archiv überhaupt kennt - sonst stünde ein
        // österreichischer Zug dreißig Tage lang als "fuhr nicht" da.
        if ($gesehen !== []) {
            $median = [];
            foreach (array_keys($gesehen) as $q) {
                $werte = array_values($groesse[$q]);
                sort($werte);
                $median[$q] = $werte === [] ? 0 : $werte[intdiv(count($werte), 2)];
            }
            foreach ($fehlt as $tag) {
                // Vollständig in jeder Quelle, die den Zug sonst kennt.
                $voll = true;
                foreach ($median as $q => $m) {
                    $voll = $voll && $m > 0 && ($groesse[$q][$tag] ?? 0) >= 0.8 * $m;
                }
                if ($voll) {
                    $out[] = ['d' => $tag, 'nf' => 1];
                }
            }
            usort($out, static fn($a, $b) => strcmp($a['d'], $b['d']));
        }
        return $out;
    }

    /** Wie bin/db_daily_delays.py: so viele Fächer je Tag für die Halte. */
    public const STOP_BUCKETS = 32;

    /** Das Fach eines Zuges: Nummer modulo STOP_BUCKETS, sonst Bytesumme. */
    public static function bucket(string $number): int
    {
        $number = trim($number);
        if (ctype_digit($number)) {
            return (int) ((int) $number % self::STOP_BUCKETS);
        }
        return array_sum(array_map('ord', str_split($number))) % self::STOP_BUCKETS;
    }

    /**
     * Die Ankunftsverspätung von Zügen an bestimmten Halten, je Tag der
     * letzten $n Tage (ohne heute) - für "hätte der Umstieg gereicht?".
     *
     * Die Verspätung am Ziel taugt dafür wenig: Ein ICE, der in Augsburg
     * zwölf Minuten zu spät ist, kann in Hamburg pünktlich sein. Darum legt
     * die Action je Tag die Verspätung an JEDEM Halt ab, in 32 Fächer nach
     * Zugnummer geteilt. Hier werden die nötigen Fächer parallel geholt und
     * 21 Tage gemerkt (eine fertige Datei ändert sich nicht mehr).
     *
     * @param array<int,array{0:string,1:string,2:string}> $wuensche [Gattung, Nummer, EVA]
     * @return array<string,array<string,array<int,array{d:string,v:int}>>>
     *         "Gattung Nummer" => EVA => [{d, v}] - Tage ohne den Zug fehlen
     */
    public function stopDays(array $wuensche, int $n = 14, ?string $heute = null): array
    {
        $heute ??= date('Y-m-d');
        $tage = [];
        for ($i = $n; $i >= 1; $i--) {
            $tage[] = date('Y-m-d', strtotime("$heute -$i days"));
        }
        // Welche Fächer an welchen Tagen?
        $faecher = [];
        foreach ($wuensche as [$cat, $num, $eva]) {
            if (trim($num) !== '' && trim($eva) !== '') {
                $faecher[self::bucket($num)] = true;
            }
        }
        $daten = $this->shards('stops', $tage, array_keys($faecher), 21 * 86400)
            + $this->shards('ch/stops', $tage, array_keys($faecher), 21 * 86400);

        $out = [];
        foreach ($wuensche as [$cat, $num, $eva]) {
            $eva = ltrim(trim($eva), '0');
            if (trim($num) === '' || $eva === '') {
                continue;
            }
            $f = self::bucket($num);
            // Ein Schweizer Halt (UIC 85...) zuerst aus den Schweizer Ist-Daten:
            // In der DB-Datei fehlt er sonst und zählte als pünktlich.
            $arten = str_starts_with($eva, '85') ? ['ch/stops', 'stops'] : ['stops', 'ch/stops'];
            $reihe = [];
            foreach ($tage as $tag) {
                $halte = null;
                foreach ($arten as $art) {
                    $halte ??= self::lookup($daten["$art:$tag:$f"] ?? [], $cat, trim($num));
                }
                if ($halte === null) {
                    continue; // fuhr an dem Tag nicht (oder nicht im Archiv)
                }
                $reihe[] = ['d' => $tag, 'v' => (int) ($halte[$eva] ?? 0)];
            }
            if ($reihe !== []) {
                $out[trim($cat) . ' ' . trim($num)][$eva] = $reihe;
            }
        }
        return $out;
    }

    /**
     * Das planmäßige Gleis von Zügen an ihren Halten, wie es an einem der
     * letzten drei Tage im Fahrplan stand - der jüngste Tag gewinnt.
     *
     * RÜCKFALL, keine Hauptquelle: HAFAS und bahn.de nennen das Gleis
     * meist selbst. Fehlt es (S-Bahn-Halte, Abschnitte aus anderer Quelle),
     * hilft das von gestern - Gleise wechseln selten von Tag zu Tag.
     *
     * @param array<int,array{0:string,1:string}> $zuege [Gattung, Nummer]
     * @return array<string,array<string,string>> "Gattung Nummer" => EVA => Gleis
     */
    public function platforms(array $zuege, ?string $heute = null): array
    {
        $heute ??= date('Y-m-d');
        $tage = [];
        for ($i = 1; $i <= 3; $i++) {
            $tage[] = date('Y-m-d', strtotime("$heute -$i days"));
        }
        $faecher = [];
        foreach ($zuege as [$cat, $num]) {
            if (trim($num) !== '') {
                $faecher[self::bucket($num)] = true;
            }
        }
        $daten = $this->shards('platforms', $tage, array_keys($faecher), 3 * 86400);
        $out = [];
        foreach ($zuege as [$cat, $num]) {
            $num = trim($num);
            if ($num === '') {
                continue;
            }
            foreach ($tage as $tag) { // jüngster zuerst
                $halte = self::lookup($daten["platforms:$tag:" . self::bucket($num)] ?? [], $cat, $num);
                if (is_array($halte) && $halte !== []) {
                    $out[trim($cat) . ' ' . $num] = array_map('strval', $halte);
                    break;
                }
            }
        }
        return $out;
    }

    /**
     * Fächer einer Art (stops, platforms) für Tage holen: erst der Cache,
     * der Rest parallel. Fehlt eine Datei, wird eine Stunde nicht gefragt.
     *
     * @return array<string,array> "art:tag:fach" => Inhalt
     */
    private function shards(string $art, array $tage, array $faecher, int $ttl): array
    {
        $daten = [];
        $holen = [];
        foreach ($tage as $tag) {
            foreach ($faecher as $f) {
                $key = "$art:$tag:$f";
                $hit = $this->cache->get("db$key", self::ttl($tag, $ttl));
                if (is_array($hit)) {
                    $daten[$key] = $hit;
                } elseif ($this->cache->get("dbmiss:$key", 3600) === null) {
                    $holen[$key] = $this->base . "$art/$tag/$f.json";
                }
            }
        }
        foreach ($this->http->getJsonAll($holen, ['User-Agent' => 'train-maxxing']) as $key => $res) {
            $json = $res['ok'] ? ($res['json'] ?? null) : null;
            if (!is_array($json)) {
                $this->cache->set("dbmiss:$key", 1);
                continue;
            }
            $this->cache->set("db$key", $json);
            $daten[$key] = $json;
        }
        return $daten;
    }

    /**
     * Den Wert eines Zuges finden. Die DB schreibt "RB 17178", HAFAS als
     * Gattung oft "DRB" - also erst genau, dann über die Nummer, wenn die
     * Gattung zum Ende der eigenen passt.
     *
     * @param array<string,array> $zuege
     */
    public static function lookup(array $zuege, string $category, string $number): ?array
    {
        $cat = strtoupper(trim($category));
        if (isset($zuege["$cat $number"])) {
            return $zuege["$cat $number"];
        }
        foreach ($zuege as $k => $v) {
            $teile = explode(' ', (string) $k);
            if (count($teile) === 2 && $teile[1] === $number && $teile[0] !== '' && str_ends_with($cat, strtoupper($teile[0]))) {
                return $v;
            }
        }
        return null;
    }

    /**
     * Die Züge eines Tages. Eine fertige Datei ändert sich nicht mehr -
     * 40 Tage gemerkt. Fehlt sie noch (Action noch nicht gelaufen), wird
     * erst in einer Stunde wieder gefragt.
     *
     * @return array<string,array>
     */
    /**
     * Wie lange ein Tag gemerkt wird. Die letzten Tage rechnet die Action
     * neu, sobald das Archiv nachliefert (bin/db_daily_delays.py, stale()) -
     * die sollen hier nach Stunden ankommen, nicht erst nach Wochen. Ältere
     * Tage ändern sich nicht mehr.
     */
    private static function ttl(string $tag, int $lang): int
    {
        $alter = (time() - (int) strtotime($tag)) / 86400;
        return $alter < 9 ? min($lang, 6 * 3600) : $lang;
    }

    /** Ein Tag aus beiden Quellen, die DB gewinnt je Zug (siehe dayParts). */
    private function day(string $tag): array
    {
        $teile = $this->dayParts($tag);
        return $teile['db'] + $teile['ch'];  // Österreich nur mit Gattung (siehe daysWithCancellations)
    }

    /**
     * Ein Tag je Quelle: 'db' (<Tag>.json) und 'ch' (ch/<Tag>.json, Ist-Daten
     * von opentransportdata.swiss, bin/ch_daily_delays.py). Getrennt, weil
     * die Frage "war der Tag vollständig?" je Quelle beantwortet werden muss.
     *
     * Dazu 'at' (at/<Tag>.json, ÖBB-Infrastruktur), nach den anderen -
     * nur die Nummer als Schlüssel.
     *
     * @return array{db:array,ch:array,at:array}
     */
    private function dayParts(string $tag): array
    {
        return ['db' => $this->dayFile('', $tag), 'ch' => $this->dayFile('ch/', $tag), 'at' => $this->dayFile('at/', $tag)];
    }

    private function dayFile(string $ordner, string $tag): array
    {
        $key = 'dbdelay:' . $ordner . $tag;
        $hit = $this->cache->get($key, self::ttl($tag, 40 * 86400));
        if (is_array($hit)) {
            return $hit;
        }
        if ($this->cache->get('dbdelay-miss:' . $ordner . $tag, 3600) !== null) {
            return [];
        }
        $res = $this->http->getJson($this->base . $ordner . $tag . '.json', ['User-Agent' => 'train-maxxing']);
        $zuege = $res['ok'] ? ($res['json']['trains'] ?? null) : null;
        if (!is_array($zuege)) {
            $this->cache->set('dbdelay-miss:' . $ordner . $tag, 1);
            return [];
        }
        $this->cache->set($key, $zuege);
        return $zuege;
    }

    /**
     * Archivtage und eigene Messungen zusammenführen: das Archiv misst jeden
     * Tag jeden Zug; eigene Messungen füllen Lücken und bringen ihren Grund
     * mit, wenn das Archiv keinen hat.
     *
     * @param array<int,array> $eigene
     * @param array<int,array> $archiv
     */
    public static function merge(array $eigene, array $archiv): array
    {
        $nachTag = [];
        foreach ($eigene as $e) {
            $nachTag[$e['d']] = $e;
        }
        foreach ($archiv as $a) {
            $alt = $nachTag[$a['d']] ?? null;
            // "Fuhr nicht" ist nur ein Schluss - eine eigene Messung wiegt mehr.
            if ($alt !== null && isset($a['nf'])) {
                continue;
            }
            if ($alt !== null && !isset($a['r']) && isset($alt['r'])) {
                $a['r'] = $alt['r'];
            }
            $nachTag[$a['d']] = $a + ['src' => 'db'];  // 'ch' bleibt stehen
        }
        ksort($nachTag);
        return array_values($nachTag);
    }
}
