<?php
/**
 * Laufwege im Bahnhof aus einem VON HAND gezeichneten Wegenetz.
 *
 * WARUM VON HAND: Ein aus den OSM-Fußwegen gerechneter Weg war zu oft
 * falsch, ohne dass man es ihm ansah (README, "Kein Laufweg mehr"). Hier
 * ist jeder Abschnitt einzeln gezeichnet und von einem Menschen abgenommen
 * - Bahnsteigkopf zum Querbahnsteig, Querbahnsteig zur Rolltreppe in die
 * S-Bahn und so weiter. Ein Gleiswechsel setzt sich aus solchen Abschnitten
 * zusammen. Abgenommen werden muss deshalb nur das Netz, nicht jedes der
 * Hunderte Gleispaare: stimmt jeder Abschnitt, stimmt jeder Weg daraus.
 *
 * DATEI: api/data/walks/<EVA>.json
 *   nodes  {id: [lat, lon, ebene]}
 *   tracks {gleis: knoten}        wo man auf dem Bahnsteig steht und losgeht
 *   edges  [{a, b, via: [[lat, lon], …], kind, reviewed, note}]
 *          kind: walk | steps | escalator | elevator | board
 *          board: vom Gleis zu einem Anschluss des Bahnsteigs - kostet
 *          nichts und wird nicht gezeichnet, denn wo man am Bahnsteig
 *          steht, hängt am Wagen. Der Weg beginnt am Anschluss.
 *
 * AUSGELIEFERT wird ein Weg nur, wenn jeder seiner Abschnitte `reviewed`
 * ist - sonst bleibt es beim Plan mit den beiden Bahnsteigen. Die
 * Prüfansicht (bin/walks_review.html) fragt mit review=1 und sieht alles.
 */
final class StationWalks
{
    /**
     * So weit darf der gezeichnete Weg von den OSM-Abschnitten abweichen.
     * Die Bahnsteigköpfe hängen über kurze Stichwege am Querbahnsteig; der
     * kürzeste Weg nahm einen davon mit und schlug an einem fremden
     * Bahnsteigkopf einen Haken, den niemand läuft (München, 15 -> 11).
     */
    private const SMOOTH_M = 6.0;
    /** Gehgeschwindigkeit mit Gepäck im Gedränge, in m/s. */
    private const SPEED = 1.1;
    /** Zuschlag je Ebenenwechsel, in Sekunden: Warten am Aufzug, Treppe hoch. */
    private const LEVEL_CHANGE_S = ['steps' => 25, 'escalator' => 20, 'elevator' => 60, 'ramp' => 25];

    private array $data;
    /** Gleisrichtung und Bahnsteigseite je Gleis (exit_sides.json): [Grad, L|R|B]. */
    private array $seiten = [];
    /** Das andere Gleis am selben Bahnsteig (platforms/<EVA>.json), je Gleis. */
    private array $partner = [];
    /** Mittelpunkt des Bahnsteigs je Gleis, nur bei Bahnsteigen mit 1-2 Gleisen. */
    private array $mitte = [];

    private function __construct(array $data, array $seiten = [], array $partner = [], array $mitte = [])
    {
        $this->data = $data;
        $this->seiten = $seiten;
        $this->partner = $partner;
        $this->mitte = $mitte;
    }

    /**
     * Das Wegenetz eines Bahnhofs, oder null, wenn es keins gibt.
     *
     * Manche Bahnhöfe führt die DB unter mehreren Nummern: in München die
     * Flügelbahnhöfe als "München Hbf Gl.5-10" (8098262) und "Gl.27-36"
     * (8098261). Gleise und Wege sind dieselben - aliases.json verweist sie
     * auf das Netz unter 8000261.
     */
    public static function load(string $dir, string $eva): ?self
    {
        if (!preg_match('/^\d{6,7}$/', $eva)) {
            return null;
        }
        if (!is_file("$dir/$eva.json")) {
            $alias = json_decode((string) @file_get_contents("$dir/aliases.json"), true);
            $eva = is_array($alias) && preg_match('/^\d{7}$/', (string) ($alias[$eva] ?? '')) ? (string) $alias[$eva] : $eva;
        }
        $roh = @file_get_contents("$dir/$eva.json");
        $d = $roh === false ? null : json_decode($roh, true);
        if (!is_array($d) || !is_array($d['nodes'] ?? null) || !is_array($d['edges'] ?? null)) {
            return null;
        }
        // Für den Knick an der Bahnsteigmitte (elbow): in welcher Richtung
        // das Gleis liegt und welches Gleis gegenüber am Bahnsteig hält.
        $seiten = json_decode((string) @file_get_contents("$dir/../exit_sides.json"), true);
        $seiten = is_array($seiten[$eva] ?? null) ? $seiten[$eva] : [];
        $partner = [];
        $mitte = [];
        $bahnsteige = json_decode((string) @file_get_contents("$dir/../platforms/$eva.json"), true);
        foreach (($bahnsteige['platforms'] ?? []) as $b) {
            $g = array_values(array_map('strval', $b['tracks'] ?? []));
            if (count($g) === 2) {
                $partner[$g[0]] ??= $g[1];
                $partner[$g[1]] ??= $g[0];
            }
            // Bei mehr Gleisen ist es meist eine zusammengefasste Fläche
            // über mehrere Bahnsteige - ihr Mittelpunkt läge auf Schienen.
            if (count($g) >= 1 && count($g) <= 2 && isset($b['lat'], $b['lon'])) {
                foreach ($g as $gl) {
                    $mitte[$gl] ??= [(float) $b['lat'], (float) $b['lon']];
                }
            }
        }
        return new self($d, $seiten, $partner, $mitte);
    }

    /**
     * Der Weg von einem Gleis zum anderen.
     *
     * @param bool $review auch Wege mit nicht abgenommenen Abschnitten
     * @return ?array{points: array, meters: int, minutes: int, changes: array, reviewed: bool}
     */
    /**
     * Der Grundriss der Ebenen, über die ein Weg führt: alle Fußwege des
     * Wegenetzes auf diesen Ebenen, rund um den Weg. Der Plan zeigt sonst
     * nur die Gleise und den Weg selbst - wechselt man in Zürich von Gleis
     * 33 (Ebene −4) auf die Ebene E, sah man von der Ebene nichts. Jetzt
     * liegt ihr Wegenetz hell darunter.
     *
     * @param list<array{0:float,1:float,2:float|int}> $punkte Punkte des Weges [lat, lon, Ebene]
     * @return array<string, list<list<array{0:float,1:float}>>> Ebene => Linienzüge
     */
    public function levelPlan(array $punkte, float $rand = 0.0012): array
    {
        if ($punkte === []) {
            return [];
        }
        $ebenen = [];
        $lat = [];
        $lon = [];
        foreach ($punkte as $p) {
            $ebenen[(string) (int) round((float) ($p[2] ?? 0))] = true;
            $lat[] = (float) $p[0];
            $lon[] = (float) $p[1];
        }
        // Auch die Ebenen dazwischen: mit ▲ ▼ kommt man an ihnen vorbei.
        $stufen = array_map('intval', array_keys($ebenen));
        for ($lv = min($stufen); $lv <= max($stufen); $lv++) {
            $ebenen[(string) $lv] = true;
        }
        [$s, $n, $w, $o] = [min($lat) - $rand, max($lat) + $rand, min($lon) - $rand * 1.5, max($lon) + $rand * 1.5];
        $drin = static fn(array $q): bool => $q[0] >= $s && $q[0] <= $n && $q[1] >= $w && $q[1] <= $o;
        $knoten = $this->data['nodes'] ?? [];
        $out = [];
        foreach ($this->data['edges'] ?? [] as $e) {
            if (($e['kind'] ?? 'walk') !== 'walk') {
                continue;
            }
            $a = $knoten[$e['a']] ?? null;
            $b = $knoten[$e['b']] ?? null;
            if ($a === null || $b === null || (int) round($a[2]) !== (int) round($b[2])) {
                continue;
            }
            $lv = (string) (int) round($a[2]);
            if (!isset($ebenen[$lv]) || (!$drin($a) && !$drin($b))) {
                continue;
            }
            $zug = [[round($a[0], 5), round($a[1], 5)]];
            foreach ($e['via'] ?? [] as $v) {
                $zug[] = [round((float) $v[0], 5), round((float) $v[1], 5)];
            }
            $zug[] = [round($b[0], 5), round($b[1], 5)];
            $out[$lv][] = $zug;
        }
        return $out;
    }

