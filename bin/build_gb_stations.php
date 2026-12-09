<?php
/**
 * Baut die Liste der britischen Bahnhöfe mit CRS-Code und Lage für die
 * Echtzeit von National Rail (GreatBritainDarwin.php).
 *
 *   php bin/build_gb_stations.php
 *
 * WARUM: Darwin kennt Bahnhöfe nur über den dreistelligen CRS-Code
 * ("KGX" = London Kings Cross), HAFAS über eigene Nummern (7001370). Beide
 * haben aber die Lage. Diese Liste ordnet einen HAFAS-Halt dem nächsten
 * CRS-Bahnhof zu.
 *
 * QUELLE: NaPTAN der britischen Regierung (Department for Transport),
 * Bereich 910 = National Rail, Open Government Licence v3.0. Das XML hat
 * je Bahnhof AtcoCode, CrsRef, Name und Lage (die CSV hat den CRS-Code
 * nicht).
 *
 * AUSGABE: public/api/data/gb_stations.json, [[crs, name, lat, lon], ...],
 * rund 2.600 Bahnhöfe. Neu bauen, wenn ein Bahnhof neu eröffnet.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("Nur auf der Kommandozeile.\n");
}

const URL = 'https://naptan.api.dft.gov.uk/v1/access-nodes?atcoAreaCodes=910&dataFormat=xml';
const OUT = __DIR__ . '/../public/api/data/gb_stations.json';

// Eine schon geladene Datei geht auch: php bin/build_gb_stations.php naptan.xml
$quelle = $argv[1] ?? URL;
fwrite(STDERR, "Lade $quelle ...\n");
$xml = @file_get_contents($quelle, false, stream_context_create(['http' => ['timeout' => 300,
    'header' => "User-Agent: train-maxxing (bin/build_gb_stations.php)\r\n"]]));
if ($xml === false || $xml === '') {
    fwrite(STDERR, "Nicht erreichbar.\n");
    exit(1);
}

$r = new XMLReader();
$r->XML($xml, null, LIBXML_NONET | LIBXML_COMPACT);
$bahnhoefe = [];
while ($r->read()) {
    if ($r->nodeType !== XMLReader::ELEMENT || $r->localName !== 'StopPoint') {
        continue;
    }
    if ($r->getAttribute('Status') !== null && $r->getAttribute('Status') !== 'active') {
        continue;
    }
    $sp = simplexml_load_string($r->readOuterXml());
    if ($sp === false) {
        continue;
    }
    $sp->registerXPathNamespace('n', 'http://www.naptan.org.uk/');
    $crs = (string) ($sp->xpath('.//n:CrsRef')[0] ?? '');
    $lat = (float) ($sp->xpath('.//n:Translation/n:Latitude')[0] ?? 0);
    $lon = (float) ($sp->xpath('.//n:Translation/n:Longitude')[0] ?? 0);
    $name = (string) ($sp->xpath('.//n:Descriptor/n:CommonName')[0] ?? '');
    if (!preg_match('/^[A-Z]{3}$/', $crs) || $lat === 0.0) {
        continue;
    }
    $name = trim((string) preg_replace('/\s+Rail Station$/', '', $name));
    // Ein Bahnhof kann mehrere Einträge haben (Teile, Zugänge): der erste zählt.
    $bahnhoefe[$crs] ??= [$crs, $name, round($lat, 6), round($lon, 6)];
}
ksort($bahnhoefe);
file_put_contents(OUT, json_encode(array_values($bahnhoefe), JSON_UNESCAPED_UNICODE) . "\n");
fwrite(STDERR, count($bahnhoefe) . " Bahnhöfe nach " . OUT . "\n");
