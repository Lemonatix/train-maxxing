<?php
/**
 * PREISALARM: eine gemerkte Verbindung und ein Wunschpreis. Fällt der Preis
 * der DB darauf oder darunter, kommt eine Benachrichtigung.
 *
 * WIE: Der Minutentakt (handlePushTick) prüft je Aufruf höchstens einen
 * Alarm, jeden etwa alle drei Stunden, nachts gar nicht. Sparpreise ändern
 * sich höchstens ein paar Mal am Tag; öfter zu fragen brächte nichts und
 * könnte den Server bei der DB sperren lassen. Antwortet die DB nicht, ruhen
 * alle Alarme eine halbe Stunde.
 *
 * GEFRAGT wird dieselbe Verbindungssuche wie in der App, mit Klasse,
 * BahnCard und Alter von damals. Es zählt nur DIESE Verbindung (Abfahrt und
 * Ankunft auf vier Minuten genau), nicht irgendeine am selben Tag.
 *
 * GEMELDET wird beim Erreichen des Wunschpreises und danach nur, wenn es noch
 * einmal billiger wird. Ist der Wunschpreis schon beim Anlegen erreicht,
 * sagt die App das sofort - angelegt wird er dann nicht.
 *
 * GESPEICHERT je Gerät und Verbindung eine kleine Datei im Cache-Verzeichnis,
 * bis zur Abfahrt. Kein Name, kein Konto; die Push-Adresse ist die des
 * Geräts, wie bei den übrigen Benachrichtigungen (PushWatch).
 */
final class PriceWatch
{
    public const EVERY_S = 3 * 3600;
    public const MAX_TOTAL = 400;
    public const MAX_PER_DEVICE = 10;
    private const PAUSE_S = 1800;
    /** Weniger billiger als so lohnt keine zweite Meldung. */
    private const STEP_EUR = 1.0;

    private string $dir;

    public function __construct(string $cacheDir)
    {
        $this->dir = rtrim($cacheDir, '/') . '/pricewatch';
    }

    public function isAvailable(): bool
    {
        return (is_dir($this->dir) || @mkdir($this->dir, 0775, true)) && is_writable($this->dir);
    }

    private static function geraet(string $endpoint): string
    {
        return substr(hash('sha256', $endpoint), 0, 32);
    }

    private function datei(string $endpoint, string $key): string
    {
        return $this->dir . '/' . self::geraet($endpoint) . '-' . substr(hash('sha256', $key), 0, 24) . '.json';
    }

    /**
     * Die Verbindung aus dem Browser prüfen und auf das Nötige kürzen.
     *
     * @return ?array{key:string,from:string,to:string,fromName:string,toName:string,dep:string,arr:string,
     *                class:int,discounts:list<string>,products:list<string>,age:?int}
     */
    public static function clean(array $t, int $now): ?array
    {
        $dep = strtotime((string) ($t['dep'] ?? ''));
        $arr = strtotime((string) ($t['arr'] ?? ''));
        $id = static fn($v): string => preg_match('/^\d{7}$/', (string) $v) === 1 ? (string) $v : '';
        if ($dep === false || $arr === false || $dep < $now || $arr <= $dep || $dep > $now + 400 * 86400
            || $id($t['from'] ?? '') === '' || $id($t['to'] ?? '') === '' || trim((string) ($t['key'] ?? '')) === '') {
            return null;
        }
        $liste = static fn($v): array => array_values(array_filter(
            array_slice(is_array($v) ? $v : [], 0, 12),
            static fn($x) => is_string($x) && preg_match('/^[a-z0-9_-]{1,24}$/i', $x) === 1
        ));
        $alter = $t['age'] ?? null;
        return [
            'key'       => mb_substr((string) $t['key'], 0, 200),
            'from'      => $id($t['from']),
            'to'        => $id($t['to']),
            'fromName'  => mb_substr((string) ($t['fromName'] ?? ''), 0, 80),
            'toName'    => mb_substr((string) ($t['toName'] ?? ''), 0, 80),
            'dep'       => date('c', $dep),
            'arr'       => date('c', $arr),
            'class'     => (int) ($t['class'] ?? 2) === 1 ? 1 : 2,
            'discounts' => $liste($t['discounts'] ?? []),
            'products'  => $liste($t['products'] ?? []),
            'age'       => is_int($alter) && $alter >= 0 && $alter <= 120 ? $alter : null,
        ];
    }

