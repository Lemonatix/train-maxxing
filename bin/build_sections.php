<?php
/**
 * Die Sektorschilder der Bahnsteige (A, B, C …) aus OpenStreetMap - für die
 * Fahrtrichtung in der Wagenreihung.
 *
 *   php bin/build_sections.php            alle deutschen Bahnhöfe aus platforms/index.json
 *   php bin/build_sections.php 8000096    nur diese (EVA-Nummern)
 *
 * WOZU: Die Wagenreihung der DB nennt die Lage jedes Wagens in Metern ab
 * Sektor A, aber nicht, in welche Richtung der Zug fährt. Wo Sektor A und
 * der letzte Sektor auf der Karte liegen, steht in OSM (railway:platform:
 * section an den Schildern). Zusammen mit dem nächsten Halt des Zuges
 * ergibt das die Richtung - siehe sectorGeo in handleSequence().
 *
 * Erfasst sind die Schilder längst nicht überall (Stichprobe Dezember 2026:
 * Stuttgart 97, Mannheim 49, München Hbf und Berlin Hbf keine). Wo sie
 * fehlen, zeigt die App eben keine Richtung.
 *
 * AUSGABE: public/api/data/sections.json
 *   {EVA: [[lat, lon, "A", "5"|null], …]}   Gleis aus ref:track/platform_ref, sonst null
 */
declare(strict_types=1);

$api = __DIR__ . '/../public/api';
foreach (['Http', 'Cache', 'Health', 'Text'] as $f) {
    require_once "$api/lib/$f.php";
}

const RADIUS_M = 600;
const OUT = __DIR__ . '/../public/api/data/sections.json';

$cfg = (require "$api/config.php")['providers']['overpass'];
$endpoints = $cfg['endpoints'] ?? [$cfg['endpoint'] ?? 'https://overpass-api.de/api/interpreter'];
$http = new Http(120);

$index = json_decode((string) file_get_contents("$api/data/platforms/index.json"), true) ?: [];
$nur = array_values(array_filter(array_slice($argv, 1), static fn($a) => preg_match('/^\d{7}$/', $a)));
$out = is_file(OUT) ? (json_decode((string) file_get_contents(OUT), true) ?: []) : [];

foreach ($index as $eva => [$lat, $lon, $name]) {
    $eva = (string) $eva;
    if ($nur !== [] ? !in_array($eva, $nur, true) : !str_starts_with($eva, '80')) {
        continue;
    }
    $q = sprintf(
        '[out:json][timeout:60];(node(around:%1$d,%2$.6f,%3$.6f)["railway:platform:section"];'
        . 'node(around:%1$d,%2$.6f,%3$.6f)["public_transport"="platform_section_sign"];);out;',
        RADIUS_M, $lat, $lon
    );
    $schilder = null;
    for ($v = 0; $v < 6 && $schilder === null; $v++) {
        $url = $endpoints[$v % count($endpoints)];
        $res = $http->getJson($url . '?data=' . rawurlencode($q), ['User-Agent' => 'train-maxxing build_sections']);
        $j = $res['ok'] ? $res['json'] : null;
        if (is_array($j) && isset($j['elements'])) {
            $schilder = $j['elements'];
        } else {
            sleep(10 * ($v + 1));
        }
    }
    if ($schilder === null) {
        fwrite(STDERR, "$name: Overpass antwortet nicht\n");
        continue;
    }
    $liste = [];
    foreach ($schilder as $e) {
        $t = $e['tags'] ?? [];
        $buchstabe = strtoupper(trim((string) ($t['railway:platform:section'] ?? $t['platform_section_sign_value'] ?? $t['ref'] ?? '')));
        if (!preg_match('/^[A-Z]$/', $buchstabe) || !isset($e['lat'], $e['lon'])) {
            continue;
        }
        $gleis = $t['ref:track'] ?? $t['platform_ref'] ?? $t['railway:track_ref'] ?? null;
        $liste[] = [round((float) $e['lat'], 7), round((float) $e['lon'], 7), $buchstabe, $gleis === null ? null : (string) $gleis];
    }
    printf("%-30s %3d Schilder\n", $name, count($liste));
    if ($liste !== []) {
        $out[$eva] = $liste;
    } else {
        unset($out[$eva]);
    }
    file_put_contents(OUT, json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    sleep(2);
}