    public function route(string $from, string $to, bool $review = false, bool $stepFree = false): ?array
    {
        $tracks = $this->data['tracks'] ?? [];
        $a = $tracks[$from] ?? null;
        $b = $tracks[$to] ?? null;
        if ($a === null || $b === null || $a === $b) {
            return null;
        }

        // Dijkstra über die Abschnitte; Gewicht ist die Zeit, nicht die
        // Strecke - ein Aufzug ist kurz, aber man wartet auf ihn.
        $nachbarn = [];
        foreach ($this->data['edges'] as $i => $e) {
            if (!$review && empty($e['reviewed'])) {
                continue;
            }
            // OHNE TREPPEN: nur Aufzüge (und ebene Wege) wechseln die Ebene.
            if ($stepFree && in_array($e['kind'] ?? 'walk', ['steps', 'escalator'], true)) {
                continue;
            }
            $s = $this->seconds($e);
            // ROLLTREPPEN FAHREN IN EINE RICHTUNG (conveying, relativ zu
            // a -> b; bin/add_conveying.py). Gegen die Richtung nur als
            // Notlösung, mit zehn Minuten Strafe - fehlt die Gegenrolltreppe
            // im Netz, soll es trotzdem einen Weg geben. Vorher nahm die
            // Suche in Basel SBB an Gleis 4 die Abwärts-Rolltreppe nach oben.
            $c = $e['conveying'] ?? null;
            $nachbarn[$e['a']][] = [$e['b'], $s + ($c === 'backward' ? self::GEGEN_ROLLTREPPE_S : 0), $i, false];
            $nachbarn[$e['b']][] = [$e['a'], $s + ($c === 'forward' ? self::GEGEN_ROLLTREPPE_S : 0), $i, true];
        }
        $dist = [$a => 0.0];
        $prev = [];
        $offen = new SplPriorityQueue();
        $offen->insert($a, 0);
        // GLEISE SIND KEINE ABKÜRZUNG. Ein- und Aussteigen kostet nichts
        // (board) - durfte die Suche durch einen fremden Gleispunkt hindurch,
        // stieg sie vorn an Gleis 11 ein und hinten wieder aus und sparte
        // sich so den Gang: München 13 -> 9 kam mit 30 statt 300 m heraus.
        $gleise = array_flip(array_values($tracks));
        while (!$offen->isEmpty()) {
            $u = $offen->extract();
            if ($u === $b) {
                break;
            }
            if ($u !== $a && isset($gleise[$u])) {
                continue;
            }
            foreach ($nachbarn[$u] ?? [] as [$v, $s, $i, $rueck]) {
                $nd = $dist[$u] + $s;
                if ($nd < ($dist[$v] ?? INF)) {
                    $dist[$v] = $nd;
                    $prev[$v] = [$u, $i, $rueck];
                    $offen->insert($v, -$nd);
                }
            }
        }
        if (!isset($dist[$b])) {
            return null;
        }

        // Rückwärts zusammensetzen, je Abschnitt mit seinen Zwischenpunkten.
        $kette = [];
        for ($v = $b; $v !== $a; $v = $prev[$v][0]) {
            $kette[] = $prev[$v];
        }
        $kette = array_reverse($kette);
        $punkte = [];
        $meter = 0.0;
        $wechsel = [];
        // DIE SCHRITTE in Worten: gehen (Meter, Ebene) und Ebenenwechsel,
        // in Reihenfolge - für "Treppe runter → 60 m Unterführung → ...".
        $schritte = [];
        $alleGeprueft = true;
        $probe = false;
        foreach ($kette as [$u, $i, $rueck]) {
            $e = $this->data['edges'][$i];
            // Auch der Einstieg muss abgenommen sein: an einem neu
            // angehängten Bahnsteig (U-Bahn) ist er das Neue am Weg.
            $alleGeprueft = $alleGeprueft && !empty($e['reviewed']);
            // Probeweise freigegeben (München Hbf zur S- und U-Bahn, 1.4):
            // gezeigt, aber als neu gekennzeichnet.
            $probe = $probe || !empty($e['trial']);
            if (($e['kind'] ?? '') === 'board') {
                continue;
            }
            if ($punkte === []) {
                $punkte[] = $this->point($rueck ? $e['b'] : $e['a']);
            }
            $alleGeprueft = $alleGeprueft && !empty($e['reviewed']);
            $von = $this->data['nodes'][$rueck ? $e['b'] : $e['a']];
            $nach = $this->data['nodes'][$rueck ? $e['a'] : $e['b']];
            $via = $e['via'] ?? [];
            if ($rueck) {
                $via = array_reverse($via);
            }
            // Zwischenpunkte liegen auf der Ebene des Abschnitts; bei einem
            // Wechsel gehören sie zur Ebene, von der man kommt.
            foreach ($via as $p) {
                $punkte[] = [(float) $p[0], (float) $p[1], $von[2]];
            }
            $punkte[] = [(float) $nach[0], (float) $nach[1], $nach[2]];
            $laenge = $this->length($e);
            $meter += $laenge;
            if ($von[2] !== $nach[2]) {
                $art = ($e['kind'] ?? 'walk') === 'walk' ? 'ramp' : $e['kind'];
                self::merkeWechsel($wechsel, $schritte, $art, $von[2], $nach[2]);
            } else {
                // Gehen auf einer Ebene: an den vorigen Gehschritt anhängen.
                $letzter = count($schritte) - 1;
                if ($letzter >= 0 && $schritte[$letzter]['kind'] === 'walk') {
                    $schritte[$letzter]['m'] += $laenge;
                } else {
                    $schritte[] = ['kind' => 'walk', 'level' => $nach[2], 'm' => $laenge];
                }
            }
        }
        // Nur Einstiegskanten: dieselbe Bahnsteigkante, kein Weg.
        if (count($punkte) < 2) {
            return null;
        }
        // KEIN ANLAUF ZURÜCK: Der erste Punkt ist der Einstiegspunkt am
        // Bahnsteig, oft eine Ecke neben der Rolltreppe oder das Ende eines
        // Stichwegs. Der Knick zielte auf ihn, dann ging es ein Stück zurück
        // zur Rolltreppe - Zacken in Mannheim (2 -> 4). In Stuttgart lag der
        // Querbahnsteig so nur 4 m weiter hinten und wurde weggeglättet.
        // Liegt der nächste Punkt keine 8 m weiter auf derselben Ebene,
        // beginnt (endet) der gezeichnete Weg gleich dort.
        $anlauf = function (array $p, array $q): bool {
            $kx = cos(deg2rad((float) $p[0]));
            return $p[2] == $q[2]
                && hypot(((float) $p[0] - (float) $q[0]) * 111320, ((float) $p[1] - (float) $q[1]) * 111320 * $kx) < 8;
        };
        // Auch über mehrere kurze Stücke (Köln 1 -> 6: nach der Treppe 3 m
        // vom Zug weg und 25 m zurück), zusammen höchstens 8 m.
        $kappen = function (array $punkte) use ($anlauf): array {
            $weg = 0.0;
            while (count($punkte) >= 3 && $anlauf($punkte[0], $punkte[1])) {
                $kx = cos(deg2rad((float) $punkte[0][0]));
                $weg += hypot(((float) $punkte[0][0] - (float) $punkte[1][0]) * 111320,
                    ((float) $punkte[0][1] - (float) $punkte[1][1]) * 111320 * $kx);
                if ($weg >= 8) {
                    break;
                }
                array_shift($punkte);
            }
            return $punkte;
        };
        $punkte = array_reverse($kappen(array_reverse($kappen($punkte))));
        // ÜBERSCHIESSEN KAPPEN: Kreuzt das erste (letzte) Stück des Wegs die
        // Laufachse auf dem Bahnsteig, biegt er dort ab, statt bis zum Ende
        // des Stücks und zurück zu laufen. Stuttgart 8 -> 4: der Querbahnsteig
        // traf den Bahnsteig 3/4 in der Mitte, der Weg lief wegen der Treppe
        // daneben - am Ende stand ein Haken nach links.
        // KEINE UMKEHR AM ENDE: Läuft der Weg am ersten (letzten) Punkt
        // spitz zurück (unter 60 Grad), fällt der Punkt weg - der Einstieg
        // lag hinter der Treppe, vom Zug weg (Aschaffenburg, Graz, Duisburg).
        $abst = static function (array $p, array $q): float {
            $kx = cos(deg2rad((float) $p[0]));
            return hypot(((float) $p[0] - (float) $q[0]) * 111320, ((float) $p[1] - (float) $q[1]) * 111320 * $kx);
        };
        $spitz = static function (array $vor, array $p, array $nach) use ($abst): bool {
            $kx = cos(deg2rad((float) $p[0]));
            $v = [((float) $vor[1] - (float) $p[1]) * $kx, (float) $vor[0] - (float) $p[0]];
            $n = [((float) $nach[1] - (float) $p[1]) * $kx, (float) $nach[0] - (float) $p[0]];
            $l = hypot(...$v) * hypot(...$n);
            return $l > 0 && ($v[0] * $n[0] + $v[1] * $n[1]) / $l > cos(deg2rad(60));
        };
        $ende = function (string $track, array $punkte) use ($abst, $spitz): array {
            for ($runde = 0; $runde < 6; $runde++) {
                $k = $this->elbow($track, $punkte[0], $punkte[1] ?? null);
                $p0 = $k['ziel'] ?? $punkte[0];
                $davor = $k['punkte'] !== null ? $k['punkte'][count($k['punkte']) - 1]
                    : $this->data['nodes'][$this->data['tracks'][$track]];
                if (count($punkte) < 3 || $punkte[1][2] != $p0[2] || $abst($p0, $punkte[1]) >= 15
                    || $abst($davor, $p0) < 1 || !$spitz($davor, $p0, $punkte[1])) {
                    return [$punkte, $k];
                }
                array_shift($punkte);
            }
            return [$punkte, $this->elbow($track, $punkte[0], $punkte[1] ?? null)];
        };
        [$punkte, $vorn] = $ende($from, $punkte);
        [$rueck, $hinten] = $ende($to, array_reverse($punkte));
        $punkte = array_reverse($rueck);
        if ($vorn['ziel'] !== null) {
            $punkte[0] = $vorn['ziel'];
        }
        if ($hinten['ziel'] !== null) {
            $punkte[count($punkte) - 1] = $hinten['ziel'];
        }
        // DAS STÜCK AM BAHNSTEIG ZÄHLT MIT: vom Haltepunkt des Zuges bis zur
        // Treppe und von der Treppe bis zum Haltepunkt. Vorher zählten nur
        // die Wege dazwischen - in Erfurt 2 -> 10 standen 100 m da, obwohl
        // man auf beiden Bahnsteigen noch ein gutes Stück zur Treppe läuft.
        // Der Haltepunkt ist die Mitte des Zuges, also ein mittlerer Wert.
        // Getrennt als 'platformMeters'.
        $polylinie = static function (array $pts) use ($abst): float {
            $m = 0.0;
            for ($i = 1; $i < count($pts); $i++) {
                $m += $abst($pts[$i - 1], $pts[$i]);
            }
            return $m;
        };
        $knoten = $this->data['nodes'];
        // Getrennt geliefert: 'meters' bleibt der Weg im Netz (daran messen
        // die Tests Umwege), die Anzeige zählt beides zusammen.
        $bahnsteig = $polylinie(array_merge([$knoten[$a]], $vorn['punkte'] ?? [], [$punkte[0]]))
            + $polylinie(array_merge([$knoten[$b]], $hinten['punkte'] ?? [], [$punkte[count($punkte) - 1]]));
        return [
            // Der Knick am Bahnsteig: vom Gleispunkt erst entlang des
            // Bahnsteigs bis auf Höhe des Wegs, dann hinüber - wie bei der
            // SBB. Vorher ging eine schräge Gerade quer über den Bahnsteig,
            // in Mannheim (Gleis 2/3 an einer Insel) sah das aus wie ein
            // Haken zu Gleis 3. Je Seite eine Liste von Punkten in
            // Laufrichtung (Gleis -> Weg bzw. Weg -> Gleis).
            'elbows'   => [
                'from' => $vorn['punkte'],
                'to'   => $hinten['punkte'] === null ? null : array_reverse($hinten['punkte']),
            ],
            'points'   => self::rechtwinklig(self::smooth($punkte),
                $this->achse($from) ?? $this->achse($to), $this->achse($to) ?? $this->achse($from)),
            'steps'    => array_map(static fn($x) => isset($x['m']) ? ['m' => (int) round($x['m'] / 5) * 5] + $x : $x, $schritte),
            'stepFree' => $stepFree,
            'meters'   => (int) round($meter / 10) * 10,
            'minutes'  => max(1, (int) ceil($dist[$b] / 60)),
            'platformMeters' => (int) round($bahnsteig / 10) * 10,
            'changes'  => $wechsel,
            'reviewed' => $alleGeprueft,
            'trial'    => $probe,
        ];
    }

