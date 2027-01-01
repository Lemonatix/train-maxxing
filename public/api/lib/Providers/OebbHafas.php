<?php
/**
 * ÖBB HAFAS (fahrplan.oebb.at/bin/mgate.exe).
 *
 * Das ist unsere primäre Fahrplanquelle für CH/DE/AT. Sie liefert:
 *   - Verbindungen mit Zeiten, Dauer, Umstiegen
 *   - Zuggattung (ICE, RJX, EC, IC, NJ, ...) und Zugnummer  -> Basis für den Nerd-Mode
 *   - Ländercode pro Station                               -> Basis für Abo-Anteile (GA/Klimaticket)
 *
 * Sie liefert bewusst KEINE Preise: das HAFAS-Tarifobjekt enthält bei ÖBB nur
 * einen Deeplink in den Ticketshop. Preise kommen aus dem DB-Provider bzw. der
 * Schätzung in Fares.php.
 */
final class OebbHafas
{
    /**
     * HAFAS-Produktklassen als Bitmaske: 1 = Hochgeschwindigkeit (ICE/RJX),
     * 2 = Nachtzug, 4 = IC/EC. Alles zusammen kennzeichnet einen Fernbahnhof.
     */
    private const CLS_LONG_DISTANCE = 1 | 2 | 4;

    /** Stützpunkte je Abschnitt mindestens; längere bekommen einen je Kilometer (geometryOf). */
    private const MAX_GEOMETRY_POINTS = 60;

    /** Dasselbe für einen ganzen Zuglauf - er ist oft fünfmal so lang. */
    private const MAX_RUN_GEOMETRY_POINTS = 400;

    /** Länder, deren Baustellen hier interessieren. */
    private const DACH = ['de', 'at', 'ch'];

    /** Die ersten beiden Ziffern einer UIC-Stationsnummer als Ländercode. */
    private const UIC_COUNTRY = ['80' => 'de', '81' => 'at', '85' => 'ch'];

    /**
     * Ab wie vielen Tagen eine Meldung als Baustelle gilt.
     *
     * Darunter ist es eine Störung: eine Weichenstörung am Dienstag gehört
     * nicht in eine Übersicht, die zeigen soll, wo im Netz gerade groß
     * gebaut wird. Eine Woche trennt beides sauber.
     */
    private const MIN_DAYS = 7;

    /** Zeichen, nach denen der Meldungstext in der Liste abgeschnitten wird. */
    private const MAX_TEXT = 130;

    /**
     * HAFAS-Produktklassen auf die Gattungsnamen der DB abbilden.
     * Nur so lassen sich Treffer beider Quellen gleich bewerten - sonst
     * gewinnt ein österreichischer Dorfhalt gegen einen Münchner
     * U-Bahn-Knoten, bloß weil er pauschal eingestuft wurde.
     */
    private const CLS_TO_PRODUCT = [
        1    => 'ICE',
        2    => 'BUS',
        4    => 'EC_IC',
        8    => 'EC_IC',
        16   => 'REGIONAL',
        32   => 'SBAHN',
        64   => 'BUS',
        256  => 'UBAHN',
        512  => 'TRAM',
        4096 => 'REGIONAL',
    ];

    /** @return string[] */
    private static function productsFromCls(int $pCls): array
    {
        $out = [];
        foreach (self::CLS_TO_PRODUCT as $bit => $name) {
            if (($pCls & $bit) !== 0) {
                $out[$name] = true;
            }
        }
        return array_keys($out);
    }

    private Http $http;
    private array $cfg;

    public function __construct(Http $http, array $cfg)
    {
        $this->http = $http;
        $this->cfg  = $cfg;
    }

    /**
     * Große Bauarbeiten und Störungen im Netz (HAFAS Information Manager).
     *
     * Liefert Meldungen mit betroffenem ABSCHNITT (von-Ort, bis-Ort),
     * Gültigkeitszeitraum und Koordinaten - also genau das, was sich auf
     * einer Karte darstellen lässt: welche Strecke ist wie lange betroffen.
     *
     * WAS HIER RAUSFAELLT, und warum: HimSearch liefert alles, was im
     * Betrieb gerade Bestand hat - vom mehrmonatigen Streckenumbau bis zum
     * nicht barrierefreien Bahnsteig. Für eine Übersicht "wo wird gerade
     * groß gebaut" ist das zu fein. Deshalb drei Siebe:
     *
     *   1. KATEGORIE. HAFAS trennt Betriebsmeldungen (1-3: Störung,
     *      Bauarbeiten, Ausfall) von Reisehinweisen (4). Ohne diesen Filter
     *      stehen 117 "ACHTUNG: Starker Reisetag"-Hinweise in der Liste.
     *   2. LAND. Diese Instanz gehört der ÖBB und kennt auch Meldungen aus
     *      Ungarn, Slowenien und Italien. Hier interessiert der
     *      deutschsprachige Raum.
     *   3. DAUER. Was in wenigen Tagen vorbei ist, ist keine Baustelle,
     *      sondern eine Störung. Siehe MIN_DAYS.
     *
     * ABDECKUNG: Der Schwerpunkt liegt bei Österreich - nachgemessen über
     * 500 Meldungen: 452 mit österreichischem, 17 mit deutschem und 9 mit
     * schweizerischem Anfangsbahnhof. Eine deutschlandweite Quelle braucht
     * einen eigenen Provider; im README steht, was dafür nötig wäre.
     *
     * @param int $days Vorausschau in Tagen
     * @return array{ok:bool,error:?string,data:array}
     */
    public function works(int $days = 30, int $max = 500): array
    {
        $res = $this->call('HimSearch', [
            'dateB'  => date('Ymd'),
            'dateE'  => date('Ymd', strtotime('+' . max(1, $days) . ' days')),
            'timeB'  => '000000',
            'timeE'  => '235900',
            // Hoch angesetzt, weil die Auswahl weiter unten stattfindet: von
            // 500 Meldungen bleiben nach Kategorie, Land, Dauer und
            // Entdoppelung rund drei Dutzend übrig.
            'maxNum' => max(1, min(500, $max)),
            // Der STRECKENVERLAUF des betroffenen Abschnitts, nicht nur seine
            // Endpunkte. Ohne ihn bleibt der Karte nur eine gerade Linie
            // zwischen zwei Bahnhöfen - und die läuft quer durchs Gelände,
            // wo die Schiene einen Bogen macht.
            //
            // Der Schalter gehört in 'req', nicht in 'cfg': dort quittiert
            // ihn HAFAS mit "Parse fail".
            'getPolyline' => true,
        ]);
        if (!$res['ok']) {
            return $res;
        }

        $body   = $res['data']['res'] ?? [];
        $common = $body['common'] ?? [];
        $locL   = $common['locL'] ?? [];
        $catL   = $common['himMsgCatL'] ?? [];
        $edgeL  = $common['himMsgEdgeL'] ?? [];
        $out    = [];

        foreach (($body['msgL'] ?? []) as $m) {
            $catId = null;
            foreach ($m['catRefL'] ?? [] as $ci) {
                $catId = $catL[$ci]['id'] ?? null;
                if ($catId !== null) {
                    break;
                }
            }
            if ($catId === null || $catId < 1 || $catId > 3) {
                continue;
            }

            $from = $locL[$m['fLocX'] ?? -1] ?? null;
            $to   = $locL[$m['tLocX'] ?? -1] ?? null;
            if ($from === null || $to === null) {
                continue;
            }

            // Bei grenzüberschreitenden Abschnitten zählt die Seite, die
            // hierher gehört: Villach-Jesenice ist für uns eine
            // österreichische Baustelle, keine slowenische.
            $land = self::country($from);
            if (!in_array($land, self::DACH, true)) {
                $land = self::country($to);
            }
            if (!in_array($land, self::DACH, true)) {
                continue;
            }

            $head = Text::plain((string) ($m['head'] ?? ''));
            if ($head === '') {
                continue;
            }

            $start = self::himDate($m['sDate'] ?? null);
            $end   = self::himDate($m['eDate'] ?? null);
            if (!self::longEnough($start, $end)) {
                continue;
            }
            if (self::trainSpecific($head, Text::plain((string) ($m['text'] ?? '')))) {
                continue;
            }

            $out[] = [
                'id'    => (string) ($m['hid'] ?? ($head . $land)),
                'title' => $head,
                // HAFAS liefert den Text mit HTML-Fragmenten; die Anzeige
                // setzt alles per textContent, also hier schon bereinigen -
                // und kürzen, siehe summarise().
                'text'  => self::summarise(Text::plain((string) ($m['text'] ?? '')), $head),
                'from'  => self::worksPlace($from),
                'to'    => self::worksPlace($to),
                'start' => $start,
                'end'   => $end,
                'country'  => $land,
                'geometry' => $this->worksGeometry($m, $edgeL, $common),
                'category' => (int) $catId,
                'products' => self::productsFromCls((int) ($m['prod'] ?? 0)),
                // Fährt hier Fernverkehr? Zwei Wege dorthin, weil HAFAS die
                // Produktklasse der MELDUNG in vier von fünf Fällen auf
                // null lässt: dann entscheiden die beiden Endbahnhöfe.
                'longDistance' => self::isLongDistance($m, $from, $to),
            ];
        }

        return ['ok' => true, 'error' => null, 'data' => self::mergeDuplicates($out)];
    }

    /**
     * Eine Meldung zu EINEM Zug, keine Baustelle: "Dieser Zug wird zwischen
     * Nürnberg Hbf und Linz Hbf umgeleitet." Von und Nach sind dann Start und
     * Ziel des Zuges - auf der Karte stand eine Baustelle von Nürnberg bis
     * Wien. Ebenso Folgen von Bauarbeiten der DB ("DB-Bauarbeiten - ..."):
     * die Baustelle selbst liegt in Deutschland und kommt von strecken.info.
     */
    public static function trainSpecific(string $head, string $text): bool
    {
        return (bool) preg_match('/^\s*(Dieser|Diese) Zug/iu', $text)
            || (bool) preg_match('/^\s*DB-Bauarbeiten\b/u', $head)
            || str_contains($text, 'Bauarbeiten der Deutschen Bahn');
    }

    /**
     * Streckenverlauf des betroffenen Abschnitts.
     *
     * Eine Meldung verweist über `edgeRefL` auf ein oder mehrere Kanten des
     * Netzes; jede Kante bringt ihren eigenen Polylinienzug mit. Aneinander-
     * gehängt ergibt das den tatsächlichen Verlauf - bei einer Sperrung
     * über mehrere Betriebsstellen also den ganzen Zug der Strecke, nicht
     * die Luftlinie zwischen erstem und letztem Bahnhof.
     *
     * @return array<int,array{0:float,1:float}>
     */
    private function worksGeometry(array $msg, array $edgeL, array $common): array
    {
        $points = [];
        foreach ($msg['edgeRefL'] ?? [] as $ei) {
            $edge = $edgeL[$ei] ?? null;
            if ($edge === null || !isset($edge['polyG'])) {
                continue;
            }
            foreach ($this->geometryOf($edge, $common) as $p) {
                $points[] = $p;
            }
        }
        return $this->thin($points, self::MAX_GEOMETRY_POINTS);
    }

    /** Ländercode einer HAFAS-Station, klein geschrieben. */
    private static function country(array $loc): string
    {
        $code = strtolower((string) (($loc['countryCodeL'] ?? [])[0] ?? ''));
        if ($code !== '') {
            return $code;
        }
        // Rückfallebene: die ersten beiden Ziffern der UIC-Nummer sind der
        // Ländercode - 80 Deutschland, 81 Österreich, 85 Schweiz.
        return self::UIC_COUNTRY[substr((string) ($loc['extId'] ?? ''), 0, 2)] ?? '';
    }

    /**
     * Fährt auf dem betroffenen Abschnitt Fernverkehr?
     *
     * Erst die Produktklasse der Meldung selbst - die ist eindeutig, steht
     * aber nur bei rund einem Fünftel der Meldungen. Sonst entscheiden die
     * Endbahnhöfe: sind BEIDE Fernverkehrshalte, liegt der Abschnitt auf
     * einer Fernverkehrsstrecke. Nur einer reicht nicht, sonst zählt jede
     * Nebenbahn mit, die irgendwo in einen Hauptbahnhof mündet.
     */
    private static function isLongDistance(array $msg, array $from, array $to): bool
    {
        $prod = (int) ($msg['prod'] ?? 0);
        if ($prod !== 0) {
            return ($prod & self::CLS_LONG_DISTANCE) !== 0;
        }
        return ((int) ($from['pCls'] ?? 0) & self::CLS_LONG_DISTANCE) !== 0
            && ((int) ($to['pCls'] ?? 0) & self::CLS_LONG_DISTANCE) !== 0;
    }

    /** Dauert die Meldung lange genug, um eine Baustelle zu sein? */
    private static function longEnough(?string $start, ?string $end): bool
    {
        if ($end === null) {
            return true; // ohne Enddatum: im Zweifel behalten
        }
        $von = strtotime($start ?? 'today') ?: time();
        $bis = strtotime($end);
        if ($bis === false) {
            return true;
        }
        return ($bis - $von) >= self::MIN_DAYS * 86400;
    }

