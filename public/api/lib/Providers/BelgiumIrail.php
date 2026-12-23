<?php
/**
 * Belgische Echtzeit über iRail (api.irail.be), ohne Schlüssel.
 *
 * WOZU: HAFAS (ÖBB) kennt belgische Züge nur nach Fahrplan. Ein IC
 * Bruxelles–Liège stand in der Live-Verfolgung deshalb immer ohne Ist-Zeit
 * da. iRail ist ein offenes Gemeinschaftsprojekt, das die Echtzeit der
 * SNCB/NMBS weiterreicht: Verspätung je Halt, Ausfälle, Gleiswechsel.
 *
 * WIE, ZWEI WEGE:
 *   1. Der Zuglauf über die Zugnummer (/v1/vehicle?id=2815). Das ist der
 *      Normalfall für alle Züge der SNCB (IC, L, S, P). Er liefert jeden Halt.
 *   2. Die Tafeln an Ein- und Ausstieg (/v1/liveboard), wenn iRail den Lauf
 *      nicht herausgibt. Bei Eurostar, ICE und EC antwortet /vehicle mit
 *      einem Fehler, die Tafel kennt sie aber, mit derselben Zugnummer.
 *
 * DIE HALTE HABEN ANDERE NUMMERN: HAFAS schreibt Bruxelles-Midi als
 * 8800004, iRail als BE.NMBS.008814001 (die UIC-Nummer). Zugeordnet wird
 * deshalb über die Lage, im Frontend (LiveTracker.withBelgianTimes) wie
 * hier beim Suchen der Tafel (nearestStation()).
 *
 * FAIRER UMGANG: iRail bittet um einen User-Agent mit Kontakt und drosselt
 * mit HTTP 429. Gefragt wird nur für Abschnitte mit belgischen Halten, und
 * jede Antwort gilt dreißig Sekunden (siehe index.php). Die Bahnhofsliste
 * hält sieben Tage im Cache.
 */
final class BelgiumIrail
{
    private const BASE = 'https://api.irail.be/v1';
    private const TZ   = 'Europe/Brussels';

    private Http $http;
    private array $cfg;
    private ?Cache $cache;

    public function __construct(Http $http, array $cfg, ?Cache $cache = null)
    {
        $this->http  = $http;
        $this->cfg   = $cfg;
        $this->cache = $cache;
    }

    public function isEnabled(): bool
    {
        return ($this->cfg['enabled'] ?? false) === true;
    }