    /**
     * Einen Ebenenwechsel notieren. EINE TREPPE IN STÜCKEN ist ein Wechsel:
     * Folgt dieselbe Art in derselben Richtung auf einen Absatz von wenigen
     * Metern, geht der vorige weiter - sonst stünde in Köln dreimal "Treppe
     * runter" untereinander, und jede zählte bei den Minuten.
     */
    private static function merkeWechsel(array &$wechsel, array &$schritte, string $art, int|float $von, int|float $nach): void
    {
        $n = count($schritte) - 1;
        $absatz = $n >= 1 && $schritte[$n]['kind'] === 'walk' && $schritte[$n]['m'] < 6 ? 1 : 0;
        $vor = $schritte[$n - $absatz] ?? null;
        if ($vor !== null && $vor['kind'] === $art && $vor['to'] == $von && ($vor['to'] <=> $vor['from']) === ($nach <=> $von)
            // Nur Teilstücke: zwei ganze Stockwerke bleiben zwei Treppen.
            && (abs($vor['to'] - $vor['from']) < 1 || abs($nach - $von) < 1)) {
            if ($absatz) {
                array_pop($schritte);
            }
            $schritte[count($schritte) - 1]['to'] = $nach;
            $wechsel[count($wechsel) - 1]['to'] = $nach;
            return;
        }
        $wechsel[] = $schritte[] = ['kind' => $art, 'from' => $von, 'to' => $nach];
    }

    /**
     * Liegen zwei Gleise am selben Bahnsteig? Ja, wenn ihre Einstiegskanten
     * (board) denselben Bahnsteigpunkt berühren - dann gibt route() bewusst
     * keinen Weg zurück (nur die Seite wechseln). Augsburg 4/5: OSM kennt den
     * Bahnsteig als zwei Teilflächen, darum erkannte die Lage ihn nicht.
     */
    public function sharesPlatform(string $from, string $to): bool
    {
        $tracks = $this->data['tracks'] ?? [];
        $a = $tracks[$from] ?? null;
        $b = $tracks[$to] ?? null;
        if ($a === null || $b === null || $a === $b) {
            return false;
        }
        $nah = [$a => [], $b => []];
        foreach ($this->data['edges'] as $e) {
            if (($e['kind'] ?? '') !== 'board') {
                continue;
            }
            foreach ([[$e['a'], $e['b']], [$e['b'], $e['a']]] as [$g, $p]) {
                if (isset($nah[$g])) {
                    $nah[$g][$p] = true;
                }
            }
        }
        return array_intersect_key($nah[$a], $nah[$b]) !== [];
    }

    /**
     * Das Gleis eines Abschnitts ohne Gleisnummer - die U-Bahn.
     *
     * Der Fahrplan nennt für die U-Bahn kein Gleis. Welcher Bahnsteig es
     * ist, hängt an Linie und Richtung: in München fahren U1/U2/U7/U8 nach
     * Norden von einem Bahnsteig, nach Süden vom anderen (OSM-Linienrelationen).
     * `lineTracks` der Netzdatei sagt es je Linie; gibt es für eine Linie
     * mehrere Bahnsteige, gewinnt der, dessen Richtungspunkt (`toward`) dem
     * nächsten Halt der Fahrt am nächsten liegt.
     *
     * BEIM ANKOMMEN ist der bekannte Punkt der VORIGE Halt (`$cameFrom`):
     * wer aus dem Norden kommt, fährt nach Süden weiter und steht am
     * Bahnsteig Richtung Süden. Dann gewinnt der Richtungspunkt, der am
     * WEITESTEN weg liegt.
     *
     * @param ?array{0:float,1:float} $toward nächster Halt, mit $cameFrom der vorige
     */
    public function trackFor(string $line, ?array $toward, bool $cameFrom = false): ?string
    {
        $line = strtoupper((string) preg_replace('/\s+/', '', $line));
        if ($line === '') {
            return null;
        }
        $treffer = array_values(array_filter(
            $this->data['lineTracks'] ?? [],
            static fn ($e) => in_array($line, $e['lines'] ?? [], true)
        ));
        if (count($treffer) === 1) {
            return (string) $treffer[0]['track'];
        }
        if ($treffer === [] || $toward === null) {
            return null;
        }
        $kx = cos(deg2rad($toward[0]));
        usort($treffer, static function ($x, $y) use ($toward, $kx, $cameFrom) {
            $m = static fn ($e) => isset($e['toward'])
                ? hypot($e['toward'][0] - $toward[0], ($e['toward'][1] - $toward[1]) * $kx) : INF;
            return $cameFrom ? $m($y) <=> $m($x) : $m($x) <=> $m($y);
        });
        return (string) $treffer[0]['track'];
    }

    /** Anzeigename eines Gleises: "U4/U5" statt "U4U5", sonst die Nummer. */
    public function trackName(string $track): string
    {
        return (string) ($this->data['trackNames'][$track] ?? $track);
    }

    /**
     * Richtung eines Gleises in Grad: aus exit_sides.json, sonst aus den
     * Anschlüssen seines Bahnsteigs (die zwei, die am weitesten
     * auseinanderliegen), sonst die eines anderen Gleises des Bahnhofs.
     * Ohne Richtung gäbe es keine rechten Winkel - so in Wien Hbf, Villach
     * und Bregenz, die (noch) nicht in exit_sides.json stehen.
     */
    private function achse(string $track): ?float
    {
        $s = $this->seiten[$track] ?? null;
        if (is_array($s) && is_numeric($s[0] ?? null)) {
            return (float) $s[0];
        }
        $g = $this->data['tracks'][$track] ?? null;
        $pts = [];
        foreach ($this->data['edges'] as $e) {
            if (($e['kind'] ?? '') === 'board' && $g !== null && ($e['a'] === $g || $e['b'] === $g)) {
                $pts[] = $this->data['nodes'][$e['a'] === $g ? $e['b'] : $e['a']];
            }
        }
        $best = 0.0;
        $grad = null;
        foreach ($pts as $i => $p) {
            foreach (array_slice($pts, $i + 1) as $q) {
                $kx = cos(deg2rad((float) $p[0]));
                $dx = ((float) $q[1] - (float) $p[1]) * 111320 * $kx;
                $dy = ((float) $q[0] - (float) $p[0]) * 111320;
                if (hypot($dx, $dy) > $best) {
                    $best = hypot($dx, $dy);
                    $grad = fmod(rad2deg(atan2($dx, $dy)) + 360, 360);
                }
            }
        }
        if ($grad !== null && $best >= 30) {
            return $grad;
        }
        foreach ($this->seiten as $v) {
            if (is_array($v) && is_numeric($v[0] ?? null)) {
                return (float) $v[0];
            }
        }
        return $grad;
    }

