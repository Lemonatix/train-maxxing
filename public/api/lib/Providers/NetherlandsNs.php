<?php
/**
 * Niederländische Echtzeit über das NS API Portal (apiportal.ns.nl).
 * Schlüssel nötig: Produkt "Ns-App", Primary Key in config.local.php
 * unter providers.ns.api_key.
 *
 * WOZU: HAFAS (ÖBB) kennt niederländische Züge nur nach Fahrplan, die DB
 * rechnet dort mit. NS misst selbst und weiß mehr: Ist-Zeit auf die
 * Sekunde, Gleis und Gleiswechsel, Ausfälle je Halt. Dazu kommt die
 * GPS-Position jedes NS-Zuges (Virtual Train API), keine Schätzung.
 *
 * WIE:
 *   - Zuglauf: /reisinformatie-api/api/v2/journey?train=<Nummer>&dateTime=..
 *     Die Halte tragen UIC-Nummer und Lage. HAFAS nutzt für die
 *     Niederlande dieselben Nummern (Utrecht Centraal = 8400621), die
 *     Zuordnung ist also eindeutig. Für ICE und Eurostar gibt NS nur an
 *     den niederländischen Halten Ist-Zeiten - genau die werden genommen.
 *   - Positionen: /virtual-train-api/api/vehicle liefert alle Züge auf
 *     einmal (etwa 40 kB). Dreißig Sekunden im Cache, für alle Anfragen.
 *
 * PREISE NICHT: Der Preis-Endpunkt (/v3/price) ist nur mit einem eigenen
 * Vertrag mit NS freigeschaltet.
 */