    /**
     * Echtzeit eines belgischen Abschnitts, im Zuglauf-Format der App.
     *
     * @param array{num:string,dep:string,arr:string,fromLat:float,fromLon:float,toLat:float,toLon:float} $leg
     *        dep/arr: Planzeiten am ersten und letzten belgischen Halt
     * @return array{ok:bool,error:?string,data:array}
     */
    public function trip(array $leg): array
    {
        $tDep = strtotime($leg['dep']);
        $tArr = strtotime($leg['arr']);
        if ($tDep === false || $tArr === false) {
            return ['ok' => false, 'error' => 'Zeitangabe ungültig', 'data' => []];
        }
        $datum = (new DateTimeImmutable('@' . $tDep))->setTimezone(new DateTimeZone(self::TZ));

        if ($leg['num'] !== '') {
            $res = $this->http->getJson(self::BASE . '/vehicle/?' . http_build_query([
                'id' => $leg['num'], 'date' => $datum->format('dmy'), 'format' => 'json', 'lang' => 'en',
            ]), $this->headers());
            if ($res['ok'] && is_array($res['json'] ?? null)) {
                $data = self::parseVehicle($res['json'], time());
                if ($data !== null && self::passes($data['stops'], $leg)) {
                    return ['ok' => true, 'error' => null, 'data' => $data];
                }
            }
            if (($res['status'] ?? 0) === 429) {
                return ['ok' => false, 'error' => 'iRail drosselt (HTTP 429)', 'data' => []];
            }
        }

        // Zweiter Weg: die Tafeln an Ein- und Ausstieg.
        $stations = $this->stations();
        $von = self::nearestStation($stations, $leg['fromLat'], $leg['fromLon']);
        $bis = self::nearestStation($stations, $leg['toLat'], $leg['toLon']);
        if ($von === null || $bis === null) {
            return ['ok' => false, 'error' => 'Kein iRail-Bahnhof an Ein- oder Ausstieg', 'data' => []];
        }
        $tafel = function (string $id, int $t, string $art): string {
            $z = (new DateTimeImmutable('@' . ($t - 120)))->setTimezone(new DateTimeZone(self::TZ));
            return self::BASE . '/liveboard/?' . http_build_query([
                'id' => $id, 'arrdep' => $art, 'date' => $z->format('dmy'), 'time' => $z->format('Hi'),
                'format' => 'json', 'lang' => 'en',
            ]);
        };
        $res = $this->http->getJsonAll([
            'ein' => $tafel($von['id'], $tDep, 'departure'),
            'aus' => $tafel($bis['id'], $tArr, 'arrival'),
        ], $this->headers());
        $ein = self::findOnBoard($res['ein']['json']['departures']['departure'] ?? [], $tDep, $leg['num']);
        $aus = self::findOnBoard($res['aus']['json']['arrivals']['arrival'] ?? [], $tArr, $leg['num']);
        if ($ein === null && $aus === null) {
            return ['ok' => false, 'error' => 'Zug auf den iRail-Tafeln nicht gefunden', 'data' => []];
        }
        return ['ok' => true, 'error' => null, 'data' => self::fromBoards($ein, $aus, $von, $bis, time())];
    }

    /**
     * Verspätungen für die Live-Karte: Zugnummer -> Minuten (null: keine
     * Echtzeit). iRail hat keine Sammelabfrage, gefragt wird je Zug über
     * /vehicle. Deshalb höchstens $max neue Züge je Aufruf, vier
     * gleichzeitig; jedes Ergebnis gilt zwei Minuten (auch "keine
     * Echtzeit"). Was diesmal nicht drankommt, kommt bei der nächsten
     * Kartenabfrage dran.
     *
     * @param array<string,array{0:float,1:float,2:?string}> $wanted Zugnummer -> aktuelle Lage
     *        und Starttag (ddmmyy; null = heute). Nach Mitternacht fährt
     *        der Zug noch unter dem Datum von gestern.
     * @return array<string,?int>
     */
    public function liveDelays(array $wanted, int $now, int $max = 8): array
    {
        $out = [];
        $urls = [];
        $heute = (new DateTimeImmutable('@' . $now))->setTimezone(new DateTimeZone(self::TZ))->format('dmy');
        foreach ($wanted as $num => $lage) {
            $num = (string) $num;
            $datum = $lage[2] ?? $heute;
            $hit = $this->cache?->get('irail:live:' . $num . ':' . $datum, 120);
            if (is_array($hit)) {
                $out[$num] = $hit['delay'];
                continue;
            }
            if (count($urls) < $max) {
                $urls[$num] = self::BASE . '/vehicle/?' . http_build_query([
                    'id' => $num, 'date' => $datum, 'format' => 'json', 'lang' => 'en',
                ]);
            }
        }
        if ($urls === []) {
            return $out;
        }
        foreach ($this->http->getJsonAll($urls, $this->headers(), 4) as $num => $res) {
            $num = (string) $num;
            if (($res['status'] ?? 0) === 429) {
                break;                      // gedrosselt: diesmal nichts merken
            }
            $lauf = is_array($res['json'] ?? null) ? self::parseVehicle($res['json'], $now) : null;
            [$lat, $lon] = $wanted[$num];
            // Derselbe Zug? Ein Halt seines Laufs muss in der Nähe liegen.
            $nah = false;
            foreach ($lauf['stops'] ?? [] as $st) {
                if ($st['lat'] !== null && self::meters($st['lat'], $st['lon'], $lat, $lon) < 40000) {
                    $nah = true;
                    break;
                }
            }
            $delay = $nah && !empty($lauf['hasRealtime']) && !$lauf['cancelled'] ? $lauf['delay'] : null;
            $out[$num] = $delay;
            $this->cache?->set('irail:live:' . $num . ':' . ($wanted[$num][2] ?? $heute), ['delay' => $delay]);
        }
        return $out;
    }