    /** Weiter als so weit neben dem Weg läge die Ecke: der Gang bleibt schräg. */
    public const ECKE_MAX_M = 40.0;

    /**
     * RECHTE WINKEL: Ein Weg mit Ecken von 90 Grad liest sich am leichtesten
     * - "geradeaus, dann rechts". Die Wege aus OSM laufen oft leicht schräg
     * oder knicken um 10, 20 Grad (Basel SBB oben auf der Passerelle,
     * Karlsruhe nach der Treppe). Hier wird jedes Stück auf einer Ebene an
     * der Achse der Gleise ausgerichtet:
     *
     *   - fast parallel oder fast quer (bis 25 Grad, höchstens 4 m daneben):
     *     genau parallel bzw. quer;
     *   - sonst über eine Ecke - erst in der bisherigen Richtung weiter,
     *     dann um 90 Grad. So gut wie immer: erst ein Gang, dessen Ecke
     *     mehr als ECKE_MAX_M neben dem ursprünglichen Weg läge, bleibt
     *     schräg (vorher schon ab 8 m - Villach, Zug und Hamburg blieben
     *     so schräg).
     *
     * Fest bleiben die Enden jedes Stücks: die Ebenenwechsel (Treppen,
     * Rolltreppen, Aufzüge) und Anfang und Ende des Wegs, an denen die
     * Knicke zum Gleis ansetzen. Das letzte Stück richtet sich nach dem
     * Zielgleis (in einem Bogen liegt es anders als das erste).
     *
     * @param array<int,array{0:float,1:float,2:float|int}> $punkte
     */
    public static function rechtwinklig(array $punkte, ?float $grad, ?float $gradZiel = null): array
    {
        if ($grad === null || count($punkte) < 3) {
            return $punkte;
        }
        $out = [];
        $start = 0;
        $n = count($punkte);
        for ($i = 1; $i <= $n; $i++) {
            if ($i < $n && $punkte[$i][2] == $punkte[$start][2]) {
                continue;
            }
            $stueck = array_slice($punkte, $start, $i - $start);
            // Das erste Stück folgt dem Startgleis, das letzte dem Zielgleis.
            // Dazwischen (Wien Hbf: von der S-Bahn unten, schräg zu den
            // Fernbahnsteigen, durch die Halle) die Achse, an der die Wege
            // des Stücks schon am ehesten entlanglaufen.
            if ($i === $n && $gradZiel !== null) {
                $g = $gradZiel;
            } elseif ($start > 0 && $gradZiel !== null && $gradZiel != $grad) {
                $g = self::schraeg($stueck, $gradZiel) < self::schraeg($stueck, $grad) ? $gradZiel : $grad;
            } else {
                $g = $grad;
            }
            foreach (self::rechtwinkligStueck($stueck, $g) as $p) {
                $out[] = $p;
            }
            $start = $i;
        }
        return $out;
    }

    /** Wie schräg ein Stück zur Achse liegt: Meter quer zur nächsten rechtwinkligen Richtung. */
    private static function schraeg(array $ps, float $grad): float
    {
        $w = deg2rad($grad);
        $summe = 0.0;
        for ($k = 1; $k < count($ps); $k++) {
            $kx = cos(deg2rad((float) $ps[$k][0]));
            $x = ((float) $ps[$k][1] - (float) $ps[$k - 1][1]) * 111320 * $kx;
            $y = ((float) $ps[$k][0] - (float) $ps[$k - 1][0]) * 111320;
            $t = abs($x * sin($w) + $y * cos($w));
            $q = abs($x * cos($w) - $y * sin($w));
            $summe += min($t, $q);
        }
        return $summe;
    }

    private static function rechtwinkligStueck(array $ps, float $grad): array
    {
        if (count($ps) < 2) {
            return $ps;
        }
        $o = $ps[0];
        $kx = cos(deg2rad((float) $o[0]));
        $w = deg2rad($grad);
        $ax = [sin($w), cos($w)];          // längs (Ost, Nord)
        $qx = [$ax[1], -$ax[0]];           // quer
        $tq = static function (array $p) use ($o, $kx, $ax, $qx): array {
            $x = ((float) $p[1] - (float) $o[1]) * 111320 * $kx;
            $y = ((float) $p[0] - (float) $o[0]) * 111320;
            return [$x * $ax[0] + $y * $ax[1], $x * $qx[0] + $y * $qx[1]];
        };
        $geo = static function (float $t, float $q) use ($o, $kx, $ax, $qx): array {
            $x = $t * $ax[0] + $q * $qx[0];
            $y = $t * $ax[1] + $q * $qx[1];
            return [(float) $o[0] + $y / 111320, (float) $o[1] + $x / (111320 * $kx), $o[2]];
        };
        $tan = tan(deg2rad(25));
        $pts = array_map($tq, $ps);
        $neu = [$pts[0]];
        $richtung = null;   // 't' (längs) oder 'q' (quer) des letzten Stücks
        $letzter = count($pts) - 1;
        for ($k = 1; $k <= $letzter; $k++) {
            $c = $neu[count($neu) - 1];
            $p = $pts[$k];
            $dt = $p[0] - $c[0];
            $dq = $p[1] - $c[1];
            if (hypot($dt, $dq) < 0.3) {
                continue;
            }
            $ende = $k === $letzter;
            if (!$ende && abs($dq) <= $tan * abs($dt) && abs($dq) <= 4) {
                $neu[] = [$p[0], $c[1]];
                $richtung = 't';
            } elseif (!$ende && abs($dt) <= $tan * abs($dq) && abs($dt) <= 4) {
                $neu[] = [$c[0], $p[1]];
                $richtung = 'q';
            } elseif (min(abs($dt), abs($dq)) < 1.5) {
                // Am Ende ein Rest unter anderthalb Metern: keine Mini-Ecke.
                $neu[] = $p;
                $richtung = abs($dt) >= abs($dq) ? 't' : 'q';
            } elseif (abs($dt) * abs($dq) / hypot($dt, $dq) <= self::ECKE_MAX_M) {
                $erst = $richtung ?? (abs($dt) >= abs($dq) ? 't' : 'q');
                $neu[] = $erst === 't' ? [$p[0], $c[1]] : [$c[0], $p[1]];
                $neu[] = $p;
                $richtung = $erst === 't' ? 'q' : 't';
            } else {
                $neu[] = $p;
                $richtung = null;
            }
        }
        // Das Ende des Stücks bleibt genau, wo es war (Ebenenwechsel, Knick).
        $neu[count($neu) - 1] = $pts[$letzter];
        // Punkte auf einer Geraden zusammenfassen.
        $glatt = [];
        foreach ($neu as $p) {
            $m = count($glatt);
            if ($m >= 1 && hypot($p[0] - $glatt[$m - 1][0], $p[1] - $glatt[$m - 1][1]) < 0.3) {
                continue;
            }
            if ($m >= 2) {
                [$a, $b] = [$glatt[$m - 2], $glatt[$m - 1]];
                $kreuz = ($b[0] - $a[0]) * ($p[1] - $b[1]) - ($b[1] - $a[1]) * ($p[0] - $b[0]);
                $vor = ($b[0] - $a[0]) * ($p[0] - $b[0]) + ($b[1] - $a[1]) * ($p[1] - $b[1]);
                // Auf einer Geraden - weiter (vor > 0) oder als Kehre zurück
                // (vor < 0, ein Haken hin und wieder her): der mittlere
                // Punkt fällt weg.
                $ll = hypot($b[0] - $a[0], $b[1] - $a[1]) * hypot($p[0] - $b[0], $p[1] - $b[1]);
                if (abs($kreuz) < ($vor > 0 ? 0.05 : 0.35) * $ll) {
                    $glatt[$m - 1] = $p;
                    continue;
                }
            }
            $glatt[] = $p;
        }
        return array_map(static fn($p) => $geo($p[0], $p[1]), $glatt);
    }

    /**
     * Kleine Haken aus dem Weg nehmen (Douglas-Peucker je Ebene). Die Stellen,
     * an denen die Ebene wechselt, bleiben, wo sie sind.
     *
     * @param array<int,array{0:float,1:float,2:float|int}> $punkte
     */
    public static function smooth(array $punkte, float $eps = self::SMOOTH_M): array
    {
        $out = [];
        $start = 0;
        $n = count($punkte);
        for ($i = 1; $i <= $n; $i++) {
            if ($i < $n && $punkte[$i][2] == $punkte[$start][2]) {
                continue;
            }
            // $start .. $i-1 liegen auf einer Ebene.
            $stueck = self::douglasPeucker(array_slice($punkte, $start, $i - $start), $eps);
            foreach ($stueck as $p) {
                $out[] = $p;
            }
            $start = $i;
        }
        return $out;
    }

