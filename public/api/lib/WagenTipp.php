<?php
/**
 * WAGEN-TIPP: In welchem Wagen steht man beim Aussteigen direkt an der Treppe?
 *
 * DREI DINGE KOMMEN ZUSAMMEN:
 *   1. Die Reihung am AUSSTIEG (CoachSequence): jeder Wagen in Metern ab dem
 *      Anfang des Bahnsteigs. Die DB nennt sie schon Stunden vorher, auch für
 *      Bahnhöfe, die der Zug erst noch erreicht.
 *   2. Die Abgänge des Bahnsteigs in Metern (data/exits/<EVA>.json, aus
 *      OpenStreetMap, bin/build_platform_exits.py).
 *   3. An welchem Ende die DB zu zählen beginnt (data/platform_meters.json,
 *      bin/build_platform_meters.py) - die DB sagt es nicht.
 *
 * WAS ER SAGT: mit gezeichnetem Umstiegsweg den Wagen an DER Treppe, die man
 * nehmen muss; sonst zu jedem Abgang den nächsten Wagen. Fehlt eins der drei,
 * gibt es keinen Tipp - ein falscher Wagen kostet mehr, als ein richtiger
 * bringt.
 *
 * GENAU ODER UNGEFÄHR: Mit Abschnittsschildern oder Prellbock ist die Lage auf
 * wenige Meter bekannt. Sonst wird die Mitte des Bahnsteigs auf die Mitte der
 * DB-Angabe gelegt, das kann um einen Wagen danebenliegen (`exact` = false).
 */
final class WagenTipp
{
    /** Weiter als so vom Bahnsteigende entfernt gehört ein Weg nicht zu diesem Gleis. */
    private const MAX_NEBEN_M = 45;
    /** Unterscheiden sich Karte und DB in der Länge stärker, passen sie nicht zusammen. */
    private const MAX_LAENGE = 0.20;
    /** So weit vor dem Prellbock hält ein Zug (nachgemessen, siehe leavesFromMeterZero()). */
    private const PRELLBOCK_M = 20.0;

    /** Das Gleis aus data/exits, oder null. "7 A-C" und "Fern 6" gelten als 7 und 6. */
    public static function platform(string $dir, string $eva, string $gleis): ?array
    {
        $alle = self::station($dir, $eva);
        $g = self::track($gleis);
        return $g === '' ? null : ($alle[$gleis] ?? $alle[$g] ?? null);
    }

    /** @return array<string,array> */
    public static function station(string $dir, string $eva): array
    {
        if (preg_match('/^\d{7}$/', $eva) !== 1) {
            return [];
        }
        $d = json_decode((string) @file_get_contents("$dir/exits/$eva.json"), true);
        return is_array($d) ? $d : [];
    }

    public static function track(string $gleis): string
    {
        return preg_match('/\d+/', $gleis, $m) === 1 ? $m[0] : '';
    }

    /**
     * Wie die DB-Meter auf dem Bahnsteig liegen: Lage = v + r * Meter.
     *
     * @param list<array{name:string,start:float,end:float}> $sektoren
     * @return ?array{r:int, v:float, exact:bool}
     */
    public static function meter(string $dir, string $eva, string $gleis, array $bahnsteig, float $laengeDb, array $sektoren = []): ?array
    {
        static $alle = null;
        $alle ??= json_decode((string) @file_get_contents("$dir/platform_meters.json"), true) ?: [];
        $e = $alle[$eva][self::track($gleis)] ?? null;
        if (is_array($e) && isset($e[1])) {
            return ['r' => (int) $e[0], 'v' => (float) $e[1], 'exact' => !isset($e[2])];
        }
        return self::fromSigns($bahnsteig['s'] ?? [], $sektoren)
            ?? (is_array($e) ? self::centred((int) $e[0], $bahnsteig, $laengeDb) : null);
    }

    /**
     * Aus den Abschnittsschildern der Karte: beide Leserichtungen probieren,
     * die passendere nehmen. Dieselbe Rechnung wie aus_schildern() in
     * bin/build_platform_meters.py - in der Schweiz ist es der einzige Weg,
     * dort nennt der Dienst nur Abschnitte und keine Meter.
     */
    public static function fromSigns(array $schilder, array $sektoren): ?array
    {
        $s = array_column($schilder, 1, 0);
        $paare = [];
        foreach ($sektoren as $q) {
            if (isset($s[$q['name']])) {
                $paare[] = [($q['start'] + $q['end']) / 2, (float) $s[$q['name']]];
            }
        }
        if (count($paare) < 2 || max(array_column($paare, 0)) - min(array_column($paare, 0)) < 90) {
            return null;
        }
        $best = null;
        foreach ([1, -1] as $r) {
            $v = array_sum(array_map(static fn($p) => $p[1] - $r * $p[0], $paare)) / count($paare);
            $rest = sqrt(array_sum(array_map(static fn($p) => ($p[1] - $r * $p[0] - $v) ** 2, $paare)) / count($paare));
            if ($best === null || $rest < $best[2]) {
                $best = [$r, $v, $rest];
            }
        }
        return $best[2] <= 25 ? ['r' => $best[0], 'v' => $best[1], 'exact' => $best[2] <= 12] : null;
    }

