<?php
/**
 * Die Übersetzer der Fremdquellen prüfen - mit aufgezeichneten Antworten.
 *
 *   php bin/test_providers.php
 *
 * WOZU: Die Anbindungen an HAFAS, DB und MVG sind der zerbrechliche Teil der
 * App. Die Formate gehören anderen und ändern sich ohne Ankündigung, und ein
 * Fehler im Übersetzen fällt nicht als Absturz auf, sondern als falscher
 * Text: "U" statt "U5", ein Ausfall, der nicht als Ausfall ankommt, ein
 * Sparpreis, der als Flexpreis dasteht. Die Antworten unter bin/fixtures
 * sind echte, gekürzte Antworten der Dienste (aufgezeichnet 2026-09);
 * geprüft wird, was die App daraus macht.
 *
 * Kein Netz, keine Abhängigkeiten - läuft mit jedem PHP ab 8.1.
 */

declare(strict_types=1);

// Nur auf der Kommandozeile - wie import_ch_istdaten.php. Liegt bin/ auf
// dem Server, sperrt bin/.htaccess den Zugriff; das hier ist die zweite
// Sicherung, falls die einmal fehlt.
if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("Nur auf der Kommandozeile.\n");
}

$lib = __DIR__ . '/../public/api/lib';
require_once __DIR__ . '/../public/api/lib/Extras.php';
require $lib . '/Health.php';
require $lib . '/Http.php';
require $lib . '/Text.php';
require $lib . '/Walks.php';
require $lib . '/Products.php';
require $lib . '/SwissLines.php';
require $lib . '/Fares.php';
require $lib . '/GbFares.php';
require $lib . '/Providers/OebbHafas.php';
require $lib . '/Providers/DbVendo.php';
require $lib . '/Providers/Mvg.php';
require $lib . '/Providers/MvvEfa.php';
require $lib . '/Providers/CityAlerts.php';
require $lib . '/StationWalks.php';
require $lib . '/CityTrips.php';
require $lib . '/Inbound.php';
require $lib . '/Providers/Overpass.php';
require $lib . '/Cache.php';
require $lib . '/TrackLine.php';
require $lib . '/Providers/CoachSequence.php';
require $lib . '/Providers/SwissOpenData.php';
require $lib . '/Providers/BelgiumIrail.php';
require $lib . '/GtfsRt.php';
require $lib . '/Providers/SwissGtfsRt.php';
require $lib . '/Providers/GermanyGtfsRt.php';
require $lib . '/Providers/NetherlandsGtfsRt.php';
require $lib . '/Providers/FranceSncf.php';
require $lib . '/Providers/NetherlandsNs.php';
require $lib . '/Providers/GreatBritainDarwin.php';
require $lib . '/LiveDelays.php';
require $lib . '/Providers/SwissTransport.php';
require $lib . '/Locations.php';
require $lib . '/Punctuality.php';
require $lib . '/DbDelayArchive.php';
require $lib . '/CoupledPlatforms.php';
require_once $lib . '/Fleet.php';
require $lib . '/FleetLearner.php';
require $lib . '/DelayWatch.php';
require $lib . '/DelfiData.php';
require_once $lib . '/Providers/SwissFare.php';
require_once $lib . '/Providers/Weather.php';
require $lib . '/Providers/SwissSiriSx.php';
require $lib . '/MvgRail.php';
require $lib . '/Providers/DbApi.php';
require $lib . '/Providers/SwissOjp.php';
require $lib . '/Providers/SwissFormation.php';
require $lib . '/WebPush.php';
require $lib . '/PushWatch.php';
require $lib . '/WagenTipp.php';
require $lib . '/PriceWatch.php';

$gesamt = 0;
$fehler = 0;

function pruefe(string $name, mixed $ist, mixed $soll): void
{
    global $gesamt, $fehler;
    $gesamt++;
    if ($ist === $soll) {
        echo "  ok   $name\n";
        return;
    }
    $fehler++;
    echo "  FAIL $name\n";
    echo '         erwartet: ' . json_encode($soll, JSON_UNESCAPED_UNICODE) . "\n";
    echo '         bekommen: ' . json_encode($ist, JSON_UNESCAPED_UNICODE) . "\n";
}

/** Private Methode aufrufen - die Übersetzer sind absichtlich nicht öffentlich. */
function privat(object|string $ziel, string $methode, mixed ...$args): mixed
{
    $m = new ReflectionMethod($ziel, $methode);
    return $m->invoke(is_object($ziel) ? $ziel : null, ...$args);
}

function fixture(string $name): array
{
    return json_decode((string) file_get_contents(__DIR__ . '/fixtures/' . $name), true, 512, JSON_THROW_ON_ERROR);
}

$http = new Http(1);

// ---------------------------------------------------------------------
echo "\nMVG - Verbindungen im App-Format\n";

$mvg    = new Mvg($http, ['endpoint' => 'https://example.invalid']);
$routes = fixture('mvg_routes.json');
$j      = privat($mvg, 'mapRoute', $routes[0]);

pruefe('U-Bahn heißt nach der Linie', [$j['legs'][0]['category'], $j['legs'][0]['line']], ['U', 'U5']);
pruefe('keine Zugnummer im Linienverkehr', $j['legs'][0]['trainNumber'], '');
pruefe('Abfahrt mit Zone', substr((string) $j['departure'], 11, 5), '23:36');
pruefe('Ankunft aus "plannedDeparture" des Ziels', substr((string) $j['arrival'], 11, 5), '23:43');
pruefe('Tarifzone M', $j['tariffZones'], [0]);
pruefe('Deutschlandticket gilt im MVV', $j['legs'][0]['dTicket'], 'Deutschlandticket gültig');
pruefe('Streckenverlauf aus der Polylinie', count($j['legs'][0]['geometry']) > 2, true);
// Die Rolltreppe am Hauptbahnhof war bei der Aufnahme tatsächlich gestört,
// den Aufzug hat die Fixture dazugesetzt.
pruefe('gestörter Aufzug und Rolltreppe am Ausstieg',
    $j['legs'][0]['stationNotes'],
    [['at' => 'to', 'text' => 'Ein Aufzug und eine Rolltreppe außer Betrieb (laut MVG).']]);

$ausfall = $routes[1];
$ausfall['parts'][0]['isCancelled'] = true;
pruefe('fällt ein Abschnitt aus, ist die Verbindung keine Alternative',
    privat($mvg, 'mapRoute', $ausfall), null);

$mitFussweg = $routes[1];
$weg = $mitFussweg['parts'][0];
$weg['line'] = ['transportType' => 'PEDESTRIAN'];
array_unshift($mitFussweg['parts'], $weg);
$jw = privat($mvg, 'mapRoute', $mitFussweg);
pruefe('Fußweg ist ein eigener Abschnitt, kein Zug', [$jw['legs'][0]['mode'], $jw['changes']], ['walk', 0]);

// ---------------------------------------------------------------------
echo "\nDB - alle Tarife einer Verbindung\n";

$recon = fixture('db_recon.json');
$ohne  = DbVendo::mapOffers($recon, false);
$zweite = array_values(array_filter($ohne['fares'], static fn($f) => $f['class'] === 2));
pruefe('drei Tarife in der 2. Klasse, günstigste zuerst',
    array_map(static fn($f) => [$f['name'], $f['amount']], $zweite),
    [['Super Sparpreis', 79.99], ['Sparpreis', 88.99], ['Flexpreis', 118.8]]);
pruefe('Bedingungen am Super Sparpreis',
    array_column($zweite[0]['conditions'], 'text'),
    ['Zugbindung', 'Stornierung ausgeschlossen', 'Kein City-Ticket']);
pruefe('ohne BahnCard: Rabattpreise getrennt, nicht als eigene Tarife',
    [count($ohne['withBahnCard']), min(array_column($ohne['withBahnCard'], 'amount'))], [3, 59.4]);
pruefe('Probe-BahnCards als Rechenbeispiel',
    array_column($ohne['bahncard'], 'name'), ['Probe BahnCard 25', 'Probe BahnCard 50']);
pruefe('Sitzplatzreservierung', [$ohne['seat']['amount'], $ohne['seat']['available']], [5.5, true]);

$mit = DbVendo::mapOffers($recon, true);
pruefe('mit BahnCard: der Rabattpreis IST der eigene Preis',
    count(array_filter($mit['fares'], static fn($f) => $f['discountNote'] !== null)), 3);

// ---------------------------------------------------------------------
echo "\nDB - Ausstattung und Zugang\n";

$vm = ['zugattribute' => [
    ['key' => 'BR', 'value' => 'Bordrestaurant'],
    ['key' => 'FB', 'value' => 'Fahrradmitnahme begrenzt möglich'],
    ['key' => 'FR', 'value' => 'Fahrradmitnahme reservierungspflichtig'],
    ['key' => 'IZ', 'value' => 'Intercity 2: Info unter www.bahn.de/ic2'],
    ['key' => 'RP', 'value' => 'Reservierungspflicht'],
]];
pruefe('Ausstattung: Werbung raus, Fahrrad einmal, die strengere Angabe gewinnt',
    array_map(static fn($a) => [$a['label'], $a['important']], DbVendo::amenitiesOf($vm)),
    [['Bordrestaurant', false], ['Fahrrad nur mit Reservierung', true], ['Reservierungspflicht', true]]);

$abschnitt = [
    'abfahrtsOrt' => 'Hannover Hbf',
    'ankunftsOrt' => 'Hamburg Hbf',
    'himMeldungen' => [
        ['text' => 'Hamburg Hbf: Aufgrund einer Aufzugserneuerung Gleis 13/14 steht dieser nicht zur Verfügung.'],
        ['text' => 'Celle: Aufzug außer Betrieb.'],
        ['text' => 'Hamburg Hbf: Bauarbeiten am Wochenende.'],
    ],
];
pruefe('Zugangsmeldung nur am eigenen Ausstieg, ohne Bahnhofsnamen',
    DbVendo::stationNotesOf($abschnitt),
    [['at' => 'to', 'text' => 'Aufgrund einer Aufzugserneuerung Gleis 13/14 steht dieser nicht zur Verfügung.']]);

// ---------------------------------------------------------------------
echo "\nHAFAS - Ausfall am eigenen Halt, Echtzeit-Erreichbarkeit\n";

$oebb = new OebbHafas($http, [
    'endpoint' => 'https://example.invalid', 'auth' => [], 'client' => [], 'ver' => '1', 'lang' => 'deu',
]);
$common = [
    'locL' => [
        ['name' => 'München Ost', 'extId' => '8000262', 'crd' => ['x' => 11604975, 'y' => 48127437]],
        ['name' => 'München Marienplatz', 'extId' => '8004135', 'crd' => ['x' => 11575382, 'y' => 48137047]],
    ],
    'prodL' => [['name' => 'S 2', 'prodCtx' => ['catOut' => 'DB', 'line' => 'S2', 'num' => '6234']]],
];
$con = [
    'date' => '20260924',
    'dep' => ['dTimeS' => '090000', 'dTZOffset' => 120],
    'arr' => ['aTimeS' => '090500', 'aTZOffset' => 120],
    'isNotRdbl' => true,
    'secL' => [[
        'type' => 'JNY',
        'dep' => ['locX' => 0, 'dTimeS' => '090000', 'dTZOffset' => 120],
        // Die S-Bahn fährt, hält aber am Marienplatz nicht - Stammstrecke gesperrt.
        'arr' => ['locX' => 1, 'aTimeS' => '090500', 'aTZOffset' => 120, 'aCncl' => true],
        'jny' => ['prodX' => 0, 'jid' => 'x', 'dirTxt' => 'Petershausen'],
    ]],
];
$hj = privat($oebb, 'mapConnection', $con, $common);
pruefe('Halt am Ziel ausgefallen = Abschnitt fällt aus', $hj['legs'][0]['cancelled'], true);
pruefe('isNotRdbl kommt als reachable=false an', $hj['reachable'], false);
pruefe('S-Bahn heißt nach der Linie', $hj['legs'][0]['line'], 'S2');

// ---------------------------------------------------------------------
echo "\nStadtfahrten - Blättern, Kennungen, Zusammenführen\n";

$ctx = CityTrips::scrollFor('2026-09-24T09:14:00+02:00', 1);
pruefe('Blätterkontext ist ein Zeitpunkt', $ctx, 'mvg|2026-09-24|09:15');
pruefe('und lässt sich zurücklesen', CityTrips::parseScroll((string) $ctx), ['2026-09-24', '09:15']);
pruefe('HAFAS-Kontext ist kein MVG-Kontext', CityTrips::parseScroll('3|OF|MT#14#1'), null);
pruefe('UTC für die MVG', CityTrips::utc('2026-09-24', '09:00'), '2026-09-24T07:00:00.000Z');

pruefe('dieselbe Fahrt, dieselbe Kennung - auch aus einer neuen Antwort',
    CityTrips::stableId($j) === CityTrips::stableId(privat($mvg, 'mapRoute', $routes[0])), true);

$labels = static fn(array $x): array => array_map(
    static fn($l) => (string) ($l['line'] ?? ''),
    array_values(array_filter($x['legs'], static fn($l) => $l['mode'] === 'train'))
);
$hafasGleich = array_merge($j, ['source' => 'oebb']);
$zweiteMvg = privat($mvg, 'mapRoute', $routes[1]);
$zusammen = CityTrips::merge([$hafasGleich], [$j, $zweiteMvg], $labels);
pruefe('Doppeltes aus HAFAS und MVG einmal, HAFAS gewinnt',
    array_map(static fn($x) => $x['source'], $zusammen), ['oebb', 'mvg']);

$fern = [
    'id' => 'ice', 'source' => 'oebb', 'countries' => ['de'], 'price' => ['amount' => 79.99],
    'departure' => '2026-09-23T23:55:00+02:00', 'arrival' => '2026-09-24T04:00:00+02:00',
    'legs' => [['mode' => 'train', 'line' => '', 'category' => 'ICE',
        'departure' => '2026-09-23T23:55:00+02:00', 'arrival' => '2026-09-24T04:00:00+02:00']],
];
$komplett = CityTrips::compose($j, $fern, true);
pruefe('Zubringer + ICE: eine Verbindung, Preis vom ICE',
    [$komplett['changes'], $komplett['price']['amount'], $komplett['feeder']['side'], $komplett['durationMin']],
    [1, 79.99, 'from', 264]);

// ---------------------------------------------------------------------
echo "\nDB - Abfahrtstafel an Halten, die HAFAS nicht kennt\n";

// Aufgezeichnet an der Bushaltestelle Studentenstadt (790669), gekürzt.
$tafelDb = DbVendo::mapBoard(['entries' => [
    ['bahnhofsId' => '790669', 'zeit' => '2026-10-20T16:39:00', 'journeyId' => '2|#VN#1#ZE#181#',
        'verkehrmittel' => ['name' => 'Bus 181', 'linienNummer' => '181', 'kurzText' => 'Bus', 'produktGattung' => 'BUS'],
        'terminus' => 'Wallnerstraße'],
    ['bahnhofsId' => '625226', 'zeit' => '2026-10-19T16:16:00', 'ezZeit' => '2026-10-19T16:18:00',
        'verkehrmittel' => ['name' => 'U6', 'linienNummer' => 'U6', 'kurzText' => 'U', 'produktGattung' => 'UBAHN'],
        'terminus' => 'Goetheplatz'],
    ['bahnhofsId' => '1', 'verkehrmittel' => ['name' => 'ohne Zeit']],
]]);
pruefe('Bus: Gattung, Linie, Richtung, Planzeit mit Zone',
    [$tafelDb[0]['category'], $tafelDb[0]['line'], $tafelDb[0]['direction'], $tafelDb[0]['planned'], $tafelDb[0]['real']],
    ['Bus', '181', 'Wallnerstraße', '2026-10-20T16:39:00+02:00', null]);
pruefe('U-Bahn mit Ist-Zeit: zwei Minuten Verspätung', [$tafelDb[1]['category'], $tafelDb[1]['delay']], ['U', 2]);
pruefe('Eintrag ohne Zeit fällt weg', count($tafelDb), 2);

// ---------------------------------------------------------------------
echo "\nDB - Zuglauf für die Live-Verfolgung (U-Bahn, Tram)\n";

$lauf = DbVendo::mapTrip([
    'zugName' => 'STR 18', 'cancelled' => false,
    'halte' => [
        ['id' => 'A=1@O=Schwanseestraße, München@X=11596750@Y=48103301@L=625624@', 'extId' => '625624',
         'name' => 'Schwanseestraße, München', 'kategorie' => 'STR',
         'abfahrt' => ['sollzeit' => '2026-09-23T22:34:00', 'echtzeit' => '2026-09-23T22:35:00']],
        ['id' => 'A=1@O=Ostfriedhof, München@X=11582880@Y=48119464@L=625594@', 'extId' => '625594',
         'name' => 'Ostfriedhof, München', 'kategorie' => 'STR',
         'ankunft' => ['sollzeit' => '2026-09-23T22:40:00', 'echtzeit' => '2026-09-23T22:43:00']],
    ],
]);
pruefe('Tram mit Linie und Echtzeit', [$lauf['category'], $lauf['line'], $lauf['hasRealtime'], $lauf['delay']], ['STR', '18', true, 3]);
pruefe('Koordinaten aus der Halt-Kennung', [$lauf['stops'][1]['lat'], $lauf['stops'][1]['lon']], [48.119464, 11.58288]);
pruefe('Zeiten mit Zone', $lauf['stops'][0]['departureReal'], '2026-09-23T22:35:00+02:00');

// ---------------------------------------------------------------------
echo "\nOSM - Ebenen von Treppen und Aufzügen\n";

pruefe('aufgezählt', Overpass::parseLevels('0;-1'), [0.0, -1.0]);
pruefe('Bereich mit negativen Zahlen', Overpass::parseLevels('-2--1'), [-1.0, -2.0]);
pruefe('Bereich aufwärts', Overpass::parseLevels('0-2'), [2.0, 1.0, 0.0]);
pruefe('Unsinn ist keine Ebene', Overpass::parseLevels('EG'), []);
$treppe = privat(Overpass::class, 'connector', [
    'type' => 'way', 'tags' => ['highway' => 'steps', 'conveying' => 'backward', 'level' => '0;-2'],
    'geometry' => [['lat' => 47.1, 'lon' => 8.1], ['lat' => 47.2, 'lon' => 8.2], ['lat' => 47.3, 'lon' => 8.3]],
]);
pruefe('Rolltreppe mit Richtung, Anfang und Ende',
    [$treppe['type'], $treppe['dir'], $treppe['levels'], $treppe['line']],
    ['escalator', 'backward', [0.0, -2.0], [[47.1, 8.1], [47.3, 8.3]]]);
pruefe('Treppe ohne Ebene bleibt draußen (Straßenraum)',
    privat(Overpass::class, 'connector', ['type' => 'way', 'tags' => ['highway' => 'steps'],
        'geometry' => [['lat' => 1, 'lon' => 1], ['lat' => 2, 'lon' => 2]]]), null);

// ---------------------------------------------------------------------
echo "\nDB - Wagenreihung (ICE 1211, München Hbf Gleis 12)\n";

$wr  = fixture('db_wagenreihung.json');
// Ein Ausfall der DB darf nicht als "keine Reihung" gemerkt werden.
$falschHttp = new class extends Http {
    public array $folge = [];
    public int $n = 0;
    public function __construct() {}
    public function withBrowserTls(): self { return $this; }
    public function getJson(string $url, array $headers = []): array
    {
        $this->n++;
        [$status, $json] = array_shift($this->folge);
        return ['ok' => $status === 200, 'status' => $status, 'body' => '', 'error' => null, 'json' => $json];
    }
};
$seqDir = sys_get_temp_dir() . '/tm-seq-' . bin2hex(random_bytes(4));
mkdir($seqDir);
$csTest = new CoachSequence($falschHttp, ['source' => 'bahnde', 'endpoint' => 'https://example.invalid/x'], new Cache($seqDir));
$frage = static fn(string $nr) => $csTest->sequence('8000261', $nr, 'ICE', '2026-12-22T15:02:00+01:00');
$falschHttp->folge = [[429, null], [200, $wr]];
pruefe('Wagenreihung: nach einem Aussetzer wird einmal nachgefasst', is_array($frage('1')) && !$csTest->failed, true);
$falschHttp->folge = [[0, null], [503, null], [200, $wr]];
pruefe('Wagenreihung: ein Ausfall wird als solcher gemeldet', [$frage('2'), $csTest->failed], [null, true]);
pruefe('Wagenreihung: ein Ausfall wird nicht gemerkt', is_array($frage('2')) && !$csTest->failed, true);
$falschHttp->folge = [[404, null]];
$falschHttp->n = 0;
pruefe('Wagenreihung: "gibt es nicht" ist kein Ausfall und wird gemerkt',
    [$frage('3'), $csTest->failed, $frage('3'), $falschHttp->n], [null, false, null, 1]);
array_map('unlink', glob($seqDir . '/*') ?: []);
@rmdir($seqDir);

$seq = CoachSequence::mapSequence($wr);
pruefe('Bahnsteig mit Sektoren A–G', [$seq['platform'], array_column($seq['sectors'], 'name')],
    ['12', ['A', 'B', 'C', 'D', 'E', 'F', 'G']]);
pruefe('zwei Zugteile, 14 Wagen', [count($seq['trains']), count($seq['vehicles'])], [2, 14]);
pruefe('Wagen mit Nummer, Sektor und Lage in Metern',
    [$seq['vehicles'][0]['n'], $seq['vehicles'][0]['sector'], $seq['vehicles'][0]['start']], ['21', 'G', 361.8]);
pruefe('Baureihe aus der Bauart "I4115": ICE T', CoachSequence::seriesFromVehicles($wr, 'ICE'),
    ['series' => '411', 'seriesName' => 'ICE T (BR 411)']);
pruefe('ICE 4 schreibt die Baureihe hinten ("I1412")', CoachSequence::seriesFromVehicles(
    ['groups' => [['vehicles' => [['type' => ['constructionType' => 'I0812']], ['type' => ['constructionType' => 'I1412']]]]]], 'ICE'),
    ['series' => '412', 'seriesName' => 'ICE 4 (BR 412)']);
pruefe('Schweizer Wagen ("B11") haben keine DB-Baureihe', CoachSequence::seriesFromVehicles(
    ['groups' => [['vehicles' => [['type' => ['constructionType' => 'B11']]]]]], 'EC'), null);

// ---------------------------------------------------------------------
echo "\nSchweiz - eigenen Zug auf der Tafel finden\n";

$tafel = [
    ['category' => 'S', 'number' => '12', 'to' => 'Winterthur', 'stop' => ['departure' => '2026-09-24T09:02:00+0200']],
    ['category' => 'IR', 'number' => '37', 'to' => 'Basel SBB', 'stop' => ['departure' => '2026-09-24T09:02:00+0200',
        'prognosis' => ['departure' => '2026-09-24T09:06:00+0200', 'platform' => '14']]],
    ['category' => 'IR', 'number' => '36', 'to' => 'Chur', 'stop' => ['departure' => '2026-09-24T09:02:00+0200']],
];
$plan = strtotime('2026-09-24T09:02:00+02:00');
pruefe('gleiche Minute, Gattung und Richtung entscheiden',
    SwissOpenData::find($tafel, 'departure', $plan, 'IR', 'Basel SBB')['number'] ?? null, '37');
pruefe('Richtung mit Klammerzusatz ("Chur (GR)")',
    SwissOpenData::find($tafel, 'departure', $plan, 'IR', 'Chur (GR)')['number'] ?? null, '36');
pruefe('andere Minute: kein Treffer',
    SwissOpenData::find($tafel, 'departure', $plan + 300, 'IR', ''), null);

// IC 388 Schaffhausen - Stuttgart: die ÖBB-Auskunft hat dort kein Gleis.
$chHttp = new class extends Http {
    public array $gefragt = [];
    public function getJsonAll(array $urls, array $headers = [], int $parallel = 8, array $daten = []): array
    {
        $out = [];
        foreach ($urls as $k => $u) {
            $this->gefragt[] = $u;
            $json = str_contains($u, 'id=8503424') ? ['stationboard' => [
                ['category' => 'S', 'number' => '020433', 'to' => 'Zug', 'stop' => ['departure' => '2026-12-06T08:16:00+0100', 'platform' => '1A-C']],
                ['category' => 'IC', 'number' => '000388', 'to' => 'Singen (Hohentwiel)', 'stop' => ['departure' => '2026-12-06T08:16:00+0100', 'platform' => '4']],
            ]] : null;
            $out[$k] = ['ok' => $json !== null, 'status' => $json ? 200 : 429, 'body' => '', 'error' => null, 'json' => $json];
        }
        return $out;
    }
};
$ab = strtotime('2026-12-06T08:16:00+01:00');
pruefe('Gleis von der SBB-Tafel: Zugnummer mit Nullen, gleiche Minute; ohne Tafel kein Schlüssel',
    (new SwissOpenData($chHttp, []))->platforms([
        'a' => ['id' => '8503424', 'kind' => 'departure', 't' => $ab, 'cat' => 'IC', 'num' => '388', 'dir' => 'Stuttgart Hbf'],
        'b' => ['id' => '8503424', 'kind' => 'departure', 't' => $ab, 'cat' => 'RE', 'num' => '999', 'dir' => 'Zürich HB'],
        'c' => ['id' => '8503000', 'kind' => 'arrival', 't' => $ab, 'cat' => 'IC', 'num' => '1', 'dir' => ''],
    ]), ['a' => '4', 'b' => '']);
pruefe('eine Tafel je Bahnhof und Stunde', count($chHttp->gefragt), 2);

// ---------------------------------------------------------------------
echo "\nAdressen - Kennung, Fahrplan-Ort, Fußwege\n";

$kennung = Walks::id('address', 'München, Leopoldstraße 50', 48.158036, 11.584821);
pruefe('gekürzte HAFAS-Kennung', $kennung, 'A=2@O=München, Leopoldstraße 50@X=11584821@Y=48158036@');
pruefe('und zurück', Walks::parse($kennung),
    ['name' => 'München, Leopoldstraße 50', 'kind' => 'address', 'lat' => 48.158036, 'lon' => 11.584821]);
pruefe('"@" im Namen zerschneidet die Kennung nicht', Walks::parse(Walks::id('poi', 'a@b', 1.0, 2.0))['name'] ?? null, 'a b');
pruefe('EVA-Nummer ist keine Adresse', Walks::parse('8000261'), null);
pruefe('ÖBB: Adresse als Typ A', privat(OebbHafas::class, 'locRef', $kennung)['type'], 'A');
pruefe('ÖBB: POI als Typ P', privat(OebbHafas::class, 'locRef', 'A=4@O=Arena@X=1@Y=2@')['type'], 'P');
pruefe('ÖBB: Bahnhof bleibt Bahnhof', privat(OebbHafas::class, 'locRef', '8000261'),
    ['type' => 'S', 'lid' => 'A=1@L=8000261@']);
pruefe('MVG: Adresse als Koordinate', privat(Mvg::class, 'endpoint', 'origin', 'coord:48.158036,11.584821'),
    ['originLatitude' => '48.158036', 'originLongitude' => '11.584821']);
pruefe('MVG: Haltestelle als globalId', privat(Mvg::class, 'endpoint', 'destination', 'de:09162:2'),
    ['destinationStationGlobalId' => 'de:09162:2']);
pruefe('Hausnummer: Adressen zuerst', Locations::looksLikeAddress('Leopoldstraße 50'), true);
pruefe('Bahnhofsname: Bahnhöfe zuerst', Locations::looksLikeAddress('München Hbf'), false);

