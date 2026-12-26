<?php
/**
 * Einzelne Züge: Zuglauf, Streckenverlauf, Zugsuche, Pünktlichkeit, Live-Karte, Zubringer und Wagenreihung.
 *
 * Eingebunden von api/index.php; die Funktionen sind global wie vorher dort.
 */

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
            $rail = MvgRail::load(API_DIR . '/data/mvg_rail.json');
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

/** Zugläufe so kurz merken (Sekunden): die Live-Verfolgung fragt alle 15 s. */
const LIVE_TTL = 12;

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
        // Der Lauf der DB nennt keine Zugnummer - die Tafeln brauchen sie.
        $num = trim((string) ($_GET['num'] ?? ''));
        $num = preg_match('/^\d{1,6}$/', $num) ? $num : '';
        $key = 'jddb:' . md5($dbId . '|' . $num);
        $cached = $cache->get($key, LIVE_TTL);
        if ($cached !== null) {
            ok(['train' => $cached, 'cached' => true]);
        }
        $res = (new DbVendo($http, $config['providers']['db']))->trip($dbId);
        if (!$res['ok']) {
            fail('Zuglauf bei der DB nicht verfügbar: ' . $res['error'], 502);
        }
        $res['data'] = ['trainNumber' => $res['data']['trainNumber'] ?? '']
            + withBoardTimes($config, $cache, ['trainNumber' => $num] + $res['data']);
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
        $cached = $cache->get($key, LIVE_TTL);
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
        $cached = $cache->get($key, LIVE_TTL);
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
        $cached = $cache->get($key, LIVE_TTL);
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
        $cached = $cache->get($key, LIVE_TTL);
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
        $cached = $cache->get($key, LIVE_TTL);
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
        $cached = $cache->get($key, LIVE_TTL);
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
        $rail = MvgRail::load(API_DIR . '/data/mvg_rail.json');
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
    $cached = $cache->get($key, LIVE_TTL);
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

    $t = withBoardTimes($config, $cache, $t);
    $cache->set($key, $t);
    ok(['train' => $historie($t), 'cached' => false]);
}

/**
 * Erwartete Ankünfte von den Bahnhofstafeln in einen Zuglauf: von der DB an
 * deutschen Halten, von der SBB am einzigen Schweizer Halt. Beiwerk -
 * schweigt eine Quelle, bleibt der Lauf, wie er ist.
 */
