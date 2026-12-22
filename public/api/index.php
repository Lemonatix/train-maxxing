<?php
/**
 * API-Einstiegspunkt.
 *
 * Routen (alle GET):
 *   ?action=health                          Welche Quellen sind erreichbar?
 *   ?action=catalogue                       Abo-Katalog für das Frontend
 *   ?action=locations&q=Bern                Ortssuche (inkl. MVG-Halte)
 *   ?action=journeys&from=..&to=..&date=..  Verbindungen inkl. Preis
 *   ?action=livetrains&bbox=..              Live-Positionen im Ausschnitt
 *   ?action=traindetails&jid=..             Zuglauf mit Halten und Verspätung
 *   ?action=bestprices&from=..&to=..&date=.. Preisstrecke für eine Woche
 *   ?action=nextconnection&from=..&to=..    Nächster Anschluss nach einem knappen Umstieg oder Ausfall
 *   ?action=localroute&fromLat=..&toLat=..  Ersatzweg im MVV (U-Bahn, Tram, Bus) über die MVG
 *   ?action=offers&ctx=..                   Alle DB-Tarife einer Verbindung samt Bedingungen
 *   ?action=departures&station=..           Abfahrts-/Ankunftstafel (HAFAS, in München plus MVG)
 *   ?action=sequence&eva=..&cat=..&num=..&time=..  Wagenreihung eines Zuges an einem Bahnhof (Sektoren, Wagen)
 *   POST ?action=share                      Verfolgte Verbindung zum Teilen ablegen, liefert eine Kennung
 *   ?action=shared&id=..                    Geteilte Verbindung abholen
 *   ?action=fxrate                          EZB-Tageskurse (für CHF neben EUR)
 *   ?action=platforms&lat=..&lon=..         Bahnsteiglage aus OSM für den Umstiegsplan
 *   ?action=trainline&from=..&to=..&num=..&dep=..  Streckenverlauf eines DB-Abschnitts über die ÖBB
 *   ?action=trainsearch&q=RJ+80             Züge nach Namen oder Nummer finden (heute)
 *   ?action=works                           Bauarbeiten im Netz, mit Abschnitt und Zeitraum
 *   ?action=disruptions                     MVG-Störungsticker München
 *   ?action=walkroute&from=lat,lon&to=lat,lon  Fußweg auf der Straße (Linie, Länge, Gehzeit)
 *   ?action=pushkey                         Öffentlicher VAPID-Schlüssel für Web Push
 *   POST ?action=pushsubscribe              Verfolgte Fahrt für Benachrichtigungen ablegen
 *   POST ?action=pushunsubscribe            … und wieder abmelden
 *   ?action=pushtick&key=..                 Minutentakt für die Benachrichtigungen (Cronjob)
 *
 * Strategie bei journeys:
 *   1. Fahrplan von der ÖBB holen (zuverlässig, mit Zuggattung + Ländercodes)
 *   2. Preise von DB dazuholen und über Ab-/Ankunftszeit zuordnen
 *   3. Was ohne echten Preis bleibt, wird in Fares.php geschätzt
 */

declare(strict_types=1);

// --- Fehler gehören ins Log, nicht in die Antwort ------------------------
//
// Diese Datei liefert JSON. Eine einzige Warnung, die PHP direkt ausgibt,
// steht damit MITTEN in der Antwort, und json_decode() im Browser scheitert
// an einer Datei, die inhaltlich völlig in Ordnung wäre. Genau das ist
// schon einmal passiert - siehe die curl_close()-Notiz in lib/Http.php.
// Gemeldet wird weiterhin alles, nur eben ins Fehlerlog.
error_reporting(E_ALL);
ini_set('display_errors', '0');
ini_set('log_errors', '1');

// Ein Upstream darf länger brauchen, als PHP von Haus aus zulässt.
//
// http_timeout steht auf 25 Sekunden, und mehrere Handler rufen zwei
// Quellen NACHEINANDER (Fahrplan bei der ÖBB, Preise bei der DB). Die
// verbreitete Voreinstellung max_execution_time=30 reisst dem Skript dabei
// mitten im zweiten Aufruf den Boden weg. 0 ("unbegrenzt") ist keine gute
// Idee, weil ein hängender Socket dann einen Worker dauerhaft blockiert -
// deshalb ein großzügiger, aber endlicher Wert.
@set_time_limit(120);

// Ausgabe puffern, damit der Notausgang unten eine halb geschriebene
// Antwort noch verwerfen kann.
ob_start();

/**
 * NOTAUSGANG: aus einem Fatal wieder gültiges JSON machen.
 *
 * try/catch weiter unten fängt Exceptions - aber kein überschrittenes
 * Zeitlimit, keinen erschöpften Speicher und keinen Parse-Fehler. In diesen
 * Fällen endete die Antwort bisher einfach mitten im Satz, und im Frontend
 * stand nur "Das Backend hat keine gültige Antwort geliefert".
 *
 * Ein Flag, ob schon geantwortet wurde, braucht es nicht: ok() und fail()
 * beenden das Skript, ein Fatal DANACH kann es also nicht geben. Steht bei
 * Programmende ein Fatal im Fehlerspeicher, ist die Antwort garantiert
 * unfertig.
 */
register_shutdown_function(static function (): void {
    $e = error_get_last();
    if ($e === null) {
        return;
    }
    if (!in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true)) {
        return;
    }

    while (ob_get_level() > 0) {
        ob_end_clean();
    }
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
        http_response_code(500);
    }
    echo json_encode(
        ['ok' => false, 'error' => 'Die Anfrage konnte nicht zu Ende bearbeitet werden (Zeit- oder Speichergrenze).'],
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
});

// Fallbacks für die mbstring-Extension. Auf produktiven Hostings ist sie
// praktisch immer da; für schlanke lokale CLI-Setups ohne php-mbstring
// können die Kernfunktionen aus mbstring hier durch strlen/strtolower
// ersetzt werden, ohne dass die Ortssuche kaputt geht. Für reine
// Längenprüfungen und Cache-Keys reicht die ASCII-Semantik völlig.
if (!function_exists('mb_strlen')) {
    /** @return int */
    function mb_strlen(string $s, ?string $encoding = null): int
    {
        // strlen zählt Bytes; für die Untergrenze "mindestens N Zeichen"
        // ist das eine sichere Überschätzung (jedes UTF-8-Zeichen >= 1 Byte).
        return strlen($s);
    }
}
if (!function_exists('mb_strtolower')) {
    function mb_strtolower(string $s, ?string $encoding = null): string
    {
        return strtolower($s);
    }
}

require __DIR__ . '/lib/Http.php';
require __DIR__ . '/lib/Cache.php';
require __DIR__ . '/lib/Text.php';
require __DIR__ . '/lib/Fares.php';
require __DIR__ . '/lib/GbFares.php';
require __DIR__ . '/lib/Products.php';
require __DIR__ . '/lib/Shops.php';
require __DIR__ . '/lib/Locations.php';
require __DIR__ . '/lib/Punctuality.php';
require __DIR__ . '/lib/DbDelayArchive.php';
require __DIR__ . '/lib/Fleet.php';
require __DIR__ . '/lib/FleetLearner.php';
require __DIR__ . '/lib/DelayWatch.php';
require __DIR__ . '/lib/DelfiData.php';
require __DIR__ . '/lib/Health.php';
require __DIR__ . '/lib/Walks.php';
require __DIR__ . '/lib/StationWalks.php';
require __DIR__ . '/lib/MvgRail.php';
require __DIR__ . '/lib/WebPush.php';
require __DIR__ . '/lib/Fcm.php';
require __DIR__ . '/lib/PushWatch.php';
require __DIR__ . '/lib/Providers/OebbHafas.php';
require __DIR__ . '/lib/Providers/DbVendo.php';
require __DIR__ . '/lib/Providers/CoachSequence.php';
require __DIR__ . '/lib/Providers/Mvg.php';
require __DIR__ . '/lib/Providers/MvvEfa.php';
require __DIR__ . '/lib/Providers/Overpass.php';
require __DIR__ . '/lib/Mvt.php';
require __DIR__ . '/lib/Providers/StreckenInfo.php';
require __DIR__ . '/lib/Providers/SwissOpenData.php';
require __DIR__ . '/lib/Providers/SwissTransport.php';
require __DIR__ . '/lib/CoupledPlatforms.php';
require __DIR__ . '/lib/Providers/BelgiumIrail.php';
require __DIR__ . '/lib/GtfsRt.php';
require __DIR__ . '/lib/Providers/SwissGtfsRt.php';
require __DIR__ . '/lib/Providers/GermanyGtfsRt.php';
require __DIR__ . '/lib/Providers/NetherlandsGtfsRt.php';
require __DIR__ . '/lib/Providers/FranceSncf.php';
require __DIR__ . '/lib/Providers/GreatBritainDarwin.php';
require __DIR__ . '/lib/Providers/NetherlandsNs.php';
require __DIR__ . '/lib/LiveDelays.php';
require __DIR__ . '/lib/Providers/SwissOjp.php';
require __DIR__ . '/lib/Providers/SwissFare.php';
require __DIR__ . '/lib/Providers/Weather.php';
require __DIR__ . '/lib/Providers/SwissSiriSx.php';
require __DIR__ . '/lib/Providers/SwissFormation.php';
require __DIR__ . '/lib/Providers/DbApi.php';
require __DIR__ . '/lib/RailGeometry.php';
require __DIR__ . '/lib/CityTrips.php';
require __DIR__ . '/lib/Inbound.php';
require __DIR__ . '/lib/TripSync.php';

$config = require __DIR__ . '/config.php';

// --- Header -------------------------------------------------------------

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');

$origins = $config['cors_origins'] ?? [];
if ($origins !== []) {
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    if (in_array($origin, $origins, true)) {
        header('Access-Control-Allow-Origin: ' . $origin);
        header('Vary: Origin');
    }
}

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
    header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type');
    http_response_code(204);
    exit;
}

// --- Infrastruktur ------------------------------------------------------

$cache = new Cache((string) $config['cache_dir']);
$http  = new Http((int) $config['http_timeout']);

// Gelegentlich aufräumen, damit der Cache-Ordner nicht unbegrenzt wächst.
//
// NICHT KUERZER ALS DIE LAENGSTE HALTBARKEIT: Der Standardwert von gc() ist
// ein Tag, und der warf täglich genau die Einträge weg, die am teuersten zu
// beschaffen sind - Bahnsteige gelten sieben Tage, Streckenverläufe dreißig.
// Overpass durfte sie danach jedes Mal neu liefern.
$maxTtl = max([86400, ...array_map('intval', array_values($config['cache_ttl'] ?? []))]);
if (random_int(1, 100) === 1) {
    $cache->gc($maxTtl + 86400);
}

/**
 * Was eine Aktion im Rate-Limit kostet.
 *
 * NICHT JEDE ANFRAGE IST GLEICH TEUER, und vorher zählte sie es doch: die
 * gecachte Abo-Liste so viel wie eine Verbindungssuche. Das trifft am Ende
 * die eigene App. Wer die Live-Verfolgung offen hat, holt alle 30 Sekunden
 * zwei Zugläufe; wer dabei die Karte schiebt, löst je Bewegung eine
 * Positionsabfrage aus. Damit war das Kontingent aufgebraucht, ohne dass
 * eine einzige Suche gelaufen wäre - und die nächste Suche bekam 429.
 *
 * Bepreist wird deshalb nach dem, was eine Aktion nach DRAUSSEN auslöst.
 * Was ohnehin aus dem Cache kommt, kostet nichts.
 */
const RATE_COST = [
    'health'         => 0,
    'catalogue'      => 0,
    'appversion'     => 0,
    'fxrate'         => 0,
    'disruptions'    => 1,
    'locations'      => 1,
    'livetrains'     => 2,
    'traindetails'   => 2,
    // Eine Verbindungssuche bei der ÖBB, aber eine Woche gecacht.
    'trainline'      => 2,
    'trainsearch'    => 2,
    'works'          => 4,
    'platforms'      => 4,
    'nextconnection' => 4,
    'offers'         => 4,
    'dblink'         => 2,
    'departures'     => 2,
    // Zwei Tafeln (Ab- und Ankunft), aber kurz gecacht und je Bahnhof und
    // Viertelstunde geteilt - die Live-Verfolgung fragt jede Minute.
    'inbound'        => 2,
    'sequence'       => 2,
    // Teuer mit Absicht: jeder Aufruf legt eine Datei an.
    'share'          => 10,
    'shared'         => 1,
    'bestprices'     => 5,
    'journeys'       => 5,
    'walkroute'      => 1,
    'pushkey'        => 0,
    'pushsubscribe'  => 5,
    'pushunsubscribe' => 1,
    // Geschützt über den Schlüssel; der Cronjob darf nie ausgesperrt werden.
    'pushtick'       => 0,
    // Gemerkte Reisen abgleichen: nur eine Datei lesen oder schreiben.
    'sync'           => 1,
];

/** Voreinstellung für alles, was nicht in der Tabelle steht. */
const RATE_COST_DEFAULT = 3;

// Oben und nicht bei handleShare(): Konstanten auf oberster Ebene gibt es
// erst, wenn PHP die Zeile erreicht hat - und der Router darunter läuft
// vorher los.
/**
 * Wie lange eine geteilte Verbindung abrufbar bleibt - höchstens. Früher
 * endet sie sechs Stunden nach der Ankunft; danach will niemand mehr
 * mitverfolgen, und die Datei soll nicht ewig liegen.
 */
const SHARE_MAX_TTL = 3 * 86400;
const SHARE_AFTER_ARRIVAL = 6 * 3600;
/** Eine Verbindung mit Streckenverlauf ist selten über 150 kB. */
const SHARE_MAX_BYTES = 400000;

/**
 * So weit vor dem Suchzeitpunkt schaut die Abfahrtstafel nach Zügen, die
 * verspätet erst danach fahren. Siehe handleDepartures().
 */
const BOARD_LOOKBACK_MIN = 60;

/**
 * Rastergröße für die Live-Positionen (Breite, Länge in Grad) und Züge je
 * Feld - siehe handleLiveTrains(). Ein Feld ist rund 110 x 110 km.
 */
const LIVE_TRAINS_CELL_DEG = [1.0, 1.5];
const LIVE_TRAINS_PER_CELL = 40;
/** Ab dieser Höhe bzw. Breite (Grad) zeigt die Live-Karte nur Fernverkehr. */
const LIVE_LONG_DISTANCE_DEG = [2.5, 4.0];

/** So weit darf ein mitgelieferter Bahnhof von der Anfrage entfernt sein. */
const BUNDLED_STATION_M = 400;


// Ab hier wird jeder Aufruf nach draußen mitgezählt - check.php zeigt es.
Health::watch((string) $config['cache_dir']);

if (!rateLimitOk($cache, $config)) {
    fail('Zu viele Anfragen. Bitte kurz warten.', 429);
}

$action = (string) ($_GET['action'] ?? '');

// Alter des Reisenden für die DB-Preise (Einstellungen). Ohne: erwachsen.
$alterParam = trim((string) ($_GET['age'] ?? ''));
if (preg_match('/^\d{1,3}$/', $alterParam) && (int) $alterParam <= 120) {
    DbVendo::$age = (int) $alterParam;
}

/** Teil des Cache-Schlüssels für Preise je Alter; leer für erwachsen. */
function ageKey(): string
{
    return DbVendo::$age === null ? '' : '|a' . DbVendo::$age;
}

try {
    switch ($action) {
        case 'health':
            handleHealth($http, $config, $cache);
            break;
        case 'appversion':
            // Die neueste Android-App: Version, Build-Nummer, seit wann und
            // wo es sie gibt. Bei jeder neuen APK in data/app.json nachtragen.
            $app = json_decode((string) @file_get_contents(__DIR__ . '/data/app.json'), true);
            ok(['app' => is_array($app) ? $app : null]);
            break;
        case 'catalogue':
            ok([
                'abos'     => Fares::catalogue(),
                'products' => Products::catalogue(),
            ]);
            break;
        case 'locations':
            handleLocations($http, $config, $cache);
            break;
        case 'journeys':
            handleJourneys($http, $config, $cache);
            break;
        case 'livetrains':
            handleLiveTrains($http, $config, $cache);
            break;
        case 'punctuality':
            handlePunctuality($http, $config, $cache);
            break;
        case 'traindetails':
            handleTrainDetails($http, $config, $cache);
            break;
        case 'trainline':
            handleTrainLine($http, $config, $cache);
            break;
        case 'trainsearch':
            handleTrainSearch($http, $config, $cache);
            break;
        case 'bestprices':
            handleBestPrices($http, $config, $cache);
            break;
        case 'nextconnection':
            handleNextConnection($http, $config, $cache);
            break;
        case 'localroute':
            handleLocalRoute($http, $config, $cache);
            break;
        case 'dblink':
            handleDbLink($http, $config, $cache);
            break;
        case 'offers':
            handleOffers($http, $config, $cache);
            break;
        case 'chfare':
            handleSwissFare($http, $config, $cache);
            break;
        case 'gbfare':
            handleBritishFare();
            break;
        case 'weather':
            handleWeather($http, $config, $cache);
            break;
        case 'departures':
            handleDepartures($http, $config, $cache);
            break;
        case 'inbound':
            handleInbound($http, $config, $cache);
            break;
        case 'sequence':
            handleSequence($http, $config, $cache);
            break;
        case 'share':
            handleShare($cache);
            break;
        case 'shared':
            handleShared($cache);
            break;
        case 'fxrate':
            handleFxRate($http, $config, $cache);
            break;
        case 'platforms':
            handlePlatforms($http, $config, $cache);
            break;
        case 'works':
            handleWorks($http, $config, $cache);
            break;
        case 'disruptions':
            handleDisruptions($http, $config, $cache);
            break;
        case 'walkroute':
            handleWalkRoute($http, $config, $cache);
            break;
        case 'pushkey':
            handlePushKey($http, $config);
            break;
        case 'pushsubscribe':
            handlePushSubscribe($http, $config);
            break;
        case 'pushunsubscribe':
            handlePushUnsubscribe($config);
            break;
        case 'pushtick':
            handlePushTick($http, $config, $cache);
            break;
        case 'sync':
            handleSync($config);
            break;
        default:
            fail('Unbekannte Aktion. Erlaubt: health, catalogue, locations, journeys, livetrains, traindetails, bestprices, nextconnection, localroute, offers, chfare, gbfare, weather, departures, sequence, share, shared, fxrate, platforms, works, disruptions, walkroute, pushkey, pushsubscribe, pushunsubscribe, pushtick, inbound, sync', 400);
    }
} catch (Throwable $e) {
    // Details bleiben im Log, der Client bekommt nur eine generische Meldung.
    error_log('[train-maxxing] ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    fail('Interner Fehler bei der Verarbeitung.', 500);
}

// ======================================================================
// Handler
// ======================================================================

function handleHealth(Http $http, array $config, Cache $cache): void
{
    $out = [
        'php'          => PHP_VERSION,
        'curl'         => function_exists('curl_init'),
        'cacheWritable' => $cache->isAvailable(),
        'providers'    => [],
    ];

    // ÖBB
    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    $t0   = microtime(true);
    $r    = $oebb->locations('Wien', 1);
    $out['providers']['oebb'] = [
        'label'   => 'ÖBB HAFAS (Fahrplan, Zuggattungen)',
        'ok'      => $r['ok'],
        'error'   => $r['error'],
        'ms'      => (int) round((microtime(true) - $t0) * 1000),
        'critical' => true,
    ];

    // DB
    $db = new DbVendo($http, $config['providers']['db']);
    $t0 = microtime(true);
    $r  = $db->locations('Berlin', 1);
    $out['providers']['db'] = [
        'label'   => 'DB bahn.de (Preise)',
        'ok'      => $r['ok'],
        'error'   => $r['error'],
        'ms'      => (int) round((microtime(true) - $t0) * 1000),
        'critical' => false,
    ];

    // MVG - nur wenn aktiviert, sonst ist der Health-Check länger als nötig.
    if (($config['providers']['mvg']['enabled'] ?? false) === true) {
        $mvg = new Mvg($http, $config['providers']['mvg']);
        $t0  = microtime(true);
        $r   = $mvg->locations('Marienplatz', 1);
        $out['providers']['mvg'] = [
            'label'   => 'MVG (Münchner Nahverkehr, Störungsticker)',
            'ok'      => $r['ok'],
            'error'   => $r['error'],
            'ms'      => (int) round((microtime(true) - $t0) * 1000),
            'critical' => false,
        ];
    }

    ok($out);
}

function handleLocations(Http $http, array $config, Cache $cache): void
{
    $q = trim((string) ($_GET['q'] ?? ''));
    if (mb_strlen($q) < 2) {
        ok(['locations' => []]);
    }

    // "loc2": seit die Suche auch Adressen liefert. Die alten Einträge ohne
    // sie sollen nicht noch einen Tag lang ausgeliefert werden.
    $key    = 'loc3:' . mb_strtolower($q);
    $cached = $cache->get($key, (int) $config['cache_ttl']['locations']);
    if ($cached !== null) {
        ok(['locations' => $cached, 'cached' => true]);
    }
    $teil = $cache->get('locp:' . mb_strtolower($q), 600);
    if ($teil !== null) {
        ok(['locations' => $teil, 'cached' => true]);
    }

    // Beide Quellen: die DB kennt den deutschen Stadtverkehr, die ÖBB die
    // kleinen Halte in AT und CH.
    $loc = new Locations($http, $config['providers']);
    $res = $loc->search($q, 10);

    if (!$res['ok'] && $res['data'] === []) {
        fail('Ortssuche fehlgeschlagen: ' . ($res['error'] ?? 'unbekannt'), 502);
    }

    // Unvollständig (eine Quelle zu langsam, siehe Locations::SOFT_DEADLINE):
    // nur kurz merken, damit der nächste Versuch die fehlende Quelle bekommt.
    if (($res['complete'] ?? true) === true) {
        $cache->set($key, $res['data']);
    } else {
        $cache->set('locp:' . mb_strtolower($q), $res['data']);
    }
    ok(['locations' => $res['data'], 'sources' => $res['sources'], 'cached' => false]);
}

/**
 * Züge, die gerade im Kartenausschnitt unterwegs sind.
 * Kurz gecacht, damit Zoomen und Verschieben nicht jedes Mal eine Anfrage
 * auslöst.
 */
function handleLiveTrains(Http $http, array $config, Cache $cache): void
{
    $bbox = array_map('trim', explode(',', (string) ($_GET['bbox'] ?? '')));
    if (count($bbox) !== 4) {
        fail('Parameter "bbox" erwartet vier Werte: süd,west,nord,ost', 400);
    }

    [$south, $west, $north, $east] = array_map('floatval', $bbox);
    if ($south >= $north || $west >= $east) {
        fail('Ungültiger Kartenausschnitt.', 400);
    }
    // Zu große Ausschnitte liefern nur Rauschen und belasten die Quelle.
    if (($north - $south) > 6 || ($east - $west) > 10) {
        ok(['trains' => [], 'note' => 'Ausschnitt zu groß - bitte weiter hineinzoomen.']);
    }

    $products = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['products'] ?? ''))),
        static fn($p) => $p !== '' && in_array($p, Products::allIds(), true)
    ));

    // U-Bahn und Tram in München rechnet MvgRail aus dem Fahrplan - die
    // Positionsabfrage der ÖBB kennt sie nicht. Nur bei Stadtzoom: im
    // Ausschnitt "halb Bayern" wären es zweihundert Punkte auf einem Fleck.
    $bahnen = [];
    if ($products === [] || in_array('subway', $products, true)) {
        $bahnen[] = 'U';
    }
    if ($products === [] || in_array('tram', $products, true)) {
        $bahnen[] = 'Tram';
    }
    $plan = [];
    $planHinweis = null;
    if ($bahnen !== [] && MvgRail::touches($south, $west, $north, $east)) {
        if (($north - $south) > MvgRail::MAX_SPAN_LAT) {
            $planHinweis = 'U-Bahn und Tram in München erscheinen beim Hineinzoomen.';
        } else {
            $rail = MvgRail::load(__DIR__ . '/data/mvg_rail.json');
            if ($rail !== null) {
                $plan = $rail->vehicles($south, $west, $north, $east, time(), $bahnen);
                if ($plan === [] && ($rail->validUntil() ?? '') < date('Y-m-d')) {
                    $planHinweis = 'Fahrplandaten für U-Bahn und Tram sind abgelaufen - bin/build_mvg_rail.php neu ausführen.';
                }
            }
        }
    }
    // JE WEITER DRAUSSEN, DESTO GRÖSSER DIE ZÜGE (siehe liveTrainProducts):
    // die Plätze eines Feldes gingen sonst um Innsbruck an die Stadtbusse.
    [$liveProdukte, $stufenHinweis] = liveTrainProducts($products, $south, $west, $north, $east);
    // Ersetzt den Münchner Hinweis "U-Bahn und Tram ... beim Hineinzoomen" -
    // zwei Sätze mit derselben Aussage standen sonst da.
    if ($stufenHinweis !== null && ($planHinweis === null || str_contains($planHinweis, 'beim Hineinzoomen'))) {
        $planHinweis = $stufenHinweis;
    }

    $antwort = static fn(array $zuege, bool $cached, ?string $fehler = null): array => array_filter([
        'trains' => array_merge($zuege, $plan),
        'counts' => ['live' => count($zuege), 'plan' => count($plan)],
        'planNote' => $planHinweis,
        'cached' => $cached,
        'error' => $fehler,
    ], static fn($v) => $v !== null);

    $key = 'live5:' . implode(',', array_map(static fn($v) => round((float) $v, 2), $bbox))
         . ':' . implode('+', $products);
    $cached = $cache->get($key, 30);
    if ($cached !== null) {
        ok($antwort($cached, true));
    }

    // Mehr als angezeigt wird: HAFAS liefert zum Ausschnitt auch Züge, die
    // gerade weit außerhalb fahren - sie sind nur irgendwann in diesem
    // Rechteck unterwegs. Mitgezählt standen sie als "21 Züge im Ausschnitt"
    // da, wo kein einziger zu sehen war. Deshalb wird unten auf den
    // Ausschnitt zugeschnitten, und die Obergrenze muss dafür Luft lassen.
    //
    // IM RASTER, WENN WEIT HERAUSGEZOOMT. HAFAS liefert je Abfrage höchstens
    // `maxJny` Züge, und zwar nicht gleichmäßig über das Rechteck verteilt:
    // bei "halb Deutschland" waren die 120 in ein paar Regionen dicht
    // gedrängt, und dazwischen lag Land ohne einen einzigen Zug. Jetzt
    // bekommt jedes Feld eines Rasters seine eigene Obergrenze; die Felder
    // gehen gleichzeitig raus (Http::record/prefetch).
    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    $zellen = liveTrainCells($south, $west, $north, $east);
    $je = count($zellen) === 1 ? 120 : LIVE_TRAINS_PER_CELL;
    $maske = Products::bitmask($liveProdukte);
    $jetzt = time();
    $laden = static function () use ($oebb, $zellen, $je, $maske, $jetzt): array {
        return array_map(static fn(array $z) => $oebb->liveTrains($z[0], $z[1], $z[2], $z[3], $je, $maske, $jetzt), $zellen);
    };
    if (count($zellen) > 1) {
        Http::prefetch(Http::record($laden), 8.0);
    }
    $antworten = $laden();

    $zuege = [];
    $fehler = null;
    foreach ($antworten as $i => $res) {
        if (!$res['ok']) {
            $fehler ??= $res['error'];
            continue;
        }
        [$s, $w, $n, $e] = $zellen[$i];
        foreach ($res['data'] as $t) {
            // Je Feld nur, was darin fährt - so kommt kein Zug doppelt.
            if ($t['lat'] < $s || $t['lat'] > $n || $t['lon'] < $w || $t['lon'] > $e) {
                continue;
            }
            // BUSSE NUR, WENN BUSSE GEFRAGT SIND. HAFAS führt manche
            // Buslinien als Fernverkehr ("Bus L40", "Bus L95" um Bregenz) -
            // sie standen beim weiten Zoom zwischen den ICE.
            if ($liveProdukte !== [] && !in_array('bus', $liveProdukte, true)
                && preg_match('/^bus$/i', trim((string) ($t['category'] ?? '')))) {
                continue;
            }
            $zuege[($t['jid'] ?? '') !== '' ? $t['jid'] : $t['lat'] . ',' . $t['lon']] = $t;
        }
    }
    if ($zuege === [] && $fehler !== null) {
        // Live-Positionen sind Beiwerk - ein Fehler darf die Karte nicht stören.
        ok($antwort([], false, $fehler));
    }
    // PÜNKTLICHKEIT IN BELGIEN UND FRANKREICH: HAFAS kennt dort nur den
    // Fahrplan. SNCF (Feed) und SNCB (iRail) tragen nach - mit kurzem
    // Timeout und gedeckelt, siehe LiveDelays.
    $zuege = (new LiveDelays($config, $cache))->fill(array_values($zuege), $jetzt);
    $cache->set($key, $zuege);
    ok($antwort($zuege, false));
}

/**
 * Welche Verkehrsmittel die Live-Karte abfragt - ohne eigene Auswahl in
 * STUFEN NACH KARTENGRÖSSE:
 *
 *   ganz weit (mehr als LIVE_LONG_DISTANCE_DEG): nur Fernverkehr
 *   weit (mehr als ein Rasterfeld):              dazu Regionalzüge und S-Bahn
 *   nah (ein Feld):                              alles, auch Bus und Tram
 *
 * WARUM: HAFAS liefert je Feld höchstens LIVE_TRAINS_PER_CELL Fahrten, und
 * wo viele Busse fahren, gingen die Plätze an sie - um Innsbruck klumpten
 * die Punkte, und im Rest des Feldes fehlten die Züge. Wie viele Punkte es
 * insgesamt sind, ändert sich nicht (bis zu 16 Felder zu je 40).
 *
 * @param string[] $products die Auswahl des Nutzers, leer = alles
 * @return array{0:string[],1:?string} Verkehrsmittel (leer = alles), Hinweis
 */
