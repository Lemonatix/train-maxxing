<?php
/**
 * DB API Marketplace - die offiziellen, schlüsselpflichtigen Schnittstellen
 * der Deutschen Bahn (developers.deutschebahn.com).
 *
 * ZWEI DINGE, die die übrigen Quellen nicht verlässlich liefern:
 *
 *   AUFZÜGE UND ROLLTREPPEN (FaSta). Ob der Aufzug zu Gleis 12 gerade geht,
 *   meldet die DB je Anlage - mit Lage, Beschreibung ("zu Gleis 5/6") und
 *   Zustand. Die Bahnhofsnummer, unter der FaSta sie führt, ist NICHT die
 *   EVA-Nummer; die Übersetzung liefert StaDa (München Hbf: EVA 8000261,
 *   Bahnhofsnummer 4234).
 *
 *   ECHTZEIT AN DER TAFEL (Timetables). Die Abfahrtstafel kommt von HAFAS,
 *   und die ÖBB-Quelle hat für deutsche Bahnhöfe oft nur den Fahrplan -
 *   gemessen um Mitternacht: Köln Hbf 0 von 30 Abfahrten mit Ist-Zeit,
 *   Berlin Hbf 0 von 30. Timetables ist die Quelle der Bahnhofsanzeiger
 *   selbst: je Stunde der Plan (`plan`), dazu alle bekannten Änderungen
 *   (`fchg`) - Ist-Zeit, Gleiswechsel, Ausfall, Verspätungsgrund.
 *
 * Schlüssel: config.local.php, 'dbapi' => client_id + api_key. Ohne ihn ist
 * isConfigured() falsch und nichts wird gefragt.
 */
final class DbApi
{
    private const ENDPOINT = 'https://apis.deutschebahn.com/db-api-marketplace/apis';

    /**
     * Verspätungsgründe der Timetables-API (Nachrichtencode -> Text), die
     * häufigsten. Die Liste stammt aus der Dokumentation der Schnittstelle
     * (IRIS); Codes, die hier fehlen, bleiben einfach weg.
     */
    private const GRUENDE = [
        2 => 'Polizeiliche Ermittlung', 3 => 'Feuerwehreinsatz an der Strecke',
        5 => 'Ärztliche Versorgung eines Fahrgastes', 7 => 'Personen im Gleis',
        8 => 'Notarzteinsatz am Gleis', 10 => 'Ausgebrochene Tiere im Gleis', 11 => 'Unwetter',
        13 => 'Pass- und Zollkontrolle', 15 => 'Beeinträchtigung durch Vandalismus',
        16 => 'Entschärfung einer Fliegerbombe', 17 => 'Beschädigung einer Brücke',
        18 => 'Umgestürzter Baum im Gleis', 19 => 'Unfall an einem Bahnübergang',
        20 => 'Tiere im Gleis', 21 => 'Warten auf Fahrgäste aus einem anderen Zug',
        22 => 'Witterungsbedingte Störung', 23 => 'Feuerwehreinsatz auf Bahngelände',
        24 => 'Verspätung im Ausland', 25 => 'Warten auf weitere Wagen',
        28 => 'Gegenstände im Gleis', 29 => 'Ersatzverkehr mit Bus ist eingerichtet',
        31 => 'Bauarbeiten', 32 => 'Verzögerung beim Ein-/Ausstieg',
        33 => 'Reparatur an der Oberleitung', 34 => 'Reparatur an einem Signal',
        35 => 'Streckensperrung', 36 => 'Reparatur am Zug', 37 => 'Reparatur an einem Wagen',
        38 => 'Reparatur an der Strecke', 39 => 'Anhängen von zusätzlichen Wagen',
        40 => 'Defektes Stellwerk', 41 => 'Technische Störung an einem Bahnübergang',
        42 => 'Außerplanmäßige Geschwindigkeitsbeschränkung',
        43 => 'Verspätung eines vorausfahrenden Zuges', 44 => 'Warten auf einen entgegenkommenden Zug',
        45 => 'Vorfahrt eines anderen Zuges', 46 => 'Vorfahrt eines anderen Zuges',
        47 => 'Verspätete Bereitstellung des Zuges', 48 => 'Verspätung aus vorheriger Fahrt',
        55 => 'Technische Störung an einem anderen Zug', 56 => 'Warten auf Fahrgäste aus einem Bus',
        57 => 'Zusätzlicher Halt zum Ein-/Ausstieg', 58 => 'Umleitung des Zuges',
        59 => 'Schnee und Eis', 60 => 'Reduzierte Geschwindigkeit wegen Sturm',
        61 => 'Türstörung', 62 => 'Behobene technische Störung am Zug',
        63 => 'Technische Untersuchung am Zug', 64 => 'Weichenstörung', 65 => 'Erdrutsch',
        66 => 'Hochwasser', 99 => 'Verzögerungen im Betriebsablauf',
    ];

