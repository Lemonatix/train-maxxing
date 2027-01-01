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
 *   ?action=gleisweg&p=lat,lon;lat,lon;..  Eine grobe Linie auf die Gleise legen (OpenStreetMap)
 *   ?action=umstiegstage&z=ICE|618|8000013  Verspätung am Umstieg an den letzten 14 Tagen
 *   ?action=trainsearch&q=RJ+80             Züge nach Namen oder Nummer finden (heute)
 *   ?action=works                           Bauarbeiten im Netz, mit Abschnitt und Zeitraum
 *   ?action=disruptions[&city=…]             Störungen im Stadtverkehr (ohne city: München)
 *   ?action=walkroute&from=lat,lon&to=lat,lon  Fußweg auf der Straße (Linie, Länge, Gehzeit)
 *   ?action=strecke&l=..                    Höhen und Tunnel entlang einer Strecke (Begleiter)
 *   ?action=sehenswert&f=47,7;48,7          Sehenswertes in Feldern von einem Grad (Begleiter)
 *   ?action=begegnungen&bbox=..             Züge im Ausschnitt mit ihren Halten (Begleiter)
 *   ?action=reichweite&station=..&max=..    Alle Bahnhöfe, die man in einer Zeit erreicht
 *   ?action=autofahrt&from=..&to=..         Fahrzeit mit dem Auto (Abholmodus)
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
        header_remove('Content-Encoding'); // war die Antwort schon gepackt: diese hier ist es nicht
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
require __DIR__ . '/lib/SwissLines.php';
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
require __DIR__ . '/lib/Providers/CityAlerts.php';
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
require __DIR__ . '/lib/WagenTipp.php';
require __DIR__ . '/lib/PriceWatch.php';
require __DIR__ . '/lib/LiveDelays.php';
require __DIR__ . '/lib/Providers/SwissOjp.php';
require __DIR__ . '/lib/Providers/SwissFare.php';
require __DIR__ . '/lib/Providers/Weather.php';
require __DIR__ . '/lib/Providers/SwissSiriSx.php';
require __DIR__ . '/lib/Providers/SwissFormation.php';
require __DIR__ . '/lib/Providers/DbApi.php';
require __DIR__ . '/lib/RailGeometry.php';
require __DIR__ . '/lib/TrackLine.php';
require __DIR__ . '/lib/CityTrips.php';
require __DIR__ . '/lib/Inbound.php';
require __DIR__ . '/lib/TripSync.php';
require __DIR__ . '/lib/Extras.php';

// Die Handler - je Bereich eine Datei, siehe lib/Handlers/. API_DIR, weil
// __DIR__ dort auf lib/Handlers zeigen würde.
const API_DIR = __DIR__;
require __DIR__ . '/lib/Handlers/Helpers.php';
require __DIR__ . '/lib/Handlers/Journeys.php';
require __DIR__ . '/lib/Handlers/Prices.php';
require __DIR__ . '/lib/Handlers/Trains.php';
require __DIR__ . '/lib/Handlers/Stations.php';
require __DIR__ . '/lib/Handlers/Network.php';
require __DIR__ . '/lib/Handlers/Push.php';
require __DIR__ . '/lib/Handlers/System.php';
require __DIR__ . '/lib/Handlers/Extras.php';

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
    // Bis zu 24 Abschnitte auf einmal, gecacht wie trainline.
    'lines'          => 4,
    // Eine Abfrage bei Overpass, danach 30 Tage gemerkt.
    'gleisweg'       => 4,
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
    // Ein Tag, eine Frage an die DB. Die Leiste "Günstiger an einem anderen
    // Tag?" fragt bis zu sieben davon: 21 Punkte, mit 5 je Tag waren es 35.
    'bestprices'     => 3,
    'journeys'       => 5,
    'walkroute'      => 1,
    'strecke'        => 3,
    'sehenswert'     => 2,
    'begegnungen'    => 3,
    'reichweite'     => 5,
    'autofahrt'      => 1,
    'pushkey'        => 0,
    'pushsubscribe'  => 5,
    'pushunsubscribe' => 1,
    // Geschützt über den Schlüssel; der Cronjob darf nie ausgesperrt werden.
    'pushtick'       => 0,
    'pricewatch'     => 3,
    'chfare'         => 3,
    'localroute'     => 3,
    'umstiegstage'   => 3,
    'punctuality'    => 2,
    // Wie sequence: die Wagenreihung am Ausstieg und am Umstieg.
    'wagentipp'      => 2,
    'weather'        => 1,
    // Lesen nur Dateien auf dem eigenen Server.
    'fleet'          => 0,
    'gbfare'         => 0,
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
        case 'gleisweg':
            handleTrackLine($http, $config, $cache);
            break;
        case 'umstiegstage':
            handleTransferDays($http, $config, $cache);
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
        case 'lines':
            handleLines($http, $config, $cache);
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
        case 'strecke':
            handleStrecke($http, $config, $cache);
            break;
        case 'sehenswert':
            handleSehenswert($http, $config, $cache);
            break;
        case 'begegnungen':
            handleBegegnungen($http, $config, $cache);
            break;
        case 'reichweite':
            handleReichweite($http, $config, $cache);
            break;
        case 'autofahrt':
            handleAutofahrt($http, $config, $cache);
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
        case 'wagentipp':
            handleWagenTipp($http, $config, $cache);
            break;
        case 'fleet':
            handleFleet($config);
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
        case 'pricewatch':
            handlePriceWatch($http, $config);
            break;
        case 'pushtick':
            handlePushTick($http, $config, $cache);
            break;
        case 'sync':
            handleSync($config);
            break;
        default:
            fail('Unbekannte Aktion. Erlaubt: health, catalogue, locations, journeys, livetrains, traindetails, trainline, lines, bestprices, nextconnection, localroute, offers, chfare, gbfare, weather, departures, sequence, share, shared, fxrate, platforms, works, disruptions, walkroute, pushkey, pushsubscribe, pushunsubscribe, pushtick, inbound, sync, fleet', 400);
    }
} catch (Throwable $e) {
    // Details bleiben im Log, der Client bekommt nur eine generische Meldung.
    error_log('[train-maxxing] ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    fail('Interner Fehler bei der Verarbeitung.', 500);
}