function liveTrainProducts(array $products, float $south, float $west, float $north, float $east): array
{
    if ($products !== []) {
        return [$products, null];
    }
    $fern = ['highspeed', 'longdistance', 'night'];
    if (($north - $south) > LIVE_LONG_DISTANCE_DEG[0] || ($east - $west) > LIVE_LONG_DISTANCE_DEG[1]) {
        return [$fern, 'Regionalzüge, S-Bahnen und Busse erscheinen beim Hineinzoomen.'];
    }
    if (count(liveTrainCells($south, $west, $north, $east)) > 1) {
        return [[...$fern, 'regional', 'suburban'], 'Busse, Trams und U-Bahnen erscheinen beim Hineinzoomen.'];
    }
    return [[], null];
}

/**
 * Das Raster für die Live-Positionen: ein Feld je LIVE_TRAINS_CELL_DEG,
 * höchstens 4 x 4. Bei Stadt- und Regionalzoom bleibt es ein Feld.
 *
 * @return array<int,array{0:float,1:float,2:float,3:float}> süd, west, nord, ost
 */
function liveTrainCells(float $south, float $west, float $north, float $east): array
{
    $zeilen = max(1, min(4, (int) ceil(($north - $south) / LIVE_TRAINS_CELL_DEG[0])));
    $spalten = max(1, min(4, (int) ceil(($east - $west) / LIVE_TRAINS_CELL_DEG[1])));
    $dLat = ($north - $south) / $zeilen;
    $dLon = ($east - $west) / $spalten;
    $out = [];
    for ($r = 0; $r < $zeilen; $r++) {
        for ($c = 0; $c < $spalten; $c++) {
            $out[] = [$south + $r * $dLat, $west + $c * $dLon, $south + ($r + 1) * $dLat, $west + ($c + 1) * $dLon];
        }
    }
    return $out;
}

/**
 * Der komplette Lauf eines Zuges mit Halten und Verspätung.
 * Kurz gecacht - Echtzeitdaten ändern sich, aber nicht im Sekundentakt.
 */
function handleTrainDetails(Http $http, array $config, Cache $cache): void
{
    // DREI QUELLEN für einen Zuglauf. HAFAS über die jid ist der Normalfall.
    // Wo die fehlt - U-Bahn, Tram und Bus in München, deren Fahrplan von der
    // DB oder der MVG kommt -, springen die DB mit ihrer journeyId und die
    // MVG mit ihrer Abfahrtstafel ein. Die Antwort hat in allen drei Fällen
    // dasselbe Format, die Live-Verfolgung merkt keinen Unterschied.
    $dbId = trim((string) ($_GET['db'] ?? ''));
    if ($dbId !== '') {
        if (strlen($dbId) > 600) {
            fail('Parameter "db" ist ungültig.', 400);
        }
        $key = 'jddb:' . md5($dbId);
        $cached = $cache->get($key, 30);
        if ($cached !== null) {
            ok(['train' => $cached, 'cached' => true]);
        }
        $res = (new DbVendo($http, $config['providers']['db']))->trip($dbId);
        if (!$res['ok']) {
            fail('Zuglauf bei der DB nicht verfügbar: ' . $res['error'], 502);
        }
        $cache->set($key, $res['data']);
        ok(['train' => $res['data'], 'cached' => false]);
    }

    // Schweiz: Prognose der SBB über transport.opendata.ch, wenn HAFAS für
    // einen Schweizer Zug nur den Fahrplan kennt. Siehe SwissOpenData.
    $chFrom = trim((string) ($_GET['chFrom'] ?? ''));
    if ($chFrom !== '') {
        $leg = [
            'from' => $chFrom,
            'to'   => trim((string) ($_GET['chTo'] ?? '')),
            'cat'  => trim((string) ($_GET['cat'] ?? '')),
            'dir'  => mb_substr(trim((string) ($_GET['dir'] ?? '')), 0, 80),
            'dep'  => trim((string) ($_GET['dep'] ?? '')),
            'arr'  => trim((string) ($_GET['arr'] ?? '')),
            'num'  => trim((string) ($_GET['num'] ?? '')),
        ];
        if (!preg_match('/^85\d{5}$/', $leg['from']) || !preg_match('/^85\d{5}$/', $leg['to'])
            || !preg_match('/^[A-Za-z]{0,5}$/', $leg['cat']) || !preg_match('/^\d{0,6}$/', $leg['num'])
            || strtotime($leg['dep']) === false || strtotime($leg['arr']) === false) {
            fail('Parameter für die Schweizer Echtzeit ungültig.', 400);
        }
        if (($config['providers']['swiss']['enabled'] ?? false) !== true) {
            fail('Die Schweizer Quelle ist abgeschaltet.', 400);
        }
        $key = 'jdch:' . md5(json_encode($leg));
        $cached = $cache->get($key, 30);
        if ($cached !== null) {
            ok(['train' => $cached, 'cached' => true]);
        }
        // Mit Schlüssel zuerst OJP (offiziell, über die Zugnummer, mit allen
        // Halten), sonst oder wenn OJP nichts findet opendata.ch.
        $res = ['ok' => false, 'error' => null, 'data' => []];
        $ojp = new SwissOjp($http, $config['providers']['swiss']);
        if ($ojp->isConfigured()) {
            $res = $ojp->trip($leg);
        }
        if (!$res['ok'] || empty($res['data']['hasRealtime'])) {
            $alt = (new SwissOpenData($http, $config['providers']['swiss']))->trip($leg);
            if ($alt['ok'] || !$res['ok']) {
                $res = $alt;
            }
        }
        if (!$res['ok']) {
            fail('Schweizer Echtzeit nicht verfügbar: ' . $res['error'], 502);
        }
        $cache->set($key, $res['data']);
        ok(['train' => $res['data'], 'cached' => false]);
    }

    $mvgFrom = trim((string) ($_GET['mvgFrom'] ?? ''));
    if ($mvgFrom !== '') {
        $leg = [
            'from'     => $mvgFrom,
            'to'       => trim((string) ($_GET['mvgTo'] ?? '')),
            'line'     => trim((string) ($_GET['line'] ?? '')),
            'dep'      => trim((string) ($_GET['dep'] ?? '')),
            'arr'      => trim((string) ($_GET['arr'] ?? '')),
            'fromName' => trim((string) ($_GET['fromName'] ?? '')),
            'toName'   => trim((string) ($_GET['toName'] ?? '')),
        ];
        if (($config['providers']['mvg']['enabled'] ?? false) !== true) {
            fail('MVG-Provider ist abgeschaltet.', 400);
        }
        // STATT DER KENNUNG EIN PUNKT ("@48.2,11.6"): ein Abschnitt aus der
        // DB-Suche kennt nur DB-Halte. Hat die DB für ihn keine Ist-Zeiten -
        // bei der U6 der Normalfall -, fragt die Live-Verfolgung die Tafel
        // der nächstgelegenen Haltestelle (siehe mvgStationNear()).
        foreach (['from', 'to'] as $k) {
            if (preg_match('/^@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)$/', $leg[$k], $m)) {
                if (!Mvg::inArea((float) $m[1], (float) $m[2])) {
                    fail('Der Halt liegt nicht im MVG-Netz.', 400);
                }
                $id = mvgStationNear($http, $config, $cache, (float) $m[1], (float) $m[2]);
                if ($id === null) {
                    fail('Keine MVG-Haltestelle in der Nähe.', 404);
                }
                $leg[$k] = $id;
            }
        }
        foreach (['from', 'to'] as $k) {
            if (!preg_match('/^[A-Za-z0-9:_-]{3,60}$/', $leg[$k])) {
                fail('MVG-Halt ungültig.', 400);
            }
        }
        if ($leg['line'] === '' || $leg['dep'] === '' || $leg['arr'] === '') {
            fail('Parameter "line", "dep" und "arr" sind erforderlich.', 400);
        }
        $key = 'jdmvg:' . md5(json_encode($leg));
        $cached = $cache->get($key, 30);
        if ($cached !== null) {
            ok(['train' => $cached, 'cached' => true]);
        }
        // Erst die Auskunft des MVV: sie hat für jede Fahrt eine Prognose,
        // die MVG-Tafel nur für einzelne (siehe MvvEfa). Die MVG bleibt der
        // Rückfall, wenn die EFA nicht antwortet oder nichts weiß.
        $efa = new MvvEfa($http, $config['providers']['mvv'] ?? []);
        if ($efa->isEnabled()) {
            $res = $efa->trip($leg);
            if ($res['ok'] && !empty($res['data']['hasRealtime'])) {
                $cache->set($key, $res['data']);
                ok(['train' => $res['data'], 'cached' => false]);
            }
        }
        $res = (new Mvg($http, $config['providers']['mvg']))->trip($leg);
        if (!$res['ok']) {
            fail('Echtzeit der MVG nicht verfügbar: ' . $res['error'], 502);
        }
        $cache->set($key, $res['data']);
        ok(['train' => $res['data'], 'cached' => false]);
    }

    // Großbritannien: Echtzeit von National Rail (Darwin, Schlüssel nötig),
    // über die Abfahrtstafel am Einstieg. Ein- und Ausstieg kommen als Lage,
    // weil Darwin die Bahnhöfe nur über CRS-Codes kennt (GreatBritainDarwin).
    $gbFrom = trim((string) ($_GET['gbFrom'] ?? ''));
    if ($gbFrom !== '') {
        $punkt = '/^(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)$/';
        $dep = trim((string) ($_GET['dep'] ?? ''));
        if (!preg_match($punkt, $gbFrom, $a) || !preg_match($punkt, trim((string) ($_GET['gbTo'] ?? '')), $b)
            || strtotime($dep) === false) {
            fail('Parameter für die britische Echtzeit ungültig.', 400);
        }
        $gb = new GreatBritainDarwin($http, $config['providers']['gb'] ?? [], $cache);
        if (!$gb->isConfigured()) {
            fail('Die britische Quelle hat keinen Schlüssel.', 400);
        }
        $leg = ['from' => [(float) $a[1], (float) $a[2]], 'to' => [(float) $b[1], (float) $b[2]], 'dep' => $dep];
        $key = 'jdgb:' . md5(json_encode($leg));
        $cached = $cache->get($key, 30);
        if ($cached !== null) {
            ok(['train' => $cached, 'cached' => true]);
        }
        $res = $gb->trip($leg);
        if (!$res['ok']) {
            fail('Britische Echtzeit nicht verfügbar: ' . $res['error'], 502);
        }
        $cache->set($key, $res['data']);
        ok(['train' => $res['data'], 'cached' => false]);
    }

    // Niederlande: Echtzeit und GPS-Position der NS (Schlüssel nötig), über
    // die Zugnummer und die Planabfahrt am ersten niederländischen Halt.
    $nlNum = trim((string) ($_GET['nlNum'] ?? ''));
    if ($nlNum !== '') {
        $dep = trim((string) ($_GET['dep'] ?? ''));
        if (!preg_match('/^\d{1,6}$/', $nlNum) || strtotime($dep) === false) {
            fail('Parameter für die niederländische Echtzeit ungültig.', 400);
        }
        $ns = new NetherlandsNs($http, $config['providers']['ns'] ?? [], $cache);
        if (!$ns->isConfigured()) {
            fail('Die niederländische Quelle hat keinen Schlüssel.', 400);
        }
        $leg = ['num' => $nlNum, 'dep' => $dep];
        $key = 'jdnl:' . md5(json_encode($leg));
        $cached = $cache->get($key, 30);
        if ($cached !== null) {
            ok(['train' => $cached, 'cached' => true]);
        }
        $res = $ns->trip($leg);
        if (!$res['ok']) {
            fail('Niederländische Echtzeit nicht verfügbar: ' . $res['error'], 502);
        }
        $cache->set($key, $res['data']);
        ok(['train' => $res['data'], 'cached' => false]);
    }

    // Frankreich: Echtzeit der SNCF aus dem offenen GTFS-RT-Feed, über die
    // Zugnummer und die Planabfahrt am ersten französischen Halt (siehe
    // FranceSncf). Der Feed gilt für alle eine Minute; die Antwort hier
    // dreißig Sekunden.
    $frNum = trim((string) ($_GET['frNum'] ?? ''));
    if ($frNum !== '') {
        $dep = trim((string) ($_GET['dep'] ?? ''));
        if (!preg_match('/^\d{1,6}$/', $frNum) || strtotime($dep) === false) {
            fail('Parameter für die französische Echtzeit ungültig.', 400);
        }
        $fr = new FranceSncf($http, $config['providers']['france'] ?? [], $cache);
        if (!$fr->isEnabled()) {
            fail('Die französische Quelle ist abgeschaltet.', 400);
        }
        $leg = ['num' => $frNum, 'dep' => $dep];
        $key = 'jdfr:' . md5(json_encode($leg));
        $cached = $cache->get($key, 30);
        if ($cached !== null) {
            ok(['train' => $cached, 'cached' => true]);
        }
        $res = $fr->trip($leg);
        if (!$res['ok']) {
            fail('Französische Echtzeit nicht verfügbar: ' . $res['error'], 502);
        }
        $cache->set($key, $res['data']);
        ok(['train' => $res['data'], 'cached' => false]);
    }

    // Belgien: Echtzeit der SNCB über iRail, wenn HAFAS für einen
    // belgischen Abschnitt nur den Fahrplan kennt. Ein- und Ausstieg kommen
    // als Lage, nicht als Kennung - HAFAS und iRail nummerieren die
    // Bahnhöfe verschieden (siehe BelgiumIrail).
    $beFrom = trim((string) ($_GET['beFrom'] ?? ''));
    if ($beFrom !== '') {
        $punkt = '/^(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)$/';
        $num = trim((string) ($_GET['num'] ?? ''));
        $dep = trim((string) ($_GET['dep'] ?? ''));
        $arr = trim((string) ($_GET['arr'] ?? ''));
        if (!preg_match($punkt, $beFrom, $a) || !preg_match($punkt, trim((string) ($_GET['beTo'] ?? '')), $b)
            || !preg_match('/^\d{0,6}$/', $num) || strtotime($dep) === false || strtotime($arr) === false) {
            fail('Parameter für die belgische Echtzeit ungültig.', 400);
        }
        $be = new BelgiumIrail($http, $config['providers']['belgium'] ?? [], $cache);
        if (!$be->isEnabled()) {
            fail('Die belgische Quelle ist abgeschaltet.', 400);
        }
        $leg = ['num' => $num, 'dep' => $dep, 'arr' => $arr,
            'fromLat' => (float) $a[1], 'fromLon' => (float) $a[2], 'toLat' => (float) $b[1], 'toLon' => (float) $b[2]];
        $key = 'jdbe:' . md5(json_encode($leg));
        $cached = $cache->get($key, 30);
        if ($cached !== null) {
            ok(['train' => $cached, 'cached' => true]);
        }
        $res = $be->trip($leg);
        if (!$res['ok']) {
            fail('Belgische Echtzeit nicht verfügbar: ' . $res['error'], 502);
        }
        $cache->set($key, $res['data']);
        ok(['train' => $res['data'], 'cached' => false]);
    }

    $jid = trim((string) ($_GET['jid'] ?? ''));
    if ($jid === '') {
        fail('Parameter "jid", "db", "mvgFrom", "beFrom", "frNum" oder "nlNum" fehlt.', 400);
    }

    // U-Bahn und Tram in München, nach Fahrplan gerechnet (siehe MvgRail):
    // der Lauf steht in den eigenen Daten, gefragt wird niemand.
    if (str_starts_with($jid, 'mvgplan:')) {
        $rail = MvgRail::load(__DIR__ . '/data/mvg_rail.json');
        $lauf = $rail?->run($jid);
        if ($lauf === null) {
            fail('Fahrt nicht mehr im Fahrplan.', 404);
        }
        ok(['train' => mvgPlanRealtime($http, $config, $cache, $jid, $lauf), 'cached' => false]);
    }

    // Die Pünktlichkeitshistorie kommt NICHT in den Cache: sie wächst mit
    // jedem beobachteten Zug, und aus einer gecachten Antwort wäre sie eine
    // Minute lang veraltet. Sie ist ohnehin nur ein Dateilesevorgang, also
    // wird sie auf beiden Wegen frisch angehängt.
    //
    // Vorher hing sie an $t, gecacht wurde aber $res['data'] - dieselbe
    // Anfrage lieferte die Historie deshalb beim ersten Aufruf mit und
    // sechzig Sekunden lang danach nicht mehr.
    $historie = static function (array $t) use ($config, $http, $cache): array {
        $num = trim((string) ($t['trainNumber'] ?? ''));
        $cat = trim((string) ($t['category'] ?? ''));
        if ($num === '' || $cat === '') {
            return $t;
        }
        $stats = (new Punctuality((string) $config['cache_dir']))->stats($cat, $num);
        if ($stats !== null) {
            $stats['days'] = withArchiveDays($http, $cache, $config, $cat, $num, $stats['days'] ?? []);
            $t['history'] = $stats;
        }
        return $t;
    };

    $key    = 'jd:' . md5($jid);
    $cached = $cache->get($key, 60);
    if ($cached !== null) {
        ok(['train' => $historie($cached), 'cached' => true]);
    }

    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    $res  = $oebb->journeyDetails($jid);

    if (!$res['ok']) {
        fail('Zugdetails nicht verfügbar: ' . $res['error'], 502);
    }

    // Beobachtete Verspätung in die eigene Statistik aufnehmen. So füllt
    // sich die Historie mit der Nutzung, ohne dass jemand Daten einkaufen
    // muss. Nur hier, nicht im Cache-Zweig: sonst zählte dieselbe Fahrt bei
    // jedem Kartenklick erneut.
    $t = $res['data'];
    recordRunDelay($config, $t);

    $cache->set($key, $t);
    ok(['train' => $historie($t), 'cached' => false]);
}

/**
 * Die beobachtete Verspätung eines Zuglaufs in die eigene Statistik: am
 * Ziel, sobald der Zug angekommen ist - sonst die aktuelle. Dazu der Grund,
 * wenn der Lauf einen nennt. Vom Ansehen eines Zuglaufs und von der
 * täglichen Messung (DelayWatch).
 */
function recordRunDelay(array $config, array $t): void
{
    if (($t['hasRealtime'] ?? false) && ($t['trainNumber'] ?? '') !== '') {
        // Die Verspätung am Ziel, sobald der Zug angekommen ist - sonst die
        // aktuelle. Dazu der Grund, wenn der Lauf einen nennt.
        $letzter = $t['stops'][count($t['stops'] ?? []) - 1] ?? [];
        $angekommen = isset($letzter['arrivalReal']) && strtotime((string) $letzter['arrivalReal']) <= time();
        $wert = $angekommen && isset($letzter['delay']) ? (int) $letzter['delay'] : (int) ($t['delay'] ?? 0);
        $grund = null;
        foreach ((array) ($t['messages'] ?? []) as $m) {
            $text = trim((string) (is_array($m) ? ($m['text'] ?? '') : $m));
            if ($text !== '' && preg_match('/verspät|störung|reparatur|bauarbeit|personal|bereitstellung|polizei|notarzt|unwetter|signal|weiche|stellwerk|vorausfahrend|verzögerung/iu', $text)) {
                $grund = $text;
                break;
            }
        }
        (new Punctuality((string) $config['cache_dir']))->record(
            (string) $t['category'],
            (string) $t['trainNumber'],
            $wert,
            (string) (($t['stops'][0]['departure'] ?? null) ?? date('Y-m-d')),
            $grund
        );
    }
}

/**
 * PÜNKTLICHKEIT EINES ZUGES ÜBER BIS ZU 31 TAGE - für den Monatsblick im
 * Reiter "Pünktlichkeit". Eigene Abfrage statt mit jeder Suche: dreißig
 * Archivtage je Zug kosten, und die meisten schauen nur die Woche an.
 * Antwort: {days: [{d, v?, r?, x?, src?}]} - x = fiel aus.
 */
function handlePunctuality(Http $http, array $config, Cache $cache): void
{
    $cat = trim((string) ($_GET['cat'] ?? ''));
    $num = trim((string) ($_GET['num'] ?? ''));
    $n = max(7, min(31, (int) ($_GET['days'] ?? 30)));
    if ($cat === '' || !preg_match('/^[0-9A-Za-z]{1,8}$/', $num)) {
        fail('Parameter "cat" und "num" fehlen.', 400);
    }
    $key = "punct3:$cat:$num:$n:" . date('Y-m-d');
    $hit = $cache->get($key, 1800);
    if (is_array($hit)) {
        ok(['days' => $hit, 'cached' => true]);
    }
    $eigene = (new Punctuality((string) $config['cache_dir']))->ownDays($cat, $num, $n);
    $tage = withArchiveDays($http, $cache, $config, $cat, $num, $eigene, $n);
    $cache->set($key, $tage);
    ok(['days' => $tage, 'cached' => false]);
}

/**
 * Die Tage für das Verspätungsdiagramm: das DB-Archiv, die Schweizer
 * Ist-Daten und die Zuglaufdaten der ÖBB-Infrastruktur (jeder Zug, jeder
 * Tag, siehe DbDelayArchive) plus die eigenen Messungen. Nur für Züge mit
 * Nummer.
 */
function withArchiveDays(Http $http, Cache $cache, array $config, string $cat, string $num, array $eigene, int $n = 7): array
{
    if (($config['providers']['delayarchive']['enabled'] ?? true) !== true || trim($num) === '') {
        return $eigene;
    }
    try {
        // Mit Ausfällen ({d, x: 1}): "fiel aus" steht im Diagramm.
        $archiv = (new DbDelayArchive($http, $cache, $config['providers']['delayarchive'] ?? []))
            ->daysWithCancellations($cat, $num, $n);
    } catch (Throwable) {
        return $eigene;
    }
    return DbDelayArchive::merge($eigene, $archiv);
}

/**
 * Gleise der Münchner U-Bahn aus der MVG-Abfahrtstafel.
 *
 * Die DB nennt für U-Bahn-Abschnitte kein Gleis (Garching -> Hbf: U6, U5,
 * beide ohne), die MVG-Tafel schon. Am Einstieg findet sich die Bahn über
 * Linie und Planminute, am Ausstieg über dieselbe Fahrtnummer - ihre
 * Abfahrt dort ist die Ankunft. An einer Endstation fährt sie nicht weiter;
 * dort gilt das Gleis, von dem die Linie danach wieder abfährt, wenn es
 * eindeutig ist (siehe unten).
 *
 * Nur für die nächsten drei Stunden: weiter reicht die Tafel nicht. Je
 * Haltestelle und 10-Minuten-Fenster eine Tafel (nur U-Bahn), eine Minute
 * gemerkt, alle parallel.
 */
function withMvgPlatforms(Http $http, array $config, Cache $cache, array $journeys): array
{
    if (($config['providers']['mvg']['enabled'] ?? false) !== true) {
        return $journeys;
    }
    $mvg = new Mvg($http, $config['providers']['mvg']);
    $jetzt = time();
    $norm = static fn($l): string => mb_strtolower(str_replace(' ', '', (string) $l));
    $istU = static fn(array $l): bool => ($l['mode'] ?? '') === 'train'
        && (strtoupper(trim((string) ($l['category'] ?? ''))) === 'U' || preg_match('/^U\s*\d/i', (string) ($l['line'] ?? $l['name'] ?? '')));

    // Die U-Bahn-Haltestelle der MVG zu einem Halt (30 Tage gemerkt).
    $gidOf = static function (array $o) use ($mvg, $cache): ?string {
        if (!is_numeric($o['lat'] ?? null) || !is_numeric($o['lon'] ?? null)
            || !Mvg::inArea((float) $o['lat'], (float) $o['lon'])) {
            return null;
        }
        $ukey = sprintf('mvgustation:%.4f,%.4f', $o['lat'], $o['lon']);
        $hit = $cache->get($ukey, 30 * 86400);
        if (is_array($hit)) {
            return $hit['gid'] !== '' ? $hit['gid'] : null;
        }
        $gid = $mvg->nearestWith((float) $o['lat'], (float) $o['lon']);
        $cache->set($ukey, ['gid' => $gid ?? '']);
        return $gid;
    };

    // 1. Welche Seiten brauchen ein Gleis, und welche Tafel dafür?
    $offen = [];   // [i, k, seite, tafel, zeit]
    $tafeln = [];  // tafel => [gid, versatz]
    $fern = [];    // "i:k" => [von, nach, Abfahrt] - weiter weg als die Tafel reicht
    foreach ($journeys as $i => $j) {
        foreach ($j['legs'] ?? [] as $k => $l) {
            if (!$istU($l)) {
                continue;
            }
            // WEITER ALS DREI STUNDEN reicht die Tafel nicht. Dann fragt die
            // MVG-Routensuche dieselbe Fahrt an - sie nennt die Gleise aus
            // dem Fahrplan, an Ein- und Ausstieg. Vorher fehlten sie bei
            // jeder Suche für später (Garching -> Hbf am Nachmittag).
            $ab = strtotime((string) ($l['departure'] ?? ''));
            $fehlt = trim((string) ($l['from']['platform'] ?? '')) === '' || trim((string) ($l['to']['platform'] ?? '')) === '';
            if ($fehlt && $ab !== false && $ab > $jetzt + 3 * 3600 && $ab < $jetzt + 14 * 86400) {
                $von = $gidOf($l['from'] ?? []);
                $nach = $gidOf($l['to'] ?? []);
                if ($von !== null && $nach !== null && $von !== $nach) {
                    $fern["$i:$k"] = [$von, $nach, $ab];
                }
                continue;
            }
            foreach (['from' => 'departure', 'to' => 'arrival'] as $seite => $feld) {
                $o = $l[$seite] ?? [];
                $t = strtotime((string) ($l[$feld] ?? $o[$feld] ?? ''));
                if (trim((string) ($o['platform'] ?? '')) !== '' || $t === false
                    || $t < $jetzt - 300 || $t > $jetzt + 3 * 3600) {
                    continue;
                }
                $gid = $gidOf($o);
                if ($gid === null) {
                    continue;
                }
                $versatz = intdiv(max(0, intdiv($t - $jetzt, 60) - 2), 10) * 10;
                $tafel = "$gid@$versatz";
                $tafeln[$tafel] = [$gid, $versatz];
                $offen[] = [$i, $k, $seite, $tafel, $t];
            }
        }
    }
    $journeys = mvgPlatformsFromRoutes($mvg, $cache, $journeys, $fern, $norm);
    if ($offen === []) {
        return $journeys;
    }

    // 2. Tafeln holen (gemerkte zuerst).
    $daten = [];
    $fehlt = [];
    foreach ($tafeln as $tafel => $q) {
        $hit = $cache->get('mvgboardu:' . $tafel, 60);
        if (is_array($hit)) {
            $daten[$tafel] = $hit;
        } else {
            $fehlt[$tafel] = $q;
        }
    }
    foreach ($mvg->boards($fehlt) as $tafel => $liste) {
        if ($liste !== null) {
            $cache->set('mvgboardu:' . $tafel, $liste);
            $daten[$tafel] = $liste;
        }
    }

    // 3. Zuordnen: erst die Einstiege (sie liefern die Fahrtnummer), dann die Ausstiege.
    $fahrt = []; // "i:k" => tripCode
    usort($offen, static fn($a, $b) => ($a[2] === 'from' ? 0 : 1) <=> ($b[2] === 'from' ? 0 : 1));
    foreach ($offen as [$i, $k, $seite, $tafel, $t]) {
        $linie = $norm($journeys[$i]['legs'][$k]['line'] ?? $journeys[$i]['legs'][$k]['name'] ?? '');
        // Richtung zählt: an Odeonsplatz fährt die U5 nach Laimer Platz
        // (Gl. 1) und nach Neuperlach Süd (Gl. 2) eine Minute auseinander.
        $richtung = $norm($journeys[$i]['legs'][$k]['direction'] ?? '');
        $code = $fahrt["$i:$k"] ?? null;
        $treffer = null;
        foreach ($daten[$tafel] ?? [] as $d) {
            if ($norm($d['line'] ?? '') !== $linie || ($d['platform'] ?? null) === null) {
                continue;
            }
            if ($seite === 'to' && $code !== null && ($d['tripCode'] ?? '') !== '' && $d['tripCode'] !== $code) {
                continue;
            }
            $dRichtung = $norm($d['direction'] ?? '');
            if ($code === null && $richtung !== '' && $dRichtung !== ''
                && !str_contains($richtung, $dRichtung) && !str_contains($dRichtung, $richtung)) {
                continue;
            }
            $p = strtotime((string) ($d['planned'] ?? ''));
            if ($p !== false && abs($p - $t) <= ($seite === 'from' ? 90 : 150)) {
                $treffer = $d;
                break;
            }
        }
        // AN DER ENDSTATION fährt die Bahn nicht weiter und steht deshalb
        // nicht auf der Tafel - die U6 nach Klinikum Großhadern hatte nie
        // ein Endgleis. Sie wendet dort aber und fährt vom selben Gleis
        // wieder ab. Fahren alle Bahnen der Linie in der Viertelstunde nach
        // der Ankunft vom selben Gleis (Großhadern: immer Gl. 1), ist es
        // dieses. Wechseln sie (Garching-Forschungszentrum im dichten Takt:
        // 1, 2, 1, 2), bleibt das Gleis offen - lieber keins als ein
        // falsches.
        if ($treffer === null && $seite === 'to') {
            $gleise = [];
            foreach ($daten[$tafel] ?? [] as $d) {
                $p = strtotime((string) ($d['planned'] ?? ''));
                if ($norm($d['line'] ?? '') === $linie && ($d['platform'] ?? null) !== null
                    && $p !== false && $p >= $t && $p <= $t + 15 * 60) {
                    $gleise[(string) $d['platform']] = $d;
                }
            }
            if (count($gleise) === 1) {
                $treffer = reset($gleise);
            }
        }
        if ($treffer === null) {
            continue;
        }
        if ($seite === 'from' && ($treffer['tripCode'] ?? '') !== '') {
            $fahrt["$i:$k"] = (string) $treffer['tripCode'];
        }
        $journeys[$i]['legs'][$k][$seite]['platform'] = (string) $treffer['platform'];
        $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'mvg';
    }
    return $journeys;
}