    /**
     * Den Zuglauf von /vehicle übersetzen. null, wenn die Antwort keinen
     * Lauf enthält.
     */
    public static function parseVehicle(array $j, int $now): ?array
    {
        $roh = $j['stops']['stop'] ?? null;
        if (!is_array($roh) || $roh === []) {
            return null;
        }
        $stops = [];
        $erste = null;
        $letzte = null;
        $bewegt = false;
        foreach ($roh as $i => $s) {
            $info  = $s['stationinfo'] ?? [];
            $depPlan = isset($s['scheduledDepartureTime']) ? (int) $s['scheduledDepartureTime'] : null;
            $arrPlan = isset($s['scheduledArrivalTime']) ? (int) $s['scheduledArrivalTime'] : null;
            $ersterHalt = $i === array_key_first($roh);
            $letzterHalt = $i === array_key_last($roh);
            // iRail setzt am Start die Ankunft und am Ziel die Abfahrt auf
            // dieselbe Zeit wie die andere - die gibt es im Fahrplan nicht.
            if ($ersterHalt) {
                $arrPlan = null;
            }
            if ($letzterHalt) {
                $depPlan = null;
            }
            $depDelay = (int) ($s['departureDelay'] ?? $s['delay'] ?? 0);
            $arrDelay = (int) ($s['arrivalDelay'] ?? $s['delay'] ?? 0);
            $ausfall = ($s['canceled'] ?? '0') === '1'
                || (($s['departureCanceled'] ?? '0') === '1' && ($s['arrivalCanceled'] ?? '0') === '1');
            $erste ??= $depPlan;
            $letzte = $arrPlan ?? $depPlan ?? $letzte;
            if ($depDelay !== 0 || $arrDelay !== 0 || $ausfall
                || ($s['left'] ?? '0') === '1' || ($s['arrived'] ?? '0') === '1') {
                $bewegt = true;
            }
            $stops[] = [
                'id'            => self::uic((string) ($info['id'] ?? '')),
                'name'          => (string) ($info['standardname'] ?? $s['station'] ?? ''),
                'lat'           => isset($info['locationY']) ? (float) $info['locationY'] : null,
                'lon'           => isset($info['locationX']) ? (float) $info['locationX'] : null,
                'arrival'       => self::iso($arrPlan),
                'arrivalReal'   => $arrPlan !== null ? self::iso($arrPlan + $arrDelay) : null,
                'departure'     => self::iso($depPlan),
                'departureReal' => $depPlan !== null ? self::iso($depPlan + $depDelay) : null,
                'delay'         => (int) round(($depPlan !== null ? $depDelay : $arrDelay) / 60),
                'platform'      => self::platform($s),
                'platformChanged' => ($s['platforminfo']['normal'] ?? '1') === '0',
                'cancelled'     => $ausfall,
                'extra'         => ($s['isExtraStop'] ?? '0') === '1',
            ];
        }
        $echt = self::live($bewegt, $erste, $letzte, $now);
        if (!$echt) {
            // Ohne Echtzeit keine Ist-Zeiten - sonst stünde der Fahrplan als
            // "pünktlich" da.
            foreach ($stops as &$s) {
                $s['arrivalReal'] = $s['departureReal'] = $s['delay'] = null;
            }
            unset($s);
        }
        return [
            'hasRealtime' => $echt,
            'delay'       => $echt ? self::currentDelay($stops, $now) : null,
            'cancelled'   => $stops !== [] && !in_array(false, array_column($stops, 'cancelled'), true),
            'stops'       => $stops,
            'source'      => 'iRail',
        ];
    }

