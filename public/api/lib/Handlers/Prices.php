<?php
/**
 * Preise: Bestpreise der Nachbartage, Angebote, Schweizer und britische Tarife, Wechselkurse.
 *
 * Eingebunden von api/index.php; die Funktionen sind global wie vorher dort.
 */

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
    // chfare2: unter dem alten Schlüssel liegen noch die Fehler von vorher.
    $key = 'chfare2:' . sha1("$from|$to|" . date('c', (int) strtotime($dep)) . '|' . ($halbtax ? 'hta' : '-'));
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