    private Http $http;
    private array $cfg;
    private ?Cache $cache;

    /**
     * Der Cache ist hier mehr als Beschleunigung: der kostenlose Zugang
     * erlaubt 60 Timetables-Aufrufe je Minute, und München Hbf allein hat
     * vier EVA-Nummern (oben, zwei Flügelbahnhöfe, S-Bahn tief).
     */
    /** Text zu einem Verspätungsgrund-Code der DB, sonst null. */
    public static function reasonText(int $code): ?string
    {
        return self::GRUENDE[$code] ?? null;
    }

    public function __construct(Http $http, array $cfg, ?Cache $cache = null)
    {
        $this->http  = $http;
        $this->cfg   = $cfg;
        $this->cache = $cache;
    }

    /** Sind Schlüssel eingetragen? */
    public function isConfigured(): bool
    {
        return trim((string) ($this->cfg['client_id'] ?? '')) !== ''
            && trim((string) ($this->cfg['api_key'] ?? '')) !== '';
    }

    /** @return array<string,string> */
    private function headers(string $accept = 'application/json'): array
    {
        return [
            'DB-Client-Id' => (string) $this->cfg['client_id'],
            'DB-Api-Key'   => (string) $this->cfg['api_key'],
            'Accept'       => $accept,
        ];
    }

    private function base(): string
    {
        return rtrim((string) ($this->cfg['endpoint'] ?? self::ENDPOINT), '/');
    }

    // -----------------------------------------------------------------
    // Aufzüge und Rolltreppen
    // -----------------------------------------------------------------

    /**
     * Bahnhofsnummer und alle EVA-Nummern eines Bahnhofs (StaDa).
     *
     * EIN BAHNHOF, MEHRERE EVA-NUMMERN: München Hbf ist 8000261 oben, dazu
     * 8098261 und 8098262 für die Flügelbahnhöfe und 8098263 für die S-Bahn
     * tief. Die Tafel von HAFAS zeigt alle zusammen, Timetables jede einzeln -
     * ohne die Liste fehlte in München und Frankfurt fast die ganze S-Bahn.
     *
     * @return ?array{number:int,evas:string[]}
     */
    public function stationInfo(string $eva): ?array
    {
        $key = 'stada2:' . $eva;
        $hit = $this->cache?->get($key, 30 * 86400);
        if ($hit !== null) {
            return $hit['number'] === null ? null : $hit;
        }
        $res = $this->http->request('GET', $this->base() . '/station-data/v2/stations?eva=' . rawurlencode($eva), $this->headers());
        if (!$res['ok']) {
            return null;   // nicht merken: nächstes Mal wieder fragen
        }
        $st = $res['json']['result'][0] ?? null;
        $info = ['number' => null, 'evas' => []];
        if (is_array($st) && is_numeric($st['number'] ?? null)) {
            $evas = [];
            foreach ($st['evaNumbers'] ?? [] as $e) {
                if (is_numeric($e['number'] ?? null)) {
                    $evas[] = (string) $e['number'];
                }
            }
            $info = ['number' => (int) $st['number'], 'evas' => $evas !== [] ? $evas : [$eva]];
        }
        $this->cache?->set($key, $info);
        return $info['number'] === null ? null : $info;
    }