function withBoardTimes(array $config, Cache $cache, array $lauf): array
{
    try {
        $lauf = (new DbApi(new Http(5), $config['providers']['dbapi'] ?? [], $cache))->expectedArrivals($lauf, time());
    } catch (Throwable $e) {
        error_log('[train-maxxing] Tafel DB: ' . $e->getMessage());
    }
    try {
        $lauf = (new SwissOjp(new Http(5), $config['providers']['swiss'] ?? []))->borderArrival($lauf, time(), $cache);
    } catch (Throwable $e) {
        error_log('[train-maxxing] Tafel SBB: ' . $e->getMessage());
    }
    return $lauf;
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
            // Ein Aufzug ist kein Grund, auch nicht "aufgrund von Umbauarbeiten".
            if ($text !== '' && !preg_match('/aufzug|aufzüge|fahrstuhl|personenlift|\blifte?s?\b|rolltreppe|fahrtreppe/iu', $text)
                && preg_match('/verspät|störung|reparatur|bauarbeit|personal|bereitstellung|polizei|notarzt|unwetter|signal|weiche|stellwerk|vorausfahrend|verzögerung|unbefugt|feuerwehr|sperrung|\btiere?\b|baum|oberleitung|defekt|technisch|ausfall eines|zugfolge|warten auf|behördlich|ärztlich|rettung|zollkontrolle|personen (?:im|am|auf)|gegenst[aä]nde? (?:im|am|auf)|vandalismus|entschärfung|beschädigung|unfall|anhängen von|geschwindigkeit|vorfahrt|zusätzlicher halt|umleitung|schnee|sturm|erdrutsch|hochwasser|streik/iu', $text)) {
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

    $key = 'tsearch9:' . $date . ':' . $q;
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

    $linie = lineOfTrain($res['data'], $num);
    $cache->set($key, $linie);
    ok(['geometry' => $linie, 'cached' => false]);
}

/** Der Streckenverlauf des Zuges mit dieser Nummer aus ÖBB-Treffern, sonst []. */
function lineOfTrain(array $journeys, string $num): array
{
    foreach ($journeys as $j) {
        foreach ($j['legs'] ?? [] as $leg) {
            if ((string) ($leg['trainNumber'] ?? '') === $num && count($leg['geometry'] ?? []) > 1) {
                return $leg['geometry'];
            }
        }
    }
    return [];
}

/**
 * Streckenverlauf für viele Zugabschnitte auf einmal (action=lines, v2.0).
 *
 * Wie trainline, aber für eine ganze Trefferliste in einer Anfrage: vorher
 * fragte die App je Abschnitt einzeln und nacheinander - bei sechs Treffern
 * mit Umstieg ein Dutzend Anfragen, bis die große Karte überall genau war.
 * Jetzt gehen die Suchen bei der ÖBB gleichzeitig raus (Http::record/
 * prefetch), und was schon bekannt ist, kommt aus demselben Cache wie bei
 * trainline (eine Woche).
 *
 * Parameter `legs`: JSON-Liste aus {from, to, num, dep}, höchstens 24.
 * Antwort `lines`: je Abschnitt in derselben Reihenfolge der Verlauf, oder []
 * wenn sich der Zug nicht finden ließ. trainline bleibt für ältere Apps.
 */
function handleLines(Http $http, array $config, Cache $cache): void
{
    $roh = json_decode((string) ($_GET['legs'] ?? ''), true);
    if (!is_array($roh) || $roh === [] || count($roh) > 24 || !array_is_list($roh)) {
        fail('Parameter "legs": Liste aus {from, to, num, dep}, höchstens 24.', 400);
    }
    $out = [];
    $offen = [];
    foreach ($roh as $i => $l) {
        $out[$i] = [];
        $from = trim((string) ($l['from'] ?? ''));
        $to   = trim((string) ($l['to'] ?? ''));
        $num  = trim((string) ($l['num'] ?? ''));
        $dep  = wallClock(trim((string) ($l['dep'] ?? '')));
        if (!preg_match('/^\d{7}$/', $from) || !preg_match('/^\d{7}$/', $to)
            || !preg_match('/^\d{1,6}$/', $num) || $dep === null) {
            continue;
        }
        // Derselbe Schlüssel wie bei trainline: beide teilen sich den Cache.
        $key = 'tl2:' . implode('|', [$from, $to, $num, substr($dep, 11)]);
        $cached = $cache->get($key, 7 * 86400);
        if ($cached !== null) {
            $out[$i] = $cached;
            continue;
        }
        $offen[$i] = [$from, $to, $num, $dep, $key];
    }

    if ($offen !== []) {
        $oebb = new OebbHafas($http, $config['providers']['oebb']);
        $suche = static fn(array $l) => $oebb->journeys($l[0], $l[1], substr($l[3], 0, 10), substr($l[3], 11, 5), false, 3);
        Http::prefetch(Http::record(static function () use ($offen, $suche) {
            foreach ($offen as $l) {
                $suche($l);
            }
        }), 10.0);
        foreach ($offen as $i => $l) {
            $res = $suche($l);
            if (!$res['ok']) {
                continue;   // nicht cachen: beim nächsten Mal klappt es vielleicht
            }
            $out[$i] = lineOfTrain($res['data'], $l[2]);
            $cache->set($l[4], $out[$i]);
        }
    }
    ok(['lines' => $out]);
}

/**
 * Eine grobe Streckenlinie genau machen (action=gleisweg) - siehe TrackLine.
 * Die Karte fragt nur für Linien, denen Punkte fehlen (app/search.js).
 */
function handleTrackLine(Http $http, array $config, Cache $cache): void
{
    $linie = [];
    foreach (array_slice(explode(';', (string) ($_GET['p'] ?? '')), 0, 80) as $teil) {
        $x = explode(',', $teil);
        if (count($x) !== 2 || !is_numeric($x[0]) || !is_numeric($x[1])
            || $x[0] < 35 || $x[0] > 60 || $x[1] < -10 || $x[1] > 30) {
            fail('Parameter "p": Breite,Länge, mehrere mit ";" getrennt.', 400);
        }
        $linie[] = [round((float) $x[0], 5), round((float) $x[1], 5)];
    }
    if (count($linie) < 2) {
        fail('Mindestens zwei Punkte.', 400);
    }
    $laenge = 0.0;
    for ($i = 1; $i < count($linie); $i++) {
        $laenge += Walks::distance($linie[$i - 1][0], $linie[$i - 1][1], $linie[$i][0], $linie[$i][1]);
    }
    if ($laenge > 400_000) {
        fail('Höchstens 400 km auf einmal.', 400);
    }
    $overpass = new Overpass($http, ['timeout' => 28] + ($config['providers']['overpass'] ?? []), $cache);
    ok((new TrackLine($overpass, $cache))->refine($linie));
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
/**
 * Was der Server über die Baureihe einzelner Züge gelernt hat (Fleet) -
 * ohne neue Suche. Für gemerkte Reisen: dort stand sonst für immer die
 * Baureihe vom Tag des Merkens (ICE 562 als ICE 4, gelernt vor 52 Tagen).
 *
 * trains=ICE562@2026-12-22,ICE1064@2026-12-22 (höchstens 40)
 */
function handleFleet(array $config): void
{
    $fleet = new Fleet((string) $config['cache_dir']);
    $out = [];
    foreach (array_slice(explode(',', (string) ($_GET['trains'] ?? '')), 0, 40) as $z) {
        if (!preg_match('/^([A-Z]{1,5})(\d{1,6})(?:@(\d{4}-\d{2}-\d{2}))?$/', trim($z), $m)) {
            continue;
        }
        $t = $fleet->lookup($m[1], $m[2], $m[3] ?? null);
        if ($t !== null) {
            $out[$m[1] . $m[2]] = $t;
        }
    }
    ok(['series' => (object) $out]);
}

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
    // Bis 400 Einträge: an großen Knoten (München) reichten 200 nur bis
    // eine Stunde vor dem Ende des Fensters - spätere Abfahrten fanden
    // keinen Zubringer (ICE 990 ab 20:45, kam als ICE 881).
    $ab = $oebb->stationBoard($station, $dDat, $dZeit, false, 210, 400);
    $an = $oebb->stationBoard($station, $aDat, $aZeit, true, 210, 400);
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
    // Am Reisetag: mit den Triebzugnummern aus der Wagenreihung prüfen.
    $wr = $config['providers']['wagenreihung'] ?? [];
    if (($wr['enabled'] ?? false) === true && str_starts_with($station, '80')) {
        $cs = new CoachSequence($http, $wr, $cache);
        $links = Inbound::confirm($links, static function (string $kat, string $nr, string $zeit, ?string $eva = null) use ($cs, $station): ?array {
            if ($eva !== null && !str_starts_with($eva, '80')) {
                return null;
            }
            $seq = $cs->sequence($eva ?? $station, $nr, $kat, $zeit);
            $e = array_values(array_filter(array_column($seq['trains'] ?? [], 'unit')));
            return $e === [] ? null : $e;
        });
    }
    $cache->set($key, $links);
    ok(['links' => $links, 'cached' => false]);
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
    // Schweiz: Train Formation Service (mit Schlüssel) - oder die DB, siehe
    // swissSequence().
    $dbFehlt = false;
    if (str_starts_with($eva, '85')) {
        $seq = swissSequence($http, $config, $cache, $eva, $cat, $num, $time, $dbFehlt);
        ok(['sequence' => $seq] + ($seq === null && $dbFehlt ? ['failed' => true] : []));
    }

    // Niederlande und Belgien: nur der laufende Tag.
    if (str_starts_with($eva, '84') || str_starts_with($eva, '88')) {
        ok(['sequence' => beneluxSequence($http, $config, $cache, $eva, $num, $time)]);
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
 * WAGEN-TIPP: in welchem Wagen man beim Aussteigen an der Treppe steht.
 *
 * eva, cat, num, time  Bahnhof, Zug und Planankunft am AUSSTIEG
 * track                Ankunftsgleis laut Fahrplan
 * to                   Abfahrtsgleis des Anschlusses (nur beim Umstieg)
 * stepfree=1           Weg ohne Treppen
 * klasse               1 oder 2
 * prevEva, prevTime    der Halt davor, mit Abfahrt: am Endbahnhof gibt die DB
 *                      keine Reihung heraus, dann gilt die von dort
 * prev                 dessen Lage "Breite,Länge"
 *
 * Antwort: {tip: null | {exact, target, exits, platform, source}} - siehe
 * WagenTipp::tip(). `reason` sagt, woran es lag.
 */
function handleWagenTipp(Http $http, array $config, Cache $cache): void
{
    $g = static fn(string $k): string => trim((string) ($_GET[$k] ?? ''));
    $eva = $g('eva');
    $cat = strtoupper($g('cat'));
    $num = $g('num');
    $time = $g('time');
    if (!preg_match('/^\d{7}$/', $eva) || !preg_match('/^[A-Z]{1,5}$/', $cat) || !preg_match('/^\d{1,6}$/', $num) || strtotime($time) === false) {
        fail('Parameter "eva", "cat", "num" und "time" sind erforderlich.', 400);
    }
    $klasse = $g('klasse') === '1' ? 1 : 2;
    $nein = static fn(string $grund) => ok(['tip' => null, 'reason' => $grund]);
    $dir = API_DIR . '/data';

    // Niederlande: der Dienst nennt Treppen und Aufzüge gleich mit.
    if (str_starts_with($eva, '84')) {
        $seq = beneluxSequence($http, $config, $cache, $eva, $num, $time);
        if ($seq === null || $seq['exits'] === []) {
            $nein('keine Abgänge');
        }
        $steig = ['m' => $seq['length'], 'x' => $seq['exits']];
        $tip = WagenTipp::tip($seq['vehicles'], $steig, ['r' => 1, 'v' => 0.0, 'exact' => true], null, $klasse, $seq['front']);
        ok(['tip' => $tip === null ? null : $tip + ['platform' => $seq['platform'], 'source' => 'ns']]);
    }

    $lese = static function (string $e, string $t) use ($http, $config, $cache, $cat, $num): ?array {
        if (str_starts_with($e, '85')) {
            return swissSequence($http, $config, $cache, $e, $cat, $num, $t);
        }
        $wr = $config['providers']['wagenreihung'] ?? [];
        return ($wr['enabled'] ?? false) === true && str_starts_with($e, '80') && in_array($cat, ['ICE', 'IC', 'EC', 'ECE'], true)
            ? (new CoachSequence($http, $wr, $cache))->sequence($e, $num, $cat, $t) : null;
    };

    $seq = $lese($eva, $time);
    $gleis = WagenTipp::track((string) ($seq['platform'] ?? '')) ?: WagenTipp::track($g('track'));
    $steig = WagenTipp::platform($dir, $eva, $gleis);
    if ($steig === null) {
        $nein('Bahnsteig nicht erfasst');
    }
    $wagen = $seq['vehicles'] ?? [];
    if ($wagen !== []) {
        $meter = WagenTipp::meter($dir, $eva, $gleis, $steig, (float) $seq['length'], $seq['sectors'] ?? []);
    } else {
        // Endbahnhof (oder ein Halt, den die DB nicht kennt): der Halt davor.
        $prevEva = $g('prevEva');
        if (!preg_match('/^\d{7}$/', $prevEva) || strtotime($g('prevTime')) === false) {
            $nein('keine Wagenreihung');
        }
        $vor = $lese($prevEva, $g('prevTime'));
        $vorGleis = WagenTipp::track((string) ($vor['platform'] ?? ''));
        $vorSteig = $vor === null ? null : WagenTipp::platform($dir, $prevEva, $vorGleis);
        $vorMeter = $vorSteig === null ? null : WagenTipp::meter($dir, $prevEva, $vorGleis, $vorSteig, (float) $vor['length'], $vor['sectors'] ?? []);
        $hin = $vorSteig === null ? null : WagenTipp::heading($vorSteig, $steig['a'], true);
        $her = $vorSteig === null ? null : WagenTipp::heading($steig, $vorSteig['a'], false);
        if ($vorMeter === null || $hin === null || $her === null) {
            $nein('Fahrtrichtung am Halt davor unklar');
        }
        $t = WagenTipp::atTerminus($vor['vehicles'], $hin * $vorMeter['r'] > 0, $steig, $her > 0);
        $wagen = $t['vehicles'];
        $meter = ['r' => 1, 'v' => 0.0, 'exact' => $t['exact']];
    }
    if ($meter === null) {
        $nein('Zählrichtung unbekannt');
    }

    // Beim Umstieg: der Fuß der Treppe auf dem gezeichneten Weg.
    $ziel = null;
    if ($g('to') !== '') {
        $weg = stationWalk($eva, $gleis, WagenTipp::track($g('to')), false, false, $g('stepfree') === '1');
        $fuss = $weg['points'][0] ?? null;
        if ($fuss !== null) {
            $ziel = WagenTipp::project($steig, (float) $fuss[0], (float) $fuss[1]);
        }
    }
    $tip = WagenTipp::tip($wagen, $steig, $meter, $ziel, $klasse);
    ok(['tip' => $tip === null ? null : $tip + ['platform' => $gleis, 'source' => $seq['source'] ?? 'db']]);
}

/** Wagenreihung in den Niederlanden (NS, Schlüssel nötig) und in Belgien (iRail). Nur heute. */
function beneluxSequence(Http $http, array $config, Cache $cache, string $eva, string $num, string $time): ?array
{
    $zone = new DateTimeZone('Europe/Amsterdam');
    if ((new DateTimeImmutable($time))->setTimezone($zone)->format('Y-m-d') !== (new DateTimeImmutable('now', $zone))->format('Y-m-d')) {
        return null;
    }
    if (str_starts_with($eva, '84')) {
        $ns = new NetherlandsNs($http, $config['providers']['ns'] ?? [], $cache);
        return $ns->isConfigured() ? $ns->sequence($num, $eva) : null;
    }
    $be = new BelgiumIrail($http, $config['providers']['belgium'] ?? [], $cache);
    $zahl = static fn(string $k): ?float => is_numeric($_GET[$k] ?? null) ? (float) $_GET[$k] : null;
    return $be->isEnabled() ? $be->sequence($num, $zahl('lat'), $zahl('lon')) : null;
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
    $alle ??= json_decode((string) @file_get_contents(API_DIR . '/data/sections.json'), true) ?: [];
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
        $bahnsteige = json_decode((string) @file_get_contents(API_DIR . "/data/platforms/$eva.json"), true);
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
 * Die Reihung an einem Schweizer Halt.
 *
 * ZWEI QUELLEN: Der Train Formation Service kennt die Züge der Schweizer
 * Bahnen, aber keinen ICE der DB. Die DB dagegen nennt ihre Züge auch in
 * Basel SBB und Zürich HB, samt Triebzugnummer (nachgesehen am 25.12.2026
 * an ICE 100 und ICE 272). Ein ICE fragt deshalb zuerst die DB, IC, EC und
 * ECE fragen sie, wenn die Schweiz nichts weiß.
 */
function swissSequence(Http $http, array $config, Cache $cache, string $eva, string $cat, string $num, string $time, bool &$dbFehlt = false): ?array
{
    $db = static function () use ($http, $config, $cache, $eva, $cat, $num, $time, &$dbFehlt): ?array {
        $wr = $config['providers']['wagenreihung'] ?? [];
        if (($wr['enabled'] ?? false) !== true || !in_array($cat, ['ICE', 'IC', 'EC', 'ECE'], true)) {
            return null;
        }
        $cs = new CoachSequence($http, $wr, $cache);
        $seq = $cs->sequence($eva, $num, $cat, $time);
        $dbFehlt = $cs->failed;
        return $seq;
    };
    // Der Schweizer Dienst reicht nur für heute.
    $schweiz = static function () use ($http, $config, $cache, $eva, $num, $time): ?array {
        $zone = new DateTimeZone('Europe/Zurich');
        $sf = new SwissFormation($http, $config['providers']['swiss'] ?? []);
        $tag = (new DateTimeImmutable($time))->setTimezone($zone)->format('Y-m-d');
        return $sf->isConfigured() && $tag === (new DateTimeImmutable('now', $zone))->format('Y-m-d')
            ? swissFormation($sf, $cache, $num, $tag, $eva) : null;
    };
    return $cat === 'ICE' ? $db() ?? $schweiz() : $schweiz() ?? $db();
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
    if ($full && ($seq = SwissFormation::atStop($full, $uic)) !== null) {
        return $seq;
    }
    // Unter dieser Nummer fährt auch ein Zug einer anderen Bahn: der, der hier
    // hält, bekommt einen eigenen Eintrag.
    if ($full) {
        $key .= ':' . $uic;
        $full = $cache->get($key, 1800);
    }
    // Ohne Ergebnis nur zwei Minuten merken: ein Aussetzer sah sonst eine
    // halbe Stunde lang aus wie "keine Wagenreihung".
    if (!$full && $cache->get('leer:' . $key, 120) === null) {
        $full = $sf->full($num, $tag, $uic) ?? [];
        $full === [] ? $cache->set('leer:' . $key, 1) : $cache->set($key, $full);
    }
    return !$full ? null : SwissFormation::atStop($full, $uic);
}