    /**
     * Den eigenen Zug auf einer Tafel finden: gleiche Planminute und, wo
     * bekannt, gleiche Zugnummer.
     */
    public static function findOnBoard(array $board, int $plan, string $num): ?array
    {
        foreach ($board as $e) {
            if (abs((int) ($e['time'] ?? 0) - $plan) > 60) {
                continue;
            }
            if ($num !== '' && (string) ($e['vehicleinfo']['number'] ?? '') !== $num) {
                continue;
            }
            return $e;
        }
        return null;
    }

    /** Zwei Tafeleinträge (Ein- und Ausstieg) als kurzer Zuglauf. */
    public static function fromBoards(?array $ein, ?array $aus, array $von, array $bis, int $now): array
    {
        $halt = static function (?array $e, array $st, string $art): array {
            $plan = $e !== null ? (int) $e['time'] : null;
            $d = $e !== null ? (int) ($e['delay'] ?? 0) : 0;
            return [
                'id' => self::uic($st['id']), 'name' => $st['name'], 'lat' => $st['lat'], 'lon' => $st['lon'],
                'arrival' => $art === 'arrival' ? self::iso($plan) : null,
                'arrivalReal' => $art === 'arrival' && $plan !== null ? self::iso($plan + $d) : null,
                'departure' => $art === 'departure' ? self::iso($plan) : null,
                'departureReal' => $art === 'departure' && $plan !== null ? self::iso($plan + $d) : null,
                'delay' => $plan !== null ? (int) round($d / 60) : null,
                'platform' => $e !== null ? self::platform($e) : null,
                'platformChanged' => ($e['platforminfo']['normal'] ?? '1') === '0',
                'cancelled' => ($e['canceled'] ?? '0') === '1',
                'extra' => false,
            ];
        };
        $stops = [$halt($ein, $von, 'departure'), $halt($aus, $bis, 'arrival')];
        $bewegt = false;
        foreach ([$ein, $aus] as $e) {
            if ($e !== null && ((int) ($e['delay'] ?? 0) !== 0 || ($e['canceled'] ?? '0') === '1' || ($e['left'] ?? '0') === '1')) {
                $bewegt = true;
            }
        }
        $echt = self::live($bewegt, $ein !== null ? (int) $ein['time'] : null, $aus !== null ? (int) $aus['time'] : null, $now);
        if (!$echt) {
            foreach ($stops as &$s) {
                $s['arrivalReal'] = $s['departureReal'] = $s['delay'] = null;
            }
            unset($s);
        }
        return [
            'hasRealtime' => $echt,
            'delay'       => $echt ? self::currentDelay($stops, $now) : null,
            'cancelled'   => $stops[0]['cancelled'] && $stops[1]['cancelled'],
            'stops'       => $stops,
            'source'      => 'iRail',
        ];
    }

    /**
     * Der nächste iRail-Bahnhof zu einem Punkt, höchstens einen Kilometer
     * entfernt.
     *
     * @param list<array{id:string,name:string,lat:float,lon:float}> $stations
     */
    public static function nearestStation(array $stations, float $lat, float $lon): ?array
    {
        $best = null;
        $bestM = 1000.0;
        foreach ($stations as $s) {
            $m = self::meters($lat, $lon, $s['lat'], $s['lon']);
            if ($m < $bestM) {
                $best = $s;
                $bestM = $m;
            }
        }
        return $best;
    }

    /** Alle Bahnhöfe von iRail: id, Name, Lage. Sieben Tage im Cache. */
    private function stations(): array
    {
        $cached = $this->cache?->get('irail:stations', 604800);
        if (is_array($cached) && $cached !== []) {
            return $cached;
        }
        $res = $this->http->getJson(self::BASE . '/stations/?format=json&lang=en', $this->headers());
        $out = [];
        foreach ($res['json']['station'] ?? [] as $s) {
            if (!isset($s['id'], $s['locationX'], $s['locationY'])) {
                continue;
            }
            $out[] = ['id' => (string) $s['id'], 'name' => (string) ($s['standardname'] ?? $s['name'] ?? ''),
                'lat' => (float) $s['locationY'], 'lon' => (float) $s['locationX']];
        }
        if ($out !== []) {
            $this->cache?->set('irail:stations', $out);
        }
        return $out;
    }