// Die DB nennt beim Fußweg keine Koordinaten - die kommen von den Nachbarn.
$dbReise = ['legs' => [
    ['mode' => 'walk', 'from' => ['name' => 'Leopoldstraße 50', 'lat' => null, 'lon' => null],
        'to' => ['name' => 'Giselastraße', 'lat' => null, 'lon' => null], 'durationMin' => 2, 'distance' => 121, 'changesPlace' => true],
    ['mode' => 'train', 'from' => ['name' => 'Giselastraße', 'lat' => null], 'to' => ['name' => 'Hbf Nord', 'lat' => null],
        'stops' => [['name' => 'Giselastraße', 'lat' => 48.157236, 'lon' => 11.584803], ['name' => 'Hbf Nord', 'lat' => 48.1415, 'lon' => 11.5601]]],
    ['mode' => 'walk', 'from' => ['name' => 'Hbf Nord', 'lat' => null], 'to' => ['name' => 'Ziel', 'lat' => null],
        'durationMin' => 0, 'changesPlace' => true],
]];
$fertig = Walks::complete($dbReise, ['lat' => 48.158036, 'lon' => 11.584821, 'name' => ''], ['lat' => 48.1402, 'lon' => 11.5583, 'name' => 'München Hbf']);
pruefe('Start des ersten Fußwegs: die Adresse', [$fertig['legs'][0]['from']['lat'], $fertig['legs'][0]['from']['lon']], [48.158036, 11.584821]);
pruefe('Ende des ersten Fußwegs: erster Halt des Zuges', $fertig['legs'][0]['to']['lat'], 48.157236);
pruefe('Start des letzten Fußwegs: letzter Halt davor', $fertig['legs'][2]['from']['lat'], 48.1415);
pruefe('Ziel mit eingegebenem Namen', $fertig['legs'][2]['to']['name'], 'München Hbf');
pruefe('Länge vom Fahrplan bleibt', $fertig['legs'][0]['distance'], 121);
pruefe('fehlende Länge geschätzt', ($fertig['legs'][2]['distanceEstimated'] ?? false) && $fertig['legs'][2]['distance'] > 150, true);
pruefe('fehlende Gehzeit aus der Länge', $fertig['legs'][2]['durationMin'] === Walks::minutesFor($fertig['legs'][2]['distance']), true);

// ---------------------------------------------------------------------
echo "\nU-Bahn und Tram nach Fahrplan (MvgRail)\n";

// Eine Linie, drei Halte auf einer Geraden nach Norden, je zwei Minuten
// Fahrt und eine halbe Minute Halt. Eine Fahrt um 10:00, eine um 23:58,
// die nach Mitternacht weiterfährt.
$basis = (new DateTimeImmutable('now', new DateTimeZone('Europe/Berlin')))->modify('-1 day')->format('Ymd');
$testDaten = [
    'v' => 1, 'base' => $basis, 'days' => 5,
    'lines' => [['U9', 'U']],
    'stops' => [['Süd', 48.10, 11.50], ['Mitte', 48.11, 11.50], ['Nord', 48.12, 11.50]],
    'services' => ['11111'],
    'shapes' => [[[48.10, 11.50, 0], [48.11, 11.50, 1112], [48.12, 11.50, 2224]]],
    'patterns' => [[
        'l' => 0, 'h' => 'Nord', 'sh' => 0, 's' => [0, 1, 2],
        'a' => [0, 120, 270], 'd' => [0, 150, 270], 'm' => [0, 1112, 2224],
        'bb' => [48.10, 11.50, 48.12, 11.50],
        't' => [[36000, 0], [86280, 0]],
    ]],
];
$datei = tempnam(sys_get_temp_dir(), 'rail');
file_put_contents($datei, json_encode($testDaten));
$rail = MvgRail::load($datei);
unlink($datei);
$tz = new DateTimeZone('Europe/Berlin');
$heute10 = (new DateTimeImmutable('today 10:00', $tz))->getTimestamp();
$bahnen = $rail->vehicles(48.0, 11.4, 48.2, 11.6, $heute10 + 60);
pruefe('eine Minute nach dem Start: halbe Strecke zum zweiten Halt', count($bahnen) === 1 ? round($bahnen[0]['lat'], 3) : null, 48.105);
pruefe('... nächster Halt ist "Mitte"', $bahnen[0]['nextStop'] ?? null, 'Mitte');
pruefe('beim Halt steht sie dort', round($rail->vehicles(48.0, 11.4, 48.2, 11.6, $heute10 + 135)[0]['lat'] ?? 0, 3), 48.11);
pruefe('außerhalb des Ausschnitts: nichts', $rail->vehicles(48.3, 11.4, 48.4, 11.6, $heute10 + 60), []);
pruefe('nach der Ankunft: nichts', $rail->vehicles(48.0, 11.4, 48.2, 11.6, $heute10 + 400), []);
$mitternacht = (new DateTimeImmutable('today 00:00', $tz))->getTimestamp();
pruefe('Fahrt von gestern 23:58 fährt nach Mitternacht weiter',
    count($rail->vehicles(48.0, 11.4, 48.2, 11.6, $mitternacht + 30)), 1);
$lauf = $rail->run($bahnen[0]['jid']);
pruefe('Lauf zum Antippen: alle Halte mit Planzeit', array_map(static fn($h) => substr((string) ($h['departure'] ?? $h['arrival']), 11, 5), $lauf['stops']),
    ['10:00', '10:02', '10:04']);
pruefe('... ohne Echtzeit', $lauf['hasRealtime'], false);
pruefe('Ausschnitt fern von München: gar nicht erst laden', MvgRail::touches(47.0, 9.0, 47.5, 9.5), false);

// ---------------------------------------------------------------------
echo "\nDB API - Tafel-Echtzeit (Timetables) und Aufzüge (FaSta)\n";

$plan = DbApi::parseStops(<<<'XML'
<timetable station='Köln Hbf'>
<s id="a1"><tl f="F" t="p" o="80" c="ICE" n="522"/><dp pt="2609291012" pp="5" ppth="Frankfurt"/></s>
<s id="b2"><tl f="S" t="p" o="8003S" c="S" n="33156"/><dp pt="2609291017" pp="10 A-B" l="S11"/></s>
<s id="c3"><tl c="RE" n="10123"/><dp pt="2609291020" pp="2" l="RE7"/></s>
</timetable>
XML);
$aenderung = DbApi::parseStops(<<<'XML'
<timetable station="Köln Hbf">
<s id="a1"><dp ct="2609291019" cp="7"><m t="d" c="43"/></dp></s>
<s id="b2"><dp ct="2609291018"/></s>
<s id="c3"><dp cs="c"/></s>
</timetable>
XML);
pruefe('Plan: Gattung, Nummer, Linie, Gleis', [$plan['b2']['category'], $plan['b2']['number'], $plan['b2']['dp']['line'], $plan['b2']['dp']['pp']],
    ['S', '33156', 'S11', '10 A-B']);
pruefe('Änderung: Ist-Zeit als ISO in Ortszeit', $aenderung['a1']['dp']['ct'], '2026-09-29T10:19:00+02:00');
pruefe('Verspätungsgrund übersetzt', $aenderung['a1']['dp']['reasons'], ['Verspätung eines vorausfahrenden Zuges']);
$zusammen = array_values(privat(DbApi::class, 'merge', $plan, $aenderung));
$hafas = [
    ['trainNumber' => '522', 'line' => '', 'planned' => '2026-09-29T10:12:00+02:00', 'real' => null, 'platform' => '5', 'source' => 'hafas'],
    ['trainNumber' => '', 'line' => 'S 11', 'planned' => '2026-09-29T10:17:00+02:00', 'real' => null, 'platform' => '10', 'source' => 'hafas'],
    ['trainNumber' => '10123', 'line' => 'RE7', 'planned' => '2026-09-29T10:20:00+02:00', 'real' => null, 'platform' => '2', 'source' => 'hafas'],
    ['trainNumber' => '999', 'line' => '', 'planned' => '2026-09-29T10:25:00+02:00', 'real' => null, 'platform' => '1', 'source' => 'hafas'],
];
$mit = DbApi::enrichBoard($hafas, $zusammen, false);
pruefe('über die Zugnummer: Ist-Zeit, Verspätung, Gleiswechsel',
    [$mit['entries'][0]['real'], $mit['entries'][0]['delay'], $mit['entries'][0]['platform'], $mit['entries'][0]['platformChanged'] ?? false],
    ['2026-09-29T10:19:00+02:00', 7, '7', true]);
pruefe('S-Bahn ohne Nummer: über Linie und Minute', $mit['entries'][1]['real'], '2026-09-29T10:18:00+02:00');
pruefe('Ausfall', $mit['entries'][2]['cancelled'] ?? false, true);
pruefe('Unbekannter Zug bleibt, wie er ist', [$mit['entries'][3]['real'], $mit['entries'][3]['source']], [null, 'hafas']);
pruefe('gezählt: drei Treffer', $mit['matched'], 3);

// Zu früh: nur die Tafel weiß es (ICE 1064 in Offenburg, 22.12.2026)
$ort = sys_get_temp_dir() . '/tm-frueh-' . getmypid();
@mkdir($ort);
$fc = new Cache($ort);
$an19 = strtotime('2026-12-22T19:00:00+01:00');
$fc->set('tafelan:1064:8000290:' . $an19, ['um' => $an19 - 190, 'ct' => '2026-12-22T18:56:14+01:00']);
$fdb = new DbApi(new Http(1), ['client_id' => 'x', 'api_key' => 'x', 'endpoint' => 'http://127.0.0.1:9'], $fc);
$flauf = ['trainNumber' => '1064', 'stops' => [
    ['id' => '8000774', 'arrival' => '2026-12-22T18:38:00+01:00', 'arrivalReal' => '2026-12-22T18:40:00+01:00', 'delay' => 1],
    ['id' => '8000290', 'arrival' => '2026-12-22T19:00:00+01:00', 'arrivalReal' => '2026-12-22T19:00:00+01:00', 'delay' => 0],
    ['id' => '8500010', 'arrival' => '2026-12-22T19:05:00+01:00', 'arrivalReal' => null],
]];
$fr = $fdb->expectedArrivals($flauf, $an19 - 180);
pruefe('zu früh: Ankunft von der Tafel', [$fr['stops'][1]['arrivalReal'], $fr['stops'][1]['delay']], ['2026-12-22T18:56:14+01:00', -4]);
pruefe('verspätete und ausländische Halte bleiben', [$fr['stops'][0], $fr['stops'][2]], [$flauf['stops'][0], $flauf['stops'][2]]);
pruefe('eine Stunde später noch gemerkt', $fdb->expectedArrivals($flauf, $an19 + 3600)['stops'][1]['delay'], -4);
pruefe('ohne Schlüssel unverändert', (new DbApi(new Http(1), [], $fc))->expectedArrivals($flauf, $an19), $flauf);
pruefe('Quelle weg: die letzte Auskunft gilt weiter', $fdb->expectedArrivals($flauf, $an19)['stops'][1]['delay'], -4);
// Erst eine halbe Stunde nach der Ankunft geöffnet: der Halt wird nachgetragen
$fhttp = new class(1) extends Http {
    public array $gefragt = [];
    public bool $kaputt = false;
    public function getJsonAll(array $urls, array $headers = [], int $parallel = 8, array $daten = []): array
    {
        $this->gefragt[] = array_map(static fn($d) => $d['stopPlaceOrStation']['evaNumbers'][0], array_values($daten));
        $json = ['arrivals' => [['transport' => ['category' => 'ICE', 'journeyNumber' => 1064],
            'timeSchedule' => '2026-12-22T19:00:00+01:00', 'time' => '2026-12-22T18:56:10+01:00']]];
        return array_map(fn() => $this->kaputt ? ['ok' => false, 'status' => 0, 'body' => '', 'error' => 'x', 'json' => null]
            : ['ok' => true, 'status' => 200, 'body' => '', 'error' => null, 'json' => $json], $urls);
    }
};
array_map('unlink', glob($ort . '/*') ?: []);
$fspaet = new DbApi($fhttp, ['client_id' => 'x', 'api_key' => 'x'], $fc);
$fhttp->kaputt = true;
$fspaet->expectedArrivals($flauf, $an19 + 1740);
$fhttp->kaputt = false;
pruefe('nach einem Fehler eine Minute Pause', $fspaet->expectedArrivals($flauf, $an19 + 1750)['stops'][1]['delay'], 0);
pruefe('später geöffnet: vergangene Ankunft nachgetragen', $fspaet->expectedArrivals($flauf, $an19 + 1800)['stops'][1]['delay'], -4);
$fspaet->expectedArrivals($flauf, $an19 + 3600);
pruefe('... und nur einmal gefragt', array_values(array_filter($fhttp->gefragt)), [['8000290'], ['8000290']]);

// Basel SBB: DB und ÖBB planen 20:15, die SBB plant 20:21 und erwartet 20:18 = pünktlich
$an2015 = strtotime('2026-12-22T20:15:00+01:00');
$fsbb = static fn(string $pt, string $ct) => $fc->set('ojpan2:1064:8500010:' . $an2015,
    ['um' => $an2015 - 60, 'pt' => "2026-12-22T$pt+01:00", 'ct' => "2026-12-22T$ct+01:00"]);
$fsbb('20:21:00', '20:18:36');
$fojp = new SwissOjp(new Http(1), ['token' => 'x']);
$fbasel = ['trainNumber' => '1064', 'stops' => [
    ['id' => '8000026', 'arrival' => '2026-12-22T20:05:00+01:00'],
    ['id' => '8500010', 'arrival' => '2026-12-22T20:15:00+01:00', 'arrivalReal' => '2026-12-22T20:21:00+01:00', 'delay' => 6],
]];
$fb = $fojp->borderArrival($fbasel, $an2015 - 30, $fc)['stops'][1];
pruefe('einziger Schweizer Halt: pünktlich nach dem Plan der SBB', [$fb['arrivalReal'], $fb['delay']], ['2026-12-22T20:15:00+01:00', 0]);
$fsbb('20:21:00', '20:29:20');
pruefe('… verspätet: gegen ihren eigenen Plan', $fojp->borderArrival($fbasel, $an2015 - 30, $fc)['stops'][1]['delay'], 8);
$fsbb('20:21:00', '20:21:00');
$fab = $fbasel;
$fab['stops'][0] += ['departure' => '2026-12-22T20:08:00+01:00', 'departureReal' => '2026-12-22T20:13:00+01:00'];
pruefe('… die Verspätung vom letzten Halt geht nicht verloren', $fojp->borderArrival($fab, $an2015 - 30, $fc)['stops'][1]['delay'], 5);
$fsbb('20:15:00', '20:13:40');
$fb = $fojp->borderArrival($fbasel, $an2015 - 30, $fc)['stops'][1];
pruefe('… gleiche Pläne: die Uhrzeit der SBB', [$fb['arrivalReal'], $fb['delay']], ['2026-12-22T20:13:40+01:00', -2]);
$fzwei = $fbasel;
$fzwei['stops'][] = ['id' => '8500218', 'arrival' => '2026-12-22T20:45:00+01:00'];
pruefe('zwei Schweizer Halte: bleibt Sache von trip()', $fojp->borderArrival($fzwei, $an2015, $fc), $fzwei);
array_map('unlink', glob($ort . '/*') ?: []);
@rmdir($ort);

$anlagen = DbApi::mapFacilities([
    ['equipmentnumber' => 1, 'type' => 'ELEVATOR', 'description' => 'zu Gleis 5/6', 'state' => 'INACTIVE',
        'stateExplanation' => 'not available', 'geocoordX' => 11.5600, 'geocoordY' => 48.1400],
    ['equipmentnumber' => 2, 'type' => 'ESCALATOR', 'description' => 'zu Gleis 101', 'state' => 'INACTIVE',
        'stateExplanation' => 'under construction', 'geocoordX' => 11.5700, 'geocoordY' => 48.1500],
    ['equipmentnumber' => 3, 'type' => 'ELEVATOR', 'state' => 'ACTIVE', 'geocoordX' => 11.5610, 'geocoordY' => 48.1400],
]);
pruefe('FaSta: Zustand und Grund auf Deutsch', [$anlagen[0]['state'], $anlagen[0]['explanation'], $anlagen[1]['explanation']],
    ['inactive', 'außer Betrieb', 'wird erneuert']);
$verbinder = [
    ['type' => 'elevator', 'pos' => [48.14001, 11.56002], 'levels' => [0, -1]],
    ['type' => 'elevator', 'pos' => [48.14000, 11.56100], 'levels' => [0, -1]],
];
$gelegt = DbApi::applyFacilities($verbinder, $anlagen);
pruefe('defekter Aufzug auf den nächsten OSM-Aufzug gelegt', $gelegt['connectors'][0]['state'] ?? null, 'inactive');
pruefe('der andere ist in Betrieb', $gelegt['connectors'][1]['state'] ?? null, 'active');
pruefe('Rolltreppe ohne OSM-Gegenstück: trotzdem in der Liste', array_map(static fn($o) => [$o['type'], $o['onMap']], $gelegt['outages']),
    [['elevator', true], ['escalator', false]]);

// ---------------------------------------------------------------------
echo "\nOJP - Schweizer Echtzeit\n";

$ereignisse = SwissOjp::parse((string) file_get_contents(__DIR__ . '/fixtures/ojp_stopevents.xml'));
$e = $ereignisse[0] ?? [];
pruefe('Zugnummer, Gattung, Linie, Ziel', [$e['trainNumber'] ?? null, $e['category'] ?? null, $e['line'] ?? null, $e['direction'] ?? null],
    ['19293', 'S', 'S12', 'Winterthur']);
pruefe('Plan und Prognose in Schweizer Ortszeit', [$e['planned'] ?? null, $e['real'] ?? null],
    ['2026-09-29T00:16:00+02:00', '2026-09-29T00:18:42+02:00']);
pruefe('Folgende Halte mit UIC-Nummer aus der sloid', array_column($e['onward'] ?? [], 'uic'), ['8503003', '8503147', '8506000']);
pruefe('Ankunftsprognose am letzten Halt', $e['onward'][2]['arrival']['estimated'] ?? null, '2026-09-29T00:40:54+02:00');
$plan0016 = strtotime('2026-09-29T00:16:00+02:00');
pruefe('eigener Zug über die Nummer', SwissOjp::find($ereignisse, $plan0016, '19293', 'S')['trainNumber'] ?? null, '19293');
pruefe('falsche Nummer: kein Treffer', SwissOjp::find($ereignisse, $plan0016, '12345', 'S'), null);
pruefe('ohne Nummer: Gattung und Minute', SwissOjp::find($ereignisse, $plan0016, '', 'S')['trainNumber'] ?? null, '19293');
$tafel = SwissOjp::enrichBoard([
    ['trainNumber' => '', 'line' => 'S12', 'planned' => '2026-09-29T00:16:00+02:00', 'real' => null, 'platform' => '43/44', 'source' => 'hafas'],
], $ereignisse);
pruefe('Tafel: Ist-Zeit über Linie und Minute', [$tafel['entries'][0]['real'], $tafel['entries'][0]['delay'], $tafel['entries'][0]['source']],
    ['2026-09-29T00:18:42+02:00', 3, 'hafas+ojp']);

// ---------------------------------------------------------------------
echo "\nSBB - Wagenreihung (Train Formation Service)\n";

$ic861 = fixture('sbb_formation_ic861.json');
$zh = SwissFormation::atStop($ic861, '8503000');
pruefe('Giruno-Doppeltraktion: 22 Wagen, Gleis 8', [count($zh['vehicles'] ?? []), $zh['platform'] ?? null], [22, '8']);
pruefe('Sektor A links, Sektoren A bis D', array_column($zh['sectors'] ?? [], 'name'), ['A', 'B', 'C', 'D']);
pruefe('Wagen lückenlos aneinander, Länge = Summe', [$zh['vehicles'][0]['start'], $zh['vehicles'][1]['start'] === $zh['vehicles'][0]['end'], $zh['length'] > 400],
    [0.0, true, true]);
pruefe('Sektoren überlappen nicht', (function ($s) {
    for ($i = 1; $i < count($s); $i++) { if ($s[$i]['start'] < $s[$i - 1]['end']) return false; }
    return true;
})($zh['sectors']), true);
$speise = array_values(array_filter($zh['vehicles'], static fn($v) => $v['dining']));
pruefe('zwei Speisewagen (je Zugteil einer)', count($speise), 2);
pruefe('über zwei Sektoren: beide gemerkt', array_values(array_filter(array_column($zh['vehicles'], 'sectors'), static fn($s) => count($s) > 1))[0] ?? null, ['A', 'B']);
pruefe('Baureihe aus der Bauart: Giruno', SwissFormation::seriesOf($ic861), ['series' => '501', 'seriesName' => 'Giruno (RABe 501)']);
pruefe('Halt, an dem der Zug nicht hält: nichts', SwissFormation::atStop($ic861, '8500010'), null);
pruefe('IC-2000-Wagen: Kennung 2000 fürs Frontend', SwissFormation::seriesOf(['formations' => [['formationVehicles' => [
    ['vehicleIdentifier' => ['typeCodeName' => 'B(2E)']], ['vehicleIdentifier' => ['typeCodeName' => 'WRB(2E)']],
    ['vehicleIdentifier' => ['typeCodeName' => 'Apm61(ERA)']],
]]]])['series'] ?? null, '2000');

// ---------------------------------------------------------------------
echo "\nWeb Push - Verschlüsselung und Absender\n";

$geraet = openssl_pkey_new(['curve_name' => 'prime256v1', 'private_key_type' => OPENSSL_KEYTYPE_EC]);
$ec = openssl_pkey_get_details($geraet)['ec'];
$p256dh = "\x04" . str_pad($ec['x'], 32, "\0", STR_PAD_LEFT) . str_pad($ec['y'], 32, "\0", STR_PAD_LEFT);
$auth = random_bytes(16);
$text = '{"title":"Umstieg in 5 Min: Nürnberg Hbf"}';
$paket = WebPush::encrypt($text, $p256dh, $auth);
pruefe('verschlüsselt: Kopf mit Salz, 4096er Datensätze, Absenderschlüssel', [strlen($paket) > 86, unpack('N', substr($paket, 16, 4))[1], ord($paket[20])], [true, 4096, 65]);
pruefe('das Gerät kann es entschlüsseln', WebPush::decrypt($paket, $geraet, $auth), $text);
pruefe('mit falschem auth nicht', WebPush::decrypt($paket, $geraet, random_bytes(16)), null);
$schluessel = WebPush::generateKeys();
$jwt = WebPush::vapidJwt('https://fcm.googleapis.com', 'https://example.org/', $schluessel['private_pem'], time() + 60);
[$k, $i, $sig] = explode('.', $jwt);
$roh = WebPush::ub64($sig);
$zahl = static function (string $b): string {
    $b = ltrim($b, "\0");
    if ($b === '' || ord($b[0]) & 0x80) { $b = "\0" . $b; }
    return "\x02" . chr(strlen($b)) . $b;
};
$der = $zahl(substr($roh, 0, 32)) . $zahl(substr($roh, 32));
$der = "\x30" . chr(strlen($der)) . $der;
$pub = openssl_pkey_get_details(openssl_pkey_get_private($schluessel['private_pem']))['key'];
pruefe('VAPID-Signatur (r||s) ist gültig', openssl_verify($k . '.' . $i, $der, $pub, OPENSSL_ALGO_SHA256), 1);
pruefe('nur echte Push-Dienste', [
    WebPush::allowedEndpoint('https://fcm.googleapis.com/fcm/send/abc'),
    WebPush::allowedEndpoint('https://web.push.apple.com/QGz'),
    WebPush::allowedEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'),
    WebPush::allowedEndpoint('http://fcm.googleapis.com/x'),
    WebPush::allowedEndpoint('https://localhost/x'),
    WebPush::allowedEndpoint('https://fcm.googleapis.com.evil.example/x'),
], [true, true, true, false, false, false]);

// ---------------------------------------------------------------------
echo "\nPush - was wann gemeldet wird\n";

$t = static fn(string $hm): int => (new DateTimeImmutable('2026-09-29 ' . $hm, new DateTimeZone('Europe/Berlin')))->getTimestamp();
$iso = static fn(string $hm): string => (new DateTimeImmutable('2026-09-29 ' . $hm, new DateTimeZone('Europe/Berlin')))->format('c');
$reise = ['id' => 'x', 'legs' => [
    ['mode' => 'train', 'category' => 'ICE', 'trainNumber' => '522', 'line' => '', 'direction' => 'Dortmund',
        'from' => ['id' => '8000261', 'name' => 'München Hbf', 'platform' => '17'],
        'to' => ['id' => '8000284', 'name' => 'Nürnberg Hbf', 'platform' => '7'],
        'departure' => $iso('10:00'), 'arrival' => $iso('11:03')],
    ['mode' => 'walk', 'changesPlace' => false, 'durationMin' => 0],
    ['mode' => 'train', 'category' => 'RE', 'line' => 'RE10', 'trainNumber' => '4012', 'direction' => 'Bamberg',
        'from' => ['id' => '8000284', 'name' => 'Nürnberg Hbf', 'platform' => '9'],
        'to' => ['id' => '8000025', 'name' => 'Bamberg', 'platform' => '3'],
        'departure' => $iso('11:15'), 'arrival' => $iso('11:55')],
]];
$legs = PushWatch::normalize($reise);
$schluesselVon = static fn(array $ev): array => array_column($ev, 'key');
pruefe('Namen wie in der App', array_column($legs, 'label'), ['ICE 522', 'RE10']);
pruefe('09:52: Abfahrt in 8 Min', array_map(static fn($e) => $e['title'], PushWatch::events($legs, $t('09:52'))), ['Abfahrt in 8 Min']);
pruefe('09:45: Abfahrt in 15 Min (15 Min vorher)', array_map(static fn($e) => $e['title'], PushWatch::events($legs, $t('09:45'))), ['Abfahrt in 15 Min']);
pruefe('09:44: noch nichts', PushWatch::events($legs, $t('09:44')), []);
pruefe('10:57: Umstieg noch nicht (ICE: 5 Min vorher)', $schluesselVon(PushWatch::events($legs, $t('10:57'))), []);
$um = PushWatch::events($legs, $t('10:58'));
pruefe('10:58: Umstieg in 5 Min, mit Gleis und Anschluss', [$um[0]['title'] ?? null, str_contains($um[0]['body'] ?? '', 'RE10 nach Bamberg um 11:15 · Gl. 9 (12 Min zum Umsteigen)')],
    ['Umstieg in 5 Min: Nürnberg Hbf', true]);
pruefe('Nahverkehr am Ziel: 2 Min vorher', [PushWatch::events($legs, $t('11:52')), PushWatch::events($legs, $t('11:53'))[0]['title'] ?? null],
    [[], 'Ankunft in 2 Min: Bamberg']);
$mitSeite = $legs;
$mitSeite[1]['exitSide'] = 'rechts';
pruefe('Ankunft mit Ausstiegsseite', PushWatch::events($mitSeite, $t('11:53'))[0]['body'] ?? null, '11:55 · Gl. 3 · Ausstieg rechts');
pruefe('Fünf-Minuten-Cron: Erinnerung darf 4 Min früher', $schluesselVon(PushWatch::events($legs, $t('10:54'), 240)), ['umstieg|0']);

