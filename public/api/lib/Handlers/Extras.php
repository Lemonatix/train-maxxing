<?php
/**
 * Begleiter, Abholmodus, "Wie weit komme ich?" und Zeitraffer.
 *
 * Eingebunden von api/index.php; die Funktionen sind global wie vorher dort.
 * Die Rechnerei liegt in lib/Extras.php.
 */

/** So weit nach Westen, Osten … reicht das, was die ÖBB an Fahrplänen hat. */
const EXTRAS_BBOX = [35.0, -11.0, 61.0, 32.0]; // süd, west, nord, ost

/** @return ?array{0:float,1:float} "Breite,Länge" aus einem Parameter */
function extrasPoint(string $wert): ?array
{
    $p = array_map('trim', explode(',', $wert));
    if (count($p) !== 2 || !is_numeric($p[0]) || !is_numeric($p[1])) {
        return null;
    }
    [$lat, $lon] = [(float) $p[0], (float) $p[1]];
    [$s, $w, $n, $o] = EXTRAS_BBOX;
    return $lat >= $s && $lat <= $n && $lon >= $w && $lon <= $o ? [$lat, $lon] : null;
}

/**
 * Höhen und Tunnel einer Strecke.
 *
 *   ?action=strecke&l=<Linie, kodiert wie bei Google/HAFAS>
 *
 * Beides steht für sich: fehlt eine Quelle, kommt die andere trotzdem. Mit
 * &teil=hoehen oder &teil=tunnel kommt nur das eine - Overpass lässt sich
 * manchmal eine halbe Minute Zeit, darauf soll das Höhenprofil nicht warten.
 */
function handleStrecke(Http $http, array $config, Cache $cache): void
{
    $roh = (string) ($_GET['l'] ?? '');
    if ($roh === '' || strlen($roh) > 4000) {
        fail('Parameter "l" fehlt oder ist zu lang.', 400);
    }
    $line = OebbHafas::decodePolyline($roh);
    if (count($line) < 2 || count($line) > 400) {
        fail('Das ist keine Strecke.', 400);
    }
    foreach ($line as $p) {
        if (extrasPoint($p[0] . ',' . $p[1]) === null) {
            fail('Die Strecke liegt außerhalb Europas.', 400);
        }
    }
    $ttl = 30 * 86400;
    $id  = md5($roh);
    $teil = (string) ($_GET['teil'] ?? '');

    $hoehen = $cache->get('hoehen:' . $id, $ttl);
    if ($hoehen === null && $teil !== 'tunnel') {
        $pts = Extras::sample($line, Extras::HEIGHTS);
        $res = (new Http(12))->getJson('https://api.open-meteo.com/v1/elevation?latitude='
            . implode(',', array_column($pts, 0)) . '&longitude=' . implode(',', array_column($pts, 1)));
        $h = $res['json']['elevation'] ?? null;
        if ($res['ok'] && is_array($h) && count($h) === count($pts)) {
            $hoehen = array_map(static fn($v) => (int) round((float) $v), $h);
            $cache->set('hoehen:' . $id, $hoehen);
        }
    }

    // tunnel2: unter dem alten Schlüssel liegen auch abgebrochene Abfragen als "kein Tunnel".
    $tunnel = $cache->get('tunnel2:' . $id, $ttl);
    // Kein einziger Tunnel ist selten und eher ein Aussetzer: das gilt nur einen Tag.
    if ($tunnel === []) {
        $tunnel = $cache->get('tunnel2:' . $id, 86400);
    }
    if ($tunnel === null && $teil !== 'hoehen') {
        $json = (new Overpass($http, ['timeout' => 30] + ($config['providers']['overpass'] ?? []), $cache))->query(Extras::tunnelQuery($line));
        if ($json !== null) {
            $tunnel = Extras::parseTunnels($json['elements'] ?? []);
            $cache->set('tunnel2:' . $id, $tunnel);
        }
    }
    ok(['heights' => $hoehen, 'tunnels' => $tunnel]);
}

/**
 * Sehenswertes in bis zu acht Feldern von einem Grad.
 *
 *   ?action=sehenswert&f=47,7;48,7
 */