    /**
     * Fährt der Zug an diesem Bahnsteig Richtung Ende b (+1) oder a (-1)?
     * Am Kopfgleis steht es fest, sonst entscheidet die Himmelsrichtung zum
     * Nachbarhalt. Liegt der quer zum Bahnsteig, gibt es keine Antwort.
     *
     * @param bool $raus true: Abfahrt zu $dort, false: Ankunft von $dort
     */
    public static function heading(array $bahnsteig, array $dort, bool $raus): ?int
    {
        $k = $bahnsteig['k'] ?? null;
        if ($k !== null) {
            return ($k === 'a') === $raus ? 1 : -1;
        }
        [$a, $b] = [$bahnsteig['a'], $bahnsteig['b']];
        $c = cos(deg2rad((float) $a[0]));
        [$ux, $uy] = [($b[1] - $a[1]) * $c, $b[0] - $a[0]];
        [$x, $y] = [($dort[1] - $a[1]) * $c, $dort[0] - $a[0]];
        $n = hypot($ux, $uy) * hypot($x, $y);
        $cos = $n > 0 ? ($ux * $x + $uy * $y) / $n : 0.0;
        return abs($cos) < 0.5 ? null : ($cos > 0 ? 1 : -1) * ($raus ? 1 : -1);
    }

    /** Nur die Richtung bekannt: Mitte auf Mitte. */
    public static function centred(int $r, array $bahnsteig, float $laengeDb): ?array
    {
        $m = (float) $bahnsteig['m'];
        if ($laengeDb <= 0 || abs($m - $laengeDb) > self::MAX_LAENGE * max($m, $laengeDb)) {
            return null;
        }
        return ['r' => $r, 'v' => $m / 2 - $r * $laengeDb / 2, 'exact' => false];
    }

    /** Ein Punkt der Karte als Meter ab Ende a, oder null, wenn er nicht am Bahnsteig liegt. */
    public static function project(array $bahnsteig, float $lat, float $lon): ?float
    {
        [$a, $b] = [$bahnsteig['a'], $bahnsteig['b']];
        $kx = 111320 * cos(deg2rad((float) $a[0]));
        [$bx, $by] = [($b[1] - $a[1]) * $kx, ($b[0] - $a[0]) * 111320];
        [$px, $py] = [($lon - $a[1]) * $kx, ($lat - $a[0]) * 111320];
        $l = hypot($bx, $by);
        if ($l < 1) {
            return null;
        }
        $s = ($px * $bx + $py * $by) / $l;
        $quer = abs($px * $by - $py * $bx) / $l;
        return $quer > self::MAX_NEBEN_M || $s < -self::MAX_NEBEN_M || $s > $l + self::MAX_NEBEN_M ? null : max(0.0, min($l, $s));
    }

    /**
     * Der Wagen, der einem Punkt am nächsten hält.
     *
     * @param list<array> $wagen wie CoachSequence::mapSequence()['vehicles']
     * @param int $klasse 1 oder 2
     * @return ?array{n:string, sector:string, m:int, group:int, place:int, of:int}
     *         m: Meter vom Wagen bis zum Punkt (0: er hält genau dort)
     */
    public static function carAt(array $wagen, float $dbMeter, int $klasse): ?array
    {
        $best = null;
        $sitz = array_values(array_filter($wagen, static fn($v) => empty($v['loco'])));
        usort($sitz, static fn($x, $y) => $x['start'] <=> $y['start']);
        foreach ($sitz as $i => $v) {
            // Niederlande: welcher Wagen welche Klasse hat, sagt der Dienst nicht.
            if (!empty($v['closed']) || (empty($v['classUnknown']) && empty($v[$klasse === 1 ? 'first' : 'second']))) {
                continue;
            }
            $weg = max(0.0, $v['start'] - $dbMeter, $dbMeter - $v['end']);
            // Gleich nah: der Wagen, dessen Mitte näher liegt.
            $mitte = abs(($v['start'] + $v['end']) / 2 - $dbMeter);
            if ($best === null || $weg < $best[0] - 0.5 || (abs($weg - $best[0]) <= 0.5 && $mitte < $best[1])) {
                $best = [$weg, $mitte, $v, $i];
            }
        }
        if ($best === null) {
            return null;
        }
        [$weg, , $v, $i] = $best;
        return ['n' => (string) ($v['n'] ?? ''), 'sector' => (string) ($v['sector'] ?? ''), 'm' => (int) round($weg),
            'group' => (int) ($v['group'] ?? 0), 'place' => $i + 1, 'of' => count($sitz)];
    }