/**
 * U-Bahn-Gleise aus der MVG-Routensuche, für Fahrten jenseits der Tafel.
 *
 * Je Abschnitt eine Suche von seiner Einstiegs- zu seiner Ausstiegs-
 * haltestelle zur Abfahrtszeit, alle parallel, einen Tag gemerkt. Treffer
 * ist die Fahrt derselben Linie mit derselben Abfahrtsminute (±90 s).
 *
 * @param array<string, array{0:string,1:string,2:int}> $fern "i:k" => [von, nach, Abfahrt]
 */
function mvgPlatformsFromRoutes(Mvg $mvg, Cache $cache, array $journeys, array $fern, callable $norm): array
{
    if ($fern === []) {
        return $journeys;
    }
    $daten = [];
    $fragen = [];
    foreach ($fern as $ik => [$von, $nach, $ab]) {
        $key = 'mvgroutegl:' . $von . '|' . $nach . '|' . $ab;
        $hit = $cache->get($key, 86400);
        if (is_array($hit)) {
            $daten[$ik] = $hit;
        } else {
            $fragen[$ik] = [$von, $nach, gmdate('Y-m-d\TH:i:00.000\Z', $ab - 120), false];
        }
    }
    foreach (array_chunk($fragen, 8, true) as $teil) {
        foreach ($mvg->routesMany($teil, 6) as $ik => $res) {
            if (!($res['ok'] ?? false)) {
                continue;
            }
            [$von, $nach, $ab] = $fern[$ik];
            $legs = [];
            foreach ($res['data'] ?? [] as $j) {
                foreach ($j['legs'] ?? [] as $l) {
                    if (($l['from']['id'] ?? '') === 'mvg:' . $von) {
                        $legs[] = [
                            'line' => (string) ($l['line'] ?? $l['name'] ?? ''),
                            'dep'  => strtotime((string) ($l['departure'] ?? '')) ?: 0,
                            'from' => $l['from']['platform'] ?? null,
                            'to'   => ($l['to']['id'] ?? '') === 'mvg:' . $nach ? ($l['to']['platform'] ?? null) : null,
                        ];
                    }
                }
            }
            $cache->set('mvgroutegl:' . $von . '|' . $nach . '|' . $ab, $legs);
            $daten[$ik] = $legs;
        }
    }
    foreach ($daten as $ik => $legs) {
        [$i, $k] = array_map('intval', explode(':', (string) $ik));
        $leg = $journeys[$i]['legs'][$k] ?? null;
        if ($leg === null) {
            continue;
        }
        $ab = $fern[$ik][2];
        $linie = $norm($leg['line'] ?? $leg['name'] ?? '');
        foreach ($legs as $m) {
            if ($norm($m['line']) !== $linie || abs($m['dep'] - $ab) > 90) {
                continue;
            }
            foreach (['from', 'to'] as $seite) {
                if (trim((string) ($leg[$seite]['platform'] ?? '')) === '' && ($m[$seite] ?? null) !== null && $m[$seite] !== '') {
                    $journeys[$i]['legs'][$k][$seite]['platform'] = (string) $m[$seite];
                    $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'mvg';
                }
            }
            break;
        }
    }
    return $journeys;
}

/**
 * DELFI-Sollfahrplan (bin/delfi_import.py): fehlende Gleise nach Zugnummer
 * und Koordinate, und an Umstiegen die Gehzeit von Gleis zu Gleis aus dem
 * offiziellen Wegenetz des Bahnhofs - als transferWalkSec am abgehenden
 * Zug. Die App zieht sie statt pauschaler zwei Minuten vom Puffer ab.
 */
/**
 * Ausstieg links oder rechts, in Fahrtrichtung - an jedem Ausstieg eines
 * Zuges (`to.exitSide`: links, rechts, beidseitig).
 *
 * Keine Auskunft nennt die Seite. bin/build_exit_sides.py legt sie je Gleis
 * aus OpenStreetMap ab: in welcher Richtung das Gleis liegt und auf welcher
 * Seite der Bahnsteig. Hier kommt die Fahrtrichtung dazu - aus dem
 * Streckenverlauf die Stelle gut 300 m vor dem Halt, sonst der Halt davor.
 *
 * LIEBER NICHTS ALS FALSCH: Steht die Anfahrt quer zum Gleis (60 bis 120
 * Grad), lässt sich die Richtung nicht sicher sagen - dann bleibt das Feld
 * leer. Eine falsche Seite wäre schlimmer als keine.
 */
function withExitSides(array $journeys): array
{
    static $seiten = null;
    if ($seiten === null) {
        $seiten = json_decode((string) @file_get_contents(__DIR__ . '/data/exit_sides.json'), true) ?: [];
        // Teilbahnhöfe wie "München Hbf Gl.5-10" (8098262) unter dem
        // Hauptbahnhof - dieselbe Liste wie bei den Wegenetzen.
        $alias = json_decode((string) @file_get_contents(__DIR__ . '/data/walks/aliases.json'), true) ?: [];
        foreach ($alias as $von => $nach) {
            if (!isset($seiten[$von]) && isset($seiten[$nach])) {
                $seiten[$von] = $seiten[$nach];
            }
        }
    }
    if ($seiten === []) {
        return $journeys;
    }
    foreach ($journeys as $ji => $j) {
        foreach (($j['legs'] ?? []) as $li => $leg) {
            if (($leg['mode'] ?? '') !== 'train') {
                continue;
            }
            $seite = exitSide($leg, $seiten);
            if ($seite !== null) {
                $journeys[$ji]['legs'][$li]['to']['exitSide'] = $seite;
            }
        }
    }
    return $journeys;
}

/** Siehe withExitSides(). */
function exitSide(array $leg, array $seiten): ?string
{
    $to = $leg['to'] ?? [];
    $gleise = $seiten[(string) ($to['id'] ?? '')] ?? null;
    $gleis = trim((string) ($to['platformReal'] ?? $to['platform'] ?? ''));
    if ($gleise === null || $gleis === '' || !is_numeric($to['lat'] ?? null) || !is_numeric($to['lon'] ?? null)) {
        return null;
    }
    $eintrag = $gleise[trackWithoutSectors($gleis, $gleise)] ?? null;
    if (!is_array($eintrag) || count($eintrag) < 2) {
        return null;
    }
    $ziel = [(float) $to['lat'], (float) $to['lon']];
    $kx = cos(deg2rad($ziel[0]));
    $meter = static fn(array $a, array $b): float =>
        hypot(($a[0] - $b[0]) * 111320, ($a[1] - $b[1]) * 111320 * $kx);

    // Woher kommt der Zug? Vom Ende des Streckenverlaufs rückwärts die
    // erste Stelle, die 300 m vor dem Halt liegt (höchstens 5 km).
    $von = null;
    $geo = $leg['geometry'] ?? [];
    if (is_array($geo) && count($geo) > 1) {
        $ende = null;
        for ($i = count($geo) - 1; $i >= 0; $i--) {
            $p = [(float) ($geo[$i][0] ?? 0), (float) ($geo[$i][1] ?? 0)];
            $d = $meter($p, $ziel);
            if ($ende === null) {
                if ($d > 1000) {
                    continue; // der Verlauf reicht über den Halt hinaus
                }
                $ende = $i;
            }
            if ($d >= 300) {
                $von = $d <= 5000 ? $p : null;
                break;
            }
        }
    }
    if ($von === null) {
        $halte = array_values(array_filter($leg['stops'] ?? [],
            static fn($h) => is_numeric($h['lat'] ?? null) && is_numeric($h['lon'] ?? null)));
        for ($i = count($halte) - 1; $i >= 0; $i--) {
            $p = [(float) $halte[$i]['lat'], (float) $halte[$i]['lon']];
            if ($meter($p, $ziel) >= 300) {
                $von = $p;
                break;
            }
        }
        if ($von === null && is_numeric($leg['from']['lat'] ?? null) && is_numeric($leg['from']['lon'] ?? null)) {
            $von = [(float) $leg['from']['lat'], (float) $leg['from']['lon']];
        }
    }
    if ($von === null || $meter($von, $ziel) < 300) {
        return null;
    }
    $richtung = fmod(rad2deg(atan2(($ziel[1] - $von[1]) * $kx, $ziel[0] - $von[0])) + 360, 360);
    $abweichung = abs(fmod($richtung - (float) $eintrag[0] + 540, 360) - 180);
    if ($abweichung > 60 && $abweichung < 120) {
        return null;
    }
    if ($eintrag[1] === 'B') {
        return 'beidseitig';
    }
    $links = $eintrag[1] === 'L';
    if ($abweichung >= 120) {
        $links = !$links;
    }
    return $links ? 'links' : 'rechts';
}

function withDelfi(array $journeys): array
{
    $delfi = new DelfiData(__DIR__ . '/data/delfi');
    if (!$delfi->isAvailable()) {
        return $journeys;
    }
    $ort = static fn($o): ?array => is_numeric($o['lat'] ?? null) && is_numeric($o['lon'] ?? null)
        ? [(float) $o['lat'], (float) $o['lon']] : null;
    foreach ($journeys as $i => $j) {
        $vorher = null; // Index des letzten Zuges
        foreach ($j['legs'] ?? [] as $k => $l) {
            if (($l['mode'] ?? '') !== 'train') {
                continue;
            }
            foreach (['from', 'to'] as $seite) {
                $p = $ort($l[$seite] ?? null);
                if ($p !== null && trim((string) ($l[$seite]['platform'] ?? '')) === '') {
                    $gl = $delfi->platform((string) ($l['trainNumber'] ?? ''), $p[0], $p[1]);
                    if ($gl !== null) {
                        $journeys[$i]['legs'][$k][$seite]['platform'] = $gl;
                        $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'delfi';
                    }
                }
            }
            if ($vorher !== null) {
                $an = $journeys[$i]['legs'][$vorher]['to'] ?? [];
                $ab = $journeys[$i]['legs'][$k]['from'] ?? [];
                $pa = $ort($an);
                $pb = $ort($ab);
                // Bei einem Gleiswechsel das neue Gleis.
                $glA = trim((string) ($an['platformReal'] ?? $an['platform'] ?? ''));
                $glB = trim((string) ($ab['platformReal'] ?? $ab['platform'] ?? ''));
                // U-Bahn-Gleise sind keine DB-Gleise: "1" ist am Hbf auch
                // die S-Bahn tief. Dafür gilt das Wegenetz nicht.
                $u = static fn(array $l): bool => strtoupper(trim((string) ($l['category'] ?? ''))) === 'U'
                    || preg_match('/^U\s*\d/i', (string) ($l['line'] ?? $l['name'] ?? ''));
                if ($pa !== null && $pb !== null && $glA !== '' && $glB !== ''
                    && !$u($journeys[$i]['legs'][$vorher]) && !$u($l)
                    && hypot(($pa[0] - $pb[0]) * 111320, ($pa[1] - $pb[1]) * 75000) < 400) {
                    $w = $delfi->walk($pa[0], $pa[1], $glA, $glB);
                    if ($w !== null) {
                        $journeys[$i]['legs'][$k]['transferWalkSec'] = $w['seconds'];
                    }
                }
            }
            $vorher = $k;
        }
    }
    return $journeys;
}

/**
 * Gleise, die keine Quelle nennt, aus dem Fahrplan der letzten Tage
 * (DB-Archiv, siehe DbDelayArchive::platforms). Markiert mit
 * platformSource = 'archiv', damit die Anzeige "laut Fahrplan" sagen kann.
 * Nur deutsche Halte; fragt nur, wenn wirklich eines fehlt.
 */
function withArchivePlatforms(Http $http, array $config, Cache $cache, array $journeys): array
{
    if (($config['providers']['delayarchive']['enabled'] ?? true) !== true) {
        return $journeys;
    }
    $offen = [];
    $stellen = [];
    foreach ($journeys as $i => $j) {
        foreach ($j['legs'] ?? [] as $k => $l) {
            if (($l['mode'] ?? '') !== 'train') {
                continue;
            }
            $cat = trim((string) ($l['category'] ?? ''));
            $num = trim((string) ($l['trainNumber'] ?? ''));
            foreach (['from', 'to'] as $seite) {
                $eva = ltrim((string) ($l[$seite]['id'] ?? ''), '0');
                if ($cat !== '' && ctype_digit($num) && str_starts_with($eva, '80')
                    && trim((string) ($l[$seite]['platform'] ?? '')) === '') {
                    $offen["$cat $num"] = [$cat, $num];
                    $stellen[] = [$i, $k, $seite, "$cat $num", $eva];
                }
            }
        }
    }
    if ($offen === []) {
        return $journeys;
    }
    try {
        $gleise = (new DbDelayArchive($http, $cache, $config['providers']['delayarchive'] ?? []))
            ->platforms(array_values($offen));
    } catch (Throwable) {
        return $journeys;
    }
    foreach ($stellen as [$i, $k, $seite, $zug, $eva]) {
        $gl = $gleise[$zug][$eva] ?? null;
        if ($gl !== null && $gl !== '') {
            $journeys[$i]['legs'][$k][$seite]['platform'] = $gl;
            $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'archiv';
        }
    }
    return $journeys;
}

/**
 * Fehlt an einem Schweizer Halt (EVA 85…) das Gleis, das von der Tafel der
 * SBB (opendata.ch). Die ÖBB-Auskunft liefert es für DB-Züge in der Schweiz
 * oft nicht - der IC Schaffhausen-Stuttgart hatte überall ein Gleis außer
 * in Schaffhausen. Je Halt eine Stunde gemerkt, auch wenn nichts kam.
 */
function withSwissPlatforms(Http $http, array $config, Cache $cache, array $journeys): array
{
    $cfg = $config['providers']['swiss'] ?? [];
    if (($cfg['enabled'] ?? true) !== true) {
        return $journeys;
    }
    $wants = [];
    $stellen = [];
    $fertig = [];
    foreach ($journeys as $i => $j) {
        foreach ($j['legs'] ?? [] as $k => $l) {
            if (($l['mode'] ?? '') !== 'train') {
                continue;
            }
            foreach (['from' => 'departure', 'to' => 'arrival'] as $seite => $kind) {
                $id = ltrim((string) ($l[$seite]['id'] ?? ''), '0');
                $t = strtotime((string) ($l[$kind] ?? ''));
                if (!str_starts_with($id, '85') || strlen($id) !== 7 || $t === false
                    || trim((string) ($l[$seite]['platform'] ?? '')) !== '') {
                    continue;
                }
                $key = 'chgl2:' . $id . ':' . $kind . ':' . $t . ':' . ($l['trainNumber'] ?? '');
                $stellen[] = [$i, $k, $seite, $key];
                $alt = $cache->get($key, 3600);
                if (is_string($alt)) {
                    $fertig[$key] = $alt;
                    continue;
                }
                $wants[$key] = [
                    'id' => $id, 'kind' => $kind, 't' => $t,
                    'cat' => (string) ($l['category'] ?? ''),
                    'num' => (string) ($l['trainNumber'] ?? ''),
                    'dir' => (string) ($l['direction'] ?? ''),
                ];
            }
        }
    }
    if ($wants !== []) {
        try {
            $neu = (new SwissOpenData($http, $cfg))->platforms($wants);
        } catch (Throwable) {
            $neu = [];
        }
        foreach ($neu as $key => $gl) {
            $fertig[$key] = $gl;
            $cache->set($key, $gl);
        }
    }
    foreach ($stellen as [$i, $k, $seite, $key]) {
        $gl = $fertig[$key] ?? '';
        if ($gl !== '') {
            $journeys[$i]['legs'][$k][$seite]['platform'] = $gl;
            $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'sbb';
            // Auch im Halt des Zuglaufs, sonst zeigt die Halteliste keins.
            foreach ($journeys[$i]['legs'][$k]['stops'] ?? [] as $s => $stop) {
                if (($stop['id'] ?? null) === ($journeys[$i]['legs'][$k][$seite]['id'] ?? '')
                    && trim((string) ($stop['platform'] ?? '')) === '') {
                    $journeys[$i]['legs'][$k]['stops'][$s]['platform'] = $gl;
                }
            }
        }
    }
    return $journeys;
}

/**
 * Gleise von Flügelzügen. Fahren zwei Züge gekuppelt (RJX 562 und RJX 162
 * nach Salzburg, EN 40467 mit EC 463 nach Wien), nennt die ÖBB das Gleis
 * oft nur bei EINEM Teil - beim anderen fehlte es am Ziel ganz. Dann hilft
 * die Tafel des Bahnhofs: erst der eigene Zug dort, sonst das Gleis eines
 * Fernzugs zur selben Minute, wenn es genau eines gibt.
 *
 * Nur für Abschnitte ohne Gleis, höchstens sechs Tafeln je Suche, eine
 * Stunde gemerkt.
 */
function withCoupledPlatforms(Http $http, array $config, Cache $cache, array $journeys): array
{
    $stellen = [];
    $tafeln = [];
    foreach ($journeys as $i => $j) {
        foreach ($j['legs'] ?? [] as $k => $l) {
            if (($l['mode'] ?? '') !== 'train' || !CoupledPlatforms::longDistance((string) ($l['category'] ?? ''))) {
                continue;
            }
            foreach (['from' => 'departure', 'to' => 'arrival'] as $seite => $kind) {
                $id = ltrim((string) ($l[$seite]['id'] ?? ''), '0');
                $iso = (string) ($l[$kind] ?? '');
                if (!preg_match('/^\d{7}$/', $id) || $iso === '' || trim((string) ($l[$seite]['platform'] ?? '')) !== '') {
                    continue;
                }
                try {
                    $t = new DateTimeImmutable($iso);
                } catch (Throwable) {
                    continue;
                }
                $tafel = $id . '|' . $kind . '|' . $t->format('Y-m-d H:i');
                $stellen[] = [$i, $k, $seite, $tafel, (string) ($l['name'] ?? ''), $t->getTimestamp()];
                $tafeln[$tafel] = [$id, $kind, $t];
            }
        }
    }
    if ($stellen === []) {
        return $journeys;
    }
    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    $daten = [];
    foreach (array_slice($tafeln, 0, 6, true) as $tafel => [$id, $kind, $t]) {
        $key = 'flgl:' . $tafel;
        $hit = $cache->get($key, 3600);
        if (is_array($hit)) {
            $daten[$tafel] = $hit;
            continue;
        }
        $res = $oebb->stationBoard($id, $t->format('Y-m-d'), $t->format('H:i'), $kind === 'arrival', 2, 30);
        $daten[$tafel] = $res['ok'] ? array_map(static fn($e) => [
            'name' => $e['name'], 'category' => $e['category'], 'planned' => $e['planned'], 'platform' => $e['platform'],
        ], $res['data']) : [];
        $cache->set($key, $daten[$tafel]);
    }
    foreach ($stellen as [$i, $k, $seite, $tafel, $name, $zeit]) {
        $gl = CoupledPlatforms::pick($daten[$tafel] ?? [], $name, $zeit);
        if ($gl === null) {
            continue;
        }
        $journeys[$i]['legs'][$k][$seite]['platform'] = $gl;
        $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'board';
        foreach ($journeys[$i]['legs'][$k]['stops'] ?? [] as $s => $stop) {
            if (($stop['id'] ?? null) === ($journeys[$i]['legs'][$k][$seite]['id'] ?? '')
                && trim((string) ($stop['platform'] ?? '')) === '') {
                $journeys[$i]['legs'][$k]['stops'][$s]['platform'] = $gl;
            }
        }
    }
    return $journeys;
}

/**
 * Für jeden Zubringer die Verspätung AM UMSTIEGSBAHNHOF an den letzten 14
 * Tagen (DB-Archiv, nur deutsche Halte) - als history[Zug].stops[EVA].
 * Die App rechnet damit, wie oft der Umstieg gereicht hätte; ohne diese
 * Werte nimmt sie die Verspätung am Ziel des Zuges.
 */
function withTransferStopDays(Http $http, Cache $cache, array $config, array $journeys): array
{
    if (($config['providers']['delayarchive']['enabled'] ?? true) !== true) {
        return $journeys;
    }
    $wuensche = [];
    $orte = []; // [Verbindung, Zug, EVA]
    foreach ($journeys as $i => $j) {
        $zuege = array_values(array_filter($j['legs'] ?? [], static fn($l) => ($l['mode'] ?? '') === 'train'));
        for ($k = 0; $k < count($zuege) - 1; $k++) {
            $l = $zuege[$k];
            $cat = trim((string) ($l['category'] ?? ''));
            $num = trim((string) ($l['trainNumber'] ?? ''));
            $eva = ltrim((string) ($l['to']['id'] ?? ''), '0');
            // Nur deutsche Halte stehen im Archiv (EVA 80...).
            if ($cat === '' || $num === '' || !ctype_digit($eva) || !str_starts_with($eva, '80')
                || !isset($j['history']["$cat $num"])) {
                continue;
            }
            $wuensche["$cat $num $eva"] = [$cat, $num, $eva];
            $orte[] = [$i, "$cat $num", $eva];
        }
    }
    if ($wuensche === []) {
        return $journeys;
    }
    try {
        $tage = (new DbDelayArchive($http, $cache, $config['providers']['delayarchive'] ?? []))
            ->stopDays(array_values($wuensche), 14);
    } catch (Throwable) {
        return $journeys;
    }
    foreach ($orte as [$i, $zug, $eva]) {
        if (isset($tage[$zug][$eva])) {
            $journeys[$i]['history'][$zug]['stops'][$eva] = $tage[$zug][$eva];
        }
    }
    return $journeys;
}

/**
 * Pünktlichkeit für Abschnitte, die erst nach Schritt 5 dazukommen: die
 * MVG-Zubringer und Stadtfahrten in München. Ohne das trug dieselbe U6 von
 * der DB eine Schätzung und von der MVG keine. Vorhandenes bleibt.
 */
function withLaterHistory(array $config, array $journeys): array
{
    $punct = new Punctuality((string) $config['cache_dir']);
    if (!$punct->isAvailable()) {
        return $journeys;
    }
    foreach ($journeys as $i => $j) {
        $h = ($j['history'] ?? []) + $punct->forJourney($j);
        if ($h !== []) {
            $journeys[$i]['history'] = $h;
        }
    }
    return $journeys;
}

/**
 * Zugbezogene Angaben zwischen Abschnitten desselben Zuges teilen.
 *
 * Ob das Deutschlandticket in einem IC gilt (IC 87 Stuttgart-Singen, IC 17
 * Rostock-Warnemünde ...), steht nur in den Verbindungen von bahn.de. Kam
 * derselbe Zug von der ÖBB, fehlte es - und die Schätzung verlangte Geld.
 * Gemerkt wird es je Zug 30 Tage, damit auch die nächste Suche es weiß.
 */
function shareTrainFacts(array $journeys, Cache $cache): array
{
    $schluessel = static function (array $l): ?string {
        $cat = strtoupper(trim((string) ($l['category'] ?? '')));
        $num = trim((string) ($l['trainNumber'] ?? ''));
        return $cat !== '' && preg_match('/^\d{1,6}$/', $num) ? $cat . ' ' . $num : null;
    };
    $wissen = [];
    foreach ($journeys as $j) {
        foreach ($j['legs'] ?? [] as $l) {
            $k = ($l['mode'] ?? '') === 'train' ? $schluessel($l) : null;
            if ($k !== null && !empty($l['dTicket'])) {
                $wissen[$k] = (string) $l['dTicket'];
                $cache->set('dtk:' . $k, (string) $l['dTicket']);
            }
        }
    }
    foreach ($journeys as $ji => $j) {
        foreach ($j['legs'] ?? [] as $li => $l) {
            $k = ($l['mode'] ?? '') === 'train' ? $schluessel($l) : null;
            if ($k === null || !empty($l['dTicket'])) {
                continue;
            }
            $wert = $wissen[$k] ?? $cache->get('dtk:' . $k, 30 * 86400);
            if (is_string($wert) && $wert !== '') {
                $journeys[$ji]['legs'][$li]['dTicket'] = $wert;
            }
        }
    }
    return $journeys;
}

/**
 * Bestpreise über den Tag - beantwortet, ob sich eine andere Abfahrtszeit lohnt.
 */
function handleBestPrices(Http $http, array $config, Cache $cache): void
{
    $from = trim((string) ($_GET['from'] ?? ''));
    $to   = trim((string) ($_GET['to'] ?? ''));
    $date = trim((string) ($_GET['date'] ?? ''));

    if ($from === '' || $to === '' || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        fail('Parameter "from", "to" und "date" (YYYY-MM-DD) sind erforderlich.', 400);
    }

    $travelClass = ((string) ($_GET['class'] ?? '2')) === '1' ? 1 : 2;
    $discounts = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['discounts'] ?? ''))),
        static fn($d) => $d !== ''
    ));
    $products = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['products'] ?? ''))),
        static fn($p) => $p !== '' && in_array($p, Products::allIds(), true)
    ));

    $key = 'bp:' . implode('|', [$from, $to, $date, $travelClass, implode('+', $discounts), implode('+', $products)]) . ageKey();
    $cached = $cache->get($key, 1800);
    // Leer nur kurz merken: oft ist es eine leere Antwort, keine leere Strecke.
    if ($cached === [] && $cache->get($key, 120) === null) {
        $cached = null;
    }
    if ($cached !== null) {
        ok(['intervals' => $cached, 'cached' => true]);
    }

    if (($config['providers']['db']['enabled'] ?? false) !== true) {
        ok(['intervals' => [], 'note' => 'DB-Provider ist abgeschaltet.']);
    }

    $db  = new DbVendo($http, $config['providers']['db']);
    $res = $db->bestPrices($from, $to, $date, $travelClass, $discounts, $products);

    if (!$res['ok']) {
        // Beiwerk - kein Grund, die Seite mit einem Fehler zu behelligen.
        ok(['intervals' => [], 'error' => $res['error']]);
    }

    $cache->set($key, $res['data']);
    ok(['intervals' => $res['data'], 'cached' => false]);
}

/**
 * Die nächsten Anschlüsse ab einem Umsteigebahnhof.
 *
 * WOZU: Bei ein bis vier Minuten Umsteigezeit ist die Frage nicht "schaffe ich
 * das", sondern "was passiert, wenn nicht". Und während der Fahrt, wenn der
 * Zubringer Verspätung hat, wird daraus "was nehme ich stattdessen".
 *
 * Deshalb liefert der Endpunkt vollständige Verbindungen (mit Abschnitten,
 * Halten und Zuglauf-IDs), nicht nur eine Kurzfassung: die Live-Verfolgung
 * soll direkt auf eine davon umschalten können, ohne neu zu suchen.
 *
 * Bewusst ein eigener Endpunkt und kein Teil von handleJourneys: die Suche
 * braucht eine zusätzliche HAFAS-Abfrage je betroffenem Umstieg. Im
 * Suchlauf würde das jede Suche spürbar verlangsamen, obwohl die Antwort
 * nur für die wenigen Fälle gebraucht wird, in denen es eng wird.
 */
function handleNextConnection(Http $http, array $config, Cache $cache): void
{
    $from = trim((string) ($_GET['from'] ?? ''));
    $to   = trim((string) ($_GET['to'] ?? ''));
    $date = trim((string) ($_GET['date'] ?? ''));
    $time = trim((string) ($_GET['time'] ?? ''));

    if ($from === '' || $to === '') {
        fail('Parameter "from" und "to" sind erforderlich.', 400);
    }
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        fail('Parameter "date" muss YYYY-MM-DD sein.', 400);
    }
    if (!preg_match('/^\d{2}:\d{2}$/', $time)) {
        fail('Parameter "time" muss HH:MM sein.', 400);
    }

    $travelClass = ((string) ($_GET['class'] ?? '2')) === '1' ? 1 : 2;
    // Zugnummer des Anschlusses, den man verpasst hätte - der darf nicht
    // als eigene Rückfallebene zurückkommen.
    $exclude = trim((string) ($_GET['exclude'] ?? ''));
    // Wie viele Alternativen. Eine reicht für den Hinweis an der Karte,
    // während der Fahrt will man die Wahl haben.
    $limit = max(1, min(3, (int) ($_GET['limit'] ?? 1)));

    $discounts = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['discounts'] ?? ''))),
        static fn($d) => $d !== ''
    ));

    $products = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['products'] ?? ''))),
        static fn($p) => $p !== '' && in_array($p, Products::allIds(), true)
    ));

    $key = 'next:' . implode('|', [
        $from, $to, $date, $time, $travelClass, $exclude, $limit,
        implode('+', $discounts), implode('+', $products),
    ]) . ageKey();
    $cached = $cache->get($key, (int) $config['cache_ttl']['journeys']);
    if ($cached !== null) {
        ok(['connections' => $cached ?: [], 'cached' => true]);
    }

    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    // Etwas mehr anfragen als gebraucht: der verpasste Zug selbst und
    // Verbindungen vor dem Stichzeitpunkt fallen unten noch heraus.
    // Immer mit Echtzeit: gesucht wird der Weg JETZT, um einen Ausfall oder
    // einen geplatzten Anschluss herum. Die Fahrplansuche bot hier die
    // nächste S-Bahn derselben gesperrten Strecke an.
    $res = $oebb->journeys(
        $from, $to, $date, $time, false, $limit + 3, $travelClass, [],
        Products::bitmask($products), 1, null, isNearNow($date, $time)
    );

    if (!$res['ok']) {
        // Beiwerk: lieber keine Rückfallebene zeigen als die Karte kaputt machen.
        ok(['connections' => [], 'error' => $res['error']]);
    }

    // Verglichen wird auf der Wanduhr des Bahnhofs, nicht auf Unixzeit: die
    // Anfrage nennt eine Ortszeit ohne Zonenangabe, und der Server muss nicht
    // in derselben Zone stehen wie die Strecke.
    $planned = $date . ' ' . $time;
    $out = [];

    foreach ($res['data'] as $j) {
        $dep = wallClock($j['departure'] ?? null);
        if ($dep === null || $dep < $planned) {
            continue;
        }
        // Denselben Zug noch einmal anzubieten wäre sinnlos.
        if ($exclude !== '' && firstTrainNumber($j) === $exclude) {
            continue;
        }
        // Eine Alternative, die selbst ausfällt, ist keine. Bei einer
        // gesperrten Strecke ist das der Normalfall: die nächste S-Bahn auf
        // derselben Linie fällt genauso aus wie die, für die hier Ersatz
        // gesucht wird - `exclude` erwischt nur die eine Zugnummer.
        if (hasCancelledLeg($j)) {
            continue;
        }

        // Vollständig aufbereiten, damit die Live-Verfolgung ohne weitere
        // Abfrage auf diese Verbindung umschalten kann.
        $j = annotateTransfers($j);
        $j = Fares::apply($j, $discounts, $travelClass);
        $j['trains'] = trainLabels($j);

        $out[] = $j;
        if (count($out) >= $limit) {
            break;
        }
    }

    // Auch ein negativer Befund wird gecacht - sonst fragt jede Neuzeichnung
    // der Liste erneut an.
    $cache->set($key, $out);
    ok(['connections' => $out, 'cached' => false]);
}

