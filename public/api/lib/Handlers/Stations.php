<?php
/**
 * Bahnhöfe: Ortssuche, Abfahrtstafel, Umsteigeplan mit Laufwegen.
 *
 * Eingebunden von api/index.php; die Funktionen sind global wie vorher dort.
 */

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
    $netz = StationWalks::load(API_DIR . '/data/walks', trim((string) ($_GET['eva'] ?? '')));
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
        $gleich = StationWalks::load(API_DIR . '/data/walks', trim((string) ($_GET['eva'] ?? '')))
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
        // hat und es über Aufzüge oder Rampen auch geht.
        // Der Grundriss der Ebenen, über die der Weg führt - hell unter dem
        // Weg, je nach gezeigter Ebene (StationWalks::levelPlan).
        'levelPlan' => $weg !== null
            // Als Objekt: Ebenen 0 und 1 wurden sonst eine JSON-Liste.
            ? ((object) (StationWalks::load(API_DIR . '/data/walks', trim((string) ($_GET['eva'] ?? '')))?->levelPlan($weg['points'] ?? []) ?? []))
            : null,
        'walkStepFree' => $ohne = ($weg !== null && array_filter($weg['changes'] ?? [], static fn($c) => !in_array($c['kind'], ['elevator', 'ramp'], true)) !== []
            ? stationWalk(trim((string) ($_GET['eva'] ?? '')), $from, $to, ($_GET['review'] ?? '') === '1', $gleich, true)
            : null),
        // Wo im Zug der Weg anfängt bzw. ankommt: "vorne", "mitte", "hinten" -
        // für beide Varianten, der Aufzug liegt oft woanders als die Treppe.
        'trainParts' => $weg !== null ? walkTrainParts(trim((string) ($_GET['eva'] ?? '')), $from, $to, $weg) : null,
        'trainPartsStepFree' => $ohne !== null ? walkTrainParts(trim((string) ($_GET['eva'] ?? '')), $from, $to, $ohne) : null,
        // Gehzeit laut offiziellem Wegenetz des Bahnhofs (DELFI), wo es eins
        // gibt - ohne gezeichneten Weg, nur die Minuten.
        'delfiWalk' => (new DelfiData(API_DIR . '/data/delfi'))->walk($lat, $lon, $from, $to),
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
    $netz = StationWalks::load(API_DIR . '/data/walks', $eva);
    return $netz?->route($from, $to, $review, $stepFree);
}

/**
 * Vorne, Mitte oder hinten im Zug - am Ankunfts- und am Abfahrtsgleis.
 * fromPrev: der Halt vor dem Umstieg (woher der ankommende Zug kommt),
 * toNext: der Halt danach (wohin der abfahrende fährt), je "lat,lon".
 */
function walkTrainParts(string $eva, string $from, string $to, array $weg): ?array
{
    $netz = StationWalks::load(API_DIR . '/data/walks', $eva);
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
    $dir = API_DIR . '/data/platforms';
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