$spaet = $legs;
$spaet[0]['arrReal'] = $t('11:14');
$ev = PushWatch::events($spaet, $t('10:30'));
pruefe('+11 Min: Verspätung 11 als Änderung, Anschluss knapp', array_map(static fn($e) => [$e['key'], $e['level'], $e['change']], $ev), [['delay|0', 11, true], ['risk|0', 1, false]]);
$d = static fn(int $v): array => ['key' => 'delay|0', 'level' => $v, 'change' => true];
pruefe('Verspätung: +4 ohne Vorgeschichte nicht, +5 schon', [PushWatch::isNew($d(4), null), PushWatch::isNew($d(5), null)], [false, true]);
pruefe('Verspätung: von +10 auf +14 nicht, auf +15 und zurück auf +5 schon', [PushWatch::isNew($d(14), 10), PushWatch::isNew($d(15), 10), PushWatch::isNew($d(5), 10)], [false, true, true]);
pruefe('Verspätung: von +8 wieder pünktlich wird gemeldet', PushWatch::isNew($d(0), 8), true);
pruefe('Störung: gleiche Stufe nicht noch einmal', [PushWatch::isNew(['level' => 1], 1), PushWatch::isNew(['level' => 2], 1)], [false, true]);
$spaet[0]['arrReal'] = $t('11:17');
$ev = PushWatch::events($spaet, $t('10:30'));
pruefe('+14 Min: Anschluss weg', array_values(array_filter(array_map(static fn($e) => $e['key'] === 'risk|0' ? [$e['title'], $e['level']] : null, $ev)))[0] ?? null, ['Anschluss weg', 2]);
// Derselbe verpasste Umstieg auf einen Bus im Takt: Wartezeit, kein Notfall.
$takt = $spaet;
$takt[1]['frequent'] = true;
$ev = PushWatch::events($takt, $t('10:30'));
pruefe('Takt: Umstieg verpasst, nur Stufe 1', array_values(array_filter(array_map(static fn($e) => $e['key'] === 'risk|0' ? [$e['title'], $e['level']] : null, $ev)))[0] ?? null, ['Umstieg verpasst', 1]);
pruefe('Bus und U-Bahn gelten als Takt', array_column(PushWatch::normalize(['legs' => [
    ['mode' => 'train', 'category' => 'Bus', 'line' => '181', 'from' => ['name' => 'A'], 'to' => ['name' => 'B'], 'departure' => $iso('10:00'), 'arrival' => $iso('10:10')],
    ['mode' => 'train', 'category' => 'U', 'line' => 'U6', 'from' => ['name' => 'B'], 'to' => ['name' => 'C'], 'departure' => $iso('10:15'), 'arrival' => $iso('10:20')],
    ['mode' => 'train', 'category' => 'ICE', 'trainNumber' => '1', 'from' => ['name' => 'C'], 'to' => ['name' => 'D'], 'departure' => $iso('10:30'), 'arrival' => $iso('11:20')],
]]), 'frequent'), [true, true, false]);

$gleis = $legs;
$gleis[1]['plat'] = '11';
pruefe('Gleiswechsel am Umsteigebahnhof', array_values(array_filter($schluesselVon(PushWatch::events($gleis, $t('10:30'))), static fn($k) => str_starts_with($k, 'gleis'))), ['gleis|1|11']);
$aus = $legs;
$aus[1]['cancelled'] = true;
pruefe('Ausfall des Anschlusses', array_map(static fn($e) => [$e['key'], $e['level']], PushWatch::events($aus, $t('10:30'))), [['ausfall|1', 3]]);
pruefe('Label ohne Nummer: Tram 19', PushWatch::label(['category' => 'Tram', 'line' => '19']), 'Tram 19');
pruefe('Ist-Lage aus einem Zuglauf', PushWatch::fromRun($reise['legs'][0], ['stops' => [
    ['id' => '8000261', 'name' => 'München Hbf', 'departureReal' => $iso('10:02'), 'platform' => '18'],
    ['id' => '8000284', 'name' => 'Nürnberg Hbf', 'arrivalReal' => $iso('11:08'), 'platform' => '7'],
]]), ['depReal' => $t('10:02'), 'arrReal' => $t('11:08'), 'plat' => '18', 'arrPlat' => '7', 'cancelled' => false]);

// Der Minutentakt, ohne Netz: Echtzeit und Versand sind hereingereicht.
$ordner = sys_get_temp_dir() . '/train-maxxing-push-' . getmypid();
$watch = new PushWatch($ordner);
$abo = ['endpoint' => 'https://fcm.googleapis.com/fcm/send/test', 'keys' => ['p256dh' => 'x', 'auth' => 'y']];
$watch->save($abo, $reise);
$gesendet = [];
$lage = ['arrReal' => $t('11:10')];     // +7: Umstieg-Erinnerung verschiebt sich auf 11:05
$senden = static function (array $sub, array $m) use (&$gesendet): array { $gesendet[] = $m['title']; return ['ok' => true, 'gone' => false]; };
$echtzeit = static function (array $leg) use (&$lage): array { return ($leg['category'] ?? '') === 'ICE' ? $lage : []; };
$watch->tick($echtzeit, $senden, $t('11:05'));
pruefe('erster Takt: Umstieg ja, die schon bekannte Verspätung nicht', $gesendet, ['Umstieg in 5 Min: Nürnberg Hbf']);
$gesendet = [];
$watch->tick($echtzeit, $senden, $t('11:06'));
pruefe('zweiter Takt: nichts doppelt', $gesendet, []);
$lage = ['arrReal' => $t('11:14')];     // +11: nur 4 Min mehr als die bekannten +7, Anschluss knapp
$watch->tick($echtzeit, $senden, $t('11:07'));
pruefe('+7 -> +11: Anschluss knapp, die Verspätung noch nicht', $gesendet, ['Anschluss wird knapp']);
$gesendet = [];
$lage = ['arrReal' => $t('11:08')];     // +5: zwei Minuten aufgeholt seit den gemeldeten +7 - nichts
$watch->tick($echtzeit, $senden, $t('11:07'));
pruefe('+7 -> +5: zu wenig für eine Meldung', $gesendet, []);
$weg = static fn(array $sub, array $m): array => ['ok' => false, 'gone' => true];
$lage = ['arrReal' => $t('11:20')];
$watch->tick($echtzeit, $weg, $t('11:08'));
pruefe('Gerät abgemeldet (410): Anmeldung gelöscht', $watch->count(), 0);
$watch->save($abo, $reise);
$watch->tick($echtzeit, $senden, $t('13:00'));
pruefe('lange nach der Ankunft: aufgeräumt', $watch->count(), 0);
foreach (array_merge(glob($ordner . '/push/*') ?: [], glob($ordner . '/push/.[a-z]*') ?: []) as $f) {
    @unlink($f);
}
@rmdir($ordner . '/push');
@rmdir($ordner);

echo PHP_EOL . "Fares - MVV-Tarif nach Zonen" . PHP_EOL;

// Abgelesen am Preisrechner des MVV (Stand 1.1.2026): Zone M zählt wie zwei
// Zonen, der Preis hängt nur an der Anzahl.
pruefe('Zonenzahl: M, M–1, M–2, 1–3, eine Zone', [
    Fares::mvvZoneCount([0]), Fares::mvvZoneCount([0, 1]), Fares::mvvZoneCount([0, 1, 2]),
    Fares::mvvZoneCount([1, 2, 3]), Fares::mvvZoneCount([4]), Fares::mvvZoneCount([]),
], [2, 3, 4, 3, 1, null]);
pruefe('Preise: M 4,20, M–1 6,40, M–12 27,10, eine Zone 2,70', [
    Fares::mvvPrice([0], [])['amount'], Fares::mvvPrice([0, 1], [])['amount'],
    Fares::mvvPrice(range(0, 12), [])['amount'], Fares::mvvPrice([3], [])['amount'],
], [4.20, 6.40, 27.10, 2.70]);
$mitD = Fares::mvvPrice([0, 1, 2], ['deutschlandticket']);
pruefe('Deutschlandticket deckt den MVV', [$mitD['covered'], $mitD['amount'], $mitD['label']], [true, 0.0, 'MVV · Zonen M–2']);
pruefe('nur Nahverkehr: U-Bahn + Bus ja, mit ICE nein', [
    Fares::isLocalOnly(['legs' => [['mode' => 'train', 'category' => 'U'], ['mode' => 'walk'], ['mode' => 'train', 'category' => 'Bus']]]),
    Fares::isLocalOnly(['legs' => [['mode' => 'train', 'category' => 'S'], ['mode' => 'train', 'category' => 'ICE']]]),
], [true, false]);

// Bus aus der MVG-Suche (Halte ohne Land) + Regionalzug: das ganze Stück
// gehört Deutschland, also deckt das Deutschlandticket alles.
$busRb = ['price' => ['amount' => 19.4, 'currency' => 'EUR'], 'legs' => [
    ['mode' => 'train', 'category' => 'Bus', 'name' => 'Bus 160',
     'from' => ['country' => '', 'lat' => 48.1676, 'lon' => 11.4621], 'to' => ['country' => '', 'lat' => 48.1500, 'lon' => 11.4600]],
    ['mode' => 'walk', 'from' => ['country' => ''], 'to' => ['country' => 'de']],
    ['mode' => 'train', 'category' => 'DRB', 'name' => '57118',
     'from' => ['country' => 'de', 'lat' => 48.1496, 'lon' => 11.4613], 'to' => ['country' => 'de', 'lat' => 48.3654, 'lon' => 10.8855]],
]];
$p = Fares::apply($busRb, ['deutschlandticket'])['price'];
pruefe('Bus ohne Ländercode + RB: mit Deutschlandticket ganz gedeckt', [$p['covered'], $p['amount'], array_keys($p['perCountry'])],
    [true, 0.0, ['de']]);

echo PHP_EOL . "Fares - Grenzquerung ohne Zwischenhalt" . PHP_EOL;

// Stuetzpunkte wie HAFAS sie liefert, grob nachgezeichnet.
$ueberKufstein = [
    [48.1402, 11.5600], [48.00, 11.75], [47.86, 12.12], [47.73, 12.15],
    [47.583, 12.166], [47.49, 12.07], [47.42, 11.87], [47.35, 11.70], [47.2632, 11.4010],
];
// Derselbe Start, dasselbe Ziel, aber ueber Mittenwald statt Kufstein.
$ueberMittenwald = [
    [48.1402, 11.5600], [48.05, 11.45], [47.80, 11.35], [47.60, 11.28],
    [47.38, 11.265], [47.33, 11.30], [47.2632, 11.4010],
];

$anteil = static fn(string $a, string $b, array $von, array $nach, array $geo): float => round(
    (float) privat(Fares::class, 'borderFraction', $a, $b, $von[0], $von[1], $nach[0], $nach[1], $geo),
    2
);

$muc = [48.1402, 11.5600];
$ibk = [47.2632, 11.4010];

// Ueber Kufstein liegt der weitaus groessere Teil in Deutschland. Nach der
// Luftlinie gewaenne Mittenwald - genau der Fehler, den die Polylinie
// verhindert, und der schlechter waere als die alte haelftige Teilung.
pruefe('Muenchen - Innsbruck ueber Kufstein: Grenze nach der Haelfte',
    $anteil('de', 'at', $muc, $ibk, $ueberKufstein) > 0.50
    && $anteil('de', 'at', $muc, $ibk, $ueberKufstein) < 0.62, true);

// Dass sich zwei Wege zwischen denselben Orten unterschiedlich aufteilen,
// ist der eigentliche Gewinn gegenueber 50/50.
pruefe('derselbe Lauf ueber Mittenwald teilt anders',
    $anteil('de', 'at', $muc, $ibk, $ueberMittenwald)
    !== $anteil('de', 'at', $muc, $ibk, $ueberKufstein), true);

// Basel: die Grenze liegt fast am Startpunkt.
pruefe('Basel SBB - Freiburg: Grenze gleich hinter dem Start',
    $anteil('ch', 'de', [47.5475, 7.5894], [47.9960, 7.8410], [
        [47.5475, 7.5894], [47.5560, 7.5930], [47.5650, 7.5900],
        [47.60, 7.62], [47.70, 7.65], [47.85, 7.75], [47.9960, 7.8410],
    ]) < 0.10, true);

// Ohne Polylinie bleibt es bei der Haelfte - raten waere schlechter.
pruefe('ohne Streckenverlauf haelftig', $anteil('de', 'at', $muc, $ibk, []), 0.5);

// Unbekanntes Laenderpaar ebenso.
pruefe('unbekanntes Laenderpaar haelftig',
    $anteil('de', 'pl', [52.5200, 13.4050], [52.4000, 16.9000], [
        [52.5200, 13.4050], [52.45, 15.0], [52.4000, 16.9000],
    ]), 0.5);

echo PHP_EOL . "SwissTransport - Zuercher Nahverkehr ueber opendata.ch" . PHP_EOL;

$ch = new SwissTransport($http, ['endpoint' => 'https://example.invalid']);
$chRes = privat($ch, 'mapRoutesResponse',
    ['ok' => true, 'status' => 200, 'error' => null, 'json' => fixture('ch_connections.json')], 3);
$chFahrten = $chRes['data'];

pruefe('drei Verbindungen uebersetzt', count($chFahrten), 3);

// Verbindung 1 ist ein reines Tram - der Fall, den die OeBB-Quelle gar nicht
// kennt und um den es hier geht.
$tram = $chFahrten[1]['legs'][0];
pruefe('Tram mit Linie und Richtung',
    [$tram['mode'], $tram['category'], $tram['line'], $tram['direction']],
    ['train', 'Tram', '8', "Z\u{00FC}rich, Hardturm"]);
pruefe('Linienverkehr ohne Zugnummer', $tram['trainNumber'], '');
pruefe('Fuellzeichen im Betreiber entfernt', $tram['operator'], 'VBZ F');
pruefe('alle Zwischenhalte uebernommen', count($tram['stops']), 12);
pruefe('Streckenverlauf aus den Halten', count($tram['geometry']), 12);

// KOORDINATEN: x ist die Breite, y die Laenge. Vertauscht laege Zuerich in
// Somalia - und die Entfernungs- und Preisschaetzung waere Unsinn.
pruefe('Breite und Laenge nicht vertauscht',
    [round((float) $tram['from']['lat'], 2), round((float) $tram['from']['lon'], 2)],
    [47.37, 8.55]);

// Verbindung 0 beginnt zu Fuss - eigener Abschnitt, kein Fahrzeug.
$fuss = $chFahrten[0]['legs'][0];
pruefe('Fussweg ist ein eigener Abschnitt',
    [$fuss['mode'], $fuss['changesPlace']], ['walk', true]);
pruefe('Fussweg-Dauer aus den Zeiten, nicht aus walk.duration', $fuss['durationMin'], 7);

$sbahn = $chFahrten[0]['legs'][1];
pruefe('S-Bahn heisst S12, nicht 12', [$sbahn['category'], $sbahn['name']], ['S', 'S12']);
pruefe('Haltestellen-Kennung mit Praefix', $sbahn['from']['id'], 'ch:8503003');
pruefe('Umstiege zaehlen nur Fahrzeuge, nicht Fusswege', $chFahrten[0]['changes'], 0);
pruefe('Dauer der ganzen Verbindung', $chFahrten[0]['durationMin'], 14);
pruefe('Land gesetzt', $chFahrten[0]['countries'], ['ch']);

// Fehlerfall: die Schnittstelle drosselt bei Last mit HTTP 429.
$chFehler = privat($ch, 'mapRoutesResponse',
    ['ok' => false, 'status' => 429, 'error' => null, 'json' => null], 3);
pruefe('Drosselung wird als Fehler gemeldet, nicht als leere Liste',
    [$chFehler['ok'], str_contains((string) $chFehler['error'], '429')], [false, true]);

// Adressen: opendata.ch findet sie exakt nur als "Ort, Strasse Nr". Die
// übliche Eingabe mit dem Ort hinten lieferte Niederglatt, Schwerzenbach,
// Dübendorf statt Zürich (nachgemessen Dezember 2026).
pruefe('Ort nach vorn', SwissTransport::frontTown('Bahnhofstrasse 1 Zürich'), 'Zürich, Bahnhofstrasse 1');
pruefe('Hausnummer mit Buchstabe', SwissTransport::frontTown('Via Nassa 5a Lugano'), 'Lugano, Via Nassa 5a');
pruefe('mehrteiliger Ort', SwissTransport::frontTown('Kramgasse 20 Bern Innere Stadt'), 'Bern Innere Stadt, Kramgasse 20');
pruefe('mit Komma: unverändert', SwissTransport::frontTown('Zürich, Bahnhofstrasse 1'), 'Zürich, Bahnhofstrasse 1');
pruefe('ohne Hausnummer: unverändert', SwissTransport::frontTown('Basel SBB'), 'Basel SBB');
pruefe('Leerzeichen zusammengefasst', SwissTransport::frontTown('  Spalenberg   12   Basel '), 'Basel, Spalenberg 12');

// Eigene Kennung, damit die Liste Doppelte erkennt.
pruefe('jede Verbindung bekommt eine eigene Kennung',
    count(array_unique(array_column($chFahrten, 'id'))), 3);

echo PHP_EOL . "OebbHafas - Reisedauer ueber mehrere Tage" . PHP_EOL;

// Ab 24 Stunden stellt HAFAS die Tage voran. Abgeschnitten stand
// Muenchen-Sofia mit 10 statt 34 Stunden in der Liste.
$oebbDur = new OebbHafas($http, ['endpoint' => 'https://example.invalid', 'auth' => [], 'client' => [], 'ver' => '1', 'lang' => 'deu']);
pruefe('unter einem Tag', privat($oebbDur, 'hafasDuration', '043800'), 278);
pruefe('mit Tagesziffern, aber null Tagen', privat($oebbDur, 'hafasDuration', '00043800'), 278);
pruefe('ein Tag zehn Stunden', privat($oebbDur, 'hafasDuration', '01102700'), 2067);

echo PHP_EOL . "OebbHafas - Streckenverlauf ausduennen" . PHP_EOL;

// ECHTE DATEN: ICE 618 Muenchen - Hamburg-Altona, 2790 Stuetzpunkte und 22
// Halte, aufgezeichnet bei der OeBB. Genau dieser Zug war der Anlass: auf
// der Karte lag Heidelberg neben der gezeichneten Linie, obwohl der Halt
// markiert war.
$geoFix  = fixture('hafas_ice618_geometry.json');
$geoPts  = array_map(static fn($p) => [(float) $p[0], (float) $p[1]], $geoFix['poly']);
$geoHalt = array_map(static fn($s) => [(float) $s['lat'], (float) $s['lon']], $geoFix['stops']);

$oebbGeo = new OebbHafas($http, ['endpoint' => 'https://example.invalid', 'auth' => [], 'client' => [], 'ver' => '1', 'lang' => 'deu']);

/** Groesster Abstand eines Halts zur gezeichneten Linie, in km. */
$abstand = static function (array $linie, array $halte) use ($oebbGeo): float {
    $max = 0.0;
    foreach ($halte as $h) {
        $d = INF;
        for ($i = 0, $n = count($linie) - 1; $i < $n; $i++) {
            $d = min($d, privat($oebbGeo, 'pointLineDistance', $h, $linie[$i], $linie[$i + 1]));
        }
        $max = max($max, $d * 111.32);
    }
    return $max;
};

$ohneAnker = privat($oebbGeo, 'thin', $geoPts, 60);
$mitAnker  = privat($oebbGeo, 'thin', $geoPts, 60, $geoHalt);

pruefe('Budget eingehalten', [count($ohneAnker) <= 60, count($mitAnker) <= 60], [true, true]);
pruefe('Anfang und Ende bleiben',
    [$mitAnker[0], $mitAnker[count($mitAnker) - 1]],
    [$geoPts[0], $geoPts[count($geoPts) - 1]]);

// Der Kern: mit Halten als Stuetzpunkten liegt KEIN Halt mehr nennenswert
// neben der Linie. Vorher (jeder n-te Punkt) waren es bis 5,7 km.
pruefe('jeder Halt liegt auf der Linie (unter 100 m)', $abstand($mitAnker, $geoHalt) < 0.1, true);

// Und Heidelberg im Besonderen - der gemeldete Fall.
$hd = $geoHalt[6];
pruefe('Heidelberg ist der siebte Halt', $geoFix['stops'][6]['name'], 'Heidelberg Hbf');
pruefe('Heidelberg liegt auf der Linie', $abstand($mitAnker, [$hd]) < 0.05, true);

// Zum Vergleich die alte Lage - belegt, dass der Test etwas misst. Frueher
// blieb jeder n-te Punkt stehen; das wird hier nachgebaut, denn thin() ohne
// Anker vereinfacht inzwischen ebenfalls nach Douglas-Peucker und liegt
// damit schon deutlich naeher (nachgemessen: 2,4 km gegen 0,5 km).
$schritt = (count($geoPts) - 1) / 59;
$gleichmaessig = [];
for ($i = 0; $i < 60; $i++) {
    $gleichmaessig[] = $geoPts[(int) round($i * $schritt)];
}
pruefe('jeder n-te Punkt: Heidelberg lag weit daneben', $abstand($gleichmaessig, [$hd]) > 1.0, true);

// Und ohne Anker reicht auch Douglas-Peucker allein nicht - erst die Halte
// als Stuetzpunkte legen Heidelberg auf die Linie.
pruefe('ohne Stuetzpunkte liegt Heidelberg noch daneben', $abstand($ohneAnker, [$hd]) > 0.1, true);

// Kurze Verlaeufe bleiben unangetastet.
pruefe('weniger Punkte als Budget: unveraendert',
    privat($oebbGeo, 'thin', [[48.0, 11.0], [48.1, 11.1]], 60), [[48.0, 11.0], [48.1, 11.1]]);

// Mehr Halte als Budget: Rueckfallebene, aber das Budget haelt.
$vieleAnker = array_values(array_slice($geoPts, 0, 200));
pruefe('mehr Stuetzpunkte als Budget sprengt es nicht',
    count(privat($oebbGeo, 'thin', $geoPts, 60, $vieleAnker)) <= 60, true);

// ---------------------------------------------------------------------
echo "\nZubringer - mit welchem Zug kommt der Zug an, der hier beginnt\n";

// Nach der Tafel von München Hbf am 19.10.2026, gekürzt.
$e = static fn(string $cat, string $line, string $nr, string $zeit, string $gleis, string $richtung, ?string $ist = null) => [
    'category' => $cat, 'line' => $line, 'trainNumber' => $nr, 'name' => "$line ($nr)",
    'planned' => "2026-10-19T$zeit:00+02:00", 'real' => $ist ? "2026-10-19T$ist:00+02:00" : null,
    'delay' => null, 'platform' => $gleis, 'direction' => $richtung, 'jid' => "j$nr",
];
$ab = [
    $e('ICE', '', '800', '09:12', '16', 'Erfurt Hbf'),
    $e('RE', 'RE80', '57026', '09:35', '16', 'Würzburg Hbf'),
    $e('RE', 'RE89', '57126', '09:35', '16', 'Aalen Hbf'),
    $e('RB', 'RB55', '77311', '09:26', '34', 'Bayrischzell'),
    $e('RB', 'RB57', '86911', '09:26', '34', 'Tegernsee'),
    $e('RE', 'RE5', '4711', '09:40', '10', 'Salzburg Hbf'),           // fährt durch
    $e('U', 'U2', '200', '09:44', '3', 'Feldmoching'),
];
$an = [
    $e('ICE', '', '599', '08:10', '16', 'Nürnberg Hbf'),
    $e('RE', 'RE9', '57033', '09:23', '16', 'Ulm Hbf', '09:33'),
    $e('RB', 'RB57', '86912', '08:57', '34', 'Tegernsee'),
    $e('RB', 'RB55', '77312', '08:57', '34', 'Bayrischzell'),
    $e('RE', 'RE5', '4711', '09:36', '10', 'München Ost'),            // fährt durch
    $e('S', 'S2', '6201', '09:20', '3', 'Roth'),
];
$m = [];
foreach (Inbound::match($ab, $an) as $l) {
    $m[$l['departure']['trainNumber']] = $l;
}
pruefe('RE80 kommt als RE9 aus Ulm - andere Linie, gleiches Gleis',
    [$m['57026']['inbound']['line'] ?? null, $m['57026']['inbound']['from'] ?? null], ['RE9', 'Ulm Hbf']);
pruefe('der gekoppelte RE89 kommt mit demselben Zug', $m['57126']['inbound']['trainNumber'] ?? null, '57033');
pruefe('RE9 erst 09:33 da: Abfahrt wohl nicht vor 09:38',
    substr((string) ($m['57026']['expectedDeparture'] ?? ''), 11, 5), '09:38');
pruefe('Flügelzug: jeder Teil mit seiner eigenen Linie',
    [$m['77311']['inbound']['from'] ?? null, $m['86911']['inbound']['from'] ?? null], ['Bayrischzell', 'Tegernsee']);
pruefe('ICE 800 übernimmt den ICE aus Nürnberg, nicht den späteren RE9',
    $m['800']['inbound']['trainNumber'] ?? null, '599');
pruefe('durchfahrender Zug hat keinen Zubringer', isset($m['4711']), false);
// ICE 1064 "kam als IC 2044 aus Hannover": ein IC wird nicht zum ICE.
$m2 = [];
foreach (Inbound::match(
    [$e('ICE', '', '1064', '10:05', '11', 'München Hbf')],
    [$e('IC', '', '2044', '09:40', '11', 'Hannover Hbf')]
) as $l) {
    $m2[$l['departure']['trainNumber']] = $l;
}
pruefe('ein IC wird nicht zum ICE', isset($m2['1064']), false);
$m2 = [];
foreach (Inbound::match(
    [$e('IC', '', '2045', '10:05', '11', 'Dresden Hbf')],
    [$e('EC', '', '172', '09:40', '11', 'Hamburg Hbf')]
) as $l) {
    $m2[$l['departure']['trainNumber']] = $l;
}
pruefe('ein EC darf als IC weiterfahren - dieselben Wagen', $m2['2045']['inbound']['trainNumber'] ?? null, '172');
pruefe('U-Bahn wird nicht der S-Bahn am gleichnamigen Gleis zugeordnet', isset($m['200']), false);
pruefe('pünktlicher Zubringer: keine erwartete Verspätung',
    array_key_exists('expectedDeparture', $m['800'] ?? []) ? $m['800']['expectedDeparture'] : 'fehlt', null);

// Am Reisetag: Triebzugnummern aus der Wagenreihung bestätigen oder verwerfen.
$paar = static fn(string $ab, string $an): array => [
    'departure' => ['trainNumber' => $ab, 'category' => 'ICE', 'planned' => '2026-12-20T20:45:00+01:00'],
    'inbound'   => ['trainNumber' => $an, 'category' => 'ICE', 'planned' => '2026-12-20T19:42:00+01:00',
        'jid' => '2|#VN#1#ST#1#PI#0#ZI#1#TA#0#DA#201226#1S#8002548#1T#1353#LS#8000261#LT#1942#'],
    'confidence' => 'platform',
];
$tz = ['990' => ['9487'], '881' => ['9487'], '520' => ['0352'], '723' => ['0334']];
$gefragt = [];
$einheiten = static function (string $kat, string $nr, string $zeit, ?string $eva = null) use ($tz, &$gefragt): ?array {
    $gefragt[] = "$nr@" . ($eva ?? 'hier');
    // Der einfahrende Zug endet hier: nur am Startbahnhof bekannt.
    return ($nr === '881' || $nr === '723') && $eva === null ? null : ($tz[$nr] ?? null);
};
$ok = Inbound::confirm([$paar('990', '881'), $paar('520', '723'), $paar('1', '2')], $einheiten);
pruefe('gleicher Triebzug: bestätigt', [$ok[0]['confidence'] ?? null, $ok[0]['units'] ?? null], ['units', ['9487']]);
pruefe('verschiedene Triebzüge: Schätzung fällt weg', count($ok), 2);
pruefe('ohne Reihung bleibt die Schätzung', $ok[1]['confidence'] ?? null, 'platform');
pruefe('endet hier: am Startbahnhof aus der Fahrtkennung gefragt', in_array('881@8002548', $gefragt, true), true);
pruefe('Startbahnhof und -zeit aus der Fahrtkennung',
    Inbound::origin('2|#VN#1#DA#201226#1S#8002548#1T#1353#LS#8000261#'), ['8002548', '2026-12-20T13:53:00+01:00']);