    /**
     * Dieselbe Baustelle, mehrfach gemeldet, zu einem Eintrag.
     *
     * HAFAS meldet je Linie, je Richtung und je Zeitabschnitt neu:
     * Wampersdorf-Ebenfurth stand viermal in der Liste, wortgleich, nur mit
     * anderen Datumsgrenzen. Der Schlüssel ignoriert deshalb sowohl die
     * Richtung (Hartberg-Fehring ist dieselbe Sperrung wie
     * Fehring-Hartberg) als auch den Zeitraum - und der zusammengefasste
     * Eintrag bekommt den weitesten Zeitraum aller Einzelmeldungen.
     *
     * Auch der Titel geht nur bis zum Schrägstrich in den Schlüssel ein:
     * "Bauarbeiten - Schienenersatzverkehr/geänderte Fahrzeiten" und
     * ".../vorverlegte Abfahrtszeit" beschreiben dieselbe Baustelle.
     *
     * @param array<int,array> $works
     * @return array<int,array>
     */
    private static function mergeDuplicates(array $works): array
    {
        $byKey = [];
        foreach ($works as $w) {
            $ends = [$w['from']['id'] ?: $w['from']['name'], $w['to']['id'] ?: $w['to']['name']];
            sort($ends);
            $thema = trim(explode('/', $w['title'])[0]);
            $key = mb_strtolower($thema . '|' . implode('|', $ends));

            if (!isset($byKey[$key])) {
                $byKey[$key] = $w;
                continue;
            }

            $vorhanden = &$byKey[$key];
            if ($w['start'] !== null && ($vorhanden['start'] === null || $w['start'] < $vorhanden['start'])) {
                $vorhanden['start'] = $w['start'];
            }
            if ($vorhanden['end'] !== null && ($w['end'] === null || $w['end'] > $vorhanden['end'])) {
                $vorhanden['end'] = $w['end'];
            }
            // Fernverkehr aus irgendeiner der Teilmeldungen zählt.
            $vorhanden['longDistance'] = $vorhanden['longDistance'] || $w['longDistance'];
            // Und der ausführlichere Streckenverlauf gewinnt: dieselbe
            // Baustelle wird je Linie gemeldet, und nicht jede Linie fährt
            // den ganzen gesperrten Abschnitt.
            if (count($w['geometry']) > count($vorhanden['geometry'])) {
                $vorhanden['geometry'] = $w['geometry'];
            }
            unset($vorhanden);
        }

        return array_values($byKey);
    }

    /**
     * Aus dem Meldungstext einen Satz machen, der in eine Zeile passt.
     *
     * Die HAFAS-Texte sind 280 bis 340 Zeichen lang und zu vier Fünfteln
     * Formelware: "Wir haben für Sie einen Schienenersatzverkehr
     * eingerichtet. Bitte beachten Sie, dass in den Bussen des
     * Schienenersatzverkehres keine Fahrradmitnahme möglich ist ...". In
     * der Liste lief das über den Rand hinaus und verdrängte genau die
     * Angaben, wegen derer man hinschaut: Abschnitt und Zeitraum.
     *
     * Behalten wird der erste Satz - er nennt die Sache. Wiederholt er nur
     * den Titel, bleibt das Feld leer.
     */
    private static function summarise(string $text, string $head): string
    {
        $text = trim(preg_replace('/\\s+/u', ' ', $text) ?? $text);
        if ($text === '') {
            return '';
        }

        // In Sätze zerlegen. Das Satzende ist ein Punkt gefolgt von
        // Leerzeichen und Großbuchstabe - "z.B." und "ca." beenden so
        // keinen Satz.
        $saetze = preg_split('/(?<=[.!?])\\s+(?=\\p{Lu})/u', $text) ?: [$text];

        // Sätze, die nichts hinzufügen. Der erste wiederholt den Abschnitt,
        // der ohnehin danebensteht; die übrigen sind Formelware, die in
        // jeder zweiten Meldung wortgleich vorkommt.
        $leer = '/(kann dieser Zug .* nicht fahren'
            . '|^Bitte beachten Sie'
            . '|^Wir bitten um'
            . '|um Verständnis'
            . '|Fahrradmitnahme)/ui';

        foreach ($saetze as $satz) {
            $satz = trim($satz);
            if ($satz !== '' && !preg_match($leer, $satz)) {
                $text = $satz;
                break;
            }
        }

        if (mb_strlen($text) > self::MAX_TEXT) {
            $text = mb_substr($text, 0, self::MAX_TEXT - 1) . '…';
        }

        // Sagt der Text nichts, was der Titel nicht schon sagt, ist er weg.
        return mb_strtolower($text) === mb_strtolower($head) ? '' : $text;
    }

    /** @param array<string,mixed> $loc */
    private static function worksPlace(array $loc): array
    {
        return [
            'name' => (string) ($loc['name'] ?? ''),
            'id'   => (string) ($loc['extId'] ?? ''),
            'lat'  => isset($loc['crd']['y']) ? $loc['crd']['y'] / 1000000 : null,
            'lon'  => isset($loc['crd']['x']) ? $loc['crd']['x'] / 1000000 : null,
        ];
    }

    /** HAFAS-Datum "20260817" als ISO-Datum. */
    private static function himDate(?string $d): ?string
    {
        if ($d === null || !preg_match('/^\d{8}$/', $d)) {
            return null;
        }
        return substr($d, 0, 4) . '-' . substr($d, 4, 2) . '-' . substr($d, 6, 2);
    }

    /** Ortssuche. @return array{ok:bool,error:?string,data:array} */
    public function locations(string $query, int $limit = 8): array
    {
        // 'ALL' statt nur Stationen: Adressen und POIs in Österreich kennt
        // nur die ÖBB. Mit ein paar Plätzen mehr, damit die Bahnhöfe nicht
        // verdrängt werden.
        $res = $this->call('LocMatch', [
            'input' => [
                'field'  => 'S',
                'loc'    => ['name' => $query . '?', 'type' => 'ALL'],
                'maxLoc' => $limit + 6,
            ],
        ]);

        if (!$res['ok']) {
            return $res;
        }

        $locs = $res['data']['res']['match']['locL'] ?? [];
        $out  = [];
        $orte = [];
        foreach ($locs as $l) {
            $typ = (string) ($l['type'] ?? '');
            if ($typ === 'A' || $typ === 'P') {
                $ort = Walks::place(
                    $typ === 'P' ? 'poi' : 'address',
                    (string) ($l['name'] ?? ''),
                    isset($l['crd']['y']) ? $l['crd']['y'] / 1000000 : null,
                    isset($l['crd']['x']) ? $l['crd']['x'] / 1000000 : null,
                    strtolower((string) ($l['countryCodeL'][0] ?? ''))
                );
                if ($ort !== null) {
                    $orte[] = $ort;
                }
                continue;
            }
            if ($typ !== 'S') {
                continue;
            }
            $pCls = (int) ($l['pCls'] ?? 0);
            $out[] = [
                'id'           => (string) ($l['extId'] ?? ''),
                'name'         => (string) ($l['name'] ?? ''),
                'country'      => strtolower((string) (($l['countryCodeL'][0] ?? ''))),
                'lat'          => isset($l['crd']['y']) ? $l['crd']['y'] / 1000000 : null,
                'lon'          => isset($l['crd']['x']) ? $l['crd']['x'] / 1000000 : null,
                'longDistance' => ($pCls & self::CLS_LONG_DISTANCE) !== 0,
                // Gleiche Produktnamen wie bei der DB, damit beide Quellen
                // nach denselben Maßstäben bewertet werden können.
                'products'     => self::productsFromCls($pCls),
            ];
        }

        // Reihenfolge bewusst NICHT verändern: HAFAS sortiert bereits nach
        // eigenem Relevanzgewicht. Namen mit "(U)" sind keine U-Bahn-Stationen,
        // sondern Meta-Stationen, die alle Bahnsteige eines Bahnhofs bündeln -
        // für eine Verbindungssuche genau die richtige Wahl.
        return ['ok' => true, 'error' => null, 'data' => array_slice($out, 0, $limit), 'places' => $orte];
    }

    /**
     * Verbindungssuche.
     *
     * @param string $fromId  EVA-Nummer
     * @param string $toId    EVA-Nummer
     * @param string $date    YYYY-MM-DD
     * @param string $time    HH:MM
     * @param bool   $arrival true = $time ist Ankunftszeit
     * @param ?string $scroll  Blätter-Kontext aus einer früheren Antwort
     * @param bool   $realtime Mit der Echtzeitlage routen statt mit dem Fahrplan,
     *                         siehe call()
     * @return array{ok:bool,error:?string,data:array,scrollF:?string,scrollB:?string}
     */
    public function journeys(
        string $fromId,
        string $toId,
        string $date,
        string $time,
        bool $arrival = false,
        int $results = 6,
        int $travelClass = 2,
        array $viaIds = [],
        int $productMask = 0,
        ?int $minChangeMin = null,
        ?string $scroll = null,
        bool $realtime = false
    ): array {
        $req = [
            'depLocL'     => [self::locRef($fromId)],
            'arrLocL'     => [self::locRef($toId)],
            'outDate'     => str_replace('-', '', $date),
            'outTime'     => str_replace(':', '', $time) . '00',
            // Zwischenhalte brauchen wir doppelt: für den Streckenverlauf im
            // Nerd-Mode und für die exakte Länderaufteilung in Fares.php.
            'getPasslist' => true,
            // Polylines sind die Geometrie für die Karte.
            'getPolyline' => true,
            'getTariff'   => true,
            'trfReq'      => [
                'jnyCl'    => $travelClass,
                'tvlrProf' => [['type' => 'E']],
                'cType'    => 'PK',
            ],
            'numF'        => $results,
        ];

        if ($arrival) {
            $req['outFrwd'] = false;
        }

        // Blättern. HAFAS deckelt numF je Anfrage bei rund sechs Treffern -
        // mehr gibt es nur über den Kontext aus der vorigen Antwort, der an
        // die Stelle von Datum und Uhrzeit tritt. In welche RICHTUNG geblättert
        // wird, steckt im Kontext selbst ('3|OF|…' vorwärts, '3|OB|…'
        // rückwärts) - hier ist beides derselbe Parameter.
        if ($scroll !== null && $scroll !== '') {
            unset($req['outDate'], $req['outTime']);
            $req['ctxScr'] = $scroll;
        }

        // Mindestumsteigezeit. HAFAS wirft dann nicht nur zu knappe
        // Verbindungen weg, sondern sucht auch andere Wege - etwa über eine
        // Nachbarhaltestelle, zu der man läuft.
        if ($minChangeMin !== null && $minChangeMin >= 0) {
            $req['minChgTime'] = $minChangeMin;
        }

        // Verkehrsmittel einschränken. 0 heißt "keine Einschränkung".
        if ($productMask > 0) {
            $req['jnyFltrL'] = [[
                'type'  => 'PROD',
                'mode'  => 'INC',
                'value' => $productMask,
            ]];
        }

        if ($viaIds !== []) {
            $req['viaLocL'] = [];
            foreach ($viaIds as $v) {
                $req['viaLocL'][] = ['loc' => ['type' => 'S', 'lid' => 'A=1@L=' . $v . '@']];
            }
        }

        $res = $this->call('TripSearch', $req, $realtime ? ['rtMode' => 'REALTIME'] : []);
        if (!$res['ok']) {
            return $res + ['scrollF' => null, 'scrollB' => null];
        }

        $body   = $res['data']['res'] ?? [];
        $common = $body['common'] ?? [];
        $cons   = $body['outConL'] ?? [];

        $journeys = [];
        foreach ($cons as $con) {
            $j = $this->mapConnection($con, $common);
            if ($j !== null) {
                $journeys[] = $j;
            }
        }

        return [
            'ok'      => true,
            'error'   => null,
            'data'    => $journeys,
            // Kontext für die nächste Seite - spätere Abfahrten.
            'scrollF' => isset($body['outCtxScrF']) ? (string) $body['outCtxScrF'] : null,
            // Und derselbe Kontext rückwärts - frühere Abfahrten.
            'scrollB' => isset($body['outCtxScrB']) ? (string) $body['outCtxScrB'] : null,
        ];
    }

    /**
     * Start oder Ziel für TripSearch: ein Bahnhof über seine EVA-Nummer,
     * eine Adresse (A=2) oder ein POI (A=4) über die Kennung aus Walks.
     *
     * @return array{type:string,lid:string}
     */
    private static function locRef(string $id): array
    {
        if (str_starts_with($id, 'A=2@')) {
            return ['type' => 'A', 'lid' => $id];
        }
        if (str_starts_with($id, 'A=4@')) {
            return ['type' => 'P', 'lid' => $id];
        }
        return ['type' => 'S', 'lid' => 'A=1@L=' . $id . '@'];
    }