/**
 * Züge nach Namen finden - "RJ 80", "ICE 690", "690" - für die Zugsuche auf
 * der Live-Karte. Gesucht wird am heutigen Betriebstag (oder `date`); fünf
 * Minuten gemerkt, der Fahrplan eines Tages ändert sich nicht.
 */
function handleTrainSearch(Http $http, array $config, Cache $cache): void
{
    $q = trim((string) preg_replace('/\s+/', ' ', (string) ($_GET['q'] ?? '')));
    if (mb_strlen($q) < 2 || mb_strlen($q) > 20 || !preg_match('/^[\p{L}\d .\-]+$/u', $q) || !preg_match('/\d/', $q)) {
        ok(['trains' => [], 'note' => 'Bitte einen Zug mit Nummer eingeben, zum Beispiel "RJ 80" oder "ICE 690".']);
    }
    $date = trim((string) ($_GET['date'] ?? ''));
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        $date = (new DateTimeImmutable('now', new DateTimeZone('Europe/Berlin')))->format('Y-m-d');
    }
    // "RJ80" und "rj 80" sind derselbe Zug.
    $q = (string) preg_replace('/^(\p{L}+)\s*(\d)/u', '$1 $2', mb_strtoupper($q));

    // In der Nähe von München zuerst die Münchner Linien: wer an der
    // Studentenstadt "Bus 181" sucht, meint nicht den in Gstaad.
    $hatOrt = preg_match('/^(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)$/', (string) ($_GET['near'] ?? ''), $nm) === 1;
    $nah = $hatOrt && Mvg::inArea((float) $nm[1], (float) $nm[2]);

    // Heute ab einer Stunde vor jetzt - was davor ankam, sucht niemand.
    // An einem anderen Tag der ganze Tag.
    $heuteTag = (new DateTimeImmutable('now', new DateTimeZone('Europe/Berlin')))->format('Y-m-d');
    $fenster = $date === $heuteTag ? time() - 3600 : null;

    $key = 'tsearch8:' . $date . ':' . $q;
    $cached = $cache->get($key, 120);
    if ($cached === null) {
        $res = (new OebbHafas($http, $config['providers']['oebb']))->trainSearch($q, $date, $fenster);
        // DIE MÜNCHNER LINIEN aus der MVV-Auskunft: Bus, Tram, U- und
        // S-Bahn, die JourneyMatch dort nicht findet. Heute ab einer Stunde
        // vor jetzt, an einem anderen Tag ab sechs Uhr früh.
        $mvv = [];
        $efa = new MvvEfa($http, $config['providers']['mvv'] ?? []);
        if ($efa->isEnabled()) {
            $tz = new DateTimeZone('Europe/Berlin');
            $heute = (new DateTimeImmutable('now', $tz))->format('Y-m-d');
            $ab = $date === $heute ? time() - 3600 : (new DateTimeImmutable($date . ' 06:00', $tz))->getTimestamp();
            try {
                $mvv = $efa->lineRuns($q, $ab);
            } catch (Throwable) {
                $mvv = [];
            }
        }
        if (!$res['ok'] && $mvv === []) {
            ok(['trains' => [], 'error' => $res['error']]);
        }
        // Derselbe Münchner Zug aus beiden Quellen (S-Bahn): einmal.
        $hafas = $res['ok'] ? $res['data'] : [];
        $schon = [];
        foreach ($mvv as $t) {
            $schon[$t['line'] . '|' . substr((string) $t['departure'], 0, 16)] = true;
        }
        $hafas = array_values(array_filter($hafas, static fn($t) =>
            !isset($schon[$t['line'] . '|' . substr((string) $t['departure'], 0, 16)])));
        $cached = ['hafas' => $hafas, 'mvv' => $mvv];
        $cache->set($key, $cached);
    }
    // Züge vor Ersatzbussen, in der Nähe der Karte zuerst - siehe rankTrains().
    $hafas = OebbHafas::rankTrains($cached['hafas'],
        $hatOrt ? (float) $nm[1] : null, $hatOrt ? (float) $nm[2] : null);
    $liste = $nah ? array_merge($cached['mvv'], $hafas) : array_merge($hafas, $cached['mvv']);
    ok(['trains' => $liste, 'cached' => false]);
}

/**
 * Die MVG-Haltestelle an einem Punkt, oder null. Die Zuordnung ändert sich
 * nie und wird eine Woche gemerkt.
 */
function mvgStationNear(Http $http, array $config, Cache $cache, float $lat, float $lon): ?string
{
    $nkey = sprintf('mvgnear:%.4f,%.4f', $lat, $lon);
    $id = $cache->get($nkey, 7 * 86400);
    if ($id === null) {
        $id = (new Mvg($http, $config['providers']['mvg']))->nearestStation($lat, $lon)['globalId'] ?? '';
        $cache->set($nkey, $id);
    }
    return $id === '' ? null : (string) $id;
}

/**
 * Echtzeit für eine U-Bahn oder Tram der Live-Karte.
 *
 * Deren Lauf ist nach Fahrplan gerechnet (MvgRail) - die Live-Karte kennt
 * keine Fahrzeugpositionen. Die MVV-Auskunft kennt aber die Lage jeder Fahrt
 * an jeder Haltestelle. Gefragt wird am NÄCHSTEN Halt der Bahn; die dort
 * gemeldete Verspätung gilt für den Rest des Laufs. 30 Sekunden gemerkt -
 * wer das Fenster offen hat, fragt bei jeder Aktualisierung.
 */
function mvgPlanRealtime(Http $http, array $config, Cache $cache, string $jid, array $lauf): array
{
    $efa = new MvvEfa($http, $config['providers']['mvv'] ?? []);
    if (!$efa->isEnabled() || ($config['providers']['mvg']['enabled'] ?? false) !== true) {
        return $lauf;
    }
    $key = 'mvgplanrt:' . $jid;
    $lage = $cache->get($key, 30);
    $jetzt = time();
    $naechster = null;
    foreach ($lauf['stops'] as $k => $st) {
        $t = strtotime((string) ($st['departure'] ?? $st['arrival'] ?? ''));
        if ($t !== false && $t >= $jetzt - 30) {
            $naechster = $k;
            break;
        }
    }
    if ($lage === null) {
        $lage = ['found' => false];
        if ($naechster !== null) {
            $st = $lauf['stops'][$naechster];
            $id = mvgStationNear($http, $config, $cache, (float) $st['lat'], (float) $st['lon']);
            $plan = strtotime((string) ($st['departure'] ?? $st['arrival']));
            // Am Endhalt gibt es keine Abfahrt - dort die Ankunftstafel.
            $r = $id === null ? null : $efa->delayAt($id, (string) $lauf['line'], (int) $plan,
                (string) ($lauf['direction'] ?? ''), ($st['departure'] ?? null) === null);
            if ($r !== null) {
                $lage = ['found' => true, 'from' => $naechster] + $r;
            }
        }
        $cache->set($key, $lage);
    }
    if (empty($lage['found'])) {
        return $lauf;
    }

    $d = (int) $lage['delay'];
    $plus = static fn(?string $iso): ?string => $iso === null ? null : date('c', (int) strtotime($iso) + $d * 60);

    // Verkürzt? Dann endet die Fahrt am gemeldeten Ziel, die Halte danach
    // entfallen. Nur wenn das Ziel im Lauf vorkommt - sonst weiß man nicht,
    // wo genau, und es bleibt beim Hinweis.
    $neuesZiel = (string) ($lage['direction'] ?? '');
    $plan = mb_strtolower((string) ($lauf['direction'] ?? ''));
    $verkuerzt = $neuesZiel !== '' && $plan !== ''
        && !str_contains(mb_strtolower($neuesZiel), mb_substr($plan, 0, 8))
        && !str_contains($plan, mb_substr(mb_strtolower($neuesZiel), 0, 8));
    $endeBei = null;
    if ($verkuerzt) {
        foreach ($lauf['stops'] as $k => $st) {
            if ($k >= (int) $lage['from'] && mb_strtolower($st['name']) === mb_strtolower($neuesZiel)) {
                $endeBei = $k;
                break;
            }
        }
        // Ein abweichendes Ziel, das NICHT vor uns auf der Strecke liegt, ist
        // keine Verkürzung, sondern die Gegenrichtung zur selben Minute - die
        // U3 nach Moosach bekam so einmal die Lage einer U3 nach Fürstenried.
        if ($endeBei === null) {
            return $lauf;
        }
    }

    foreach ($lauf['stops'] as $k => &$st) {
        if ($k < (int) $lage['from']) {
            continue;
        }
        if ($endeBei !== null && $k > $endeBei) {
            $st['cancelled'] = true;
            continue;
        }
        $st['arrivalReal'] = $plus($st['arrival']);
        $st['departureReal'] = $plus($st['departure']);
        $st['delay'] = $d;
        if ($k === (int) $lage['from']) {
            $st['platform'] = $lage['platform'] ?? null;
            $st['cancelled'] = (bool) $lage['cancelled'];
        }
    }
    unset($st);
    $lauf['delay'] = $d;
    $lauf['hasRealtime'] = true;
    $lauf['cancelled'] = (bool) $lage['cancelled'];
    $lauf['realtimeSource'] = 'MVV';
    $lauf['messages'] = [[
        'text' => 'Position auf der Karte nach Fahrplan der MVG, Verspätung laut MVV am nächsten Halt ('
            . $lauf['stops'][(int) $lage['from']]['name'] . ').',
        'from' => null,
        'to'   => null,
    ]];
    if ($verkuerzt) {
        $lauf['planDirection'] = $lauf['direction'];
        $lauf['direction'] = $neuesZiel;
        array_unshift($lauf['messages'], [
            'text' => "Fährt heute nur bis $neuesZiel (laut MVV) - nicht bis {$lauf['planDirection']}.",
            'from' => null,
            'to'   => null,
        ]);
    }
    return $lauf;
}

/**
 * Streckenverlauf eines Zuges, der nicht aus HAFAS kommt.
 *
 * Verbindungen ab einer Adresse in München sucht die DB (oder die MVG) -
 * ihre Abschnitte haben keine jid und die DB liefert keine Polylinie. Auf
 * der Karte stand deshalb zwischen München Hbf und Augsburg eine Gerade.
 * Die ÖBB kennt denselben Zug: gesucht wird die Verbindung zwischen beiden
 * Halten zur Abfahrtszeit, und der Abschnitt mit derselben Zugnummer bringt
 * seine Linie schon zugeschnitten mit.
 *
 * Eine Woche gecacht: die Schiene verlegt sich nicht, und Overpass muss
 * dafür niemand fragen.
 */
function handleTrainLine(Http $http, array $config, Cache $cache): void
{
    $from = trim((string) ($_GET['from'] ?? ''));
    $to   = trim((string) ($_GET['to'] ?? ''));
    $num  = trim((string) ($_GET['num'] ?? ''));
    $dep  = wallClock(trim((string) ($_GET['dep'] ?? '')));
    if (!preg_match('/^\d{7}$/', $from) || !preg_match('/^\d{7}$/', $to)
        || !preg_match('/^\d{1,6}$/', $num) || $dep === null) {
        fail('Parameter "from", "to", "num" und "dep" sind erforderlich.', 400);
    }

    $key = 'tl2:' . implode('|', [$from, $to, $num, substr($dep, 11)]);
    $cached = $cache->get($key, 7 * 86400);
    if ($cached !== null) {
        ok(['geometry' => $cached, 'cached' => true]);
    }

    $res = (new OebbHafas($http, $config['providers']['oebb']))
        ->journeys($from, $to, substr($dep, 0, 10), substr($dep, 11, 5), false, 3);
    if (!$res['ok']) {
        // Nicht cachen: beim nächsten Mal klappt es vielleicht.
        ok(['geometry' => [], 'error' => $res['error']]);
    }

    $linie = [];
    foreach ($res['data'] as $j) {
        foreach ($j['legs'] ?? [] as $leg) {
            if ((string) ($leg['trainNumber'] ?? '') === $num && count($leg['geometry'] ?? []) > 1) {
                $linie = $leg['geometry'];
                break 2;
            }
        }
    }
    $cache->set($key, $linie);
    ok(['geometry' => $linie, 'cached' => false]);
}

/**
 * Zeitstempel als 'YYYY-MM-DD HH:MM' in seiner eigenen Zone.
 *
 * DateTimeImmutable übernimmt den Offset aus dem String, format() gibt ihn
 * also in Ortszeit zurück - unabhängig von date_default_timezone_get().
 */
function wallClock(?string $iso): ?string
{
    if ($iso === null || $iso === '') {
        return null;
    }
    try {
        return (new DateTimeImmutable($iso))->format('Y-m-d H:i');
    } catch (Exception $e) {
        return null;
    }
}

/**
 * Liegt ein Zeitpunkt nah genug an jetzt, dass die Echtzeitlage zählt?
 *
 * Eine Stunde zurück (wer die Verbindung von eben nachschlägt) bis drei
 * Stunden voraus - weiter reicht keine Prognose. Datum und Uhrzeit sind
 * mitteleuropäische Ortszeit, wie im Formular.
 */
function isNearNow(string $date, string $time): bool
{
    try {
        $t = (new DateTimeImmutable($date . ' ' . $time, new DateTimeZone('Europe/Berlin')))->getTimestamp();
    } catch (Exception) {
        return false;
    }
    $d = $t - time();
    return $d >= -3600 && $d <= 3 * 3600;
}

/** Fällt irgendein Zugabschnitt dieser Verbindung aus? */
function hasCancelledLeg(array $journey): bool
{
    foreach ($journey['legs'] ?? [] as $leg) {
        if (($leg['mode'] ?? '') === 'train' && !empty($leg['cancelled'])) {
            return true;
        }
    }
    return false;
}

/**
 * Ersatzweg innerhalb des MVV - über die MVG statt über HAFAS.
 *
 * WOZU: Die Fahrplanquelle der ÖBB kennt die Münchner U-Bahn nicht. Fällt
 * die S-Bahn-Stammstrecke aus, konnte die App deshalb nur weitere S-Bahnen
 * anbieten - die ebenfalls ausfallen - und nie die U-Bahn, mit der man
 * tatsächlich weiterkommt. Die MVG kennt das ganze Netz samt Echtzeit.
 *
 * Gesucht wird zwischen zwei PUNKTEN, nicht zwischen HAFAS-Kennungen: die
 * MVG versteht EVA-Nummern nicht. Beide Enden werden auf die nächste
 * MVG-Haltestelle abgebildet; liegt eines ausserhalb (weiter als 400 m von
 * jeder Haltestelle), gibt es hier nichts zu holen, und die Antwort ist leer.
 *
 * Gedacht als ÜBERBRÜCKUNG eines ausgefallenen Abschnitts: vom Einstieg des
 * ausgefallenen Zuges bis zu seinem Ausstieg. Was danach kommt, setzt das
 * Frontend wieder an.
 */
function handleLocalRoute(Http $http, array $config, Cache $cache): void
{
    if (($config['providers']['mvg']['enabled'] ?? false) !== true) {
        ok(['connections' => [], 'note' => 'MVG-Provider ist abgeschaltet.']);
    }

    $num = static fn(string $k): ?float => is_numeric($_GET[$k] ?? null) ? (float) $_GET[$k] : null;
    $fromLat = $num('fromLat');
    $fromLon = $num('fromLon');
    $toLat   = $num('toLat');
    $toLon   = $num('toLon');
    $date = trim((string) ($_GET['date'] ?? ''));
    $time = trim((string) ($_GET['time'] ?? ''));

    if ($fromLat === null || $fromLon === null || $toLat === null || $toLon === null) {
        fail('Parameter "fromLat", "fromLon", "toLat" und "toLon" sind erforderlich.', 400);
    }
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || !preg_match('/^\d{2}:\d{2}$/', $time)) {
        fail('Parameter "date" (YYYY-MM-DD) und "time" (HH:MM) sind erforderlich.', 400);
    }

    // Kurz halten: gesucht wird ein Weg um einen AKTUELLEN Ausfall herum, und
    // die Echtzeitlage ändert sich minütlich.
    $key = sprintf('localroute:%.4f,%.4f|%.4f,%.4f|%s %s', $fromLat, $fromLon, $toLat, $toLon, $date, $time);
    $ttl = (int) ($config['cache_ttl']['disruptions'] ?? 120);
    $cached = $cache->get($key, $ttl);
    if ($cached !== null) {
        ok(['connections' => $cached, 'cached' => true]);
    }

    $mvg = new Mvg($http, $config['providers']['mvg']);
    $von = $mvg->nearestStation($fromLat, $fromLon);
    $bis = $mvg->nearestStation($toLat, $toLon);

    if ($von === null || $bis === null || $von['globalId'] === $bis['globalId']) {
        $cache->set($key, []);
        ok(['connections' => [], 'note' => 'Nicht im MVG-Netz.']);
    }

    // Die Anfrage nennt Münchner Ortszeit; die MVG will UTC.
    try {
        $utc = (new DateTimeImmutable($date . ' ' . $time, new DateTimeZone('Europe/Berlin')))
            ->setTimezone(new DateTimeZone('UTC'))
            ->format('Y-m-d\TH:i:s.000\Z');
    } catch (Exception) {
        fail('Ungültige Zeitangabe.', 400);
    }

    $res = $mvg->routes($von['globalId'], $bis['globalId'], $utc, 4);
    if (!$res['ok']) {
        ok(['connections' => [], 'error' => $res['error']]);
    }

    $out = [];
    foreach ($res['data'] as $j) {
        $j = annotateTransfers($j);
        $j['trains'] = trainLabels($j);
        $out[] = $j;
    }

    $cache->set($key, $out);
    ok(['connections' => $out, 'cached' => false]);
}

/**
 * Alle Tarife einer Verbindung bei der DB.
 *
 * Die Trefferliste zeigt den günstigsten Preis. Ob der eine Zugbindung hat,
 * was der Flexpreis kostet und ob sich die 1. Klasse lohnt, steht dort
 * nicht - das liefert die DB erst auf Nachfrage für genau eine Verbindung,
 * über deren ctxRecon (siehe DbVendo::offers()). Das Frontend fragt beim
 * Aufklappen.
 */
/**
 * Ein geteilter DB-Link ("Verbindung teilen" in der DB-App, ?vbid=...)
 * -> Start, Ziel, Datum und Uhrzeit für die Suche hier.
 */
function handleDbLink(Http $http, array $config, Cache $cache): void
{
    $vbid = strtolower(trim((string) ($_GET['vbid'] ?? '')));
    if (!preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/', $vbid)) {
        fail('Parameter "vbid" fehlt oder ist ungültig.', 400);
    }
    if (($config['providers']['db']['enabled'] ?? false) !== true) {
        fail('Die DB-Anbindung ist abgeschaltet.', 400);
    }
    $key = 'dblink:' . $vbid;
    $cached = $cache->get($key, 86400);
    if ($cached !== null) {
        ok($cached + ['cached' => true]);
    }
    $res = (new DbVendo($http, $config['providers']['db']))->sharedConnection($vbid);
    if (!$res['ok']) {
        fail((string) $res['error'], 502);
    }
    $cache->set($key, $res['data']);
    ok($res['data']);
}

function handleOffers(Http $http, array $config, Cache $cache): void
{
    if (($config['providers']['db']['enabled'] ?? false) !== true) {
        fail('Die DB-Anbindung ist abgeschaltet.', 400);
    }

    $ctx = (string) ($_GET['ctx'] ?? '');
    // Ein ctxRecon ist rund tausend Zeichen lang. Was deutlich länger ist,
    // kommt nicht von der DB.
    if ($ctx === '' || strlen($ctx) > 8000) {
        fail('Parameter "ctx" fehlt oder ist ungültig.', 400);
    }
    $travelClass = ((string) ($_GET['class'] ?? '2')) === '1' ? 1 : 2;
    $discounts = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['discounts'] ?? ''))),
        static fn($d) => $d !== ''
    ));

    $key = 'offers:' . sha1($ctx . '|' . $travelClass . '|' . implode('+', $discounts) . ageKey());
    $cached = $cache->get($key, (int) ($config['cache_ttl']['prices'] ?? 600));
    if ($cached !== null) {
        ok($cached + ['cached' => true]);
    }

    $db  = new DbVendo($http, $config['providers']['db']);
    $res = $db->offers($ctx, $travelClass, $discounts);
    // Leere Antwort: einmal kurz warten und nachfragen. Meist ist sie beim
    // zweiten Mal voll - sonst sah man "die DB nennt keine Tarife", obwohl
    // dieselbe Verbindung eine Minute später Preise hatte.
    if ($res['ok'] && ($res['data']['fares'] ?? []) === []) {
        usleep(800_000);
        $nochmal = $db->offers($ctx, $travelClass, $discounts);
        if ($nochmal['ok']) {
            $res = $nochmal;
        }
    }
    if (!$res['ok']) {
        fail($res['error'] ?? 'Tarife nicht verfügbar.', 502);
    }

    // Leer nicht merken: die DB liefert gelegentlich eine Antwort ohne
    // Angebote, die eine Minute später voll ist.
    if (($res['data']['fares'] ?? []) !== []) {
        $cache->set($key, $res['data']);
    }
    ok($res['data'] + ['cached' => false]);
}

/**
 * Wetter und Unwetterwarnungen an Ziel und Umstiegen (Bright Sky / DWD).
 *
 *   ?action=weather&p=48.37,10.89,1796479200;46.95,7.44,1796482800
 *
 * Bis zu sechs Orte je Aufruf, je "Breite,Länge,Unix-Zeit". Liefert in
 * derselben Reihenfolge je Ort das Wetter zur Stunde oder null.
 */
function handleWeather(Http $http, array $config, Cache $cache): void
{
    if (($config['providers']['weather']['enabled'] ?? true) !== true) {
        ok(['points' => []]);
    }
    $orte = [];
    foreach (array_slice(explode(';', (string) ($_GET['p'] ?? '')), 0, 6) as $teil) {
        $x = explode(',', $teil);
        if (count($x) !== 3 || !is_numeric($x[0]) || !is_numeric($x[1]) || !ctype_digit($x[2])) {
            fail('Parameter "p": Breite,Länge,Unix-Zeit, mehrere mit ";" getrennt.', 400);
        }
        $lat = (float) $x[0];
        $lon = (float) $x[1];
        if ($lat < 35 || $lat > 60 || $lon < -10 || $lon > 30) {
            fail('Ort außerhalb Mitteleuropas.', 400);
        }
        $orte[] = ['lat' => $lat, 'lon' => $lon, 'time' => (int) $x[2]];
    }
    if ($orte === []) {
        fail('Parameter "p" fehlt.', 400);
    }
    ok(['points' => (new Weather($http, $cache))->forPoints($orte)]);
}

/**
 * Schweizer Echtpreis für den Schweizer Teil einer Verbindung (OJP Fare).
 *
 *   ?action=chfare&from=8503000&to=8507000&dep=2026-12-07T09:02:00+01:00&halbtax=1
 *
 * Erst beim Aufklappen gefragt, sechs Stunden gemerkt (auch "gibt es
 * nicht", eine Stunde). Siehe Providers/SwissFare.php.
 */
function handleSwissFare(Http $http, array $config, Cache $cache): void
{
    $from = preg_replace('/\D/', '', (string) ($_GET['from'] ?? '')) ?? '';
    $to   = preg_replace('/\D/', '', (string) ($_GET['to'] ?? '')) ?? '';
    $dep  = (string) ($_GET['dep'] ?? '');
    if (!str_starts_with($from, '85') || !str_starts_with($to, '85') || $from === $to || strtotime($dep) === false) {
        fail('Parameter "from", "to" (Schweizer Bahnhöfe) und "dep" sind erforderlich.', 400);
    }
    $halbtax = ((string) ($_GET['halbtax'] ?? '')) === '1';
    $sf = new SwissFare($http, $config['providers']['swiss'] ?? []);
    if (!$sf->isConfigured()) {
        ok(['fares' => [], 'note' => 'Schweizer Preise sind auf diesem Server nicht eingerichtet.']);
    }
    $key = 'chfare:' . sha1("$from|$to|" . date('c', (int) strtotime($dep)) . '|' . ($halbtax ? 'hta' : '-'));
    $hit = $cache->get($key, 6 * 3600);
    if (is_array($hit) && ($hit['fares'] ?? []) !== []) {
        ok($hit + ['cached' => true]);
    }
    if (is_array($hit) && $cache->get($key, 3600) !== null) {
        ok($hit + ['cached' => true]);
    }
    $res = $sf->price($from, $to, $dep, $halbtax);
    $data = $res['ok'] ? $res['data'] : ['fares' => [], 'error' => $res['error']];
    $data['halbtax'] = $halbtax;
    $cache->set($key, $data);
    ok($data + ['cached' => false]);
}

/**
 * Britische Fahrpreise für den britischen Teil einer Verbindung, aus dem
 * Tarifdatensatz der Rail Delivery Group (siehe lib/GbFares.php und
 * bin/import_gb_fares.php). Ein- und Ausstieg als Lage, weil die Tarife
 * nach CRS-Codes gehen und HAFAS eigene Nummern hat.
 *
 *   ?action=gbfare&from=51.531273,-0.123233&to=52.194076,0.137499
 *
 * Kein Netz: nur Dateien lesen. Ohne eingespielte Daten eine leere Liste
 * mit Hinweis.
 */
function handleBritishFare(): void
{
    $punkt = '/^(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)$/';
    if (!preg_match($punkt, trim((string) ($_GET['from'] ?? '')), $a)
        || !preg_match($punkt, trim((string) ($_GET['to'] ?? '')), $b)) {
        fail('Parameter "from" und "to" (Lage als lat,lon) sind erforderlich.', 400);
    }
    $gf = new GbFares();
    if (!$gf->isAvailable()) {
        ok(['fares' => [], 'note' => 'Britische Preise sind auf diesem Server nicht eingespielt.']);
    }
    // St Pancras hat zwei Codes (STP, SPL): der erste mit Preisen zählt.
    $vons = GreatBritainDarwin::nearbyStations((float) $a[1], (float) $a[2]);
    $biss = GreatBritainDarwin::nearbyStations((float) $b[1], (float) $b[2]);
    foreach ($vons as $von) {
        foreach ($biss as $bis) {
            $fares = $gf->prices($von[0], $bis[0]);
            if ($fares !== []) {
                ok(['fares' => $fares, 'from' => $von[1], 'to' => $bis[1], 'generated' => $gf->generated()]);
            }
        }
    }
    ok(['fares' => [], 'generated' => $gf->generated()]);
}

/**
 * Mit welchem Zug kommen die Züge an, die an diesem Bahnhof beginnen?
 *
 *   ?action=inbound&station=8000261&time=2026-10-19T09:35:00+02:00
 *
 * Liefert für alle Abfahrten rund um `time`, die hier beginnen, den
 * vermutlichen Zubringer - geschätzt aus Ab- und Ankunftstafel, siehe
 * lib/Inbound.php. Eine Antwort für alle Abfahrten der Stunde: die
 * Live-Verfolgung, die gemerkten Reisen und mehrere Züge am selben Bahnhof
 * teilen sich so dieselbe Abfrage.
 */
function handleInbound(Http $http, array $config, Cache $cache): void
{
    $station = trim((string) ($_GET['station'] ?? ''));
    $t = strtotime((string) ($_GET['time'] ?? ''));
    if (!preg_match('/^\d{7}$/', $station) || $t === false) {
        fail('Parameter "station" (7 Ziffern) und "time" sind erforderlich.', 400);
    }
    // Auf die Viertelstunde, damit benachbarte Abfragen denselben Eintrag treffen.
    $t = intdiv($t, 900) * 900;
    $key = "inbound:$station:$t";
    $cached = $cache->get($key, 60);
    if ($cached !== null) {
        ok(['links' => $cached, 'cached' => true]);
    }

    $zone = new DateTimeZone('Europe/Berlin');
    $at = static fn(int $ts): array => [
        (new DateTimeImmutable('@' . $ts))->setTimezone($zone)->format('Y-m-d'),
        (new DateTimeImmutable('@' . $ts))->setTimezone($zone)->format('H:i'),
    ];
    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    // Beide Tafeln weit genug: eine Ankunft gilt nur dann als "endet hier",
    // wenn ihre Nummer auf der Abfahrtstafel fehlt - die muss deshalb auch
    // die Zeit kurz nach jeder Ankunft abdecken, und umgekehrt.
    [$dDat, $dZeit] = $at($t - 7200);
    [$aDat, $aZeit] = $at($t - 7200);
    $ab = $oebb->stationBoard($station, $dDat, $dZeit, false, 210, 200);
    $an = $oebb->stationBoard($station, $aDat, $aZeit, true, 210, 200);
    if (!$ab['ok'] || !$an['ok']) {
        // Beiwerk: ohne Tafel eben keine Angabe, kein Fehler im Panel.
        ok(['links' => [], 'error' => $ab['error'] ?? $an['error']]);
    }

    // Nur die Abfahrten um die gefragte Zeit zurückgeben - die übrigen
    // dienten nur dem Abgleich.
    $links = array_values(array_filter(
        Inbound::match($ab['data'], $an['data']),
        static function (array $l) use ($t): bool {
            $d = strtotime((string) $l['departure']['planned']);
            return $d !== false && $d >= $t - 1800 && $d <= $t + 5400;
        }
    ));
    $cache->set($key, $links);
    ok(['links' => $links, 'cached' => false]);
}