// ---------------------------------------------------------------------
echo "\nDieselben Züge, anderer Fußweg\n";

$u6 = static fn(string $linie, string $an, string $src): array => [
    'id' => $src, 'source' => $src, 'departure' => '2026-11-12T20:53:00+01:00', 'arrival' => $an,
    'legs' => [
        ['mode' => 'train', 'line' => $linie, 'name' => $linie, 'departure' => '2026-11-12T20:53:00+01:00', 'arrival' => '2026-11-12T21:02:00+01:00'],
        ['mode' => 'walk', 'departure' => '2026-11-12T21:02:00+01:00', 'arrival' => $an],
    ],
];
$db = $u6('U6', '2026-11-12T21:14:00+01:00', 'db');
$mvg = $u6('U 6', '2026-11-12T21:15:00+01:00', 'mvg');
pruefe('DB und MVG mit derselben U6: eine Verbindung, die schnellere',
    array_column(CityTrips::merge([$db], [$mvg], static fn(array $j): array => []), 'source'), ['db']);
pruefe('die schnellere gewinnt auch aus der zweiten Liste',
    array_column(CityTrips::merge([$mvg], [$db], static fn(array $j): array => []), 'source'), ['db']);
$spaeter = $u6('U6', '2026-11-12T21:14:00+01:00', 'db2');
$spaeter['legs'][0]['departure'] = '2026-11-12T21:13:00+01:00';
pruefe('eine andere Abfahrt ist eine andere Verbindung',
    count(CityTrips::fastestPerTrains([$db, $spaeter])), 2);

// ---------------------------------------------------------------------
echo "\nZürich: opendata.ch ergänzt die DB\n";

// Gemessen Dezember 2026, Paradeplatz -> HB: die DB kennt die Trams, aber
// ohne Prognose; opendata.ch kennt dieselben mit Prognose und weitere.
$tram = static function (string $linie, string $ab, string $src, ?string $ist = null, ?string $gleis = null): array {
    $an = date('c', strtotime($ab) + 180);
    return ['id' => $src . $linie . $ab, 'source' => $src, 'departure' => $ab, 'arrival' => $an,
        'price' => $src === 'db' ? ['amount' => 2.85, 'estimated' => true] : null,
        'legs' => [['mode' => 'train', 'category' => $src === 'db' ? 'STR' : 'Tram', 'line' => $linie,
            'departure' => $ab, 'arrival' => $an, 'departureReal' => $ist, 'arrivalReal' => null,
            'from' => ['name' => 'Zürich, Paradeplatz', 'platform' => $gleis], 'to' => ['name' => 'Zürich HB', 'platform' => null]]]];
};
$dbZ = [$tram('13', '2026-12-19T15:21:00+01:00', 'db'), $tram('11', '2026-12-19T15:22:00+01:00', 'db', '2026-12-19T15:24:00+01:00')];
$chZ = [$tram('13', '2026-12-19T15:21:00+01:00', 'opendata.ch', '2026-12-19T15:22:00+01:00', 'D'),
        $tram('11', '2026-12-19T15:22:00+01:00', 'opendata.ch', '2026-12-19T15:23:00+01:00'),
        $tram('7', '2026-12-19T15:25:00+01:00', 'opendata.ch', '2026-12-19T15:25:00+01:00')];
$erg = CityTrips::complement($dbZ, $chZ);
pruefe('gleiche Trams einmal, dazu die nur bei opendata.ch', array_column($erg, 'source'), ['db', 'db', 'opendata.ch']);
pruefe('die DB-Fahrt behält ihren Preis', $erg[0]['price']['amount'], 2.85);
pruefe('und bekommt die Prognose von opendata.ch', [$erg[0]['legs'][0]['departureReal'], $erg[0]['departureReal']],
    ['2026-12-19T15:22:00+01:00', '2026-12-19T15:22:00+01:00']);
pruefe('samt fehlender Kante', $erg[0]['legs'][0]['from']['platform'], 'D');
pruefe('eine Prognose der DB wird nicht überschrieben', $erg[1]['legs'][0]['departureReal'], '2026-12-19T15:24:00+01:00');
pruefe('ohne zweite Quelle bleibt alles, wie es war', CityTrips::complement($dbZ, []), $dbZ);

pruefe('Stadtfahrt: Paradeplatz -> HB',
    SwissTransport::isCityPair('8591299', '8503000', 47.3697, 8.5389, 47.3782, 8.5402), true);
pruefe('keine Stadtfahrt: Zürich HB -> Bern (95 km)',
    SwissTransport::isCityPair('8503000', '8507000', 47.3782, 8.5402, 46.9490, 7.4391), false);
pruefe('keine Stadtfahrt: ein Ende in Deutschland',
    SwissTransport::isCityPair('8503000', '8000026', 47.3782, 8.5402, 47.5671, 7.6075), false);
pruefe('keine Stadtfahrt: Adresse (die findet die DB selbst)',
    SwissTransport::isCityPair('A=2@O=Zürich, Bahnhofstrasse 1@X=8539000@Y=47369000@', '8503000', 47.369, 8.539, 47.3782, 8.5402), false);
pruefe('ohne Koordinaten: keine Anfrage', SwissTransport::isCityPair('8591299', '8503000', null, null, 47.3782, 8.5402), false);

// Eine Haltestelle Tram (300 m): vorher 0 € und "Durch Abo gedeckt" - ohne Abo.
$kurz = ['legs' => [['mode' => 'train', 'category' => 'Tram', 'name' => 'Tram 15',
    'from' => ['country' => 'ch', 'lat' => 47.3671, 'lon' => 8.5452], 'to' => ['country' => 'ch', 'lat' => 47.3666, 'lon' => 8.5487]]]];
$ohne = Fares::apply($kurz, [])['price'];
$mitGa = Fares::apply($kurz, ['ga'])['price'];
pruefe('300 m Tram ohne Abo: Mindestpreis, nicht gedeckt', [$ohne['amount'] > 0, $ohne['covered']], [true, false]);
pruefe('300 m Tram mit GA: gedeckt', [$mitGa['amount'], $mitGa['covered']], [0.0, true]);

// Fußweg 7 min, dann Bus mit +1: die Reise beginnt eine Minute später,
// nicht erst zur Abfahrt des Busses.
$mitFussweg = ['departure' => '2026-11-12T20:41:00+01:00', 'arrival' => '2026-11-12T22:08:00+01:00', 'legs' => [
    ['mode' => 'walk', 'departure' => '2026-11-12T20:41:00+01:00', 'arrival' => '2026-11-12T20:48:00+01:00'],
    ['mode' => 'train', 'departure' => '2026-11-12T20:48:00+01:00', 'departureReal' => '2026-11-12T20:49:00+01:00',
     'arrival' => '2026-11-12T22:08:00+01:00', 'arrivalReal' => '2026-11-12T22:22:00+01:00'],
]];
pruefe('Ist-Abfahrt mit Fußweg davor: um die Verspätung des Zuges verschoben',
    CityTrips::realEnds($mitFussweg), ['2026-11-12T20:42:00+01:00', '2026-11-12T22:22:00+01:00']);
$mitFussweg['legs'][1]['departureReal'] = null;
pruefe('ohne Echtzeit des Zuges: keine Ist-Abfahrt', CityTrips::realEnds($mitFussweg)[0], null);

// ---------------------------------------------------------------------
echo "\nAktuelle Verspätung eines Zuglaufs\n";

// Nacht-ICE: in Hamburg +40, bis Nürnberg aufgeholt, vor München +5.
$jetzt = strtotime('2026-11-10T06:00:00+01:00');
$lauf = [
    ['delay' => 40, 'departure' => '2026-11-09T22:00:00+01:00', 'departureReal' => '2026-11-09T22:40:00+01:00'],
    ['delay' => 12, 'arrival' => '2026-11-10T05:20:00+01:00', 'arrivalReal' => '2026-11-10T05:32:00+01:00'],
    ['delay' => 5, 'arrival' => '2026-11-10T06:30:00+01:00', 'arrivalReal' => '2026-11-10T06:35:00+01:00'],
    ['delay' => null, 'arrival' => '2026-11-10T07:10:00+01:00'],
];
pruefe('unterwegs: Verspätung am nächsten Halt, nicht die größte', OebbHafas::currentDelay($lauf, $jetzt), 5);
pruefe('angekommen: die am letzten Halt mit Echtzeit',
    OebbHafas::currentDelay($lauf, strtotime('2026-11-10T08:00:00+01:00')), 5);
pruefe('noch nicht losgefahren: die am ersten Halt',
    OebbHafas::currentDelay($lauf, strtotime('2026-11-09T21:00:00+01:00')), 40);
pruefe('ohne Echtzeit: null', OebbHafas::currentDelay([['delay' => null]], $jetzt), null);

// ---------------------------------------------------------------------
echo "\nMVV-Auskunft - Abfahrten für die Echtzeit der U-Bahn\n";

$efa = MvvEfa::events(['ok' => true, 'json' => ['stopEvents' => [
    ['departureTimePlanned' => '2026-11-10T12:17:00Z', 'departureTimeEstimated' => '2026-11-10T12:20:00Z',
     'realtimeStatus' => ['MONITORED'], 'location' => ['properties' => ['platform' => '52', 'platformName' => 'Gleis 2']],
     'transportation' => ['number' => 'U6', 'destination' => ['name' => 'Garching'], 'properties' => ['tripCode' => 4711],
                          'product' => ['name' => 'U-Bahn']]],
    ['departureTimePlanned' => '2026-11-10T12:19:00Z', 'realtimeStatus' => ['TRIP_CANCELLED'],
     'transportation' => ['number' => '178', 'disassembledName' => '178']],
]]]);
pruefe('EFA: Linie, Plan, Prognose, Gleis, Fahrtnummer',
    [$efa[0]['line'], $efa[0]['real'] - $efa[0]['planned'], $efa[0]['platform'], $efa[0]['trip']], ['u6', 180, '2', '4711']);
pruefe('EFA: ohne Prognose kein Ist, Ausfall erkannt', [$efa[1]['real'], $efa[1]['cancelled']], [null, true]);
pruefe('EFA: keine Antwort ist null, keine leere Liste', MvvEfa::events(['ok' => false, 'json' => null]), null);
$ankunft = MvvEfa::events(['ok' => true, 'json' => ['stopEvents' => [
    ['arrivalTimePlanned' => '2026-11-10T14:30:00Z', 'arrivalTimeEstimated' => '2026-11-10T14:32:00Z',
     'transportation' => ['number' => '28', 'destination' => ['name' => 'Sendlinger Tor']]],
]]]);
pruefe('EFA am Endhalt: die Ankunftstafel trägt Ankunftszeiten',
    [$ankunft[0]['line'], $ankunft[0]['real'] - $ankunft[0]['planned']], ['28', 120]);
$ort = static fn (string $id, string $name, string $zeit) => ['parent' => ['id' => $id, 'name' => $name],
    'coord' => [48.2, 11.6], 'departureTimePlanned' => $zeit, 'arrivalTimePlanned' => $zeit];
$lauf = MvvEfa::events(['ok' => true, 'json' => ['stopEvents' => [
    ['departureTimePlanned' => '2026-11-15T14:03:00Z',
     'location' => ['parent' => ['id' => 'de:09162:420', 'name' => 'Freimann'], 'coord' => [48.18, 11.61]],
     'transportation' => ['number' => 'U6', 'destination' => ['name' => 'Sendlinger Tor']],
     'previousLocations' => [$ort('de:09162:470', 'Fröttmaning', '2026-11-15T13:59:00Z')],
     'onwardLocations' => [$ort('de:09162:2', 'Marienplatz', '2026-11-15T14:16:00Z')]],
]]]);
pruefe('EFA: der ganze Lauf - Fröttmaning vor Freimann, Marienplatz danach',
    array_column($lauf[0]['seq'], 'name'), ['Fröttmaning', 'Freimann', 'Marienplatz']);
pruefe('EFA: ohne mitgelieferten Lauf keine Halteliste', $efa[0]['seq'], []);

// ---------------------------------------------------------------------
echo "\nGrobe Streckenlinien auf die Gleise legen\n";

// Zwei Orte auf 48,0 Nord; das Gleis macht dazwischen einen Bogen nach Norden.
$gleis = static fn(array $ids, array $pkt): array => ['nodes' => $ids, 'geometry' => array_map(static fn($p) => ['lat' => $p[0], 'lon' => $p[1]], $pkt)];
$bogen = [$gleis([1, 2, 3], [[48.0, 9.0], [48.01, 9.02], [48.012, 9.05]]), $gleis([3, 4, 5], [[48.012, 9.05], [48.01, 9.08], [48.0, 9.1]])];
$netz = TrackLine::graph($bogen);
pruefe('der Weg folgt dem Bogen, ohne die Enden doppelt',
    TrackLine::path($netz, [48.0, 9.0], [48.0, 9.1]), [[48.01, 9.02], [48.012, 9.05], [48.01, 9.08]]);
pruefe('rückwärts genauso', TrackLine::path($netz, [48.0, 9.1], [48.0, 9.0]), [[48.01, 9.08], [48.012, 9.05], [48.01, 9.02]]);
pruefe('Lücke im Gleis oder Punkt daneben: kein Weg, die Gerade bleibt',
    [TrackLine::path(TrackLine::graph([$bogen[0]]), [48.0, 9.0], [48.0, 9.1]), TrackLine::path($netz, [48.0, 9.0], [47.9, 9.1])], [null, null]);
$umweg = TrackLine::graph([$gleis([1, 2, 3], [[48.0, 9.0], [48.2, 9.05], [48.0, 9.1]])]);
pruefe('ein großer Umweg ist nicht die Strecke', TrackLine::path($umweg, [48.0, 9.0], [48.0, 9.1]), null);
$langes = TrackLine::graph([$gleis([1, 2], [[48.0, 9.0], [48.0, 9.1]])]);
pruefe('beide auf demselben geraden Stück: nichts einzufügen', TrackLine::path($langes, [48.0, 9.02], [48.0, 9.06]), null);
pruefe('Abfrage: eine für alle Lücken, ohne Abstellgleise',
    [substr_count(TrackLine::query([[[48.0, 9.0], [48.0, 9.1]], [[48.1, 9.0], [48.2, 9.1]]]), 'around:'), str_contains(TrackLine::query([[[48.0, 9.0], [48.0, 9.1]]]), 'yard|spur|siding')], [2, true]);

// ---------------------------------------------------------------------
echo "\nStörungen im Stadtverkehr, je Stadt\n";

$linie = static fn (string $nr, string $name, int $klasse, string $von = '') =>
    ['number' => $nr, 'name' => $name, 'product' => ['class' => $klasse], 'operator' => ['name' => $von]];
$efaMeldung = static fn (string $code, string $titel, array $linien, array $link = [], string $typ = 'lineInfo') => [
    'type' => $typ, 'id' => $titel, 'properties' => ['providerCode' => $code], 'affected' => ['lines' => $linien],
    'infoLinks' => [$link + ['urlText' => $titel, 'url' => 'http://noHost', 'content' => '<p>Text</p>']],
    'timestamps' => ['availability' => ['from' => '2026-12-01T00:00:00Z'], 'validity' => [['from' => '2026-12-02T00:00:00Z']]],
];
$stuttgart = CityAlerts::fromEfa([
    $efaMeldung('SSB', 'Umleitung', [$linie('U6', 'Stadtbahn U6', 3, 'SSB'), $linie('U6', 'Stadtbahn U6', 3, 'SSB'),
        $linie('42', 'Bus 42', 5, 'SSB'), $linie('534', 'Bus 534', 5, 'WBG'), $linie('S 1', 'S-Bahn S1', 1)]),
    $efaMeldung('KVV', 'Karlsruhe', [$linie('2', 'Straßenbahn 2', 4)]),
    $efaMeldung('VVS', 'Aufzug am Hauptbahnhof', [$linie('S1', 'S-Bahn S1', 1)]),
    $efaMeldung('VVS', 'Rampe', [], [], 'infrastructure'),
    $efaMeldung('VVS', 'test4', []),
], 'stuttgart');
pruefe('nur die eigene Stadt, ohne Aufzüge und Probemeldungen', array_column($stuttgart, 'title'), ['Umleitung']);
pruefe('jede Linie einmal, Stadt- und Regionalbus getrennt',
    array_map(static fn ($l) => $l['label'] . ' ' . $l['transportType'], $stuttgart[0]['lines']),
    ['U6 UBAHN', '42 BUS', '534 REGIONAL_BUS', 'S1 SBAHN']);
pruefe('Klasse 3 ist beim VRN der Bus',
    CityAlerts::transportType($linie('RNV 33', 'Bus RNV 33', 3), '/\bRNV\b/'), 'BUS');
pruefe('Link: keine Platzhalter und internen Adressen, sonst der aus dem Text', [
    CityAlerts::link('http://noHost', ''), CityAlerts::link('http://192.168.150.204:8081/x', ''),
    CityAlerts::link('javascript:alert(1)', '<a href="https://www.dvb.de/bau.pdf">Plan</a>'),
], [null, null, 'https://www.dvb.de/bau.pdf']);
$ka = CityAlerts::fromEfa([$efaMeldung('KVV', 'Nur ein Titel', [$linie('2', 'Straßenbahn 2', 4)], ['content' => ''])], 'karlsruhe');
pruefe('ohne Text: Verweis auf die Meldungsseite des Verbunds', str_starts_with((string) $ka[0]['url'], 'https://www.kvv.de/'), true);
$wien = CityAlerts::fromVienna([
    ['refTrafficInfoCategoryId' => 1, 'title' => 'Handelskai'],
    ['refTrafficInfoCategoryId' => 2, 'title' => '18: Schadhaftes Fahrzeug', 'time' => ['start' => '2026-12-25T16:02:00.000+0100'],
     'relatedLinesDetails' => [['lineName' => '18', 'vehicleType' => 'ptTram']]],
], [['title' => 'U2: Rathaus - Kein Aufzug am Bahnsteig'], ['title' => 'U6: Bahnsteigsanierung', 'relatedLinesDetails' => [['lineName' => 'U6', 'vehicleType' => 'ptMetro']]]]);
pruefe('Wien: Störungen und Bauarbeiten, ohne Aufzüge',
    array_map(static fn ($m) => $m['title'] . '|' . $m['lines'][0]['transportType'], $wien),
    ['18: Schadhaftes Fahrzeug|TRAM', 'U6: Bahnsteigsanierung|UBAHN']);
pruefe('Wien: Zeit in einer Form, die jeder Browser liest', strtotime($wien[0]['incidents'][0]['from']), strtotime('2026-12-25T15:02:00Z'));

// ---------------------------------------------------------------------
echo "\nLaufwege im Bahnhof - aus dem gezeichneten Wegenetz\n";

// Kopfbahnhof im Kleinen: zwei Bahnsteigköpfe am Querbahnsteig, ein
// Aufgang zur Ebene darunter. Rund 11 m je 0,0001 Grad Breite.
$wdir = sys_get_temp_dir() . '/tm-test-walks-' . getmypid();
@mkdir($wdir);
file_put_contents("$wdir/8000001.json", json_encode([
    'nodes' => [
        'G1@0' => [48.0000, 11.0000, 0], 'k1@0' => [48.0000, 11.0010, 0],
        'G2@0' => [48.0005, 11.0000, 0], 'k2@0' => [48.0005, 11.0010, 0],
        'q@0'  => [48.0003, 11.0012, 0], 'q@-1' => [48.0003, 11.0013, -1],
        'G9@-1' => [48.0003, 11.0020, -1],
    ],
    'tracks' => ['1' => 'G1@0', '2' => 'G2@0', '9' => 'G9@-1'],
    'edges' => [
        ['a' => 'G1@0', 'b' => 'k1@0', 'kind' => 'board', 'reviewed' => true],
        ['a' => 'G2@0', 'b' => 'k2@0', 'kind' => 'board', 'reviewed' => true],
        ['a' => 'G9@-1', 'b' => 'q@-1', 'kind' => 'board', 'reviewed' => true],
        ['a' => 'k1@0', 'b' => 'q@0', 'via' => [[48.0001, 11.0012]], 'kind' => 'walk', 'reviewed' => true],
        ['a' => 'k2@0', 'b' => 'q@0', 'kind' => 'walk', 'reviewed' => true],
        ['a' => 'q@0', 'b' => 'q@-1', 'kind' => 'steps', 'reviewed' => false],
    ],
]));
$netz = StationWalks::load($wdir, '8000001');
$r = $netz->route('1', '2');
pruefe('Weg von Kopf zu Kopf, ohne das Stück am Bahnsteig', [count($r['points']), $r['points'][0], $r['reviewed']],
    [4, [48.0, 11.001, 0], true]);
pruefe('Länge über den Zwischenpunkt, auf 10 m gerundet (18,6 + 22,3 + 26,8 m)', $r['meters'], 70);
pruefe('über einen ungeprüften Abschnitt: kein Weg', $netz->route('1', '9'), null);
$p = $netz->route('1', '9', true);
pruefe('im Prüfmodus doch, mit Ebenenwechsel und als ungeprüft markiert',
    [$p['changes'], $p['reviewed']], [[['kind' => 'steps', 'from' => 0, 'to' => -1]], false]);
// Querbahnsteig mit einem Haken von 3 m an einem fremden Bahnsteigkopf,
// dann eine echte Ecke von 40 m und eine Treppe nach unten.
$haken = StationWalks::smooth([
    [48.0000, 11.0000, 0], [48.0002, 11.00004, 0], [48.0004, 11.0000, 0],
    [48.0004, 11.0005, 0], [48.0004, 11.0005, -1], [48.0004, 11.0008, -1],
]);
pruefe('Haken von 3 m weg, Ecke und Ebenenwechsel bleiben', count($haken), 5);
// Rechte Winkel: Gleise laufen nach Osten (90 Grad). Der Gang geht 40 m
// nach Osten, aber 3 m schräg nach Norden, dann nach Norden zur Treppe.
$winkel = StationWalks::rechtwinklig([
    [48.0, 11.0, 0], [48.000027, 11.000537, 0], [48.0003, 11.00054, 0], [48.0003, 11.00054, 1],
], 90.0);
pruefe('rechtwinklig: der schräge Gang läuft genau nach Osten',
    round(($winkel[1][0] - 48.0) * 111320, 1), 0.0);
pruefe('rechtwinklig: Treppe und Ebenenwechsel bleiben, wo sie sind',
    [$winkel[2], $winkel[3]], [[48.0003, 11.00054, 0], [48.0003, 11.00054, 1]]);
// Ein langer Bahnsteig (Gleis 3) berührt den Gang an beiden Enden. Durch
// ihn hindurch "einzusteigen" und am anderen Ende "auszusteigen" kostete
// nichts - das darf keine Abkürzung sein.
file_put_contents("$wdir/8000003.json", json_encode([
    'nodes' => ['A@0' => [48.0, 11.0, 0], 'B@0' => [48.0, 11.0027, 0],
                'G1@0' => [48.0, 11.0, 0], 'G2@0' => [48.0, 11.0027, 0], 'G3@0' => [48.0001, 11.0013, 0]],
    'tracks' => ['1' => 'G1@0', '2' => 'G2@0', '3' => 'G3@0'],
    'edges' => [
        ['a' => 'G1@0', 'b' => 'A@0', 'kind' => 'board', 'reviewed' => true],
        ['a' => 'G2@0', 'b' => 'B@0', 'kind' => 'board', 'reviewed' => true],
        ['a' => 'G3@0', 'b' => 'A@0', 'kind' => 'board', 'reviewed' => true],
        ['a' => 'G3@0', 'b' => 'B@0', 'kind' => 'board', 'reviewed' => true],
        ['a' => 'A@0', 'b' => 'B@0', 'kind' => 'walk', 'reviewed' => true],
    ],
]));
pruefe('kein Weg durch einen fremden Bahnsteig hindurch (200 m, nicht 0)',
    StationWalks::load($wdir, '8000003')->route('1', '2')['meters'], 200);
pruefe('unbekanntes Gleis oder Bahnhof ohne Netz: null',
    [$netz->route('1', '77'), StationWalks::load($wdir, '8000002')], [null, null]);
// Eine Treppe in drei Stücken (Köln), daneben eine Rampe, ein Entwurf als Abkürzung.
$treppe = static fn(bool $lift) => json_encode([
    'nodes' => ['G1@0' => [48.0, 11.0, 0], 'a@0' => [48.0, 11.0005, 0], 'b@-0.3' => [48.0, 11.00055, -0.3], 'c@-0.3' => [48.0, 11.00057, -0.3],
        'd@-0.7' => [48.0, 11.00062, -0.7], 'e@-1' => [48.0, 11.00067, -1], 'f@-1' => [48.0, 11.0010, -1], 'g@0' => [48.0, 11.0014, 0], 'G2@0' => [48.0, 11.0019, 0]],
    'tracks' => ['1' => 'G1@0', '2' => 'G2@0'],
    'edges' => [
        ['a' => 'G1@0', 'b' => 'a@0', 'kind' => 'board', 'reviewed' => true], ['a' => 'G2@0', 'b' => 'g@0', 'kind' => 'board', 'reviewed' => true],
        ['a' => 'a@0', 'b' => 'b@-0.3', 'kind' => 'steps', 'reviewed' => true], ['a' => 'b@-0.3', 'b' => 'c@-0.3', 'kind' => 'walk', 'reviewed' => true],
        ['a' => 'c@-0.3', 'b' => 'd@-0.7', 'kind' => 'steps', 'reviewed' => true], ['a' => 'd@-0.7', 'b' => 'e@-1', 'kind' => 'steps', 'reviewed' => true],
        ['a' => 'e@-1', 'b' => 'f@-1', 'kind' => 'walk', 'reviewed' => true], ['a' => 'f@-1', 'b' => 'g@0', 'kind' => 'walk', 'reviewed' => true],
        ['a' => 'a@0', 'b' => 'g@0', 'kind' => 'walk', 'reviewed' => false, 'note' => 'abgang'],
        ...($lift ? [['a' => 'a@0', 'b' => 'e@-1', 'kind' => 'elevator', 'reviewed' => true]] : []),
    ],
]);
file_put_contents("$wdir/8000004.json", $treppe(false));
file_put_contents("$wdir/8000005.json", $treppe(true));
$stueck = StationWalks::load($wdir, '8000004')->route('1', '2');
pruefe('Treppe in drei Stücken ist ein Wechsel, eine Rampe steht als Rampe da',
    array_map(static fn($c) => [$c['kind'], (float) $c['from'], (float) $c['to']], $stueck['changes']), [['steps', 0.0, -1.0], ['ramp', -1.0, 0.0]]);
pruefe('sie kostet auch nur eine Treppe: der Aufzug daneben lohnt nicht', array_column(StationWalks::load($wdir, '8000005')->route('1', '2')['changes'], 'kind'), ['steps', 'ramp']);
pruefe('ohne Treppen: Aufzug und Rampe', array_column(StationWalks::load($wdir, '8000005')->route('1', '2', false, true)['changes'], 'kind'), ['elevator', 'ramp']);
pruefe('ein ergänzter Abgang gilt erst nach der Freigabe', [count($stueck['changes']), StationWalks::load($wdir, '8000004')->route('1', '2', true)['changes']], [2, []]);

