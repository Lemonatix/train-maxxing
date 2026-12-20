<?php
// Kopiert die gelernten Baureihen (fleet-*.json) von der Hauptseite in die
// Testseite - direkt auf dem Server, ohne Dateimanager (IONOS zeigt den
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
echo $n > 0 ? "\nFertig: $n Dateien. Jetzt diese Datei wieder löschen.\n" : "\nKeine fleet-*.json gefunden.\n";
