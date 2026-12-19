<?php
/**
 * Betrieb und Teilen: Zustand der Quellen, geteilte Verbindungen, Sync zwischen Geräten.
 *
 * Eingebunden von api/index.php; die Funktionen sind global wie vorher dort.
 */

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