    /**
     * Abfahrts- oder Ankunftstafel eines Bahnhofs.
     *
     * Dieselben Namensregeln wie bei der Verbindungssuche, damit eine S-Bahn
     * auf der Tafel genauso heißt wie in der Trefferliste ("S1", nicht "DB
     * S1 (Zug-Nr. 6934)"). Jeder Eintrag trägt seine jid - ein Tipp auf die
     * Zeile lädt den Zuglauf über traindetails.
     *
     * Für Ankünfte nennt HAFAS nur das Fahrtziel, nicht den Startbahnhof;
     * `direction` ist deshalb bei beiden Tafeln das Ziel des Zuges.
     *
     * @return array{ok:bool,error:?string,data:array,station:?array}
     */
    public function stationBoard(
        string $eva,
        string $date,
        string $time,
        bool $arrivals = false,
        int $durationMin = 60,
        int $max = 40,
        int $productMask = 0
    ): array {
        $req = [
            'type'   => $arrivals ? 'ARR' : 'DEP',
            'date'   => str_replace('-', '', $date),
            'time'   => str_replace(':', '', $time) . '00',
            'stbLoc' => ['type' => 'S', 'lid' => 'A=1@L=' . $eva . '@'],
            'maxJny' => $max,
            'dur'    => $durationMin,
        ];
        if ($productMask > 0) {
            $req['jnyFltrL'] = [['type' => 'PROD', 'mode' => 'INC', 'value' => $productMask]];
        }

        $res = $this->call('StationBoard', $req);
        if (!$res['ok']) {
            return $res + ['station' => null];
        }

        $body   = $res['data']['res'] ?? [];
        $common = $body['common'] ?? [];
        $locL   = $common['locL'] ?? [];
        $prodL  = $common['prodL'] ?? [];
        $a      = $arrivals ? 'a' : 'd';

        $out = [];
        foreach (($body['jnyL'] ?? []) as $j) {
            $stb  = $j['stbStop'] ?? [];
            $prod = $prodL[$stb[$a . 'ProdX'] ?? $j['prodX'] ?? -1] ?? [];
            $ctx  = $prod['prodCtx'] ?? [];
            $name = self::productName($prod, $common['opL'] ?? []);
            $day  = (string) ($j['date'] ?? '');

            $planned = $this->hafasTime($day, $stb[$a . 'TimeS'] ?? null, $stb[$a . 'TZOffset'] ?? null);
            if ($planned === null) {
                continue;
            }
            $real = $this->hafasTime($day, $stb[$a . 'TimeR'] ?? null, $stb[$a . 'TZOffset'] ?? null);
            $pltS = $stb[$a . 'PltfS']['txt'] ?? null;
            $pltR = $stb[$a . 'PltfR']['txt'] ?? null;

            $out[] = [
                'jid'           => (string) ($j['jid'] ?? ''),
                'category'      => trim((string) ($ctx['catOut'] ?? '')),
                'categoryName'  => trim((string) ($ctx['catOutL'] ?? '')),
                'line'          => self::lineName($ctx, $name, (string) ($j['jid'] ?? '')),
                'trainNumber'   => self::trainNumber($ctx, $name),
                'name'          => $name,
                'direction'     => trim((string) ($j['dirTxt'] ?? '')),
                'planned'       => $planned,
                'real'          => $real,
                'delay'         => $real !== null ? $this->diffMinutes($planned, $real) : null,
                'platform'      => $pltR ?? $pltS,
                'platformChanged' => $pltR !== null && $pltS !== null && $pltR !== $pltS,
                'cancelled'     => !empty($stb[$a . 'Cncl']) || !empty($j['isCncl']),
                'source'        => 'hafas',
            ];
        }

        // Der angefragte Bahnhof, nicht der erste Ort der Antwort - das ist
        // in München "München Hbf (tief)", der S-Bahnhof darunter.
        $loc = null;
        foreach ($locL as $l) {
            if ((string) ($l['extId'] ?? '') === $eva) {
                $loc = $l;
                break;
            }
        }
        $loc ??= $locL[0] ?? null;
        return [
            'ok'      => true,
            'error'   => null,
            'data'    => $out,
            'station' => $loc === null ? null : [
                'id'   => (string) ($loc['extId'] ?? $eva),
                'name' => (string) ($loc['name'] ?? ''),
                'lat'  => isset($loc['crd']['y']) ? $loc['crd']['y'] / 1000000 : null,
                'lon'  => isset($loc['crd']['x']) ? $loc['crd']['x'] / 1000000 : null,
            ],
        ];
    }

    /**
     * Züge, die gerade in einem Kartenausschnitt unterwegs sind.
     *
     * HAFAS berechnet die Position aus Fahrplan und Echtzeitlage
     * (trainPosMode CALC). Das ist keine GPS-Ortung, kommt der Realität aber
     * nahe genug, um zu sehen wo ein Zug gerade steckt.
     *
     * @param float $south,$west,$north,$east Grad
     * @return array{ok:bool,error:?string,data:array}
     */
    /**
     * @param ?int $at Zeitpunkt der Positionen (Unixzeit), sonst jetzt. Wer
     *                 mehrere Ausschnitte gleichzeitig fragt (Http::prefetch),
     *                 muss ihn vorgeben: sonst unterscheidet sich die Anfrage
     *                 beim zweiten Durchlauf um eine Sekunde, und keine
     *                 vorab geholte Antwort passt mehr.
     */
    public function liveTrains(float $south, float $west, float $north, float $east, int $max = 40, int $productMask = 0, ?int $at = null): array
    {
        // Ortszeit der ÖBB, nicht die des PHP-Servers: stand der auf UTC,
        // fragte die Karte eine Stunde zu früh.
        $jetzt = (new DateTimeImmutable('@' . ($at ?? time())))->setTimezone(new DateTimeZone('Europe/Vienna'));
        $req = [
            'maxJny'       => $max,
            'onlyRT'       => false,
            'date'         => $jetzt->format('Ymd'),
            'time'         => $jetzt->format('His'),
            'rect'         => [
                'llCrd' => ['x' => (int) round($west * 1000000), 'y' => (int) round($south * 1000000)],
                'urCrd' => ['x' => (int) round($east * 1000000), 'y' => (int) round($north * 1000000)],
            ],
            'perSize'      => 120000,
            'perStep'      => 30000,
            'ageOfReport'  => true,
            'trainPosMode' => 'CALC',
        ];

        if ($productMask > 0) {
            $req['jnyFltrL'] = [['type' => 'PROD', 'mode' => 'INC', 'value' => $productMask]];
        }

        $res = $this->call('JourneyGeoPos', $req);
        if (!$res['ok']) {
            return $res;
        }

        $body  = $res['data']['res'] ?? [];
        $prodL = $body['common']['prodL'] ?? [];
        $out   = [];

        foreach (($body['jnyL'] ?? []) as $jny) {
            $pos = $jny['pos'] ?? null;
            if ($pos === null || !isset($pos['x'], $pos['y'])) {
                continue;
            }
            $prod = $prodL[$jny['prodX'] ?? -1] ?? [];
            $ctx  = $prod['prodCtx'] ?? [];

            $name = self::productName($prod, $body['common']['opL'] ?? []);

            $out[] = [
                // Verspätung am nächsten Halt - für die Farbe des Punktes auf
                // der Karte. null ohne Echtzeit; siehe positionDelay().
                'delay'       => $this->positionDelay($jny),
                'lat'         => $pos['y'] / 1000000,
                'lon'         => $pos['x'] / 1000000,
                'category'    => trim((string) ($ctx['catOut'] ?? '')),
                'line'        => self::lineName($ctx, $name, (string) ($jny['jid'] ?? '')),
                'trainNumber' => self::trainNumber($ctx, $name),
                'name'        => $name,
                'direction'   => trim((string) ($jny['dirTxt'] ?? '')),
                // Mit dieser Kennung lässt sich der Lauf im Detail nachladen.
                'jid'         => (string) ($jny['jid'] ?? ''),
            ];
        }

        return ['ok' => true, 'error' => null, 'data' => $out];
    }

    /**
     * Züge eines Ausschnitts mit all ihren Halten und Zeiten.
     *
     * Für die Zug-Begegnungen und bin/fernverkehr.php: aus den Halten lässt sich
     * die Stelle eines Zuges für JEDEN Zeitpunkt rechnen, nicht nur für den
     * der Abfrage. Bahnhöfe stehen einmal in `stations`, die Halte verweisen
     * darauf - ausgeschrieben wäre die Antwort viermal so groß.
     *
     * @return array{ok:bool,error:?string,data:array{stations?:array,trains?:array}}
     *         Halt: [Bahnhof, Ankunft, Abfahrt] in Unixzeit, erwartet wo bekannt
     */
    public function trainsWithStops(float $south, float $west, float $north, float $east, int $at, int $max, int $productMask): array
    {
        $zeit = (new DateTimeImmutable('@' . $at))->setTimezone(new DateTimeZone('Europe/Vienna'));
        $res = $this->call('JourneyGeoPos', [
            'maxJny'       => $max,
            'onlyRT'       => false,
            'date'         => $zeit->format('Ymd'),
            'time'         => $zeit->format('His'),
            'rect'         => [
                'llCrd' => ['x' => (int) round($west * 1000000), 'y' => (int) round($south * 1000000)],
                'urCrd' => ['x' => (int) round($east * 1000000), 'y' => (int) round($north * 1000000)],
            ],
            'perSize'      => 35000,
            'perStep'      => 35000,
            'ageOfReport'  => true,
            'trainPosMode' => 'CALC',
            'jnyFltrL'     => [['type' => 'PROD', 'mode' => 'INC', 'value' => (string) $productMask]],
        ]);
        if (!$res['ok']) {
            return $res;
        }
        $body   = $res['data']['res'] ?? [];
        $common = $body['common'] ?? [];
        $locL   = $common['locL'] ?? [];
        $nr     = [];
        $stations = [];
        $trains = [];
        foreach ($body['jnyL'] ?? [] as $jny) {
            $datum = (string) ($jny['date'] ?? $zeit->format('Ymd'));
            $halte = [];
            $spaet = null;
            foreach ($jny['stopL'] ?? [] as $st) {
                $x = $st['locX'] ?? -1;
                if (!isset($locL[$x]['crd']['x'])) {
                    continue;
                }
                $unix = function (string $art) use ($st, $datum, &$spaet): ?int {
                    $soll = $this->hafasTime($datum, $st[$art . 'TimeS'] ?? null, $st[$art . 'TZOffset'] ?? null);
                    $ist  = $this->hafasTime($datum, $st[$art . 'TimeR'] ?? null, $st[$art . 'TZOffset'] ?? null);
                    if ($soll !== null && $ist !== null) {
                        $spaet = $this->diffMinutes($soll, $ist);
                    }
                    $t = $ist ?? $soll;
                    return $t === null ? null : (strtotime($t) ?: null);
                };
                $an = $unix('a');
                $ab = $unix('d');
                if ($an === null && $ab === null) {
                    continue;
                }
                if (!isset($nr[$x])) {
                    $nr[$x] = count($stations);
                    $stations[] = [(string) ($locL[$x]['name'] ?? ''),
                        round($locL[$x]['crd']['y'] / 1000000, 4), round($locL[$x]['crd']['x'] / 1000000, 4)];
                }
                $halte[] = [$nr[$x], $an ?? $ab, $ab ?? $an];
            }
            if (count($halte) < 2) {
                continue;
            }
            $prod = $common['prodL'][$jny['prodX'] ?? -1] ?? [];
            $ctx  = $prod['prodCtx'] ?? [];
            $name = self::productName($prod, $common['opL'] ?? []);
            $trains[] = [
                'category'    => trim((string) ($ctx['catOut'] ?? '')),
                'line'        => self::lineName($ctx, $name, (string) ($jny['jid'] ?? '')),
                'trainNumber' => self::trainNumber($ctx, $name),
                'name'        => $name,
                'direction'   => trim((string) ($jny['dirTxt'] ?? '')),
                'delay'       => $spaet,
                'stops'       => $halte,
            ];
        }
        return ['ok' => true, 'error' => null, 'data' => ['stations' => $stations, 'trains' => $trains]];
    }

    /**
     * Welche Bahnhöfe man ab einer Abfahrtszeit in `$maxMin` Minuten
     * erreicht (LocGeoReach). Nur Halte, an denen Züge fahren - die
     * Bushaltestellen dazwischen wären neun von zehn.
     *
     * @return array{ok:bool,error:?string,data:array<int,array{0:string,1:string,2:float,3:float,4:int,5:int}>}
     *         Kennung, Name, Breite, Länge, Minuten, Rang (3 = ICE und IC halten)
     */
    public function reachable(string $station, string $date, string $time, int $maxMin, int $maxChanges): array
    {
        $bahn = Products::bitmask(['highspeed', 'longdistance', 'night', 'regional', 'suburban']);
        $res = $this->call('LocGeoReach', [
            'loc'      => ['lid' => 'A=1@L=' . $station . '@'],
            'maxDur'   => $maxMin,
            'maxChg'   => $maxChanges,
            'date'     => str_replace('-', '', $date),
            'time'     => str_replace(':', '', $time) . '00',
            'period'   => 120,
            'jnyFltrL' => [['type' => 'PROD', 'mode' => 'INC', 'value' => (string) ($bahn | 4096)]],
        ]);
        if (!$res['ok']) {
            return $res;
        }
        $body = $res['data']['res'] ?? [];
        $locL = $body['common']['locL'] ?? [];
        $out  = [];
        foreach ($body['posL'] ?? [] as $p) {
            $l = $locL[$p['locX'] ?? -1] ?? null;
            if ($l === null || !isset($l['crd']['x'], $l['extId']) || (((int) ($l['pCls'] ?? 0)) & ($bahn | 4096)) === 0) {
                continue;
            }
            $id = ltrim((string) $l['extId'], '0');
            $dauer = (int) ($p['dur'] ?? 0);
            if (isset($out[$id]) && $out[$id][4] <= $dauer) {
                continue;
            }
            $out[$id] = [$id, (string) ($l['name'] ?? ''), round($l['crd']['y'] / 1000000, 4), round($l['crd']['x'] / 1000000, 4), $dauer,
                // Fernbahnhöfe zuerst beschriften: Bits für ICE und IC.
                (((int) ($l['pCls'] ?? 0)) & 1 ? 2 : 0) + (((int) ($l['pCls'] ?? 0)) & 4 ? 1 : 0)];
        }
        usort($out, static fn(array $a, array $b): int => $a[4] <=> $b[4]);
        return ['ok' => true, 'error' => null, 'data' => array_values($out)];
    }