// ---------------------------------------------------------------------
echo "\nOverpass - welche Instanz zuerst\n";

$ocache = new Cache(sys_get_temp_dir() . '/tm-test-overpass-' . getmypid());
$liste = ['https://a/api', 'https://b/api', 'https://c/api'];
pruefe('ohne Wissen: wie konfiguriert', Overpass::ordered($liste, $ocache), $liste);
$ocache->set('overpass:good', 'https://c/api');
$ocache->set('overpass:dead:' . md5('https://a/api'), time());
pruefe('die zuletzt erfolgreiche vorn, die tote hinten (nicht weg)',
    Overpass::ordered($liste, $ocache), ['https://c/api', 'https://b/api', 'https://a/api']);
pruefe('nach zehn Minuten lebt die tote wieder',
    Overpass::ordered($liste, $ocache, time() + 700), ['https://c/api', 'https://a/api', 'https://b/api']);

// ---------------------------------------------------------------------
echo "\nText - Fremdtexte als Klartext\n";

pruefe('Absätze bleiben, Tags fallen, Entities werden Zeichen',
    Text::plain('<p>S-Bahn&nbsp;gesperrt</p><p>Bitte <b>U-Bahn</b> nutzen</p>'),
    "S-Bahn gesperrt\nBitte U-Bahn nutzen");

// ---------------------------------------------------------------------
echo "\nZugsuche - nur genaue Treffer\n";

$zug = static fn (string $cat, string $line, string $num, string $name, string $dep) =>
    ['category' => $cat, 'line' => $line, 'trainNumber' => $num, 'name' => $name, 'departure' => $dep];
$treffer = [
    $zug('Bus', '', '1810', 'Bus 1810', '2026-11-14T11:42'),
    $zug('Bus', '111', '181', 'Bus 111', '2026-11-14T06:45'),
    $zug('DRB', 'RB46', '68883', 'RB46', '2026-11-14T05:33'),
    $zug('DRB', 'RB65', '68803', 'RB65', '2026-11-14T06:18'),
    $zug('DRB', 'RB65', '68806', 'RB65', '2026-11-14T05:00'),
    $zug('ICE', '', '690', 'ICE 690', '2026-11-14T08:45'),
    $zug('IC', '', '690', 'IC 690', '2026-11-14T07:00'),
    $zug('Bus', '690', '907224', 'Bus 690', '2026-11-14T05:12'),
];
$nummern = static fn (array $l) => array_map(static fn ($t) => $t['trainNumber'], $l);
pruefe('"Bus 181": keine 1810, keine Fahrt 181 der Linie 111', OebbHafas::exactTrains($treffer, 'Bus 181'), []);
pruefe('"RB 65": nur RB65, nach Abfahrt', $nummern(OebbHafas::exactTrains($treffer, 'RB 65')), ['68806', '68803']);
pruefe('"ice690": nur der ICE', $nummern(OebbHafas::exactTrains($treffer, 'ice690')), ['690']);
pruefe('"690": Züge mit der Nummer, nicht die Buslinie', $nummern(OebbHafas::exactTrains($treffer, '690')), ['690', '690']);

// "RE 3": Züge vor Ersatzbussen, in der Nähe der Karte zuerst, dann nach Abfahrt.
$lauf = static fn (string $cat, string $num, string $dep, array $pts) =>
    ['category' => $cat, 'line' => 'RE3', 'trainNumber' => $num, 'name' => $cat === 'Bus' ? 'Bus RE3' : 'RE3',
     'departure' => $dep, 'pts' => $pts];
$re3 = [
    $lauf('Bus', '3171', '2026-12-04T15:00', [[51.22, 6.79], [51.52, 7.46]]),     // Düsseldorf-Dortmund
    $lauf('RE', '3317', '2026-12-04T15:10', [[54.31, 13.09], [51.87, 12.65]]),    // Stralsund-Wittenberg
    $lauf('RE', '4247', '2026-12-04T18:19', [[48.40, 9.98], [47.55, 9.70]]),      // Ulm-Lindau
    $lauf('RE', '32689', '2026-12-04T15:19', [[48.40, 9.98], [47.55, 9.70]]),
];
pruefe('ohne Ort: Züge nach Abfahrt, der Bus zuletzt',
    $nummern(OebbHafas::rankTrains($re3, null, null)), ['3317', '32689', '4247', '3171']);
pruefe('Karte bei Ulm: der RE 3 Ulm-Lindau zuerst',
    $nummern(OebbHafas::rankTrains($re3, 48.40, 9.98)), ['32689', '4247', '3317', '3171']);
pruefe('gekürzt erst nach dem Sortieren',
    $nummern(OebbHafas::rankTrains($re3, 48.40, 9.98, 1)), ['32689']);
pruefe('Koordinaten gehen nicht hinaus',
    array_key_exists('pts', OebbHafas::rankTrains($re3, null, null)[0]), false);

// ---------------------------------------------------------------------
echo "\nHAFAS-Verbindung - Plan und Ist getrennt\n";

// Singen -> Erzingen, 4.12.2026: IC 281 geplant 18:32, ist 18:41; S64 in
// Schaffhausen um 18:49. Bisher stand 18:41 als Planzeit des IC da.
$verb = privat(new OebbHafas($http, ['endpoint' => 'x', 'auth' => [], 'client' => [], 'ver' => '1', 'lang' => 'de']), 'mapConnection', [
    'date' => '20261204',
    'dep' => ['locX' => 0, 'dTimeS' => '183200', 'dTimeR' => '184100', 'dTZOffset' => 60],
    'arr' => ['locX' => 2, 'aTimeS' => '190800', 'aTZOffset' => 60],
    'secL' => [
        ['type' => 'JNY', 'dep' => ['locX' => 0, 'dTimeS' => '183200', 'dTimeR' => '184100', 'dTZOffset' => 60],
         'arr' => ['locX' => 1, 'aTimeS' => '184500', 'aTZOffset' => 60],
         'jny' => ['jid' => 'a', 'prodX' => 0, 'stopL' => [
             ['locX' => 0, 'dTimeS' => '183200', 'dTimeR' => '184100', 'dTZOffset' => 60],
             ['locX' => 1, 'aTimeS' => '184500', 'aTZOffset' => 60]]]],
        ['type' => 'JNY', 'dep' => ['locX' => 1, 'dTimeS' => '184900', 'dTZOffset' => 60],
         'arr' => ['locX' => 2, 'aTimeS' => '190800', 'aTZOffset' => 60],
         'jny' => ['jid' => 'b', 'prodX' => 1, 'stopL' => []]],
    ],
], [
    'locL' => [['name' => 'Singen(Hohentwiel)', 'extId' => '8000073'], ['name' => 'Schaffhausen', 'extId' => '8503424'],
               ['name' => 'Erzingen(Baden)', 'extId' => '8001865']],
    'prodL' => [['name' => 'IC 281', 'prodCtx' => ['catOut' => 'IC', 'num' => '281']],
                ['name' => 'S64', 'prodCtx' => ['catOut' => 'S', 'line' => 'S64', 'num' => '87976']]],
]);
$ic = $verb['legs'][0];
pruefe('IC 281: Plan 18:32, Ist 18:41, +9',
    [substr($ic['departure'], 11, 5), substr($ic['departureReal'] ?? '', 11, 5), $ic['delay'] ?? null], ['18:32', '18:41', 9]);
pruefe('Zwischenhalt: Plan und Ist getrennt',
    [substr($ic['stops'][0]['departure'], 11, 5), substr($ic['stops'][0]['departureReal'] ?? '', 11, 5)], ['18:32', '18:41']);
pruefe('ohne Ist-Zeit fehlt das Feld', array_key_exists('departureReal', $verb['legs'][1]), false);
pruefe('Verbindung beginnt zur Planzeit des Zuges', substr($verb['departure'], 11, 5), substr($ic['departure'], 11, 5));

// ---------------------------------------------------------------------
echo "\nEigene Ankunftsmessung - DelayWatch\n";

$dwDir = sys_get_temp_dir() . '/tm-dw-' . getmypid();
@mkdir($dwDir);
@unlink("$dwDir/delaywatch.json");
$dw = new DelayWatch($dwDir);
// 4.12.2026 18:00 Ortszeit
$t0 = (new DateTimeImmutable('2026-12-04 18:00', new DateTimeZone('Europe/Berlin')))->getTimestamp();
$n = $dw->addJourneys([['legs' => [
    ['mode' => 'train', 'category' => 'ICE', 'trainNumber' => '562', 'arrival' => '2026-12-04T17:10:00+01:00'],
    ['mode' => 'walk'],
    ['mode' => 'train', 'category' => 'Bus', 'trainNumber' => '181', 'arrival' => '2026-12-04T17:30:00+01:00'],
    ['mode' => 'train', 'category' => 'RE', 'trainNumber' => '4247', 'arrival' => '2026-12-04T19:55:00+01:00'],
]]], $t0);
pruefe('Züge aufgenommen, Bus nicht', [$n, array_keys($dw->read())], [2, ['ICE 562', 'RE 4247']]);
pruefe('zwei Wochen beobachtet', $dw->read()['ICE 562']['until'], '2026-12-18');
pruefe('fällig ist nur, wer schon angekommen sein sollte', DelayWatch::due($dw->read(), $t0), [['ICE 562', '2026-12-04']]);

$fragen = 0;
$gemessen = [];
$lauf = static fn (string $ist, bool $rt = true) => ['hasRealtime' => $rt, 'category' => 'ICE', 'trainNumber' => '562',
    'stops' => [['arrival' => null], ['arrival' => '2026-12-04T19:17:00+01:00', 'arrivalReal' => $ist]]];
// Noch unterwegs (Ziel Saarbrücken 19:17, erwartet 19:25): später wieder fragen.
$r = $dw->tick($t0, function () use (&$fragen, $lauf) { $fragen++; return $lauf('2026-12-04T19:25:00+01:00'); },
    function ($l) use (&$gemessen) { $gemessen[] = $l; });
pruefe('unterwegs: nicht gemessen, neuer Versuch kurz nach der Ankunft am Ziel',
    [$r['recorded'], $dw->read()['ICE 562']['next'] - strtotime('2026-12-04T19:25:00+01:00')], [0, 120]);
pruefe('vor dem nächsten Versuch nicht fällig', DelayWatch::due($dw->read(), $t0 + 600), []);
// Angekommen: gemessen und für heute erledigt.
$t1 = strtotime('2026-12-04T19:28:00+01:00');
$r = $dw->tick($t1, fn () => $lauf('2026-12-04T19:25:00+01:00'), function ($l) use (&$gemessen) { $gemessen[] = $l; });
pruefe('angekommen: gemessen und für heute erledigt', [$r['recorded'], $dw->read()['ICE 562']['done'] ?? null], [1, '2026-12-04']);
pruefe('erledigt heißt: heute nicht mehr fällig (RE 4247 schon)', array_column(DelayWatch::due($dw->read(), $t1 + 3600), 0), ['RE 4247']);
// Auskunft nicht erreichbar: nicht aufgeben.
$t2 = strtotime('2026-12-04T20:30:00+01:00');
$r = $dw->tick($t2, function () { throw new RuntimeException('Zeitüberschreitung'); }, function () {});
pruefe('Auskunft weg: neuer Versuch in zehn Minuten', [$dw->read()['RE 4247']['next'] ?? null, $dw->read()['RE 4247']['done'] ?? null], [$t2 + 600, null]);
// Fuhr nicht (kein Lauf): für heute erledigt, morgen wieder.
$r = $dw->tick($t2 + 700, fn () => null, function () {});
pruefe('kein Lauf: heute erledigt', $dw->read()['RE 4247']['done'] ?? null, '2026-12-04');
$morgen = strtotime('2026-12-05T20:00:00+01:00');
pruefe('am nächsten Tag wieder fällig, der jüngste zuerst', array_column(DelayWatch::due($dw->read(), $morgen), 0), ['RE 4247', 'ICE 562']);
pruefe('nach zwei Wochen nicht mehr', DelayWatch::due($dw->read(), strtotime('2026-12-19T20:00:00+01:00')), []);
@unlink("$dwDir/delaywatch.json");
@rmdir($dwDir);

// ---------------------------------------------------------------------
echo "\nWegenetz - U-Bahn und S-Bahn am Münchner Hbf\n";

$hbf = StationWalks::load(__DIR__ . '/../public/api/data/walks', '8000261');
$stiglmaier = [48.14789, 11.556973];
$sendlinger = [48.1340, 11.5670];
pruefe('U1 Richtung Stiglmaierplatz: Bahnsteig Nord', $hbf->trackFor('U1', $stiglmaier), 'U-Nord');
pruefe('U2 Richtung Sendlinger Tor: Bahnsteig Süd', $hbf->trackFor('U 2', $sendlinger), 'U-Sued');
pruefe('aus dem Norden angekommen: steht am Bahnsteig Süd', $hbf->trackFor('U1', $stiglmaier, true), 'U-Sued');
pruefe('U4/U5 haben einen Bahnsteig, Richtung egal', $hbf->trackFor('U5', null), 'U4U5');
pruefe('Tram hat keinen', $hbf->trackFor('21', $stiglmaier), null);
pruefe('S-Bahn tief unter eigener Nummer', StationWalks::load(__DIR__ . '/../public/api/data/walks', '8098263') !== null, true);
$weg = $hbf->route('20', 'U-Nord', true);
pruefe('Gleis 20 zur U-Bahn: bis Ebene -4', $weg !== null && end($weg['points'])[2] == -4, true);
pruefe('Probe in 1.4: freigegeben und als Probe gekennzeichnet', [$weg['reviewed'] ?? null, $weg['trial'] ?? null], [true, true]);
pruefe('auch ohne Prüfmodus zu sehen', $hbf->route('20', 'U-Nord') !== null, true);
pruefe('alte Wege bleiben abgenommen', $hbf->route('20', '11')['reviewed'] ?? null, true);

// ---------------------------------------------------------------------
echo "\nWegenetze - Pasing und Zürich HB\n";

$wd = __DIR__ . '/../public/api/data/walks';
$pasing = StationWalks::load($wd, '8004158');
$w = $pasing->route('2', '9', true);
pruefe('Pasing 2 -> 9: durch die Unterführung', $w !== null && in_array(-1, array_map(static fn ($p) => (int) $p[2], $w['points']), true), true);
pruefe('Pasing: abgenommen, also auch ohne Prüfmodus', $pasing->route('2', '9')['reviewed'] ?? null, true);
$zh = StationWalks::load($wd, '8503000');
$w = $zh->route('4', '16', true);
pruefe('Zürich 4 -> 16: an den Bahnsteigköpfen entlang, unter 200 m', $w !== null && $w['meters'] < 200, true);
$w = $zh->route('8', '33');
pruefe('Zürich 8 -> 33 (Löwenstrasse): über die Passage, unter 200 m, in Erprobung', [$w !== null && $w['meters'] < 200, $w['trial'] ?? null], [true, true]);
$w = $zh->route('16', '41');
pruefe('Zürich 16 -> 41 (Museumstrasse): unter 150 m', $w !== null && $w['meters'] < 150, true);
$w = $zh->route('31', '43');
pruefe('Zürich 31 -> 43: unter 250 m', $w !== null && $w['meters'] < 250, true);
// Der südliche Abgang von Gleis 4/5 ist eine Rampe; beide Enden lagen im Netz
// unten, der Weg lief 25 m weiter zur Treppe und oben zurück.
pruefe('Baden 1 -> 4: Treppe runter, die Rampe hoch', array_column(StationWalks::load($wd, '8503504')->route('1', '4')['changes'], 'kind'), ['steps', 'ramp']);
// Beide Enden jeder Treppe lagen unten: Es ging nur über die Aufzüge.
pruefe('Wörgl 6 -> 5: über die Treppen', array_column(StationWalks::load($wd, '8100099')->route('6', '5')['changes'], 'kind'), ['steps', 'steps']);
pruefe('Fulda 3 -> 7: ohne Treppen über die Rampen', array_unique(array_column(StationWalks::load($wd, '8000115')->route('3', '7', false, true)['changes'] ?? [], 'kind')), ['ramp']);

// ---------------------------------------------------------------------
echo "\nWegenetze - kein Umweg über 700 m in irgendeinem Bahnhof\n";

foreach (glob(__DIR__ . '/../public/api/data/walks/[0-9]*.json') ?: [] as $datei) {
    $eva = basename($datei, '.json');
    $netz = StationWalks::load(__DIR__ . '/../public/api/data/walks', $eva);
    $gleise = array_keys($netz->raw()['tracks']);
    $laengster = 0;
    foreach ($gleise as $i => $a) {
        foreach (array_slice($gleise, $i + 1) as $b) {
            $laengster = max($laengster, $netz->route((string) $a, (string) $b, true)['meters'] ?? 0);
        }
    }
    pruefe("$eva ({$netz->raw()['name']}): längster Weg {$laengster} m", $laengster > 0 && $laengster <= 700, true);
}

// ---------------------------------------------------------------------
echo "\nAnfragelimit - jede Aktion hat einen eigenen Preis\n";

// Ohne Eintrag gilt der Pauschalpreis, und das fällt niemandem auf: So
// zählten britische Preise, die nur eine Datei lesen, so viel wie eine Route.
$router = (string) file_get_contents(__DIR__ . '/../public/api/index.php');
preg_match('/const RATE_COST = \[(.*?)\n\];/s', $router, $tabelle);
preg_match_all("/^\s*'([a-z]+)'\s*=> \d+,/m", $tabelle[1] ?? '', $preise);
preg_match_all("/^\s*case '([a-z]+)':/m", $router, $aktionen);
pruefe('keine Aktion ohne Preis', array_values(array_diff($aktionen[1], $preise[1])), []);
pruefe('kein Preis ohne Aktion', array_values(array_diff($preise[1], $aktionen[1])), []);

// ---------------------------------------------------------------------
echo "\nLaufwege - in der Mitte des Bahnsteigs\n";

// Wie weit die Laufspur vom Gleis liegt, quer gemessen, in Metern (rechts +).
$spur = static function (string $eva, string $von, string $nach, int $grad): float {
    $w = StationWalks::load(__DIR__ . '/../public/api/data/walks', $eva);
    $g = $w->raw()['nodes'][$w->raw()['tracks'][$nach]];
    $knick = $w->route($von, $nach)['elbows']['to'] ?? [];
    $p = end($knick);
    if ($p === false) {
        return 0.0;
    }
    $x = ($p[1] - $g[1]) * 111320 * cos(deg2rad($g[0]));
    $y = ($p[0] - $g[0]) * 111320;
    return $x * cos(deg2rad($grad)) - $y * sin(deg2rad($grad));
};
// Frankfurt 11 -> 15 lief an der Kante von Gleis 14 entlang (11 von 12 m).
pruefe('Frankfurt, Gleis 15: Mitte zwischen 14 und 15', abs(abs($spur('8000105', '11', '15', 60)) - 6) < 1, true);
pruefe('Frankfurt, Gleis 14: dieselbe Mitte', abs(abs($spur('8000105', '11', '14', 60)) - 6) < 1, true);
pruefe('Osnabrück, Gleis 2: Richtung nicht von der Strecke darüber', $spur('8000294', '13', '2', 27) > 5, true);
// ÖBB: 2/3 und 4/5 sind Inseln, der Bahnsteig liegt dazwischen.
$seiten = json_decode((string) file_get_contents(__DIR__ . '/../public/api/data/exit_sides.json'), true);
pruefe('Graz und St. Pölten: Bahnsteig zwischen 2/3 und 4/5',
    array_map(static fn(string $e) => implode('', array_map(static fn($g) => $seiten[$e][$g][1], ['2', '3', '4', '5'])), ['8100173', '8100008']),
    ['RLRL', 'RLRL']);

// ---------------------------------------------------------------------
echo "\nStreckenverlauf - kaputte Abstecher von HAFAS\n";

// RE 4249 Ulm - Friedrichshafen, wie HAFAS ihn am 16.11.2026 lieferte:
// nach Ravensburg ein Abstecher über Würzburg und Kassel bis Hannover.
$halte = [[48.3994, 9.9826], [48.2311, 9.8482], [48.1018, 9.7931], [47.9531, 9.6441], [47.7845, 9.6061], [47.6532, 9.4739]];
$linie = [[48.3994, 9.9826], [48.2316, 9.8484], [48.1018, 9.7931], [47.9531, 9.6441], [47.7845, 9.6061],
    [49.7968, 9.9516], [51.4279, 9.4641], [52.1014, 9.3757], [49.7968, 9.9516], [47.7000, 9.5580], [47.6532, 9.4739]];
$sauber = OebbHafas::cleanLine($linie, $halte);
pruefe('Abstecher bis Hannover fällt weg', max(array_column($sauber, 0)) < 48.5, true);
pruefe('die echte Strecke bleibt', count($sauber), 7);
$zurueck = OebbHafas::cleanLine([[48.3994, 9.9826], [48.2311, 9.8482], [48.1018, 9.7931], [47.9939, 9.6686], [48.3564, 9.9236],
    [47.9939, 9.6686], [47.7845, 9.6061], [47.6532, 9.4739]], $halte);
pruefe('Rücksprung von Bad Schussenried bis kurz vor Ulm fällt weg',
    in_array([48.3564, 9.9236], $zurueck, true), false);
// Kopfbahnhof: hinein und auf demselben Gleis wieder hinaus. Der Abstecher
// muss bleiben, sonst liegt Leipzig Hbf 14 km neben der Linie (ICE 508).
$kopf = [[51.30, 12.20], [51.33, 12.30], [51.345, 12.382], [51.33, 12.30], [51.40, 12.32], [51.62, 12.32]];
$kopfHalte = [[51.30, 12.20], [51.345, 12.382], [51.62, 12.32]];
pruefe('Kopfbahnhof: Abstecher in den Bahnhof bleibt', in_array([51.345, 12.382], OebbHafas::cleanLine($kopf, $kopfHalte), true), true);
pruefe('Zacke von Bad Schussenried bis kurz vor Ulm fällt weg (wie im Suchergebnis)',
    in_array([48.35635, 9.92357], OebbHafas::cleanLine([[48.3994, 9.98261], [48.23155, 9.84841], [48.10184, 9.7931],
        [47.9939, 9.66858], [48.35635, 9.92357], [47.95426, 9.64445], [47.78446, 9.60619], [47.69976, 9.55844],
        [47.65322, 9.4739]], $halte), true), false);
pruefe('lange Strecke ohne Halt: Bögen bleiben',
    count(OebbHafas::dropDetours([[48.14, 11.56], [48.6, 10.6], [48.40, 9.98]], [[48.14, 11.56], [48.40, 9.98]])), 3);

// RE 8 Würzburg - Stuttgart am 31.12.2026: ab Heilbronn zurück durchs
// Neckartal Richtung Heidelberg, dann ein Strich von 48 km bis Vaihingen.
$re8Halte = [[49.2316, 9.1998], [49.1890, 9.2198], [49.1433, 9.2077], [48.9479, 9.1376], [48.8919, 9.1854]];
$re8 = [[49.23123, 9.19962], [49.1891, 9.21999], [49.14328, 9.20774], [49.17306, 9.2243], [49.23393, 9.19546], [49.29792, 9.15439],
    [49.39469, 9.07531], [48.98172, 8.90263], [48.94441, 8.98228], [48.96413, 9.07372], [48.94813, 9.1381], [48.8919, 9.1854]];
pruefe('RE 8: statt über Heidelberg gerade von Heilbronn nach Bietigheim', OebbHafas::dropWrongSections($re8, $re8Halte),
    [$re8[0], $re8[1], $re8[2], $re8[10], $re8[11]]);
pruefe('auch nach der ganzen Bereinigung', max(array_column(OebbHafas::cleanLine($re8, $re8Halte), 0)), 49.23123);
$kehren = [[46.6340, 9.7470], [46.61, 9.80], [46.625, 9.77], [46.60, 9.81], [46.5890, 9.8390]];
pruefe('Kehren einer Bergstrecke bleiben', OebbHafas::dropWrongSections($kehren, [$kehren[0], $kehren[4]]), $kehren);

// ---------------------------------------------------------------------
echo "\nOrtssuche - DB-Nummern für Halte im Ausland\n";

pruefe('DB-Halt in Österreich mit eigener Nummer erkannt',
    Locations::dbForeignLocalId(['id' => '313363', 'name' => 'Niederau Wildenbach, Wildschönau (A)']), true);
pruefe('deutscher Stadthalt bleibt (gleiche Nummer bei DB und ÖBB)',
    Locations::dbForeignLocalId(['id' => '625213', 'name' => 'Stiglmaierplatz, München']), false);
pruefe('Bahnhof mit EVA-Nummer bleibt', Locations::dbForeignLocalId(['id' => '8100013', 'name' => 'Wörgl Hbf (A)']), false);

// ---------------------------------------------------------------------
echo "\nOpenBoards - Nachfolger der Timetables-API\n";

$ob = DbApi::parseOpenBoard([
    'departures' => [[
        'departureId' => '8000261_D_7', 'cancelled' => false, 'messages' => [7],
        'timeSchedule' => '2026-11-23T19:35:00+01:00', 'time' => '2026-11-23T19:55:00+01:00',
        'platformSchedule' => ['name' => '21'], 'platform' => ['name' => '22'],
        'transport' => ['category' => 'ICE', 'journeyNumber' => 1500],
    ], [
        'departureId' => '8098263_D_1', 'cancelled' => true, 'messages' => [],
        'timeSchedule' => '2026-11-23T19:32:00+01:00',
        'transport' => ['category' => 'S', 'journeyNumber' => 6598, 'line' => ['name' => 'S5']],
    ]],
    'messages' => ['risCauseCodes' => [['messageID' => 7, 'descriptions' => [['text' => 'Verspätete Bereitstellung des Zuges']]]]],
], false);
pruefe('OpenBoards: Nummer, Plan, Ist, Gleis und Grund',
    [$ob[0]['number'], substr($ob[0]['dp']['pt'], 11, 5), substr($ob[0]['dp']['ct'], 11, 5), $ob[0]['dp']['pp'], $ob[0]['dp']['cp'], $ob[0]['dp']['reasons'][0]],
    ['1500', '19:35', '19:55', '21', '22', 'Verspätete Bereitstellung des Zuges']);
pruefe('OpenBoards: Ausfall und Linie der S-Bahn', [$ob[1]['dp']['cancelled'] ?? false, $ob[1]['dp']['line']], [true, 'S5']);

// ---------------------------------------------------------------------
echo "\nPünktlichkeit je Tag - für das Diagramm\n";

$pdir = sys_get_temp_dir() . '/tm-test-punct-' . getmypid();
@mkdir($pdir);
$p = new Punctuality($pdir);
$heute = date('Y-m-d');
$p->record('ICE', '618', 0, $heute . 'T21:00:00+01:00');
$p->record('ICE', '618', 11, $heute . 'T23:50:00+01:00', 'Verspätetes Personal aus vorheriger Fahrt');
$tage = $p->stats('ICE', '618')['days'] ?? [];
pruefe('je Tag zählt der letzte Wert, mit Grund', [count($tage), $tage[0]['v'] ?? null, $tage[0]['r'] ?? null],
    [1, 11, 'Verspätetes Personal aus vorheriger Fahrt']);
pruefe('nur die letzten Tage im Diagramm',
    count(Punctuality::days([['d' => '2026-11-01', 'v' => 3], ['d' => '2026-11-20', 'v' => 5]], 7, '2026-11-23')), 1);

// ---------------------------------------------------------------------
echo "\nSchweiz - geplante Unterbrüche aus SIRI-SX\n";