    /** Führt der Lauf von iRail über Ein- oder Ausstieg? Schutz gegen eine Zugnummer, die zufällig passt. */
    private static function passes(array $stops, array $leg): bool
    {
        foreach ($stops as $s) {
            if ($s['lat'] === null) {
                continue;
            }
            if (self::meters($s['lat'], $s['lon'], $leg['fromLat'], $leg['fromLon']) < 1500
                || self::meters($s['lat'], $s['lon'], $leg['toLat'], $leg['toLon']) < 1500) {
                return true;
            }
        }
        return false;
    }

    /**
     * Gibt es wirklich Echtzeit? iRail meldet "delay 0" auch für Züge, die
     * erst in Stunden fahren. Das ist Fahrplan, keine Messung. Als Echtzeit
     * zählt deshalb nur, was sich bewegt hat (Verspätung, Ausfall, abgefahren)
     * oder was gerade unterwegs ist (ab 30 Minuten vor der Abfahrt).
     */
    private static function live(bool $bewegt, ?int $erste, ?int $letzte, int $now): bool
    {
        if ($bewegt) {
            return true;
        }
        if ($erste === null) {
            return false;
        }
        return $now >= $erste - 1800 && $now <= ($letzte ?? $erste) + 3600;
    }

    /** Verspätung am nächsten Halt, der noch kommt - wie withDbTimes im Frontend. */
    private static function currentDelay(array $stops, int $now): ?int
    {
        $delay = null;
        foreach ($stops as $s) {
            if ($s['delay'] === null) {
                continue;
            }
            $delay = $s['delay'];
            $t = strtotime((string) ($s['arrivalReal'] ?? $s['departureReal'] ?? ''));
            if ($t !== false && $t > $now) {
                break;
            }
        }
        return $delay;
    }

    /**
     * Die Wagenreihung eines belgischen Zuges, im Format von
     * CoachSequence::mapSequence(). iRail nennt jeden Wagen mit Bauart,
     * Plätzen und Länge, aber nicht, wo er am Bahnsteig hält: Abschnitte
     * fehlen deshalb. Oft wechselt die Reihung unterwegs (der Zug wendet oder
     * wird geteilt), dann braucht es den Ort des Halts ($lat/$lon).
     */
    public function sequence(string $num, ?float $lat = null, ?float $lon = null): ?array
    {
        $key = "irail:seq:$num";
        $teile = $this->cache?->get($key, 600);
        if (!is_array($teile)) {
            $res = $this->http->getJson(self::BASE . '/composition/?' . http_build_query([
                'id' => $num, 'format' => 'json', 'lang' => 'de',
            ]), $this->headers());
            if (!$res['ok'] || !is_array($res['json'] ?? null)) {
                return null;
            }
            $teile = self::parseComposition($res['json']);
            $this->cache?->set($key, $teile);
        }
        if (count($teile) < 2 || $lat === null || $lon === null) {
            // Mehrere Reihungen und kein Ort: lieber keine als die falsche.
            return count($teile) === 1 ? $teile[0]['seq'] : null;
        }
        // Welches Stück der Halt trifft, sagt der Zuglauf: das letzte, das an
        // ihm oder vorher beginnt.
        $halte = $this->cache?->get("irail:halte:$num", 600);
        if (!is_array($halte)) {
            $res = $this->http->getJson(self::BASE . '/vehicle/?' . http_build_query(['id' => $num, 'format' => 'json', 'lang' => 'de']), $this->headers());
            $lauf = $res['ok'] && is_array($res['json'] ?? null) ? self::parseVehicle($res['json'], time()) : null;
            $halte = array_map(static fn($h) => [$h['lat'] ?? null, $h['lon'] ?? null], $lauf['stops'] ?? []);
            $this->cache?->set("irail:halte:$num", $halte);
        }
        return self::segmentAt($teile, $halte, $lat, $lon);
    }