    /** Die Bahnhofsnummer (StaDa) zu einer EVA-Nummer, oder null. */
    public function stationNumber(string $eva): ?int
    {
        return $this->stationInfo($eva)['number'] ?? null;
    }

    /**
     * Aufzüge und Rolltreppen eines Bahnhofs mit ihrem Zustand.
     *
     * @return array{ok:bool,error:?string,data:array<int,array<string,mixed>>}
     */
    public function facilities(int $stationNumber): array
    {
        $res = $this->http->request('GET', $this->base() . '/fasta/v2/stations/' . $stationNumber, $this->headers());
        if (!$res['ok'] || !is_array($res['json'])) {
            return ['ok' => false, 'error' => 'FaSta: HTTP ' . $res['status'], 'data' => []];
        }
        return ['ok' => true, 'error' => null, 'data' => self::mapFacilities($res['json']['facilities'] ?? [])];
    }

    /** @return array<int,array<string,mixed>> */
    public static function mapFacilities(array $roh): array
    {
        $out = [];
        foreach ($roh as $f) {
            $typ = strtoupper((string) ($f['type'] ?? ''));
            if ($typ !== 'ELEVATOR' && $typ !== 'ESCALATOR') {
                continue;
            }
            $zustand = strtoupper((string) ($f['state'] ?? 'UNKNOWN'));
            $out[] = [
                'id'          => (string) ($f['equipmentnumber'] ?? ''),
                'type'        => $typ === 'ELEVATOR' ? 'elevator' : 'escalator',
                'state'       => in_array($zustand, ['ACTIVE', 'INACTIVE'], true) ? strtolower($zustand) : 'unknown',
                'description' => trim((string) ($f['description'] ?? '')),
                'explanation' => self::explain((string) ($f['stateExplanation'] ?? '')),
                'lat'         => isset($f['geocoordY']) ? (float) $f['geocoordY'] : null,
                'lon'         => isset($f['geocoordX']) ? (float) $f['geocoordX'] : null,
            ];
        }
        return $out;
    }

    /**
     * Der Grund steht bei FaSta als englisches Stichwort ("not available",
     * "under construction"). Bekannte auf Deutsch, der Rest fällt weg.
     */
    private static function explain(string $grund): string
    {
        return [
            'not available'            => 'außer Betrieb',
            'under construction'       => 'wird erneuert',
            'under maintenance'        => 'in Wartung',
            'monitoring disrupted'     => 'Zustand unsicher (Überwachung gestört)',
            'monitoring not available' => 'Zustand unbekannt',
            'available'                => '',
        ][strtolower(trim($grund))] ?? '';
    }

