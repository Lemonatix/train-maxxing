<?php
/**
 * Gemerkte Reisen über mehrere Geräte - ohne Konto.
 *
 * WIE: Ein Gerät erzeugt einen zufälligen Sync-Code und gibt ihn an die
 * anderen weiter. Aus dem Code leitet der BROWSER zwei Dinge ab: eine
 * Kennung (die einzige, die hierher kommt) und einen Schlüssel, mit dem er
 * die Reisen verschlüsselt, bevor er sie schickt (sync.js). Der Server sieht
 * also nur "Block X, Version 7, so und so groß" - weder Code noch Reisen.
 *
 * GLEICHZEITIG SCHREIBEN: Jeder Block trägt eine Versionsnummer. Wer
 * schreibt, nennt die Version, auf der seine Änderung beruht; ist sie
 * inzwischen veraltet, bekommt er den aktuellen Block zurück, führt
 * zusammen und schreibt erneut. Ohne das gewänne das langsamere Gerät, und
 * eine eben gemerkte Reise verschwände wieder.
 *
 * AUFRÄUMEN: Ein Block, den ein halbes Jahr niemand angefasst hat, gehört zu
 * keinem Gerät mehr. Die Reisen darin wären ohnehin längst vergangen.
 */
final class TripSync
{
    /** 40 Reisen mit Halten, verschlüsselt und in Base64: selten über 300 kB. */
    public const MAX_BYTES = 700000;
    public const MAX_AGE = 180 * 86400;
    /** Höchstens so viele Blöcke - der Cache-Ordner ist kein Datengrab. */
    public const MAX_BLOCKS = 5000;

    private string $dir;

    public function __construct(string $cacheDir)
    {
        $this->dir = rtrim($cacheDir, '/') . '/sync';
    }

    public function isAvailable(): bool
    {
        return (is_dir($this->dir) || @mkdir($this->dir, 0775, true)) && is_writable($this->dir);
    }

    /** Die Kennung ist ein SHA-256 aus dem Browser, hexadezimal. */
    public static function validId(string $id): bool
    {
        return (bool) preg_match('/^[0-9a-f]{64}$/', $id);
    }

    private function file(string $id): string
    {
        return $this->dir . '/' . $id . '.json';
    }

    /** @return array{rev:int, data:?string} */
    public function get(string $id): array
    {
        $raw = @file_get_contents($this->file($id));
        $v = $raw === false ? null : json_decode($raw, true);
        if (!is_array($v)) {
            return ['rev' => 0, 'data' => null];
        }
        return ['rev' => (int) ($v['rev'] ?? 0), 'data' => is_string($v['data'] ?? null) ? $v['data'] : null];
    }

    /**
     * Schreiben, wenn `$base` noch die aktuelle Version ist.
     *
     * @return array{ok:bool, rev:int, data:?string}  bei ok=false der aktuelle Stand
     */
    public function put(string $id, int $base, string $data): array
    {
        $path = $this->file($id);
        if (!is_file($path) && $this->count() >= self::MAX_BLOCKS) {
            $this->gc();
            if ($this->count() >= self::MAX_BLOCKS) {
                throw new RuntimeException('voll');
            }
        }
        // Sperre über eine eigene Datei: Lesen, Vergleichen und Schreiben
        // müssen eins sein, sonst schreiben zwei Geräte beide auf Version 7.
        $lock = fopen($path . '.lock', 'c');
        if ($lock === false || !flock($lock, LOCK_EX)) {
            throw new RuntimeException('Sperre');
        }
        try {
            $aktuell = $this->get($id);
            if ($aktuell['rev'] !== $base) {
                return ['ok' => false] + $aktuell;
            }
            $neu = ['rev' => $base + 1, 'data' => $data, 'updated' => time()];
            $tmp = $path . '.' . bin2hex(random_bytes(4)) . '.tmp';
            if (@file_put_contents($tmp, json_encode($neu)) === false || !@rename($tmp, $path)) {
                @unlink($tmp);
                throw new RuntimeException('Schreiben');
            }
            return ['ok' => true, 'rev' => $base + 1, 'data' => null];
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    /** Geräte je Code: so viele höchstens, so lange gemerkt. */
    public const MAX_DEVICES = 12;
    public const DEVICE_AGE = 90 * 86400;

    /** Gerätekennung: zufällig im Browser erzeugt, 16 Hex-Zeichen. */
    public static function validDevice(string $dev): bool
    {
        return (bool) preg_match('/^[0-9a-f]{16}$/', $dev);
    }

    /**
     * WELCHE GERÄTE den Code nutzen, für die Einstellungen. Der Name kommt
     * verschlüsselt (mit dem Schlüssel des Codes) - der Server sieht nur
     * eine Zufallskennung und wann sie zuletzt da war.
     *
     * @param ?string $dev    dieses Gerät eintragen (null: nur lesen)
     * @param ?string $name   verschlüsselter Name, base64url
     * @param ?string $forget dieses Gerät austragen
     * @return list<array{id:string, seen:int, name:?string}>
     */
    public function devices(string $id, ?string $dev = null, ?string $name = null, ?string $forget = null, ?int $now = null): array
    {
        $now ??= time();
        $path = $this->dir . '/' . $id . '.dev';
        $liste = json_decode((string) @file_get_contents($path), true);
        $liste = is_array($liste) ? $liste : [];
        $vorher = $liste;
        if ($forget !== null) {
            unset($liste[$forget]);
        }
        if ($dev !== null) {
            $alt = $liste[$dev] ?? [];
            // Nur einmal pro Viertelstunde schreiben, nicht bei jedem Abgleich.
            if ($now - (int) ($alt['seen'] ?? 0) > 900 || ($name !== null && $name !== ($alt['name'] ?? null))) {
                $liste[$dev] = ['seen' => $now, 'name' => $name ?? ($alt['name'] ?? null)];
            }
        }
        $liste = array_filter($liste, static fn($d) => is_array($d) && $now - (int) ($d['seen'] ?? 0) < self::DEVICE_AGE);
        uasort($liste, static fn($a, $b) => $b['seen'] <=> $a['seen']);
        $liste = array_slice($liste, 0, self::MAX_DEVICES, true);
        if ($liste !== $vorher && is_file($this->file($id))) {
            @file_put_contents($path, json_encode($liste), LOCK_EX);
        }
        $out = [];
        foreach ($liste as $k => $d) {
            $out[] = ['id' => (string) $k, 'seen' => (int) $d['seen'], 'name' => is_string($d['name'] ?? null) ? $d['name'] : null];
        }
        return $out;
    }

    public function count(): int
    {
        return count(glob($this->dir . '/*.json') ?: []);
    }

    /** Lange nicht angefasste Blöcke wegräumen. */
    public function gc(): void
    {
        $grenze = time() - self::MAX_AGE;
        foreach (glob($this->dir . '/*.json') ?: [] as $f) {
            if (@filemtime($f) < $grenze) {
                @unlink($f);
                @unlink($f . '.lock');
                @unlink(substr($f, 0, -5) . '.dev');
            }
        }
    }
}