    /**
     * @param list<array{from:?array, seq:array}> $teile
     * @param list<array{0:?float,1:?float}> $halte der Zuglauf
     */
    public static function segmentAt(array $teile, array $halte, float $lat, float $lon): ?array
    {
        $stelle = static function (float $la, float $lo) use ($halte): ?int {
            foreach ($halte as $i => $h) {
                if ($h[0] !== null && $h[1] !== null && self::meters((float) $h[0], (float) $h[1], $la, $lo) < 1500) {
                    return $i;
                }
            }
            return null;
        };
        $hier = $stelle($lat, $lon);
        $seq = null;
        foreach ($teile as $t) {
            $ab = $t['from'] === null ? null : $stelle($t['from'][0], $t['from'][1]);
            if ($hier !== null && $ab !== null && $ab <= $hier) {
                $seq = $t['seq'];
            }
        }
        return $seq;
    }

    /** @return list<array{from:?array{0:float,1:float}, seq:array}> */
    public static function parseComposition(array $j): array
    {
        $out = [];
        foreach ($j['composition']['segments']['segment'] ?? [] as $s) {
            $wagen = [];
            $m = 0.0;
            $arten = [];
            foreach ($s['composition']['units']['unit'] ?? [] as $u) {
                $erste = (int) ($u['seatsFirstClass'] ?? 0) > 0;
                $zweite = (int) ($u['seatsSecondClass'] ?? 0) > 0;
                $lang = (float) ($u['lengthInMeter'] ?? 0) ?: 26.0;
                $typ = (string) ($u['materialType']['parent_type'] ?? '');
                // Ohne einen Platz: Lok (HLE 18, HLE 27).
                $lok = !$erste && !$zweite;
                if (!$lok && $typ !== '') {
                    $arten[$typ] = ($arten[$typ] ?? 0) + 1;
                }
                $wagen[] = [
                    'n' => '', 'first' => $erste, 'second' => $zweite, 'dining' => false, 'loco' => $lok,
                    'bike' => (string) ($u['hasBikeSection'] ?? '0') === '1', 'wheelchair' => (string) ($u['hasPrmSection'] ?? '0') === '1',
                    'closed' => false, 'sector' => '', 'start' => $m, 'end' => $m + $lang, 'group' => 0,
                ];
                $m += $lang;
            }
            if ($wagen === []) {
                continue;
            }
            arsort($arten);
            $o = $s['origin'] ?? [];
            $out[] = [
                'from' => isset($o['locationY'], $o['locationX']) ? [(float) $o['locationY'], (float) $o['locationX']] : null,
                'seq'  => [
                    'platform' => null, 'length' => $m, 'sectors' => [], 'vehicles' => $wagen,
                    'trains' => [['number' => '', 'category' => '', 'destination' => (string) ($s['destination']['name'] ?? '')]],
                    'series' => null, 'seriesName' => $arten === [] ? null : (string) array_key_first($arten),
                    'source' => 'irail',
                ],
            ];
        }
        return $out;
    }

    /** "BE.NMBS.008814001" -> "8814001" */
    private static function uic(string $id): string
    {
        return preg_match('/(\d{7})$/', $id, $m) ? $m[1] : $id;
    }

    private static function iso(?int $t): ?string
    {
        return $t === null ? null
            : (new DateTimeImmutable('@' . $t))->setTimezone(new DateTimeZone(self::TZ))->format('c');
    }

    private static function platform(array $e): ?string
    {
        $p = $e['platforminfo']['name'] ?? $e['platform'] ?? null;
        return is_string($p) && $p !== '' && $p !== '?' ? $p : null;
    }

    private static function meters(float $a1, float $o1, float $a2, float $o2): float
    {
        return hypot(($a1 - $a2) * 111320, ($o1 - $o2) * 111320 * cos(deg2rad(($a1 + $a2) / 2)));
    }

    private function headers(): array
    {
        return ['User-Agent' => (string) ($this->cfg['user_agent'] ?? 'train-maxxing (Fahrplanwerkzeug)')];
    }
}