    /**
     * Den Zustand der DB auf die Treppen und Aufzüge aus OSM legen.
     *
     * Zugeordnet wird über die Lage: gleiche Art, höchstens 35 m entfernt,
     * die nächste gewinnt. Was keinem OSM-Verbinder zuzuordnen ist und
     * gerade nicht geht, kommt in die Liste `outages` - ein defekter Aufzug
     * bleibt wichtig, auch wenn OSM ihn nicht kennt.
     *
     * @param array<int,array<string,mixed>> $connectors aus Overpass::stationData()
     * @param array<int,array<string,mixed>> $facilities aus facilities()
     * @return array{connectors:array,outages:array}
     */
    public static function applyFacilities(array $connectors, array $facilities): array
    {
        $vergeben = [];
        $outages = [];
        foreach ($facilities as $f) {
            $best = null;
            $bestM = 35.0;
            if ($f['lat'] !== null && $f['lon'] !== null) {
                foreach ($connectors as $i => $c) {
                    if (($c['type'] ?? '') !== $f['type'] || isset($vergeben[$i]) || !isset($c['pos'])) {
                        continue;
                    }
                    $m = Walks::distance($f['lat'], $f['lon'], (float) $c['pos'][0], (float) $c['pos'][1]);
                    if ($m < $bestM) {
                        $bestM = $m;
                        $best = $i;
                    }
                }
            }
            if ($best !== null) {
                $vergeben[$best] = true;
                $connectors[$best]['state'] = $f['state'];
                if ($f['description'] !== '') {
                    $connectors[$best]['description'] = $f['description'];
                }
                if ($f['explanation'] !== '') {
                    $connectors[$best]['stateText'] = $f['explanation'];
                }
            }
            if ($f['state'] === 'inactive') {
                $outages[] = [
                    'type'        => $f['type'],
                    'description' => $f['description'],
                    'explanation' => $f['explanation'],
                    'onMap'       => $best !== null,
                ];
            }
        }
        return ['connectors' => $connectors, 'outages' => $outages];
    }

    // -----------------------------------------------------------------
    // OpenBoards: Echtzeit für die Tafel (Nachfolger von Timetables)
    // -----------------------------------------------------------------

    /**
     * Abfahrten oder Ankünfte eines Bahnhofs aus OpenBoards, im selben
     * Format wie board() - enrichBoard() merkt keinen Unterschied.
     *
     * OpenBoards löst die Timetables-API ab (Abschaltung vrsl. Mitte 2027).
     * Eine Abfrage statt Plan je Stunde plus Änderungen je EVA-Nummer, JSON
     * statt XML, und der Bahnhof samt S-Bahn tief und Flügelbahnhöfen kommt
     * von selbst mit (meta.consideredStopPlaces). Höchstens 50 Einträge je
     * Verkehrsmittel; das Zeitfenster geht über timeStart/timeEnd.
     *
     * @return array{ok:bool,error:?string,data:array<int,array<string,mixed>>}
     */
    public function openBoard(string $eva, int $von, int $bis, bool $arrivals): array
    {
        $art = $arrivals ? 'arrivals' : 'departures';
        $key = 'ob:' . $art . ':' . $eva . ':' . intdiv($von, 60) . ':' . intdiv($bis - $von, 60);
        $hit = $this->cache?->get($key, 60);
        if ($hit !== null) {
            return ['ok' => true, 'error' => null, 'data' => $hit];
        }
        $res = $this->http->postJson($this->base() . '/open-boards/v1/' . $art, self::boardQuery($eva, $von, $bis), $this->headers());
        $json = $res['ok'] ? json_decode((string) $res['body'], true) : null;
        if (!is_array($json) || !isset($json[$art])) {
            return ['ok' => false, 'error' => 'OpenBoards: HTTP ' . ($res['status'] ?? 0), 'data' => []];
        }
        $data = self::parseOpenBoard($json, $arrivals);
        $this->cache?->set($key, $data);
        return ['ok' => true, 'error' => null, 'data' => $data];
    }

    /** Der Körper einer OpenBoards-Anfrage für ein Zeitfenster. */
    private static function boardQuery(string $eva, int $von, int $bis): array
    {
        $tz = new DateTimeZone('Europe/Berlin');
        $iso = static fn(int $t): string => (new DateTimeImmutable('@' . $t))->setTimezone($tz)->format('c');
        return [
            'stopPlaceOrStation'         => ['evaNumbers' => [$eva]],
            'timeWindow'                 => ['timeStart' => $iso($von), 'timeEnd' => $iso($bis)],
            'maxViaStops'                => 0,
            'maxEntriesPerTransportType' => 50,
            'languages'                  => ['deu'],
        ];
    }