    private static function douglasPeucker(array $ps, float $eps): array
    {
        if (count($ps) < 3) {
            return $ps;
        }
        $a = $ps[0];
        $b = $ps[count($ps) - 1];
        $kx = cos(deg2rad((float) $a[0]));
        $xy = static fn(array $p): array => [((float) $p[1] - (float) $a[1]) * 111320 * $kx, ((float) $p[0] - (float) $a[0]) * 111320];
        [$bx, $by] = $xy($b);
        $len = hypot($bx, $by);
        $weit = 0.0;
        $idx = 0;
        for ($i = 1; $i < count($ps) - 1; $i++) {
            [$px, $py] = $xy($ps[$i]);
            $d = $len < 0.01 ? hypot($px, $py) : abs($bx * $py - $by * $px) / $len;
            if ($d > $weit) {
                $weit = $d;
                $idx = $i;
            }
        }
        if ($weit <= $eps) {
            return [$a, $b];
        }
        $links = self::douglasPeucker(array_slice($ps, 0, $idx + 1), $eps);
        $rechts = self::douglasPeucker(array_slice($ps, $idx), $eps);
        return array_merge(array_slice($links, 0, -1), $rechts);
    }

    /** Alle Knoten und Abschnitte - für die Prüfansicht. */
    public function raw(): array
    {
        return $this->data;
    }

    /**
     * Die Knickpunkte vom Gleispunkt zu $ziel, über die Bahnsteigmitte -
     * oder null, wenn der Knick nichts bringt. Die Mitte ergibt sich aus den
     * Einstiegspunkten des Gleises (Treppen, Aufzüge auf dem Bahnsteig): ihr
     * Schwerpunkt liegt auf ihr, die zwei, die am weitesten auseinander-
     * liegen, geben die Richtung.
     *
     * DURCH DIE MITTE, NICHT DURCH DEN GLEISPUNKT: der liegt auf der Schiene.
     * Lief die Achse durch ihn, ging der Weg in Mannheim (2 -> 4) auf dem
     * Gleis entlang statt auf dem Bahnsteig. Jetzt: vom Gleispunkt quer auf
     * die Mitte, die Mitte entlang bis auf Höhe des Wegs, dann hinüber.
     *
     * @param array{0:float,1:float,2:mixed} $ziel
     * @param ?array $weiter der Punkt danach im Weg - kreuzt das Stück die
     *                     Laufachse, beginnt der Weg dort (ziel)
     * @return array{punkte: ?list<array{0:float,1:float,2:mixed}>, ziel: ?array}
     *         Knickpunkte in Richtung Gleis -> Weg, ggf. der neue Wegbeginn
     */
    private function elbow(string $track, array $ziel, ?array $weiter = null): array
    {
        $nichts = ['punkte' => null, 'ziel' => null];
        $gleis = $this->data['tracks'][$track] ?? null;
        $g = $gleis === null ? null : ($this->data['nodes'][$gleis] ?? null);
        if ($g === null) {
            return $nichts;
        }
        $nah = [];
        foreach ($this->data['edges'] as $e) {
            if (($e['kind'] ?? '') === 'board' && ($e['a'] === $gleis || $e['b'] === $gleis)) {
                $nah[] = $this->data['nodes'][$e['a'] === $gleis ? $e['b'] : $e['a']];
            }
        }
        $kx = cos(deg2rad((float) $g[0]));
        $xy = static fn($p): array => [((float) $p[1] - (float) $g[1]) * 111320 * $kx, ((float) $p[0] - (float) $g[0]) * 111320];
        [$mx, $my] = [0.0, 0.0];
        foreach ($nah as $p) {
            [$px, $py] = $xy($p);
            $mx += $px / max(1, count($nah));
            $my += $py / max(1, count($nah));
        }

        // DIE RICHTUNG DES GLEISES, wo bekannt (exit_sides.json, aus den
        // Schienen in OSM). Geschätzt aus den zwei entferntesten
        // Einstiegspunkten kippte sie, wenn die auf verschiedenen Seiten
        // des Bahnsteigs lagen: in Stuttgart (8 -> 4) um 19 Grad, die "Mitte"
        // lag 17 m daneben, jenseits von Gleis 4. Bei Gleis 8 lagen die
        // Punkte zu dicht für eine Richtung - es gab gar keinen Knick.
        $seite = $this->seiten[$track] ?? null;
        // Fehlt die Richtung, aber das Gleis gegenüber am selben Bahnsteig
        // hat sie: dieselbe Richtung, die Bahnsteigseite gespiegelt. Sonst
        // kam die Mitte aus den Einstiegspunkten und lag daneben - in
        // Stuttgart (9 -> 2) lief der Weg über Gleis 2 hinaus und im Haken
        // zurück.
        if (!is_array($seite) && isset($this->partner[$track])) {
            $gegen = $this->seiten[$this->partner[$track]] ?? null;
            if (is_array($gegen) && is_numeric($gegen[0] ?? null)) {
                $seite = [$gegen[0], match ($gegen[1] ?? '') { 'R' => 'L', 'L' => 'R', default => '' }];
            }
        }
        // Fehlt beides, aber alle bekannten Gleise des Bahnhofs laufen
        // parallel (Kopfbahnhof): deren Richtung, die Seite aus der Lage.
        // In Frankfurt Hbf fehlen 18/19 in OSM - an Gleis 19 gab es sonst
        // keinen Knick, der Weg kam schräg über den Querbahnsteig an.
        if (!is_array($seite)) {
            // Sonst die Richtung, in der die Einstiegspunkte liegen (Wörgl,
            // Osnabrück) - mit Gegengleis, das die Seite vorgibt.
            $parallel = $this->bahnhofsRichtung($track);
            $gegen = $this->data['nodes'][$this->data['tracks'][$this->partner[$track] ?? ''] ?? ''] ?? null;
            $laengs = $parallel === null && $gegen !== null ? self::laengsachse($nah) : null;
            if ($laengs !== null) {
                // Nur, wenn das Gegengleis dann einen Bahnsteig breit
                // daneben liegt - sonst stimmt die Richtung nicht.
                [$px, $py] = $xy($gegen);
                $breite = abs($px * cos(deg2rad($laengs)) - $py * sin(deg2rad($laengs)));
                $parallel = $breite >= 8 && $breite <= 25 ? $laengs : null;
            }
            if ($parallel !== null) {
                $seite = [$parallel, ''];
            }
        }
        $achse = null;
        if (is_array($seite) && is_numeric($seite[0] ?? null)) {
            return $this->bahnsteigKnick($track, $g, $seite, $ziel, $weiter, $mx, $my);
        } else {
            if (count($nah) < 2) {
                return $nichts;
            }
            $best = 0.0;
            foreach ($nah as $i => $p) {
                foreach (array_slice($nah, $i + 1) as $q) {
                    [$px, $py] = $xy($p);
                    [$qx, $qy] = $xy($q);
                    $d = hypot($qx - $px, $qy - $py);
                    if ($d > $best) {
                        $best = $d;
                        $achse = [($qx - $px) / $d, ($qy - $py) / $d];
                    }
                }
            }
            if ($achse === null || $best < 20) {
                return $nichts;
            }
            // Die Mitte geht dann durch den Schwerpunkt der Einstiegspunkte.
        }
        // Lotfußpunkt auf der Mitte (Achse durch [$mx, $my]).
        $lot = static function (float $x, float $y) use ($mx, $my, $achse): array {
            $t = ($x - $mx) * $achse[0] + ($y - $my) * $achse[1];
            return [$mx + $t * $achse[0], $my + $t * $achse[1]];
        };
        $geo = static fn(float $x, float $y): array => [(float) $g[0] + $y / 111320, (float) $g[1] + $x / (111320 * $kx), $ziel[2]];
        [$sx, $sy] = $xy($ziel);
        $neuesZiel = null;
        if ($weiter !== null && $weiter[2] == $ziel[2]) {
            // Abstand quer zur Laufachse, vorzeichenbehaftet.
            $quer = static fn(float $x, float $y): float => ($x - $mx) * $achse[1] - ($y - $my) * $achse[0];
            [$wx, $wy] = $xy($weiter);
            $qz = $quer($sx, $sy);
            $qw = $quer($wx, $wy);
            if ($qz * $qw < 0 && abs($qz) >= 1) {
                $f = $qz / ($qz - $qw);
                [$sx, $sy] = [$sx + $f * ($wx - $sx), $sy + $f * ($wy - $sy)];
                $neuesZiel = $geo($sx, $sy);
            }
        }
        [$ax, $ay] = $lot(0.0, 0.0);   // vom Gleispunkt quer auf die Mitte
        [$ex, $ey] = $lot($sx, $sy);   // auf Höhe des Wegs
        $out = [];
        // Unter drei Metern lohnt kein Knick.
        if (hypot($ax, $ay) >= 3) {
            $out[] = $geo($ax, $ay);
        }
        // KIPPT DIE ACHSE, KEIN LAUF AUF IHR: Stimmt die Gleisrichtung
        // nicht (Karlsruhe Gleis 2: 236 statt rund 248 Grad), liegt die
        // "Mitte" nach 75 m 15 m daneben - jenseits von Gleis 3, auf
        // Bahnsteig 3/4. Endet der Lauf auf der Mitte auf einem anderen
        // Bahnsteig, jenseits eines Nachbargleises, geht der Weg direkt
        // über den eigenen zum Wegbeginn.
        $gekippt = is_array($seite) && is_numeric($seite[0] ?? null)
            && $this->andererBahnsteig($track, $geo($ex, $ey))
            && $this->kreuztGleis($track, $geo($ax, $ay), $geo($ex, $ey));
        if (!$gekippt && hypot($ex - $ax, $ey - $ay) >= 3 && hypot($sx - $ex, $sy - $ey) >= 3) {
            $out[] = $geo($ex, $ey);
        }
        return ['punkte' => $out === [] ? null : $out, 'ziel' => $neuesZiel];
    }

