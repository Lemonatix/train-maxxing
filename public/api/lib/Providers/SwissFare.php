<?php
/**
 * Schweizer Echtpreise über OJP Fare (opentransportdata.swiss, Beta).
 *
 * WARUM ZWEI SCHRITTE: Der Preisdienst (NOVA, das Preissystem des Schweizer
 * ÖV) rechnet nur für eine Fahrt, wie sie der Schweizer Fahrplan kennt -
 * mit Zwischenhalten und Fahrtnummer. Eine selbst gebaute Fahrt aus den
 * Angaben der ÖBB lehnt er ab ("There was no valid NOVA response",
 * nachgemessen). Also:
 *
 *   1. OJPTripRequest (ojp20, Schlüssel `token`) für den Schweizer Teil,
 *      ab dessen erster Abfahrt, ohne Echtzeit (siehe findTrip);
 *   2. die passende Fahrt unverändert in eine OJPFareRequest (ojpfare,
 *      Schlüssel `fare_token`).
 *
 * Zürich HB -> Bern am 7.12.26: Sparbillett 36,20 CHF (2. Kl.), mit Halbtax
 * 20,00 CHF. Ohne Abo heißt <EntitlementProducts/> - ohne das Element
 * antwortet der Dienst mit 500. Das GA kennt er nicht (gleicher Preis wie
 * ohne Abo); das rechnet die App selbst als "frei".
 *
 * Nachgefragt wird erst beim Aufklappen einer Verbindung; Ergebnisse
 * merkt index.php sechs Stunden.
 */
final class SwissFare
{
    private const OJP  = 'https://api.opentransportdata.swiss/ojp20';
    private const FARE = 'https://api.opentransportdata.swiss/ojpfare';

    public function __construct(private Http $http, private array $cfg)
    {
    }

    public function isConfigured(): bool
    {
        return trim((string) ($this->cfg['token'] ?? '')) !== ''
            && trim((string) ($this->cfg['fare_token'] ?? '')) !== '';
    }

    /**
     * Preise für eine Fahrt im Schweizer Netz.
     *
     * @param string $from UIC-Nummer (85...)
     * @param string $to   UIC-Nummer (85...)
     * @param string $dep  geplante Abfahrt dort, ISO 8601
     * @return array{ok:bool,error:?string,data:?array{fares:array,trip:array}}
     */
    public function price(string $from, string $to, string $dep, bool $halbtax): array
    {
        $ab = strtotime($dep);
        if ($ab === false) {
            return ['ok' => false, 'error' => 'Ungültige Abfahrt.', 'data' => null];
        }
        $trip = $this->findTrip($from, $to, $ab);
        if ($trip === null) {
            return ['ok' => false, 'error' => 'Der Schweizer Fahrplan kennt diese Fahrt nicht.', 'data' => null];
        }
        $res = $this->post(self::FARE, (string) $this->cfg['fare_token'], self::fareRequest($trip['xml'], $halbtax));
        if (!$res['ok']) {
            return ['ok' => false, 'error' => 'OJP Fare: HTTP ' . ($res['status'] ?? 0), 'data' => null];
        }
        $fares = self::parseFares((string) $res['body']);
        return ['ok' => true, 'error' => null, 'data' => [
            'fares' => $fares,
            'trip'  => ['start' => $trip['start'], 'legs' => $trip['legs']],
        ]];
    }