    /**
     * Eine OpenBoards-Antwort in das Format von parseStops(): je Fahrt
     * Gattung, Nummer und unter 'ar' bzw. 'dp' Plan- und Ist-Zeit, Plan- und
     * Ist-Gleis, Linie, Ausfall und Verspätungsgründe.
     *
     * @return array<int,array<string,mixed>>
     */
    public static function parseOpenBoard(array $json, bool $arrivals): array
    {
        $gruende = [];
        foreach ((array) ($json['messages']['risCauseCodes'] ?? []) as $m) {
            $text = (string) ($m['descriptions'][0]['text'] ?? '');
            if ($text !== '' && isset($m['messageID'])) {
                $gruende[(int) $m['messageID']] = $text;
            }
        }
        $out = [];
        foreach ((array) ($json[$arrivals ? 'arrivals' : 'departures'] ?? []) as $x) {
            $tr = $x['transport'] ?? $x['journeyInfo']['transportAtStart'] ?? [];
            $warum = [];
            foreach ((array) ($x['messages'] ?? []) as $id) {
                if (isset($gruende[(int) $id])) {
                    $warum[] = $gruende[(int) $id];
                }
            }
            $halt = array_filter([
                'pt'        => self::isoMinute($x['timeSchedule'] ?? null),
                'ct'        => self::isoMinute($x['time'] ?? null),
                'pp'        => $x['platformSchedule']['name'] ?? null,
                'cp'        => $x['platform']['name'] ?? null,
                'line'      => $tr['line']['name'] ?? null,
                'cancelled' => !empty($x['cancelled']) ? true : null,
                'reasons'   => $warum !== [] ? array_values(array_unique($warum)) : null,
            ], static fn($v) => $v !== null);
            $out[] = [
                'id'       => (string) ($x[$arrivals ? 'arrivalId' : 'departureId'] ?? ($x['journeyId'] ?? '')),
                'category' => (string) ($tr['category'] ?? ''),
                'number'   => (string) ($tr['journeyNumber'] ?? ''),
                $arrivals ? 'ar' : 'dp' => $halt,
            ];
        }
        return $out;
    }

    /** So weit im Voraus und so lange nach der Planankunft wird gefragt. */
    private const TAFEL_VORAUS = 10800;
    private const TAFEL_NACH = 900;