$sxXml = '<PtSituationElement xmlns="http://www.siri.org.uk/siri"><SituationNumber>ch:1:sstid:1:x</SituationNumber>'
    . '<ValidityPeriod><StartTime>2026-11-29T00:00:00Z</StartTime><EndTime>2026-11-30T04:00:00Z</EndTime></ValidityPeriod>'
    . '<AlertCause>constructionWork</AlertCause><Planned>true</Planned>'
    . '<Affects><StopPlaces>'
    . '<AffectedStopPlace><StopPlaceRef>ch:1:sloid:113</StopPlaceRef><PlaceName>Laufen</PlaceName></AffectedStopPlace>'
    . '<AffectedStopPlace><StopPlaceRef>ch:1:sloid:10</StopPlaceRef><PlaceName>Basel SBB</PlaceName></AffectedStopPlace>'
    . '<AffectedStopPlace><StopPlaceRef>ch:1:sloid:4300</StopPlaceRef><PlaceName>Biel/Bienne</PlaceName></AffectedStopPlace>'
    . '</StopPlaces></Affects>'
    . '<Consequences><Consequence><Affects><Networks><AffectedNetwork><AffectedLine><PublishedLineName>IR56</PublishedLineName></AffectedLine></AffectedNetwork></Networks></Affects></Consequence></Consequences>'
    . '<PublishingActions><PublishingAction><PassengerInformationAction><TextualContent><TextualContentSize>M</TextualContentSize>'
    . '<SummaryContent><SummaryText xml:lang="DE">Unterbruch zwischen Laufen und Basel SBB</SummaryText></SummaryContent>'
    . '</TextualContent></PassengerInformationAction></PublishingAction></PublishingActions></PtSituationElement>';
$sx = SwissSiriSx::situation(simplexml_load_string($sxXml));
pruefe('SIRI-SX: Bahn-Bauarbeit erkannt, Abschnitt aus dem Titel',
    [$sx['lines'] ?? null, $sx['fromName'] ?? null, $sx['toName'] ?? null, $sx['start'] ?? null],
    [['IR56'], 'Laufen', 'Basel SBB', '2026-11-29']);
pruefe('SIRI-SX: Bus-Baustelle fällt weg',
    SwissSiriSx::situation(simplexml_load_string(str_replace('IR56', '144', $sxXml))), null);
pruefe('Haltestellen-Kennung zur Bahnhofsnummer', [SwissSiriSx::uic('ch:1:sloid:7000'), SwissSiriSx::uic('ch:1:sloid:10'), SwissSiriSx::uic('8301003')],
    ['8507000', '8500010', '8301003']);

// ---------------------------------------------------------------------
echo "\nDB-Archiv - Verspätung am Ziel je Tag\n";

$archivTag = ['ICE 690' => [2], 'RB 17178' => [5, 43], 'ICE 618' => ['x']];
pruefe('Archiv: genaue Gattung', DbDelayArchive::lookup($archivTag, 'ICE', '690'), [2]);
pruefe('Archiv: HAFAS-Gattung DRB findet RB', DbDelayArchive::lookup($archivTag, 'DRB', '17178'), [5, 43]);
pruefe('Archiv: fremde Nummer nicht', DbDelayArchive::lookup($archivTag, 'ICE', '17178'), null);
pruefe('Archiv vor eigener Messung, eigener Grund bleibt',
    DbDelayArchive::merge([['d' => '2026-11-22', 'v' => 5, 'r' => 'eigen'], ['d' => '2026-11-20', 'v' => 3]], [['d' => '2026-11-22', 'v' => 2]]),
    [['d' => '2026-11-20', 'v' => 3], ['d' => '2026-11-22', 'v' => 2, 'r' => 'eigen', 'src' => 'db']]);
pruefe('Grund-Code 43 als Text', DbApi::reasonText(43), 'Verspätung eines vorausfahrenden Zuges');

pruefe('Halte-Fach wie im Python-Skript', array_map([DbDelayArchive::class, 'bucket'], ['618', '17178', 'SEV1']), [10, 26, 31]);
$stopHttp = new class extends Http {
    public array $gefragt = [];
    public function getJsonAll(array $urls, array $headers = [], int $parallel = 8, array $daten = []): array
    {
        $out = [];
        foreach ($urls as $k => $u) {
            $this->gefragt[] = $u;
            $json = str_contains($u, '2026-11-21') ? ['ICE 618' => ['8000013' => 9]]
                : (str_contains($u, '2026-11-20') ? ['ICE 618' => []] : null);
            $out[$k] = ['ok' => $json !== null, 'status' => $json ? 200 : 404, 'body' => '', 'error' => null, 'json' => $json];
        }
        return $out;
    }
};
$stopCache = new Cache(sys_get_temp_dir() . '/tm-test-stops-' . getmypid());
$stops = (new DbDelayArchive($stopHttp, $stopCache, ['base' => 'https://x/']))
    ->stopDays([['ICE', '618', '8000013']], 3, '2026-11-22');
pruefe('Verspätung am Umstiegsbahnhof: Wert, pünktlich, fehlender Tag',
    $stops, ['ICE 618' => ['8000013' => [['d' => '2026-11-20', 'v' => 0], ['d' => '2026-11-21', 'v' => 9]]]]);
pruefe('Halte-Fächer aus dem richtigen Ordner', $stopHttp->gefragt[0] ?? '', 'https://x/stops/2026-11-19/10.json');
pruefe('Baustellen: Meldung zu einem Zug ist keine Baustelle',
    [OebbHafas::trainSpecific('DB-Bauarbeiten - Umleitung', 'Dieser Zug wird zwischen Nürnberg Hbf und Linz Hbf umgeleitet.'),
     OebbHafas::trainSpecific('Bauarbeiten - Zugausfall', 'Dieser Zug fällt zwischen Wien Hbf und Nürnberg Hbf aus.'),
     OebbHafas::trainSpecific('Bauarbeiten - Schienenersatzverkehr', 'Wir haben für Sie einen Schienenersatzverkehr eingerichtet.')],
    [true, true, false]);

// Flügelzüge: das Gleis des anderen Zugteils.
$tafelSbg = [
    ['name' => 'RJX 562', 'category' => 'RJX', 'planned' => '2026-12-15T11:53:00+01:00', 'platform' => null],
    ['name' => 'ICE 118', 'category' => 'ICE', 'planned' => '2026-12-15T11:53:00+01:00', 'platform' => '2'],
    ['name' => 'RJX 162', 'category' => 'RJX', 'planned' => '2026-12-15T11:53:00+01:00', 'platform' => '3'],
];
$tafelWien = [
    ['name' => 'REX 3', 'category' => 'REX', 'planned' => '2026-12-16T06:32:00+01:00', 'platform' => '4A-B'],
    ['name' => 'EN 40467', 'category' => 'EN', 'planned' => '2026-12-16T06:32:00+01:00', 'platform' => null],
    ['name' => 'EC 463', 'category' => 'EC', 'planned' => '2026-12-16T06:32:00+01:00', 'platform' => '9'],
];
pruefe('Flügelzug: Gleis des Zugteils gleicher Gattung, sonst des Fernzugs, REX zählt nicht',
    [CoupledPlatforms::pick($tafelSbg, 'RJX 562', strtotime('2026-12-15T11:53:00+01:00')),
     CoupledPlatforms::pick($tafelWien, 'EN 40467', strtotime('2026-12-16T06:32:00+01:00')),
     CoupledPlatforms::pick(array_slice($tafelSbg, 0, 2), 'RJX 562', strtotime('2026-12-15T11:53:00+01:00'))],
    ['3', '9', '2']);
pruefe('Schweizer Ankunftstafel: durchfahrender Zug über die Abfahrt danach',
    SwissOpenData::findNumber([['number' => '000279', 'stop' => ['arrival' => null, 'departure' => '2026-12-15T13:58:00+0100', 'platform' => '4']]],
        'arrival', strtotime('2026-12-15T13:47:00+01:00'), '279')['stop']['platform'] ?? null, '4');

// Österreich: at/<Tag>.json, Schlüssel nur die Nummer - aber nicht für
// einen Zug, den DB oder Schweiz kennen.
$atHttp = new class extends Http {
    public function getJson(string $url, array $headers = []): array
    {
        $tage = [
            'https://x/2026-11-21.json'    => ['RB 5823' => [4]],
            'https://x/at/2026-11-20.json' => ['5823' => [7], '3829' => [2]],
            'https://x/at/2026-11-21.json' => ['5823' => [1], '3829' => ['x']],
        ];
        $j = $tage[$url] ?? null;
        return ['ok' => $j !== null, 'status' => $j ? 200 : 404, 'body' => '', 'error' => null, 'json' => $j === null ? null : ['trains' => $j]];
    }
};
$atArchiv = new DbDelayArchive($atHttp, new Cache(sys_get_temp_dir() . '/tm-test-at-' . getmypid()), ['base' => 'https://x/']);
pruefe('Archiv Österreich: ÖBB-Zug über die Nummer, DB-Zug gleicher Nummer ohne ÖBB-Werte',
    [$atArchiv->daysWithCancellations('REX', '3829', 3, '2026-11-22'), $atArchiv->daysWithCancellations('RB', '5823', 3, '2026-11-22')],
    [[['d' => '2026-11-20', 'v' => 2, 'src' => 'at'], ['d' => '2026-11-21', 'x' => 1, 'src' => 'at']],
     [['d' => '2026-11-21', 'v' => 4, 'src' => 'db']]]);

$gleisHttp = new class extends Http {
    public function getJsonAll(array $urls, array $headers = [], int $parallel = 8, array $daten = []): array
    {
        $out = [];
        foreach ($urls as $k => $u) {
            $json = str_contains($u, 'platforms/2026-11-21/') ? ['ICE 618' => ['8000261' => '16']]
                : (str_contains($u, 'platforms/2026-11-20/') ? ['ICE 618' => ['8000261' => '12'], 'RE 4001' => ['8000261' => '19']] : null);
            $out[$k] = ['ok' => $json !== null, 'status' => $json ? 200 : 404, 'body' => '', 'error' => null, 'json' => $json];
        }
        return $out;
    }
};
$gleisCache = new Cache(sys_get_temp_dir() . '/tm-test-gleise-' . getmypid());
pruefe('Gleis-Rückfall: jüngster Tag gewinnt, ältere füllen Lücken',
    (new DbDelayArchive($gleisHttp, $gleisCache, ['base' => 'https://x/']))->platforms([['ICE', '618'], ['RE', '4001'], ['IC', '1']], '2026-11-22'),
    ['ICE 618' => ['8000261' => '16'], 'RE 4001' => ['8000261' => '19']]);

// ---------------------------------------------------------------------
echo "\nBaureihen im Hintergrund lernen\n";

$fdir = sys_get_temp_dir() . '/tm-test-fleet-' . getmypid();
@mkdir($fdir);
$flotte = new Fleet($fdir);
$flotte->record('ICE', '600', '412', 'ICE 4 (BR 412)'); // frisch: nicht noch einmal fragen
$flotte->flush();
$mittag = (new DateTimeImmutable('2026-12-04 12:00', new DateTimeZone('Europe/Berlin')))->getTimestamp();
$tafel = [
    ['category' => 'ICE', 'number' => '600', 'dp' => ['pt' => '2026-12-04T12:30:00+01:00']],
    ['category' => 'ICE', 'number' => '601', 'dp' => ['pt' => '2026-12-04T12:40:00+01:00']],
    ['category' => 'RE',  'number' => '4001', 'dp' => ['pt' => '2026-12-04T12:41:00+01:00']],
    ['category' => 'IC',  'number' => '2012', 'dp' => ['pt' => '2026-12-04T12:50:00+01:00', 'cancelled' => true]],
];
$gefragt = [];
$lerner = new FleetLearner($fdir, $flotte,
    static fn($eva, $von, $bis) => $tafel,
    static function (array $js, string $tag) use (&$gefragt) {
        foreach ($js as $i => $j) {
            $gefragt[] = $j['legs'][0]['category'] . ' ' . $j['legs'][0]['trainNumber'];
            $js[$i]['legs'][0] += ['series' => '408', 'seriesName' => 'ICE 3neo (BR 408)'];
        }
        return $js;
    });
$erg = $lerner->tick($mittag);
pruefe('Lerner fragt nur unbekannte Fernzüge, nicht ausgefallene', $gefragt, ['ICE 601']);
pruefe('… und merkt sich die Baureihe', [$erg['learned'], (new Fleet($fdir))->lookup('ICE', '601')['series'] ?? null], [1, '408']);
$gefragt = [];
$lerner->tick($mittag + 60);
pruefe('Derselbe Zug am selben Tag nicht noch einmal', $gefragt, []);
pruefe('Nachts ruht der Lerner', $lerner->tick($mittag + 11 * 3600)['skipped'] ?? null, 'nachts');

// Je Tagesart: ICE 594 am Sonntag ICE 1, am Dienstag ICE 4.
$flotte = new Fleet($fdir);
$flotte->record('ICE', '594', '401', 'ICE 1 (BR 401)', '2026-12-13');
$flotte->record('ICE', '594', '412', 'ICE 4 (BR 412)', '2026-12-15');
$flotte->flush();
$f2 = new Fleet($fdir);
pruefe('Flotte je Tagesart: Dienstag ICE 4, Sonntag ICE 1, Samstag (nie gesehen) das Jüngste',
    [$f2->lookup('ICE', '594', '2026-12-22')['series'] ?? null, $f2->lookup('ICE', '594', '2026-12-20')['series'] ?? null,
     $f2->lookup('ICE', '594', '2026-12-19')['series'] ?? null, $f2->lookup('ICE', '594', '2026-12-19')['sameDay'] ?? null],
    ['412', '401', '412', false]);

// ---------------------------------------------------------------------
echo "\nSchweizer Preise (OJP Fare)\n";

$fareAntwort = '<?xml version="1.0" encoding="UTF-8"?><ns2:OJP xmlns="https://www.siri.org.uk/siri" xmlns:ojp="https://www.vdv.de/ojp" xmlns:ns2="http://www.vdv.de/ojp" version="2.0"><ns2:OJPResponse><ns3:ServiceDelivery xmlns:ns3="http://www.siri.org.uk/siri"><ns3:ResponseTimestamp>2026-12-04T11:29:08.933407</ns3:ResponseTimestamp><ns3:ProducerRef>OJP2NOVA</ns3:ProducerRef><ns2:OJPFareDelivery><ns3:ResponseTimestamp>2026-12-04T11:29:08.933407</ns3:ResponseTimestamp><ns3:Status>true</ns3:Status><ns2:FareResult><ns2:Id>ID-54D98F7A-F47C-4E65-A639-1B7E76906972</ns2:Id><ns2:TripFareResult><ns2:FromLegIdRef>1</ns2:FromLegIdRef><ns2:ToLegIdRef>1</ns2:ToLegIdRef><ns2:FareProduct><ns2:FareProductId>84004</ns2:FareProductId><ns2:FareProductName>Sparbillett</ns2:FareProductName><ns2:FareAuthorityRef>ch:1:sboid:101704</ns2:FareAuthorityRef><ns2:FareAuthorityText>Alliance SwissPass</ns2:FareAuthorityText><ns2:Price>33.40</ns2:Price><ns2:NetPrice>30.69</ns2:NetPrice><ns2:Currency>CHF</ns2:Currency><ns2:VatRate>8.1</ns2:VatRate><ns2:FareClass>firstClass</ns2:FareClass><ns2:RequiredCard>HTA</ns2:RequiredCard></ns2:FareProduct></ns2:TripFareResult><ns2:TripFareResult><ns2:FromLegIdRef>1</ns2:FromLegIdRef><ns2:ToLegIdRef>1</ns2:ToLegIdRef><ns2:FareProduct><ns2:FareProductId>84004</ns2:FareProductId><ns2:FareProductName>Sparbillett</ns2:FareProductName><ns2:FareAuthorityRef>ch:1:sboid:101704</ns2:FareAuthorityRef><ns2:FareAuthorityText>Alliance SwissPass</ns2:FareAuthorityText><ns2:Price>20.00</ns2:Price><ns2:NetPrice>18.38</ns2:NetPrice><ns2:Currency>CHF</ns2:Currency><ns2:VatRate>8.1</ns2:VatRate><ns2:FareClass>secondClass </ns2:FareClass><ns2:RequiredCard>HTA</ns2:RequiredCard></ns2:FareProduct></ns2:TripFareResult></ns2:FareResult></ns2:OJPFareDelivery></ns3:ServiceDelivery></ns2:OJPResponse></ns2:OJP>';
pruefe('OJP Fare: je Klasse der Preis, 2. Klasse zuerst, Halbtax erkannt',
    array_map(static fn($f) => [$f['class'], $f['amount'], $f['currency'], $f['card']], SwissFare::parseFares($fareAntwort)),
    [[2, 20.0, 'CHF', 'HTA'], [1, 33.4, 'CHF', 'HTA']]);
$tripAntwort = '<OJP><Trip><Id>a</Id><Leg><TimedLeg><LegBoard><ServiceDeparture><TimetabledTime>2026-12-07T07:32:00Z</TimetabledTime></ServiceDeparture></LegBoard></TimedLeg></Leg></Trip>'
    . '<Trip><Id>b</Id><Leg><TimedLeg><LegBoard><ServiceDeparture><TimetabledTime>2026-12-07T08:02:00Z</TimetabledTime></ServiceDeparture></LegBoard></TimedLeg></Leg></Trip></OJP>';
$gewaehlt = SwissFare::pickTrip($tripAntwort, strtotime('2026-12-07T09:02:00+01:00'));
pruefe('OJP Fare: die Fahrt zur Abfahrt, nicht die frühere', [str_contains($gewaehlt['xml'] ?? '', '<Id>b</Id>'), $gewaehlt['legs'] ?? null], [true, 1]);
pruefe('OJP Fare: ohne Abo ein leeres EntitlementProducts (sonst 500)', str_contains(SwissFare::fareRequest('<Trip/>', false), '<EntitlementProducts/>'), true);

// ---------------------------------------------------------------------
echo "\nWetter (Bright Sky / DWD)\n";

$wxZeit = strtotime('2026-12-05T14:00:00+01:00');
$wx = Weather::parse(
    ['weather' => [['source_id' => 1, 'temperature' => -0.4, 'icon' => 'snow', 'precipitation_probability' => 80, 'wind_gust_speed' => 20.4]],
     'sources' => [['id' => 1, 'station_name' => 'AUGSBURG']]],
    ['alerts' => [
        ['event_code' => 22, 'event_de' => 'FROST', 'headline_de' => 'Amtliche WARNUNG vor FROST', 'severity' => 'minor',
         'onset' => '2026-12-05T10:00:00+00:00', 'expires' => '2026-12-05T20:00:00+00:00'],
        ['event_code' => 71, 'event_de' => 'SCHNEEFALL', 'headline_de' => 'Amtliche WARNUNG vor SCHNEEFALL', 'severity' => 'moderate',
         'onset' => '2026-12-05T12:00:00+00:00', 'expires' => '2026-12-05T18:00:00+00:00'],
        ['event_code' => 52, 'event_de' => 'STURMBÖEN', 'headline_de' => 'Amtliche WARNUNG vor STURMBÖEN', 'severity' => 'moderate',
         'onset' => '2026-12-06T12:00:00+00:00', 'expires' => '2026-12-06T18:00:00+00:00'],
    ]],
    $wxZeit
);
pruefe('Wetter: Temperatur, Station, Regen', [$wx['temperature'], $wx['station'], $wx['precipitationProbability']], [-0.4, 'Augsburg', 80]);
pruefe('Wetter: nur Warnungen zur Reisezeit, Schnee bahnrelevant, Frost nicht',
    array_map(static fn($a) => [$a['event'], $a['rail']], $wx['alerts']), [['FROST', false], ['SCHNEEFALL', true]]);

// ---------------------------------------------------------------------
echo "\nBelgien - iRail (Zuglauf über die Zugnummer, Tafel als Rückfall)\n";

// IC 2815 Blankenberge-Liège, gekürzt auf drei Halte; in Brügge +3/+4 und
// Gleiswechsel auf 6, in Liège +5.
$ic = fixture('irail_vehicle_ic2815.json');
$unterwegs = strtotime('2026-12-05T16:00:00+01:00');
$lauf = BelgiumIrail::parseVehicle($ic, $unterwegs);
pruefe('iRail: Halte mit UIC-Nummer, Name und Lage',
    array_map(static fn($st) => [$st['id'], $st['name'], $st['lat']], $lauf['stops']),
    [['8891405', 'Blankenberge', 51.312432], ['8891009', 'Brugge', 51.197226], ['8841004', 'Liège-Guillemins', 50.62455]]);
pruefe('iRail: Ist-Zeiten aus Plan + Verspätung (Sekunden), keine Ankunft am Start',
    [$lauf['stops'][0]['arrival'], $lauf['stops'][1]['arrivalReal'], $lauf['stops'][1]['departureReal'], $lauf['stops'][2]['arrivalReal']],
    [null, '2026-12-05T15:54:00+01:00', '2026-12-05T15:59:00+01:00', '2026-12-05T18:38:00+01:00']);
pruefe('iRail: Gleiswechsel und Verspätung am nächsten Halt',
    [$lauf['stops'][1]['platform'], $lauf['stops'][1]['platformChanged'], $lauf['delay'], $lauf['hasRealtime'], $lauf['source']],
    ['6', true, 5, true, 'iRail']);
$frueh = $ic;
foreach ($frueh['stops']['stop'] as &$st) {
    $st['departureDelay'] = $st['arrivalDelay'] = '0';
}
unset($st);
$morgens = BelgiumIrail::parseVehicle($frueh, strtotime('2026-12-05T08:00:00+01:00'));
pruefe('iRail: "delay 0" Stunden vor der Abfahrt ist Fahrplan, keine Echtzeit',
    [$morgens['hasRealtime'], $morgens['stops'][1]['departureReal'], $morgens['delay']], [false, null, null]);
pruefe('iRail: Antwort ohne Halte (Fehler) ergibt nichts',
    BelgiumIrail::parseVehicle(['exception' => 'JourneyNotFoundException'], $unterwegs), null);

$bahnhoefe = [
    ['id' => 'BE.NMBS.008814001', 'name' => 'Brussel-Zuid/Bruxelles-Midi', 'lat' => 50.835707, 'lon' => 4.336531],
    ['id' => 'BE.NMBS.008813003', 'name' => 'Brussel-Centraal/Bruxelles-Central', 'lat' => 50.845658, 'lon' => 4.356801],
];
pruefe('Bahnhof über die Lage: HAFAS 8800004 liegt am iRail-Bahnhof 8814001',
    BelgiumIrail::nearestStation($bahnhoefe, 50.835375, 4.335695)['id'] ?? null, 'BE.NMBS.008814001');
pruefe('mehr als einen Kilometer weg: kein Bahnhof', BelgiumIrail::nearestStation($bahnhoefe, 50.9, 4.5), null);

$plan = strtotime('2026-12-05T17:25:00+01:00');
$tafel = [
    ['time' => (string) $plan, 'delay' => '0', 'vehicleinfo' => ['number' => '9364']],
    ['time' => (string) $plan, 'delay' => '420', 'canceled' => '0', 'vehicleinfo' => ['number' => '9459'],
     'platforminfo' => ['name' => '4', 'normal' => '1']],
];
pruefe('Tafel: gleiche Minute, Zugnummer entscheidet (Eurostar)',
    BelgiumIrail::findOnBoard($tafel, $plan, '9459')['delay'] ?? null, '420');
pruefe('Tafel: andere Minute, kein Treffer', BelgiumIrail::findOnBoard($tafel, $plan + 300, '9459'), null);
$kurz = BelgiumIrail::fromBoards($tafel[1], null, $bahnhoefe[0], $bahnhoefe[1], $plan);
pruefe('Tafel: Einstieg mit +7, Ausstieg unbekannt',
    [$kurz['hasRealtime'], $kurz['delay'], $kurz['stops'][0]['departureReal'], $kurz['stops'][0]['platform'], $kurz['stops'][1]['arrivalReal']],
    [true, 7, '2026-12-05T17:32:00+01:00', '4', null]);

// ---------------------------------------------------------------------
echo "\nFrankreich - GTFS-RT der SNCF (Protobuf, Zugnummer aus der Fahrtkennung)\n";

// Ein kleiner Protobuf-Schreiber, nur für diesen Test: so steht der Feed
// lesbar hier, statt als 700 kB Binärdatei unter fixtures.
$pbVar = static function (int $v): string {
    $o = '';
    do {
        $c = $v & 0x7f;
        $v = ($v >> 7) & (PHP_INT_MAX >> 6);
        $o .= chr($v !== 0 ? $c | 0x80 : $c);
    } while ($v !== 0);
    return $o;
};
$pbInt = static fn(int $f, int $v): string => $pbVar($f << 3) . $pbVar($v);
$pbMsg = static fn(int $f, string $b): string => $pbVar(($f << 3) | 2) . $pbVar(strlen($b)) . $b;
$ereignis = static fn(int $delay, int $t): string => $pbInt(1, $delay) . $pbInt(2, $t);
$halt = static fn(string $id, ?array $an, ?array $ab, bool $faellt = false): string =>
    ($an !== null ? $pbMsg(2, $ereignis(...$an)) : '') . ($ab !== null ? $pbMsg(3, $ereignis(...$ab)) : '')
    . $pbMsg(4, $id) . ($faellt ? $pbInt(5, 1) : '');
$t0 = strtotime('2026-12-05T16:16:00+01:00');
$feed = $pbMsg(1, $pbMsg(1, '2.0'))
    // OUIGO 7693 Paris Est - Strasbourg, ab Metz +10, Saverne entfällt
    . $pbMsg(2, $pbMsg(1, 'e1') . $pbMsg(3,
        $pbMsg(1, $pbMsg(1, 'OCESN7693F1187_F:OGO:FR:Line::X::87113001:87212027:3:1900:20261212') . $pbMsg(3, '20261205'))
        . $pbMsg(2, $halt('StopPoint:OCEOUIGO-87113001', null, [0, $t0]))
        . $pbMsg(2, $halt('StopPoint:OCEOUIGO-87192039', [300, $t0 + 85 * 60 + 300], [600, $t0 + 112 * 60 + 600]))
        . $pbMsg(2, $halt('StopPoint:OCEOUIGO-87212035', [600, $t0 + 150 * 60 + 600], null, true))
        . $pbMsg(2, $halt('StopPoint:OCEOUIGO-87212027', [-60, $t0 + 164 * 60 - 60], null))))
    // TER 96223, ganz ausgefallen
    . $pbMsg(2, $pbMsg(1, 'e2') . $pbMsg(3,
        $pbMsg(1, $pbMsg(1, 'OCESA96223F5111_F:TER:FR:Line::Y') . $pbInt(4, 3))
        . $pbMsg(2, $halt('StopPoint:OCETrain TER-87212027', null, [0, $t0]))));
$index = FranceSncf::parseFeed($feed);
pruefe('SNCF: Zugnummer aus der Fahrtkennung (OCESN.., OCESA..)', array_map('strval', array_keys($index)), ['7693', '96223']);
$ouigo = FranceSncf::toRun($index['7693'][0], $t0 + 100 * 60);
pruefe('SNCF: UIC siebenstellig, Planzeit = Ist-Zeit minus Verspätung',
    [$ouigo['stops'][1]['id'], $ouigo['stops'][1]['arrival'], $ouigo['stops'][1]['arrivalReal'], $ouigo['stops'][1]['departureReal']],
    ['8719203', '2026-12-05T17:41:00+01:00', '2026-12-05T17:46:00+01:00', '2026-12-05T18:18:00+01:00']);