    /**
     * Die Fahrt im Schweizer Fahrplan, die zur Abfahrt passt: gleiche
     * Abfahrtsminute, sonst die erste danach.
     *
     * @return ?array{xml:string,start:string,legs:int}
     */
    private function findTrip(string $from, string $to, int $ab): ?array
    {
        $jetzt = gmdate('Y-m-d\TH:i:s\Z');
        $xml = '<?xml version="1.0" encoding="UTF-8"?>'
            . '<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0"><OJPRequest><siri:ServiceRequest>'
            . "<siri:RequestTimestamp>$jetzt</siri:RequestTimestamp><siri:RequestorRef>train-maxxing</siri:RequestorRef>"
            . "<OJPTripRequest><siri:RequestTimestamp>$jetzt</siri:RequestTimestamp>"
            . '<Origin><PlaceRef><siri:StopPointRef>' . self::uic($from) . '</siri:StopPointRef><Name><Text>Start</Text></Name></PlaceRef>'
            . '<DepArrTime>' . gmdate('Y-m-d\TH:i:s\Z', $ab - 60) . '</DepArrTime></Origin>'
            . '<Destination><PlaceRef><siri:StopPointRef>' . self::uic($to) . '</siri:StopPointRef><Name><Text>Ziel</Text></Name></PlaceRef></Destination>'
            // OHNE ECHTZEIT: Die Fahrt geht unverändert an die Preisauskunft, und
            // die nimmt nur den reinen Fahrplan. Sonst HTTP 400, sobald ein Zug
            // Verspätung meldet. Die Reihenfolge der Felder schreibt das Schema vor.
            . '<Params><NumberOfResults>3</NumberOfResults><UseRealtimeData>none</UseRealtimeData><IncludeIntermediateStops>true</IncludeIntermediateStops></Params>'
            . '</OJPTripRequest></siri:ServiceRequest></OJPRequest></OJP>';
        $res = $this->post(rtrim((string) ($this->cfg['ojp_endpoint'] ?? self::OJP), '/'), (string) $this->cfg['token'], $xml);
        if (!$res['ok']) {
            return null;
        }
        return self::pickTrip((string) $res['body'], $ab);
    }

    /**
     * Aus einer OJPTripDelivery die Fahrt zur Abfahrt $ab, als rohes XML.
     *
     * @return ?array{xml:string,start:string,legs:int}
     */
    public static function pickTrip(string $body, int $ab): ?array
    {
        if (!preg_match_all('#<(?:ojp:)?Trip>.*?</(?:ojp:)?Trip>#s', $body, $m)) {
            return null;
        }
        $beste = null;
        foreach ($m[0] as $xml) {
            // Die Abfahrt des ersten Zuges, nicht StartTime: davor kann ein Fußweg liegen.
            if (!preg_match('#<(?:ojp:)?ServiceDeparture>\s*<(?:ojp:)?TimetabledTime>([^<]+)<#', $xml, $t)) {
                continue;
            }
            $start = strtotime($t[1]);
            if ($start === false || $start < $ab - 120) {
                continue;
            }
            $kandidat = ['xml' => $xml, 'start' => gmdate('c', $start), 'legs' => substr_count($xml, 'TimedLeg>') / 2, 'd' => $start - $ab];
            if ($beste === null || $kandidat['d'] < $beste['d']) {
                $beste = $kandidat;
            }
        }
        if ($beste === null) {
            return null;
        }
        unset($beste['d']);
        // Der Trip steht im Original im Namensraum ohne Präfix; mit "ojp:"
        // würde er in der Anfrage nicht passen.
        $beste['xml'] = str_replace(['<ojp:', '</ojp:'], ['<', '</'], $beste['xml']);
        $beste['legs'] = (int) $beste['legs'];
        return $beste;
    }

