<?php
/**
 * Grobe Streckenlinien genau machen - mit den Gleisen aus OpenStreetMap.
 *
 * WOZU: Die ÖBB-Auskunft liefert den Verlauf fast immer mit einem Punkt je
 * Kilometer, auf wenige Meter genau. Bei einzelnen Strecken aber kaum:
 * Ulm - Friedrichshafen kommt mit 18 Punkten auf 102 km, einmal 25 km am
 * Stück geradeaus. Die Karte zeigte dort Ecken quer über Felder.
 *
 * ES WIRD NICHTS GERATEN: Die wenigen Punkte liegen genau auf dem Gleis
 * (nachgemessen: 0 bis 2 m). Gesucht ist nur der Weg entlang der Schienen
 * von einem zum nächsten. Findet sich keiner oder ist er auffällig lang,
 * bleibt für dieses Stück die Gerade.
 *
 * FAIRER UMGANG mit Overpass: alle Lücken in einer Abfrage, nur ein schmaler
 * Streifen um jede, und jedes Stück 30 Tage gemerkt.
 *
 * Daten: © OpenStreetMap-Mitwirkende, ODbL.
 */
final class TrackLine
{
    /** Kürzere Lücken fallen auf der Karte nicht auf. */
    private const MIN_GAP_M = 1200.0;
    /** So weit darf ein Punkt neben dem Gleis liegen. */
    private const SNAP_M = 60.0;
    /** Länger als die Luftlinie mal so viel: das ist ein Umweg, nicht die Strecke. */
    private const MAX_DETOUR = 1.6;
    /** Abweichung beim Ausdünnen in Metern. */
    private const TOLERANCE_M = 6.0;
    private const TTL = 30 * 86400;

    private Overpass $overpass;
    private Cache $cache;

    public function __construct(Overpass $overpass, Cache $cache)
    {
        $this->overpass = $overpass;
        $this->cache = $cache;
    }

    /**
     * @param array<int,array{0:float,1:float}> $line grobe Linie, [Breite, Länge]
     * @return array{line:array<int,array{0:float,1:float}>,found:int,open:int}
     *         found: genaue Stücke, open: Lücken ohne Antwort von Overpass
     */
    public function refine(array $line): array
    {
        $teile = [];
        $offen = [];
        for ($i = 1, $n = count($line); $i < $n; $i++) {
            if (Walks::distance($line[$i - 1][0], $line[$i - 1][1], $line[$i][0], $line[$i][1]) < self::MIN_GAP_M) {
                continue;
            }
            $da = $this->cache->get(self::key($line[$i - 1], $line[$i]), self::TTL);
            if (is_array($da)) {
                $teile[$i] = $da;
            } else {
                $offen[$i] = [$line[$i - 1], $line[$i]];
            }
        }
        $ohne = 0;
        if ($offen !== []) {
            $json = $this->overpass->query(self::query($offen));
            if ($json === null) {
                $ohne = count($offen);
            } else {
                $netz = self::graph($json['elements'] ?? []);
                foreach ($offen as $i => [$a, $b]) {
                    // Auch "kein Weg" merken: morgen liegen dort keine anderen Gleise.
                    $teile[$i] = self::path($netz, $a, $b) ?? [];
                    $this->cache->set(self::key($a, $b), $teile[$i]);
                }
            }
        }
        $out = [$line[0]];
        $gefunden = 0;
        for ($i = 1; $i < $n; $i++) {
            if (($teile[$i] ?? []) !== []) {
                $gefunden++;
                array_push($out, ...$teile[$i]);
            }
            $out[] = $line[$i];
        }
        return ['line' => $out, 'found' => $gefunden, 'open' => $ohne];
    }

    private static function key(array $a, array $b): string
    {
        return sprintf('gleisweg2:%.5f,%.5f-%.5f,%.5f', $a[0], $a[1], $b[0], $b[1]);
    }

    /** @param array<int,array{0:array,1:array}> $luecken */
    public static function query(array $luecken): string
    {
        $q = '[out:json][timeout:25];(';
        foreach ($luecken as [$a, $b]) {
            // Je länger die Lücke, desto weiter kann die Strecke ausholen:
            // Heilbronn - Bietigheim (22 km) folgt dem Neckar und liegt bei
            // Lauffen 2,7 km neben der Geraden.
            $m = Walks::distance($a[0], $a[1], $b[0], $b[1]);
            $q .= sprintf('way["railway"="rail"]["service"!~"yard|spur|siding"](around:%d,%.5f,%.5f,%.5f,%.5f);',
                (int) max(500, min(5000, $m * 0.2)), $a[0], $a[1], $b[0], $b[1]);
        }
        return $q . ');out skel geom qt;';
    }

    /**
     * Die Gleise als Netz: Punkte nach ihrer OSM-Kennung, Kanten mit Länge.
     *
     * @return array{p:array<int,array{0:float,1:float}>,k:array<int,array<int,float>>}
     */
    public static function graph(array $elements): array
    {
        $p = [];
        $k = [];
        foreach ($elements as $e) {
            $ids = $e['nodes'] ?? [];
            $geo = $e['geometry'] ?? [];
            if (count($ids) !== count($geo)) {
                continue;
            }
            foreach ($ids as $i => $id) {
                $p[$id] = [(float) $geo[$i]['lat'], (float) $geo[$i]['lon']];
                if ($i > 0) {
                    $v = $ids[$i - 1];
                    $k[$v][$id] = $k[$id][$v] = Walks::distance($p[$v][0], $p[$v][1], $p[$id][0], $p[$id][1]);
                }
            }
        }
        return ['p' => $p, 'k' => $k];
    }