    /** Wunschpreis in Euro, oder null. */
    public static function cleanTarget(mixed $v): ?float
    {
        return is_numeric($v) && (float) $v >= 1 && (float) $v <= 2000 ? round((float) $v, 2) : null;
    }

    /** @return ?string Fehlertext, oder null wenn gespeichert */
    public function save(array $sub, array $trip, float $target, ?float $price, int $now): ?string
    {
        if (!$this->isAvailable()) {
            return 'Der Preisalarm ist auf diesem Server nicht möglich (Cache nicht beschreibbar).';
        }
        $endpoint = (string) $sub['endpoint'];
        $datei = $this->datei($endpoint, $trip['key']);
        if (!is_file($datei)) {
            if (count(glob($this->dir . '/*.json') ?: []) >= self::MAX_TOTAL) {
                return 'Gerade sind zu viele Preisalarme angelegt. Bitte später erneut versuchen.';
            }
            if (count(glob($this->dir . '/' . self::geraet($endpoint) . '-*.json') ?: []) >= self::MAX_PER_DEVICE) {
                return 'Mehr als ' . self::MAX_PER_DEVICE . ' Preisalarme je Gerät gehen nicht.';
            }
        }
        $this->schreib($datei, [
            'sub'     => ['endpoint' => $endpoint, 'keys' => [
                'p256dh' => (string) ($sub['keys']['p256dh'] ?? ''),
                'auth'   => (string) ($sub['keys']['auth'] ?? ''),
            ]],
            'trip'    => $trip,
            'target'  => $target,
            'last'    => $price,
            'checked' => $now,
            'told'    => null,
            'created' => $now,
        ]);
        return null;
    }

    public function remove(string $endpoint, string $key): bool
    {
        $datei = $this->datei($endpoint, $key);
        return is_file($datei) && @unlink($datei);
    }

    /** Die Alarme eines Geräts. @return list<array{key:string,target:float,last:?float,checked:int,told:?float}> */
    public function list(string $endpoint): array
    {
        $out = [];
        foreach (glob($this->dir . '/' . self::geraet($endpoint) . '-*.json') ?: [] as $datei) {
            $w = json_decode((string) @file_get_contents($datei), true);
            if (is_array($w) && isset($w['trip']['key'])) {
                $out[] = ['key' => $w['trip']['key'], 'target' => (float) $w['target'], 'last' => $w['last'] ?? null,
                    'checked' => (int) ($w['checked'] ?? 0), 'told' => $w['told'] ?? null];
            }
        }
        return $out;
    }

    /**
     * Der Preis dieser Verbindung unter den Treffern der DB, oder null, wenn
     * sie nicht dabei ist oder keinen Preis hat (ausverkauft).
     */
    public static function priceOf(array $trip, array $treffer): ?float
    {
        [$dep, $arr] = [strtotime($trip['dep']), strtotime($trip['arr'])];
        $best = null;
        $nah = PHP_INT_MAX;
        foreach ($treffer as $j) {
            $a = strtotime((string) ($j['departure'] ?? ''));
            $b = strtotime((string) ($j['arrival'] ?? ''));
            if ($a === false || $b === false || abs($a - $dep) > 240 || abs($b - $arr) > 240) {
                continue;
            }
            $d = abs($a - $dep) + abs($b - $arr);
            $preis = $j['price'] ?? null;
            if ($d < $nah && is_array($preis) && isset($preis['amount']) && ($preis['currency'] ?? 'EUR') === 'EUR') {
                [$nah, $best] = [$d, (float) $preis['amount']];
            }
        }
        return $best;
    }

