<?php
/**
 * Kleine Helfer, die mehrere Bereiche brauchen: Antworten (ok/fail), Drosselung, Zeitangaben.
 *
 * Eingebunden von api/index.php; die Funktionen sind global wie vorher dort.
 */

/**
 * Zeitstempel als 'YYYY-MM-DD HH:MM' in seiner eigenen Zone.
 *
 * DateTimeImmutable übernimmt den Offset aus dem String, format() gibt ihn
 * also in Ortszeit zurück - unabhängig von date_default_timezone_get().
 */
function wallClock(?string $iso): ?string
{
    if ($iso === null || $iso === '') {
        return null;
    }
    try {
        return (new DateTimeImmutable($iso))->format('Y-m-d H:i');
    } catch (Exception $e) {
        return null;
    }
}

/**
 * Liegt ein Zeitpunkt nah genug an jetzt, dass die Echtzeitlage zählt?
 *
 * Eine Stunde zurück (wer die Verbindung von eben nachschlägt) bis drei
 * Stunden voraus - weiter reicht keine Prognose. Datum und Uhrzeit sind
 * mitteleuropäische Ortszeit, wie im Formular.
 */
function isNearNow(string $date, string $time): bool
{
    try {
        $t = (new DateTimeImmutable($date . ' ' . $time, new DateTimeZone('Europe/Berlin')))->getTimestamp();
    } catch (Exception) {
        return false;
    }
    $d = $t - time();
    return $d >= -3600 && $d <= 3 * 3600;
}

/** Fällt irgendein Zugabschnitt dieser Verbindung aus? */
function hasCancelledLeg(array $journey): bool
{
    foreach ($journey['legs'] ?? [] as $leg) {
        if (($leg['mode'] ?? '') === 'train' && !empty($leg['cancelled'])) {
            return true;
        }
    }
    return false;
}

/**
 * Überträgt DB-spezifische Angaben auf die ÖBB-Abschnitte.
 *
 * Drei Fälle, die HAFAS nicht liefert:
 *
 *   1. Die DB markiert selbst, auf welchen Teilstrecken das
 *      Deutschlandticket gilt. Ohne diese Übertragung wüsste Fares.php
 *      nichts davon und müsste allein anhand der Gattung raten.
 *   2. Auslastungsangaben.
 *   3. ECHTZEIT. Die DB schickt Ist-Zeiten und Verspätungsgründe direkt in
 *      der Suchantwort mit. HAFAS bräuchte dafür je Abschnitt eine eigene
 *      Abfrage - deshalb ist das hier der billigste Weg zu Verspätungen
 *      schon in der Trefferliste.
 *
 * Zugeordnet wird über die Zugnummer, ersatzweise über die Gattung.
 */
/**
 * Derselbe Halt in zwei Quellen? Über die Nummer (ohne führende Nullen),
 * sonst über die Lage (bis 1 km - ein Bahnhof hat mehrere Koordinaten),
 * zuletzt über den Namen. Ohne jeden Anhaltspunkt: nein.
 */
function sameStopPlace(array $a, array $b): bool
{
    $id = static fn(array $s): string => ltrim(preg_replace('/\D/', '', (string) ($s['id'] ?? '')) ?? '', '0');
    if ($id($a) !== '' && $id($a) === $id($b)) {
        return true;
    }
    if (is_numeric($a['lat'] ?? null) && is_numeric($a['lon'] ?? null) && is_numeric($b['lat'] ?? null) && is_numeric($b['lon'] ?? null)) {
        $kx = cos(deg2rad((float) $a['lat']));
        return hypot(((float) $a['lat'] - (float) $b['lat']) * 111320, ((float) $a['lon'] - (float) $b['lon']) * 111320 * $kx) < 1000;
    }
    $name = static fn(array $s): string => mb_strtolower(preg_replace('/[^\p{L}\p{N}]+/u', '', (string) ($s['name'] ?? '')) ?? '');
    return $name($a) !== '' && $name($a) === $name($b);
}

function toTimestamp(?string $iso): ?int
{
    if ($iso === null || $iso === '') {
        return null;
    }
    try {
        return (new DateTimeImmutable($iso))->getTimestamp();
    } catch (Exception $e) {
        return null;
    }
}

function rateLimitOk(Cache $cache, array $config): bool
{
    $rl = $config['rate_limit'] ?? [];
    if (($rl['enabled'] ?? false) !== true || !$cache->isAvailable()) {
        return true;
    }

    $kosten = RATE_COST[(string) ($_GET['action'] ?? '')] ?? RATE_COST_DEFAULT;
    if ($kosten === 0) {
        return true;
    }

    $ip     = $_SERVER['REMOTE_ADDR'] ?? 'unknown';
    $window = (int) $rl['per_secs'];
    $key    = 'rl:' . $ip . ':' . intdiv(time(), $window);

    $hits = (int) ($cache->get($key, $window * 2) ?? 0);
    if ($hits >= (int) $rl['max']) {
        return false;
    }
    $cache->set($key, $hits + $kosten);

    return true;
}

/** Versteht der Browser gzip, und packt PHP nicht schon selbst? */
function wantsGzip(): bool
{
    return function_exists('gzencode') && !headers_sent() && !ini_get('zlib.output_compression')
        && preg_match('/\bgzip\b(?!\s*;\s*q=0(?:\.0*)?\s*(?:,|$))/i', (string) ($_SERVER['HTTP_ACCEPT_ENCODING'] ?? '')) === 1;
}

/** @param array<string,mixed> $data */
function ok(array $data): void
{
    $json = (string) json_encode(
        ['ok' => true] + $data,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
    // GEPACKT: Eine Suche sind 108 kB, gepackt 22. Der Webspace packt von sich
    // aus nur HTML. Kleine Antworten bleiben, wie sie sind.
    if (strlen($json) > 2048 && wantsGzip()) {
        $zip = gzencode($json, 5);
        if ($zip !== false) {
            header('Content-Encoding: gzip');
            header('Vary: Accept-Encoding', false); // dazu, nicht statt "Vary: Origin" (index.php)
            $json = $zip;
        }
    }
    echo $json;
    exit;
}

function fail(string $message, int $status = 400): void
{
    http_response_code($status);
    echo json_encode(
        ['ok' => false, 'error' => $message],
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
    );
    exit;
}