function handleSehenswert(Http $http, array $config, Cache $cache): void
{
    $felder = [];
    foreach (array_slice(explode(';', (string) ($_GET['f'] ?? '')), 0, 8) as $f) {
        if (!preg_match('/^(-?\d{1,2}),(-?\d{1,2})$/', $f, $m) || extrasPoint($f) === null) {
            fail('Parameter "f": Breite,Länge in ganzen Grad, mehrere mit ";" getrennt.', 400);
        }
        $felder[$f] = [(int) $m[1], (int) $m[2]];
    }
    $orte  = [];
    $fehlt = [];
    foreach ($felder as $f => $_) {
        $da = $cache->get('sehenswert6:' . $f, 60 * 86400);
        if ($da === null) {
            $fehlt[] = $f;
        } else {
            $orte[] = $da;
        }
    }
    $offen = [];
    if ($fehlt !== []) {
        $urls = [];
        foreach ($fehlt as $f) {
            $urls[$f] = 'https://query.wikidata.org/sparql?format=json&query=' . rawurlencode(Extras::sightsQuery(...$felder[$f]));
        }
        // Höchstens drei zugleich: der Dienst erlaubt fünf je Absender.
        $antworten = (new Http(15))->getJsonAll($urls, ['User-Agent' => 'train-maxxing (+https://github.com/)'], 3);
        foreach ($antworten as $f => $res) {
            if (!$res['ok'] || !is_array($res['json'])) {
                $offen[] = $f;
                continue;
            }
            $da = Extras::parseSights($res['json']);
            $cache->set('sehenswert6:' . $f, $da);
            $orte[] = $da;
        }
    }
    ok(['sights' => array_merge(...($orte ?: [[]])), 'missing' => $offen]);
}

/**
 * Züge im Ausschnitt samt ihren Halten und Zeiten - daraus rechnet der
 * Browser, welcher einem auf der eigenen Strecke entgegenkommt.
 *
 *   ?action=begegnungen&bbox=süd,west,nord,ost
 */
function handleBegegnungen(Http $http, array $config, Cache $cache): void
{
    $b = array_map('trim', explode(',', (string) ($_GET['bbox'] ?? '')));
    $sw = extrasPoint(($b[0] ?? '') . ',' . ($b[1] ?? ''));
    $no = extrasPoint(($b[2] ?? '') . ',' . ($b[3] ?? ''));
    if (count($b) !== 4 || $sw === null || $no === null || $sw[0] >= $no[0] || $sw[1] >= $no[1]
        || $no[0] - $sw[0] > 3.5 || $no[1] - $sw[1] > 5) {
        fail('Parameter "bbox" erwartet süd,west,nord,ost, höchstens 3,5 mal 5 Grad.', 400);
    }
    // Auf Zehntelgrad nach außen gerundet, damit Mitreisende dieselbe
    // Antwort bekommen.
    [$s, $w, $n, $o] = [floor($sw[0] * 10) / 10, floor($sw[1] * 10) / 10, ceil($no[0] * 10) / 10, ceil($no[1] * 10) / 10];
    $key = "begegnung:$s,$w,$n,$o";
    $da = $cache->get($key, 60);
    if ($da === null) {
        $res = (new OebbHafas($http, $config['providers']['oebb']))->trainsWithStops($s, $w, $n, $o, time(), 400,
            Products::bitmask(['highspeed', 'longdistance', 'night', 'regional', 'suburban', 'other']));
        if (!$res['ok']) {
            fail('Züge nicht verfügbar: ' . $res['error'], 502);
        }
        $da = $res['data'];
        $cache->set($key, $da);
    }
    ok($da);
}

/**
 * Der Fernverkehr eines Tages, eine Stunde je Aufruf, für den Zeitraffer.
 *
 *   ?action=zeitraffer&date=2026-12-23&h=14
 *
 * In Stunden, damit der Film anläuft, während der Rest noch lädt - und
 * damit keine Antwort größer wird als nötig.
 */
function handleZeitraffer(Http $http, array $config, Cache $cache): void
{
    $date = (string) ($_GET['date'] ?? '');
    $h    = (string) ($_GET['h'] ?? '');
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || strtotime($date) === false || !ctype_digit($h) || (int) $h > 23) {
        fail('Parameter "date" (YYYY-MM-DD) und "h" (0 bis 23) sind ungültig.', 400);
    }
    if (abs(strtotime($date) - time()) > 8 * 86400) {
        fail('Der Zeitraffer geht höchstens eine Woche vor oder zurück.', 400);
    }
    $key = 'film:' . $date . ':' . (int) $h;
    $da = $cache->get($key, 12 * 3600);
    if ($da === null) {
        $at = (new DateTimeImmutable(sprintf('%s %02d:30:00', $date, (int) $h), new DateTimeZone('Europe/Vienna')))->getTimestamp();
        $res = (new OebbHafas($http, $config['providers']['oebb']))->trainsWithStops(45.4, 5.4, 55.2, 17.3, $at, 1000,
            Products::bitmask(['highspeed', 'longdistance', 'night']));
        if (!$res['ok']) {
            fail('Zeitraffer nicht verfügbar: ' . $res['error'], 502);
        }
        $da = $res['data'];
        $cache->set($key, $da);
    }
    ok($da);
}