/**
 * Abfahrts- oder Ankunftstafel eines Bahnhofs.
 *
 * HAFAS liefert die Tafel für jeden Bahnhof in CH, DE und AT. In München
 * kommt die MVG dazu, aus zwei Gründen: HAFAS kennt die U-Bahn nicht, und
 * für die S-Bahn oft nur den Fahrplan - die MVG hat für beides Echtzeit.
 * Eine S-Bahn, die beide Quellen nennen, steht einmal da: mit der jid von
 * HAFAS (für den Zuglauf) und der Ist-Zeit der MVG.
 *
 * Reine MVG-Halte ("mvg:…") haben nur die MVG-Tafel.
 */
function handleDepartures(Http $http, array $config, Cache $cache): void
{
    $station = trim((string) ($_GET['station'] ?? ''));
    if ($station === '' || strlen($station) > 80) {
        fail('Parameter "station" fehlt.', 400);
    }
    $now  = new DateTimeImmutable('now', new DateTimeZone('Europe/Berlin'));
    $date = trim((string) ($_GET['date'] ?? $now->format('Y-m-d')));
    $time = trim((string) ($_GET['time'] ?? $now->format('H:i')));
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || !preg_match('/^\d{2}:\d{2}$/', $time)) {
        fail('Parameter "date" (YYYY-MM-DD) und "time" (HH:MM) sind ungültig.', 400);
    }
    $arrivals = ($_GET['type'] ?? 'dep') === 'arr';
    $duration = max(15, min(180, (int) ($_GET['duration'] ?? 60)));
    $products = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['products'] ?? ''))),
        static fn($p) => $p !== '' && in_array($p, Products::allIds(), true)
    ));
    $num = static fn(string $k): ?float => is_numeric($_GET[$k] ?? null) ? (float) $_GET[$k] : null;
    $lat = $num('lat');
    $lon = $num('lon');

    // Eine Tafel lebt von der Echtzeit - eine Minute ist genug.
    $key = 'board:' . implode('|', [$station, $date, $time, $arrivals ? 'a' : 'd', $duration, implode('+', $products)]);
    $cached = $cache->get($key, 60);
    if ($cached !== null) {
        ok($cached + ['cached' => true]);
    }

    $isMvg   = str_starts_with($station, 'mvg:');
    $entries = [];
    $info    = null;
    $sources = [];
    $error   = null;

    // VERSPÄTETE AUS DER STUNDE DAVOR. Gefragt wurde ab dem Suchzeitpunkt -
    // ein Zug, der planmäßig um 14:50 fährt und 25 Minuten Verspätung hat,
    // steht um 15:00 aber noch am Gleis und fehlte auf der Tafel. Also
    // eine Stunde früher anfangen und das Davor am Ende nur behalten, wenn
    // die Echtzeit sagt, dass der Zug noch kommt.
    $von = strtotime($date . ' ' . $time . ' Europe/Berlin');
    $bis = $von + $duration * 60;
    $ab  = $von - BOARD_LOOKBACK_MIN * 60;
    $abZeit = (new DateTimeImmutable('@' . $ab))->setTimezone(new DateTimeZone('Europe/Berlin'));

    if (!$isMvg) {
        $oebb = new OebbHafas($http, $config['providers']['oebb']);
        $res  = $oebb->stationBoard($station, $abZeit->format('Y-m-d'), $abZeit->format('H:i'), $arrivals,
            $duration + BOARD_LOOKBACK_MIN, 120, Products::bitmask($products));
        if ($res['ok']) {
            $entries = $res['data'];
            $info    = $res['station'];
            $sources[] = 'hafas';
        } else {
            $error = $res['error'];
        }
    }

    // MVG: nur für Abfahrten (Ankünfte kennt sie nicht), nur ab jetzt bis
    // einen Tag voraus, und nur, wo überhaupt eine MVG-Haltestelle ist.
    $offset = (int) floor((strtotime($date . ' ' . $time . ' Europe/Berlin') - time()) / 60);
    $mvgOn  = ($config['providers']['mvg']['enabled'] ?? false) === true;
    if ($mvgOn && !$arrivals && $offset > -15 && $offset < 1440) {
        $mvg  = new Mvg($http, $config['providers']['mvg']);
        $gids = $isMvg ? [substr($station, 4)] : [];
        $bLat = $lat ?? ($info['lat'] ?? null);
        $bLon = $lon ?? ($info['lon'] ?? null);
        if (!$isMvg && $bLat !== null && $bLon !== null && Mvg::inArea($bLat, $bLon)) {
            // Alle MVG-Halte des Bahnhofs, eine Woche gemerkt.
            $gkey = sprintf('mvgaround:%.4f,%.4f', $bLat, $bLon);
            $gids = $cache->get($gkey, 604800) ?? $mvg->stationsAround($bLat, $bLon);
            $cache->set($gkey, $gids);
        }
        if ($gids !== []) {
            $m = $mvg->departuresMany($gids, max(0, $offset), 40);
            if ($m['ok']) {
                $entries = mergeBoards($entries, $m['data']);
                $sources[] = 'mvg';
            } elseif ($entries === []) {
                $error = $m['error'];
            }
        }
    }

    // DB als letzte Quelle: sie kennt die lokalen Halte, über die sie
    // routet (Bushaltestellen mit DB-Kennung wie 790669), auch dort, wo
    // HAFAS ablehnt und die MVG nicht so weit vorausschaut. Siehe
    // DbVendo::departures().
    if ($entries === [] && !$isMvg && !$arrivals && ($config['providers']['db']['enabled'] ?? false) === true) {
        $res = (new DbVendo($http, $config['providers']['db']))->departures($station, $date, $time);
        if ($res['ok'] && $res['data'] !== []) {
            $entries = $res['data'];
            $sources[] = 'db';
            $error = null;
        } elseif ($error === null) {
            $error = $res['error'];
        }
    }

    if ($entries === [] && $error !== null) {
        fail('Tafel nicht verfügbar: ' . $error, 502);
    }

    // Auf das Zeitfenster beschränken - samt der Stunde davor, siehe oben -
    // und nach Plan sortieren. Die MVG liefert eine feste Anzahl, nicht ein
    // Zeitfenster.
    $entries = array_values(array_filter($entries, static function ($e) use ($ab, $bis) {
        $t = strtotime((string) $e['planned']);
        return $t !== false && $t >= $ab - 60 && $t <= $bis;
    }));
    usort($entries, static fn($a, $b) => strcmp((string) $a['planned'], (string) $b['planned']));

    // ECHTZEIT DER BAHNEN SELBST. HAFAS kennt an vielen Bahnhöfen nur den
    // Fahrplan (gemessen: Köln Hbf 0 von 30 Abfahrten mit Ist-Zeit, Bern 0
    // von 14). Mit Schlüssel ergänzen die DB (Timetables) an deutschen und
    // OJP an Schweizer Bahnhöfen Ist-Zeit, Gleiswechsel und Ausfall.
    if (!$isMvg && $entries !== []) {
        [$entries, $quelle] = enrichBoardRealtime($http, $config, $cache, $station, $entries, $ab, $bis, $arrivals);
        if ($quelle !== null) {
            $sources[] = $quelle;
        }
    }

    // Erst jetzt, mit allen Ist-Zeiten: was planmäßig vor dem Suchzeitpunkt
    // fuhr, bleibt nur, wenn es tatsächlich danach fährt.
    $entries = array_values(array_filter($entries, static fn($e) => boardStillDue($e, $von)));

    $payload = [
        'station'    => $info,
        'arrivals'   => $arrivals,
        'departures' => $entries,
        'sources'    => $sources,
        'until'      => date('c', $bis),
    ];
    $cache->set($key, $payload);
    ok($payload + ['cached' => false]);
}

/**
 * Gehört ein Eintrag noch auf die Tafel ab `$von`? Planmäßig ab dann immer
 * (eine Minute Spielraum wie bisher); planmäßig davor nur, wenn die Ist-Zeit
 * danach liegt und der Zug nicht ausfällt.
 */
function boardStillDue(array $e, int $von): bool
{
    $plan = strtotime((string) ($e['planned'] ?? ''));
    if ($plan === false) {
        return false;
    }
    if ($plan >= $von - 60) {
        return true;
    }
    $real = is_string($e['real'] ?? null) ? strtotime($e['real']) : false;
    return $real !== false && $real >= $von && empty($e['cancelled']);
}

/**
 * Eine Tafel um die Echtzeit von DB (OpenBoards, sonst Timetables) bzw. SBB (OJP) ergänzen.
 * Ohne Schlüssel, bei anderen Ländern oder wenn die Quelle schweigt, bleibt
 * die Tafel, wie sie ist.
 *
 * @return array{0:array,1:?string} Einträge und die beteiligte Quelle
 */
function enrichBoardRealtime(Http $http, array $config, Cache $cache, string $station, array $entries, int $von, int $bis, bool $arrivals): array
{
    try {
        if (preg_match('/^80\d{5}$/', $station)) {
            $db = new DbApi($http, $config['providers']['dbapi'] ?? [], $cache);
            if (!$db->isConfigured()) {
                return [$entries, null];
            }
            // OpenBoards zuerst; Timetables nur noch als Rückfall, bis die
            // DB sie abschaltet (vrsl. Mitte 2027).
            $res = $db->openBoard($station, $von, $bis, $arrivals);
            if (!$res['ok'] || $res['data'] === []) {
                $res = $db->board($station, $von, $bis);
            }
            $r = DbApi::enrichBoard($entries, $res['ok'] ? $res['data'] : [], $arrivals);
            return [$r['entries'], $r['matched'] > 0 ? 'db' : null];
        }
        if (preg_match('/^85\d{5}$/', $station)) {
            $ojp = new SwissOjp($http, $config['providers']['swiss'] ?? []);
            if (!$ojp->isConfigured()) {
                return [$entries, null];
            }
            $key = sprintf('ojpboard:%s:%s:%d', $station, $arrivals ? 'a' : 'd', intdiv($von, 300));
            $daten = $cache->get($key, 60);
            if ($daten === null) {
                // So viele Abfahrten, wie die Tafel zeigt - Zürich HB hat in
                // einer Stunde über hundert.
                $res = $ojp->stopEvents($station, $von - 60, $arrivals, min(150, max(30, count($entries) + 10)));
                $daten = $res['ok'] ? array_map(static function ($e) {
                    unset($e['onward'], $e['stop']);
                    return $e;
                }, $res['data']) : [];
                $cache->set($key, $daten);
            }
            $r = SwissOjp::enrichBoard($entries, $daten);
            return [$r['entries'], $r['matched'] > 0 ? 'ojp' : null];
        }
    } catch (Throwable $e) {
        // Beiwerk: ein Fehler hier darf die Tafel nicht kosten.
        error_log('[train-maxxing] Tafel-Echtzeit: ' . $e->getMessage());
    }
    return [$entries, null];
}

/**
 * MVG-Abfahrten in eine HAFAS-Tafel einsortieren.
 *
 * Gleiche Linie, gleiche Planminute: derselbe Zug. Dann bekommt der
 * HAFAS-Eintrag die Ist-Zeit der MVG, falls er selbst keine hat, und
 * behält seine jid. Alles andere - U-Bahn, Tram, Bus - kommt dazu.
 */
function mergeBoards(array $hafas, array $mvg): array
{
    // "RB 16" (MVG) und "RB16" (HAFAS) sind dieselbe Linie.
    $key = static fn(array $e): string => mb_strtolower(str_replace(' ', '', (string) $e['line']))
        . '|' . substr((string) $e['planned'], 0, 16);
    $index = [];
    foreach ($hafas as $i => $e) {
        $index[$key($e)] = $i;
    }
    foreach ($mvg as $e) {
        $k = $key($e);
        if (!isset($index[$k])) {
            $hafas[] = $e;
            continue;
        }
        $i = $index[$k];
        if ($hafas[$i]['real'] === null && $e['real'] !== null) {
            $hafas[$i]['real']  = $e['real'];
            $hafas[$i]['delay'] = $e['delay'];
        }
        if ($e['cancelled']) {
            $hafas[$i]['cancelled'] = true;
        }
        if (!empty($e['remarks'])) {
            $hafas[$i]['remarks'] = $e['remarks'];
        }
        $hafas[$i]['source'] = 'hafas+mvg';
    }
    return $hafas;
}

/**
 * Wagenreihung eines Zuges an einem Bahnhof - für den Umstiegsplan.
 *
 * Wo am Bahnsteig hält welcher Wagen, wo ist die 1. Klasse, wo das
 * Bordrestaurant, und welche Sektoren hat der Bahnsteig. Nur deutscher
 * Fernverkehr am Reisetag; sonst ist die Antwort leer.
 *
 * `time` darf ein paar Minuten danebenliegen (nachgemessen: ±8 min gehen) -
 * für den ankommenden Zug genügt deshalb seine Ankunftszeit.
 */
function handleSequence(Http $http, array $config, Cache $cache): void
{
    $eva  = trim((string) ($_GET['eva'] ?? ''));
    $cat  = strtoupper(trim((string) ($_GET['cat'] ?? '')));
    $num  = trim((string) ($_GET['num'] ?? ''));
    $time = trim((string) ($_GET['time'] ?? ''));
    if (!preg_match('/^\d{7}$/', $eva) || !preg_match('/^[A-Z]{1,5}$/', $cat)
        || !preg_match('/^\d{1,6}$/', $num) || strtotime($time) === false) {
        fail('Parameter "eva", "cat", "num" und "time" sind erforderlich.', 400);
    }
    // Schweiz: Train Formation Service (mit Schlüssel). Nur für heute - so
    // weit reicht der Dienst.
    if (str_starts_with($eva, '85')) {
        $sf = new SwissFormation($http, $config['providers']['swiss'] ?? []);
        $tag = (new DateTimeImmutable($time))->setTimezone(new DateTimeZone('Europe/Zurich'))->format('Y-m-d');
        if (!$sf->isConfigured() || $tag !== (new DateTimeImmutable('now', new DateTimeZone('Europe/Zurich')))->format('Y-m-d')) {
            ok(['sequence' => null]);
        }
        ok(['sequence' => swissFormation($sf, $cache, $num, $tag, $eva)]);
    }

    $wr = $config['providers']['wagenreihung'] ?? [];
    if (($wr['enabled'] ?? false) !== true || !str_starts_with($eva, '80')
        || !in_array($cat, ['ICE', 'IC', 'EC', 'ECE'], true)) {
        ok(['sequence' => null]);
    }
    $cs = new CoachSequence($http, $wr, $cache);
    $seq = $cs->sequence($eva, $num, $cat, $time);
    // Was die Wagenreihung gerade zeigt, gilt auch für die Suche: vorher
    // stand hier ICE 4 und in der Verbindung für nächsten Dienstag weiter
    // das ICE 1 von einem Sonntag.
    if (is_array($seq) && ($seq['series'] ?? '') !== '') {
        $fleet = new Fleet((string) $config['cache_dir']);
        if ($fleet->isAvailable()) {
            $fleet->record($cat, $num, (string) $seq['series'], (string) ($seq['seriesName'] ?? ''), substr((string) date('Y-m-d', strtotime($time)), 0, 10));
            $fleet->flush();
        }
    }
    if (is_array($seq)) {
        $seq['sectorGeo'] = sectorGeo($eva, (string) ($seq['platform'] ?? ''), $seq['sectors'] ?? []);
        $seq['awayFromZero'] = leavesFromMeterZero($eva, $seq['vehicles'] ?? []);
    }
    // `failed`: die DB war nicht erreichbar - etwas anderes als "gibt es nicht".
    ok(['sequence' => $seq] + ($cs->failed ? ['failed' => true] : []));
}

/**
 * KOPFBAHNHÖFE: Dort liegt Meter 0 der DB-Reihung am Prellbock, und jeder
 * Zug fährt von dort weg - die Fahrtrichtung steht fest, auch ohne
 * Sektorschilder in OSM (München Hbf hat keine).
 *
 * Nachgeprüft im Dezember 2026 an 23 Reihungen in München, Stuttgart,
 * Frankfurt und Leipzig: Der Zug beginnt IMMER genau 20 m nach Meter 0,
 * auch wenn er nur halb so lang ist wie der Bahnsteig. In Stuttgart
 * bestätigen die OSM-Schilder, dass Meter 0 (Sektor G) am Querbahnsteig
 * liegt. An Durchgangsbahnhöfen (Köln, Hannover) beginnen die Züge an
 * wechselnden Stellen.
 *
 * Darum gilt die Regel nur, wenn der Zug wirklich 10 bis 30 m nach Meter 0
 * beginnt - für die nicht einzeln geprüften Bahnhöfe der Liste die
 * Sicherung, und falls die DB die Zählung einmal umdreht.
 */
/** @param list<array{start:float,end:float}> $vehicles */
function leavesFromMeterZero(string $eva, array $vehicles): bool
{
    // Keine Konstante auf Dateiebene: die wäre erst definiert, wenn das
    // Skript diese Zeile erreicht - die Anfrage läuft aber vorher.
    $kopfbahnhoefe = [
        '8000261', // München Hbf
        '8000096', // Stuttgart Hbf
        '8000105', // Frankfurt (Main) Hbf
        '8010205', // Leipzig Hbf
        '8000250', // Wiesbaden Hbf
        '8000199', // Kiel Hbf
        '8002553', // Hamburg-Altona
    ];
    if (!in_array($eva, $kopfbahnhoefe, true) || $vehicles === []) {
        return false;
    }
    $vorn = min(array_map(static fn($v) => (float) ($v['start'] ?? -1), $vehicles));
    return $vorn >= 10 && $vorn <= 30;
}

/**
 * WO SEKTOR A UND DER LETZTE SEKTOR LIEGEN, aus den Sektorschildern in OSM
 * (data/sections.json, bin/build_sections.php). Daraus und aus dem nächsten
 * Halt bestimmt die App die Fahrtrichtung - die Wagenreihung der DB sagt
 * sie nicht.
 *
 * Schilder mit der Gleisnummer zuerst; sonst je Buchstabe das Schild am
 * nächsten zum Gleispunkt (die Nachbarbahnsteige liegen parallel, ihre
 * Sektoren laufen gleich). Liegen die beiden keine 60 m auseinander, passt
 * etwas nicht - dann keine Angabe.
 *
 * @param list<array{name:string,start:float,end:float}> $sectors
 * @return ?array{first: array{0:float,1:float}, last: array{0:float,1:float}}
 */
function sectorGeo(string $eva, string $platform, array $sectors): ?array
{
    static $alle = null;
    $alle ??= json_decode((string) @file_get_contents(__DIR__ . '/data/sections.json'), true) ?: [];
    $schilder = $alle[$eva] ?? [];
    if ($schilder === [] || count($sectors) < 2) {
        return null;
    }
    usort($sectors, static fn($x, $y) => $x['start'] <=> $y['start']);
    $erster = strtoupper((string) $sectors[0]['name']);
    $letzter = strtoupper((string) $sectors[count($sectors) - 1]['name']);
    $gleis = preg_replace('/\D.*$/', '', $platform);

    $mitte = static function (array $liste): ?array {
        if ($liste === []) {
            return null;
        }
        $la = array_sum(array_column($liste, 0)) / count($liste);
        $lo = array_sum(array_column($liste, 1)) / count($liste);
        return [$la, $lo];
    };
    $amGleis = array_values(array_filter($schilder, static fn($s) => $s[3] !== null && $gleis !== ''
        && preg_split('/[;,\/ ]+/', (string) $s[3]) !== false
        && in_array($gleis, preg_split('/[;,\/ ]+/', (string) $s[3]), true)));
    $a = $mitte(array_values(array_filter($amGleis, static fn($s) => $s[2] === $erster)));
    $z = $mitte(array_values(array_filter($amGleis, static fn($s) => $s[2] === $letzter)));

    if ($a === null || $z === null) {
        $bahnsteige = json_decode((string) @file_get_contents(__DIR__ . "/data/platforms/$eva.json"), true);
        $ref = $bahnsteige['trackPoints'][$gleis] ?? null;
        if (!is_array($ref)) {
            return null;
        }
        $nah = static function (string $b) use ($schilder, $ref): ?array {
            $best = null;
            $bestD = INF;
            foreach ($schilder as $s) {
                if ($s[2] !== $b) {
                    continue;
                }
                $d = hypot(($s[0] - $ref[0]) * 111320, ($s[1] - $ref[1]) * 111320 * cos(deg2rad((float) $ref[0])));
                if ($d < $bestD) {
                    [$best, $bestD] = [[$s[0], $s[1]], $d];
                }
            }
            // Ein Schild 150 m neben dem Gleispunkt gehört zu einem anderen Bahnhofsteil.
            return $bestD <= 400 ? $best : null;
        };
        $a = $nah($erster);
        $z = $nah($letzter);
    }
    if ($a === null || $z === null) {
        return null;
    }
    $abstand = hypot(($a[0] - $z[0]) * 111320, ($a[1] - $z[1]) * 111320 * cos(deg2rad($a[0])));
    return $abstand >= 60 ? ['first' => [round($a[0], 6), round($a[1], 6)], 'last' => [round($z[0], 6), round($z[1], 6)]] : null;
}

/**
 * Die Reihung eines Schweizer Zuges an einem Halt, gecacht.
 *
 * Gemerkt wird die ganze Formation (eine halbe Stunde), nicht die Reihung
 * am Halt: beim Umstieg fragt die App denselben Zug an zwei Bahnhöfen.
 */
function swissFormation(SwissFormation $sf, Cache $cache, string $num, string $tag, string $uic): ?array
{
    $key = 'sf:' . $tag . ':' . $num;
    $full = $cache->get($key, 1800);
    // Ohne Ergebnis nur zwei Minuten merken: ein Aussetzer sah sonst eine
    // halbe Stunde lang aus wie "keine Wagenreihung".
    if (!$full && $cache->get('leer:' . $key, 120) === null) {
        $full = $sf->full($num, $tag) ?? [];
        $full === [] ? $cache->set('leer:' . $key, 1) : $cache->set($key, $full);
    }
    return !$full ? null : SwissFormation::atStop($full, $uic);
}

/**
 * Baureihen der Schweizer Züge aus dem Train Formation Service.
 *
 * Wie CoachSequence::enrichAll() für die DB: nur am Reisetag, höchstens
 * acht Züge je Suche, gleichzeitig. Was gefunden wird, merkt sich danach
 * Fleet unter der Zugnummer - dann weiß auch die Suche für nächste Woche,
 * dass der IC 861 ein Giruno ist.
 */
function enrichSwissSeries(Http $http, array $config, Cache $cache, array $journeys, string $date): array
{
    $sf = new SwissFormation($http, $config['providers']['swiss'] ?? []);
    $heute = (new DateTimeImmutable('now', new DateTimeZone('Europe/Zurich')))->format('Y-m-d');
    if (!$sf->isConfigured() || $date !== $heute) {
        return $journeys;
    }
    $offen = [];
    $stellen = [];
    foreach ($journeys as $ji => $j) {
        foreach ($j['legs'] ?? [] as $li => $leg) {
            if (($leg['mode'] ?? '') !== 'train' || ($leg['series'] ?? null) !== null) {
                continue;
            }
            $num = trim((string) ($leg['trainNumber'] ?? ''));
            $cat = strtoupper(trim((string) ($leg['category'] ?? '')));
            $schweiz = str_starts_with((string) ($leg['from']['id'] ?? ''), '85')
                || str_starts_with((string) ($leg['to']['id'] ?? ''), '85');
            if (!$schweiz || !preg_match('/^\d{1,6}$/', $num)
                || !in_array($cat, ['IC', 'IR', 'EC', 'ECE', 'ICN', 'IRE', 'RE'], true)) {
                continue;
            }
            $stellen[$num][] = [$ji, $li];
            $offen[$num] = $num;
        }
    }
    if ($offen === []) {
        return $journeys;
    }
    $formation = [];
    $fragen = [];
    foreach ($offen as $num) {
        $hit = $cache->get('sf:' . $date . ':' . $num, 1800);
        if ($hit !== null) {
            $formation[$num] = $hit;
        } elseif (count($fragen) < 8) {
            $fragen['n' . $num] = $num;
        }
    }
    foreach ($fragen === [] ? [] : $sf->fullMany($fragen, $date) as $k => $full) {
        $num = $fragen[$k];
        $formation[$num] = $full ?? [];
        $cache->set('sf:' . $date . ':' . $num, $formation[$num]);
    }
    foreach ($formation as $num => $full) {
        $serie = $full === [] ? null : SwissFormation::seriesOf($full);
        if ($serie === null) {
            continue;
        }
        foreach ($stellen[$num] ?? [] as [$ji, $li]) {
            $journeys[$ji]['legs'][$li]['series'] = $serie['series'];
            $journeys[$ji]['legs'][$li]['seriesName'] = $serie['seriesName'];
        }
    }
    return $journeys;
}

/**
 * Eine verfolgte Verbindung zum Teilen ablegen.
 *
 * WOZU: "Ich bin im ICE 724, Ankunft 12:07" als Link, der beim Empfänger
 * live weiterläuft - mit derselben Verfolgung, die man selbst sieht. Die
 * Verbindung passt nicht in eine Adresse (sie trägt den Streckenverlauf
 * mit), also liegt sie hier unter einer zufälligen Kennung.
 *
 * Gespeichert wird nur die Verbindung, wie sie die App ohnehin kennt:
 * Züge, Halte, Zeiten. Kein Standort, keine Kennung des Teilenden. Die
 * Echtzeit holt sich der Empfänger selbst.
 */
