<?php
/**
 * Britische Echtzeit von National Rail (Darwin) über den Rail Data
 * Marketplace (raildata.org.uk). Schlüssel nötig: Abo "Live Departure
 * Board", dessen Consumer Key in config.local.php unter providers.gb.api_key.
 * Lizenz: kostenlos, Weitergabe erlaubt, Quelle "National Rail" nennen.
 *
 * WOZU: HAFAS (ÖBB) kennt britische Züge nur nach Fahrplan. Darwin hat
 * Ist- und erwartete Zeiten, Gleis und Ausfälle samt Grund.
 *
 * WIE: Das Abo enthält nur die Abfahrtstafel mit Folgehalten
 * (GetDepBoardWithDetails), keine Einzelfahrt und keine Ankunftstafel.
 * Gefragt wird deshalb die Tafel am Einstieg, gefiltert auf Züge, die den
 * Ausstieg anfahren, im Fenster um die Planabfahrt. Der Zug ist der mit
 * derselben Planabfahrt. HAFAS-Zugnummern (77071) gibt es in Darwin nicht.
 *
 * Darwin kennt Bahnhöfe nur über den CRS-Code (KGX), HAFAS über eigene
 * Nummern (7001370). Zugeordnet wird über die Lage, mit der Liste aus
 * bin/build_gb_stations.php (NaPTAN, Open Government Licence).
 *
 * GRENZEN: Die Tafel reicht zwei Stunden zurück und zwei voraus; Halte vor
 * dem Einstieg fehlen; Positionen und Preise gibt es nicht (Preise nur mit
 * eigener Lizenz der Rail Delivery Group).
 */
final class GreatBritainDarwin
{
    private const BASE = 'https://api1.raildata.org.uk/1010-live-departure-board-dep1_2/LDBWS/api/20220120';
    private const TZ   = 'Europe/London';
    private const STATIONS = __DIR__ . '/../../data/gb_stations.json';

    private Http $http;
    private array $cfg;

    /** @var ?array<int,array{0:string,1:string,2:float,3:float}> */
    private static ?array $stations = null;

    public function __construct(Http $http, array $cfg)
    {
        $this->http = $http;
        $this->cfg  = $cfg;
    }

    public function isConfigured(): bool
    {
        return ($this->cfg['enabled'] ?? true) !== false && trim((string) ($this->cfg['api_key'] ?? '')) !== '';
    }

    /**
     * Echtzeit eines Zuges zwischen Ein- und Ausstieg, im Zuglauf-Format der App.
     *
     * @param array{from:array{0:float,1:float},to:array{0:float,1:float},dep:string} $leg
     *        dep: Planabfahrt am Einstieg
     * @return array{ok:bool,error:?string,data:array}
     */
    public function trip(array $leg, ?int $now = null): array
    {
        $now ??= time();
        $leer = ['ok' => true, 'error' => null, 'data' => ['hasRealtime' => false, 'stops' => [], 'source' => 'gb']];
        $tDep = strtotime($leg['dep']);
        // Manche Bahnhöfe haben in Darwin zwei Codes, die HAFAS als einen
        // führt: London St Pancras oben (STP: Eurostar, East Midlands) und
        // unten (SPL: Thameslink). Erst der nächste, dann der zweite.
        $vons = self::nearbyStations($leg['from'][0], $leg['from'][1]);
        $biss = self::nearbyStations($leg['to'][0], $leg['to'][1]);
        if ($tDep === false || $vons === [] || $biss === []) {
            return $leer;
        }
        // Die Tafel zeigt höchstens zwei Stunden zurück und voraus.
        $offset = (int) floor(($tDep - $now) / 60) - 5;
        if ($offset < -120 || $offset > 119) {
            return $leer;
        }
        $paare = [[$vons[0], $biss[0]]];
        if (isset($vons[1]) || isset($biss[1])) {
            $paare[] = [$vons[1] ?? $vons[0], $biss[1] ?? $biss[0]];
        }
        foreach ($paare as [$von, $bis]) {
            if ($von[0] === $bis[0]) {
                continue;
            }
            $res = $this->http->getJson(self::BASE . '/GetDepBoardWithDetails/' . $von[0] . '?' . http_build_query([
                'numRows' => 10, 'filterCrs' => $bis[0], 'filterType' => 'to',
                'timeOffset' => $offset, 'timeWindow' => 20,
            ]), ['x-apikey' => trim((string) $this->cfg['api_key'])]);
            if (($res['status'] ?? 0) === 400) {
                // "Invalid crs code supplied": NaPTAN kennt Codes, die Darwin
                // nicht führt (SPL, St Pancras unten). Dann der nächste.
                continue;
            }
            if (!$res['ok'] || !is_array($res['json'] ?? null)) {
                return ['ok' => false, 'error' => 'National Rail antwortet nicht (HTTP ' . ($res['status'] ?? 0) . ')', 'data' => []];
            }
            $run = self::parseBoard($res['json'], $von, $bis, $tDep, $now);
            if ($run !== null) {
                return ['ok' => true, 'error' => null, 'data' => $run];
            }
        }
        return $leer;
    }

