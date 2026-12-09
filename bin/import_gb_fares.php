<?php
/**
 * Britische Fahrpreise aus dem Tarifdatensatz der Rail Delivery Group
 * (RSP-Format, Rail Data Marketplace: "Fares - Full Refresh - Weekly").
 *
 *   php bin/import_gb_fares.php ~/Downloads/fares_full.zip
 *
 * LIZENZ: kostenlos, Weitergabe nur ohne Gewinnabsicht ("not for
 * commercial gain"). train-maxxing verdient kein Geld; mit Werbung oder
 * Bezahlteil dürften diese Preise nicht mehr gezeigt werden.
 *
 * WAS: Nur die Fahrkarten, die man am Automaten kauft: Anytime,
 * Off-Peak, Super Off-Peak (je auch als Day), einfach und hin und
 * zurück, 1. und 2. Klasse. Keine Advance-, Gruppen-, Travelcard- oder
 * Railcard-Preise.
 *
 * WIE: Ein Preis gilt für einen "Flow" von einem Tarifpunkt (NLC) zu einem
 * anderen. Tarifpunkte sind Bahnhöfe, Bahnhofsgruppen (London Terminals)
 * und Cluster. Je Tarifpunkt-Paar und Fahrkarte bleibt der günstigste Preis
 * mit seiner Route ("Any Permitted", "Not via London" ...), und der
 * günstigste über "Any Permitted", wenn der andere eine Route vorschreibt.
 *
 * AUSGABE: public/api/data/gb_fares/
 *   _stations.json  CRS => [NLC des Bahnhofs, Gruppen, Cluster ...]
 *   _meta.json      Fahrkarten-Namen, Routen, Stand der Daten
 *   <NLC>.json      Ziel-NLC => [[Fahrkarte, Pence, Route], ...]
 * Beim Import wird das Verzeichnis neu geschrieben.
 *
 * Neu einspielen: jede Woche, mit der neuen Datei aus dem Marketplace.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("Nur auf der Kommandozeile.\n");
}
ini_set('memory_limit', '2G');

const OUT = __DIR__ . '/../public/api/data/gb_fares';

$zip = $argv[1] ?? '';
if ($zip === '' || !is_file($zip)) {
    fwrite(STDERR, "Aufruf: php bin/import_gb_fares.php <fares_full.zip>\n");
    exit(1);
}
$z = new ZipArchive();
if ($z->open($zip) !== true) {
    fwrite(STDERR, "Keine ZIP-Datei: $zip\n");
    exit(1);
}

/** Die Datei mit dieser Endung (FFL, LOC ...) als Zeilen-Stream. */
function datei(ZipArchive $z, string $endung)
{
    for ($i = 0; $i < $z->numFiles; $i++) {
        $name = (string) $z->getNameIndex($i);
        if (preg_match('/\.' . $endung . '$/i', $name) || preg_match('/' . $endung . '\.txt$/i', $name)) {
            $s = $z->getStream($name);
            if ($s !== false) {
                return $s;
            }
        }
    }
    fwrite(STDERR, "Datei $endung fehlt im ZIP.\n");
    exit(1);
}

/** Datum TTMMJJJJ als JJJJMMTT, zum Vergleichen. */
function ymd(string $ddmmyyyy): string
{
    return substr($ddmmyyyy, 4, 4) . substr($ddmmyyyy, 2, 2) . substr($ddmmyyyy, 0, 2);
}

$heute = date('Ymd');
$gilt = fn(string $ende, string $start = '00000000') => ymd($ende) >= $heute && ($start === '00000000' || ymd($start) <= $heute);

// 1. Fahrkarten: nur die Standard-Fahrkarten, auf ihren Namen gebracht.
$namen = [
    '/^ANYTIME DAY 1?[SR]$/'                    => 'Anytime Day',
    '/^ANYTIME (1?[SR]|RETURN)$/'               => 'Anytime',
    '/^OFF.PEAK DA?Y (1?[SR]|SGL)$/'            => 'Off-Peak Day',
    '/^OFF.PEAK (1?[SR]|SINGLE|RETURN)$/'       => 'Off-Peak',
    '/^SUPER OFF.?PE?A?K DAY$/'                 => 'Super Off-Peak Day',
    '/^SUPER OFF.?PE?A?K 1?[SR]$/'              => 'Super Off-Peak',
];
$karten = [];   // Code => Index in $meta['tickets']
$meta = ['tickets' => [], 'routes' => []];
$s = datei($z, 'TTY');
while (($l = fgets($s)) !== false) {
    if ($l[0] !== 'R' || !$gilt(substr($l, 4, 8))) {
        continue;
    }
    $code = substr($l, 1, 3);
    $desc = trim(substr($l, 28, 15));
    $klasse = substr($l, 43, 1) === '1' ? 1 : 2;
    $art = substr($l, 44, 1);
    if ($art !== 'S' && $art !== 'R') {
        continue;
    }
    foreach ($namen as $muster => $name) {
        if (preg_match($muster, $desc)) {
            $label = $name . ($art === 'S' ? ' Single' : ' Return');
            $k = array_search([$label, $klasse], array_map(fn($t) => [$t['name'], $t['class']], $meta['tickets']), true);
            if ($k === false) {
                $meta['tickets'][] = ['name' => $label, 'class' => $klasse, 'return' => $art === 'R'];
                $k = count($meta['tickets']) - 1;
            }
            $karten[$code] = $k;
            break;
        }
    }
}
fwrite(STDERR, count($karten) . " Fahrkarten-Codes, " . count($meta['tickets']) . " Arten\n");

