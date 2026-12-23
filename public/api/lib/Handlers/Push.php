<?php
/**
 * Benachrichtigungen bei gesperrtem Bildschirm (Web Push und FCM) und was der Cron je Takt erledigt.
 *
 * Siehe lib/WebPush.php (Versand) und lib/PushWatch.php (was wann gemeldet
 * wird). Die Schlüssel stehen in config.local.php unter 'push'; erzeugt
 * werden sie mit `php bin/make_push_keys.php`.
 *
 * Eingebunden von api/index.php; die Funktionen sind global wie vorher dort.
 */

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

/** Die Push-Anmeldung aus dem Inhalt der Anfrage, geprüft. Bricht mit einer Meldung ab, wenn sie nicht taugt. */
function pushSubscription(Http $http, array $config, array $body): array
{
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
    return $sub;
}

/**
 * PREISALARM anlegen, löschen oder auflisten (lib/PriceWatch.php).
 *
 * Body: {op: 'set', subscription, trip, target, price} | {op: 'remove',
 * subscription, key} | {op: 'list', subscription}. Die Antwort nennt immer
 * alle Alarme dieses Geräts.
 */
function handlePriceWatch(Http $http, array $config): void
{
    $push = new WebPush($http, ($config['push'] ?? []) + ['cache_dir' => (string) $config['cache_dir']]);
    if (!$push->isConfigured()) {
        fail('Benachrichtigungen per Push sind auf diesem Server nicht eingerichtet.', 404);
    }
    $body = pushBody();
    $sub = pushSubscription($http, $config, $body);
    $watch = new PriceWatch((string) $config['cache_dir']);
    $op = (string) ($body['op'] ?? '');
    if ($op === 'set') {
        $trip = PriceWatch::clean((array) ($body['trip'] ?? []), time());
        $ziel = PriceWatch::cleanTarget($body['target'] ?? null);
        if ($trip === null || $ziel === null) {
            fail('Für diese Verbindung geht kein Preisalarm.', 400);
        }
        $fehler = $watch->save($sub, $trip, $ziel, PriceWatch::cleanTarget($body['price'] ?? null), time());
        if ($fehler !== null) {
            fail($fehler, 503);
        }
    } elseif ($op === 'remove') {
        $watch->remove((string) $sub['endpoint'], (string) ($body['key'] ?? ''));
    } elseif ($op !== 'list') {
        fail('Unbekannte Aktion.', 400);
    }
    $zuletzt = (new PushWatch((string) $config['cache_dir']))->lastTick();
    ok([
        'watches' => $watch->list((string) $sub['endpoint']),
        'running' => $zuletzt !== null && time() - $zuletzt < 3 * max(60, (int) ($config['push']['interval'] ?? 60)),
    ]);
}

/** Nebenbei im Push-Tick: höchstens einen Preisalarm prüfen. Fehler stören die übrigen Benachrichtigungen nie. */
function priceWatchTick(Http $http, array $config, WebPush $push): ?array
{
    if (($config['providers']['db']['enabled'] ?? false) !== true) {
        return null;
    }
    try {
        return (new PriceWatch((string) $config['cache_dir']))->tick(
            static function (array $t) use ($http, $config): array {
                $ab = (new DateTimeImmutable($t['dep']))->setTimezone(new DateTimeZone('Europe/Berlin'));
                $vorher = DbVendo::$age;
                DbVendo::$age = $t['age'];
                try {
                    return (new DbVendo($http, $config['providers']['db']))->journeys($t['from'], $t['to'], $ab->format('Y-m-d'),
                        $ab->format('H:i'), false, $t['class'], $t['discounts'], true, $t['products']);
                } finally {
                    DbVendo::$age = $vorher;
                }
            },
            static fn(array $sub, array $msg): array => $push->send($sub, $msg, 6 * 3600),
            time()
        );
    } catch (Throwable $e) {
        return ['error' => $e->getMessage()];
    }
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
    $sub = pushSubscription($http, $config, $body);
    $endpoint = (string) $sub['endpoint'];
    $journey = $body['journey'] ?? null;
    if (!is_array($journey) || !is_array($journey['legs'] ?? null) || count($journey['legs']) > 30) {
        fail('Keine gültige Verbindung.', 400);
    }
    if ($watch->count() >= PushWatch::MAX_SUBSCRIPTIONS) {
        fail('Gerade zu viele Benachrichtigungen angemeldet. Bitte später erneut versuchen.', 503);
    }
    $slim = pushSlim($journey);
    $watch->save($sub, $slim, PushWatch::cleanLead($body['lead'] ?? null));

    $zuletzt = $watch->lastTick();
    $laeuft = $zuletzt !== null && time() - $zuletzt < 3 * max(60, (int) ($config['push']['interval'] ?? 60));
    $bestaetigt = null;
    if (!empty($body['confirm'])) {
        $legs = PushWatch::normalize($slim);
        $strecke = $legs === [] ? '' : $legs[0]['fromName'] . ' → ' . $legs[count($legs) - 1]['toName'];
        $r = $push->send($sub, [
            'title' => 'Benachrichtigungen sind an',
            'body'  => ($strecke !== '' ? $strecke . ': ' : '')
                // Nur versprechen, was stimmt: ohne Cronjob kommt nach dieser
                // Bestätigung nichts mehr aufs gesperrte Telefon.
                . ($laeuft
                    ? 'Umstiege kündige ich vorher an, dazu Verspätungen, Gleiswechsel und Ausfälle - auch bei gesperrtem Bildschirm.'
                    : 'Hinweise kommen gerade nur, solange die App offen ist - der Minutentakt des Servers läuft nicht.'),
            'tag'   => 'train-maxxing-start-bestaetigung',
            'url'   => './',
        ], 300);
        $bestaetigt = $r['ok'];
        if ($r['gone']) {
            $watch->remove($endpoint);
        }
    }
    ok([
        'confirmed' => $bestaetigt,
        'running'   => $laeuft,
    ]);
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
        'prices' => priceWatchTick($http, $config, $push),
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