pruefe('SNCF: Abfahrtsverspätung zählt am Halt, Halt entfällt, zu früh ist negativ',
    [$ouigo['stops'][1]['delay'], $ouigo['stops'][2]['cancelled'], $ouigo['stops'][3]['delay'], $ouigo['delay']],
    [10, true, -1, 10]);
pruefe('SNCF: ganze Fahrt ausgefallen', FranceSncf::toRun($index['96223'][0], $t0)['cancelled'], true);
pruefe('SNCF: Fahrt über Nummer und Planabfahrt, auch mit Nachbarnummer (7692)',
    [FranceSncf::pick($index, '7693', $t0) !== null, FranceSncf::pick($index, '7692', $t0 + 112 * 60) !== null,
     FranceSncf::pick($index, '7693', $t0 + 600), FranceSncf::pick($index, '7695', $t0)],
    [true, true, null, null]);
pruefe('Live-Karte: Verspätung nur für die Fahrt, die gerade läuft',
    [FranceSncf::activeDelay($index, '7693', $t0 + 100 * 60), FranceSncf::activeDelay($index, '7693', $t0 + 600 * 60),
     FranceSncf::activeDelay($index, '96223', $t0), FranceSncf::activeDelay($index, '1234', $t0)],
    [10, null, null, null]);
pruefe('Live-Karte: Starttag aus der jid, belgischer Lauf, grobe Ländergrenzen',
    [LiveDelays::startDay('2|#VN#1#ST#1796294320#PI#0#ZI#910705#TA#0#DA#51226#1S#8800020#1T#2232#'),
     LiveDelays::startDay('2|#VN#1#DA#151226#1S#8000105#'), LiveDelays::startDay('mvgplan:U6'),
     LiveDelays::belgianRun('#1S#8000105#1T#2014#LS#8800004#LT#2335#'), LiveDelays::belgianRun('#1S#8000105#LS#8000261#'),
     LiveDelays::inFrance(48.88, 2.36), LiveDelays::inFrance(52.37, 4.9), LiveDelays::inBelgium(50.84, 4.34)],
    ['051226', '151226', null, true, false, true, false, true]);
pruefe('SNCF: kaputter Feed wirft, statt Unsinn zu liefern',
    (static function () { try { FranceSncf::parseFeed("\x12\x7f"); return 'kein Fehler'; } catch (RuntimeException) { return 'Fehler'; } })(),
    'Fehler');

// ---------------------------------------------------------------------
echo "\nNiederlande - NS (Zuglauf über die Zugnummer, GPS-Position)\n";

// ICE 124 Frankfurt-Amsterdam, aufgezeichnet 2026-12-05, gekürzt: NS kennt
// die deutschen Halte, Ist-Zeiten aber nur an den eigenen. Dazu eine
// Durchfahrt (Driebergen), die wegfallen muss.
$ice = fixture('ns_journey_ice124.json');
foreach ($ice['payload']['stops'] as &$st) {
    if ($st['stop']['name'] === 'Utrecht Centraal') {
        $st['departures'][0]['actualTrack'] = '11';   // Gleiswechsel 7 -> 11
    }
}
unset($st);
$nsLauf = NetherlandsNs::parseJourney($ice['payload'], strtotime('2026-12-05T16:50:00+01:00'));
pruefe('NS: Durchfahrten fallen weg, UIC-Nummern wie bei HAFAS',
    array_column($nsLauf['stops'], 'id'), ['8010263', '8400071', '8400621', '8400058']);
pruefe('NS: Ist-Zeit auf die Sekunde, Verspätung am nächsten Halt',
    [$nsLauf['stops'][1]['departureReal'], $nsLauf['stops'][2]['arrivalReal'], $nsLauf['delay'], $nsLauf['hasRealtime']],
    ['2026-12-05T16:35:05+01:00', '2026-12-05T17:04:10+01:00', 4, true]);
pruefe('NS: Gleiswechsel erkannt, deutscher Halt ohne Ist-Zeit und Gleis',
    [$nsLauf['stops'][2]['platform'], $nsLauf['stops'][2]['platformChanged'], $nsLauf['stops'][0]['departureReal'], $nsLauf['stops'][0]['platform']],
    ['11', true, null, null]);
pruefe('NS: Lauf vom Vortag wird verworfen, ICE aus Frankfurt (Start unbekannt) passt',
    [NetherlandsNs::sameRun($nsLauf['stops'], strtotime('2026-12-05T14:50:00+01:00')),
     NetherlandsNs::sameRun($nsLauf['stops'], strtotime('2026-12-06T14:50:00+01:00')),
     NetherlandsNs::sameRun([['departure' => '2026-12-04T23:19:00+01:00']], strtotime('2026-12-05T23:19:00+01:00'))],
    [true, false, false]);
pruefe('NS: Lauf passt nur zur eigenen Planabfahrt',
    [NetherlandsNs::matches($nsLauf['stops'], strtotime('2026-12-05T16:28:00+01:00')),
     NetherlandsNs::matches($nsLauf['stops'], strtotime('2026-12-06T16:28:00+01:00'))], [true, false]);
$ausfall = $ice['payload'];
$ausfall['stops'][2]['arrivals'][0]['cancelled'] = true;
$ausfall['stops'][2]['departures'][0]['cancelled'] = true;
pruefe('NS: Halt fällt aus, wenn Ankunft und Abfahrt ausfallen',
    array_column(NetherlandsNs::parseJourney($ausfall, 0)['stops'], 'cancelled'), [false, false, true, false]);
$gps = NetherlandsNs::parsePositions(['payload' => ['treinen' => [
    ['treinNummer' => 654, 'lat' => 52.088787, 'lng' => 5.111085, 'snelheid' => 97.6, 'richting' => 149.9, 'horizontaleNauwkeurigheid' => 194.4],
    ['treinNummer' => 655],
]]], strtotime('2026-12-05T16:00:00+01:00'));
pruefe('NS: GPS-Position je Zugnummer, unvollständige fallen weg',
    [array_map('strval', array_keys($gps)), $gps[654]['lat'], $gps[654]['speed'], $gps[654]['heading']],
    [['654'], 52.088787, 98, 150]);

// Großbritannien: Darwin-Tafel mit Folgehalten (gekürzt aus einer echten
// Antwort ab London Kings Cross). Zeiten britisch, im Dezember = UTC.
$gbTafel = ['trainServices' => [
    ['std' => '16:48', 'etd' => 'Cancelled', 'isCancelled' => true, 'operator' => 'Great Northern',
     'cancelReason' => 'This service has been cancelled because of a shortage of train crew',
     'destination' => [['locationName' => 'Cambridge', 'crs' => 'CBG']],
     'subsequentCallingPoints' => [['callingPoint' => [
         ['locationName' => 'Cambridge', 'crs' => 'CBG', 'st' => '17:43', 'et' => 'Cancelled', 'isCancelled' => true]]]]],
    ['std' => '16:54', 'etd' => 'On time', 'platform' => '9', 'operator' => 'Great Northern',
     'destination' => [['locationName' => 'Cambridge', 'crs' => 'CBG']],
     'subsequentCallingPoints' => [['callingPoint' => [
         ['locationName' => 'Hitchin', 'crs' => 'HIT', 'st' => '17:23', 'at' => '17:30', 'delayReason' => 'This service has been delayed by a speed restriction'],
         ['locationName' => 'Royston', 'crs' => 'RYS', 'st' => '17:42', 'et' => '17:48'],
         ['locationName' => 'Cambridge', 'crs' => 'CBG', 'st' => '18:06', 'et' => '18:09'],
         ['locationName' => 'Cambridge North', 'crs' => 'CMB', 'st' => '18:12', 'et' => 'Delayed']]]]],
]];
$kgx = GreatBritainDarwin::nearestStation(51.531273, -0.123233);
$cbg = GreatBritainDarwin::nearestStation(52.194076, 0.137499);
pruefe('GB: HAFAS-Lage wird zum CRS-Code; St Pancras hat zwei, Kings Cross daneben nur einen',
    [$kgx[0] ?? null, $cbg[0] ?? null, array_column(GreatBritainDarwin::nearbyStations(51.531832, -0.126748), 0),
     array_column(GreatBritainDarwin::nearbyStations(51.531273, -0.123233), 0), GreatBritainDarwin::nearestStation(51.7, -1.0)],
    ['KGX', 'CBG', ['SPL', 'STP'], ['KGX'], null]);
$gbLauf = GreatBritainDarwin::parseBoard($gbTafel, $kgx, $cbg, strtotime('2026-12-09T16:54:00Z'), strtotime('2026-12-09T17:35:00Z'));
pruefe('GB: Zug über die Planabfahrt, Halte bis zum Ausstieg, Gleis am Einstieg',
    [array_column($gbLauf['stops'], 'id'), $gbLauf['stops'][0]['platform'], $gbLauf['stops'][0]['delay'], $gbLauf['realtimeSource']],
    [['KGX', 'HIT', 'RYS', 'CBG'], '9', 0, 'National Rail']);
pruefe('GB: Ist- und erwartete Zeit, Verspätung am nächsten Halt, Ausstieg ohne Abfahrt',
    [$gbLauf['stops'][1]['arrivalReal'], $gbLauf['stops'][2]['departureReal'], $gbLauf['stops'][3]['departure'], $gbLauf['delay'], $gbLauf['messages']],
    ['2026-12-09T17:30:00+00:00', '2026-12-09T17:48:00+00:00', null, 6, [['text' => 'This service has been delayed by a speed restriction']]]);
$gbAus = GreatBritainDarwin::parseBoard($gbTafel, $kgx, $cbg, strtotime('2026-12-09T16:48:00Z'), strtotime('2026-12-09T17:00:00Z'));
pruefe('GB: Ausfall mit Grund',
    [$gbAus['cancelled'], $gbAus['stops'][1]['cancelled'], $gbAus['messages']],
    [true, true, [['text' => 'This service has been cancelled because of a shortage of train crew']]]);
pruefe('GB: eine Minute daneben (Zwischenhalt anders gerundet) passt noch, Planzeit von Darwin',
    GreatBritainDarwin::parseBoard($gbTafel, $kgx, $cbg, strtotime('2026-12-09T16:53:00Z'), 0)['stops'][0]['departure'] ?? null,
    '2026-12-09T16:54:00+00:00');
pruefe('GB: fremde Planabfahrt oder Ziel nicht angefahren: kein Treffer',
    [GreatBritainDarwin::parseBoard($gbTafel, $kgx, $cbg, strtotime('2026-12-09T17:00:00Z'), 0),
     GreatBritainDarwin::parseBoard($gbTafel, $kgx, GreatBritainDarwin::nearestStation(51.901648, -0.207058), strtotime('2026-12-09T16:54:00Z'), 0)],
    [null, null]);
$spaet = ['trainServices' => [['std' => '23:50', 'etd' => '00:05', 'subsequentCallingPoints' => [['callingPoint' => [
    ['locationName' => 'Cambridge', 'crs' => 'CBG', 'st' => '00:40', 'et' => '00:52']]]]]]];
$spaetLauf = GreatBritainDarwin::parseBoard($spaet, $kgx, $cbg, strtotime('2026-12-09T23:50:00Z'), 0);
pruefe('GB: über Mitternacht zählt der nächste Tag',
    [$spaetLauf['stops'][0]['delay'], $spaetLauf['stops'][1]['arrival'], $spaetLauf['stops'][1]['arrivalReal']],
    [15, '2026-12-10T00:40:00+00:00', '2026-12-10T00:52:00+00:00']);
// Tafel mit Ankunft (oder Zugdetails, gleich gebaut): Halte davor, über
// Mitternacht zurück; Zugdetails haben atd statt etd und kein Ziel-Feld.
$hit = GreatBritainDarwin::nearestStation(51.953102, -0.263087);
$mitDavor = ['serviceID' => 'X1', 'std' => '00:10', 'atd' => '00:18', 'platform' => '2', 'operator' => 'Thameslink',
    'previousCallingPoints' => [['callingPoint' => [
        ['locationName' => 'Brighton', 'crs' => 'BTN', 'st' => '23:14', 'at' => 'On time'],
        ['locationName' => 'Stevenage', 'crs' => 'SVG', 'st' => '00:05', 'at' => '00:13', 'delayReason' => 'This service has been delayed by a fault on this train'],
    ]]],
    'subsequentCallingPoints' => [['callingPoint' => [
        ['locationName' => 'Cambridge', 'crs' => 'CBG', 'st' => '00:45', 'et' => '00:57'],
    ]]]];
$dLauf = GreatBritainDarwin::parseService($mitDavor, $hit, $cbg, strtotime('2026-12-10T00:10:00Z'), strtotime('2026-12-10T00:20:00Z'));
pruefe('GB: Halte vor dem Einstieg über Mitternacht zurück, Start ohne Ankunft, Ist-Abfahrt am Einstieg',
    [array_column($dLauf['stops'], 'id'), $dLauf['stops'][0]['departure'], $dLauf['stops'][0]['arrival'],
     $dLauf['stops'][1]['arrivalReal'], $dLauf['stops'][2]['departureReal'], $dLauf['stops'][2]['platform'], $dLauf['name']],
    [['BTN', 'SVG', 'HIT', 'CBG'], '2026-12-09T23:14:00+00:00', null,
     '2026-12-10T00:13:00+00:00', '2026-12-10T00:18:00+00:00', '2', 'Thameslink nach Cambridge']);
pruefe('GB: Grund eines Halts davor kommt zu den Meldungen, Ausstieg fehlt: nichts',
    [$dLauf['messages'], GreatBritainDarwin::parseService($mitDavor, $hit, $kgx, strtotime('2026-12-10T00:10:00Z'), 0)],
    [[['text' => 'This service has been delayed by a fault on this train']], null]);
// Britische Preise aus einem kleinen Auszug, wie ihn import_gb_fares.php schreibt:
// Kings Cross (6121) gehört zu London Terminals (1072); ein Preis gilt nur
// über Greater Anglia, einer über beliebige Route.
$gfDir = sys_get_temp_dir() . '/tm-gbf-' . getmypid();
@mkdir($gfDir);
file_put_contents("$gfDir/_stations.json", json_encode(['KGX' => ['6121', '1072'], 'CBG' => ['7022'], 'EUS' => ['1444', '1072']]));
file_put_contents("$gfDir/_meta.json", json_encode(['generated' => '2026-12-09T20:00:00+01:00',
    'tickets' => [['name' => 'Off-Peak Day Single', 'class' => 2, 'return' => false], ['name' => 'Anytime Day Single', 'class' => 2, 'return' => false]],
    'routes' => ['00020' => 'Greater Ang Only']]));
file_put_contents("$gfDir/1072.json", json_encode(['7022' => [[0, 2740, '00020'], [1, 2940, '00020', 3190]]]));
file_put_contents("$gfDir/6121.json", json_encode(['7022' => [[1, 3300]]]));
$gf = new GbFares($gfDir);
$kc = $gf->prices('KGX', 'CBG');
pruefe('GB-Preise: Gruppe London Terminals zählt, günstigster je Fahrkarte, Route und freie Route daneben',
    array_map(fn($f) => [$f['name'], $f['amount'], $f['route'], $f['anyPermitted']], $kc),
    [['Off-Peak Day Single', 27.4, 'Greater Ang Only', null], ['Anytime Day Single', 29.4, 'Greater Ang Only', 31.9]]);
pruefe('GB-Preise: unbekannter Bahnhof oder gleicher Bahnhof: nichts, Stand der Daten',
    [$gf->prices('KGX', 'XXX'), $gf->prices('KGX', 'KGX'), $gf->generated(), (new GbFares($gfDir . '/fehlt'))->isAvailable()],
    [[], [], '2026-12-09T20:00:00+01:00', false]);
array_map('unlink', glob("$gfDir/*.json"));
@rmdir($gfDir);

$gbOhne = new GreatBritainDarwin(new Http(5), ['api_key' => '']);
pruefe('GB: ohne Schlüssel nicht eingerichtet', $gbOhne->isConfigured(), false);

// Live-Karte: GPS ersetzt den Fahrplanpunkt (nur in der Nähe), Verspätung
// aus dem Zuglauf - hier aus einem vorbefüllten Cache, ohne Netz.
$nsDir = sys_get_temp_dir() . '/tm-ns-' . getmypid();
@mkdir($nsDir);
$nsCache = new Cache($nsDir);
$nsCache->set('ns:positions', [
    '654' => ['lat' => 52.0888, 'lon' => 5.1111, 'time' => 'x'],
    '2183' => ['lat' => 52.70, 'lon' => 4.80, 'time' => 'x'],
]);
$jid654 = '2|#VN#1#DA#61226#1S#8400387#1T#1446#LS#8400282#LT#1720#';
$nsCache->set('ns:live:654:' . LiveDelays::startTime($jid654), ['delay' => 3]);
$nsCache->set('ns:live:2183:2026-12-05T23:50:00+01:00', ['delay' => null]);   // kein Netz im Test
$karte = (new LiveDelays(['providers' => ['ns' => ['api_key' => 'x']]], $nsCache))->fill([
    ['name' => 'IC 654', 'trainNumber' => '654', 'lat' => 52.10, 'lon' => 5.15, 'delay' => null, 'jid' => $jid654],
    ['name' => 'IC 2183', 'trainNumber' => '2183', 'lat' => 52.30, 'lon' => 4.70, 'delay' => null,
     'jid' => '2|#VN#1#DA#51226#1S#8400058#1T#2350#LS#8400282#'],
], strtotime('2026-12-06T16:00:00+01:00'));
pruefe('Live-Karte NL: GPS nah dran übernommen, 30 km weg nicht; Verspätung der NS',
    [$karte[0]['lat'], $karte[0]['gps'] ?? false, $karte[0]['delay'], $karte[0]['delaySource'] ?? null, $karte[1]['lat'], $karte[1]['gps'] ?? false],
    [52.0888, true, 3, 'NS', 52.30, false]);
pruefe('Live-Karte NL: Abfahrt am Start aus der jid (Betriebstag von gestern)',
    [LiveDelays::startTime('2|#VN#1#DA#51226#1S#8400058#1T#2350#LS#8400282#'), LiveDelays::startTime('#DA#51226#1S#8400058#'),
     LiveDelays::dutchRun('#1S#8400058#1T#2350#'), LiveDelays::dutchRun('#1S#8000105#LS#8000261#'), LiveDelays::inNetherlands(52.09, 5.11)],
    ['2026-12-05T23:50:00+01:00', null, true, false, true]);
array_map('unlink', glob("$nsDir/*") ?: []);
@rmdir($nsDir);

// ---------------------------------------------------------------------
echo "\nDELFI (Wegenetz der Bahnhöfe, Gleise je Zug)\n";

$delfiDir = sys_get_temp_dir() . '/tm-delfi-' . getmypid();
@mkdir("$delfiDir/walks", 0777, true);
@mkdir("$delfiDir/platforms", 0777, true);
file_put_contents("$delfiDir/walks/index.json", json_encode(['de_09162_100' => [48.14081, 11.55987, 'München Hbf']]));
file_put_contents("$delfiDir/walks/de_09162_100.json", json_encode(['name' => 'München Hbf', 't' => ['12' => ['26' => 264]]]));
file_put_contents("$delfiDir/platforms/" . (9590 % DelfiData::BUCKETS) . '.json', json_encode(['9590' => [[481408, 115599, '3'], [484000, 110000, '7']]]));
DelfiData::reset();
$delfi = new DelfiData($delfiDir);
pruefe('DELFI: Gleis 12 A-C -> 26 am Hbf, 300 m daneben', $delfi->walk(48.1430, 11.5620, '12 A-C', '26')['seconds'] ?? null, 264);
pruefe('DELFI: anderer Bahnhof, unbekanntes Paar: nichts',
    [$delfi->walk(48.40, 11.00, '12', '26'), $delfi->walk(48.1408, 11.5599, '26', '12'), $delfi->walk(48.1408, 11.5599, '5', '5')], [null, null, null]);
pruefe('DELFI: Gleis je Zug am nächsten Halt, führende Nullen egal',
    [$delfi->platform('09590', 48.1409, 11.5600), $delfi->platform('9590', 48.30, 11.30), $delfi->platform('ICE', 48.14, 11.56)], ['3', null, null]);
array_map('unlink', glob("$delfiDir/*/*.json"));
DelfiData::reset();

// ---------------------------------------------------------------------
echo "\nGTFS-RT (Schweiz, Deutschland)\n";

// Ein kleiner Protobuf-Schreiber für den Test: Feld, Typ, Wert.
// Negative Zahlen als 64-Bit-Zweierkomplement (zehn Bytes), wie in GTFS-RT.
$pbV = static function (int $v): string { $o = ''; do { $b = $v & 0x7f; $v = ($v >> 7) & 0x01FFFFFFFFFFFFFF; $o .= chr($v ? $b | 0x80 : $b); } while ($v); return $o; };
$pbI = static fn(int $f, int $v): string => $pbV($f << 3) . $pbV($v);
$pbS = static fn(int $f, string $s): string => $pbV(($f << 3) | 2) . $pbV(strlen($s)) . $s;
$halt = static fn(int $seq, ?int $arr, ?int $dep, string $id) => $pbS(2, $pbI(1, $seq)
    . ($arr === null ? '' : $pbS(2, $pbI(1, $arr))) . ($dep === null ? '' : $pbS(3, $pbI(1, $dep))) . $pbS(4, $id));
$fahrt = static fn(string $trip, string $start, string $extra, string $halte, string $route = '') =>
    $pbS(2, $pbS(1, $trip) . $pbS(3, $pbS(1, $pbS(1, $trip) . $pbS(2, $start) . $pbS(3, '20261214') . $pbS(5, $route) . $pbS(8, $extra)) . $halte));
$feed = $pbS(1, $pbS(1, '2.0'))
    // S 11 Aarau 15:16 -> Winterthur: unterwegs, Halt 1 fehlt schon
    . $fahrt('.ojp-1', '15:16:00', 'ch:1:sjyid:100001:18165-001',
        $halt(4, 120, 180, 'ch:1:sloid:3000:1:1') . $halt(6, -60, null, 'ch:1:sloid:3016:1:1') . $halt(9, 240, null, 'ch:1:sloid:3100:1:1'))
    // IR noch nicht los: Halt 1 da
    . $fahrt('.ojp-2', '16:02:00', 'ch:1:sjyid:100001:2076-001', $halt(1, null, 300, 'ch:1:sloid:207:2:3') . $halt(2, 300, 300, 'ch:1:sloid:3000:1:1'));
$chIx = SwissGtfsRt::buildIndex($feed);
pruefe('GTFS-RT Schweiz: Schlüssel über letzten Halt, ersten nur vor der Abfahrt',
    array_keys($chIx), ['F', 'Z8503100|1516', 'S8500207|1602', 'Z8503000|1602']);
$chF = $chIx['F'][$chIx['Z8503100|1516']];
pruefe('GTFS-RT: Verspätung gilt ab ihrem Halt weiter; vor der ersten Meldung zählt die erste',
    [GtfsRt::delayAt($chF[1], 2.0), GtfsRt::delayAt($chF[1], 5.0),
     GtfsRt::delayAt($chF[1], 7.5), GtfsRt::delayAt([], 3.0)],
    [3, 3, -1, null]);
pruefe('GTFS-RT: Position aus Plan-Start und -Ziel, über Mitternacht',
    [GtfsRt::position(900, 1000, 950, 1, 9), GtfsRt::position(1430, 20, 5, 1, 11), GtfsRt::position(900, 1000, 800, 1, 9)],
    [5.0, 6.0, 1.0]);
$jidS11 = '2|#VN#1#DA#141226#1S#8502113#1T#1516#LS#8503100#LT#1606#PU#81#ZB#S 11#FR#8502113#FT#1516#TO#8503100#TT#1606#';
pruefe('GTFS-RT Schweiz: S 11 auf der Karte ohne Zugnummer, über Ziel und Startzeit',
    [SwissGtfsRt::liveDelay($chIx, $jidS11, strtotime('2026-12-14T15:51:00+01:00')),
     SwissGtfsRt::liveDelay($chIx, str_replace('#1T#1516#', '#1T#1517#', $jidS11), time()),
     SwissGtfsRt::uic('ch:1:sloid:7000:4:8'), SwissGtfsRt::uic('8503000:0:7'), SwissGtfsRt::uic('de:08111:6115')],
    [-1, null, '8507000', '8503000', null]);
// 23:05 nach Bülach: S 36 aus Waldshut (deutscher Halt) und S 41 aus Winterthur.
$buelach = SwissGtfsRt::buildIndex($pbS(1, $pbS(1, '2.0'))
    . $fahrt('.ojp-3', '23:05:00', 'ch:1:sjyid:100046:23995-001', $halt(1, null, 240, '8014474_gen:missingSLOID_pf:5') . $halt(12, 240, null, 'ch:1:sloid:3400:3:6'), '91-36-j27-1')
    . $fahrt('.ojp-4', '23:05:00', 'ch:1:sjyid:100046:19888-001', $halt(1, null, 0, 'ch:1:sloid:6000:5:9') . $halt(6, 0, null, 'ch:1:sloid:3400:2:4'), '91-41-j27-1')
    . $fahrt('.ojp-5', '23:07:00', 'ch:1:sjyid:100001:1993-001', $halt(3, null, 600, 'ch:1:sloid:2100:1:1') . $halt(8, 600, null, 'ch:1:sloid:3000:7:13'), '91-36-A-j27-1'));
$jidS36 = '2|#VN#1#DA#221226#1S#8006167#1T#2305#LS#8503400#LT#2353#PU#81#CA#s#ZE#36#ZB#S 36    #FR#8006167#FT#2305#TO#8503400#TT#2353#';
$um = strtotime('2026-12-22T23:20:00+01:00');
pruefe('GTFS-RT Schweiz: S 36 aus Waldshut über Ziel, Zeit und Linie; S 41 nicht verwechselt; S 6 gibt es dort nicht; IR über die Nummer',
    [SwissGtfsRt::liveDelay($buelach, $jidS36, $um),
     SwissGtfsRt::liveDelay($buelach, str_replace(['8006167', '#ZE#36#'], ['8506000', '#ZE#41#'], $jidS36), $um),
     SwissGtfsRt::liveDelay($buelach, str_replace('#ZE#36#', '#ZE#6#', $jidS36), $um),
     SwissGtfsRt::liveDelay($buelach, '2|#1S#8500010#1T#2307#LS#8503000#LT#10024#CA#IR#ZE#1993#ZB#IR 1993 #FR#8500010#FT#2307#TO#8503000#TT#10024#', $um)],
    [4, 0, null, 10]);
$jidIr = '2|#1S#8500010#1T#2043#LS#8503000#LT#2152#CA#IR#ZE#2287#';
pruefe('Schweizer Linien: IR 2287 ist der IR 37, IC 837 der IC 8, IC 187 bleibt; außerhalb der Schweiz nichts',
    [SwissLines::of('IR', '2287', $jidIr), SwissLines::of('IC', '837', $jidIr), SwissLines::of('IC', '187', $jidIr),
     SwissLines::of('IR', '2287', '2|#1S#5300010#LS#5400010#'), in_array('2287', SwissLines::numbers('IR', '37'), true)],
    ['37', '8', '', '', true]);
$ir37 = [['category' => 'IR', 'line' => '37', 'trainNumber' => '2287', 'name' => 'IR 2287', 'departure' => 'a'],
    ['category' => 'IR', 'line' => '13', 'trainNumber' => '2237', 'name' => 'IR 2237', 'departure' => 'b']];
pruefe('Zugsuche: "IR 37", "IR 2287" und "2287" finden den Zug',
    array_map(static fn(string $q) => array_column(OebbHafas::exactTrains($ir37, $q), 'trainNumber'), ['IR 37', 'IR 2287', '2287']),
    [['2287'], ['2287'], ['2287']]);