    /**
     * Wie spät ein Zug der Positionsabfrage gerade ist: am Halt, den er als
     * nächstes erreicht (`ani.tLocX`), sonst am letzten mit Ist-Zeit. null,
     * wenn HAFAS für ihn keine Echtzeit hat - dann ist die Position aus dem
     * Fahrplan gerechnet, und "pünktlich" wäre geraten.
     */
    private function positionDelay(array $jny): ?int
    {
        $stops = $jny['stopL'] ?? [];
        if ($stops === []) {
            return null;
        }
        $date = (string) ($jny['date'] ?? date('Ymd'));
        $am = function (array $st) use ($date): ?int {
            foreach ([['aTimeS', 'aTimeR', 'aTZOffset'], ['dTimeS', 'dTimeR', 'dTZOffset']] as [$plan, $ist, $tz]) {
                if (!isset($st[$plan], $st[$ist])) {
                    continue;
                }
                $p = $this->hafasTime($date, $st[$plan], $st[$tz] ?? null);
                $r = $this->hafasTime($date, $st[$ist], $st[$tz] ?? null);
                if ($p !== null && $r !== null) {
                    return $this->diffMinutes($p, $r);
                }
            }
            return null;
        };
        $naechster = $jny['ani']['tLocX'][0] ?? null;
        if (is_int($naechster) && isset($stops[$naechster])) {
            $d = $am($stops[$naechster]);
            if ($d !== null) {
                return $d;
            }
        }
        for ($i = count($stops) - 1; $i >= 0; $i--) {
            $d = $am($stops[$i]);
            if ($d !== null) {
                return $d;
            }
        }
        return null;
    }

    /**
     * Der komplette Lauf eines Zuges: alle Halte mit Soll- und Ist-Zeiten,
     * Gleisen und Verspätung.
     *
     * @param string $jid Kennung aus liveTrains()
     * @return array{ok:bool,error:?string,data:array}
     */
    public function journeyDetails(string $jid): array
    {
        $res = $this->call('JourneyDetails', [
            'jid'         => $jid,
            // Mit Streckenverlauf: gemerkte und geteilte Reisen tragen keinen
            // (er machte sie zehnmal größer), und Treffer der DB hatten nie
            // einen. Ohne ihn zog die Karte Geraden zwischen den Halten -
            // München-Augsburg im ICE, ohne Halt dazwischen, als ein Strich.
            'getPolyline' => true,
            'getPasslist' => true,
        ]);
        if (!$res['ok']) {
            return $res;
        }

        $body   = $res['data']['res'] ?? [];
        $common = $body['common'] ?? [];
        $jny    = $body['journey'] ?? [];
        if ($jny === []) {
            return ['ok' => false, 'error' => 'Kein Zuglauf gefunden.', 'data' => []];
        }

        $prod = ($common['prodL'] ?? [])[$jny['prodX'] ?? -1] ?? [];
        $ctx  = $prod['prodCtx'] ?? [];
        $name = self::productName($prod, $common['opL'] ?? []);
        $date = (string) ($jny['date'] ?? '');
        $locL = $common['locL'] ?? [];

        $stops       = [];
        $hasRealtime = false;

        foreach (($jny['stopL'] ?? []) as $st) {
            $loc = $locL[$st['locX'] ?? -1] ?? null;
            if ($loc === null) {
                continue;
            }

            $arrPlan = $this->hafasTime($date, $st['aTimeS'] ?? null, $st['aTZOffset'] ?? null);
            $arrReal = $this->hafasTime($date, $st['aTimeR'] ?? null, $st['aTZOffset'] ?? null);
            $depPlan = $this->hafasTime($date, $st['dTimeS'] ?? null, $st['dTZOffset'] ?? null);
            $depReal = $this->hafasTime($date, $st['dTimeR'] ?? null, $st['dTZOffset'] ?? null);

            // Verspätung an der Abfahrt, ersatzweise an der Ankunft.
            $delay = null;
            if ($depPlan !== null && $depReal !== null) {
                $delay = $this->diffMinutes($depPlan, $depReal);
            } elseif ($arrPlan !== null && $arrReal !== null) {
                $delay = $this->diffMinutes($arrPlan, $arrReal);
            }
            if ($delay !== null) {
                $hasRealtime = true;
            }

            $stops[] = [
                'name'          => (string) ($loc['name'] ?? ''),
                'id'            => (string) ($loc['extId'] ?? ''),
                'country'       => strtolower((string) ($loc['countryCodeL'][0] ?? '')),
                'lat'           => isset($loc['crd']['y']) ? $loc['crd']['y'] / 1000000 : null,
                'lon'           => isset($loc['crd']['x']) ? $loc['crd']['x'] / 1000000 : null,
                'arrival'       => $arrPlan,
                'arrivalReal'   => $arrReal,
                'departure'     => $depPlan,
                'departureReal' => $depReal,
                'delay'         => $delay,
                'platform'      => $st['dPltfR']['txt'] ?? $st['dPltfS']['txt'] ?? $st['aPltfS']['txt'] ?? null,
                'cancelled'     => (bool) ($st['dCncl'] ?? $st['aCncl'] ?? false),
            ];
        }
        $stops = self::dropStuckPrognosis($stops);
        $hasRealtime = $hasRealtime && array_filter($stops, static fn($s) => $s['delay'] !== null) !== [];

        // Meldungen (Bauarbeiten, Störungen) sind für die Anzeige nützlich —
        // aber nur, wenn sie das auch wirklich sind.
        //
        // VIER SORTEN RAUSCHEN kamen hier ungefiltert durch:
        //
        //   type 'A'  — die AUSSTATTUNG des Zuges. "Klimaanlage",
        //     "Rollstuhlstellplatz", "Fahrradmitnahme begrenzt möglich".
        //
        //   code 'ZN' — der ZUGNAME. "Wörthersee", "Loreley". Als Meldung
        //     gelesen ergibt das keinen Sinn.
        //
        //   der volle HIM-TEXT — die Kopfzeile ist der Kern, der Fliesstext
        //     zählt danach jede betroffene Linie und jede S-Bahn einzeln auf.
        //     Genommen wird deshalb ausschliesslich die Kopfzeile; nur wenn
        //     die fehlt, tritt der gekürzte Fliesstext an ihre Stelle.
        //
        //   MELDUNGEN VON WOANDERS — das grösste Ärgernis. Ein Zuglauf ist
        //     länger als die eigene Fahrt: Auf München–Freiburg standen ein
        //     defekter Aufzug in Salzburg und ein nicht barrierefreier
        //     Bahnsteig in Villach, weil derselbe ICE dort vorher entlangkam.
        //
        // Gegen das Letzte trägt jede Meldung jetzt ihren GELTUNGSBEREICH mit
        // (`from`/`to` als Haltindex). HAFAS liefert ihn in fLocX/tLocX —
        // allerdings als Index in die Ortsliste, nicht in die Halteliste,
        // deshalb der Umweg über den Namen. Wer nur ein Teilstück fährt,
        // bekommt in der Anzeige auch nur dessen Meldungen.
        $haltIndex = [];
        foreach ($stops as $i => $st) {
            $haltIndex[$st['name']] ??= $i;
        }
        $ortAlsHalt = static function ($locX) use ($locL, $haltIndex): ?int {
            $name = (string) (($locL[$locX] ?? [])['name'] ?? '');
            return $name === '' ? null : ($haltIndex[$name] ?? null);
        };

        $messages = [];
        $gesehen  = [];
        foreach (($jny['msgL'] ?? []) as $m) {
            $rem = ($common['remL'] ?? [])[$m['remX'] ?? -1] ?? null;
            $him = ($common['himL'] ?? [])[$m['himX'] ?? -1] ?? null;

            if ($him !== null) {
                // Nur die Kopfzeile - das ist das, was fett dasteht.
                $txt = Text::plain((string) ($him['head'] ?? ''));
                if ($txt === '') {
                    $txt = self::summarise(Text::plain((string) ($him['text'] ?? '')), '');
                } elseif (mb_strlen($txt) > self::MAX_TEXT) {
                    $txt = mb_substr($txt, 0, self::MAX_TEXT - 1) . '…';
                }
            } else {
                if ($rem === null || ($rem['type'] ?? '') === 'A') {
                    continue;
                }
                if (strtoupper((string) ($rem['code'] ?? '')) === 'ZN') {
                    continue;
                }
                $txt = self::summarise(Text::plain((string) ($rem['txtN'] ?? '')), '');
            }

            if ($txt === '' || isset($gesehen[$txt])) {
                continue;
            }
            $gesehen[$txt] = true;

            $messages[] = [
                'text' => $txt,
                'from' => $ortAlsHalt($m['fLocX'] ?? -1),
                'to'   => $ortAlsHalt($m['tLocX'] ?? -1),
            ];
        }

        return [
            'ok'    => true,
            'error' => null,
            'data'  => [
                'category'    => trim((string) ($ctx['catOut'] ?? '')),
                'categoryName' => trim((string) ($ctx['catOutL'] ?? '')),
                'line'        => self::lineName($ctx, $name, (string) ($jny['jid'] ?? '')),
                'trainNumber' => self::trainNumber($ctx, $name),
                'name'        => $name,
                'direction'   => trim((string) ($jny['dirTxt'] ?? '')),
                'operator'    => trim((string) ($ctx['admin'] ?? '')),
                'delay'       => $hasRealtime ? self::currentDelay($stops) : null,
                'hasRealtime' => $hasRealtime,
                'cancelled'   => (bool) ($jny['isCncl'] ?? false),
                'stops'       => $stops,
                // Der ganze Zuglauf; das eigene Teilstück schneidet die App
                // heraus (legGeometryFromRun() in map.js).
                'geometry'    => $this->geometryOf($jny, $common, self::MAX_RUN_GEOMETRY_POINTS),
                // Grosszügiger als das, was am Ende dasteht: gefiltert wird
                // erst in der Anzeige, und zwar auf das eigene Teilstück.
                // Würden wir hier schon deckeln, fiele womöglich die
                // relevante Meldung zugunsten einer aus Villach weg.
                'messages'    => array_slice($messages, 0, 12),
            ],
        ];
    }

    // ------------------------------------------------------------------
    // Mapping HAFAS -> unser normalisiertes Format
    // ------------------------------------------------------------------

    /**
     * Züge nach ihrem Namen finden: "RJ 80", "ICE690" oder nur "690".
     *
     * HAFAS kennt dafür JourneyMatch - dieselbe Suche wie das Feld
     * "Zugnummer" in der Auskunft der ÖBB. Geliefert wird je Treffer der
     * erste und der letzte Halt und die Kennung, mit der sich der ganze Lauf
     * holen lässt (journeyDetails).
     *
     * @param string $date YYYY-MM-DD - der Betriebstag, an dem der Zug fährt
     * @return array{ok:bool,error:?string,data:array}
     */
    /**
     * Züge nach Name oder Nummer (JourneyMatch).
     *
     * ZEITFENSTER: Mit `$ab` fragt HAFAS nur die Fahrten von da bis zum Ende
     * des Tages. Ohne Fenster kam der ganze Tag samt Läufen vom Vortag, die
     * über Mitternacht reichen - bei "RE 3" über tausend, und die Liste
     * zeigte die Ersatzbusse der Nacht bis zum nächsten Morgen.
     *
     * ALLE TREFFER: HAFAS antwortet unsortiert, mit niederländischen RE3,
     * RE30 bis RE38 und Ersatzbussen. Gekürzt wurde früher VOR dem genauen
     * Filter - der RE 3 Ulm-Lindau stand an Stelle 215 und fiel weg. Jetzt
     * wird erst gefiltert; sortiert und gekürzt wird in rankTrains().
     *
     * @param int|null $ab Unix-Zeit, ab der die Fahrten interessieren
     */
    public function trainSearch(string $query, string $date, ?int $ab = null): array
    {
        // "IR 37": HAFAS kennt nur die Zugnummern. JourneyMatch nimmt aber den
        // Anfang einer Nummer - "IR 22" bringt alle IR 22xx auf einmal.
        if (preg_match('/^(IR|IC)\s*(\d{1,2})$/i', trim($query), $m)) {
            $anfaenge = array_unique(array_map(static fn(string $n) => substr($n, 0, -2), SwissLines::numbers($m[1], $m[2])));
            $alle = [];
            foreach ($anfaenge as $a) {
                $r = $this->matchTrains(strtoupper($m[1]) . ' ' . $a, $date, $ab, true);
                $alle = array_merge($alle, $r['ok'] ? $r['data'] : []);
            }
            $genau = self::exactTrains($alle, $query);
            if ($genau !== []) {
                return ['ok' => true, 'error' => null, 'data' => $genau];
            }
        }
        return $this->matchTrains($query, $date, $ab);
    }

