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
    private const HOST = 'https://api1.raildata.org.uk';
    /** Abfahrtstafel mit Folgehalten (Abo "Live Departure Board", api_key). */
    private const DEP = '/1010-live-departure-board-dep1_2/LDBWS/api/20220120/GetDepBoardWithDetails/';
    /** Tafel mit Halten davor und danach (Abo "Live Arrival and Departure Boards", arrdep_key). */
    private const ARRDEP = '/1010-live-arrival-and-departure-boards-arr-and-dep1_1/LDBWS/api/20220120/GetArrDepBoardWithDetails/';
    /** Ein Zug über die Kennung von der Tafel (Abo "Service Details", service_details_key). */
    private const DETAILS = '/1010-service-details1_2/LDBWS/api/20220120/GetServiceDetails/';
    private const TZ   = 'Europe/London';
    private const STATIONS = __DIR__ . '/../../data/gb_stations.json';

    private Http $http;
    private array $cfg;
    private ?Cache $cache;

    /** @var ?array<int,array{0:string,1:string,2:float,3:float}> */
    private static ?array $stations = null;

    public function __construct(Http $http, array $cfg, ?Cache $cache = null)
    {
        $this->http  = $http;
        $this->cfg   = $cfg;
        $this->cache = $cache;
    }

    public function isConfigured(): bool
    {
        return ($this->cfg['enabled'] ?? true) !== false && trim((string) ($this->cfg['api_key'] ?? '')) !== '';
    }

    /**
     * Echtzeit eines Zuges zwischen Ein- und Ausstieg, im Zuglauf-Format der App.
     *
     * Erst über die Tafel am Einstieg (sie reicht zwei Stunden zurück und
     * voraus). Die Kennung des gefundenen Zuges wird gemerkt; mit dem Abo
     * "Service Details" kommt der Zug danach über sie, auch nach Ablauf des
     * Fensters.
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
        $merk = 'gbsid:' . md5(json_encode([$leg['from'], $leg['to'], $tDep]));
        $gemerkt = $this->cache?->get($merk, 12 * 3600);
        if (is_array($gemerkt) && $this->key('service_details_key') !== '') {
            $res = $this->http->getJson(self::HOST . self::DETAILS . rawurlencode((string) $gemerkt['sid']),
                ['x-apikey' => $this->key('service_details_key')]);
            if ($res['ok'] && is_array($res['json'] ?? null)) {
                $run = self::parseService($res['json'], $gemerkt['von'], $gemerkt['bis'], $tDep, $now);
                if ($run !== null) {
                    return ['ok' => true, 'error' => null, 'data' => $run];
                }
            }
            // Kennung abgelaufen oder Quelle gestört: weiter über die Tafel.
        }
        // Die Tafel zeigt höchstens zwei Stunden zurück und voraus.
        $offset = (int) floor(($tDep - $now) / 60) - 5;
        if ($offset < -120 || $offset > 119) {
            return $leer;
        }
        [$pfad, $schluessel] = $this->key('arrdep_key') !== ''
            ? [self::ARRDEP, $this->key('arrdep_key')] : [self::DEP, $this->key('api_key')];
        $paare = [[$vons[0], $biss[0]]];
        if (isset($vons[1]) || isset($biss[1])) {
            $paare[] = [$vons[1] ?? $vons[0], $biss[1] ?? $biss[0]];
        }
        foreach ($paare as [$von, $bis]) {
            if ($von[0] === $bis[0]) {
                continue;
            }
            $res = $this->http->getJson(self::HOST . $pfad . $von[0] . '?' . http_build_query([
                'numRows' => 10, 'filterCrs' => $bis[0], 'filterType' => 'to',
                'timeOffset' => $offset, 'timeWindow' => 20,
            ]), ['x-apikey' => $schluessel]);
            if (($res['status'] ?? 0) === 400) {
                // "Invalid crs code supplied": NaPTAN kennt Codes, die Darwin
                // nicht führt (SPL, St Pancras unten). Dann der nächste.
                continue;
            }
            if (!$res['ok'] || !is_array($res['json'] ?? null)) {
                return ['ok' => false, 'error' => 'National Rail antwortet nicht (HTTP ' . ($res['status'] ?? 0) . ')', 'data' => []];
            }
            $svc = self::findService($res['json'], $bis, $tDep);
            if ($svc !== null) {
                if (isset($svc['serviceID'])) {
                    $this->cache?->set($merk, ['sid' => $svc['serviceID'], 'von' => $von, 'bis' => $bis]);
                }
                return ['ok' => true, 'error' => null, 'data' => self::parseService($svc, $von, $bis, $tDep, $now)];
            }
        }
        return $leer;
    }

    private function key(string $name): string
    {
        return trim((string) ($this->cfg[$name] ?? ''));
    }

    /**
     * Den Zug mit Planabfahrt $tDep aus der Tafel lesen. null, wenn er
     * nicht dabei ist.
     *
     * @param array{0:string,1:string,2:float,3:float} $von
     * @param array{0:string,1:string,2:float,3:float} $bis
     */
    public static function parseBoard(array $board, array $von, array $bis, int $tDep, int $now): ?array
    {
        $svc = self::findService($board, $bis, $tDep);
        return $svc === null ? null : self::parseService($svc, $von, $bis, $tDep, $now);
    }

    /**
     * Der Zug der Tafel mit der nächsten Planabfahrt, höchstens zwei Minuten
     * daneben, der den Ausstieg anfährt. HAFAS und Darwin runden
     * Zwischenhalte verschieden (Hitchin 17:23 in der Folgehalt-Liste, 17:24
     * an der eigenen Tafel).
     */
    private static function findService(array $board, array $bis, int $tDep): ?array
    {
        $treffer = null;
        $bestDiff = PHP_INT_MAX;
        foreach ($board['trainServices'] ?? [] as $svc) {
            $t = self::time((string) ($svc['std'] ?? ''), $tDep - 6 * 3600);
            $punkte = $svc['subsequentCallingPoints'][0]['callingPoint'] ?? [];
            if ($t === null || abs($t - $tDep) > 120 || !in_array($bis[0], array_column($punkte, 'crs'), true)) {
                continue;
            }
            if (abs($t - $tDep) < $bestDiff) {
                $treffer = $svc;
                $bestDiff = abs($t - $tDep);
            }
        }
        return $treffer;
    }

    /**
     * Einen Zug (Eintrag der Tafel oder Antwort von GetServiceDetails, beide
     * gleich gebaut) im Zuglauf-Format: die Halte davor (nur Tafel mit
     * Ankunft oder Zugdetails), der Einstieg, die Folgehalte bis zum
     * Ausstieg. null, wenn der Ausstieg nicht angefahren wird.
     */
    public static function parseService(array $svc, array $von, array $bis, int $tDep, int $now): ?array
    {
        $punkte = $svc['subsequentCallingPoints'][0]['callingPoint'] ?? [];
        $ende = array_search($bis[0], array_column($punkte, 'crs'), true);
        $std = self::time((string) ($svc['std'] ?? ''), $tDep - 6 * 3600);
        if ($ende === false || $std === null) {
            return null;
        }
        $cancelled = !empty($svc['isCancelled']) || ($svc['etd'] ?? '') === 'Cancelled';
        $halt = function (array $p, int $plan, bool $ab, bool $an) use ($cancelled): array {
            $ist = self::real((string) ($p['at'] ?? $p['et'] ?? ''), $plan);
            $wo = self::station((string) ($p['crs'] ?? ''));
            return [
                'id' => (string) ($p['crs'] ?? ''), 'name' => (string) ($p['locationName'] ?? ($wo[1] ?? '')),
                'lat' => $wo[2] ?? null, 'lon' => $wo[3] ?? null,
                // Darwin nennt je Halt außer dem eigenen nur eine Zeit; sie gilt für Ankunft und Abfahrt.
                'arrival' => $an ? self::iso($plan) : null, 'arrivalReal' => $an && $ist !== null ? self::iso($ist) : null,
                'departure' => $ab ? self::iso($plan) : null, 'departureReal' => $ab && $ist !== null ? self::iso($ist) : null,
                'delay' => $ist === null ? null : intdiv($ist - $plan, 60),
                'platform' => null,
                'cancelled' => $cancelled || !empty($p['isCancelled']) || ($p['et'] ?? $p['at'] ?? '') === 'Cancelled',
            ];
        };
        // Halte davor: rückwärts vom Einstieg, über Mitternacht zurück.
        $davor = [];
        $nachher = $std;
        $vorige = $svc['previousCallingPoints'][0]['callingPoint'] ?? [];
        foreach (array_reverse($vorige) as $i => $p) {
            $plan = self::timeBefore((string) ($p['st'] ?? ''), $nachher);
            if ($plan === null) {
                continue;
            }
            $nachher = $plan;
            $davor[] = $halt($p, $plan, true, $i !== count($vorige) - 1);
        }
        $stops = array_reverse($davor);
        $abfahrt = self::real((string) ($svc['atd'] ?? $svc['etd'] ?? ''), $std);
        $stops[] = [
            'id' => $von[0], 'name' => $von[1], 'lat' => $von[2], 'lon' => $von[3],
            'arrival' => null, 'arrivalReal' => null,
            'departure' => self::iso($std), 'departureReal' => $abfahrt === null ? null : self::iso($abfahrt),
            'delay' => $abfahrt === null ? null : intdiv($abfahrt - $std, 60),
            'platform' => isset($svc['platform']) && $svc['platform'] !== '' ? (string) $svc['platform'] : null,
            'cancelled' => $cancelled,
            'boarding' => true,
        ];
        $vorher = $std;
        foreach (array_slice($punkte, 0, $ende + 1) as $i => $p) {
            $plan = self::time((string) ($p['st'] ?? ''), $vorher);
            if ($plan === null) {
                continue;
            }
            $vorher = $plan;
            $stops[] = $halt($p, $plan, $i !== $ende, true);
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
        // Der Grund (englisch) steht am Zug oder an den Halten; er geht als
        // Meldung mit, wie die der DB und der ÖBB.
        $gruende = [];
        foreach (array_merge([$svc], $vorige, array_slice($punkte, 0, $ende + 1)) as $x) {
            foreach (['cancelReason', 'delayReason'] as $f) {
                if (is_string($x[$f] ?? null) && trim($x[$f]) !== '') {
                    $gruende[trim($x[$f])] = true;
                }
            }
        }
        $ziel = $svc['destination'][0]['locationName'] ?? (end($punkte)['locationName'] ?? '');
        return [
            'hasRealtime' => true, 'source' => 'gb', 'realtimeSource' => 'National Rail',
            'name' => trim(($svc['operator'] ?? '') . ' nach ' . $ziel),
            'operator' => $svc['operator'] ?? null,
            'delay' => $delay, 'cancelled' => $cancelled,
            'messages' => array_map(fn($t) => ['text' => $t], array_keys($gruende)),
            'stops' => array_map(function ($s) {
                unset($s['boarding']);
                return $s;
            }, $stops),
        ];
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

    /** "HH:MM" britischer Zeit als letzter Zeitpunkt bis $bis (über Mitternacht zurück). */
    private static function timeBefore(string $hhmm, int $bis): ?int
    {
        if (!preg_match('/^(\d{2}):(\d{2})$/', $hhmm, $m)) {
            return null;
        }
        $t = (new DateTimeImmutable('@' . $bis))->setTimezone(new DateTimeZone(self::TZ))->setTime((int) $m[1], (int) $m[2]);
        if ($t->getTimestamp() > $bis + 120) {
            $t = $t->modify('-1 day');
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