    /**
     * Die erwartete Ankunft an jedem Halt von der Tafel in einen Zuglauf.
     *
     * ÖBB und bahn.de kennen kein "zu früh": sie melden dann die Planzeit
     * als Ist-Zeit. ICE 1064 stand am 22.12.2026 um 18:56 in Offenburg,
     * beide sagten 19:00. Die Tafel (OpenBoards) hat die wirkliche Ankunft
     * und auch die Prognose für die Halte danach.
     *
     * Gefragt wird nur an deutschen Halten der nächsten drei Stunden, alle
     * gleichzeitig, höchstens acht je Aufruf: wo der Zug gerade ist, jede
     * Minute, weiter voraus alle fünf. Vergangene Halte einmal: die Tafel
     * kennt sie noch nach Stunden, und wer die Verfolgung erst später
     * öffnet, sähe dort sonst "pünktlich". Die letzte Auskunft bleibt
     * gemerkt. Was der Lauf schon abweichend weiß, bleibt.
     *
     * @param array<string,mixed> $lauf Zuglauf wie von OebbHafas::journeyDetails()
     */
    public function expectedArrivals(array $lauf, int $now): array
    {
        $num = trim((string) ($lauf['trainNumber'] ?? ''));
        if ($num === '' || $this->cache === null || !$this->isConfigured()) {
            return $lauf;
        }
        $url = $this->base() . '/open-boards/v1/arrivals';
        $halte = [];   // Halt => [Cache-Schlüssel, Planankunft, gemerkte Auskunft]
        $offen = [];   // Halt => Abstand der Planankunft zu jetzt
        foreach ((array) ($lauf['stops'] ?? []) as $i => $s) {
            $eva  = (string) ($s['id'] ?? '');
            $plan = strtotime((string) ($s['arrival'] ?? ''));
            $real = strtotime((string) ($s['arrivalReal'] ?? ''));
            if (!preg_match('/^80\d{5}$/', $eva) || $plan === false || !empty($s['cancelled'])
                || ($real !== false && $real !== $plan)) {
                continue;
            }
            $key = 'tafelan:' . $num . ':' . $eva . ':' . $plan;
            $alt = $this->cache->get($key, 43200);
            $alt = (is_array($alt) ? $alt : []) + ['um' => 0, 'ct' => null, 'fehler' => 0];
            $halte[$i] = [$key, $plan, $alt];
            $faellig = $plan < $now - self::TAFEL_NACH
                ? $plan > $now - 43200 && (int) $alt['um'] < $plan + self::TAFEL_NACH
                : $plan <= $now + self::TAFEL_VORAUS
                    && $now - (int) $alt['um'] >= ($plan <= $now + self::TAFEL_NACH ? 60 : 300);
            if ($faellig && $now - (int) $alt['fehler'] >= 60) {
                $offen[$i] = abs($plan - $now);
            }
        }
        // Zuerst, wo der Zug gerade ist - der Rest kommt beim nächsten Mal.
        asort($offen);
        $koerper = [];
        foreach (array_slice($offen, 0, 8, true) as $i => $_) {
            $koerper[$i] = self::boardQuery((string) $lauf['stops'][$i]['id'], $halte[$i][1] - 1200, $halte[$i][1] + 120);
        }
        $antworten = $this->http->getJsonAll(array_map(static fn() => $url, $koerper), $this->headers(), 8, $koerper);
        foreach ($antworten as $i => $r) {
            [$key, $plan, $alt] = $halte[$i];
            // Schweigt die Quelle, gilt die letzte Auskunft weiter, und nach
            // einer Minute wird noch einmal gefragt.
            $da = $r['ok'] && is_array($r['json']);
            $neu = ['um' => $da ? $now : $alt['um'], 'ct' => $alt['ct'], 'fehler' => $da ? 0 : $now];
            foreach ($da ? self::parseOpenBoard($r['json'], true) : [] as $e) {
                if ($e['number'] === $num && strtotime((string) ($e['ar']['pt'] ?? '')) === $plan) {
                    $neu['ct'] = $e['ar']['ct'] ?? $alt['ct'];
                    break;
                }
            }
            $halte[$i][2] = $neu;
            $this->cache->set($key, $neu);
        }
        foreach ($halte as $i => [, $plan, $wert]) {
            $ist = is_string($wert['ct']) ? strtotime($wert['ct']) : false;
            if ($ist !== false) {
                $lauf['stops'][$i]['arrivalReal'] = $wert['ct'];
                $lauf['stops'][$i]['delay'] = intdiv($ist, 60) - intdiv($plan, 60);
                $lauf['hasRealtime'] = true;
            }
        }
        return $lauf;
    }

    /** ISO-Zeit mit Sekunden auf die Minute, wie time() sie liefert. */
    private static function isoMinute(?string $t): ?string
    {
        $ts = $t !== null ? strtotime($t) : false;
        return $ts === false ? null
            : (new DateTimeImmutable('@' . $ts))->setTimezone(new DateTimeZone('Europe/Berlin'))->format('Y-m-d\TH:i:sP');
    }

    // -----------------------------------------------------------------
    // Timetables: Echtzeit für die Tafel (alt, Rückfall bis zur Abschaltung)
    // -----------------------------------------------------------------