    /**
     * Den Zug mit Planabfahrt $tDep aus der Tafel lesen: Einstieg und
     * Folgehalte bis zum Ausstieg. null, wenn er nicht dabei ist.
     *
     * @param array{0:string,1:string,2:float,3:float} $von
     * @param array{0:string,1:string,2:float,3:float} $bis
     */
    public static function parseBoard(array $board, array $von, array $bis, int $tDep, int $now): ?array
    {
        // Der Zug mit der nächsten Planabfahrt, höchstens zwei Minuten
        // daneben: HAFAS und Darwin runden Zwischenhalte verschieden
        // (Hitchin 17:23 in der Folgehalt-Liste, 17:24 an der eigenen Tafel).
        $treffer = null;
        foreach ($board['trainServices'] ?? [] as $svc) {
            $t = self::time((string) ($svc['std'] ?? ''), $tDep - 6 * 3600);
            $punkte = $svc['subsequentCallingPoints'][0]['callingPoint'] ?? [];
            $ende = array_search($bis[0], array_column($punkte, 'crs'), true);
            if ($t === null || abs($t - $tDep) > 120 || $ende === false) {
                continue;
            }
            if ($treffer === null || abs($t - $tDep) < abs($treffer[1] - $tDep)) {
                $treffer = [$svc, $t, $punkte, $ende];
            }
        }
        if ($treffer !== null) {
            [$svc, $tDep, $punkte, $ende] = $treffer;
            $abfahrt = self::real((string) ($svc['etd'] ?? ''), $tDep);
            $cancelled = !empty($svc['isCancelled']) || ($svc['etd'] ?? '') === 'Cancelled';
            $stops = [[
                'id' => $von[0], 'name' => $von[1], 'lat' => $von[2], 'lon' => $von[3],
                'arrival' => null, 'arrivalReal' => null,
                'departure' => self::iso($tDep), 'departureReal' => $abfahrt === null ? null : self::iso($abfahrt),
                'delay' => $abfahrt === null ? null : intdiv($abfahrt - $tDep, 60),
                'platform' => isset($svc['platform']) ? (string) $svc['platform'] : null,
                'cancelled' => $cancelled,
            ]];
            $vorher = $tDep;
            foreach (array_slice($punkte, 0, $ende + 1) as $i => $p) {
                $plan = self::time((string) ($p['st'] ?? ''), $vorher);
                if ($plan === null) {
                    continue;
                }
                $vorher = $plan;
                $ist = self::real((string) ($p['at'] ?? $p['et'] ?? ''), $plan);
                $wo = self::station((string) ($p['crs'] ?? ''));
                $letzter = $i === $ende;
                $stops[] = [
                    'id' => (string) ($p['crs'] ?? ''), 'name' => (string) ($p['locationName'] ?? ($wo[1] ?? '')),
                    'lat' => $wo[2] ?? null, 'lon' => $wo[3] ?? null,
                    // Darwin nennt je Folgehalt nur eine Zeit; sie gilt für Ankunft und Abfahrt.
                    'arrival' => self::iso($plan), 'arrivalReal' => $ist === null ? null : self::iso($ist),
                    'departure' => $letzter ? null : self::iso($plan),
                    'departureReal' => $letzter || $ist === null ? null : self::iso($ist),
                    'delay' => $ist === null ? null : intdiv($ist - $plan, 60),
                    'platform' => null,
                    'cancelled' => $cancelled || !empty($p['isCancelled']) || ($p['et'] ?? '') === 'Cancelled',
                ];
            }
            // Verspätung des Laufs: die am nächsten Halt nach $now, wie bei den anderen Quellen.
            $delay = null;
            foreach ($stops as $s) {
                if ($s['delay'] !== null) {
                    $delay = $s['delay'];
                }
                if ($s['delay'] !== null && strtotime((string) ($s['arrivalReal'] ?? $s['departureReal'])) > $now) {
                    break;
                }
            }
            // Der Grund (englisch) steht am Zug oder an den Folgehalten; er
            // geht als Meldung mit, wie die der DB und der ÖBB.
            $gruende = [];
            foreach (array_merge([$svc], array_slice($punkte, 0, $ende + 1)) as $x) {
                foreach (['cancelReason', 'delayReason'] as $f) {
                    if (is_string($x[$f] ?? null) && trim($x[$f]) !== '') {
                        $gruende[trim($x[$f])] = true;
                    }
                }
            }
            return [
                'hasRealtime' => true, 'source' => 'gb', 'realtimeSource' => 'National Rail',
                'name' => trim(($svc['operator'] ?? '') . ' nach ' . ($svc['destination'][0]['locationName'] ?? '')),
                'operator' => $svc['operator'] ?? null,
                'delay' => $delay, 'cancelled' => $cancelled,
                'messages' => array_map(fn($t) => ['text' => $t], array_keys($gruende)),
                'stops' => $stops,
            ];
        }
        return null;
    }