    /**
     * DER WEG AM BAHNSTEIG, nach einer Regel für alle Bahnhöfe:
     *
     *   1. vom Gleispunkt QUER auf den Bahnsteig (ein kleiner Schritt weg
     *      von der Schiene),
     *   2. auf einer Spur ENTLANG des Bahnsteigs bis auf Höhe des Abgangs,
     *   3. quer zum Abgang.
     *
     * Die Spur ist die Bahnsteigmitte - aus dem Mittelpunkt der Fläche,
     * sonst halbwegs zum Gleis gegenüber, sonst 4 m vom Gleis. Schneidet
     * eines der drei Stücke eine Treppe, Rolltreppe oder einen Aufzug (alle
     * Ebenenwechsel des Netzes auf dieser Ebene), wird die Spur seitlich
     * verschoben, bis keines mehr im Weg ist - zuerst auf die Höhe des
     * Abgangs selbst, dann in halben Metern um die Mitte. Der Abgang, zu dem
     * der Weg will, zählt nicht als Hindernis. Vorher: in Erfurt lief der
     * Weg an Gleis 10 durch die Rolltreppe der Gegenrichtung und an Gleis 4
     * über eine Treppe; wo die Mitte nicht stimmte, auf der Schiene.
     *
     * @return array{punkte: ?list<array{0:float,1:float,2:mixed}>, ziel: ?array}
     */
    private function bahnsteigKnick(string $track, array $g, array $seite, array $ziel, ?array $weiter, float $mx, float $my, bool $gebogen = false): array
    {
        $kx = cos(deg2rad((float) $g[0]));
        $w = deg2rad((float) $seite[0]);
        $achse = [sin($w), cos($w)];
        $quer = [$achse[1], -$achse[0]];   // rechts der Richtung
        // Längs (t) und quer (q) zum Gleis, in Metern ab dem Gleispunkt.
        $tq = static function ($p) use ($g, $kx, $achse, $quer): array {
            $x = ((float) $p[1] - (float) $g[1]) * 111320 * $kx;
            $y = ((float) $p[0] - (float) $g[0]) * 111320;
            return [$x * $achse[0] + $y * $achse[1], $x * $quer[0] + $y * $quer[1]];
        };
        $geo = static function (float $t, float $q) use ($g, $kx, $achse, $quer, $ziel): array {
            $x = $t * $achse[0] + $q * $quer[0];
            $y = $t * $achse[1] + $q * $quer[1];
            return [(float) $g[0] + $y / 111320, (float) $g[1] + $x / (111320 * $kx), $ziel[2]];
        };
        [$tS, $qS] = $tq($ziel);

        // AUF WELCHER SEITE liegt der Bahnsteig? Fehlt die Angabe: dort, wo
        // das Gleis gegenüber liegt.
        $pg = $this->data['nodes'][$this->data['tracks'][$this->partner[$track] ?? ''] ?? ''] ?? null;
        [$tp, $qp] = $pg === null ? [0.0, 0.0] : $tq($pg);
        $insel = abs($qp) >= 5 && abs($qp) <= 25 && abs($tp) <= 60;
        $zeichen = match ($seite[1] ?? '') {
            'R' => 1.0,
            'L' => -1.0,
            default => $insel ? ($qp >= 0 ? 1.0 : -1.0) : (abs($qS) >= 1 ? ($qS >= 0 ? 1.0 : -1.0) : (($mx * $quer[0] + $my * $quer[1]) >= 0 ? 1.0 : -1.0)),
        };

        // DIE MITTE und wie breit der Bahnsteig etwa ist: halbwegs zum Gleis
        // gegenüber. Der Mittelpunkt aus platforms/<EVA>.json nur ohne
        // Gegengleis - er ist eher ein Punkt für die Beschriftung: in Erfurt
        // lag er 2,2 m neben Gleis 2, das Gegengleis 1 liegt 11,7 m weit weg.
        $mitte = null;
        $breit = null;
        $gegenueber = false;
        if ($insel && $qp * $zeichen > 0) {
            $mitte = abs($qp) / 2;
            $breit = abs($qp);
            $gegenueber = true;
        }
        if ($mitte === null && isset($this->mitte[$track])) {
            [, $qc] = $tq($this->mitte[$track]);
            if ($qc * $zeichen >= 3 && abs($qc) <= 12) {
                $mitte = abs($qc);
            }
        }
        $mitte ??= 4.0;
        $breit ??= max(2 * $mitte, 8.0);
        $innen = 1.5;
        $aussen = max($innen + 0.5, $breit - 1.5);

        // GEBOGENER BAHNSTEIG (Zug, Gleis 6): Die Richtung am Gleispunkt
        // hält nicht über 100 m - am Abgang lag die gerade Spur 20 m
        // daneben, jenseits der Gleise; der Weg lief quer darüber und im
        // Haken zurück. Liegt der Abgang weit vorn und weit neben jeder
        // Spur, richtet sich die Achse nach ihm: vom Gleispunkt auf den
        // Bahnsteig, dann geradewegs (der Sehne nach) zum Abgang.
        if (!$gebogen && abs($tS) >= 40 && abs($qS) > max($aussen, 15.0) + 3) {
            $kxg = cos(deg2rad((float) $g[0]));
            $dx = ((float) $ziel[1] - (float) $g[1]) * 111320 * $kxg;
            $dy = ((float) $ziel[0] - (float) $g[0]) * 111320;
            $neu = fmod(rad2deg(atan2($dx, $dy)) + 360, 360);
            $alt = (float) $seite[0];
            if (abs(fmod($neu - $alt + 540, 360) - 180) > 90) {
                $neu = fmod($neu + 180, 360);
            }
            if (abs(fmod($neu - $alt + 540, 360) - 180) <= 35) {
                return $this->bahnsteigKnick($track, $g, [$neu, $seite[1] ?? ''], $ziel, $weiter, $mx, $my, true);
            }
        }

        // DIE HINDERNISSE: Treppen, Rolltreppen, Aufzüge mit einem Ende auf
        // dieser Ebene, als Strecken (Aufzug: ein Punkt). Ohne den Abgang
        // des Wegs selbst - der liegt am Ziel (unter 1,5 m).
        $ebene = (int) round((float) $g[2]);
        $hindernisse = [];
        // Führt am Ziel eine Treppe, Rolltreppe, ein Aufzug oder eine Rampe weg?
        $abgang = $weiter !== null && $weiter[2] != $ziel[2];
        foreach ($this->data['edges'] as $e) {
            if (!in_array($e['kind'] ?? 'walk', ['steps', 'escalator', 'elevator'], true)) {
                continue;
            }
            $na = $this->data['nodes'][$e['a']] ?? null;
            $nb = $this->data['nodes'][$e['b']] ?? null;
            if ($na === null || $nb === null
                || ((int) round((float) $na[2]) !== $ebene && (int) round((float) $nb[2]) !== $ebene)) {
                continue;
            }
            $a = $tq($na);
            $b = $tq($nb);
            // Der eigene Abgang: am Ziel 2 m kürzer - hinlaufen ja, über
            // ihn hinweg nicht. Ein Aufzug am Ziel ist kein Hindernis.
            $da = hypot($a[0] - $tS, $a[1] - $qS);
            $db = hypot($b[0] - $tS, $b[1] - $qS);
            // Auch eine Treppe ein paar Schritte neben dem Ziel zählt als Abgang.
            $abgang = $abgang || min($da, $db) < 5;
            if (min($da, $db) < 1.5) {
                [$nah, $fern] = $da <= $db ? [$a, $b] : [$b, $a];
                $l = hypot($fern[0] - $nah[0], $fern[1] - $nah[1]);
                if ($l <= 2.5) {
                    continue;
                }
                $f = 2.0 / $l;
                $a = [$nah[0] + $f * ($fern[0] - $nah[0]), $nah[1] + $f * ($fern[1] - $nah[1])];
                $b = $fern;
            }
            $hindernisse[] = [$a, $b];
        }
        $treffer = static function (array $weg) use ($hindernisse): int {
            $n = 0;
            for ($i = 1; $i < count($weg); $i++) {
                foreach ($hindernisse as [$a, $b]) {
                    if (self::streckenAbstand($weg[$i - 1], $weg[$i], $a, $b) < 1.0) {
                        $n++;
                    }
                }
            }
            return $n;
        };

        // DIE SPUREN: zuerst die Höhe des Abgangs - dann geht es von der
        // Treppe GERADEAUS weiter, ohne Versatz (Karlsruhe 6 -> 2: nach der
        // Treppe erst 1,7 m Richtung Gleis, dann entlang). Dann die Mitte und
        // um sie herum in halben Metern - alle auf dem Bahnsteig. Liegt der
        // Abgang weiter draußen (breiter Hausbahnsteig), darf die Spur bis
        // dorthin - nicht aber, wenn dort schon das Gleis gegenüber liegt.
        // OHNE TREPPE AM ZIEL (Kopfbahnhof, der Querbahnsteig schließt offen
        // an) gilt gleich die Mitte: In Frankfurt lief der Weg 11 -> 15 sonst
        // an der Kante von Gleis 14 entlang, weil der Querbahnsteig dort
        // seinen Punkt hat.
        $spuren = [];
        $grenze = $gegenueber ? $aussen : max($aussen, 15.0);
        if (($abgang || !$gegenueber) && abs($qS) >= $innen && abs($qS) <= $grenze && $qS * $zeichen > 0) {
            $spuren[] = abs($qS);
        }
        $spuren[] = $mitte;
        for ($k = 1; $k <= 16; $k++) {
            foreach ([$mitte + 0.5 * $k, $mitte - 0.5 * $k] as $d) {
                if ($d >= $innen && $d <= $aussen) {
                    $spuren[] = $d;
                }
            }
        }
        // WO DER WEG ZUM ABGANG HINÜBERWECHSELT: auf seiner Höhe, sonst ein
        // Stück davor oder dahinter - dann kommt er von vorn an den Abgang
        // heran statt quer durch die Rolltreppe daneben (Erfurt, Gleis 10).
        $wechsel = [$tS];
        for ($k = 1; $k <= 8; $k++) {
            foreach ([$tS - 2.0 * $k * ($tS >= 0 ? 1 : -1), $tS + 2.0 * $k * ($tS >= 0 ? 1 : -1)] as $t) {
                $wechsel[] = $t;
            }
        }
        $beste = null;
        foreach ($spuren as $i => $d) {
            $q = $d * $zeichen;
            foreach ($wechsel as $j => $tE) {
                $weg = $tE == $tS
                    ? [[0.0, 0.0], [0.0, $q], [$tS, $q], [$tS, $qS]]
                    : [[0.0, 0.0], [0.0, $q], [$tE, $q], [$tE, $qS], [$tS, $qS]];
                // Treffer zählen am meisten, dann die Reihenfolge der Spur,
                // dann wie weit der Wechsel vom Abgang weg liegt.
                $wert = $treffer($weg) * 1000 + $i + $j * 0.5;
                if ($beste === null || $wert < $beste[0]) {
                    $beste = [$wert, $q, $tE];
                }
            }
            if ($beste[0] < 1000 && $beste[1] === $q) {
                break;
            }
        }
        [, $q, $tE] = $beste;

        // Kreuzt der Weg nach dem Abgang die Spur, beginnt er dort.
        $neuesZiel = null;
        if ($tE == $tS && $weiter !== null && $weiter[2] == $ziel[2]) {
            [$tW, $qW] = $tq($weiter);
            if (($qS - $q) * ($qW - $q) < 0 && abs($qS - $q) >= 1) {
                $f = ($qS - $q) / ($qS - $qW);
                $tS += $f * ($tW - $tS);
                $qS = $q;
                $neuesZiel = $geo($tS, $qS);
            }
        }

        $out = [];
        // 1. Der Schritt auf den Bahnsteig - immer, wo er einen Meter misst.
        if (abs($q) >= 1) {
            $out[] = $geo(0.0, $q);
        }
        // 2. Entlang bis auf Höhe des Abgangs, wenn danach noch ein Stück
        //    quer bleibt. KIPPT DIE ACHSE (Karlsruhe Gleis 2: 236 statt rund
        //    248 Grad) und läge der Lauf jenseits eines Nachbargleises, geht
        //    es direkt zum Abgang.
        $gekippt = $this->andererBahnsteig($track, $geo($tS, $q))
            && $this->kreuztGleis($track, $geo(0.0, $q), $geo($tS, $q));
        if ($gekippt) {
            return ['punkte' => $out === [] ? null : $out, 'ziel' => null];
        }
        if ($tE != $tS && abs($qS - $q) >= 1) {
            // Wechsel vor oder hinter dem Abgang, dann auf seiner Linie hin.
            $out[] = $geo($tE, $q);
            $out[] = $geo($tE, $qS);
        } elseif (abs($tS) >= 3 && abs($qS - $q) >= 1) {
            $out[] = $geo($tS, $q);
        }
        return ['punkte' => $out === [] ? null : $out, 'ziel' => $neuesZiel];
    }

