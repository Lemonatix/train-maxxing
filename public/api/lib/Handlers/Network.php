<?php
/**
 * Lage im Netz: Baustellen, Störungen, Wetter.
 *
 * Eingebunden von api/index.php; die Funktionen sind global wie vorher dort.
 */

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

/** So lange darf eine alte Liste einspringen, wenn die Quelle nicht antwortet. */
const DISRUPTIONS_STALE = 6 * 3600;

/**
 * Störungen im Stadtverkehr, je Stadt (?city=muenchen|stuttgart|wien|...).
 *
 * Ohne `city` ist es München: so fragen die App 2.0 und die Live-Verfolgung.
 * Mit dabei ist die Liste aller Städte, damit das Frontend keine eigene
 * führen muss.
 *
 * Beste Aktualität ist nicht das Ziel - die App zeigt einen Überblick, die
 * Detailseite bleibt der Verkehrsbetrieb. München zwei Minuten im Cache, die
 * anderen fünf: ihre Antworten sind bis zu drei Megabyte groß.
 *
 * Bei Fehlern kommt eine leere Liste mit `error` statt eines harten Fehlers.
 */
function handleDisruptions(Http $http, array $config, Cache $cache): void
{
    $city = (string) ($_GET['city'] ?? 'muenchen');
    if (!CityAlerts::knows($city)) {
        fail('Unbekannte Stadt.', 400);
    }
    if ($city !== 'muenchen') {
        cityDisruptions($http, $cache, $city);
        return;
    }
    $cities = CityAlerts::cities();
    if (($config['providers']['mvg']['enabled'] ?? false) !== true) {
        ok(['cities' => $cities, 'disruptions' => [], 'note' => 'MVG-Provider ist in der Konfiguration deaktiviert.']);
    }

    $key    = 'mvg:disruptions3';
    $cached = $cache->get($key, (int) ($config['cache_ttl']['disruptions'] ?? 120));
    if ($cached !== null) {
        ok(['cities' => $cities, 'disruptions' => $cached, 'cached' => true]);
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
        ok(['cities' => $cities, 'disruptions' => [], 'error' => $res['mvg']['error'] ?? null]);
    }
    $alle = array_merge($res['mvg']['data'] ?? [], $res['mvv']['data'] ?? []);

    $cache->set($key, $alle);
    ok(['cities' => $cities, 'disruptions' => $alle, 'cached' => false]);
}

/** Die Städte außer München - siehe CityAlerts.php. */
function cityDisruptions(Http $http, Cache $cache, string $city): void
{
    $cities = CityAlerts::cities();
    $alt = $cache->get('stoerungen:' . $city, DISRUPTIONS_STALE);
    if ($alt !== null && time() - (int) ($alt['t'] ?? 0) < 300) {
        ok(['cities' => $cities, 'disruptions' => $alt['liste'], 'cached' => true]);
    }
    $res = (new CityAlerts($http))->messages($city);
    if (!$res['ok']) {
        // Lieber die Liste von vorhin als keine.
        ok($alt !== null
            ? ['cities' => $cities, 'disruptions' => $alt['liste'], 'cached' => true]
            : ['cities' => $cities, 'disruptions' => [], 'error' => $res['error']]);
    }
    foreach ($res['data'] as $id => $liste) {
        $cache->set('stoerungen:' . $id, ['t' => time(), 'liste' => $liste]);
    }
    ok(['cities' => $cities, 'disruptions' => $res['data'][$city] ?? [], 'cached' => false]);
}