    /** @param bool $anfang alles, was mit $query beginnt, statt nur genau diesen Zug */
    private function matchTrains(string $query, string $date, ?int $ab, bool $anfang = false): array
    {
        $req = ['input' => $query, 'onlyRT' => false];
        $tz = new DateTimeZone('Europe/Berlin');
        $tag = str_replace('-', '', $date);
        if ($ab !== null) {
            $von = (new DateTimeImmutable('@' . $ab))->setTimezone($tz);
            $req += [
                'dateB' => $von->format('Ymd'), 'timeB' => $von->format('His'),
                'dateE' => $tag, 'timeE' => '235959',
            ];
        } else {
            $req['date'] = $tag;
        }
        $res = $this->call('JourneyMatch', $req);
        // Nichts im Fenster: dann den ganzen Tag. Ein Zug, der heute früh
        // schon gefahren ist, steht so blass als "vorbei" da - statt der
        // falschen Auskunft, heute fahre kein ICE 690.
        if ($ab !== null && !$anfang && (!$res['ok'] ? str_contains((string) $res['error'], 'Nothing found') : false)) {
            return $this->matchTrains($query, $date, null);
        }
        if (!$res['ok']) {
            return $res;
        }
        $body  = $res['data']['res'] ?? [];
        $prodL = $body['common']['prodL'] ?? [];
        $locL  = $body['common']['locL'] ?? [];
        $out   = [];
        foreach (($body['jnyL'] ?? []) as $jny) {
            $prod = $prodL[$jny['prodX'] ?? -1] ?? [];
            $ctx  = $prod['prodCtx'] ?? [];
            $name = self::productName($prod, $body['common']['opL'] ?? []);
            $stops = $jny['stopL'] ?? [];
            $erster = $stops[0] ?? null;
            $letzter = $stops !== [] ? $stops[count($stops) - 1] : null;
            $tagJ = (string) ($jny['date'] ?? $tag);
            $jid = (string) ($jny['jid'] ?? '');
            if ($jid === '' || $erster === null) {
                continue;
            }
            $an = $this->hafasTime($tagJ, $letzter['aTimeS'] ?? null, $letzter['aTZOffset'] ?? null);
            // Schon angekommen, bevor das Fenster beginnt: vorbei.
            if ($ab !== null && $an !== null && strtotime($an) < $ab) {
                continue;
            }
            // Wo der Lauf hält (Anfang und Ende), für "in der Nähe zuerst".
            $punkte = [];
            foreach ($stops as $st) {
                $crd = $locL[$st['locX'] ?? -1]['crd'] ?? null;
                if (isset($crd['x'], $crd['y'])) {
                    $punkte[] = [round($crd['y'] / 1e6, 3), round($crd['x'] / 1e6, 3)];
                }
            }
            $out[] = [
                'jid'         => $jid,
                'category'    => trim((string) ($ctx['catOut'] ?? '')),
                'line'        => self::lineName($ctx, $name, $jid),
                'trainNumber' => self::trainNumber($ctx, $name),
                'name'        => $name,
                'direction'   => (string) ($jny['dirTxt'] ?? ($locL[$letzter['locX'] ?? -1]['name'] ?? '')),
                'from'        => (string) ($locL[$erster['locX'] ?? -1]['name'] ?? ''),
                'to'          => (string) ($locL[$letzter['locX'] ?? -1]['name'] ?? ''),
                'departure'   => $this->hafasTime($tagJ, $erster['dTimeS'] ?? null, $erster['dTZOffset'] ?? null),
                'arrival'     => $an,
                'pts'         => $punkte,
            ];
        }
        if ($anfang) {
            return ['ok' => true, 'error' => null, 'data' => $out];
        }
        $genau = self::exactTrains($out, $query);
        if ($genau === [] && $ab !== null) {
            return $this->matchTrains($query, $date, null);
        }
        return ['ok' => true, 'error' => null, 'data' => $genau];
    }

    /**
     * Reihenfolge und Länge der Trefferliste.
     *
     * Erst die Züge, dann die Busse: "Bus RE3" ist ein Ersatzverkehr, wer
     * "RE 3" sucht, meint meist den Zug. Dann, wenn die Karte irgendwo
     * steht, die Läufe in der Nähe - in 50-km-Stufen, damit innerhalb einer
     * Gegend die Abfahrtszeit zählt. Zuletzt nach Abfahrt. Die Koordinaten
     * (`pts`) braucht nur diese Sortierung; sie gehen nicht hinaus.
     *
     * @param array<int,array> $trains
     * @return array<int,array>
     */
    public static function rankTrains(array $trains, ?float $lat, ?float $lon, int $max = 100): array
    {
        $bus = static fn (array $t): int => (int) (strcasecmp((string) ($t['category'] ?? ''), 'Bus') === 0
            || stripos((string) ($t['name'] ?? ''), 'Bus ') === 0);
        $stufe = static function (array $t) use ($lat, $lon): int {
            if ($lat === null || $lon === null || empty($t['pts'])) {
                return 0;
            }
            $min = INF;
            foreach ($t['pts'] as [$y, $x]) {
                $dy = ($y - $lat) * 111.0;
                $dx = ($x - $lon) * 111.0 * cos(deg2rad($lat));
                $min = min($min, sqrt($dx * $dx + $dy * $dy));
            }
            return (int) floor($min / 50);
        };
        $schluessel = [];
        foreach ($trains as $i => $t) {
            $schluessel[$i] = [$bus($t), $stufe($t), (string) ($t['departure'] ?? '')];
        }
        uksort($trains, static fn ($a, $b) => $schluessel[$a] <=> $schluessel[$b]);
        $liste = array_slice(array_values($trains), 0, $max);
        return array_map(static function (array $t) {
            unset($t['pts']);
            return $t;
        }, $liste);
    }

    /**
     * Nur die Züge, die wirklich so heißen.
     *
     * JourneyMatch sucht die Nummer als ANFANG: "Bus 181" lieferte Bus 1810
     * bis 1819 in Polen, aber keinen 181. Und "RB 65" brachte auch RB46-Läufe
     * mit, die auf einem Stück als RB65 fahren. Behalten wird, was im Namen,
     * in der Linie oder in der Zugnummer genau passt. Passt nichts genau,
     * bleibt die Liste leer - eine Seite polnischer Busse mit ähnlicher
     * Nummer hilft niemandem.
     *
     * @param array<int,array> $trains
     * @return array<int,array>
     */
    public static function exactTrains(array $trains, string $query): array
    {
        $norm = static fn (string $v): string => (string) preg_replace('/\s+/u', '', mb_strtoupper($v));
        $q = $norm($query);
        preg_match('/^(\p{L}*)(.*)$/u', $q, $m);
        $buchst = $m[1] ?? '';
        $nummer = $m[2] ?? '';

        $passt = static function (array $t) use ($norm, $q, $buchst, $nummer): bool {
            if ($q === '') {
                return false;
            }
            // "IR 37" steht in Gattung und Linie, der Name ist "IR 2287".
            if ($norm((string) ($t['line'] ?? '')) === $q || $norm((string) ($t['name'] ?? '')) === $q
                || $norm(($t['category'] ?? '') . ($t['line'] ?? '')) === $q) {
                return true;
            }
            if ($nummer === '') {
                return false;
            }
            if ($buchst === '' && $norm((string) ($t['line'] ?? '')) === $nummer) {
                return true;
            }
            if ((string) ($t['trainNumber'] ?? '') !== $nummer) {
                return false;
            }
            // Bei Bus und Tram mit Liniennummer ist die Fahrtnummer intern:
            // "Bus 181" ist nicht die Fahrt 181 der Linie 111.
            if (preg_match('/^\d+$/', (string) ($t['line'] ?? '')) && !in_array($norm((string) ($t['category'] ?? '')), ['IR', 'IC'], true)) {
                return false;
            }
            // "ICE 690" passt auf den ICE mit der Nummer 690, nicht auf den
            // IC 690 in den Niederlanden. Die Gattung steht bei HAFAS mal mit
            // Landesvorsatz ("DRB"), deshalb "endet mit".
            return $buchst === ''
                || str_ends_with($norm((string) ($t['category'] ?? '')), $buchst)
                || str_starts_with($norm((string) ($t['name'] ?? '')), $buchst);
        };

        $genau = array_values(array_filter($trains, $passt));
        // Nur eine Nummer ("690"): zuerst die Züge mit dieser Nummer. Die
        // Buslinien 690 in Niederösterreich und im Jura kommen nur, wenn es
        // keinen solchen Zug gibt - sonst begruben sie den ICE.
        if ($buchst === '' && $nummer !== '') {
            $zuege = array_values(array_filter($genau, static fn (array $t) => (string) ($t['trainNumber'] ?? '') === $nummer));
            if ($zuege !== []) {
                $genau = $zuege;
            }
        }
        $liste = $genau;
        usort($liste, static fn (array $a, array $b) => strcmp((string) $a['departure'], (string) $b['departure']));
        return $liste;
    }

    /**
     * HÄNGENGEBLIEBENE PROGNOSE verwerfen.
     *
     * Fehlt HAFAS die Abfahrtsmeldung eines Zuges, schiebt es die Prognose
     * immer weiter auf "jetzt": RJX 366 stand am 12.12. in Buchs SG mit
     * Abfahrt 14:57 (+261) - genau die Uhrzeit der Abfrage -, Sargans
     * dahinter ohne Echtzeit. Der Zug war längst in Sargans; auf der Karte
     * stand er in Buchs, und die Verfolgung ab Sargans passte nicht.
     *
     * Erkennen lässt es sich so: Der Zug kam pünktlich an, soll aber
     * mindestens 30 min länger stehen als geplant, die geplante Abfahrt ist
     * vorbei, und KEIN späterer Halt hat Echtzeit. (Ein echter langer Halt
     * würde an die nächsten Halte weitergereicht.) Die Prognose liegt dabei
     * mal auf der Abfragezeit, mal eine halbe Stunde darüber - darauf ist
     * kein Verlass. Dann zählt die Abfahrt dort als ohne Echtzeit, die
     * Ankunft bleibt.
     *
     * @param array<int,array> $stops
     * @return array<int,array>
     */
    public static function dropStuckPrognosis(array $stops, ?int $now = null): array
    {
        $now ??= time();
        foreach ($stops as $i => $st) {
            $ab = $st['departureReal'] ?? null;
            $plan = $st['departure'] ?? null;
            if ($ab === null || $plan === null) {
                continue;
            }
            $d = (int) round((strtotime((string) $ab) - strtotime((string) $plan)) / 60);
            $an = isset($st['arrival'], $st['arrivalReal'])
                ? (int) round((strtotime((string) $st['arrivalReal']) - strtotime((string) $st['arrival'])) / 60)
                : null;
            // Pünktlich angekommen, aber 30 min länger stehen als geplant -
            // und die Abfahrt laut Plan ist schon vorbei.
            if ($an === null || $d - $an < 30 || strtotime((string) $plan) > $now - 15 * 60) {
                continue;
            }
            $spaeter = array_slice($stops, $i + 1, null, true);
            // Ein wirklich verspäteter Zug, der gerade abfährt, reicht seine
            // Verspätung an die nächsten Halte weiter - der bleibt.
            $weiter = array_filter($spaeter, static fn($s) => ($s['delay'] ?? null) !== null);
            if ($weiter !== []) {
                continue;
            }
            $stops[$i]['departureReal'] = null;
            $stops[$i]['delay'] = $an;
            break;
        }
        return $stops;
    }

    /**
     * Die Verspätung, die ein Zug JETZT hat: die am nächsten Halt, den er
     * noch nicht erreicht hat - sonst die am letzten mit Echtzeit.
     *
     * Vorher war es die größte über den ganzen Lauf. Ein Nacht-ICE, der in
     * Hamburg mit +40 losfuhr und bis München auf +5 aufholte, stand auf
     * der Karte weiter mit +40 - der Wert eines Bahnhofs, an dem er seit
     * Stunden vorbei ist.
     *
     * @param array<int,array> $stops Halte mit 'delay' und den vier Zeiten
     */
    public static function currentDelay(array $stops, ?int $now = null): ?int
    {
        $now ??= time();
        $zuletzt = null;
        foreach ($stops as $st) {
            if (!isset($st['delay']) || $st['delay'] === null) {
                continue;
            }
            $zuletzt = (int) $st['delay'];
            $wann = strtotime((string) ($st['arrivalReal'] ?? $st['departureReal']
                ?? $st['arrival'] ?? $st['departure'] ?? ''));
            if ($wann !== false && $wann > $now) {
                return $zuletzt;
            }
        }
        return $zuletzt;
    }

    /**
     * Anzeigename eines Produkts, z.B. "ICE 516".
     *
     * HAFAS liefert zwei Namen und hält sich nicht daran, welcher von beiden
     * die Zugnummer trägt: mal steht sie im langen (`name`), mal nur im
     * kurzen (`nameS`). Genommen wird deshalb der längere - er enthält den
     * anderen praktisch immer und dazu die Nummer.
     */
    /**
     * @param array $opL Betreiberliste der Antwort (common.opL). Wo HAFAS
     *        keinen Zugnamen hat - in Großbritannien bei fast allen Zügen -,
     *        heißt der Zug nach seinem Betreiber: "Elizabeth line",
     *        "Southern". So sprechen die Briten auch von ihren Zügen; auf
     *        der Karte standen vorher Punkte ohne Beschriftung.
     */
    private static function productName(array $prod, array $opL = []): string
    {
        $saeubern = static function (string $v): string {
            $v = trim((string) preg_replace('/\s+/u', ' ', $v));
            // "S 33 (Zug-Nr. 20326)" -> "S 33". Der Klammerzusatz ist eine
            // Anzeigehilfe von HAFAS und gehört in keine Beschriftung: bei
            // einer S-Bahn heißt der Zug nach seiner LINIE, und die
            // Zugnummer steht ohnehin getrennt in `prodCtx.num`.
            return trim((string) preg_replace('/\s*\((?:Zug-Nr\.|Zugnr\.?|Nr\.)[^)]*\)\s*$/ui', '', $v));
        };

        $long  = $saeubern((string) ($prod['name'] ?? ''));
        $short = $saeubern((string) ($prod['nameS'] ?? ''));

        if ($long === '' && $short === '') {
            $betreiber = trim((string) ($opL[$prod['oprX'] ?? -1]['name'] ?? ''));
            return $betreiber !== '' ? $betreiber : trim((string) ($prod['prodCtx']['catOutL'] ?? ''));
        }
        if ($long === '' || $short === '') {
            return $long !== '' ? $long : $short;
        }
        return strlen($long) >= strlen($short) ? $long : $short;
    }