/**
 * Alle Bahnhöfe, die man in einer Zeit erreicht.
 *
 *   ?action=reichweite&station=8000096&date=..&time=..&max=180&chg=1
 */
function handleReichweite(Http $http, array $config, Cache $cache): void
{
    $station = trim((string) ($_GET['station'] ?? ''));
    $date = (string) ($_GET['date'] ?? '');
    $time = (string) ($_GET['time'] ?? '');
    if (!preg_match('/^\d{5,9}$/', $station)) {
        fail('Dafür braucht es einen Bahnhof, keine Adresse.', 400);
    }
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || !preg_match('/^\d{2}:\d{2}$/', $time)) {
        fail('Parameter "date" (YYYY-MM-DD) und "time" (HH:MM) sind ungültig.', 400);
    }
    $max = max(30, min(360, (int) ($_GET['max'] ?? 180)));
    $chg = max(0, min(5, (int) ($_GET['chg'] ?? 2)));
    // Auf die halbe Stunde gerundet: fünf Minuten ändern am Bild nichts.
    $time = substr($time, 0, 3) . ((int) substr($time, 3) < 30 ? '00' : '30');
    $key = "reichweite:$station:$date:$time:$max:$chg";
    $da = $cache->get($key, 6 * 3600);
    if ($da === null) {
        $res = (new OebbHafas((new Http(40)), $config['providers']['oebb']))->reachable($station, $date, $time, $max, $chg);
        if (!$res['ok']) {
            fail('Reichweite nicht verfügbar: ' . $res['error'], 502);
        }
        $da = $res['data'];
        $cache->set($key, $da);
    }
    ok(['stations' => $da]);
}

/**
 * Mit dem Auto von A nach B, für den Abholmodus: Länge, Dauer, Linie.
 * Ohne Verkehrslage - die kennt der freie Router nicht.
 */
function handleAutofahrt(Http $http, array $config, Cache $cache): void
{
    $cfg = ($config['providers']['car'] ?? []) + [
        'enabled'  => true,
        'endpoint' => 'https://routing.openstreetmap.de/routed-car/route/v1/driving',
    ];
    if ($cfg['enabled'] !== true) {
        fail('Auto-Router ist abgeschaltet.', 404);
    }
    $a = extrasPoint((string) ($_GET['from'] ?? ''));
    $b = extrasPoint((string) ($_GET['to'] ?? ''));
    if ($a === null || $b === null) {
        fail('Parameter "from" und "to" erwarten "Breite,Länge".', 400);
    }
    if (Walks::distance($a[0], $a[1], $b[0], $b[1]) > 400000) {
        fail('Das ist weiter als 400 km.', 400);
    }
    // KEIN ZWISCHENSPEICHER mit dem Startort: das ist meist die Wohnung.
    $url = rtrim((string) $cfg['endpoint'], '/') . sprintf('/%.5f,%.5f;%.5f,%.5f', $a[1], $a[0], $b[1], $b[0])
        . '?overview=simplified&geometries=polyline&steps=false';
    $res = $http->getJson($url, ['User-Agent' => (string) ($cfg['user_agent'] ?? 'train-maxxing')]);
    $r = $res['json']['routes'][0] ?? null;
    if (!$res['ok'] || !is_array($r) || ($res['json']['code'] ?? '') !== 'Ok') {
        fail('Der Auto-Router antwortet gerade nicht.', 502);
    }
    ok(['drive' => [
        'distance'    => (int) round((float) ($r['distance'] ?? 0)),
        'durationMin' => (int) ceil((float) ($r['duration'] ?? 0) / 60),
        'geometry'    => is_string($r['geometry'] ?? null) ? OebbHafas::decodePolyline($r['geometry']) : [],
    ]]);
}