    /**
     * Plan und Änderungen eines Bahnhofs für ein Zeitfenster, je Halt ein
     * Eintrag mit Ankunft und Abfahrt.
     *
     * @return array{ok:bool,error:?string,data:array<int,array<string,mixed>>}
     */
    public function board(string $eva, int $von, int $bis): array
    {
        $evas = array_slice($this->stationInfo($eva)['evas'] ?? [$eva], 0, 4);
        $tz = new DateTimeZone('Europe/Berlin');

        // Der Plan einer Stunde ändert sich kaum - eine halbe Stunde gemerkt.
        // Die Änderungen dagegen nur eine Minute.
        $teile = [];   // Cache-Schlüssel => [url, Haltbarkeit]
        foreach ($evas as $e) {
            for ($t = $von - ($von % 3600); $t <= $bis; $t += 3600) {
                $d = (new DateTimeImmutable('@' . $t))->setTimezone($tz);
                $teile['ttplan:' . $e . ':' . $d->format('ymdH')] = [
                    $this->base() . '/timetables/v1/plan/' . $e . '/' . $d->format('ymd') . '/' . $d->format('H'), 1800,
                ];
            }
            $teile['ttfchg:' . $e] = [$this->base() . '/timetables/v1/fchg/' . $e, 60];
        }

        $geparst = [];
        $offen = [];
        foreach ($teile as $key => [$url, $ttl]) {
            $hit = $this->cache?->get($key, $ttl);
            if ($hit !== null) {
                $geparst[$key] = $hit;
            } else {
                $offen[$key] = $url;
            }
        }
        $fehler = null;
        foreach ($offen === [] ? [] : $this->http->getJsonAll($offen, $this->headers('application/xml')) as $key => $r) {
            if (!$r['ok']) {
                $fehler ??= 'Timetables: HTTP ' . $r['status'];
                continue;
            }
            $geparst[$key] = self::parseStops($r['body']);
            $this->cache?->set($key, $geparst[$key]);
        }

        $plan = [];
        $aenderung = [];
        foreach ($geparst as $key => $halte) {
            $ist = str_starts_with($key, 'ttfchg:');
            foreach ($halte as $id => $h) {
                if ($ist) {
                    $aenderung[$id] = $h;
                } else {
                    $plan[$id] = $h;
                }
            }
        }
        if ($plan === []) {
            return ['ok' => false, 'error' => $fehler ?? 'Timetables: kein Plan', 'data' => []];
        }
        return ['ok' => true, 'error' => null, 'data' => array_values(self::merge($plan, $aenderung))];
    }

    /**
     * Die <s>-Einträge einer Timetables-Antwort.
     *
     * @return array<string,array<string,mixed>> nach id
     */
    public static function parseStops(string $xml): array
    {
        if (trim($xml) === '') {
            return [];
        }
        $prev = libxml_use_internal_errors(true);
        $doc = simplexml_load_string($xml);
        libxml_use_internal_errors($prev);
        if ($doc === false) {
            return [];
        }
        $out = [];
        foreach ($doc->s as $s) {
            $id = (string) $s['id'];
            if ($id === '') {
                continue;
            }
            $e = ['id' => $id];
            if (isset($s->tl)) {
                $e['category'] = (string) $s->tl['c'];
                $e['number']   = (string) $s->tl['n'];
            }
            foreach (['ar', 'dp'] as $art) {
                if (!isset($s->{$art})) {
                    continue;
                }
                $x = $s->{$art};
                $gruende = [];
                foreach ($x->m as $m) {
                    if ((string) $m['t'] === 'd' && isset(self::GRUENDE[(int) $m['c']])) {
                        $gruende[] = self::GRUENDE[(int) $m['c']];
                    }
                }
                $e[$art] = array_filter([
                    'pt' => self::time((string) $x['pt']),
                    'ct' => self::time((string) $x['ct']),
                    'pp' => (string) $x['pp'] !== '' ? (string) $x['pp'] : null,
                    'cp' => (string) $x['cp'] !== '' ? (string) $x['cp'] : null,
                    'line' => (string) $x['l'] !== '' ? (string) $x['l'] : null,
                    // cs="c": fällt aus. cs="a": zusätzlicher Halt.
                    'cancelled' => (string) $x['cs'] === 'c' ? true : null,
                    'reasons' => $gruende !== [] ? array_values(array_unique($gruende)) : null,
                ], static fn($v) => $v !== null);
            }
            $out[$id] = $e;
        }
        return $out;
    }