    /**
     * Liniennummer eines Produkts, sofern es eine Linie ist.
     *
     * Fernverkehr hat keine: ein ICE 593 fährt heute so und morgen anders,
     * die Nummer IST der Zug. Nahverkehr hat eine, und dort ist es umgekehrt -
     * die Linie ist das, was am Bahnsteig angeschrieben steht und wonach
     * gefragt wird. Zurückgegeben wird, was HAFAS in `prodCtx.line` führt:
     * mal nur die Zahl ("33"), mal mit Gattung ("RE3").
     *
     * Schweizer IR und IC haben eine Linie, die HAFAS nicht nennt - siehe SwissLines.
     */
    private static function lineName(array $ctx, string $name, string $jid): string
    {
        $linie = trim((string) ($ctx['line'] ?? ''));
        return $linie !== '' ? $linie
            : SwissLines::of((string) ($ctx['catOut'] ?? ''), self::trainNumber($ctx, $name), $jid);
    }

    /**
     * Zugnummer.
     *
     * In `prodCtx.num` steht sie nur, wenn HAFAS sie getrennt führt - in den
     * Positionsmeldungen (JourneyGeoPos) fehlt sie regelmäßig, und die
     * Karte zeigte dann bloß "ICE" statt "ICE 516". Fehlt sie, wird sie aus
     * dem Produktnamen gezogen. Gattungen ohne Nummer (S-Bahn, Bus) liefern
     * erwartungsgemäß einen leeren String.
     */
    private static function trainNumber(array $ctx, string $name): string
    {
        $num = trim((string) ($ctx['num'] ?? ''));
        if ($num !== '') {
            return $num;
        }
        return preg_match('/(?:^|\s)(\d{1,5}[A-Za-z]?)$/u', $name, $m) === 1 ? $m[1] : '';
    }

    private function mapConnection(array $con, array $common): ?array
    {
        $baseDate = (string) ($con['date'] ?? '');
        if ($baseDate === '') {
            return null;
        }

        $locL  = $common['locL'] ?? [];
        $prodL = $common['prodL'] ?? [];

        $legs      = [];
        $countries = [];

        foreach (($con['secL'] ?? []) as $sec) {
            $type = (string) ($sec['type'] ?? '');
            $dep  = $sec['dep'] ?? [];
            $arr  = $sec['arr'] ?? [];

            $fromLoc = $this->mapLocation($locL[$dep['locX'] ?? -1] ?? null, $dep['dPltfS']['txt'] ?? null);
            $toLoc   = $this->mapLocation($locL[$arr['locX'] ?? -1] ?? null, $arr['aPltfS']['txt'] ?? null);

            foreach ([$fromLoc, $toLoc] as $l) {
                if ($l !== null && $l['country'] !== '') {
                    $countries[$l['country']] = true;
                }
            }

            // PLAN UND IST GETRENNT. Bisher stand hier "Ist, sonst Plan" als
            // Planzeit: Singen-Erzingen begann um 18:32 (Plan der Verbindung),
            // der IC 281 darin aber um 18:41 (seine Ist-Zeit) - ohne dass
            // irgendwo stand, dass er neun Minuten zu spät ist. Und der
            // Umstieg in Schaffhausen sah nach Fahrplan aus.
            $depTime = $this->hafasTime($baseDate, $dep['dTimeS'] ?? $dep['dTimeR'] ?? null, $dep['dTZOffset'] ?? null);
            $arrTime = $this->hafasTime($baseDate, $arr['aTimeS'] ?? $arr['aTimeR'] ?? null, $arr['aTZOffset'] ?? null);
            $depReal = isset($dep['dTimeR']) ? $this->hafasTime($baseDate, $dep['dTimeR'], $dep['dTZOffset'] ?? null) : null;
            $arrReal = isset($arr['aTimeR']) ? $this->hafasTime($baseDate, $arr['aTimeR'], $arr['aTZOffset'] ?? null) : null;

            if ($type === 'JNY') {
                $jny  = $sec['jny'] ?? [];
                $prod = $prodL[$jny['prodX'] ?? -1] ?? [];
                $ctx  = $prod['prodCtx'] ?? [];
                $prodName = self::productName($prod, $common['opL'] ?? []);

                $stops = $this->mapStops($jny['stopL'] ?? [], $locL, $baseDate);
                foreach ($stops as $s) {
                    if ($s['country'] !== '') {
                        $countries[$s['country']] = true;
                    }
                }

                $legs[] = [
                    'mode'         => 'train',
                    // Kennung des konkreten Zuglaufs. Damit lässt sich zu
                    // diesem Abschnitt später die Echtzeitlage nachladen
                    // (action=traindetails) - Grundlage der Live-Verfolgung.
                    'jid'          => (string) ($jny['jid'] ?? ''),
                    'geometry'     => $this->geometryOf($jny, $common),
                    'category'     => trim((string) ($ctx['catOut'] ?? '')),
                    'categoryName' => trim((string) ($ctx['catOutL'] ?? '')),
                    'line'         => self::lineName($ctx, $prodName, (string) ($jny['jid'] ?? '')) !== ''
                        ? self::lineName($ctx, $prodName, (string) ($jny['jid'] ?? ''))
                        : trim((string) ($ctx['matchId'] ?? '')),
                    'trainNumber'  => self::trainNumber($ctx, $prodName),
                    'name'         => $prodName,
                    'direction'    => trim((string) ($jny['dirTxt'] ?? '')),
                    'operator'     => trim((string) ($ctx['admin'] ?? '')),
                    'from'         => $fromLoc,
                    'to'           => $toLoc,
                    'stops'        => $stops,
                    'departure'    => $depTime,
                    'arrival'      => $arrTime,
                    'departureReal' => $depReal,
                    'arrivalReal'  => $arrReal,
                    // Verspätung bei der Abfahrt, wie bei der DB (mergeLegFlags).
                    'delay'        => $depReal !== null && $depTime !== null
                        ? (int) round((strtotime($depReal) - strtotime($depTime)) / 60) : null,
                    'durationMin'  => $this->diffMinutes($depTime, $arrTime),
                    // Auch der Zug, der zwar fährt, aber am EIGENEN Ein- oder
                    // Ausstieg nicht hält, fällt für diese Reise aus. Genau so
                    // sieht eine gesperrte Stammstrecke aus: die S-Bahn endet
                    // vorzeitig, und am Marienplatz steht dCncl, nicht isCncl.
                    'cancelled'    => (bool) ($jny['isCncl'] ?? false)
                        || !empty($dep['dCncl']) || !empty($arr['aCncl']),
                ];
                // Ohne Ist-Zeit fehlt das Feld, wie bei den anderen Quellen.
                $legs[count($legs) - 1] = array_filter($legs[count($legs) - 1], static fn($v) => $v !== null)
                    + ['from' => null, 'to' => null];
            } else {
                // Alles außer einer Fahrt ist ein Weg zu Fuß: WALK, TRSF,
                // aber auch seltenere Typen wie DEVI oder KISS. Sie hier
                // aufzuführen wäre zu eng - was kein JNY ist, fährt nicht.
                $walk = [
                    'mode'        => 'walk',
                    'kind'        => strtolower($type),
                    'from'        => $fromLoc,
                    'to'          => $toLoc,
                    'departure'   => $depTime,
                    'arrival'     => $arrTime,
                    'durationMin' => $this->diffMinutes($depTime, $arrTime),
                    // Wechselt der Halt, geht man wirklich ein Stück.
                    'changesPlace' => ($fromLoc['name'] ?? '') !== ($toLoc['name'] ?? ''),
                ];
                // Länge und, bei Umstiegen, der Weg selbst - für die
                // gestrichelte Linie auf der Karte.
                $gis = $sec['gis'] ?? [];
                if (isset($gis['dist']) && is_numeric($gis['dist'])) {
                    $walk['distance'] = (int) $gis['dist'];
                }
                $weg = $this->geometryOf($gis, $common);
                if (count($weg) > 1) {
                    $walk['geometry'] = $weg;
                }
                $legs[] = $walk;
            }
        }

        if ($legs === []) {
            return null;
        }

        $trainLegs = array_values(array_filter($legs, static fn($l) => $l['mode'] === 'train'));
        if ($trainLegs === []) {
            return null; // reine Fußweg-"Verbindungen" interessieren uns nicht
        }

        $depAll = $this->hafasTime($baseDate, $con['dep']['dTimeS'] ?? null, $con['dep']['dTZOffset'] ?? null);
        $arrAll = $this->hafasTime($baseDate, $con['arr']['aTimeS'] ?? null, $con['arr']['aTZOffset'] ?? null);

        // Buchungs-Deeplink: HAFAS liefert bei ÖBB einen fertigen Shop-Link.
        $bookingUrl = $con['trfRes']['clickout'] ?? null;

        // Identität der Verbindung. NICHT cid nehmen: das ist nur der Index
        // innerhalb einer Antwort ("C-0") und wiederholt sich beim
        // Weiterblättern auf jeder Seite. ctxRecon bezeichnet dagegen genau
        // diese eine Verbindung; fehlt es, tun es Ab- und Ankunftszeit.
        $recon = trim((string) ($con['ctxRecon'] ?? ''));
        $ident = $recon !== ''
            ? $recon
            : ($depAll ?? '') . '|' . ($arrAll ?? '') . '|' . (json_encode($legs) ?: '');

        return [
            'id'          => substr(sha1($ident), 0, 16),
            'departure'   => $depAll,
            'arrival'     => $arrAll,
            'durationMin' => $this->hafasDuration((string) ($con['dur'] ?? '')) ?: $this->diffMinutes($depAll, $arrAll),
            'changes'     => (int) ($con['chg'] ?? max(0, count($trainLegs) - 1)),
            'legs'        => $legs,
            // HAFAS rechnet jede Verbindung gegen die Echtzeitlage nach und
            // markiert, was so nicht mehr fahrbar ist - meist ein Anschluss,
            // den eine Verspätung schon gekappt hat. Stand bisher nirgends.
            'reachable'   => empty($con['isNotRdbl']),
            'countries'   => array_keys($countries),
            'bookingUrl'  => $bookingUrl,
            'price'       => null, // wird später von DB-Provider oder Fares.php gefüllt
            'source'      => 'oebb',
        ];
    }

    /**
     * Geometrie eines Abschnitts als [[lat, lon], ...] für die Karte.
     *
     * HAFAS liefert die Linien Google-encoded in common.polyL; der Abschnitt
     * verweist über jny.polyG.polyXL auf die Einträge. Wir dünnen auf
     * höchstens MAX_GEOMETRY_POINTS Stützpunkte aus - für eine
     * Übersichtskarte reicht das und die Antwort bleibt klein.
     *
     * @return array<int,array{0:float,1:float}>
     */
    private function geometryOf(array $jny, array $common, int $max = self::MAX_GEOMETRY_POINTS): array
    {
        $polyL = $common['polyL'] ?? [];
        $idx   = $jny['polyG']['polyXL'] ?? [];
        if ($polyL === [] || $idx === []) {
            return [];
        }

        // Die Halte des Abschnitts als Stuetzpunkte: sie muessen das
        // Ausduennen ueberleben, sonst liegt ein markierter Halt neben der
        // gezeichneten Linie. Nachgemessen am ICE 618 (2790 Punkte, 22
        // Halte): Heidelberg lag vorher 2,4 km daneben, der schlimmste Halt
        // 5,7 km. Mit Stuetzpunkten sind es 30 Meter.
        $anker = [];
        foreach (($jny['stopL'] ?? []) as $st) {
            $loc = ($common['locL'] ?? [])[$st['locX'] ?? -1] ?? null;
            if (isset($loc['crd']['y'], $loc['crd']['x'])) {
                $anker[] = [$loc['crd']['y'] / 1000000, $loc['crd']['x'] / 1000000];
            }
        }

        $points = [];
        foreach ($idx as $i) {
            $poly = $polyL[$i] ?? null;
            if ($poly === null) {
                continue;
            }
            $enc = $poly['crdEncYX'] ?? null;
            if (!is_string($enc) || $enc === '') {
                continue;
            }
            foreach ($this->decodePolyline($enc) as $p) {
                $points[] = $p;
            }
        }

        // Völlig falsch geführte Abschnitte VOR dem Ausdünnen heraus: Sonst
        // bleiben die Halte an der falschen Vorbeifahrt stehen, und die echte
        // Linie lief 600 m an Bad Friedrichshall vorbei.
        $points = self::dropWrongSections($points, $anker);

        // NACH LÄNGE, NICHT FEST 60: Auf 50 km waren 60 Punkte fein, auf
        // 800 km (Zürich-Wien) lag nur noch alle 13 km einer - die Linie war
        // eckig, andere Verbindungen daneben glatt. Jetzt etwa ein Punkt je
        // Kilometer, höchstens so viele wie für einen ganzen Zuglauf.
        if ($max === self::MAX_GEOMETRY_POINTS) {
            $km = 0.0;
            for ($i = 1, $n = count($points); $i < $n; $i++) {
                $kx = cos(deg2rad($points[$i][0]));
                $km += hypot($points[$i][0] - $points[$i - 1][0], ($points[$i][1] - $points[$i - 1][1]) * $kx) * 111.32;
            }
            $max = (int) min(self::MAX_RUN_GEOMETRY_POINTS, max(self::MAX_GEOMETRY_POINTS, ceil($km)));
        }
        return self::cleanLine($this->thin($points, $max, $anker), $anker);
    }

    /**
     * Kaputte Linienzüge von HAFAS bereinigen: erst Schleifen, dann Punkte
     * weit neben der Strecke, dann Zacken, zuletzt Abschnitte auf ganz
     * falschem Weg. Siehe dropLoops(), dropDetours(), dropSpikes() und
     * dropWrongSections().
     */
    public static function cleanLine(array $points, array $stops): array
    {
        return self::dropWrongSections(
            self::dropSpikes(self::dropDetours(self::dropLoops($points, $stops), $stops), $stops),
            $stops
        );
    }

