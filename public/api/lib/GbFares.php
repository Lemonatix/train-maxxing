<?php
/**
 * Britische Fahrpreise zwischen zwei Bahnhöfen, aus dem Auszug, den
 * bin/import_gb_fares.php aus dem Tarifdatensatz der Rail Delivery Group
 * baut (Rail Data Marketplace, "Fares - Full Refresh - Weekly"; Weitergabe
 * nur ohne Gewinnabsicht).
 *
 * Ein Bahnhof gehört zu mehreren Tarifpunkten: zu sich selbst, zu Gruppen
 * (London Kings Cross zu "London Terminals") und zu Clustern. Gefragt
 * werden alle Paare; je Fahrkarte gilt der günstigste Preis. Schreibt er
 * eine Route vor ("Not via London"), steht der günstigste über "Any
 * Permitted" daneben, wenn es einen gibt.
 *
 * Nur Fahrkarten vom Automaten: Anytime, Off-Peak, Super Off-Peak. Ob ein
 * Zug als Off-Peak gilt, prüft die App nicht (die Zeitregeln je Strecke
 * sind verwinkelt); Advance-Preise und Railcards fehlen.
 */
final class GbFares
{
    private string $dir;
    private ?array $stations = null;
    private ?array $meta = null;

    public function __construct(?string $dir = null)
    {
        $this->dir = $dir ?? __DIR__ . '/../data/gb_fares';
    }

    public function isAvailable(): bool
    {
        return is_file($this->dir . '/_stations.json') && is_file($this->dir . '/_meta.json');
    }

    /** Stand der Daten (ISO-Zeit des Imports) oder null. */
    public function generated(): ?string
    {
        return $this->meta()['generated'] ?? null;
    }

    /**
     * Die Preise von $from nach $to (CRS-Codes), günstigste zuerst je Art.
     *
     * @return list<array{name:string,class:int,return:bool,amount:float,currency:string,route:?string,anyPermitted:?float}>
     */
    public function prices(string $from, string $to): array
    {
        $st = $this->stations();
        $von = $st[$from] ?? null;
        $bis = array_flip($st[$to] ?? []);
        if ($von === null || $bis === [] || $from === $to) {
            return [];
        }
        $best = [];   // Fahrkarte => [Pence, Route, AnyPermitted]
        foreach ($von as $code) {
            $datei = $this->dir . '/' . preg_replace('/[^A-Z0-9]/', '', (string) $code) . '.json';
            if (!is_file($datei)) {
                continue;
            }
            $ziele = json_decode((string) file_get_contents($datei), true);
            if (!is_array($ziele)) {
                continue;
            }
            foreach (array_intersect_key($ziele, $bis) as $zeilen) {
                foreach ($zeilen as $z) {
                    [$k, $pence] = $z;
                    $route = $z[2] ?? null;
                    $any = $route === null ? $pence : ($z[3] ?? null);
                    $alt = $best[$k] ?? null;
                    if ($alt === null || $pence < $alt[0]) {
                        $best[$k] = [$pence, $route, $alt[2] ?? null];
                    }
                    if ($any !== null && ($best[$k][2] === null || $any < $best[$k][2])) {
                        $best[$k][2] = $any;
                    }
                }
            }
        }
        $meta = $this->meta();
        $out = [];
        foreach ($best as $k => [$pence, $route, $any]) {
            $t = $meta['tickets'][$k] ?? null;
            if ($t === null) {
                continue;
            }
            $out[] = [
                'name' => $t['name'], 'class' => (int) $t['class'], 'return' => (bool) $t['return'],
                'amount' => $pence / 100, 'currency' => 'GBP',
                'route' => $route === null ? null : ($meta['routes'][$route] ?? $route),
                'anyPermitted' => $route !== null && $any !== null && $any !== $pence ? $any / 100 : null,
            ];
        }
        // Einfach vor hin und zurück, darin nach Preis.
        usort($out, fn($a, $b) => [$a['return'], $a['class'], $a['amount']] <=> [$b['return'], $b['class'], $b['amount']]);
        return $out;
    }

    private function stations(): array
    {
        return $this->stations ??= (json_decode((string) @file_get_contents($this->dir . '/_stations.json'), true) ?: []);
    }

    private function meta(): array
    {
        return $this->meta ??= (json_decode((string) @file_get_contents($this->dir . '/_meta.json'), true) ?: []);
    }
}
