<?php
/**
 * Was bin/delfi_import.py aus dem DELFI-Sollfahrplan gezogen hat.
 *
 * Zwei Dinge, beide als Ergänzung:
 *
 *   1. GEHZEIT VON GLEIS ZU GLEIS aus dem offiziellen Wegenetz der
 *      Bahnhöfe (GTFS pathways) - rund 4000 Bahnhöfe, Berlin fast
 *      vollständig, München Hbf, Frankfurt Hbf, Düsseldorf ... Gleis 12 ->
 *      26 in München: 264 s. Die Umstiegschance rechnete bisher pauschal
 *      mit zwei Minuten Weg.
 *
 *   2. DAS PLANMÄSSIGE GLEIS je Zugnummer und Halt, bis zum Ende der
 *      Fahrplanperiode - Rückfall nach dem DB-Archiv (DbDelayArchive::
 *      platforms), auch für Züge, die dort fehlen.
 *
 * Zuordnung über Koordinaten: DELFI nutzt IFOPT-Kennungen (de:09162:100),
 * die App EVA-Nummern. Der Bahnhof muss höchstens STATION_M entfernt sein,
 * der Halt eines Zuges höchstens STOP_M.
 *
 * Daten: DELFI e.V., CC BY 4.0. Fehlt der Ordner, tut die Klasse nichts.
 */
final class DelfiData
{
    public const BUCKETS = 64;
    private const STATION_M = 400;
    private const STOP_M = 350;

    /** @var array<string,array>|null */
    private static ?array $index = null;
    private static array $stations = [];
    private static array $buckets = [];

    public function __construct(private string $dir)
    {
    }

    public function isAvailable(): bool
    {
        return is_file($this->dir . '/walks/index.json');
    }

    /**
     * Gehzeit in Sekunden von Gleis $from zu Gleis $to am Bahnhof bei
     * ($lat, $lon), oder null, wenn das Wegenetz sie nicht kennt.
     *
     * @return ?array{seconds:int, station:string}
     */
    public function walk(float $lat, float $lon, string $from, string $to): ?array
    {
        $a = self::track($from);
        $b = self::track($to);
        if ($a === '' || $b === '' || $a === $b) {
            return null;
        }
        $key = $this->nearestStation($lat, $lon);
        if ($key === null) {
            return null;
        }
        $st = self::$stations[$key] ??= $this->readJson("walks/$key.json") ?? [];
        $s = $st['t'][$a][$b] ?? null;
        return is_int($s) ? ['seconds' => $s, 'station' => (string) ($st['name'] ?? '')] : null;
    }

    /** Das planmäßige Gleis eines Zuges an einem Halt, oder null. */
    public function platform(string $number, float $lat, float $lon): ?string
    {
        $nr = ltrim(trim($number), '0');
        if ($nr === '' || !ctype_digit($nr)) {
            return null;
        }
        $f = (int) $nr % self::BUCKETS;
        $fach = self::$buckets[$f] ??= $this->readJson("platforms/$f.json") ?? [];
        $best = null;
        $bestM = self::STOP_M;
        $kx = cos(deg2rad($lat));
        foreach ($fach[$nr] ?? [] as [$la, $lo, $gleis]) {
            $m = hypot(($la / 1e4 - $lat) * 111320, ($lo / 1e4 - $lon) * 111320 * $kx);
            if ($m < $bestM) {
                $bestM = $m;
                $best = (string) $gleis;
            }
        }
        return $best;
    }

    private function nearestStation(float $lat, float $lon): ?string
    {
        self::$index ??= $this->readJson('walks/index.json') ?? [];
        $best = null;
        $bestM = self::STATION_M;
        $kx = cos(deg2rad($lat));
        foreach (self::$index as $key => [$la, $lo]) {
            if (abs($la - $lat) > 0.01) {
                continue; // grob vorsortieren: 4000 Bahnhöfe, das meiste weit weg
            }
            $m = hypot(($la - $lat) * 111320, ($lo - $lon) * 111320 * $kx);
            if ($m < $bestM) {
                $bestM = $m;
                $best = (string) $key;
            }
        }
        return $best;
    }

    /** "12 A-C" -> "12", "Gl. 5" -> "5". */
    public static function track(string $t): string
    {
        return preg_match('/[0-9]+[a-zA-Z]?/', $t, $m) ? $m[0] : trim($t);
    }

    private function readJson(string $rel): ?array
    {
        $raw = @file_get_contents($this->dir . '/' . $rel);
        $j = $raw === false ? null : json_decode($raw, true);
        return is_array($j) ? $j : null;
    }

    /** Für Tests: zwischengespeicherte Dateien vergessen. */
    public static function reset(): void
    {
        self::$index = null;
        self::$stations = [];
        self::$buckets = [];
    }
}