// 2. Bahnhöfe: CRS => NLC, dazu die Gruppen (London Terminals) und Cluster.
$crsNlc = [];
$gruppen = [];
$s = datei($z, 'LOC');
while (($l = fgets($s)) !== false) {
    if (str_starts_with($l, 'RL') && $gilt(substr($l, 9, 8))) {
        $crs = trim(substr($l, 56, 3));
        if (preg_match('/^[A-Z]{3}$/', $crs)) {
            $crsNlc[$crs] = substr($l, 36, 4);
        }
    } elseif (str_starts_with($l, 'RM') && $gilt(substr($l, 9, 8))) {
        $gruppen[substr($l, 24, 3)][substr($l, 4, 4)] = true;
    }
}
$cluster = [];
$s = datei($z, 'FSC');
while (($l = fgets($s)) !== false) {
    // R, Cluster (4), Tarifpunkt (4), Ende, Beginn.
    if ($l[0] === 'R' && $gilt(substr($l, 9, 8), substr($l, 17, 8))) {
        $cluster[substr($l, 5, 4)][substr($l, 1, 4)] = true;
    }
}
$stationen = [];
foreach ($crsNlc as $crs => $nlc) {
    $codes = [$nlc => true] + ($gruppen[$crs] ?? []);
    foreach (array_keys($codes) as $c) {
        $codes += $cluster[$c] ?? [];
    }
    $stationen[$crs] = array_map('strval', array_keys($codes));
}
fwrite(STDERR, count($stationen) . " Bahnhöfe\n");

// 3. Routen: Code => Beschreibung ("ANY PERMITTED", "NOT VIA LONDON" ...).
$routen = [];
$s = datei($z, 'RTE');
while (($l = fgets($s)) !== false) {
    if (str_starts_with($l, 'RR') && $gilt(substr($l, 7, 8))) {
        $routen[substr($l, 2, 5)] = ucwords(strtolower(trim(substr($l, 31, 16))));
    }
}

// 4. Flows und Preise. Die Flows (RF) stehen vor den Preisen (RT).
$flows = [];
$preise = [];   // "VON|BIS" => [Fahrkarte => [Pence, Route, AnyPermittedPence]]
$s = datei($z, 'FFL');
$n = 0;
while (($l = fgets($s)) !== false) {
    if (str_starts_with($l, 'RF')) {
        if ($gilt(substr($l, 20, 8), substr($l, 28, 8))) {
            // von(4) bis(4) route(5) richtung(1)
            $flows[substr($l, 42, 7)] = substr($l, 2, 13) . $l[19];
        }
        continue;
    }
    if (!str_starts_with($l, 'RT')) {
        continue;
    }
    $f = $flows[substr($l, 2, 7)] ?? null;
    $k = $karten[substr($l, 9, 3)] ?? null;
    if ($f === null || $k === null) {
        continue;
    }
    $pence = (int) substr($l, 12, 8);
    if ($pence <= 0) {
        continue;
    }
    $route = substr($f, 8, 5);
    $paare = [substr($f, 0, 4) . '|' . substr($f, 4, 4)];
    if ($f[13] === 'R') {
        $paare[] = substr($f, 4, 4) . '|' . substr($f, 0, 4);
    }
    foreach ($paare as $p) {
        $alt = $preise[$p][$k] ?? null;
        $any = $route === '00000' ? $pence : null;
        if ($alt === null) {
            $preise[$p][$k] = [$pence, $route, $any];
            continue;
        }
        if ($pence < $alt[0]) {
            $alt[0] = $pence;
            $alt[1] = $route;
        }
        if ($any !== null && ($alt[2] === null || $any < $alt[2])) {
            $alt[2] = $any;
        }
        $preise[$p][$k] = $alt;
    }
    $n++;
}
unset($flows);
fwrite(STDERR, "$n Preise, " . count($preise) . " Tarifpunkt-Paare\n");

// 5. Schreiben: je Abfahrts-Tarifpunkt eine Datei.
$jeVon = [];
$genutzt = [];
foreach ($preise as $paar => $ks) {
    [$von, $bis] = explode('|', $paar);
    foreach ($ks as $k => [$pence, $route, $any]) {
        $zeile = [$k, $pence];
        if ($route !== '00000') {
            $zeile[] = $route;
            $genutzt[$route] = true;
            if ($any !== null) {
                $zeile[] = $any;
            }
        }
        $jeVon[$von][$bis][] = $zeile;
    }
}
unset($preise);
if (is_dir(OUT)) {
    array_map('unlink', glob(OUT . '/*.json'));
} else {
    mkdir(OUT, 0775, true);
}
$bytes = 0;
foreach ($jeVon as $von => $ziele) {
    $bytes += (int) file_put_contents(OUT . "/$von.json", json_encode($ziele, JSON_UNESCAPED_SLASHES));
}
$meta['routes'] = array_intersect_key($routen, $genutzt);
$meta['generated'] = date('c');
$meta['source'] = basename($zip);
file_put_contents(OUT . '/_meta.json', json_encode($meta, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT) . "\n");
file_put_contents(OUT . '/_stations.json', json_encode($stationen, JSON_UNESCAPED_SLASHES));
fwrite(STDERR, count($jeVon) . " Dateien, " . round($bytes / 1048576, 1) . " MB\n");