    /**
     * Abschnitte zwischen zwei Halten, die einen unmöglichen Umweg fahren:
     * mehr als dreimal so lang wie die Luftlinie und mindestens 15 km länger.
     *
     * HAFAS führte den RE 8 (Würzburg - Stuttgart) von Heilbronn zurück durchs
     * Neckartal über Heidelberg nach Bietigheim-Bissingen. dropDetours() nahm
     * nur das Stück weiter als 20 km weg - auf der Karte blieben zwei Stummel
     * und ein Strich quer durchs Land. Hier fällt der ganze Abschnitt weg,
     * übrig bleibt die Gerade von Halt zu Halt; den Weg auf den Gleisen holt
     * die Karte dazu (feinlinie.js). Eine echte Bergstrecke mit Kehren kommt
     * auf gut das Zweieinhalbfache.
     *
     * @param array<int,array{0:float,1:float}> $points
     * @param array<int,array{0:float,1:float}> $stops
     */
    public static function dropWrongSections(array $points, array $stops): array
    {
        $n = count($points);
        if ($n < 3 || count($stops) < 2) {
            return $points;
        }
        $m = static function (array $a, array $b): float {
            $kx = cos(deg2rad(($a[0] + $b[0]) / 2));
            return hypot(($a[0] - $b[0]) * 111320, ($a[1] - $b[1]) * 111320 * $kx);
        };
        // Der Weg bis zu jedem Punkt. Ist die ganze Linie kaum länger als die
        // Luftlinien von Halt zu Halt, kann kein Abschnitt so falsch sein.
        $bis = [0.0];
        for ($i = 1; $i < $n; $i++) {
            $bis[$i] = $bis[$i - 1] + $m($points[$i - 1], $points[$i]);
        }
        $gerade = 0.0;
        for ($k = 1; $k < count($stops); $k++) {
            $gerade += $m($stops[$k - 1], $stops[$k]);
        }
        if ($bis[$n - 1] - $gerade <= 15000) {
            return $points;
        }
        // WELCHER PUNKT GEHÖRT ZU WELCHEM HALT? In der Reihenfolge der Halte,
        // mit der kleinsten Summe der Abstände - nicht einfach der nächste:
        // Führt die Linie zweimal am selben Halt vorbei, ist das nicht
        // unbedingt der richtige. Halte weiter als 1 km daneben zählen nicht.
        $abstaende = [];
        foreach ($stops as $h) {
            $kx = 111320 * cos(deg2rad($h[0]));
            $d = [];
            foreach ($points as $p) {
                $d[] = hypot(($p[0] - $h[0]) * 111320, ($p[1] - $h[1]) * $kx);
            }
            if (min($d) <= 1000) {
                $abstaende[] = $d;
            }
        }
        if (count($abstaende) < 2) {
            return $points;
        }
        $kosten = array_fill(0, $n, 0.0);
        $woher = [];
        foreach ($abstaende as $k => $d) {
            $neu = [];
            $best = INF;
            $bei = 0;
            for ($i = 0; $i < $n; $i++) {
                if ($kosten[$i] < $best) {
                    $best = $kosten[$i];
                    $bei = $i;
                }
                $neu[$i] = $best + $d[$i];
                $woher[$k][$i] = $bei;
            }
            $kosten = $neu;
        }
        $i = (int) array_search(min($kosten), $kosten, true);
        $lage = [];
        for ($k = count($abstaende) - 1; $k >= 0; $k--) {
            $lage[$k] = $i;
            $i = $woher[$k][$i];
        }
        $weg = [];
        for ($k = 1; $k < count($abstaende); $k++) {
            [$a, $b] = [$lage[$k - 1], $lage[$k]];
            $laenge = $bis[$b] - $bis[$a];
            $luft = $m($points[$a], $points[$b]);
            if ($laenge > 3 * $luft && $laenge - $luft > 15000) {
                for ($i = $a + 1; $i < $b; $i++) {
                    $weg[$i] = true;
                }
            }
        }
        return $weg === [] ? $points : array_values(array_diff_key($points, $weg));
    }

    /**
     * Zacken entfernen: ein Punkt, zu dem die Linie hin- und gleich wieder
     * zurückläuft (Hin- und Rückweg zusammen mehr als dreimal so lang wie
     * der direkte Weg, und mindestens 5 km Umweg), und der an keinem Halt
     * liegt. Übrig blieb so beim RE 4249 ein Punkt kurz vor Ulm zwischen
     * Bad Schussenried und Aulendorf - auf der Karte ein Strich 40 km nach
     * Norden und zurück. Ein Kopfbahnhof ist ein Halt und bleibt.
     *
     * @param array<int,array{0:float,1:float}> $points
     * @param array<int,array{0:float,1:float}> $stops
     */
    public static function dropSpikes(array $points, array $stops): array
    {
        $m = static function (array $a, array $b): float {
            $kx = cos(deg2rad(($a[0] + $b[0]) / 2));
            return hypot(($a[0] - $b[0]) * 111320, ($a[1] - $b[1]) * 111320 * $kx);
        };
        $amHalt = static function (array $p) use ($stops, $m): bool {
            foreach ($stops as $h) {
                if ($m($p, $h) <= 1500) {
                    return true;
                }
            }
            return false;
        };
        do {
            $weg = false;
            for ($i = 1, $n = count($points); $i < $n - 1; $i++) {
                $a = $points[$i - 1];
                $p = $points[$i];
                $b = $points[$i + 1];
                $umweg = $m($a, $p) + $m($p, $b);
                $direkt = $m($a, $b);
                if ($umweg > 3 * $direkt && $umweg - $direkt > 5000 && !$amHalt($p)) {
                    array_splice($points, $i, 1);
                    $weg = true;
                    break;
                }
            }
        } while ($weg);
        return $points;
    }

    /**
     * Schleifen aus einem Linienzug nehmen: Kehrt er an eine Stelle zurück,
     * an der er schon war (unter 500 m, aber mindestens 2 km Weg dazwischen),
     * fällt das Stück dazwischen weg.
     *
     * Der Zuglauf des RE 4249 fuhr von Bad Schussenried zurück bis Biberach
     * und wieder hin - dicht an der echten Strecke, also durch keine
     * Abstandsprüfung zu fangen. Ein echter Zug fährt eine Strecke nicht
     * zweimal. AUSNAHME Kopfbahnhof: Dort fährt er tatsächlich hinein und
     * auf demselben Gleis wieder hinaus. Deshalb gilt das Ergebnis nur, wenn
     * danach jeder Halt höchstens 300 m von der Linie entfernt liegt -
     * sonst bleibt der Linienzug, wie er war.
     *
     * @param array<int,array{0:float,1:float}> $points
     * @param array<int,array{0:float,1:float}> $stops
     */
    public static function dropLoops(array $points, array $stops): array
    {
        if (count($points) < 4) {
            return $points;
        }
        $m = static function (array $a, array $b): float {
            $kx = cos(deg2rad(($a[0] + $b[0]) / 2));
            return hypot(($a[0] - $b[0]) * 111320, ($a[1] - $b[1]) * 111320 * $kx);
        };
        $stapel = [];   // [punkt, Weg bis hierher in m]
        foreach ($points as $p) {
            $weg = $stapel === [] ? 0.0 : end($stapel)[1] + $m(end($stapel)[0], $p);
            $zurueck = null;
            for ($k = count($stapel) - 2; $k >= 0; $k--) {
                if ($weg - $stapel[$k][1] > 2000 && $m($stapel[$k][0], $p) < 500) {
                    $zurueck = $k;
                }
            }
            if ($zurueck !== null) {
                $stapel = array_slice($stapel, 0, $zurueck + 1);
                continue;
            }
            $stapel[] = [$p, $weg];
        }
        $ohne = array_column($stapel, 0);
        if (count($ohne) === count($points)) {
            return $points;
        }
        foreach ($stops as $h) {
            $nah = false;
            for ($i = 1, $n = count($ohne); $i < $n && !$nah; $i++) {
                // 300 m, nicht 1,5 km: Die Halte sind Stützpunkte der Linie
                // (thin()), liegen also auf ihr. Mit 1,5 km fiel in Koblenz
                // (CH) die Einfahrt weg - die S 36 aus Waldshut fährt dort
                // hinein und auf demselben Gleis wieder hinaus, der Halt lag
                // 650 m neben dem Rest und galt als "nah genug".
                $nah = self::segmentMeters($h, $ohne[$i - 1], $ohne[$i]) <= 300;
            }
            if (!$nah && count($ohne) > 1) {
                return $points;
            }
        }
        return $ohne;
    }

    /** Abstand eines Punktes von einer Strecke a-b, in Metern. */
    private static function segmentMeters(array $p, array $a, array $b): float
    {
        $kx = 111320 * cos(deg2rad($p[0]));
        $ax = ($a[1] - $p[1]) * $kx; $ay = ($a[0] - $p[0]) * 111320;
        $bx = ($b[1] - $p[1]) * $kx; $by = ($b[0] - $p[0]) * 111320;
        $dx = $bx - $ax; $dy = $by - $ay;
        $l2 = $dx * $dx + $dy * $dy;
        $t = $l2 > 0 ? max(0.0, min(1.0, -($ax * $dx + $ay * $dy) / $l2)) : 0.0;
        return hypot($ax + $t * $dx, $ay + $t * $dy);
    }

    /**
     * Punkte entfernen, die weit neben der Strecke von Halt zu Halt liegen.
     *
     * HAFAS liefert gelegentlich einen kaputten Linienzug: Beim RE 4249 Ulm -
     * Friedrichshafen machte er nach Ravensburg zweimal einen Abstecher über
     * Würzburg, Fulda und Kassel bis Hannover und zurück - auf der
     * Live-Karte eine Linie quer durch Deutschland. Ein Punkt bleibt, wenn
     * er nah genug an einem Stück zwischen zwei aufeinanderfolgenden Halten
     * liegt: 20 km, bei langen Stücken ohne Halt ein Drittel ihrer Länge.
     * So weit holt keine Bahnstrecke aus.
     *
     * @param array<int,array{0:float,1:float}> $points
     * @param array<int,array{0:float,1:float}> $stops
     */
    public static function dropDetours(array $points, array $stops): array
    {
        if (count($stops) < 2 || count($points) < 3) {
            return $points;
        }
        $km = static function (array $a, array $b): array {
            $kx = 111.32 * cos(deg2rad(($a[0] + $b[0]) / 2));
            return [($b[1] - $a[1]) * $kx, ($b[0] - $a[0]) * 111.32];
        };
        $stuecke = [];
        for ($i = 1, $n = count($stops); $i < $n; $i++) {
            [$dx, $dy] = $km($stops[$i - 1], $stops[$i]);
            $stuecke[] = [$stops[$i - 1], $dx, $dy, max(20.0, hypot($dx, $dy) / 3)];
        }
        // NUR DER ABSTAND, KEINE RICHTUNG. Eine Regel "nur vorwärts entlang
        // der Halte" schnitt bei Kopfbahnhöfen den Abstecher in den Bahnhof
        // ab (ICE 508: Leipzig Hbf lag danach 14 km neben der Linie).
        // Rücksprünge und Pendelstücke nimmt dropLoops().
        $out = [];
        foreach ($points as $p) {
            foreach ($stuecke as [$a, $dx, $dy, $erlaubt]) {
                [$px, $py] = $km($a, $p);
                $l2 = $dx * $dx + $dy * $dy;
                $t = $l2 > 0 ? max(0.0, min(1.0, ($px * $dx + $py * $dy) / $l2)) : 0.0;
                if (hypot($px - $t * $dx, $py - $t * $dy) <= $erlaubt) {
                    $out[] = $p;
                    continue 2;
                }
            }
        }
        return count($out) >= 2 ? $out : $points;
    }

    /**
     * Google-Encoded-Polyline-Dekodierung (Delta-kodierte Varints, Faktor 1e5).
     *
     * @return array<int,array{0:float,1:float}>
     */
    public static function decodePolyline(string $enc): array
    {
        $points = [];
        $index  = 0;
        $len    = strlen($enc);
        $lat    = 0;
        $lon    = 0;

        while ($index < $len) {
            foreach (['lat', 'lon'] as $which) {
                $shift  = 0;
                $result = 0;
                do {
                    if ($index >= $len) {
                        return $points;
                    }
                    $b = ord($enc[$index++]) - 63;
                    $result |= ($b & 0x1f) << $shift;
                    $shift += 5;
                } while ($b >= 0x20);

                $delta = ($result & 1) ? ~($result >> 1) : ($result >> 1);
                if ($which === 'lat') {
                    $lat += $delta;
                } else {
                    $lon += $delta;
                }
            }
            $points[] = [$lat / 100000.0, $lon / 100000.0];
        }

        return $points;
    }