    /** Lohnt dieser Preis eine Nachricht? */
    public static function shouldTell(float $price, float $target, ?float $told): bool
    {
        return $price <= $target && ($told === null || $price <= $told - self::STEP_EUR);
    }

    public static function message(array $trip, float $price, ?float $told): array
    {
        $eur = static fn(float $v): string => number_format($v, 2, ',', '.') . ' €';
        $ab = (new DateTimeImmutable($trip['dep']))->setTimezone(new DateTimeZone('Europe/Berlin'));
        return [
            'title' => ($told === null ? 'Wunschpreis erreicht: ' : 'Noch günstiger: ') . $eur($price),
            'body'  => "{$trip['fromName']} → {$trip['toName']} am " . $ab->format('d.m.') . ' um ' . $ab->format('H:i')
                . '. Sparpreise sind begrenzt, der Preis kann jederzeit wieder steigen.',
            'tag'   => 'train-maxxing-preis-' . substr(hash('sha256', $trip['key']), 0, 12),
            'url'   => './',
        ];
    }

    /**
     * Ein Schritt im Minutentakt: der am längsten nicht geprüfte Alarm.
     *
     * @param callable(array):array{ok:bool,data:array} $suche
     * @param callable(array,array):array{ok:bool,gone:bool} $send
     */
    public function tick(callable $suche, callable $send, int $now): array
    {
        $stat = ['watches' => 0, 'checked' => 0, 'sent' => 0];
        if (!is_dir($this->dir)) {
            return $stat;
        }
        $lock = fopen($this->dir . '/.lock', 'c');
        if ($lock === false || !flock($lock, LOCK_EX | LOCK_NB)) {
            return $stat + ['busy' => true];
        }
        $dran = null;
        foreach (glob($this->dir . '/*.json') ?: [] as $datei) {
            $w = json_decode((string) @file_get_contents($datei), true);
            if (!is_array($w) || !isset($w['trip']['dep'], $w['sub']) || strtotime($w['trip']['dep']) < $now) {
                @unlink($datei);
                continue;
            }
            $stat['watches']++;
            if ($now - (int) ($w['checked'] ?? 0) >= self::EVERY_S && ($dran === null || $w['checked'] < $dran[1]['checked'])) {
                $dran = [$datei, $w];
            }
        }
        $stunde = (int) (new DateTimeImmutable('@' . $now))->setTimezone(new DateTimeZone('Europe/Berlin'))->format('G');
        $pause = (int) @file_get_contents($this->dir . '/.pause');
        if ($dran !== null && $stunde >= 6 && $stunde < 23 && $now >= $pause) {
            [$datei, $w] = $dran;
            $stat['checked'] = 1;
            $res = $suche($w['trip']);
            if (!$res['ok']) {
                @file_put_contents($this->dir . '/.pause', (string) ($now + self::PAUSE_S));
                $stat['error'] = true;
            } else {
                $preis = self::priceOf($w['trip'], $res['data']);
                $w['checked'] = $now;
                $w['last'] = $preis;
                $weg = false;
                if ($preis !== null && self::shouldTell($preis, (float) $w['target'], $w['told'] ?? null)) {
                    $r = $send($w['sub'], self::message($w['trip'], $preis, $w['told'] ?? null));
                    $weg = !empty($r['gone']);
                    if ($r['ok']) {
                        $w['told'] = $preis;
                        $stat['sent']++;
                    }
                }
                // Während der Abfrage gelöscht: nicht wieder anlegen.
                if ($weg) {
                    @unlink($datei);
                } elseif (is_file($datei)) {
                    $this->schreib($datei, $w);
                }
            }
        }
        flock($lock, LOCK_UN);
        fclose($lock);
        return $stat;
    }

    private function schreib(string $datei, array $w): void
    {
        file_put_contents($datei, json_encode($w, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), LOCK_EX);
    }
}