    /**
     * Der kürzeste Weg auf den Gleisen, ohne Anfang und Ende. null: keiner.
     *
     * @return ?array<int,array{0:float,1:float}>
     */
    public static function path(array $netz, array $von, array $nach): ?array
    {
        [$start, $aufA] = self::anschluesse($netz, $von);
        [$ziel, $aufB]  = self::anschluesse($netz, $nach);
        // Beide auf demselben geraden Gleisstück: dann ist die Gerade richtig.
        if ($start === [] || $ziel === [] || array_intersect_key($aufA, $aufB) !== []) {
            return null;
        }
        $luft = Walks::distance($von[0], $von[1], $nach[0], $nach[1]);
        $grenze = $luft * self::MAX_DETOUR;
        $weit = $start;
        $vor = [];
        $fertig = [];
        $best = $grenze;
        $ende = null;
        $q = new SplPriorityQueue();
        foreach ($start as $id => $m) {
            $q->insert($id, -$m);
        }
        while (!$q->isEmpty()) {
            $id = $q->extract();
            if (isset($fertig[$id])) {
                continue;
            }
            $fertig[$id] = true;
            $m = $weit[$id];
            if ($m >= $best) {
                break;
            }
            if (isset($ziel[$id]) && $m + $ziel[$id] < $best) {
                $best = $m + $ziel[$id];
                $ende = $id;
            }
            foreach ($netz['k'][$id] ?? [] as $w => $l) {
                if (!isset($fertig[$w]) && $m + $l < ($weit[$w] ?? $grenze)) {
                    $weit[$w] = $m + $l;
                    $vor[$w] = $id;
                    $q->insert($w, -$weit[$w]);
                }
            }
        }
        if ($ende === null) {
            return null;
        }
        $weg = [];
        for ($id = $ende; $id !== null; $id = $vor[$id] ?? null) {
            $weg[] = array_map(static fn(float $x) => round($x, 5), $netz['p'][$id]);
        }
        return array_slice(self::thin([$von, ...array_reverse($weg), $nach]), 1, -1);
    }

    /**
     * Wo ein Punkt aufs Netz kommt: beide Enden jeder Kante dicht daneben,
     * mit dem Weg dorthin. Mehrere, weil die Gleise einer Strecke
     * nebeneinander liegen und nicht überall verbunden sind.
     *
     * @return array{0:array<int,float>,1:array<string,true>} Kennung => Meter, und die Kanten selbst
     */
    private static function anschluesse(array $netz, array $q): array
    {
        $kx = 111_200 * cos(deg2rad($q[0]));
        $out = [];
        $kanten = [];
        foreach ($netz['k'] as $a => $nachbarn) {
            $ax = ($netz['p'][$a][1] - $q[1]) * $kx;
            $ay = ($netz['p'][$a][0] - $q[0]) * 111_200;
            foreach ($nachbarn as $b => $l) {
                if ($b < $a || max(abs($ax), abs($ay)) > $l + self::SNAP_M) {
                    continue;
                }
                $dx = ($netz['p'][$b][1] - $q[1]) * $kx - $ax;
                $dy = ($netz['p'][$b][0] - $q[0]) * 111_200 - $ay;
                $l2 = $dx * $dx + $dy * $dy;
                $t = $l2 > 0 ? max(0.0, min(1.0, -($ax * $dx + $ay * $dy) / $l2)) : 0.0;
                $ab = hypot($ax + $t * $dx, $ay + $t * $dy);
                if ($ab <= self::SNAP_M) {
                    // Der Abstand zählt doppelt: das nächste Gleis gewinnt, wo es weitergeht.
                    $out[$a] = min($out[$a] ?? INF, $t * $l + 2 * $ab);
                    $out[$b] = min($out[$b] ?? INF, (1 - $t) * $l + 2 * $ab);
                    $kanten["$a-$b"] = true;
                }
            }
        }
        return [$out, $kanten];
    }

    /** Punkte weglassen, die keine Kurve machen (Douglas-Peucker). */
    public static function thin(array $g): array
    {
        $kx = 111_200 * cos(deg2rad($g[0][0]));
        $xy = array_map(static fn(array $p) => [$p[1] * $kx, $p[0] * 111_200], $g);
        $halt = [0 => true, count($g) - 1 => true];
        $stapel = [[0, count($g) - 1]];
        while ($stapel !== []) {
            [$a, $b] = array_pop($stapel);
            [$ax, $ay] = $xy[$a];
            [$dx, $dy] = [$xy[$b][0] - $ax, $xy[$b][1] - $ay];
            $l = hypot($dx, $dy);
            $weit = self::TOLERANCE_M;
            $wo = null;
            for ($i = $a + 1; $i < $b; $i++) {
                [$px, $py] = [$xy[$i][0] - $ax, $xy[$i][1] - $ay];
                $d = $l > 1 ? abs($dx * $py - $dy * $px) / $l : hypot($px, $py);
                if ($d > $weit) {
                    [$weit, $wo] = [$d, $i];
                }
            }
            if ($wo !== null) {
                $halt[$wo] = true;
                $stapel[] = [$a, $wo];
                $stapel[] = [$wo, $b];
            }
        }
        ksort($halt);
        return array_values(array_intersect_key($g, $halt));
    }
}