function handleShare(Cache $cache): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        fail('Teilen geht nur per POST.', 405);
    }
    if (!$cache->isAvailable()) {
        fail('Teilen ist auf diesem Server nicht möglich (Cache nicht beschreibbar).', 503);
    }
    $raw = (string) file_get_contents('php://input', false, null, 0, SHARE_MAX_BYTES * 2 + 1);
    if ($raw === '' || strlen($raw) > SHARE_MAX_BYTES * 2) {
        fail('Die Verbindung fehlt oder ist zu groß.', 413);
    }
    try {
        $in = json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        fail('Die Verbindung ist kein gültiges JSON.', 400);
    }
    $j = is_array($in) ? ($in['journey'] ?? null) : null;
    if (!is_array($j) || !is_array($j['legs'] ?? null) || $j['legs'] === []) {
        fail('Das ist keine Verbindung.', 400);
    }

    $j = shareSlim($j);
    $json = json_encode($j, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?: '';
    // Zu groß? Dann ohne Streckenverlauf - die Karte zieht dann Geraden
    // zwischen den Halten, verfolgen lässt sich die Fahrt trotzdem.
    if (strlen($json) > SHARE_MAX_BYTES) {
        foreach ($j['legs'] as $i => $leg) {
            unset($j['legs'][$i]['geometry']);
        }
        $json = json_encode($j, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?: '';
    }
    if (strlen($json) > SHARE_MAX_BYTES) {
        fail('Die Verbindung ist zu groß zum Teilen.', 413);
    }

    $arrival = toTimestamp(is_string($j['arrival'] ?? null) ? $j['arrival'] : null) ?? time();
    $expires = min(time() + SHARE_MAX_TTL, max(time() + 3600, $arrival + SHARE_AFTER_ARRIVAL));

    // 12 Zeichen aus 62: nicht zu erraten, und kurz genug für eine Nachricht.
    $zeichen = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    $id = '';
    foreach (str_split(random_bytes(12)) as $b) {
        $id .= $zeichen[ord($b) % strlen($zeichen)];
    }

    $cache->set('share:' . $id, ['journey' => $j, 'expires' => $expires]);
    ok(['id' => $id, 'expires' => date('c', $expires)]);
}

/**
 * Nur, was die Verfolgung braucht. Alles andere - Preise, Tarifschlüssel,
 * Pünktlichkeitshistorie, Anzeigezustand der Liste - bleibt beim Teilenden.
 */
function shareSlim(array $j): array
{
    $journeyKeys = ['id', 'departure', 'arrival', 'departureReal', 'arrivalReal', 'durationMin',
        'changes', 'countries', 'legs', 'source', 'rerouted', 'trains'];
    $legKeys = ['mode', 'kind', 'jid', 'dbJourneyId', 'category', 'categoryName', 'line', 'trainNumber',
        'name', 'direction', 'operator', 'from', 'to', 'stops', 'departure', 'arrival', 'departureReal',
        'arrivalReal', 'durationMin', 'cancelled', 'geometry', 'changesPlace', 'transferMin',
        'distance', 'durationEstimated', 'distanceEstimated', 'series', 'seriesName', 'seriesLearned', 'transferWalkSec'];
    $out = array_intersect_key($j, array_flip($journeyKeys));
    $out['legs'] = [];
    foreach ($j['legs'] as $leg) {
        if (is_array($leg)) {
            $out['legs'][] = array_intersect_key($leg, array_flip($legKeys));
        }
    }
    // Die ursprünglich gebuchte Ankunft, für die Fahrgastrechte beim Empfänger.
    $gebucht = $j;
    for ($n = 0; is_array($gebucht['original'] ?? null) && $n < 10; $n++) {
        $gebucht = $gebucht['original'];
    }
    if ($gebucht !== $j && isset($gebucht['arrival'])) {
        $out['bookedArrival'] = $gebucht['arrival'];
    }
    return $out;
}

/** Eine geteilte Verbindung abholen. */
function handleShared(Cache $cache): void
{
    $id = (string) ($_GET['id'] ?? '');
    if (!preg_match('/^[A-Za-z0-9]{8,20}$/', $id)) {
        fail('Diese Kennung gibt es nicht.', 404);
    }
    $hit = $cache->get('share:' . $id, SHARE_MAX_TTL);
    if (!is_array($hit) || ($hit['expires'] ?? 0) < time()) {
        fail('Diese geteilte Verbindung ist abgelaufen oder existiert nicht.', 404);
    }
    ok(['journey' => $hit['journey'], 'expires' => date('c', (int) $hit['expires'])]);
}

/** Zugnummer des ersten Zuges einer Verbindung, '' wenn unbekannt. */
function firstTrainNumber(array $journey): string
{
    foreach (($journey['legs'] ?? []) as $leg) {
        if (($leg['mode'] ?? '') === 'train') {
            return trim((string) ($leg['trainNumber'] ?? ''));
        }
    }
    return '';
}

/**
 * Kurzbezeichnungen der Züge einer Verbindung, z.B. ["ICE 599", "RE 5"].
 *
 * @return string[]
 */
function trainLabels(array $journey): array
{
    $out = [];
    foreach (($journey['legs'] ?? []) as $leg) {
        if (($leg['mode'] ?? '') !== 'train') {
            continue;
        }
        // Dieselbe Regel wie trainLabel() im Frontend: im Linienverkehr
        // benennt die LINIE den Zug ("S 33", "U5"), im Fernverkehr die
        // Zugnummer ("ICE 593"). Vorher stand hier `trainNumber ?? line` -
        // ein leerer String ist aber nicht null, der Rückfall griff nie, und
        // aus der U5 wurde ein nacktes "U".
        $cat  = trim((string) ($leg['category'] ?? ''));
        $line = trim((string) ($leg['line'] ?? ''));
        $num  = trim((string) ($leg['trainNumber'] ?? ''));

        // Eine Linie, die mit einem Buchstaben beginnt ("S5", "RE3", "U5"),
        // benennt sich selbst - die Gattung davor waere hoechstens falsch:
        // HAFAS fuehrt die Muenchner S-Bahn unter der Gattung "DB", und
        // "DB S5" steht auf keinem Bahnsteig. Nur eine rein numerische Linie
        // ("33") braucht die Gattung davor.
        if ($line !== '') {
            $label = $cat !== '' && preg_match('/^\d/', $line) ? $cat . ' ' . $line : $line;
        } else {
            $label = trim($cat . ' ' . $num);
        }
        if ($label !== '') {
            $out[] = $label;
        }
    }
    return $out;
}

/**
 * Wechselkurse der Europäischen Zentralbank.
 *
 * WOZU: Die Preise kommen von der DB und damit in Euro. Wer eine Fahrt
 * München-Zürich einordnen will, denkt aber in beiden Währungen. Ein
 * Gegenwert in Franken beantwortet das, ohne dass wir Preise aus einer
 * zweiten Quelle bräuchten.
 *
 * WARUM DIE EZB: keine Registrierung, kein Schlüssel, offizieller
 * Referenzkurs, und sie nennt das Datum dazu. Der Referenzkurs ist bewusst
 * KEIN Bankkurs - beim Kartenzahlen kommen Aufschläge dazu. Deshalb wird er
 * in der Anzeige auch als Näherung gekennzeichnet.
 *
 * Die Kurse werden einmal am Werktag gegen 16 Uhr veröffentlicht; sechs
 * Stunden Cache sind entsprechend großzügig genug.
 */
function handleFxRate(Http $http, array $config, Cache $cache): void
{
    $key    = 'fx:ecb';
    $cached = $cache->get($key, (int) ($config['cache_ttl']['fxrate'] ?? 21600));
    if ($cached !== null) {
        ok($cached + ['cached' => true]);
    }

    $res = $http->request('GET', 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml',
        ['Accept' => 'application/xml']);
    if (!$res['ok'] || !is_string($res['body']) || $res['body'] === '') {
        // Kurse sind Beiwerk - ohne sie fehlt nur der Gegenwert.
        ok(['base' => 'EUR', 'rates' => [], 'date' => null, 'error' => 'EZB nicht erreichbar']);
    }

    $rates = [];
    if (preg_match_all("/currency='([A-Z]{3})'\s+rate='([0-9.]+)'/", $res['body'], $m, PREG_SET_ORDER)) {
        foreach ($m as $hit) {
            $rates[$hit[1]] = (float) $hit[2];
        }
    }
    if ($rates === []) {
        ok(['base' => 'EUR', 'rates' => [], 'date' => null, 'error' => 'Kursliste unlesbar']);
    }

    preg_match("/time='(\d{4}-\d{2}-\d{2})'/", $res['body'], $d);

    $payload = [
        'base'  => 'EUR',
        'rates' => $rates,
        'date'  => $d[1] ?? null,
        'note'  => 'EZB-Referenzkurs, kein Bankkurs.',
    ];
    $cache->set($key, $payload);
    ok($payload + ['cached' => false]);
}

/**
 * Bahnsteige eines Bahnhofs, für den Umstiegsplan.
 *
 * Beantwortet die Frage, die bei vier Minuten Umsteigezeit wirklich zählt:
 * liegen Ankunfts- und Abfahrtsgleis nebeneinander oder an entgegengesetzten
 * Enden, und muss ich dabei die Ebene wechseln.
 *
 * Quelle ist OpenStreetMap. Das ist bewusst KEIN Gebäudeplan - Treppen und
 * Laufwege sind dort zu lückenhaft erfasst, um daraus einen Fußweg zu
 * rechnen. Geliefert werden Lage und Ebene der Bahnsteige, alles Weitere
 * wäre geraten.
 */
/**
 * Große Baustellen im Netz, mit betroffenem Abschnitt und Zeitraum.
 *
 * ZWEI QUELLEN, weil keine allein reicht:
 *
 *   strecken.info (DB InfraGO) für DEUTSCHLAND. Liefert Totalsperrungen im
 *   ganzen Netz, mit Betriebsstelle, Zeitraum, Art der Arbeiten und
 *   Streckennummer.
 *
 *   HAFAS Information Manager der ÖBB für OESTERREICH und die Schweiz.
 *
 * Deutschland steht vorn: das Netz ist das größte im deutschsprachigen
 * Raum, und die österreichische Quelle liefert ohnehin fast nur Meldungen
 * zu Nebenbahnen. Fällt eine Quelle aus, bleibt die andere - eine leere
 * Liste gibt es nur, wenn beide schweigen.
 *
 * STRECKENVERLAUF: Die ÖBB liefert ihn mit. Für die deutschen Abschnitte
 * wird er über die Streckennummer aus OpenStreetMap geholt (RailGeometry),
 * nach und nach und dauerhaft gecacht. Wo er fehlt, zeichnet die Karte die
 * Verbindung der beiden Endpunkte.
 */
function handleWorks(Http $http, array $config, Cache $cache): void
{
    $days = max(1, min(90, (int) ($_GET['days'] ?? 30)));

    // "works2": seit dem Verlauf aus den Kacheln von strecken-info - die
    // alten Einträge ohne ihn sollen nicht noch eine Stunde gelten.
    $key    = 'works8:' . $days;
    $cached = $cache->get($key, (int) ($config['cache_ttl']['works'] ?? 3600));
    if ($cached !== null) {
        ok(['works' => $cached, 'cached' => true]);
    }

    $works  = [];
    $fehler = [];

    // --- Deutschland ---------------------------------------------------
    if (($config['providers']['streckeninfo']['enabled'] ?? true) === true) {
        $si  = new StreckenInfo($http, $cache, $config['providers']['streckeninfo'] ?? []);
        $res = $si->works($days);
        if ($res['ok']) {
            // Verlauf aus dem Netz der DB selbst - siehe addGeometry().
            $works = array_merge($works, $si->addGeometry($res['data']));
        } else {
            $fehler[] = $res['error'];
        }
    }

    // --- Österreich ------------------------------------------------------
    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    $res  = $oebb->works($days);
    if ($res['ok']) {
        $works = array_merge($works, $res['data']);
    } else {
        $fehler[] = $res['error'];
    }

    // --- Schweiz: geplante Unterbrüche aus SIRI-SX ----------------------
    // Eigener Token (opentransportdata.swiss, "SIRI-SX Planned"). Die ÖBB
    // liefert nur Österreich.
    $ch = new SwissSiriSx($http, $cache, $config['providers']['swiss'] ?? [], $oebb);
    if ($ch->isConfigured()) {
        $res = $ch->works($days);
        if ($res['ok']) {
            $works = array_merge($works, $res['data']);
        } else {
            $fehler[] = $res['error'];
        }
    }

    if ($works === []) {
        // Beiwerk - ohne Baustellenliste funktioniert alles andere weiter.
        ok(['works' => [], 'error' => implode('; ', array_filter($fehler))]);
    }

    // Die wichtigsten zuerst. "Wichtig" heißt hier dreierlei, in dieser
    // Reihenfolge: Deutschland, dann Fernverkehr, dann Dauer.
    //
    // Die Reihenfolge zählt, weil die Liste nur die ersten Einträge zeigt.
    // Nach Dauer allein standen dort österreichische Nebenbahnen mit den
    // längsten Sperrungen - richtig sortiert, aber nicht das, was jemand
    // sucht, der wissen will, wo im Netz gerade gebaut wird.
    usort($works, static function (array $a, array $b): int {
        $land = (int) (($b['country'] ?? '') === 'de') <=> (int) (($a['country'] ?? '') === 'de');
        if ($land !== 0) {
            return $land;
        }
        $fern = (int) ($b['longDistance'] ?? false) <=> (int) ($a['longDistance'] ?? false);
        if ($fern !== 0) {
            return $fern;
        }
        $da = strtotime((string) $a['end']) - strtotime((string) $a['start']);
        $db = strtotime((string) $b['end']) - strtotime((string) $b['start']);
        return $db <=> $da;
    });

    // Streckenverlauf ergänzen, soweit noch nicht bekannt. Nur für die
    // vorderen Einträge, und die Ergebnisse halten dreißig Tage - der
    // Verlauf einer Strecke ändert sich nicht.
    if (($config['providers']['overpass']['enabled'] ?? false) === true) {
        $rg = new RailGeometry($http, $cache, $config['providers']['overpass']);
        $works = $rg->enrich($works);
    }

    $cache->set($key, $works);
    ok(['works' => $works, 'cached' => false]);
}

function handlePlatforms(Http $http, array $config, Cache $cache): void
{
    if (($config['providers']['overpass']['enabled'] ?? false) !== true) {
        ok(['platforms' => [], 'note' => 'Overpass-Provider ist abgeschaltet.']);
    }

    $lat = (float) ($_GET['lat'] ?? 0);
    $lon = (float) ($_GET['lon'] ?? 0);
    if ($lat === 0.0 || $lon === 0.0 || abs($lat) > 90 || abs($lon) > 180) {
        fail('Parameter "lat" und "lon" sind erforderlich.', 400);
    }

    $station = stationData($http, $config, $cache, $lat, $lon, $why);
    if ($station === null) {
        // Grund mitgeben: ohne ihn ist im Betrieb nicht zu unterscheiden, ob
        // Overpass überlastet war oder der Bahnhof schlicht nicht kartiert ist.
        ok(['platforms' => [], 'error' => $why ?? 'Bahnhofsdaten nicht verfügbar.']);
    }

    $from = trim((string) ($_GET['from'] ?? ''));
    $to   = trim((string) ($_GET['to'] ?? ''));

    // U-Bahn ohne Gleisnummer: das Gleis aus Linie und Richtung, wo der
    // Bahnhof ein gezeichnetes Wegenetz hat (StationWalks::trackFor).
    $netz = StationWalks::load(__DIR__ . '/data/walks', trim((string) ($_GET['eva'] ?? '')));
    $walkNames = null;
    if ($netz !== null) {
        $richtung = static function (string $p): ?array {
            return preg_match('/^(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)$/', $p, $m) ? [(float) $m[1], (float) $m[2]] : null;
        };
        if ($from === '' && ($_GET['fromLine'] ?? '') !== '') {
            // Angekommen: fromToward ist der Halt davor.
            $from = $netz->trackFor((string) $_GET['fromLine'], $richtung((string) ($_GET['fromToward'] ?? '')), true) ?? '';
        }
        if ($to === '' && ($_GET['toLine'] ?? '') !== '') {
            $to = $netz->trackFor((string) $_GET['toLine'], $richtung((string) ($_GET['toToward'] ?? ''))) ?? '';
        }
        if ($from !== '' && $to !== '') {
            $walkNames = ['from' => $netz->trackName($from), 'to' => $netz->trackName($to)];
        }
    }

    // SEKTOREN WEG: Schweizer Gleise kommen oft mit Sektoren ("7AB", "4CD",
    // "1A-C"). Bahnsteige und Wegenetz kennen nur "7" - mit Sektor fand sich
    // in Zürich kein einziger Weg. Nur wenn es das Gleis so nicht gibt:
    // Mainz hat echte Gleise "2a".
    $bekannt = [];
    foreach ($station['platforms'] as $p) {
        foreach ($p['tracks'] ?? [] as $t) {
            $bekannt[(string) $t] = true;
        }
    }
    foreach (array_keys($netz?->raw()['tracks'] ?? []) as $t) {
        $bekannt[(string) $t] = true;
    }
    $from = trackWithoutSectors($from, $bekannt);
    $to = trackWithoutSectors($to, $bekannt);

    // Aufzüge und Rolltreppen: der Zustand von der DB (FaSta), gelegt auf
    // die Verbinder aus OSM. Nur an deutschen Bahnhöfen und mit Schlüssel.
    $station += facilityStatus($http, $config, $cache, trim((string) ($_GET['eva'] ?? '')), $station['connectors'] ?? []);

    // Ohne Gleisangaben nur die Bahnsteige - dann will jemand bloß wissen,
    // was der Bahnhof überhaupt hat. Das ist inzwischen der Normalfall:
    // der Plan wird an JEDEM Umstieg angeboten, und die Gleisnummer steht
    // im Fahrplan längst nicht immer.
    if ($from === '' || $to === '') {
        ok([
            'platforms'   => $station['platforms'],
            'trackPoints' => $station['trackPoints'] ?? [],
            'connectors'  => $station['connectorsLive'] ?? $station['connectors'] ?? [],
            'outages'     => $station['outages'] ?? [],
            'facilitySource' => $station['facilitySource'] ?? null,
        ]);
    }

    $find = static function (array $platforms, string $track): ?array {
        foreach ($platforms as $p) {
            foreach ($p['tracks'] as $t) {
                if ((string) $t === $track) {
                    return $p;
                }
            }
        }
        return null;
    };

    $a = $find($station['platforms'], $from);
    $b = $find($station['platforms'], $to);

    // KEIN LAUFWEG MEHR. Früher wurde hier aus den Fußwegen und Treppen
    // von OpenStreetMap der genaue Weg von Bahnsteig zu Bahnsteig gerechnet
    // und samt Meter- und Minutenangabe angezeigt. Die Rechnung stand und
    // fiel damit, wie vollständig ein Bahnhof innen kartiert ist - und das
    // ist er fast nirgends. Herausgekommen sind zu oft Wege, die es so nicht
    // gibt, und Zahlen, die genauer aussahen als sie waren. Der Plan zeigt
    // jetzt nur noch die LAGE der beiden Bahnsteige; wie man dazwischen
    // läuft, sieht man auf der Karte selbst.
    // Derselbe Bahnsteig: laut OSM-Fläche, oder laut gezeichnetem Wegenetz,
    // wo OSM einen Bahnsteig in Teilflächen zerlegt (Augsburg 4/5).
    $gleich = $a !== null && $a === $b;
    if (!$gleich && $from !== '' && $to !== '' && $from !== $to) {
        $gleich = StationWalks::load(__DIR__ . '/data/walks', trim((string) ($_GET['eva'] ?? '')))
            ?->sharesPlatform($from, $to) ?? false;
    }
    ok([
        'platforms' => $station['platforms'],
        // Der Punkt auf dem Gleis, wo OSM einen Haltepunkt kennt. Er ist die
        // bessere Markierung als der Schwerpunkt der Bahnsteigfläche - siehe
        // Overpass::stationData().
        'trackPoints' => $station['trackPoints'] ?? [],
        // Treppen, Rolltreppen und Aufzüge - wo es von Ebene zu Ebene geht.
        'connectors'  => $station['connectorsLive'] ?? $station['connectors'] ?? [],
        // Defekte Aufzüge und Rolltreppen laut DB, auch die, die OSM nicht kennt.
        'outages'     => $station['outages'] ?? [],
        'facilitySource' => $station['facilitySource'] ?? null,
        // Damit die Anzeige "gleicher Bahnsteig" von "andere Seite der Halle"
        // unterscheiden kann.
        'samePlatform' => $gleich,
        // Die Gleise, wie sie hier gelten (ohne Sektoren) - zum Hervorheben.
        'fromTrack' => $from,
        'toTrack' => $to,
        // AUSNAHME vom "kein Laufweg": wo das Wegenetz eines Bahnhofs von
        // Hand gezeichnet und abgenommen ist (StationWalks), gibt es den Weg
        // doch - nur dort, und nur aus abgenommenen Abschnitten. Mit
        // review=1 auch die übrigen, für die Prüfung.
        'walk' => $weg = stationWalk(trim((string) ($_GET['eva'] ?? '')), $from, $to,
            ($_GET['review'] ?? '') === '1', $gleich),
        // OHNE TREPPEN: nur, wenn der kürzeste Weg Treppen oder Rolltreppen
        // hat und es über Aufzüge auch geht.
        // Der Grundriss der Ebenen, über die der Weg führt - hell unter dem
        // Weg, je nach gezeigter Ebene (StationWalks::levelPlan).
        'levelPlan' => $weg !== null
            // Als Objekt: Ebenen 0 und 1 wurden sonst eine JSON-Liste.
            ? ((object) (StationWalks::load(__DIR__ . '/data/walks', trim((string) ($_GET['eva'] ?? '')))?->levelPlan($weg['points'] ?? []) ?? []))
            : null,
        'walkStepFree' => $ohne = ($weg !== null && array_filter($weg['changes'] ?? [], static fn($c) => $c['kind'] !== 'elevator') !== []
            ? stationWalk(trim((string) ($_GET['eva'] ?? '')), $from, $to, ($_GET['review'] ?? '') === '1', $gleich, true)
            : null),
        // Wo im Zug der Weg anfängt bzw. ankommt: "vorne", "mitte", "hinten" -
        // für beide Varianten, der Aufzug liegt oft woanders als die Treppe.
        'trainParts' => $weg !== null ? walkTrainParts(trim((string) ($_GET['eva'] ?? '')), $from, $to, $weg) : null,
        'trainPartsStepFree' => $ohne !== null ? walkTrainParts(trim((string) ($_GET['eva'] ?? '')), $from, $to, $ohne) : null,
        // Gehzeit laut offiziellem Wegenetz des Bahnhofs (DELFI), wo es eins
        // gibt - ohne gezeichneten Weg, nur die Minuten.
        'delfiWalk' => (new DelfiData(__DIR__ . '/data/delfi'))->walk($lat, $lon, $from, $to),
        // Wie die beiden Enden heißen, wenn eins eine U-Bahn war: "U4/U5"
        // statt einer Gleisnummer, die es nicht gibt.
        'walkNames' => $walkNames,
    ]);
}

/**
 * "7AB" -> "7", "1A-C" -> "1", "4 CD" -> "4" - wenn es das Gleis mit Sektor
 * nicht gibt, die Nummer davor aber schon. Sonst unverändert.
 *
 * @param array<string,bool> $bekannt
 */
function trackWithoutSectors(string $gleis, array $bekannt): string
{
    if ($gleis === '' || isset($bekannt[$gleis])) {
        return $gleis;
    }
    if (preg_match('/^(\d{1,3})\s*[A-H](?:-?[A-H])*$/', $gleis, $m) && isset($bekannt[$m[1]])) {
        return $m[1];
    }
    return $gleis;
}

/** Der Laufweg aus dem gezeichneten Wegenetz des Bahnhofs, sonst null. */
function stationWalk(string $eva, string $from, string $to, bool $review, bool $same, bool $stepFree = false): ?array
{
    if ($same || $from === $to) {
        return null;
    }
    $netz = StationWalks::load(__DIR__ . '/data/walks', $eva);
    return $netz?->route($from, $to, $review, $stepFree);
}

/**
 * Vorne, Mitte oder hinten im Zug - am Ankunfts- und am Abfahrtsgleis.
 * fromPrev: der Halt vor dem Umstieg (woher der ankommende Zug kommt),
 * toNext: der Halt danach (wohin der abfahrende fährt), je "lat,lon".
 */
function walkTrainParts(string $eva, string $from, string $to, array $weg): ?array
{
    $netz = StationWalks::load(__DIR__ . '/data/walks', $eva);
    $pts = $weg['points'] ?? [];
    if ($netz === null || count($pts) < 2) {
        return null;
    }
    $lage = static function (string $k): ?array {
        return preg_match('/^(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)$/', (string) ($_GET[$k] ?? ''), $m) === 1
            ? [(float) $m[1], (float) $m[2]] : null;
    };
    $vor = $lage('fromPrev');
    $nach = $lage('toNext');
    return [
        'from' => $vor ? $netz->trainPart($from, $pts[0], $vor, true) : null,
        'to'   => $nach ? $netz->trainPart($to, $pts[count($pts) - 1], $nach, false) : null,
    ];
}

/**
 * Die mitgelieferten Bahnsteige des nächstgelegenen großen Bahnhofs, wenn
 * er höchstens BUNDLED_STATION_M entfernt ist - sonst null.
 *
 * Die Koordinate der Anfrage stammt aus dem Fahrplan und liegt je nach
 * Quelle ein paar hundert Meter neben der aus stations.js; die Abfrage
 * dahinter fasst ohnehin 350 m um den Bahnhof.
 */
function bundledStation(float $lat, float $lon): ?array
{
    static $index = null;
    $dir = __DIR__ . '/data/platforms';
    if ($index === null) {
        $roh = @file_get_contents($dir . '/index.json');
        $index = $roh === false ? [] : (json_decode($roh, true) ?: []);
    }
    $best = null;
    $bestM = BUNDLED_STATION_M;
    $kx = cos(deg2rad($lat));
    foreach ($index as $eva => [$la, $lo]) {
        $m = hypot(($la - $lat) * 111320, ($lo - $lon) * 111320 * $kx);
        if ($m < $bestM) {
            $bestM = $m;
            $best = (string) $eva;
        }
    }
    if ($best === null || !preg_match('/^\d{7}$/', $best)) {
        return null;
    }
    $roh = @file_get_contents("$dir/$best.json");
    $daten = $roh === false ? null : json_decode($roh, true);
    return is_array($daten) && ($daten['platforms'] ?? []) !== [] ? $daten : null;
}

/**
 * Zustand der Aufzüge und Rolltreppen eines deutschen Bahnhofs (DB FaSta).
 *
 * Die Bahnhofsnummer ändert sich nie (30 Tage Cache), der Zustand ständig
 * (fünf Minuten). Ohne Schlüssel oder EVA-Nummer: leer.
 *
 * @return array{connectorsLive?:array,outages?:array,facilitySource?:string}
 */
function facilityStatus(Http $http, array $config, Cache $cache, string $eva, array $connectors): array
{
    if (!preg_match('/^80\d{5}$/', $eva)) {
        return [];
    }
    $db = new DbApi($http, $config['providers']['dbapi'] ?? [], $cache);
    if (!$db->isConfigured()) {
        return [];
    }
    try {
        $nummer = $db->stationNumber($eva);
        if ($nummer === null) {
            return [];
        }
        $fkey = 'fasta:' . $nummer;
        $anlagen = $cache->get($fkey, 300);
        if ($anlagen === null) {
            $res = $db->facilities($nummer);
            if (!$res['ok']) {
                return [];
            }
            $anlagen = $res['data'];
            $cache->set($fkey, $anlagen);
        }
        $r = DbApi::applyFacilities($connectors, $anlagen);
        return ['connectorsLive' => $r['connectors'], 'outages' => $r['outages'], 'facilitySource' => 'db'];
    } catch (Throwable $e) {
        error_log('[train-maxxing] FaSta: ' . $e->getMessage());
        return [];
    }
}

/**
 * Die Bahnsteige eines Bahnhofs, gecacht.
 *
 * Auf drei Nachkommastellen gerundet (~100 m): Anfragen zum selben Bahnhof
 * treffen denselben Cache-Eintrag, auch wenn die Quellen leicht abweichende
 * Mittelpunkte melden. Bahnsteige bewegen sich nicht, deshalb eine Woche -
 * das schont den Gemeinschaftsdienst Overpass.
 *
 * @return ?array{platforms:array,trackPoints:array}
 */
function stationData(Http $http, array $config, Cache $cache, float $lat, float $lon, ?string &$error = null): ?array
{
    $key  = sprintf('station:%.3f,%.3f', $lat, $lon);
    $long = (int) ($config['cache_ttl']['platforms'] ?? 604800);

    // DIE GROSSEN BAHNHÖFE STEHEN FEST IM PROJEKT (bin/build_platforms.php)
    // und gehen dem Cache VOR: Sonst zeigte die Karte nach einer Korrektur
    // der Datei (Baden CH: Gleispunkte in die Bahnsteigmitte) bis zu einer
    // Woche lang die alten Punkte - und zog vom Ende des Laufwegs eine Linie
    // zum alten Gleispunkt.
    $fest = bundledStation($lat, $lon);
    if ($fest !== null) {
        return $fest;
    }

    // Gelesen wird auch, was älter ist als eine Woche - als Rückfall, falls
    // Overpass gerade nicht antwortet (siehe unten). Bahnsteige bewegen
    // sich nicht; ein Plan von vor drei Wochen ist besser als keiner.
    $cached = $cache->get($key, $long * 5);
    // Einträge von vor den Treppen und Aufzügen einmal neu holen - sonst
    // fehlten sie eine Woche lang an jedem schon besuchten Bahnhof.
    if ($cached !== null && !array_key_exists('connectors', $cached)) {
        $cached = null;
    }
    $alt = $cached !== null && ($cached['platforms'] ?? []) !== [] ? $cached : null;
    if ($cached !== null && time() - (int) ($cached['ts'] ?? 0) > $long) {
        $cached = null; // abgelaufen: neu fragen, $alt bleibt als Rückfall
    }
    if ($cached !== null) {
        // Ein LEERES Ergebnis darf nicht eine Woche lang gelten. Overpass
        // antwortet unter Last mit Zeitüberschreitungen; die Antwort ist dann
        // formal in Ordnung, aber leer. Ohne diese Unterscheidung merkt sich
        // der Cache einen einmaligen Aussetzer als "Bahnhof nicht kartiert" -
        // und der Umstiegsplan bleibt tagelang weg.
        $leer = ($cached['platforms'] ?? []) === [];
        $alter = time() - (int) ($cached['ts'] ?? 0);
        if (!$leer || $alter < 900) {
            return $cached;
        }
    }

    $op  = new Overpass($http, $config['providers']['overpass'], $cache);
    $res = $op->stationData($lat, $lon);
    if (!$res['ok']) {
        if ($alt !== null) {
            return $alt;
        }
        $error = $res['error'];
        return null;
    }

    $cache->set($key, $res['data'] + ['ts' => time()]);
    return $res['data'];
}

function handleJourneys(Http $http, array $config, Cache $cache): void
{
    $from = trim((string) ($_GET['from'] ?? ''));
    $to   = trim((string) ($_GET['to'] ?? ''));
    $date = trim((string) ($_GET['date'] ?? ''));
    $time = trim((string) ($_GET['time'] ?? '08:00'));

    if ($from === '' || $to === '') {
        fail('Parameter "from" und "to" sind erforderlich (EVA-Nummern oder Adressen).', 400);
    }
    if (strlen($from) > 300 || strlen($to) > 300) {
        fail('Parameter "from" oder "to" ist zu lang.', 400);
    }
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        fail('Parameter "date" muss YYYY-MM-DD sein.', 400);
    }
    if (!preg_match('/^\d{2}:\d{2}$/', $time)) {
        fail('Parameter "time" muss HH:MM sein.', 400);
    }

    $arrival     = ($_GET['arrival'] ?? '0') === '1';
    $travelClass = ((string) ($_GET['class'] ?? '2')) === '1' ? 1 : 2;
    $results     = max(1, min(12, (int) ($_GET['results'] ?? 8)));

    $discounts = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['discounts'] ?? ''))),
        static fn($d) => $d !== ''
    ));

    $viaIds = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['via'] ?? ''))),
        static fn($v) => $v !== ''
    ));

    // Verkehrsmittel-Auswahl. Fehlt der Parameter, ist alles erlaubt.
    $products = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['products'] ?? ''))),
        static fn($p) => $p !== '' && in_array($p, Products::allIds(), true)
    ));

    // Mindestumsteigezeit. Unter einer Minute ist keine Umsteigezeit, deshalb
    // ist 1 die Untergrenze; 60 Minuten sind die sinnvolle Obergrenze.
    $minChange = isset($_GET['minchange'])
        ? max(1, min(60, (int) $_GET['minchange']))
        : null;

    // Blättern: Kontext aus der vorigen Antwort. HAFAS liefert je Anfrage
    // nur rund sechs Treffer, weitere Abfahrten gibt es nur so. Der Kontext
    // trägt seine Richtung selbst - der aus 'scrollBack' führt zu früheren
    // Abfahrten, der aus 'scroll' zu späteren.
    $scroll = trim((string) ($_GET['scroll'] ?? ''));

    // ECHTZEIT-ROUTING für alles, was bald fährt. Wer jetzt losfahren will,
    // braucht keine Verbindung, deren Anschluss eine Verspätung längst
    // gekappt hat - und keine, die über einen ausgefallenen Zug führt. Für
    // die Suche nach nächster Woche gibt es keine Echtzeitlage; dort bleibt
    // es beim Fahrplan.
    $realtime = isNearNow($date, $time);

    $cacheKey = 'jny:' . implode('|', [
        $realtime ? 'rt' : 'plan',
        $from, $to, $date, $time, $arrival ? 'a' : 'd',
        $travelClass, $results, implode('+', $discounts), implode('+', $viaIds),
        implode('+', $products), $minChange ?? '-',
        $scroll === '' ? '-' : substr(sha1($scroll), 0, 12),
    ]) . ageKey();
    $cached = $cache->get($cacheKey, (int) $config['cache_ttl']['journeys']);
    if ($cached !== null) {
        ok($cached + ['cached' => true]);
    }

    $notices = [];

    // --- 0. Stadtfahrt oder Zubringer in München? ----------------------
    //
    // Siehe CityTrips. Kurz: liegen beide Enden im MVG-Netz, sucht (auch)
    // die MVG. Ist nur ein Ende ein reiner MVG-Halt, sucht HAFAS ab bzw. bis
    // München Hbf, und die MVG liefert das Stück dazu.
    $coord = static fn(string $k): ?float => is_numeric($_GET[$k] ?? null) ? (float) $_GET[$k] : null;
    $mvg = ($config['providers']['mvg']['enabled'] ?? false) === true
        ? new Mvg($http, $config['providers']['mvg']) : null;
    $city = null;          // 'local' | 'from' | 'to'
    $fromGid = null;
    $toGid = null;
    $hubGid = null;
    $fromIsMvg = str_starts_with($from, 'mvg:');
    $toIsMvg   = str_starts_with($to, 'mvg:');
    $mvgScroll = CityTrips::parseScroll($scroll);
    // Ein Zeit-Kontext (MVG, oder Rückfall ohne HAFAS-Kontext): weiter ab
    // diesem Zeitpunkt, auch für HAFAS.
    if ($mvgScroll !== null) {
        [$date, $time] = $mvgScroll;
    }
    if ($mvg !== null && $viaIds === []) {
        $fromGid = CityTrips::station($mvg, $cache, $from, $coord('fromLat'), $coord('fromLon'));
        if ($fromGid !== null || $toIsMvg) {
            $toGid = CityTrips::station($mvg, $cache, $to, $coord('toLat'), $coord('toLon'));
        }
        if ($fromGid !== null && $toGid !== null && $fromGid !== $toGid) {
            $city = 'local';
        } elseif ($fromIsMvg xor $toIsMvg) {
            $hubGid = CityTrips::hub($mvg, $cache);
            if ($hubGid !== null && ($fromIsMvg ? $fromGid : $toGid) !== null) {
                $city = $fromIsMvg ? 'from' : 'to';
            }
        }
    }

    // Stadtfahrt mit einem reinen MVG-Halt: den kennt HAFAS nicht, dann
    // bleibt es bei der MVG allein. Ebenso beim Weiterblättern einer solchen
    // Liste - der Kontext ist dann ein Zeitpunkt, siehe CityTrips::scrollFor().
    $localJourneys = [];
    $mvgOnly = $city === 'local' && ($fromIsMvg || $toIsMvg || $mvgScroll !== null);

    // Zubringer: HAFAS sucht ab bzw. bis München Hbf. Auf der ersten Seite
    // verschiebt sich dabei die Uhrzeit um die Fahrt in der Stadt - wer um
    // 8:00 am Odeonsplatz losfährt, erreicht keinen ICE um 8:01.
    $hFrom = $from;
    $hTo   = $to;
    $hDate = $date;
    $hTime = $time;
    if ($city === 'from' || $city === 'to') {
        if ($city === 'from') {
            $hFrom = CityTrips::HUB_EVA;
        } else {
            $hTo = CityTrips::HUB_EVA;
        }
        $verschieben = $scroll === '' && (($city === 'from' && !$arrival) || ($city === 'to' && $arrival));
        if ($verschieben) {
            $iso = CityTrips::utc($date, $time);
            $probe = $iso !== null
                ? $mvg->routes($city === 'from' ? $fromGid : $hubGid, $city === 'from' ? $hubGid : $toGid, $iso, 1, $arrival)
                : ['data' => []];
            $dauer = (int) ($probe['data'][0]['durationMin'] ?? 15) + CityTrips::TRANSFER_MIN;
            try {
                $t = (new DateTimeImmutable($date . ' ' . $time, new DateTimeZone('Europe/Berlin')))
                    ->modify(sprintf('%+d minutes', $city === 'from' ? $dauer : -$dauer));
                $hDate = $t->format('Y-m-d');
                $hTime = $t->format('H:i');
            } catch (Exception) {
                // Bleibt bei der eingegebenen Zeit.
            }
        }
        $notices[] = $city === 'from'
            ? 'Fernverkehr ab ' . CityTrips::HUB_NAME . ', dorthin mit U-Bahn, Tram oder Bus (MVG).'
            : 'Fernverkehr bis ' . CityTrips::HUB_NAME . ', von dort weiter mit U-Bahn, Tram oder Bus (MVG).';
    }

    // --- 1. Fahrplan von der ÖBB -------------------------------------
    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    $hScroll = $scroll === '' || $mvgScroll !== null ? null : $scroll;
    if ($mvgOnly) {
        // Reiner MVG-Halt oder MVG-Blätterkontext: HAFAS kann damit nichts.
        $sched = ['ok' => true, 'error' => null, 'data' => [], 'scrollF' => null, 'scrollB' => null];
    } else {
        $sched = $oebb->journeys(
            $hFrom, $hTo, $hDate, $hTime, $arrival, $results, $travelClass, $viaIds,
            Products::bitmask($products), $minChange, $hScroll, $realtime
        );
        // Findet die Echtzeitsuche gar nichts, zeigt der Fahrplan wenigstens,
        // was eigentlich fahren sollte - samt Ausfall-Kennzeichnung und Ersatz.
        if ($realtime && $sched['ok'] && $sched['data'] === []) {
            $sched = $oebb->journeys(
                $hFrom, $hTo, $hDate, $hTime, $arrival, $results, $travelClass, $viaIds,
                Products::bitmask($products), $minChange, $hScroll
            );
        }
    }

    $journeys    = $sched['ok'] ? $sched['data'] : [];

    // Beim Weiterblättern liegt das Zeitfenster woanders als in $time. Für
    // die Preisabfrage zählt, wann die gelieferten Verbindungen tatsächlich
    // fahren - sonst holt die DB Preise für den falschen Tagesabschnitt.
    $priceDate = $hDate;
    $priceTime = $hTime;
    if ($scroll !== '' && $journeys !== []) {
        $firstDep = $journeys[0]['departure'] ?? null;
        if ($firstDep !== null) {
            try {
                $d = new DateTimeImmutable($firstDep);
                $priceDate = $d->format('Y-m-d');
                $priceTime = $d->format('H:i');
            } catch (Exception $e) {
                // Bleibt beim ursprünglichen Zeitfenster.
            }
        }
    }
    // Stadtfahrt: die MVG-Treffer für dasselbe Zeitfenster. Beim Blättern
    // einer gemischten Liste ist das der Anfang der neuen HAFAS-Seite.
    if ($city === 'local') {
        [$lDate, $lTime] = $mvgScroll ?? [$priceDate, $priceTime];
        $iso = CityTrips::utc($lDate, $lTime);
        $lr = $iso !== null
            ? $mvg->routes($fromGid, $toGid, $iso, max(4, $results), $arrival && $scroll === '')
            : ['ok' => false, 'data' => [], 'error' => null];
        foreach ($lr['data'] as $j) {
            $j['id'] = CityTrips::stableId($j);
            $j = annotateTransfers($j);
            $j['trains'] = trainLabels($j);
            $localJourneys[] = $j;
        }
    }

    $priceSource = 'estimate';
    $dbEnabled   = ($config['providers']['db']['enabled'] ?? false) === true && !$mvgOnly;
    $db          = $dbEnabled ? new DbVendo($http, $config['providers']['db']) : null;

    // --- 2. Preise von der DB, notfalls auch den Fahrplan --------------
    //
    // Die ÖBB kennt nur Stationen mit echter EVA-Nummer. Nahverkehrshalte
    // wie "Sendlinger Tor, München" haben lokale Kennungen und werden dort
    // mit "location missing or invalid" abgelehnt. Die DB kennt sie - also
    // übernimmt sie in dem Fall auch den Fahrplan.
    if ($db !== null) {
        $priced = $db->journeys(
            $hFrom, $hTo, $priceDate, $priceTime, $arrival, $travelClass, $discounts, true, $products, $minChange
        );

        if ($journeys === [] && $priced['ok'] && $priced['data'] !== []) {
            $journeys    = $priced['data'];
            $priceSource = 'db';
            // Bei einer Adresse ist das der Normalfall: die ÖBB findet Adressen
            // nur in Österreich. Das ist keine Meldung wert.
            if (!Walks::isPlace($hFrom) && !Walks::isPlace($hTo)) {
                $notices[] = 'Fahrplan von der DB — die ÖBB kennt diese Station nicht. '
                           . 'Auf der Karte fehlt dadurch der genaue Streckenverlauf.';
            }
        } elseif ($journeys !== [] && $priced['ok'] && $priced['data'] !== []) {
            // Läuft auch ohne Preise: der Merge bringt Echtzeit und Auslastung.
            $matched = mergePrices($journeys, $priced['data']);
            if ($matched > 0) {
                $priceSource = 'db';
                $notices[]   = $matched . ' von ' . count($journeys) . ' Verbindungen mit Echtpreis der DB.';
            }

            // Nur BahnCards rechnet die DB selbst. Alles andere kommt aus
            // unserem Modell - das gehört transparent gemacht.
            $ownAbos = array_values(array_diff($discounts, $priced['usedDiscounts']));
            if ($matched > 0 && $ownAbos !== []) {
                $notices[] = 'Die DB kennt nur BahnCards. '
                    . implode(', ', $ownAbos)
                    . ' wird auf den Echtpreis hochgerechnet und ist damit eine Schätzung.';
            }
        } elseif (!$priced['ok'] && $journeys !== []) {
            $notices[] = $priced['error'];
        }
    }

    // --- 2b. Schweizer Stadtfahrt: opendata.ch ergänzt -----------------
    //
    // Zürcher Trams kennt die ÖBB nicht; die DB schon, aber ohne Prognose -
    // und Bellevue -> Stadelhofen fand keine der beiden. opendata.ch hat den
    // offiziellen Schweizer Fahrplan samt Prognose. Gleiche Fahrten behalten
    // Preis und Kennung der DB und bekommen die Echtzeit dazu; was nur
    // opendata.ch kennt, kommt hinzu. Siehe CityTrips::complement() und
    // SwissTransport::isCityPair(). Eine Minute gemerkt: die Schnittstelle
    // drosselt, und Prognosen ändern sich nicht schneller.
    $swissCfg = $config['providers']['swiss'] ?? [];
    if (($swissCfg['enabled'] ?? false) === true && ($swissCfg['citytrips'] ?? false) === true
        && $city === null && $viaIds === []
        && SwissTransport::isCityPair($from, $to, $coord('fromLat'), $coord('fromLon'), $coord('toLat'), $coord('toLon'))) {
        $iso = CityTrips::utc($priceDate, $priceTime);
        $ckey = 'chcity:' . md5(implode('|', [$from, $to, $iso, $arrival && $scroll === '' ? 'an' : 'ab']));
        $ch = $cache->get($ckey, 60);
        if ($ch === null && $iso !== null) {
            $res = (new SwissTransport(new Http(6), $swissCfg))
                ->routes($from, $to, $iso, max(4, min(6, $results)), $arrival && $scroll === '');
            $ch = $res['ok'] ? $res['data'] : [];
            if ($res['ok']) {
                $cache->set($ckey, $ch);
            }
        }
        $ch = array_map(static function (array $j): array {
            $j = annotateTransfers($j);
            $j['trains'] = trainLabels($j);
            return $j;
        }, $ch ?? []);
        if ($ch !== []) {
            $journeys = CityTrips::complement($journeys, $ch);
            if ($scroll === '') {
                $notices[] = 'Stadtfahrt: Tram, Bus und S-Bahn mit Prognose von transport.opendata.ch.';
            }
        }
    }

    if ($journeys === [] && $localJourneys === []) {
        if (!$sched['ok'] && $db === null) {
            fail('Fahrplanabfrage fehlgeschlagen: ' . $sched['error'], 502);
        }
        $hint = $products !== [] || $viaIds !== []
            ? 'Keine Verbindungen gefunden. Vielleicht sind die Filter zu eng.'
            : 'Keine Verbindungen gefunden.';
        ok([
            'journeys' => [], 'priceSource' => $priceSource,
            'notices' => $scroll === '' ? [$hint] : [],
            'scroll' => null, 'scrollBack' => null, 'cached' => false,
        ]);
    }

    // --- 3. Baureihe ergänzen ------------------------------------------
    //
    // ZWEI STUFEN. Die Wagenreihung ist die harte Quelle, aber sie gilt nur
    // am Reisetag, nur für deutschen Fernverkehr und - aus Rücksicht auf
    // bahn.expert - für höchstens drei Züge je Verbindung. Alles, was sie je
    // geliefert hat, merkt sich Fleet unter der Zugnummer und füllt damit
    // auch die Abschnitte, für die gerade nicht gefragt werden konnte: die
    // vierte Etappe, die Rückfahrt, die Suche für nächsten Dienstag.
    $fleet = new Fleet((string) $config['cache_dir']);
    $lernt = $fleet->isAvailable();

    // Erst das Gelernte einsetzen - was hier schon steht, muss gar nicht
    // erst abgefragt werden.
    if ($lernt) {
        foreach ($journeys as $i => $j) {
            $journeys[$i] = $fleet->fill($j);
        }
    }

    if (($config['providers']['wagenreihung']['enabled'] ?? false) === true) {
        $cs = new CoachSequence($http, $config['providers']['wagenreihung'], $cache);
        // Alle Verbindungen auf einmal: die Abfragen laufen gleichzeitig und
        // doppelte Züge werden nur einmal geholt - siehe enrichAll().
        $journeys = $cs->enrichAll($journeys, $date);
    }
    // Dasselbe für Schweizer Züge, mit dem Train Formation Service.
    $journeys = enrichSwissSeries($http, $config, $cache, $journeys, $date);

    if ($lernt) {
        foreach ($journeys as $j) {
            $fleet->learn($j);
        }
        $fleet->flush();
    }

    // --- 4. Umstiege bewerten, zu knappe aussortieren ------------------
    foreach ($journeys as $i => $j) {
        $journeys[$i] = annotateTransfers($j);
    }

    // Beide Quellen kennen eine Mindestumsteigezeit und wurden entsprechend
    // gefragt. Dieser Nachfilter ist nur das Sicherheitsnetz, falls doch
    // etwas Zu-Knappes durchrutscht. Bleibt nichts übrig, zeigen wir lieber
    // die knappen Verbindungen als eine leere Liste.
    if ($minChange !== null) {
        $kept = array_values(array_filter(
            $journeys,
            static fn($j) => ($j['minTransferMin'] ?? null) === null
                          || $j['minTransferMin'] >= $minChange
        ));
        if ($kept !== []) {
            $journeys = $kept;
        } elseif ($journeys !== []) {
            $notices[] = 'Keine Verbindung erreicht ' . $minChange
                . ' Minuten Umsteigezeit — es werden die knapperen gezeigt.';
        }
    }

    // Was die DB über einen Zug weiß (gilt das Deutschlandticket?), auf
    // denselben Zug aus anderer Quelle übertragen - sonst kostete der IC 87
    // Stuttgart-Singen einmal etwas und einmal nicht.
    $journeys = shareTrainFacts($journeys, $cache);

    // Fehlt ein Gleis, das planmäßige der letzten Tage aus dem DB-Archiv,
    // dann aus dem DELFI-Sollfahrplan. Danach die Gehzeit von Gleis zu Gleis.
    $journeys = withMvgPlatforms($http, $config, $cache, $journeys);
    $journeys = withArchivePlatforms($http, $config, $cache, $journeys);
    $journeys = withSwissPlatforms($http, $config, $cache, $journeys);
    $journeys = withCoupledPlatforms($http, $config, $cache, $journeys);
    $journeys = withDelfi($journeys);
    $journeys = withExitSides($journeys);

    // --- 5. Abos anwenden bzw. schätzen ------------------------------
    foreach ($journeys as $i => $j) {
        $journeys[$i] = Fares::apply($journeys[$i], $discounts, $travelClass);
        // Ticketshops der berührten Länder, Startland zuerst.
        $journeys[$i]['shops'] = Shops::forJourney($journeys[$i], $date, $time, $travelClass);
    }

    // Pünktlichkeitshistorie, soweit wir schon welche gesammelt haben.
    $punct = new Punctuality((string) $config['cache_dir']);
    if ($punct->isAvailable()) {
        foreach ($journeys as $i => $j) {
            $h = $punct->forJourney($j);
            foreach ($h as $zug => $s) {
                [$cat, $num] = array_pad(explode(' ', $zug, 2), 2, '');
                $h[$zug]['days'] = withArchiveDays($http, $cache, $config, $cat, $num, $s['days'] ?? []);
            }
            if ($h !== []) {
                $journeys[$i]['history'] = $h;
            }
        }
        $journeys = withTransferStopDays($http, $cache, $config, $journeys);
    }

    // Die Züge dieser Suche zwei Wochen lang täglich messen - das DB-Archiv
    // hat Lücken, siehe DelayWatch. Fehler hier dürfen die Suche nie stören.
    try {
        (new DelayWatch((string) $config['cache_dir']))->addJourneys($journeys, time());
    } catch (Throwable) {
    }

    // --- 6. München: Zubringer anhängen, Stadtfahrten dazunehmen -------
    if ($city === 'from' || $city === 'to') {
        $mitZubringer = CityTrips::attachFeeders(
            $mvg, $city === 'from' ? $fromGid : $toGid, $hubGid, $journeys, $city
        );
        if ($mitZubringer !== []) {
            // Der Umstieg zwischen U-Bahn und Fernzug zählt jetzt mit.
            $journeys = withLaterHistory($config, array_map('annotateTransfers', $mitZubringer));
        } elseif ($journeys !== []) {
            $notices[] = 'Für das Stück in der Stadt hat die MVG gerade keine Verbindung geliefert - '
                . 'gezeigt ist nur der Fernverkehr ab bzw. bis ' . CityTrips::HUB_NAME . '.';
        }
    }

    $scrollF = $sched['scrollF'] ?? null;
    $scrollB = $sched['scrollB'] ?? null;
    // Kein Blätterkontext von HAFAS (Fehler, DB-Rückfall, Zeit-Kontext):
    // dann über die Uhrzeit weiterblättern, sonst fehlten die Knöpfe
    // "Frühere" und "Spätere Verbindungen".
    if ($scrollF === null && $scrollB === null && $journeys !== []) {
        $abfahrten = array_filter(array_map(static fn($j) => $j['departure'] ?? null, $journeys));
        usort($abfahrten, static fn($x, $y) => strtotime($x) <=> strtotime($y));
        if ($abfahrten !== []) {
            $scrollF = CityTrips::scrollFor(end($abfahrten), 1);
            $scrollB = CityTrips::scrollFor($abfahrten[0], -60);
        }
    }
    if ($localJourneys !== []) {
        $journeys = CityTrips::merge($journeys, $localJourneys, 'trainLabels');
        $journeys = withLaterHistory($config, $journeys);
        // Reine Stadtfahrt: kein Preis zu schätzen, die MVG nennt Tarifzonen.
        // Ohne das stünde oben "alle Preise sind Schätzungen".
        if ($mvgOnly && $priceSource === 'estimate') {
            $priceSource = 'mvv';
        }
        if ($mvgOnly || ($scrollF === null && $scrollB === null)) {
            // Die MVG blättert nicht; weiter geht es ab der letzten Abfahrt.
            // Ebenso, wenn der Rest der Liste von der DB kam - die liefert
            // keinen Blätterkontext, den HAFAS verstünde.
            $scrollF = CityTrips::scrollFor(end($localJourneys)['departure'] ?? null, 1);
            $scrollB = CityTrips::scrollFor($localJourneys[0]['departure'] ?? null, -30);
        }

        // EIN PREIS FÜR DIESELBE FAHRT. Die Verbindungen der DB trugen den
        // geschätzten Entfernungspreis, die der MVG nur ihre Tarifzonen - für
        // dieselbe Strecke zu einer anderen Uhrzeit stand mal "ca. 4,48 €",
        // mal "MVV". Im MVV zählen nur die Zonen, und die sind für Start und
        // Ziel dieselben, egal ob U-Bahn oder Bus. Also bekommt jede reine
        // Nahverkehrsfahrt dieser Suche den MVV-Preis, mit den Zonen, die die
        // MVG genannt hat. Echtpreise der DB bleiben, wie sie sind.
        $zonen = [];
        foreach ($localJourneys as $lj) {
            if (($lj['tariffZones'] ?? []) !== []) {
                $zonen = $lj['tariffZones'];
                break;
            }
        }
        $mvvPreis = $zonen !== [] ? Fares::mvvPrice($zonen, $discounts) : null;
        if ($mvvPreis !== null) {
            $alle = true;
            foreach ($journeys as $i => $j) {
                $echt = ($j['price']['estimated'] ?? true) === false && ($j['price']['source'] ?? '') !== 'mvv';
                if (Fares::isLocalOnly($j) && !$echt) {
                    $journeys[$i]['price'] = $mvvPreis;
                    $journeys[$i]['tariffZones'] = $zonen;
                } else {
                    $alle = false;
                }
            }
            if ($alle) {
                $priceSource = 'mvv';
            }
        }
    }

    // Zubringer in München: das Stück in der Stadt kostet eine eigene
    // MVV-Fahrkarte - die steht mit Betrag an der Verbindung, nicht nur mit
    // den Zonen. Siehe CityTrips::compose().
    foreach ($journeys as $i => $j) {
        if (isset($j['feeder']) && ($j['feeder']['tariffZones'] ?? []) !== []) {
            $journeys[$i]['feeder']['price'] = Fares::mvvPrice($j['feeder']['tariffZones'], $discounts);
        }
    }

    // Fußwege: Koordinaten an beiden Enden, Länge, notfalls geschätzte
    // Gehzeit - die Karte zeichnet sie gestrichelt. Siehe Walks.
    $endpunkt = static function (string $id, string $prefix) use ($coord): array {
        $adresse = Walks::parse($id);
        return $adresse ?? ['lat' => $coord($prefix . 'Lat'), 'lon' => $coord($prefix . 'Lon'), 'name' => ''];
    };
    $vonPunkt = $endpunkt($from, 'from');
    $nachPunkt = $endpunkt($to, 'to');
    foreach ($journeys as $i => $j) {
        $journeys[$i] = Walks::complete($j, $vonPunkt, $nachPunkt);
        // Für alle Quellen gleich, auch die, die annotateTransfers() nicht
        // durchlaufen: Ist-Zeiten der Reise um den Fußweg verschoben.
        $enden = CityTrips::realEnds($journeys[$i]);
        if ($enden !== null) {
            [$journeys[$i]['departureReal'], $journeys[$i]['arrivalReal']] = $enden;
        }
    }
    // DIESELBEN ZÜGE, NUR EIN ANDERER FUSSWEG: dann bleibt die schnellste.
    // Auch innerhalb einer Quelle - die DB bietet zum selben Zug gern den
    // Weg über zwei verschiedene Ausgänge an.
    $journeys = CityTrips::fastestPerTrains($journeys);

    $payload = [
        'journeys'    => $journeys,
        'priceSource' => $priceSource,
        'discounts'   => $discounts,
        'notices'     => $notices,
        // Womit sich die nächste Seite holen lässt; null = Ende der Fahne.
        'scroll'      => $scrollF,
        // Dasselbe rückwärts, für den Knopf "Frühere Verbindungen".
        'scrollBack'  => $scrollB,
    ];

    // Leere Ergebnisse NICHT cachen. Sonst friert eine einmalige leere
    // Antwort (temporärer Provider-Aussetzer, kaputter Konfig-Zustand,
    // exotische Kombination) den Nutzer für die nächsten Minuten in
    // "0 Verbindungen" ein, obwohl schon der nächste Live-Aufruf wieder
    // Treffer hätte.
    if ($journeys !== []) {
        $cache->set($cacheKey, $payload);
    }
    ok($payload + ['cached' => false]);
}