    /**
     * Die Reihung am ENDBAHNHOF des Zuges: dafür gibt die DB keine heraus.
     * Die Wagen bleiben aber in der Reihenfolge des Halts davor. Am Prellbock
     * steht der Zug 20 m davor, sonst wird er in die Mitte gelegt.
     *
     * @param list<array> $wagen  Reihung am Halt davor
     * @param bool $vorneOben     zeigt der höchste Meter dort in Fahrtrichtung?
     * @return array{vehicles:list<array>, exact:bool}
     */
    public static function atTerminus(array $wagen, bool $vorneOben, array $bahnsteig, bool $fahrtNachB): array
    {
        $lo = min(array_column($wagen, 'start'));
        $hi = max(array_column($wagen, 'end'));
        $lang = $hi - $lo;
        $m = (float) $bahnsteig['m'];
        $kopf = $bahnsteig['k'] ?? null;
        // Lage der Zugspitze ab Ende a.
        if ($kopf !== null) {
            $fahrtNachB = $kopf === 'b';
            $spitze = $kopf === 'b' ? $m - self::PRELLBOCK_M : self::PRELLBOCK_M;
        } else {
            $spitze = $fahrtNachB ? ($m + $lang) / 2 : ($m - $lang) / 2;
        }
        $out = [];
        foreach ($wagen as $v) {
            $von = $vorneOben ? $hi - $v['end'] : $v['start'] - $lo;     // Abstand zur Spitze
            $bis = $vorneOben ? $hi - $v['start'] : $v['end'] - $lo;
            [$p, $q] = $fahrtNachB ? [$spitze - $bis, $spitze - $von] : [$spitze + $von, $spitze + $bis];
            // Der Abschnitt gehört zum Halt davor und gilt hier nicht.
            $out[] = ['start' => $p, 'end' => $q, 'sector' => ''] + $v;
        }
        return ['vehicles' => $out, 'exact' => $kopf !== null];
    }

    /**
     * Der Tipp: Wagen an der Treppe des Umstiegswegs ($ziel) oder an jedem
     * Abgang.
     *
     * @param array{r:int, v:float, exact:bool} $meter
     * @param ?float $ziel  Lage der Treppe ab Ende a
     * @param ?string $front 'low'|'high': an welchem Ende die Zugspitze steht.
     *        Nur nötig, wo Wagen keine Nummern haben - `place` zählt dann von vorn.
     * @return ?array{exact:bool, target:?array, exits:list<array>}
     */
    public static function tip(array $wagen, array $bahnsteig, array $meter, ?float $ziel, int $klasse, ?string $front = null): ?array
    {
        if ($wagen === []) {
            return null;
        }
        $db = static fn(float $s): float => ($s - $meter['v']) / $meter['r'];
        $treffer = $ziel === null ? null : self::carAt($wagen, $db($ziel), $klasse);
        if ($treffer !== null) {
            // Was ist dort? Der nächste Abgang in 25 m gibt ihm den Namen.
            $art = null;
            $nah = 25.0;
            foreach ($bahnsteig['x'] as [$s, $a]) {
                if (abs($s - $ziel) < $nah) {
                    [$nah, $art] = [abs($s - $ziel), $a];
                }
            }
            $treffer['kind'] = $art;
        }
        $exits = [];
        foreach ($bahnsteig['x'] as [$s, $a]) {
            $w = self::carAt($wagen, $db((float) $s), $klasse);
            // Weit neben dem Zug ist kein Tipp mehr.
            if ($w === null || $w['m'] > 60) {
                continue;
            }
            $k = $w['place'];
            if (isset($exits[$k])) {
                $exits[$k]['kinds'] = array_values(array_unique([...$exits[$k]['kinds'], $a]));
                $exits[$k]['m'] = min($exits[$k]['m'], $w['m']);
            } else {
                $exits[$k] = $w + ['kinds' => [$a]];
            }
        }
        ksort($exits);
        if ($front === 'high') {
            foreach ($exits as $k => $x) {
                $exits[$k]['place'] = $x['of'] + 1 - $x['place'];
            }
            if ($treffer !== null) {
                $treffer['place'] = $treffer['of'] + 1 - $treffer['place'];
            }
        }
        if ($treffer === null && $exits === []) {
            return null;
        }
        return ['exact' => $meter['exact'], 'target' => $treffer, 'exits' => array_values($exits), 'fromFront' => $front !== null];
    }
}
