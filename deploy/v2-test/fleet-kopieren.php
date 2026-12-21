<?php
// Kopiert die gelernten Baureihen (fleet-*.json) und die gemessenen
// Verspätungen (punctuality/) von der Hauptseite in die Testseite - direkt auf dem Server, ohne Dateimanager (IONOS zeigt den
// Cache-Ordner wegen zu vieler Dateien nicht an).
//
// Nach /train-maxxing-v2/public/api/ laden, einmal aufrufen
// (https://v2.mika-riesterer.de/api/fleet-kopieren.php), danach LÖSCHEN.
header('Content-Type: text/plain; charset=utf-8');

$von  = realpath(__DIR__ . '/../../../train-maxxing/public/api/cache');
$nach = __DIR__ . '/cache';

if ($von === false || !is_dir($von)) {
    exit("Cache der Hauptseite nicht gefunden (erwartet neben train-maxxing-v2: train-maxxing/public/api/cache).\n");
}
if (!is_dir($nach) || !is_writable($nach)) {
    exit("Cache der Testseite fehlt oder ist nicht beschreibbar: public/api/cache\n");
}

$n = 0;
foreach (glob($von . '/fleet-*.json') ?: [] as $datei) {
    $name = basename($datei);
    $daten = json_decode((string) file_get_contents($datei), true);
    if (!is_array($daten)) {
        echo "übersprungen (kein gültiges JSON): $name\n";
        continue;
    }
    if (copy($datei, $nach . '/' . $name)) {
        $n++;
        printf("kopiert: %-16s %4d Züge\n", $name, count($daten));
    } else {
        echo "FEHLER beim Kopieren: $name\n";
    }
}
echo $n > 0 ? "$n Baureihen-Dateien.\n" : "Keine fleet-*.json gefunden.\n";

// VERSPÄTUNGEN: je Zug eine Datei, ein Wert je Tag. Zusammenführen statt
// überschreiben - was die Testseite selbst gemessen hat, bleibt.
$ziel = $nach . '/punctuality';
if (!is_dir($ziel)) {
    @mkdir($ziel, 0775, true);
}
$zuege = 0;
$tage = 0;
foreach (glob($von . '/punctuality/*.json') ?: [] as $datei) {
    $alt = json_decode((string) file_get_contents($datei), true);
    if (!is_array($alt['samples'] ?? null)) {
        continue;
    }
    $pfad = $ziel . '/' . basename($datei);
    $eigen = is_file($pfad) ? json_decode((string) file_get_contents($pfad), true) : null;
    $eigen = is_array($eigen['samples'] ?? null) ? $eigen : ['samples' => []];
    $da = array_flip(array_column($eigen['samples'], 'd'));
    $neu = array_values(array_filter($alt['samples'], static fn($s) => isset($s['d']) && !isset($da[$s['d']])));
    if ($neu === []) {
        continue;
    }
    $eigen['samples'] = array_merge($eigen['samples'], $neu);
    usort($eigen['samples'], static fn($a, $b) => strcmp((string) $a['d'], (string) $b['d']));
    if (file_put_contents($pfad, json_encode($eigen, JSON_UNESCAPED_UNICODE), LOCK_EX) !== false) {
        $zuege++;
        $tage += count($neu);
    }
}
echo "$zuege Züge mit $tage gemessenen Tagen ergänzt.\n\nFertig. Jetzt diese Datei wieder löschen.\n";