    /** Plan und Änderungen zusammenführen: die Änderung gewinnt. */
    private static function merge(array $plan, array $aenderung): array
    {
        foreach ($aenderung as $id => $c) {
            if (!isset($plan[$id])) {
                continue;
            }
            foreach (['ar', 'dp'] as $art) {
                if (isset($c[$art], $plan[$id][$art])) {
                    $plan[$id][$art] = $c[$art] + $plan[$id][$art];
                }
            }
        }
        return $plan;
    }

    /** "2609290021" (JJMMTTHHMM, Ortszeit) -> ISO 8601. */
    private static function time(string $t): ?string
    {
        if (!preg_match('/^\d{10}$/', $t)) {
            return null;
        }
        $d = DateTimeImmutable::createFromFormat('ymdHi', $t, new DateTimeZone('Europe/Berlin'));
        return $d === false ? null : $d->format('Y-m-d\TH:i:sP');
    }

    /**
     * Eine HAFAS-Tafel um die Ist-Daten der DB ergänzen.
     *
     * Derselbe Zug: gleiche Zugnummer und Planzeit auf die Minute - oder, wo
     * HAFAS keine Nummer hat (S-Bahn), gleiche Linie und Planminute. Die
     * DB ergänzt nur, was HAFAS nicht weiß: Ist-Zeit, neues Gleis, Ausfall,
     * Grund. Was HAFAS schon hat, bleibt.
     *
     * @param array<int,array<string,mixed>> $entries Tafel im Format von OebbHafas::stationBoard()
     * @param array<int,array<string,mixed>> $db      aus board()
     */
    public static function enrichBoard(array $entries, array $db, bool $arrivals): array
    {
        $art = $arrivals ? 'ar' : 'dp';
        $norm = static fn(?string $s): string => mb_strtolower(str_replace(' ', '', (string) $s));
        $nachNummer = [];
        $nachLinie = [];
        foreach ($db as $s) {
            $x = $s[$art] ?? null;
            if ($x === null || !isset($x['pt'])) {
                continue;
            }
            $minute = intdiv((int) strtotime($x['pt']), 60);
            if (($s['number'] ?? '') !== '') {
                $nachNummer[$s['number'] . '|' . $minute] = $x;
            }
            if (($x['line'] ?? '') !== '') {
                $nachLinie[$norm($x['line']) . '|' . $minute] = $x;
            }
        }
        $treffer = 0;
        foreach ($entries as $i => $e) {
            $minute = intdiv((int) strtotime((string) ($e['planned'] ?? '')), 60);
            $x = $nachNummer[($e['trainNumber'] ?? '') . '|' . $minute]
                ?? $nachLinie[$norm($e['line'] ?? '') . '|' . $minute]
                ?? null;
            if ($x === null) {
                continue;
            }
            $treffer++;
            if (($e['real'] ?? null) === null && isset($x['ct'])) {
                $entries[$i]['real'] = $x['ct'];
                $entries[$i]['delay'] = (int) round((strtotime($x['ct']) - strtotime((string) $e['planned'])) / 60);
            }
            if (isset($x['cp']) && $x['cp'] !== ($x['pp'] ?? null)) {
                $entries[$i]['platform'] = $x['cp'];
                $entries[$i]['platformChanged'] = true;
            } elseif (($e['platform'] ?? null) === null && isset($x['pp'])) {
                $entries[$i]['platform'] = $x['pp'];
            }
            if (!empty($x['cancelled'])) {
                $entries[$i]['cancelled'] = true;
            }
            if (!empty($x['reasons']) && empty($e['remarks'])) {
                $entries[$i]['remarks'] = array_slice($x['reasons'], 0, 2);
            }
            $entries[$i]['source'] = trim(($e['source'] ?? 'hafas') . '+db', '+');
        }
        return ['entries' => $entries, 'matched' => $treffer];
    }
}