    /** Gleichmäßiges Ausdünnen; Anfang und Ende bleiben erhalten. */
    private function thin(array $points, int $max, array $anchors = []): array
    {
        $n = count($points);
        if ($n <= $max) {
            return $points;
        }

        // ANKER ZUERST: die Punkte, die einem Halt am naechsten liegen,
        // bleiben in jedem Fall stehen. Zwischen ihnen wird vereinfacht.
        // Damit liegt jeder Halt auf der gezeichneten Linie - und genau das
        // war das Problem: der Halt war markiert, die Linie lief daneben.
        $schnitte = [0];
        foreach ($anchors as $a) {
            $i = self::nearestIndex($points, $a);
            if ($i !== null && $i > 0 && $i < $n - 1) {
                $schnitte[] = $i;
            }
        }
        $schnitte[] = $n - 1;
        $schnitte = array_values(array_unique($schnitte));
        sort($schnitte);

        // Die Toleranz so gross waehlen, dass das Budget gerade eingehalten
        // wird. Binaere Suche, weil sich die Punktzahl nicht vorausberechnen
        // laesst.
        //
        // SECHZEHN Schritte, nicht vierzig: nachgemessen am ICE 618 liefern
        // beide dasselbe Ergebnis (schlimmster Halt 25,8 m), vierzig kosten
        // aber dreimal so viel - 0,31 statt 0,11 Millionen Abstandsrechnungen
        // je Abschnitt. Das faellt bei sechs Treffern mit mehreren
        // Abschnitten ins Gewicht.
        $lo = 0.0;
        $hi = 1.0;   // Grad, grob 111 km - mehr vereinfacht nichts mehr
        $best = null;
        for ($k = 0; $k < 16; $k++) {
            $mid = ($lo + $hi) / 2;
            $versuch = self::simplifyBetween($points, $schnitte, $mid);
            if (count($versuch) <= $max) {
                $best = $versuch;
                $hi = $mid;
            } else {
                $lo = $mid;
            }
        }

        // Selbst die groebste Vereinfachung sprengt das Budget - das kann nur
        // passieren, wenn es mehr Anker als Budget gibt. Dann bleibt die alte,
        // gleichmaessige Auswahl: lieber ungenau als gar keine Linie.
        if ($best === null) {
            $step = ($n - 1) / ($max - 1);
            $out  = [];
            for ($i = 0; $i < $max; $i++) {
                $out[] = $points[(int) round($i * $step)];
            }
            return $out;
        }

        return $best;
    }

    /**
     * Douglas-Peucker je Teilstueck zwischen zwei Ankern.
     *
     * @param array<int,array{0:float,1:float}> $points
     * @param int[] $schnitte aufsteigende Indizes, erster 0, letzter n-1
     * @return array<int,array{0:float,1:float}>
     */
    private static function simplifyBetween(array $points, array $schnitte, float $eps): array
    {
        $out = [];
        for ($i = 0, $m = count($schnitte) - 1; $i < $m; $i++) {
            $teil = self::douglasPeucker(
                array_slice($points, $schnitte[$i], $schnitte[$i + 1] - $schnitte[$i] + 1),
                $eps
            );
            array_pop($teil);          // Endpunkt ist Startpunkt des naechsten
            foreach ($teil as $p) {
                $out[] = $p;
            }
        }
        $out[] = $points[$schnitte[count($schnitte) - 1]];
        return $out;
    }

    /**
     * Douglas-Peucker: behaelt die Punkte, die die Form tragen.
     *
     * Gegenueber dem frueheren "jeder n-te Punkt" ist das der entscheidende
     * Unterschied. Auf einer geraden Schnellfahrstrecke braucht es kaum
     * Stuetzpunkte, in einer Kurve viele - gleichmaessiges Auswaehlen gibt
     * beiden gleich viele und schneidet dadurch Boegen ab.
     *
     * Iterativ statt rekursiv: 2790 Punkte sind in HAFAS-Antworten normal,
     * und PHPs Standard-Stapeltiefe ist nicht unbegrenzt.
     *
     * @param array<int,array{0:float,1:float}> $ps
     * @return array<int,array{0:float,1:float}>
     */
    private static function douglasPeucker(array $ps, float $eps): array
    {
        $n = count($ps);
        if ($n < 3) {
            return $ps;
        }
        $behalten = array_fill(0, $n, false);
        $behalten[0] = true;
        $behalten[$n - 1] = true;

        $stapel = [[0, $n - 1]];
        while ($stapel !== []) {
            [$a, $b] = array_pop($stapel);
            if ($b - $a < 2) {
                continue;
            }
            $maxD = 0.0;
            $maxI = 0;
            for ($i = $a + 1; $i < $b; $i++) {
                $d = self::pointLineDistance($ps[$i], $ps[$a], $ps[$b]);
                if ($d > $maxD) {
                    $maxD = $d;
                    $maxI = $i;
                }
            }
            if ($maxD > $eps) {
                $behalten[$maxI] = true;
                $stapel[] = [$a, $maxI];
                $stapel[] = [$maxI, $b];
            }
        }

        $out = [];
        for ($i = 0; $i < $n; $i++) {
            if ($behalten[$i]) {
                $out[] = $ps[$i];
            }
        }
        return $out;
    }

    /**
     * Abstand eines Punktes zur Strecke A-B, in Grad.
     *
     * Ebene Naeherung mit Breitenausgleich - ueber die Laenge eines
     * Streckenabschnitts genau genug und ohne Projektion.
     *
     * @param array{0:float,1:float} $p
     * @param array{0:float,1:float} $a
     * @param array{0:float,1:float} $b
     */
    private static function pointLineDistance(array $p, array $a, array $b): float
    {
        $kx = cos(deg2rad($p[0]));
        $ax = ($a[1] - $p[1]) * $kx;
        $ay = $a[0] - $p[0];
        $bx = ($b[1] - $p[1]) * $kx;
        $by = $b[0] - $p[0];
        $dx = $bx - $ax;
        $dy = $by - $ay;
        $len2 = $dx * $dx + $dy * $dy;
        $t = $len2 > 0.0 ? max(0.0, min(1.0, -($ax * $dx + $ay * $dy) / $len2)) : 0.0;
        return sqrt(($ax + $dx * $t) ** 2 + ($ay + $dy * $t) ** 2);
    }

    /**
     * Index des Polylinienpunktes, der einem Ort am naechsten liegt.
     *
     * @param array<int,array{0:float,1:float}> $points
     * @param array{0:float,1:float} $ziel
     */
    private static function nearestIndex(array $points, array $ziel): ?int
    {
        $kx = cos(deg2rad($ziel[0]));
        $best = null;
        $bestD = INF;
        foreach ($points as $i => $p) {
            $dx = ($p[1] - $ziel[1]) * $kx;
            $dy = $p[0] - $ziel[0];
            $d = $dx * $dx + $dy * $dy;
            if ($d < $bestD) {
                $bestD = $d;
                $best = $i;
            }
        }
        return $best;
    }

    /**
     * Zwischenhalte eines Abschnitts.
     * Die Ländercodes hier sind die Grundlage dafür, dass Fares.php eine
     * grenzquerende Fahrt korrekt aufteilen kann (z.B. Wien-Salzburg = AT,
     * Salzburg-München = DE) statt sie pauschal zu halbieren.
     */
    private function mapStops(array $stopL, array $locL, string $baseDate): array
    {
        $out = [];
        foreach ($stopL as $s) {
            $loc = $locL[$s['locX'] ?? -1] ?? null;
            if ($loc === null) {
                continue;
            }
            $out[] = [
                'id'        => (string) ($loc['extId'] ?? ''),
                'name'      => (string) ($loc['name'] ?? ''),
                'country'   => strtolower((string) ($loc['countryCodeL'][0] ?? '')),
                'lat'       => isset($loc['crd']['y']) ? $loc['crd']['y'] / 1000000 : null,
                'lon'       => isset($loc['crd']['x']) ? $loc['crd']['x'] / 1000000 : null,
                // Plan und Ist getrennt, wie im Zuglauf (journeyDetails).
                'arrival'   => $this->hafasTime($baseDate, $s['aTimeS'] ?? $s['aTimeR'] ?? null, $s['aTZOffset'] ?? null),
                'departure' => $this->hafasTime($baseDate, $s['dTimeS'] ?? $s['dTimeR'] ?? null, $s['dTZOffset'] ?? null),
                'arrivalReal'   => isset($s['aTimeR']) ? $this->hafasTime($baseDate, $s['aTimeR'], $s['aTZOffset'] ?? null) : null,
                'departureReal' => isset($s['dTimeR']) ? $this->hafasTime($baseDate, $s['dTimeR'], $s['dTZOffset'] ?? null) : null,
                'platform'  => $s['dPltfS']['txt'] ?? $s['aPltfS']['txt'] ?? null,
            ];
            foreach (['arrivalReal', 'departureReal'] as $k) {
                if ($out[count($out) - 1][$k] === null) {
                    unset($out[count($out) - 1][$k]);
                }
            }
        }
        return $out;
    }

    private function mapLocation(?array $loc, ?string $platform): ?array
    {
        if ($loc === null) {
            return null;
        }
        return [
            'id'       => (string) ($loc['extId'] ?? ''),
            'name'     => (string) ($loc['name'] ?? ''),
            'country'  => strtolower((string) ($loc['countryCodeL'][0] ?? '')),
            'platform' => $platform !== null && $platform !== '' ? $platform : null,
            // Koordinaten brauchen wir für die Distanz- und damit Preisschätzung.
            'lat'      => isset($loc['crd']['y']) ? $loc['crd']['y'] / 1000000 : null,
            'lon'      => isset($loc['crd']['x']) ? $loc['crd']['x'] / 1000000 : null,
        ];
    }

    /**
     * HAFAS-Zeiten sind "HHMMSS" oder "DDHHMMSS" (DD = Tagesversatz zur Basis).
     * Zusammen mit dem Minuten-Offset ergibt das einen ISO-8601-Zeitstempel.
     */
    private function hafasTime(string $baseDate, ?string $time, ?int $tzOffsetMin): ?string
    {
        if ($time === null || $time === '') {
            return null;
        }

        $dayOffset = 0;
        if (strlen($time) === 8) {
            $dayOffset = (int) substr($time, 0, 2);
            $time      = substr($time, 2);
        }
        if (strlen($time) !== 6) {
            return null;
        }

        $dt = DateTimeImmutable::createFromFormat(
            'Ymd His',
            $baseDate . ' ' . $time,
            new DateTimeZone('UTC')
        );
        if ($dt === false) {
            return null;
        }
        if ($dayOffset > 0) {
            $dt = $dt->modify('+' . $dayOffset . ' day');
        }

        $offset = $tzOffsetMin ?? 60;
        $sign   = $offset < 0 ? '-' : '+';
        $abs    = abs($offset);

        return $dt->format('Y-m-d\TH:i:s')
            . $sign . str_pad((string) intdiv($abs, 60), 2, '0', STR_PAD_LEFT)
            . ':' . str_pad((string) ($abs % 60), 2, '0', STR_PAD_LEFT);
    }

    /**
     * "043800" -> 278 Minuten, "01103000" -> 1 Tag 10:30 = 2070 Minuten.
     *
     * DIE TAGE ZÄHLEN MIT. Ab 24 Stunden stellt HAFAS zwei Ziffern für die
     * Tage voran. Früher wurden sie abgeschnitten, und München–Sofia stand
     * mit 10 statt 34 Stunden in der Liste.
     */
    private function hafasDuration(string $dur): int
    {
        $tage = 0;
        if (strlen($dur) === 8) {
            $tage = (int) substr($dur, 0, 2);
            $dur  = substr($dur, 2);
        }
        if (strlen($dur) !== 6) {
            return 0;
        }
        return $tage * 1440 + ((int) substr($dur, 0, 2)) * 60 + (int) substr($dur, 2, 2);
    }

    private function diffMinutes(?string $from, ?string $to): int
    {
        if ($from === null || $to === null) {
            return 0;
        }
        try {
            $a = new DateTimeImmutable($from);
            $b = new DateTimeImmutable($to);
        } catch (Exception $e) {
            return 0;
        }
        return (int) round(($b->getTimestamp() - $a->getTimestamp()) / 60);
    }

    // ------------------------------------------------------------------

    /**
     * Eine Anfrage an den HAFAS-Server.
     *
     * $cfg ergänzt die Dienstkonfiguration. Wichtig ist dort vor allem
     * rtMode: 'REALTIME' lässt HAFAS mit der Echtzeitlage routen, statt mit
     * dem Fahrplan. Verbindungen, deren Anschluss eine Verspätung schon
     * gekappt hat, fallen dann weg, und ausgefallene Züge werden umfahren.
     * Nachgemessen, was der ÖBB-Server annimmt: rtMode steht in `cfg`, nicht
     * in `req` (dort: "Parser error"), und von den Werten, die andere
     * HAFAS-Server kennen, gehen SERVER_DEFAULT, REALTIME und FULL - HYBRID
     * nicht.
     *
     * @param array<string,mixed> $cfg
     * @return array{ok:bool,error:?string,data:array}
     */
    private function call(string $method, array $req, array $cfg = []): array
    {
        $payload = [
            'auth'    => $this->cfg['auth'],
            'client'  => $this->cfg['client'],
            'ver'     => $this->cfg['ver'],
            'lang'    => $this->cfg['lang'],
            'svcReqL' => [[
                'cfg'  => ['polyEnc' => 'GPA'] + $cfg,
                'meth' => $method,
                'req'  => $req,
            ]],
        ];

        $res = $this->http->postJson($this->cfg['endpoint'], $payload, [
            'User-Agent' => 'Dalvik/2.1.0 (Linux; U; Android 13)',
        ]);

        if (!$res['ok']) {
            return ['ok' => false, 'error' => $res['error'] ?? ('HTTP ' . $res['status']), 'data' => []];
        }
        if ($res['json'] === null) {
            return ['ok' => false, 'error' => 'Ungültige Antwort (kein JSON)', 'data' => []];
        }

        $body = $res['json'];
        if (($body['err'] ?? 'OK') !== 'OK') {
            return ['ok' => false, 'error' => 'HAFAS: ' . ($body['errTxt'] ?? $body['err']), 'data' => []];
        }

        $svc = $body['svcResL'][0] ?? null;
        if ($svc === null) {
            return ['ok' => false, 'error' => 'HAFAS: leere Antwort', 'data' => []];
        }
        if (($svc['err'] ?? 'OK') !== 'OK') {
            return ['ok' => false, 'error' => 'HAFAS: ' . ($svc['errTxt'] ?? $svc['err']), 'data' => []];
        }

        return ['ok' => true, 'error' => null, 'data' => $svc];
    }
}