    /**
     * Zeitangabe von Darwin lesen: "17:41" ist eine Uhrzeit, "On time" die
     * Planzeit; "Delayed", "Cancelled" und "No report" sagen keine Zeit.
     */
    private static function real(string $wert, int $plan): ?int
    {
        if ($wert === 'On time') {
            return $plan;
        }
        return self::time($wert, $plan - 6 * 3600);
    }

    /** "HH:MM" britischer Zeit als Zeitpunkt nach $nach (über Mitternacht weiter). */
    private static function time(string $hhmm, int $nach): ?int
    {
        if (!preg_match('/^(\d{2}):(\d{2})$/', $hhmm, $m)) {
            return null;
        }
        $tz = new DateTimeZone(self::TZ);
        $basis = (new DateTimeImmutable('@' . $nach))->setTimezone($tz);
        $t = $basis->setTime((int) $m[1], (int) $m[2]);
        // Mehr als sechs Stunden vor $nach: das ist schon der nächste Tag.
        if ($t->getTimestamp() < $nach - 6 * 3600) {
            $t = $t->modify('+1 day');
        }
        return $t->getTimestamp();
    }

    private static function iso(int $t): string
    {
        return (new DateTimeImmutable('@' . $t))->setTimezone(new DateTimeZone(self::TZ))->format('Y-m-d\TH:i:sP');
    }

    /** Der nächste CRS-Bahnhof (höchstens 1 km): [crs, name, lat, lon]. */
    public static function nearestStation(float $lat, float $lon): ?array
    {
        return self::nearbyStations($lat, $lon)[0] ?? null;
    }

    /**
     * Die CRS-Bahnhöfe im Umkreis, nächster zuerst: der nächste bis 1 km,
     * ein zweiter nur bis 150 m (derselbe Bahnhof mit zwei Codes; Kings Cross
     * und St Pancras liegen 270 m auseinander).
     *
     * @return list<array{0:string,1:string,2:float,3:float}>
     */
    public static function nearbyStations(float $lat, float $lon): array
    {
        $nah = [];
        foreach (self::stations() as $s) {
            if (abs($s[2] - $lat) > 0.01) {
                continue;
            }
            $m = hypot(($s[2] - $lat) * 111320, ($s[3] - $lon) * 111320 * cos(deg2rad($lat)));
            if ($m < 1000) {
                $nah[] = [$m, $s];
            }
        }
        usort($nah, fn($a, $b) => $a[0] <=> $b[0]);
        $out = [];
        foreach ($nah as $i => [$m, $s]) {
            if ($i === 0 || ($i === 1 && $m < 150)) {
                $out[] = $s;
            }
        }
        return $out;
    }

    private static function station(string $crs): ?array
    {
        foreach (self::stations() as $s) {
            if ($s[0] === $crs) {
                return $s;
            }
        }
        return null;
    }

    private static function stations(): array
    {
        if (self::$stations === null) {
            $j = is_file(self::STATIONS) ? json_decode((string) file_get_contents(self::STATIONS), true) : null;
            self::$stations = is_array($j) ? $j : [];
        }
        return self::$stations;
    }
}