// ======================================================================
// Benachrichtigungen bei gesperrtem Bildschirm (Web Push)
// ======================================================================
//
// Siehe lib/WebPush.php (Versand) und lib/PushWatch.php (was wann gemeldet
// wird). Die Schlüssel stehen in config.local.php unter 'push'; erzeugt
// werden sie mit `php bin/make_push_keys.php`.

/** Der öffentliche VAPID-Schlüssel - der Browser braucht ihn zum Anmelden. */
function handlePushKey(Http $http, array $config): void
{
    $push = new WebPush($http, ($config['push'] ?? []) + ['cache_dir' => (string) $config['cache_dir']]);
    if (!$push->isConfigured()) {
        fail('Benachrichtigungen per Push sind auf diesem Server nicht eingerichtet.', 404);
    }
    $watch = new PushWatch((string) $config['cache_dir']);
    $zuletzt = $watch->lastTick();
    ok([
        'key' => $push->publicKey(),
        // Läuft der Cronjob? Ohne ihn verschickt der Server nichts, und die
        // App meldet dann besser weiter selbst, solange sie offen ist.
        'running' => $zuletzt !== null && time() - $zuletzt < 3 * max(60, (int) ($config['push']['interval'] ?? 60)),
    ]);
}

/** Den Inhalt einer POST-Anfrage als JSON, gedeckelt. */
function pushBody(): array
{
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        fail('Nur per POST.', 405);
    }
    $raw = (string) file_get_contents('php://input', false, null, 0, SHARE_MAX_BYTES + 1);
    if ($raw === '' || strlen($raw) > SHARE_MAX_BYTES) {
        fail('Anfrage leer oder zu groß.', 413);
    }
    $body = json_decode($raw, true);
    if (!is_array($body)) {
        fail('Anfrage ist kein gültiges JSON.', 400);
    }
    return $body;
}

/**
 * Eine verfolgte Fahrt für Benachrichtigungen ablegen.
 *
 * Body: {subscription: PushSubscription.toJSON(), journey, confirm?: bool}.
 * Mit `confirm` geht sofort eine Bestätigung raus - so sieht man gleich,
 * ob der Weg bis zum Sperrbildschirm funktioniert.
 */
function handlePushSubscribe(Http $http, array $config): void
{
    $push = new WebPush($http, ($config['push'] ?? []) + ['cache_dir' => (string) $config['cache_dir']]);
    if (!$push->isConfigured()) {
        fail('Benachrichtigungen per Push sind auf diesem Server nicht eingerichtet.', 404);
    }
    $watch = new PushWatch((string) $config['cache_dir']);
    if (!$watch->isAvailable()) {
        fail('Benachrichtigungen sind auf diesem Server nicht möglich (Cache nicht beschreibbar).', 503);
    }
    $body = pushBody();
    $sub = $body['subscription'] ?? null;
    $endpoint = (string) ($sub['endpoint'] ?? '');
    $fcm = str_starts_with($endpoint, 'fcm:');
    if ($fcm && !(new Fcm($http, ($config['push'] ?? []) + ['cache_dir' => (string) $config['cache_dir']]))->isConfigured()) {
        fail('Push für die App ist auf diesem Server nicht eingerichtet.', 404);
    }
    if (!is_array($sub) || ($fcm ? !Fcm::validToken(substr($endpoint, 4)) : (!WebPush::allowedEndpoint($endpoint)
        || strlen(WebPush::ub64((string) ($sub['keys']['p256dh'] ?? ''))) !== 65
        || strlen(WebPush::ub64((string) ($sub['keys']['auth'] ?? ''))) < 16))) {
        fail('Ungültige Push-Anmeldung.', 400);
    }
    $journey = $body['journey'] ?? null;
    if (!is_array($journey) || !is_array($journey['legs'] ?? null) || count($journey['legs']) > 30) {
        fail('Keine gültige Verbindung.', 400);
    }
    if ($watch->count() >= PushWatch::MAX_SUBSCRIPTIONS) {
        fail('Gerade zu viele Benachrichtigungen angemeldet. Bitte später erneut versuchen.', 503);
    }
    $slim = pushSlim($journey);
    $watch->save($sub, $slim, PushWatch::cleanLead($body['lead'] ?? null));

    $bestaetigt = null;
    if (!empty($body['confirm'])) {
        $legs = PushWatch::normalize($slim);
        $strecke = $legs === [] ? '' : $legs[0]['fromName'] . ' → ' . $legs[count($legs) - 1]['toName'];
        $r = $push->send($sub, [
            'title' => 'Benachrichtigungen sind an',
            'body'  => ($strecke !== '' ? $strecke . ': ' : '')
                . 'Umstiege kündige ich vorher an, dazu Verspätungen, Gleiswechsel und Ausfälle - auch bei gesperrtem Bildschirm.',
            'tag'   => 'train-maxxing-start-bestaetigung',
            'url'   => './',
        ], 300);
        $bestaetigt = $r['ok'];
        if ($r['gone']) {
            $watch->remove($endpoint);
        }
    }
    $zuletzt = $watch->lastTick();
    ok([
        'confirmed' => $bestaetigt,
        'running'   => $zuletzt !== null && time() - $zuletzt < 3 * max(60, (int) ($config['push']['interval'] ?? 60)),
    ]);
}

/**
 * Gemerkte Reisen zwischen Geräten abgleichen - siehe TripSync.php.
 *
 * GET  ?action=sync&id=…                    -> {rev, data}
 * POST ?action=sync  {id, base, data}       -> {rev} oder {conflict, rev, data}
 *
 * `data` ist im Browser verschlüsselt; hier wird nur Form und Größe geprüft.
 */
function handleSync(array $config): void
{
    $store = new TripSync((string) $config['cache_dir']);
    if (!$store->isAvailable()) {
        fail('Abgleich ist auf diesem Server nicht möglich (Cache nicht beschreibbar).', 503);
    }
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
        $id = (string) ($_GET['id'] ?? '');
        if (!TripSync::validId($id)) {
            fail('Ungültige Sync-Kennung.', 400);
        }
        // Geräte: dieses eintragen (dev, verschlüsselter Name dn), eines
        // austragen (forget). Nur wohlgeformtes kommt durch.
        $dev = (string) ($_GET['dev'] ?? '');
        $dn = (string) ($_GET['dn'] ?? '');
        $forget = (string) ($_GET['forget'] ?? '');
        $geraete = $store->devices(
            $id,
            TripSync::validDevice($dev) ? $dev : null,
            preg_match('/^[A-Za-z0-9_-]{16,300}$/', $dn) ? $dn : null,
            TripSync::validDevice($forget) ? $forget : null
        );
        ok($store->get($id) + ['devices' => $geraete]);
    }

    $raw = (string) file_get_contents('php://input', false, null, 0, TripSync::MAX_BYTES + 1001);
    if ($raw === '' || strlen($raw) > TripSync::MAX_BYTES + 1000) {
        fail('Zu viele Reisen für den Abgleich.', 413);
    }
    $body = json_decode($raw, true);
    $id = (string) ($body['id'] ?? '');
    $data = $body['data'] ?? null;
    if (!TripSync::validId($id) || !is_int($body['base'] ?? null) || !is_string($data)
        || !preg_match('/^[A-Za-z0-9_-]{16,}$/', $data)) {
        fail('Ungültige Sync-Anfrage.', 400);
    }
    if (random_int(1, 200) === 1) {
        $store->gc();
    }
    try {
        $r = $store->put($id, $body['base'], $data);
    } catch (RuntimeException) {
        fail('Abgleich gerade nicht möglich. Bitte später erneut versuchen.', 503);
    }
    ok($r['ok'] ? ['rev' => $r['rev']] : ['conflict' => true, 'rev' => $r['rev'], 'data' => $r['data']]);
}