final class NetherlandsNs
{
    private const BASE = 'https://gateway.apiportal.ns.nl';
    private const TZ   = 'Europe/Amsterdam';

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
        return ($this->cfg['enabled'] ?? true) !== false && trim((string) ($this->cfg['api_key'] ?? '')) !== '';
    }

    /**
     * Echtzeit eines Zuges, im Zuglauf-Format der App.
     *
     * @param array{num:string,dep:string} $leg dep: Planabfahrt am ersten niederländischen Halt
     * @return array{ok:bool,error:?string,data:array}
     */
    public function trip(array $leg): array
    {
        $tDep = strtotime($leg['dep']);
        if ($tDep === false || $leg['num'] === '') {
            return ['ok' => false, 'error' => 'Zugnummer oder Zeit fehlt', 'data' => []];
        }
        $zeit = (new DateTimeImmutable('@' . $tDep))->setTimezone(new DateTimeZone(self::TZ))->format('Y-m-d\TH:i:sP');
        $res = $this->http->getJson(self::BASE . '/reisinformatie-api/api/v2/journey?' . http_build_query([
            'train' => $leg['num'], 'dateTime' => $zeit,
        ]), $this->headers());
        if (!$res['ok'] || !is_array($res['json']['payload'] ?? null)) {
            // Unbekannte Nummer: NS antwortet mit 500 "BACKEND_FAILED".
            // Für die App heißt das schlicht: keine Echtzeit.
            if (in_array($res['status'] ?? 0, [404, 500], true)) {
                return ['ok' => true, 'error' => null, 'data' => ['hasRealtime' => false, 'stops' => [], 'source' => 'ns']];
            }
            return ['ok' => false, 'error' => 'NS antwortet nicht (HTTP ' . ($res['status'] ?? 0) . ')', 'data' => []];
        }
        $run = self::parseJourney($res['json']['payload'], time());
        if (!self::matches($run['stops'], $tDep)) {
            return ['ok' => true, 'error' => null, 'data' => ['hasRealtime' => false, 'stops' => [], 'source' => 'ns']];
        }
        $pos = $this->positions()[(string) (int) $leg['num']] ?? null;
        if ($pos !== null) {
            $run['gpsPosition'] = $pos;
        }
        return ['ok' => true, 'error' => null, 'data' => $run];
    }

    /**
     * Verspätungen für die Live-Karte: Zugnummer -> Minuten am nächsten
     * Halt (null: keine Echtzeit). Die NS hat keine Sammelabfrage mit
     * Verspätung, gefragt wird je Zug über /journey - wie bei iRail
     * höchstens $max neue je Aufruf, vier gleichzeitig, jedes Ergebnis
     * zwei Minuten im Cache.
     *
     * @param array<string,?string> $wanted Zugnummer -> Abfahrt am Start
     *        (ISO, aus der HAFAS-jid). Die NS findet einen Zug nur über den
     *        Betriebstag: nach Mitternacht fährt er unter dem von gestern.
     * @return array<string,?int>
     */
    public function liveDelays(array $wanted, int $now, int $max = 8): array
    {
        $out = [];
        $urls = [];
        foreach ($wanted as $num => $start) {
            $num = (string) $num;
            $hit = $this->cache?->get('ns:live:' . $num . ':' . $start, 120);
            if (is_array($hit)) {
                $out[$num] = $hit['delay'];
                continue;
            }
            if (count($urls) < $max) {
                $urls[$num] = self::BASE . '/reisinformatie-api/api/v2/journey?'
                    . http_build_query(array_filter(['train' => $num, 'dateTime' => $start]));
            }
        }
        if ($urls === []) {
            return $out;
        }
        foreach ($this->http->getJsonAll($urls, $this->headers(), 4) as $num => $res) {
            $num = (string) $num;
            if (($res['status'] ?? 0) === 429) {
                break;
            }
            $delay = null;
            if ($res['ok'] && is_array($res['json']['payload'] ?? null)) {
                $lauf = self::parseJourney($res['json']['payload'], $now);
                $passt = self::sameRun($lauf['stops'], $wanted[$num] !== null ? strtotime($wanted[$num]) : null);
                $delay = $passt && $lauf['hasRealtime'] && !$lauf['cancelled'] ? $lauf['delay'] : null;
            } elseif (!in_array($res['status'] ?? 0, [404, 500], true)) {
                continue;                   // Störung: nichts merken
            }
            $out[$num] = $delay;
            $this->cache?->set('ns:live:' . $num . ':' . $wanted[$num], ['delay' => $delay]);
        }
        return $out;
    }

    /** GPS-Positionen aller NS-Züge für die Live-Karte (30 s im Cache). */
    public function livePositions(): array
    {
        return $this->positions();
    }

    /**
     * Den Zuglauf von /journey übersetzen. Durchfahrten ("PASSING") fallen
     * weg; Ist-Zeiten gibt es nur an niederländischen Halten.
     */
    public static function parseJourney(array $payload, int $now): array
    {
        $stops = [];
        $echt = false;
        foreach ($payload['stops'] ?? [] as $s) {
            if (($s['status'] ?? '') === 'PASSING') {
                continue;
            }
            $st  = $s['stop'] ?? [];
            $nl  = ($st['countryCode'] ?? '') === 'NL';
            $an  = $s['arrivals'][0] ?? null;
            $ab  = $s['departures'][0] ?? null;
            $real = static fn(?array $e): ?string => $nl && $e !== null && isset($e['actualTime']) ? self::iso($e['actualTime']) : null;
            $delaySek = $ab['delayInSeconds'] ?? $an['delayInSeconds'] ?? null;
            $gleisPlan = $ab['plannedTrack'] ?? $an['plannedTrack'] ?? null;
            $gleis = $ab['actualTrack'] ?? $an['actualTrack'] ?? $gleisPlan;
            $ausfall = ($an === null || !empty($an['cancelled'])) && ($ab === null || !empty($ab['cancelled']));
            if ($nl && ($an['actualTime'] ?? $ab['actualTime'] ?? null) !== null) {
                $echt = true;
            }
            $stops[] = [
                'id'            => (string) ($st['uicCode'] ?? ''),
                'name'          => (string) ($st['name'] ?? ''),
                'lat'           => isset($st['lat']) ? (float) $st['lat'] : null,
                'lon'           => isset($st['lng']) ? (float) $st['lng'] : null,
                'country'       => strtolower((string) ($st['countryCode'] ?? '')),
                'arrival'       => self::iso($an['plannedTime'] ?? null),
                'arrivalReal'   => $real($an),
                'departure'     => self::iso($ab['plannedTime'] ?? null),
                'departureReal' => $real($ab),
                'delay'         => $nl && $delaySek !== null ? (int) round($delaySek / 60) : null,
                'platform'      => $nl && $gleis !== null ? (string) $gleis : null,
                'platformChanged' => $nl && $gleis !== null && $gleisPlan !== null && (string) $gleis !== (string) $gleisPlan,
                'cancelled'     => $ausfall && ($an !== null || $ab !== null),
            ];
        }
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
        $halte = array_filter($stops, static fn($s) => $s['country'] === 'nl');
        return [
            'hasRealtime' => $echt,
            'delay'       => $echt ? $delay : null,
            'cancelled'   => $halte !== [] && !in_array(false, array_column($halte, 'cancelled'), true),
            'stops'       => $stops,
            'source'      => 'ns',
        ];
    }

    /** Hat der Lauf einen Halt mit dieser Planabfahrt? Schutz gegen einen Lauf von einem anderen Tag. */
    public static function matches(array $stops, int $tDep): bool
    {
        foreach ($stops as $s) {
            $t = $s['departure'] !== null ? strtotime($s['departure']) : false;
            if ($t !== false && abs($t - $tDep) <= 60) {
                return true;
            }
        }
        return false;
    }

    /**
     * Ist das der Lauf, der zur Startzeit aus HAFAS gehört? Die NS liefert
     * zu "IC 1189, 05.12. 23:19" auch schon den Lauf vom 04.12., wenn sie
     * den vom 05. nicht kennt. Kennt die NS den Start nicht (ICE aus
     * Frankfurt: deutsche Halte ohne Zeit), genügt ein Halt in den 20
     * Stunden danach.
     */
    public static function sameRun(array $stops, ?int $start): bool
    {
        if ($start === null) {
            return true;
        }
        if (self::matches($stops, $start)) {
            return true;
        }
        if (($stops[0]['departure'] ?? null) !== null) {
            return false;
        }
        foreach ($stops as $s) {
            $t = strtotime((string) ($s['departure'] ?? $s['arrival'] ?? ''));
            if ($t !== false && $t >= $start && $t <= $start + 72000) {
                return true;
            }
        }
        return false;
    }

    /**
     * GPS-Positionen aller NS-Züge: Zugnummer -> {lat, lon, speed, heading, accuracy}.
     */
    public static function parsePositions(array $j, int $now): array
    {
        $out = [];
        foreach ($j['payload']['treinen'] ?? [] as $t) {
            if (!isset($t['treinNummer'], $t['lat'], $t['lng'])) {
                continue;
            }
            $out[(string) (int) $t['treinNummer']] = [
                'lat'      => (float) $t['lat'],
                'lon'      => (float) $t['lng'],
                'speed'    => isset($t['snelheid']) ? (int) round((float) $t['snelheid']) : null,
                'heading'  => isset($t['richting']) ? (int) round((float) $t['richting']) : null,
                'accuracy' => isset($t['horizontaleNauwkeurigheid']) ? (int) round((float) $t['horizontaleNauwkeurigheid']) : null,
                'time'     => date('c', $now),
                'source'   => 'NS',
            ];
        }
        return $out;
    }

    private function positions(): array
    {
        $cached = $this->cache?->get('ns:positions', 30);
        if (is_array($cached)) {
            return $cached;
        }
        $res = $this->http->getJson(self::BASE . '/virtual-train-api/api/vehicle', $this->headers());
        if (!$res['ok'] || !is_array($res['json'] ?? null)) {
            return [];
        }
        $pos = self::parsePositions($res['json'], time());
        $this->cache?->set('ns:positions', $pos);
        return $pos;
    }

    private static function iso(?string $t): ?string
    {
        if ($t === null || $t === '') {
            return null;
        }
        $ts = strtotime($t);
        return $ts === false ? null
            : (new DateTimeImmutable('@' . $ts))->setTimezone(new DateTimeZone(self::TZ))->format('c');
    }

    private function headers(): array
    {
        return ['Ocp-Apim-Subscription-Key' => trim((string) $this->cfg['api_key'])];
    }
}
