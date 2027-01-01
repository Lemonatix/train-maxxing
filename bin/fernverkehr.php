<?php
/**
 * Der Fernverkehr einer Stunde mit allen Halten, als JSON.
 *
 *   php bin/fernverkehr.php 2027-01-01 14
 *
 * Für bin/collect_sequences.py. Bis 2.0 war das die Aktion "zeitraffer" der
 * Schnittstelle; seit es den Zeitraffer nicht mehr gibt, braucht sie auf der
 * Website niemand.
 */
declare(strict_types=1);

require __DIR__ . '/../public/api/lib/Health.php';
require __DIR__ . '/../public/api/lib/Http.php';
require __DIR__ . '/../public/api/lib/Products.php';
require __DIR__ . '/../public/api/lib/SwissLines.php';
require __DIR__ . '/../public/api/lib/Providers/OebbHafas.php';

[, $tag, $stunde] = $argv + [1 => '', 2 => ''];
if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $tag) || !ctype_digit($stunde) || (int) $stunde > 23) {
    fwrite(STDERR, "Aufruf: php bin/fernverkehr.php JJJJ-MM-TT Stunde\n");
    exit(1);
}
$config = require __DIR__ . '/../public/api/config.php';
$zeit = (new DateTimeImmutable(sprintf('%s %02d:30:00', $tag, (int) $stunde), new DateTimeZone('Europe/Vienna')))->getTimestamp();
$res = (new OebbHafas(new Http(25), $config['providers']['oebb']))->trainsWithStops(45.4, 5.4, 55.2, 17.3, $zeit, 1000,
    Products::bitmask(['highspeed', 'longdistance', 'night']));
if (!$res['ok']) {
    fwrite(STDERR, $res['error'] . "\n");
    exit(1);
}
echo json_encode($res['data'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "\n";