function handlePushUnsubscribe(array $config): void
{
    $body = pushBody();
    $endpoint = (string) ($body['endpoint'] ?? '');
    if ($endpoint === '') {
        fail('Parameter "endpoint" fehlt.', 400);
    }
    ok(['removed' => (new PushWatch((string) $config['cache_dir']))->remove($endpoint)]);
}

/**
 * Der Minutentakt. Vom Cronjob des Hosters (php api/push_worker.php) oder
 * per URL mit Schlüssel (für Hoster, die nur URLs aufrufen können).
 */
function handlePushTick(Http $http, array $config, Cache $cache): void
{
    $key = (string) ($config['push']['tick_key'] ?? '');
    $vonCron = defined('TRAIN_MAXXING_PUSH_CLI');
    if (!$vonCron && ($key === '' || !hash_equals($key, (string) ($_GET['key'] ?? '')))) {
        fail('Nicht erlaubt.', 403);
    }
    $push = new WebPush($http, ($config['push'] ?? []) + ['cache_dir' => (string) $config['cache_dir']]);
    if (!$push->isConfigured()) {
        fail('Benachrichtigungen per Push sind auf diesem Server nicht eingerichtet.', 404);
    }
    $watch = new PushWatch((string) $config['cache_dir']);
    $stat = $watch->tick(
        static fn(array $leg): array => pushRealtime($http, $config, $cache, $leg),
        static fn(array $sub, array $msg): array => $push->send($sub, $msg, 900),
        time(),
        max(60, (int) ($config['push']['interval'] ?? 60))
    );
    ok(['tick' => $stat, 'fleet' => learnFleetTick($http, $config, $cache), 'delays' => delayWatchTick($http, $config),
        'gtfsde' => gtfsDeTick($http, $config, $cache)]);
}

/**
 * Nebenbei im Push-Tick: einmal am Tag den Fahrplan von gtfs.de holen, der
 * die deutsche Echtzeit den Zügen der Live-Karte zuordnet (GermanyGtfsRt).
 */
function gtfsDeTick(Http $http, array $config, Cache $cache): ?array
{
    if (($config['providers']['gtfsde']['enabled'] ?? true) === false) {
        return null;
    }
    try {
        return (new GermanyGtfsRt(new Http(60), $config['providers']['gtfsde'] ?? [], $cache, (string) $config['cache_dir']))
            ->refreshIfStale(time());
    } catch (Throwable $e) {
        return ['gtfsde' => 'Fehler: ' . $e->getMessage()];
    }
}

/**
 * Nebenbei im Push-Tick: ein paar gesuchte Züge nach ihrer Ankunft messen
 * (siehe DelayWatch). Fehler hier dürfen die Benachrichtigungen nie stören.
 */
function delayWatchTick(Http $http, array $config): ?array
{
    try {
        $hafas = new OebbHafas($http, $config['providers']['oebb']);
        return (new DelayWatch((string) $config['cache_dir']))->tick(
            time(),
            static function (string $cat, string $num, string $tag) use ($hafas): ?array {
                // Erst mit Gattung, dann die bloße Nummer: "BRB 79038" kennt
                // die Auskunft nicht - BRB ist der Betreiber, der Zug heißt RB.
                foreach (["$cat $num", $num] as $frage) {
                    $treffer = $hafas->trainSearch($frage, $tag);
                    if (!$treffer['ok'] && !str_contains((string) $treffer['error'], 'Nothing found')) {
                        throw new RuntimeException((string) $treffer['error']);
                    }
                    // Der Lauf mit dieser Nummer, der an diesem Tag beginnt -
                    // nicht der vom Vortag, der über Mitternacht reicht.
                    foreach (($treffer['ok'] ? $treffer['data'] : []) as $z) {
                        if ((string) ($z['trainNumber'] ?? '') === $num && str_starts_with((string) ($z['departure'] ?? ''), $tag)) {
                            $d = $hafas->journeyDetails((string) $z['jid']);
                            if (!$d['ok']) {
                                throw new RuntimeException((string) $d['error']);
                            }
                            return $d['data'];
                        }
                    }
                }
                return null;
            },
            static fn(array $lauf) => recordRunDelay($config, $lauf),
        );
    } catch (Throwable $e) {
        return ['error' => $e->getMessage()];
    }
}

/**
 * Nebenbei im Push-Tick: ein paar Baureihen lernen (siehe FleetLearner).
 * Fehler hier dürfen die Benachrichtigungen nie stören.
 */
function learnFleetTick(Http $http, array $config, Cache $cache): ?array
{
    $wr = $config['providers']['wagenreihung'] ?? [];
    if (($wr['enabled'] ?? false) !== true || ($wr['learn'] ?? true) !== true) {
        return null;
    }
    try {
        $fleet = new Fleet((string) $config['cache_dir']);
        $db = new DbApi($http, $config['providers']['dbapi'] ?? [], $cache);
        if (!$fleet->isAvailable() || !$db->isConfigured()) {
            return null;
        }
        $cs = new CoachSequence($http, $wr, $cache);
        $learner = new FleetLearner(
            (string) $config['cache_dir'],
            $fleet,
            static fn(string $eva, int $von, int $bis): array => $db->openBoard($eva, $von, $bis, false)['data'] ?? [],
            static fn(array $journeys, string $tag): array => $cs->enrichAll($journeys, $tag),
        );
        return $learner->tick(time());
    } catch (Throwable $e) {
        return ['error' => $e->getMessage()];
    }
}

/**
 * Das Nötigste einer Verbindung für die Überwachung: keine Halte, kein
 * Streckenverlauf - die Datei liegt bis zur Ankunft auf dem Server.
 */
function pushSlim(array $j): array
{
    $ort = static fn($o): array => is_array($o) ? array_intersect_key($o, array_flip(['id', 'name', 'platform'])) : [];
    $legKeys = ['mode', 'jid', 'dbJourneyId', 'category', 'line', 'trainNumber', 'name', 'direction',
        'departure', 'arrival', 'departureReal', 'arrivalReal', 'cancelled', 'changesPlace', 'durationMin'];
    $out = array_intersect_key($j, array_flip(['id', 'departure', 'arrival']));
    $out['legs'] = [];
    foreach ($j['legs'] as $leg) {
        if (!is_array($leg)) {
            continue;
        }
        $l = array_intersect_key($leg, array_flip($legKeys));
        $l['from'] = $ort($leg['from'] ?? null);
        $l['to'] = $ort($leg['to'] ?? null);
        // Nur Zeichenketten und Zahlen - was aus dem Browser kommt, ist fremd.
        array_walk_recursive($l, static function (&$v): void {
            if (is_string($v)) {
                $v = mb_substr($v, 0, 600);
            }
        });
        $out['legs'][] = $l;
    }
    return $out;
}

/**
 * Die Ist-Lage eines Abschnitts für die Überwachung - aus derselben Quelle
 * wie die Live-Verfolgung in der App: HAFAS über die jid, sonst die DB, in
 * München die MVG, in der Schweiz OJP bzw. opendata.ch. 45 Sekunden gemerkt,
 * damit zwei Geräte im selben Zug nur eine Abfrage kosten.
 *
 * @return array<string,mixed> Felder für PushWatch::events(); leer = nichts bekannt
 */
function pushRealtime(Http $http, array $config, Cache $cache, array $leg): array
{
    $hole = static function (string $key, callable $f) use ($cache): ?array {
        $hit = $cache->get($key, 45);
        if ($hit !== null) {
            return $hit === [] ? null : $hit;
        }
        $d = $f();
        $cache->set($key, $d ?? []);
        return $d;
    };
    try {
        $run = null;
        $jid = (string) ($leg['jid'] ?? '');
        if ($jid !== '') {
            $run = $hole('pw:h:' . md5($jid), static function () use ($http, $config, $jid): ?array {
                $r = (new OebbHafas($http, $config['providers']['oebb']))->journeyDetails($jid);
                return $r['ok'] ? $r['data'] : null;
            });
        }
        $dbId = (string) ($leg['dbJourneyId'] ?? '');
        if (($run === null || empty($run['hasRealtime'])) && $dbId !== ''
            && ($config['providers']['db']['enabled'] ?? false) === true) {
            $alt = $hole('pw:d:' . md5($dbId), static function () use ($http, $config, $dbId): ?array {
                $r = (new DbVendo($http, $config['providers']['db']))->trip($dbId);
                return $r['ok'] ? $r['data'] : null;
            });
            if ($alt !== null && ($run === null || !empty($alt['hasRealtime']))) {
                $run = $alt;
            }
        }
        $von = (string) ($leg['from']['id'] ?? '');
        $nach = (string) ($leg['to']['id'] ?? '');
        if ($run === null && str_starts_with($von, 'mvg:') && str_starts_with($nach, 'mvg:')
            && ($config['providers']['mvg']['enabled'] ?? false) === true) {
            $m = [
                'from' => substr($von, 4), 'to' => substr($nach, 4), 'line' => (string) ($leg['line'] ?? ''),
                'dep' => (string) ($leg['departure'] ?? ''), 'arr' => (string) ($leg['arrival'] ?? ''),
                'fromName' => (string) ($leg['from']['name'] ?? ''), 'toName' => (string) ($leg['to']['name'] ?? ''),
            ];
            $run = $hole('pw:m:' . md5((string) json_encode($m)), static function () use ($http, $config, $m): ?array {
                $r = (new Mvg($http, $config['providers']['mvg']))->trip($m);
                return $r['ok'] ? $r['data'] : null;
            });
        }
        $out = $run !== null ? PushWatch::fromRun($leg, $run) : [];

        // Schweiz: die Prognose der SBB, wo HAFAS nur den Fahrplan kennt.
        if (($run === null || empty($run['hasRealtime'])) && preg_match('/^85\d{5}$/', $von) && preg_match('/^85\d{5}$/', $nach)) {
            $ch = [
                'from' => $von, 'to' => $nach,
                'cat'  => (string) preg_replace('/[^A-Za-z]/', '', (string) ($leg['category'] ?? '')),
                'num'  => preg_match('/^\d{1,6}$/', (string) ($leg['trainNumber'] ?? '')) ? (string) $leg['trainNumber'] : '',
                'dir'  => (string) ($leg['direction'] ?? ''),
                'dep'  => (string) ($leg['departure'] ?? ''), 'arr' => (string) ($leg['arrival'] ?? ''),
            ];
            $d = $hole('pw:c:' . md5((string) json_encode($ch)), static function () use ($http, $config, $ch): ?array {
                $ojp = new SwissOjp($http, $config['providers']['swiss'] ?? []);
                $r = $ojp->isConfigured() ? $ojp->trip($ch) : (new SwissOpenData($http, $config['providers']['swiss'] ?? []))->trip($ch);
                return $r['ok'] ? $r['data'] : null;
            });
            if ($d !== null && !empty($d['hasRealtime'])) {
                $zeit = static fn($iso) => ($t = strtotime((string) $iso)) === false ? null : $t;
                $out = array_merge($out, array_filter([
                    'depReal'   => $zeit($d['departureReal'] ?? null),
                    'arrReal'   => $zeit($d['arrivalReal'] ?? null),
                    'plat'      => $d['platformFrom'] ?? null,
                    'arrPlat'   => $d['platformTo'] ?? null,
                    'cancelled' => !empty($d['cancelled']) ? true : null,
                ], static fn($v) => $v !== null));
            }
        }
        return $out;
    } catch (Throwable $e) {
        error_log('[train-maxxing] Push-Echtzeit: ' . $e->getMessage());
        return [];
    }
}

/**
 * Der Fußweg zwischen zwei Punkten, auf der Straße statt als Luftlinie.
 *
 * Die Karte fragt das für die Fußwege der gewählten Verbindung, zu denen
 * der Fahrplan keine Linie geliefert hat - meist das Stück von der Haustür
 * zur Haltestelle. Wege ändern sich kaum; dreißig Tage Cache.
 */
function handleWalkRoute(Http $http, array $config, Cache $cache): void
{
    // Fehlt der Eintrag in einer älteren config.php, gilt der öffentliche
    // Router - abschalten geht nur ausdrücklich.
    $cfg = ($config['providers']['foot'] ?? []) + [
        'enabled'  => true,
        'endpoint' => 'https://routing.openstreetmap.de/routed-foot/route/v1/foot',
    ];
    if ($cfg['enabled'] !== true) {
        fail('Fußweg-Router ist abgeschaltet.', 404);
    }
    $punkt = static function (string $k): ?array {
        $p = array_map('trim', explode(',', (string) ($_GET[$k] ?? '')));
        if (count($p) !== 2 || !is_numeric($p[0]) || !is_numeric($p[1])) {
            return null;
        }
        [$lat, $lon] = [(float) $p[0], (float) $p[1]];
        return abs($lat) <= 90 && abs($lon) <= 180 ? [$lat, $lon] : null;
    };
    $a = $punkt('from');
    $b = $punkt('to');
    if ($a === null || $b === null) {
        fail('Parameter "from" und "to" erwarten "Breite,Länge".', 400);
    }
    // Ein Fußweg über zehn Kilometer ist keiner, sondern ein Tippfehler -
    // und für den Router eine teure Anfrage.
    if (Walks::distance($a[0], $a[1], $b[0], $b[1]) > 10000) {
        fail('Zu weit für einen Fußweg.', 400);
    }

    $key = sprintf('walk:%.5f,%.5f;%.5f,%.5f', $a[0], $a[1], $b[0], $b[1]);
    $cached = $cache->get($key, (int) ($config['cache_ttl']['walkroute'] ?? 30 * 86400));
    if ($cached !== null) {
        ok(['walk' => $cached, 'cached' => true]);
    }
    $res = Walks::route($http, $cfg, $a[0], $a[1], $b[0], $b[1]);
    if (!$res['ok']) {
        fail($res['error'] ?? 'Fußweg nicht verfügbar.', 502);
    }
    $cache->set($key, $res['data']);
    ok(['walk' => $res['data'], 'cached' => false]);
}

// ======================================================================
// Hilfsfunktionen
// ======================================================================

/**
 * Ordnet DB-Daten den ÖBB-Verbindungen zu.
 *
 * Gematcht wird über Abfahrts- UND Ankunftszeit mit 4 Minuten Toleranz -
 * damit erwischen wir dieselbe Verbindung auch dann, wenn die beiden Systeme
 * bei Echtzeitdaten leicht auseinanderliegen.
 *
 * WICHTIG: Die Zuordnung läuft über ALLE DB-Treffer, nicht nur über die
 * mit Preis. Die DB liefert Echtzeit und Auslastung auch dann, wenn sie die
 * Relation nicht verkauft - nachts oder bei Auslandsverbindungen ist das der
 * Normalfall. Würden wir preislose Treffer überspringen, ginge genau dort
 * die Verspätungsanzeige verloren, wo sie am meisten hilft.
 *
 * @param array $journeys wird per Referenz um Preise und Echtzeit ergänzt
 * @return int Anzahl zugeordneter ECHTPREISE (nicht: zugeordneter Treffer)
 */
function mergePrices(array &$journeys, array $priced): int
{
    $count = 0;

    foreach ($journeys as $i => $journey) {
        $depA = toTimestamp($journey['departure'] ?? null);
        $arrA = toTimestamp($journey['arrival'] ?? null);
        if ($depA === null || $arrA === null) {
            continue;
        }

        $best     = null;
        $bestDiff = PHP_INT_MAX;

        foreach ($priced as $p) {
            $depB = toTimestamp($p['departure'] ?? null);
            $arrB = toTimestamp($p['arrival'] ?? null);
            if ($depB === null || $arrB === null) {
                continue;
            }

            $diff = abs($depA - $depB) + abs($arrA - $arrB);
            if ($diff <= 480 && $diff < $bestDiff) { // 480 s = 4 min je Seite
                $bestDiff = $diff;
                $best     = $p;
            }
        }

        if ($best === null) {
            continue;
        }

        // Echtzeit, Auslastung und Deutschlandticket hängen nicht am Preis.
        mergeLegFlags($journeys[$i]['legs'], $best['legs'] ?? []);

        // Der Schlüssel zu allen Tarifen dieser Verbindung - siehe handleOffers().
        if (!empty($best['dbRecon'])) {
            $journeys[$i]['dbRecon'] = $best['dbRecon'];
        }

        if (($best['price'] ?? null) !== null) {
            $journeys[$i]['price']      = $best['price'];
            $journeys[$i]['bookingUrl'] = $journey['bookingUrl'] ?? $best['bookingUrl'] ?? null;
            $count++;
        }
    }

    return $count;
}

/**
 * Überträgt DB-spezifische Angaben auf die ÖBB-Abschnitte.
 *
 * Drei Fälle, die HAFAS nicht liefert:
 *
 *   1. Die DB markiert selbst, auf welchen Teilstrecken das
 *      Deutschlandticket gilt. Ohne diese Übertragung wüsste Fares.php
 *      nichts davon und müsste allein anhand der Gattung raten.
 *   2. Auslastungsangaben.
 *   3. ECHTZEIT. Die DB schickt Ist-Zeiten und Verspätungsgründe direkt in
 *      der Suchantwort mit. HAFAS bräuchte dafür je Abschnitt eine eigene
 *      Abfrage - deshalb ist das hier der billigste Weg zu Verspätungen
 *      schon in der Trefferliste.
 *
 * Zugeordnet wird über die Zugnummer, ersatzweise über die Gattung.
 */
/**
 * Derselbe Halt in zwei Quellen? Über die Nummer (ohne führende Nullen),
 * sonst über die Lage (bis 1 km - ein Bahnhof hat mehrere Koordinaten),
 * zuletzt über den Namen. Ohne jeden Anhaltspunkt: nein.
 */
function sameStopPlace(array $a, array $b): bool
{
    $id = static fn(array $s): string => ltrim(preg_replace('/\D/', '', (string) ($s['id'] ?? '')) ?? '', '0');
    if ($id($a) !== '' && $id($a) === $id($b)) {
        return true;
    }
    if (is_numeric($a['lat'] ?? null) && is_numeric($a['lon'] ?? null) && is_numeric($b['lat'] ?? null) && is_numeric($b['lon'] ?? null)) {
        $kx = cos(deg2rad((float) $a['lat']));
        return hypot(((float) $a['lat'] - (float) $b['lat']) * 111320, ((float) $a['lon'] - (float) $b['lon']) * 111320 * $kx) < 1000;
    }
    $name = static fn(array $s): string => mb_strtolower(preg_replace('/[^\p{L}\p{N}]+/u', '', (string) ($s['name'] ?? '')) ?? '');
    return $name($a) !== '' && $name($a) === $name($b);
}

function mergeLegFlags(array &$legs, array $dbLegs): void
{
    $byNumber = [];
    $dbTrains = [];
    foreach ($dbLegs as $dl) {
        if (($dl['mode'] ?? '') !== 'train') {
            continue;
        }
        $dbTrains[] = $dl;
        $num = trim((string) ($dl['trainNumber'] ?? ''));
        if ($num !== '') {
            $byNumber[$num] = $dl;
        }
    }

    // Eigene Zugabschnitte in derselben Reihenfolge - Grundlage für den
    // Positionsabgleich weiter unten.
    $ownTrains = [];
    foreach ($legs as $i => $leg) {
        if (($leg['mode'] ?? '') === 'train') {
            $ownTrains[] = $i;
        }
    }
    $sameShape = count($ownTrains) === count($dbTrains);

    foreach ($legs as $i => $leg) {
        if (($leg['mode'] ?? '') !== 'train') {
            continue;
        }
        $num = trim((string) ($leg['trainNumber'] ?? ''));
        $match = $num !== '' ? ($byNumber[$num] ?? null) : null;

        // Bei S-Bahnen nennt die DB die Linie ("S8"), die ÖBB die Zugnummer
        // ("35884") - über die Nummer findet sich da nichts. Haben beide
        // Quellen gleich viele Zugabschnitte, ist die Position eindeutig
        // genug: die Verbindung wurde ja bereits über Ab- UND Ankunftszeit
        // zugeordnet.
        if ($match === null && $sameShape) {
            $pos = array_search($i, $ownTrains, true);
            $match = $pos !== false ? ($dbTrains[$pos] ?? null) : null;
        }

        if ($match === null) {
            continue;
        }
        if (!empty($match['dTicket'])) {
            $legs[$i]['dTicket'] = $match['dTicket'];
        }
        if (!empty($match['occupancy'])) {
            $legs[$i]['occupancy'] = $match['occupancy'];
        }
        if (($leg['operator'] ?? '') === '' && ($match['operator'] ?? '') !== '') {
            $legs[$i]['operator'] = $match['operator'];
        }

        // Echtzeit übernehmen, wenn die DB welche hat - aber nur für ein
        // Ende, an dem auch der DB-Abschnitt beginnt bzw. endet. Die DB
        // bietet zum selben Zug gern einen anderen Weg an: ICE 562 München
        // -> Ulm und dort umsteigen, ankommend 17:02 statt 17:10 - das passte
        // zur Verbindung, und die Ankunft in Ulm (ist 16:20) stand dann
        // grün als Ankunft in Stuttgart da.
        $gleichAb = sameStopPlace($leg['from'] ?? [], $match['from'] ?? []);
        $gleichAn = sameStopPlace($leg['to'] ?? [], $match['to'] ?? []);
        foreach (['departureReal' => $gleichAb, 'arrivalReal' => $gleichAn, 'delay' => $gleichAb] as $k => $gilt) {
            if ($gilt && ($match[$k] ?? null) !== null) {
                $legs[$i][$k] = $match[$k];
            }
        }
        if (!empty($match['hasRealtime'])) {
            $legs[$i]['hasRealtime'] = true;
        }
        if (!empty($match['remarks'])) {
            $legs[$i]['remarks'] = $match['remarks'];
        }
        // Ausstattung (Bordrestaurant, WLAN, Reservierungspflicht) und
        // gestörte Aufzüge am Ein- und Ausstieg - beides kennt nur die DB.
        if (!empty($match['amenities'])) {
            $legs[$i]['amenities'] = $match['amenities'];
        }
        if (!empty($match['stationNotes']) && $gleichAb && $gleichAn) {
            $legs[$i]['stationNotes'] = $match['stationNotes'];
        }
        // Zweite Quelle für die Live-Verfolgung: kennt HAFAS für die
        // Münchner S-Bahn nur den Fahrplan, hat die DB oft die Ist-Zeit.
        if (!empty($match['dbJourneyId'])) {
            $legs[$i]['dbJourneyId'] = $match['dbJourneyId'];
        }
    }
}

/**
 * Markiert knappe Umstiege.
 *
 * Die Umsteigezeit ist die Lücke zwischen Ankunft des einen und Abfahrt des
 * nächsten Zuges. Was knapp ist, hängt vom Bahnhof ab - als Faustregel
 * gelten unter 5 Minuten als riskant und unter 10 als knapp. Fußwege
 * zwischen den Zügen werden mitgerechnet, denn die zählen ja auch.
 *
 * Liegen Ist-Zeiten vor (von der DB), wird ZUSAETZLICH mit ihnen gerechnet:
 * ein im Fahrplan bequemer Umstieg kann durch eine Verspätung schon vor der
 * Abfahrt geplatzt sein. Das steht dann als eigener Wert an der Verbindung,
 * damit die Anzeige Plan und Wirklichkeit auseinanderhalten kann.
 *
 * Zusätzlich wird die knappste Umsteigezeit der ganzen Verbindung vermerkt,
 * damit die Liste danach warnen kann.
 */
function annotateTransfers(array $journey): array
{
    $legs = $journey['legs'] ?? [];
    $minGap = null;
    $minLiveGap = null;

    for ($i = 0; $i < count($legs); $i++) {
        if (($legs[$i]['mode'] ?? '') !== 'train') {
            continue;
        }
        // Nächsten Zug suchen; Fußwege dazwischen überspringen.
        $next = null;
        for ($k = $i + 1; $k < count($legs); $k++) {
            if (($legs[$k]['mode'] ?? '') === 'train') {
                $next = $k;
                break;
            }
        }
        if ($next === null) {
            break;
        }

        $arr = toTimestamp($legs[$i]['arrival'] ?? null);
        $dep = toTimestamp($legs[$next]['departure'] ?? null);
        if ($arr === null || $dep === null) {
            continue;
        }

        $gap = (int) round(($dep - $arr) / 60);
        $legs[$next]['transferMin'] = $gap;
        $legs[$next]['transferRisk'] = $gap < 5 ? 'risky' : ($gap < 10 ? 'tight' : 'ok');

        if ($minGap === null || $gap < $minGap) {
            $minGap = $gap;
        }

        // Dasselbe noch einmal mit den Ist-Zeiten, soweit vorhanden.
        $arrReal = toTimestamp($legs[$i]['arrivalReal'] ?? null) ?? $arr;
        $depReal = toTimestamp($legs[$next]['departureReal'] ?? null) ?? $dep;
        if (($legs[$i]['arrivalReal'] ?? null) !== null || ($legs[$next]['departureReal'] ?? null) !== null) {
            $liveGap = (int) round(($depReal - $arrReal) / 60);
            $legs[$next]['transferMinLive'] = $liveGap;
            if ($minLiveGap === null || $liveGap < $minLiveGap) {
                $minLiveGap = $liveGap;
            }
        }
    }

    $journey['legs'] = $legs;
    $journey['minTransferMin'] = $minGap;
    $journey['transferRisk'] = $minGap === null
        ? null
        : ($minGap < 5 ? 'risky' : ($minGap < 10 ? 'tight' : 'ok'));
    $journey['minTransferLive'] = $minLiveGap;

    // Größte Verspätung über alle Abschnitte, für die Trefferliste.
    $delay = null;
    foreach ($legs as $l) {
        if (($l['delay'] ?? null) !== null) {
            $delay = $delay === null ? (int) $l['delay'] : max($delay, (int) $l['delay']);
        }
    }
    $journey['delay'] = $delay;

    // Ist-Abfahrt und Ist-Ankunft der ganzen Reise: erster und letzter Zug -
    // um den Fußweg davor bzw. danach verschoben, siehe CityTrips::realEnds().
    [$journey['departureReal'], $journey['arrivalReal']] = CityTrips::realEnds($journey)
        ?? [$journey['departureReal'] ?? null, $journey['arrivalReal'] ?? null];

    return $journey;
}

function toTimestamp(?string $iso): ?int
{
    if ($iso === null || $iso === '') {
        return null;
    }
    try {
        return (new DateTimeImmutable($iso))->getTimestamp();
    } catch (Exception $e) {
        return null;
    }
}

/**
 * MVG-Störungsticker.
 *
 * Aktive Meldungen der Münchner Verkehrsgesellschaft. Beste Aktualität ist
 * nicht das Ziel - die App zeigt einen Überblick, die Detailseite bleibt
 * die MVG-App. Deshalb kurz cachen (2 Minuten), das schützt auch die MVG.
 *
 * Bei ausgeschaltetem MVG-Provider oder Fehler wird eine leere Liste
 * zurückgegeben statt hart zu scheitern - der Ticker ist Beiwerk, kein
 * Kernfeature.
 */
function handleDisruptions(Http $http, array $config, Cache $cache): void
{
    if (($config['providers']['mvg']['enabled'] ?? false) !== true) {
        ok(['disruptions' => [], 'note' => 'MVG-Provider ist in der Konfiguration deaktiviert.']);
    }

    $key    = 'mvg:disruptions3';
    $cached = $cache->get($key, (int) ($config['cache_ttl']['disruptions'] ?? 120));
    if ($cached !== null) {
        ok(['disruptions' => $cached, 'cached' => true]);
    }

    // Beide gleichzeitig: die MVG für ihr Netz, die MVV-Auskunft für den
    // Rest des Verbunds (Regionalzüge wie die RB 40, Regionalbusse).
    $mvg = new Mvg($http, $config['providers']['mvg']);
    $efa = new MvvEfa($http, $config['providers']['mvv'] ?? []);
    $holen = function () use ($mvg, $efa): array {
        return ['mvg' => $mvg->messages(), 'mvv' => $efa->isEnabled() ? $efa->messages() : ['ok' => false, 'data' => []]];
    };
    Http::prefetch(Http::record($holen));
    $res = $holen();
    if (!$res['mvg']['ok'] && !$res['mvv']['ok']) {
        // Fehler nicht durchreichen, damit ein Ausfall die UI nicht bricht.
        ok(['disruptions' => [], 'error' => $res['mvg']['error'] ?? null]);
    }
    $alle = array_merge($res['mvg']['data'] ?? [], $res['mvv']['data'] ?? []);

    $cache->set($key, $alle);
    ok(['disruptions' => $alle, 'cached' => false]);
}

function rateLimitOk(Cache $cache, array $config): bool
{
    $rl = $config['rate_limit'] ?? [];
    if (($rl['enabled'] ?? false) !== true || !$cache->isAvailable()) {
        return true;
    }

    $kosten = RATE_COST[(string) ($_GET['action'] ?? '')] ?? RATE_COST_DEFAULT;
    if ($kosten === 0) {
        return true;
    }

    $ip     = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    $window = (int) $rl['per_secs'];
    $key    = 'rl:' . $ip . ':' . intdiv(time(), $window);

    $hits = (int) ($cache->get($key, $window * 2) ?? 0);
    if ($hits >= (int) $rl['max']) {
        return false;
    }
    $cache->set($key, $hits + $kosten);

    return true;
}

/** @param array<string,mixed> $data */
function ok(array $data): void
{
    echo json_encode(
        ['ok' => true] + $data,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
    exit;
}

function fail(string $message, int $status = 400): void
{
    http_response_code($status);
    echo json_encode(
        ['ok' => false, 'error' => $message],
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
    exit;
}