    /**
     * Die gemeinsame Richtung aller Gleise mit bekannter Richtung - nur, wenn
     * es mindestens drei sind und alle (als Achse, also ohne Vorzeichen)
     * höchstens 12 Grad auseinanderliegen. Sonst null.
     */
    private function bahnhofsRichtung(string $track): ?float
    {
        // NUR DIESELBE EBENE: In Osnabrück kreuzen sich zwei Strecken, oben
        // liegen 11 bis 14 quer zu 2 bis 5.
        $ebene = fn(string $gleis) => $this->data['nodes'][$this->data['tracks'][$gleis] ?? ''][2] ?? null;
        $eigene = $ebene($track);
        $grad = [];
        foreach ($this->seiten as $gleis => $s) {
            // S-Bahn im Tunnel (Frankfurt 101-104) zählt nicht mit.
            if (is_array($s) && is_numeric($s[0] ?? null) && (int) $gleis < 100
                && ($ebene((string) $gleis) ?? $eigene) == $eigene) {
                $grad[] = fmod((float) $s[0], 180.0);
            }
        }
        if (count($grad) < 3) {
            return null;
        }
        $bezug = $grad[0];
        $summe = 0.0;
        foreach ($grad as $g) {
            $d = fmod($g - $bezug + 270.0, 180.0) - 90.0;   // -90 .. 90
            if (abs($d) > 12) {
                return null;
            }
            $summe += $d;
        }
        return fmod($bezug + $summe / count($grad) + 360.0, 360.0);
    }

    /**
     * Die Richtung, in der sich eine Punktwolke streckt (Hauptachse), in Grad.
     * null, wenn sie zu kurz (unter 40 m) oder kaum länger als breit ist.
     */
    private static function laengsachse(array $punkte): ?float
    {
        $n = count($punkte);
        if ($n < 4) {
            return null;
        }
        $kx = cos(deg2rad((float) $punkte[0][0]));
        $xy = array_map(static fn(array $p): array => [
            ((float) $p[1] - (float) $punkte[0][1]) * 111320 * $kx,
            ((float) $p[0] - (float) $punkte[0][0]) * 111320,
        ], $punkte);
        $mx = array_sum(array_column($xy, 0)) / $n;
        $my = array_sum(array_column($xy, 1)) / $n;
        [$xx, $yy, $xyS] = [0.0, 0.0, 0.0];
        foreach ($xy as [$x, $y]) {
            $xx += ($x - $mx) ** 2;
            $yy += ($y - $my) ** 2;
            $xyS += ($x - $mx) * ($y - $my);
        }
        $w = atan2(2 * $xyS, $xx - $yy) / 2;
        $laengs = array_map(static fn(array $p): float => $p[0] * cos($w) + $p[1] * sin($w), $xy);
        $quer = array_map(static fn(array $p): float => $p[1] * cos($w) - $p[0] * sin($w), $xy);
        $l = max($laengs) - min($laengs);
        if ($l < 40 || $l < 3 * (max($quer) - min($quer))) {
            return null;
        }
        return fmod(450.0 - rad2deg($w), 360.0);
    }

    /** Kleinster Abstand zweier Strecken in der Ebene (Meter). */
    private static function streckenAbstand(array $p1, array $p2, array $q1, array $q2): float
    {
        $punkt = static function (array $p, array $a, array $b): float {
            $dx = $b[0] - $a[0];
            $dy = $b[1] - $a[1];
            $l = $dx * $dx + $dy * $dy;
            $f = $l > 0 ? max(0.0, min(1.0, (($p[0] - $a[0]) * $dx + ($p[1] - $a[1]) * $dy) / $l)) : 0.0;
            return hypot($p[0] - ($a[0] + $f * $dx), $p[1] - ($a[1] + $f * $dy));
        };
        $kreuz = static fn(array $a, array $b, array $c): float => ($b[0] - $a[0]) * ($c[1] - $a[1]) - ($b[1] - $a[1]) * ($c[0] - $a[0]);
        if ($kreuz($p1, $p2, $q1) * $kreuz($p1, $p2, $q2) < 0 && $kreuz($q1, $q2, $p1) * $kreuz($q1, $q2, $p2) < 0) {
            return 0.0;
        }
        return min($punkt($p1, $q1, $q2), $punkt($p2, $q1, $q2), $punkt($q1, $p1, $p2), $punkt($q2, $p1, $p2));
    }