// Niederlande (OVapi): Zugnummer in der Erweiterung 1003, ohne stop_sequence.
$ovHalt = static fn(?int $arr, ?int $dep, bool $durch = false) => $pbS(2,
    ($arr === null ? '' : $pbS(2, $pbI(1, $arr))) . ($dep === null ? '' : $pbS(3, $pbI(1, $dep))) . $pbS(4, '1') . ($durch ? $pbI(5, 1) : ''));
$ovFahrt = static fn(string $rtid, string $datum, string $halte) =>
    $pbS(2, $pbS(1, 'x') . $pbS(3, $pbS(1, $pbS(1, 'x') . $pbS(2, '18:00:00') . $pbS(3, $datum) . $pbS(1003, $pbS(1, $rtid))) . $halte));
$nlIx = NetherlandsGtfsRt::buildIndex($pbS(1, $pbS(1, '2.0'))
    . $ovFahrt('IFF:IC:3256', '20261215', $ovHalt(null, 60) . $ovHalt(null, null, true) . $ovHalt(420, 480) . $ovHalt(600, null))
    . $ovFahrt('Bus 12', '20261215', $ovHalt(null, 60)));
$jidIc = '2|#VN#1#DA#151226#1S#8400621#1T#1800#LS#8400058#LT#1840#FR#8400621#FT#1800#TO#8400058#TT#1840#';
pruefe('GTFS-RT Niederlande: Zugnummer und Tag als Schlüssel, Halte durchnummeriert',
    [array_keys($nlIx), array_column($nlIx['3256|20261215'][1], 0)], [['3256|20261215'], [1, 2, 3, 4]]);
pruefe('GTFS-RT Niederlande: Verspätung unterwegs, anderer Tag: nichts',
    [NetherlandsGtfsRt::liveDelay($nlIx, '3256', $jidIc, strtotime('2026-12-15T18:25:00+01:00')),
     NetherlandsGtfsRt::liveDelay($nlIx, '3256', $jidIc, strtotime('2026-12-15T18:35:00+01:00')),
     NetherlandsGtfsRt::liveDelay($nlIx, '3256', str_replace('#DA#151226#', '#DA#161226#', $jidIc), time())],
    [1, 8, null]);

// Deutschland: Fahrplan von gtfs.de als ZIP -> Verzeichnis.
$zipDatei = sys_get_temp_dir() . '/tm-gtfsde-' . getmypid() . '.zip';
$zipA = new ZipArchive();
$zipA->open($zipDatei, ZipArchive::CREATE | ZipArchive::OVERWRITE);
$zipA->addFromString('routes.txt', "\xEF\xBB\xBFroute_long_name,route_short_name,agency_id,route_type,route_id\n,S7,1,2,r1\n\"Ring, Berlin\",S41,1,2,r2\n,RE 9,1,2,r3\n");
$zipA->addFromString('trips.txt', "route_id,service_id,trip_id\nr1,a,vo93\nr1,b,vo94\nr2,a,ring1\nr2,a,ring2\nr3,a,re9\n");
$zipA->addFromString('stop_times.txt', "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type\n"
    . "vo93,15:31:00,15:31:00,x,0,,\nvo93,16:10:00,16:11:00,y,14,,\nvo93,16:42:00,16:42:00,z,28,,\n"
    . "vo94,15:31:00,15:31:00,x,0,,\nvo94,16:42:00,16:42:00,z,28,,\n"
    . "ring1,14:43:00,14:43:00,x,0,,\nring1,15:42:00,15:42:00,x,30,,\nring2,14:43:00,14:43:00,x,0,,\nring2,15:40:00,15:40:00,x,30,,\n"
    . "re9,16:05:00,16:05:00,x,1,,\nre9,17:39:00,17:39:00,z,20,,\n");
$zipA->setCompressionName('stop_times.txt', ZipArchive::CM_DEFLATE);
$zipA->close();
$deK = GermanyGtfsRt::buildFromZip((string) file_get_contents($zipDatei));
@unlink($zipDatei);
pruefe('GTFS-RT Deutschland: Fahrplan aus dem ZIP, Linie + Start + Ziel, Halt-Nummern',
    [$deK['S7|1531|1642'] ?? null, isset($deK['RE9|1605|1739']), count($deK['S41|1443|1542'] ?? []) + count($deK['S41|1443|1540'] ?? [])],
    [[['vo93', 0, 28], ['vo94', 0, 28]], true, 2]);
$deF = ['k' => $deK, 's' => []];
foreach (array_keys($deK) as $key) { $deF['s'][substr($key, 0, (int) strrpos($key, '|'))][] = $key; }
pruefe('GTFS-RT Deutschland: Zug der Karte -> Fahrten (genau, nur Start, nichts)',
    [GermanyGtfsRt::candidates($deF, '2|#1S#8089188#1T#1531#LS#8089184#LT#1642#ZB#S S7    #FR#8089188#FT#1531#TO#8089184#TT#1642#', 'S7')[1],
     array_column(GermanyGtfsRt::candidates($deF, '2|#ZB#RE 9#FT#1605#TO#8010255#TT#1725#', 'RE9')[0], 0),
     GermanyGtfsRt::candidates($deF, '2|#ZB#S 7#FT#1532#TO#8089184#TT#1642#', 'S7')[0], GermanyGtfsRt::norm('RE 1')],
    [true, ['re9'], [], 'RE1']);
// Auf dem Server liegt der Fahrplan als Datei. Als Ganzes entpackt belegte er
// 64 MB, mit dem Stream über 100.
$deRoh = json_encode(['built' => 1, 'k' => $deK + ['A/B"C|0800|0900' => [['x1', 0, 3]]]], JSON_UNESCAPED_UNICODE);
$deP = GermanyGtfsRt::pick($deRoh, ['S7|1531' => true, 'A/B"C|0800' => true, 'S7|9999' => true]);
pruefe('GTFS-RT Deutschland: nur die gesuchten Züge aus der Datei, alle Kennungen',
    [$deP, array_keys(GermanyGtfsRt::tripIds($deRoh))],
    [['k' => ['S7|1531|1642' => $deK['S7|1531|1642'], 'A/B"C|0800|0900' => [['x1', 0, 3]]],
      's' => ['S7|1531' => ['S7|1531|1642'], 'A/B"C|0800' => ['A/B"C|0800|0900']]],
     ['vo93', 'vo94', 'ring1', 'ring2', 're9', 'x1']]);
$deGross = [];
for ($i = 0; $i < 60000; $i++) { $deGross[sprintf('L%d|%04d|%04d', $i % 900, $i % 2400, ($i + 60) % 2400)][] = ['t' . $i, 0, 9]; }
$deGross = json_encode(['built' => 1, 'k' => $deGross]);
memory_reset_peak_usage();
$deVor = memory_get_usage();
$deP = GermanyGtfsRt::pick($deGross, ['L5|0005' => true]);
pruefe('GTFS-RT Deutschland: der große Fahrplan bleibt klein im Speicher',
    [count($deP['k']) > 0, memory_get_peak_usage() - $deVor < 4_000_000], [true, true]);
unset($deGross, $deP);

// ---------------------------------------------------------------------
echo "\nGeteilte DB-Verbindung (vbid)\n";

$geteilt = DbVendo::parseShared([
    'startOrt' => 'Frankfurt(Main)Hbf', 'zielOrt' => 'München Hbf', 'hinfahrtDatum' => '2026-12-20T10:00:00+01:00',
    'hinfahrtRecon' => '¶HKI¶T$A=1@O=Frankfurt(Main)Hbf@X=8662833@Y=50106682@L=8000105@a=128@$A=1@O=Würzburg Hbf@X=9935000@Y=49801000@L=8000260@a=128@$202612200857$202612201006$ICE 527$$1$$$$$$¶T$A=1@O=Würzburg Hbf@X=9935000@Y=49801000@L=8000260@a=128@$A=1@O=München Hbf@X=11558339@Y=48140229@L=8000261@a=128@$202612201020$202612201206$ICE 627$$1$$$$$$¶KC¶#VE#2#CF#100#',
]);
pruefe('DB-Link: Start, Ziel über zwei Abschnitte, Abfahrt des ersten Zuges',
    [$geteilt['from']['id'] ?? null, $geteilt['to']['id'] ?? null, $geteilt['to']['name'] ?? null, $geteilt['date'] ?? null, $geteilt['time'] ?? null],
    ['8000105', '8000261', 'München Hbf', '2026-12-20', '08:57']);
pruefe('DB-Link: ohne Orte im ctxRecon nichts', DbVendo::parseShared(['hinfahrtRecon' => '¶HKI¶¶KC¶']), null);

// S 36 Waldshut - Bad Zurzach macht in Koblenz (CH) Kopf: hinein und auf
// demselben Gleis wieder hinaus. Der Halt lag 650 m neben dem Rest - mit
// 1,5 km Toleranz fiel die Einfahrt weg und die Linie endete davor.
$koblenz = [[47.61406, 8.22705], [47.60889, 8.23479], [47.60562, 8.23164], [47.6049, 8.23051], [47.60181, 8.22794],
    [47.6003, 8.22722], [47.60181, 8.22794], [47.6049, 8.23051], [47.60562, 8.23164], [47.60942, 8.24013], [47.61131, 8.24452]];
pruefe('Kopfmachen in Koblenz (CH): Einfahrt bleibt', in_array([47.6003, 8.22722],
    OebbHafas::cleanLine($koblenz, [[47.61406, 8.22705], [47.600337, 8.227054], [47.609389, 8.24016]]), true), true);

// ---------------------------------------------------------------------
echo "\nBegleiter: Höhenpunkte, Tunnel, Sehenswertes\n";

$linie = [[48.0, 9.0], [48.0, 9.1], [48.0, 9.4]];
$probe = Extras::sample($linie, 5);
pruefe('Höhenpunkte: gleichmäßig auf der Linie, mit Anfang und Ende',
    [count($probe), $probe[0], array_map(static fn($p) => round($p[1], 2), $probe)], [5, [48.0, 9.0], [9.0, 9.1, 9.2, 9.3, 9.4]]);
$tq = Extras::tunnelQuery($linie);
pruefe('Tunnel: nur Hauptgleise, 350 m um die Linie',
    [substr_count($tq, 'around:350'), str_contains($tq, '"usage"="main"'), str_contains($tq, '"usage"="branch"')], [2, true, true]);
pruefe('Overpass: abgebrochene Abfrage ist kein leeres Ergebnis',
    [Overpass::aborted(['elements' => [], 'remark' => 'runtime error: Query timed out in "query" at line 1 after 2 seconds.']), Overpass::aborted(['elements' => []])], [true, false]);
pruefe('Tunnel: ohne Linie im Element nichts', Extras::parseTunnels([['tags' => ['name' => 'X']]]), []);
$bruecke = static fn(string $n, string $s, string $hoch = '', string $t = 'Q1210334'): array => array_filter([
    'i' => ['value' => 'http://www.wikidata.org/entity/' . md5($n)], 't' => ['value' => 'http://www.wikidata.org/entity/' . $t], 'n' => ['value' => $n],
    's' => ['value' => $s], 'c' => ['value' => 'Point(9.64249 48.5694)'], 'hoch' => $hoch === '' ? null : ['value' => $hoch]]);
pruefe('Eisenbahnbrücken: hohe weithin, übrige nur von oben, unbekannte gar nicht',
    array_map(static fn($o) => [$o['name'], $o['reach'], $o['over'], $o['text']], Extras::parseSights(['results' => ['bindings' => [
        $bruecke('Filstalbrücke (Neubaustrecke Wendlingen–Ulm)', '2', '85', 'Q976622'), $bruecke('Filstalbrücke (Neubaustrecke Wendlingen–Ulm)', '2', '85'),
        $bruecke('Kapellbrücke', '33', '', 'Q1068842'), $bruecke('Neckarbrücke', '2'), $bruecke('Brücke B3', '1')]]])),
    [['Filstalbrücke', 2, 0.4, '85 m hoch'], ['Kapellbrücke', 2, 0, ''], ['Neckarbrücke', 0.15, 0.15, '']]);
$ort = static fn(string $n, string $t, string $h = ''): array => array_filter([
    'i' => ['value' => 'http://www.wikidata.org/entity/' . md5($n)], 't' => ['value' => 'http://www.wikidata.org/entity/' . $t], 'n' => ['value' => $n],
    's' => ['value' => '48'], 'c' => ['value' => 'Point(8.6158 47.6772)'], 'h' => $h === '' ? null : ['value' => $h]]);
pruefe('Sehenswertes: Wasserfall und Denkmal dabei, Mahnmale nicht, Namen ohne Anhängsel',
    array_map(static fn($o) => [$o['name'], $o['kind']], Extras::parseSights(['results' => ['bindings' => [
        $ort('Rheinfall', 'Q34038'), $ort('Völkerschlachtdenkmal', 'Q1516079'), $ort('Denkmal für die ermordeten Juden Europas', 'Q4989906'),
        $ort('Benediktinerkloster Rheinau, Schweiz', 'Q44613'),
        $ort('Ehemalige Benediktinerabtei Allerheiligen (Kloster/Klosterkirche, Erhard- und Michaeliskapelle, Vorgängerbauten I-III)', 'Q44613')]]])),
    [['Rheinfall', 'wasserfall'], ['Völkerschlachtdenkmal', 'denkmal'], ['Benediktinerkloster Rheinau', 'kloster'], ['Ehemalige Benediktinerabtei Allerheiligen', 'kloster']]);
pruefe('Sehenswertes: leere Antwort', Extras::parseSights([]), []);

// ---------------------------------------------------------------------
echo "\nWagen-Tipp: Meter am Bahnsteig, Richtung, Wagen an der Treppe\n";

// Ein Bahnsteig von West nach Ost, 400 m; Treppe bei 100, Aufzug bei 110, Ausgang am Prellbock b.
$steig = ['a' => [48.0, 9.0], 'b' => [48.0, 9.0 + 400 / (111320 * cos(deg2rad(48.0)))], 'm' => 400,
    'x' => [[100, 'steps'], [110, 'elevator'], [300, 'escalator']]];
$zugMit = static function (int $wie, float $ab = 0.0): array {
    $w = [];
    for ($i = 0; $i < $wie; $i++) {
        $w[] = ['n' => (string) (21 + $i), 'first' => $i >= 8, 'second' => $i < 8, 'loco' => false, 'closed' => false,
            'sector' => chr(65 + intdiv($i, 2)), 'start' => $ab + $i * 26, 'end' => $ab + ($i + 1) * 26, 'group' => 0];
    }
    return $w;
};
$tipp = WagenTipp::tip($zugMit(10, 50), $steig, ['r' => 1, 'v' => 0.0, 'exact' => true], 300.0, 2);
pruefe('Umstieg über die Rolltreppe: 1. Klasse zählt in der 2. nicht', [$tipp['target']['n'], $tipp['target']['m'], $tipp['target']['kind']], ['28', 42, 'escalator']);
pruefe('… in der 1. Klasse der Wagen direkt davor', WagenTipp::tip($zugMit(10, 50), $steig, ['r' => 1, 'v' => 0.0, 'exact' => true], 300.0, 1)['target']['n'], '30');
pruefe('Treppe und Aufzug am selben Wagen stehen zusammen',
    array_map(static fn($x) => [$x['n'], $x['kinds']], WagenTipp::tip($zugMit(8, 50), $steig, ['r' => 1, 'v' => 0.0, 'exact' => true], null, 2)['exits']),
    [['22', ['steps']], ['23', ['elevator']], ['28', ['escalator']]]);
pruefe('Von der anderen Seite gezählt: der spiegelbildliche Wagen',
    WagenTipp::tip($zugMit(8, 50), $steig, ['r' => -1, 'v' => 400.0, 'exact' => true], 300.0, 2)['target']['n'], '22');
pruefe('Ohne Wagennummern zählt es ab der Zugspitze',
    [WagenTipp::tip($zugMit(4, 0), $steig, ['r' => 1, 'v' => 0.0, 'exact' => true], 10.0, 2, 'low')['target']['place'],
        WagenTipp::tip($zugMit(4, 0), $steig, ['r' => 1, 'v' => 0.0, 'exact' => true], 10.0, 2, 'high')['target']['place']], [1, 4]);
pruefe('Kein Wagen, kein Tipp', WagenTipp::tip([], $steig, ['r' => 1, 'v' => 0.0, 'exact' => true], null, 2), null);

$sekt = [['name' => 'A', 'start' => 0.0, 'end' => 100.0], ['name' => 'B', 'start' => 100.0, 'end' => 200.0], ['name' => 'C', 'start' => 200.0, 'end' => 300.0]];
$m = WagenTipp::fromSigns([['A', 350], ['B', 250], ['C', 150]], $sekt);
pruefe('Schilder: Richtung und Nullpunkt', [$m['r'], $m['v'], $m['exact']], [-1, 400.0, true]);
pruefe('Schilder, die nicht zu den Abständen passen: lieber nichts', WagenTipp::fromSigns([['A', 0], ['B', 300], ['C', 40]], $sekt), null);
pruefe('Mitte auf Mitte nur bei ähnlicher Länge', [WagenTipp::centred(1, $steig, 360.0)['v'], WagenTipp::centred(1, $steig, 200.0)], [20.0, null]);
pruefe('Fahrtrichtung aus dem Nachbarhalt, quer dazu keine Antwort',
    [WagenTipp::heading($steig, [48.0, 9.5], true), WagenTipp::heading($steig, [48.0, 9.5], false), WagenTipp::heading($steig, [49.0, 9.0], true)], [1, -1, null]);
pruefe('Kopfgleis: Einfahrt immer zum Prellbock', WagenTipp::heading($steig + ['k' => 'b'], [48.0, 9.5], false), 1);
$end = WagenTipp::atTerminus($zugMit(8, 50), true, $steig + ['k' => 'b'], true);
pruefe('Endbahnhof: der vorderste Wagen steht 20 m vor dem Prellbock',
    [$end['exact'], $end['vehicles'][7]['end'], $end['vehicles'][7]['sector'], $end['vehicles'][0]['start']], [true, 380.0, '', 172.0]);
pruefe('Punkt neben dem Bahnsteig gehört nicht dazu', [round((float) WagenTipp::project($steig, 48.0001, 9.00134)), WagenTipp::project($steig, 48.001, 9.001)], [100.0, null]);
pruefe('Gleisnamen mit Zusatz', [WagenTipp::track('7 A-C'), WagenTipp::track('Fern 6'), WagenTipp::track('')], ['7', '6', '']);
pruefe('Kein Pfad aus der Bahnhofsnummer', WagenTipp::station(__DIR__ . '/../public/api/data', '../geheim'), []);

$fehlerhaft = [];
$zahl = 0;
foreach (glob(__DIR__ . '/../public/api/data/exits/*.json') ?: [] as $datei) {
    foreach (json_decode((string) file_get_contents($datei), true) ?? ['?' => []] as $gl => $b) {
        $zahl++;
        $art = array_diff(array_column($b['x'] ?? [['', '?']], 1), ['steps', 'escalator', 'elevator', 'end']);
        if (!isset($b['a'][1], $b['b'][1], $b['m']) || $b['m'] < 20 || $b['m'] > 1200 || $art !== []) {
            $fehlerhaft[] = basename($datei) . ' ' . $gl;
        }
    }
}
pruefe('Daten der Abgänge: jedes Gleis vollständig', [$zahl > 1000, $fehlerhaft], [true, []]);

echo "\nWagenreihung Niederlande und Belgien\n";
$ns = ['ritnummer' => 3061, 'spoor' => '5', 'lengteInPixels' => 2000, 'lengteInMeters' => 400, 'rijrichting' => 'RECHTS',
    'materieeldelen' => [
        ['type' => 'VIRM', 'breedte' => 500, 'eindbestemming' => 'NM', 'faciliteiten' => ['FIETS'], 'bakken' => [[], [], [], []]],
        ['type' => 'VIRM', 'breedte' => 250, 'eindbestemming' => 'AH', 'bakken' => [[], []]]],
    'perronVoorzieningen' => [['type' => 'PERRONLETTER', 'description' => 'a', 'paddingLeft' => 0, 'width' => 1000], ['type' => 'TRAP', 'paddingLeft' => 500], ['type' => 'KIOSK', 'paddingLeft' => 10]]];
$nl = NetherlandsNs::parseSequence($ns, ['NM' => 'Nijmegen']);
pruefe('NS: Zug steht rechts an, Spitze bei der höchsten Meterzahl',
    [count($nl['vehicles']), $nl['front'], $nl['vehicles'][5]['end'], $nl['vehicles'][5]['group'], $nl['vehicles'][0]['group']], [6, 'high', 400.0, 0, 1]);
pruefe('NS: Ziele mit Namen, Treppe in Metern, Klasse bleibt offen',
    [array_column($nl['trains'], 'destination'), $nl['exits'], $nl['vehicles'][0]['classUnknown']], [['Nijmegen', 'AH'], [[100.0, 'steps']], true]);
pruefe('NS: ohne Zeichnung nichts', NetherlandsNs::parseSequence(['materieeldelen' => []]), null);
$be = BelgiumIrail::parseComposition(['composition' => ['segments' => ['segment' => [
    ['origin' => ['locationX' => '4.35', 'locationY' => '50.84'], 'destination' => ['name' => 'Gent'], 'composition' => ['units' => ['unit' => [
        ['materialType' => ['parent_type' => 'HLE18'], 'seatsFirstClass' => '0', 'seatsSecondClass' => '0', 'lengthInMeter' => '19'],
        ['materialType' => ['parent_type' => 'M6'], 'seatsFirstClass' => '40', 'seatsSecondClass' => '50', 'lengthInMeter' => '27']]]]],
    ['origin' => ['locationX' => '3.71', 'locationY' => '51.03'], 'composition' => ['units' => ['unit' => [['materialType' => ['parent_type' => 'M6'], 'seatsSecondClass' => '120']]]]]]]]]);
pruefe('iRail: Lok, Wagen, Bauart', [array_column($be[0]['seq']['vehicles'], 'loco'), $be[0]['seq']['length'], $be[0]['seq']['seriesName']], [[true, false], 46.0, 'M6']);
$bh = [[50.84, 4.35], [50.94, 4.03], [51.03, 3.71], [51.2, 3.22]];
pruefe('iRail: jeder Halt bekommt den Zugteil, der dort fährt',
    array_map(static fn($h) => count(BelgiumIrail::segmentAt($be, $bh, $h[0], $h[1])['vehicles'] ?? []), [...$bh, [52.0, 5.0]]), [2, 2, 1, 1, 0]);

// ---------------------------------------------------------------------
echo "\nPreisalarm\n";
$jetzt = strtotime('2026-12-23T12:00:00+01:00');
$roh = ['key' => 'k1', 'from' => '8000191', 'to' => '8000261', 'fromName' => 'Karlsruhe Hbf', 'toName' => 'München Hbf',
    'dep' => '2027-01-10T08:00:00+01:00', 'arr' => '2027-01-10T11:00:00+01:00', 'class' => 2, 'discounts' => ['bahncard25_2', '<x>', 7], 'products' => [], 'age' => null];
$fahrt = PriceWatch::clean($roh, $jetzt);
pruefe('Anmeldung: Unbekanntes fällt weg', [$fahrt['discounts'], $fahrt['class']], [['bahncard25_2'], 2]);
pruefe('Vergangene Fahrt oder fremde Nummer: abgelehnt', [PriceWatch::clean(['dep' => '2026-12-01T08:00:00+01:00'] + $roh, $jetzt), PriceWatch::clean(['from' => '../x'] + $roh, $jetzt)], [null, null]);
pruefe('Wunschpreis: nur vernünftige Zahlen', array_map([PriceWatch::class, 'cleanTarget'], ['39.9', 0, 'x', 99999]), [39.9, null, null, null]);
$tr = static fn(string $ab, string $an, $p, string $w = 'EUR') => ['departure' => "2027-01-10T$ab:00+01:00", 'arrival' => "2027-01-10T$an:00+01:00", 'price' => $p === null ? null : ['amount' => $p, 'currency' => $w]];
pruefe('Nur DIESE Verbindung zählt', [PriceWatch::priceOf($fahrt, [$tr('07:00', '10:00', 9.9), $tr('08:01', '11:02', 45.9)]),
    PriceWatch::priceOf($fahrt, [$tr('07:00', '10:00', 9.9)]), PriceWatch::priceOf($fahrt, [$tr('08:00', '11:00', null)])], [45.9, null, null]);
pruefe('Gemeldet wird beim Erreichen, danach erst wieder ab 1 € weniger',
    [PriceWatch::shouldTell(40, 40, null), PriceWatch::shouldTell(41, 40, null), PriceWatch::shouldTell(39.5, 40, 40.0), PriceWatch::shouldTell(35, 40, 40.0)], [true, false, false, true]);
$ordner = sys_get_temp_dir() . '/preisalarm-' . getmypid();
mkdir($ordner);
$alarm = new PriceWatch($ordner);
$geraet = ['endpoint' => 'https://push.example/abc', 'keys' => ['p256dh' => 'x', 'auth' => 'y']];
pruefe('Anlegen und auflisten', [$alarm->save($geraet, $fahrt, 40.0, 59.9, $jetzt), array_column($alarm->list($geraet['endpoint']), 'target'), $alarm->list('https://push.example/fremd')], [null, [40.0], []]);
$gesendet = [];
$preis = 59.9;
$fragen = 0;
$suche = static function (array $t) use (&$preis, &$fragen, $tr): array { $fragen++; return ['ok' => $preis !== false, 'data' => $preis === false ? [] : [$tr('08:00', '11:00', $preis)]]; };
$senden = static function (array $s, array $msg) use (&$gesendet): array { $gesendet[] = $msg['title']; return ['ok' => true, 'gone' => false]; };
$alarm->tick($suche, $senden, $jetzt + 600);
pruefe('Nicht öfter als alle drei Stunden', $fragen, 0);
$alarm->tick($suche, $senden, $jetzt + 10900);
pruefe('Zu teuer: geprüft, nichts gesendet', [$fragen, $gesendet], [1, []]);
$preis = 37.9;
$alarm->tick($suche, $senden, $jetzt + 21900);
$alarm->tick($suche, $senden, $jetzt + 32800);
pruefe('Wunschpreis: genau eine Meldung', [$fragen, $gesendet], [3, ['Wunschpreis erreicht: 37,90 €']]);
$alarm->tick($suche, $senden, $jetzt + 48000);
pruefe('Nachts ruht der Alarm', $fragen, 3);
$preis = false;
$alarm->tick($suche, $senden, $jetzt + 72000);
$alarm->tick($suche, $senden, $jetzt + 72060);
pruefe('DB antwortet nicht: eine halbe Stunde Pause', $fragen, 4);
$alarm->tick($suche, $senden, strtotime($fahrt['dep']) + 60);
pruefe('Nach der Abfahrt ist er weg', $alarm->list($geraet['endpoint']), []);
$alarm->save($geraet, $fahrt, 40.0, 59.9, $jetzt);
pruefe('Löschen', [$alarm->remove($geraet['endpoint'], 'k1'), $alarm->remove($geraet['endpoint'], 'k1'), $alarm->list($geraet['endpoint'])], [true, false, []]);
array_map('unlink', [...glob($ordner . '/pricewatch/*') ?: [], ...glob($ordner . '/pricewatch/.lock') ?: [], ...glob($ordner . '/pricewatch/.pause') ?: []]);
rmdir($ordner . '/pricewatch');
rmdir($ordner);

echo "\n" . ($gesamt - $fehler) . " von $gesamt bestanden.\n";
exit($fehler === 0 ? 0 : 1);