    public static function fareRequest(string $tripXml, bool $halbtax): string
    {
        $jetzt = gmdate('Y-m-d\TH:i:s\Z');
        $abo = $halbtax
            ? '<EntitlementProducts><EntitlementProduct><FareAuthorityRef>NOVA</FareAuthorityRef>'
                . '<EntitlementProductRef>HTA</EntitlementProductRef><EntitlementProductName>Halbtax</EntitlementProductName>'
                . '</EntitlementProduct></EntitlementProducts>'
            : '<EntitlementProducts/>';
        return '<?xml version="1.0" encoding="UTF-8"?>'
            . '<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0"><OJPRequest><siri:ServiceRequest>'
            . "<siri:RequestTimestamp>$jetzt</siri:RequestTimestamp><siri:RequestorRef>train-maxxing</siri:RequestorRef>"
            . "<OJPFareRequest><siri:RequestTimestamp>$jetzt</siri:RequestTimestamp>"
            . "<TripFareRequest>$tripXml</TripFareRequest>"
            . '<Params><FareAuthorityFilter>ch:1:NOVA</FareAuthorityFilter><PassengerCategory>Adult</PassengerCategory>'
            . '<FareClass>secondClass</FareClass><Traveller><PassengerCategory>Adult</PassengerCategory>' . $abo . '</Traveller></Params>'
            . '</OJPFareRequest></siri:ServiceRequest></OJPRequest></OJP>';
    }

    /**
     * Die Angebote einer OJPFareDelivery. Je Abschnittsbereich und Klasse
     * kann mehr als ein Produkt kommen; gezählt wird je Klasse die Summe
     * der günstigsten Produkte je Bereich.
     *
     * @return array<int,array{class:int,name:string,amount:float,currency:string,card:?string,authority:?string}>
     */
    public static function parseFares(string $body): array
    {
        $xml = @simplexml_load_string($body);
        if ($xml === false) {
            return [];
        }
        $bereiche = []; // "von-bis" => Klasse => Produkt
        foreach ($xml->xpath('//*[local-name()="TripFareResult"]') ?: [] as $r) {
            $txt = static fn(string $n): string => trim((string) ($r->xpath('.//*[local-name()="' . $n . '"]')[0] ?? ''));
            $bereich = $txt('FromLegIdRef') . '-' . $txt('ToLegIdRef');
            foreach ($r->xpath('.//*[local-name()="FareProduct"]') ?: [] as $p) {
                $f = static fn(string $n): string => trim((string) ($p->xpath('./*[local-name()="' . $n . '"]')[0] ?? ''));
                $preis = $f('Price');
                if (!is_numeric($preis)) {
                    continue;
                }
                $klasse = $f('FareClass') === 'firstClass' ? 1 : 2;
                $neu = [
                    'class'     => $klasse,
                    'name'      => $f('FareProductName') ?: 'Billett',
                    'amount'    => (float) $preis,
                    'currency'  => $f('Currency') ?: 'CHF',
                    'card'      => $f('RequiredCard') ?: null,
                    'authority' => $f('FareAuthorityText') ?: null,
                ];
                $alt = $bereiche[$bereich][$klasse] ?? null;
                if ($alt === null || $neu['amount'] < $alt['amount']) {
                    $bereiche[$bereich][$klasse] = $neu;
                }
            }
        }
        $out = [];
        foreach ([2, 1] as $klasse) {
            $teile = array_values(array_filter(array_map(static fn($b) => $b[$klasse] ?? null, $bereiche)));
            if ($teile === []) {
                continue;
            }
            $namen = array_values(array_unique(array_column($teile, 'name')));
            $out[] = [
                'class'     => $klasse,
                'name'      => implode(' + ', $namen),
                'amount'    => round(array_sum(array_column($teile, 'amount')), 2),
                'currency'  => $teile[0]['currency'],
                'card'      => $teile[0]['card'],
                'authority' => $teile[0]['authority'],
            ];
        }
        return $out;
    }

    private static function uic(string $id): string
    {
        return preg_replace('/\D/', '', $id) ?? '';
    }

    private function post(string $url, string $token, string $xml): array
    {
        $res = $this->http->request('POST', $url, [
            'Authorization' => 'Bearer ' . $token,
            'Content-Type'  => 'application/xml',
            'User-Agent'    => 'train-maxxing',
        ], $xml);
        $res['ok'] = ($res['ok'] ?? false) && ($res['status'] ?? 0) === 200;
        return $res;
    }
}