    /**
     * Kreuzt die Strecke $a -> $b (gleiche Ebene) die Schiene eines
     * Nachbargleises? Die Schiene: Gleispunkt und Richtung aus exit_sides.json,
     * so weit, wie seine Einstiegspunkte reichen (plus 10 m).
     */
    private function kreuztGleis(string $eigenes, array $a, array $b): bool
    {
        $kx = cos(deg2rad((float) $a[0]));
        $xy = static fn($p): array => [((float) $p[1] - (float) $a[1]) * 111320 * $kx, ((float) $p[0] - (float) $a[0]) * 111320];
        [$bx, $by] = $xy($b);
        foreach ($this->data['tracks'] as $track => $id) {
            $track = (string) $track;
            $g = $this->data['nodes'][$id] ?? null;
            $s = $this->seiten[$track] ?? null;
            if ($track === $eigenes || $g === null || !is_array($s) || !is_numeric($s[0] ?? null)
                || abs((float) $g[2] - (float) $a[2]) > 0.01) {
                continue;
            }
            $w = deg2rad((float) $s[0]);
            [$ux, $uy] = [sin($w), cos($w)];
            [$gx, $gy] = $xy($g);
            // Abstand quer zur Schiene, an beiden Enden der Strecke.
            $qa = (0 - $gx) * $uy - (0 - $gy) * $ux;
            $qb = ($bx - $gx) * $uy - ($by - $gy) * $ux;
            // Ein Nachbargleis, gleich daneben und gleichlaufend, deutlich
            // überquert - nicht das Gleis gegenüber am selben Bahnsteig.
            // Weit weg laufende Gleise (Weichen, Bogen) zählen nicht: ihre
            // Linie aus einer Richtung stimmt dort nicht.
            $dw = abs(fmod(abs((float) $s[0] - (float) ($this->seiten[$eigenes][0] ?? $s[0])) + 90, 180) - 90);
            if ($qa * $qb >= 0 || abs($qa) < 4 || abs($qa) > 20 || abs($qb) < 4 || $dw > 15
                || ($this->partner[$eigenes] ?? null) === $track) {
                continue;
            }
            $f = $qa / ($qa - $qb);
            $t = ($f * $bx - $gx) * $ux + ($f * $by - $gy) * $uy;
            [$von, $bis] = [-10.0, 10.0];
            foreach ($this->data['edges'] as $e) {
                if (($e['kind'] ?? '') === 'board' && ($e['a'] === $id || $e['b'] === $id)) {
                    [$px, $py] = $xy($this->data['nodes'][$e['a'] === $id ? $e['b'] : $e['a']]);
                    $tp = ($px - $gx) * $ux + ($py - $gy) * $uy;
                    [$von, $bis] = [min($von, $tp - 10), max($bis, $tp + 10)];
                }
            }
            if ($t >= $von && $t <= $bis) {
                return true;
            }
        }
        return false;
    }

    /**
     * Liegt $p auf einem anderen Bahnsteig? Ja, wenn ein Einstieg eines
     * anderen Gleises (der nicht auch einer von $eigenes ist) mehr als 3 m
     * näher liegt als der nächste eigene - auf derselben Ebene.
     */
    private function andererBahnsteig(string $eigenes, array $p): bool
    {
        $gleis = $this->data['tracks'][$eigenes] ?? null;
        $kx = cos(deg2rad((float) $p[0]));
        $eigen = [];
        $fremd = [];
        foreach ($this->data['edges'] as $e) {
            if (($e['kind'] ?? '') !== 'board') {
                continue;
            }
            [$g, $n] = str_starts_with($e['a'], 'G') ? [$e['a'], $e['b']] : [$e['b'], $e['a']];
            if ($g === $gleis) {
                $eigen[$n] = true;
            } else {
                $fremd[$n] = true;
            }
        }
        $nah = function (array $ids) use ($p, $kx): float {
            $best = INF;
            foreach (array_keys($ids) as $id) {
                $n = $this->data['nodes'][$id] ?? null;
                if ($n !== null && abs((float) $n[2] - (float) $p[2]) < 0.01) {
                    $best = min($best, hypot(((float) $n[0] - (float) $p[0]) * 111320, ((float) $n[1] - (float) $p[1]) * 111320 * $kx));
                }
            }
            return $best;
        };
        $dEigen = $nah($eigen);
        $dFremd = $nah(array_diff_key($fremd, $eigen));
        return $dFremd + 3 < $dEigen;
    }

    /**
     * Wo im Zug liegt der Weg? "vorne", "mitte" oder "hinten" - gemessen
     * entlang des Bahnsteigs, bezogen auf die Fahrtrichtung. $richtung ist
     * ein Punkt in Fahrtrichtung (beim Ankommen: der Halt davor, dann mit
     * $herkunft = true, denn der Zug fährt von dort weg).
     *
     * @param array{0:float,1:float} $punkt  wo der Weg den Bahnsteig verlässt
     * @param array{0:float,1:float} $richtung
     */
    public function trainPart(string $track, array $punkt, array $richtung, bool $herkunft): ?string
    {
        $gleis = $this->data['tracks'][$track] ?? null;
        $g = $gleis === null ? null : ($this->data['nodes'][$gleis] ?? null);
        if ($g === null) {
            return null;
        }
        $nah = [];
        foreach ($this->data['edges'] as $e) {
            if (($e['kind'] ?? '') === 'board' && ($e['a'] === $gleis || $e['b'] === $gleis)) {
                $nah[] = $this->data['nodes'][$e['a'] === $gleis ? $e['b'] : $e['a']];
            }
        }
        if (count($nah) < 2) {
            return null;
        }
        $kx = cos(deg2rad((float) $g[0]));
        $xy = static fn($p): array => [((float) $p[1] - (float) $g[1]) * 111320 * $kx, ((float) $p[0] - (float) $g[0]) * 111320];
        // Achse: die zwei Einstiegspunkte, die am weitesten auseinanderliegen.
        $best = 0.0;
        $u = null;
        foreach ($nah as $i => $p) {
            foreach (array_slice($nah, $i + 1) as $q) {
                [$px, $py] = $xy($p);
                [$qx, $qy] = $xy($q);
                $d = hypot($qx - $px, $qy - $py);
                if ($d > $best) {
                    $best = $d;
                    $u = [($qx - $px) / $d, ($qy - $py) / $d];
                }
            }
        }
        if ($u === null || $best < 60) {
            return null; // kurzer Bahnsteig: vorne/hinten sagt nichts
        }
        $t = static fn(array $p) => $p[0] * $u[0] + $p[1] * $u[1];
        $ts = array_map(static fn($p) => $t($xy($p)), $nah);
        [$lo, $hi] = [min($ts), max($ts)];
        $r = ($t($xy($punkt)) - $lo) / max(1.0, $hi - $lo);
        // Fahrtrichtung entlang der Achse.
        $fahrt = $t($xy($richtung)) * ($herkunft ? -1 : 1);
        if (abs($fahrt) < 1) {
            return null;
        }
        $vorn = $fahrt > 0 ? $r : 1 - $r;
        return $vorn >= 0.62 ? 'vorne' : ($vorn <= 0.38 ? 'hinten' : 'mitte');
    }

    private function point(string $id): array
    {
        $n = $this->data['nodes'][$id];
        return [(float) $n[0], (float) $n[1], $n[2]];
    }

    /** Aufschlag, wenn der Weg eine Rolltreppe gegen ihre Fahrtrichtung nähme. */
    private const GEGEN_ROLLTREPPE_S = 600.0;

    private function seconds(array $e): float
    {
        // EINSTEIGEN kostet den halben Gang vom Gleispunkt (Zugmitte) zum
        // Einstiegspunkt: Man kann an jeder Tür aussteigen, aber der Weg auf
        // dem Bahnsteig zählt mit. Vorher kostete es nichts - die Suche nahm
        // gleichgültig den Abgang am anderen Ende des Bahnsteigs (Baden CH:
        // 280 m Bahnsteig statt der Unterführung gleich nebenan).
        if (($e['kind'] ?? '') === 'board') {
            return 0.5 * $this->length($e) / self::SPEED;
        }
        $s = $this->length($e) / self::SPEED;
        // EINE TREPPE IN STÜCKEN ist eine Treppe: OSM zerlegt manche an jedem
        // Absatz (Köln Hbf: Ebene 1 → 0,7 → 0,3 → 0). Jedes Stück zählte wie
        // ein ganzes Stockwerk, und der Weg ging lieber den Bahnsteig hinunter
        // zur Rolltreppe und unten wieder zurück.
        $hoehe = abs((float) $this->data['nodes'][$e['a']][2] - (float) $this->data['nodes'][$e['b']][2]);
        $anteil = $hoehe > 0 && $hoehe < 1 ? $hoehe : 1;
        // EINE RAMPE (Fußweg über zwei Ebenen) kostet so viel wie eine Treppe.
        // Ohne Aufschlag lief der Weg in Fulda 30 m weiter, nur um die Rampe
        // statt der Treppe zu nehmen.
        $art = ($e['kind'] ?? 'walk') === 'walk' && $hoehe > 0 ? 'ramp' : ($e['kind'] ?? 'walk');
        return $s + (self::LEVEL_CHANGE_S[$art] ?? 0) * $anteil;
    }

    private function length(array $e): float
    {
        $pts = array_merge([$this->data['nodes'][$e['a']]], $e['via'] ?? [], [$this->data['nodes'][$e['b']]]);
        $m = 0.0;
        for ($i = 1; $i < count($pts); $i++) {
            $kx = cos(deg2rad(((float) $pts[$i][0] + (float) $pts[$i - 1][0]) / 2));
            $m += hypot(((float) $pts[$i][0] - (float) $pts[$i - 1][0]) * 111320,
                ((float) $pts[$i][1] - (float) $pts[$i - 1][1]) * 111320 * $kx);
        }
        return $m;
    }
}
