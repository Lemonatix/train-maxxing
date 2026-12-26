<?php
/**
 * Bausteine für den Begleiter, "Wie weit komme ich?" und den Zeitraffer:
 * was entlang einer Strecke zu sehen ist, wie hoch sie liegt, wo Tunnel sind.
 *
 * QUELLEN, alle ohne Schlüssel:
 *   - Sehenswertes: Wikidata (CC0)
 *   - Tunnel: OpenStreetMap über Overpass (ODbL)
 *   - Höhen: Open-Meteo, Copernicus-Höhenmodell (CC BY 4.0)
 */
final class Extras
{
    /** Höhenpunkte je Strecke - so viele nimmt Open-Meteo auf einmal. */
    public const HEIGHTS = 100;

    /**
     * Was aus dem Zugfenster auffällt: Wikidata-Klasse => [Art, Sichtweite in
     * km]. Die Sichtweite ist grob: ein Berg ragt heraus, eine Kirche
     * verschwindet nach ein paar Kilometern hinter dem nächsten Haus.
     */
    private const KINDS = [
        'Q8502' => ['berg', 25], 'Q46831' => ['berg', 25], 'Q8072' => ['berg', 25],
        'Q23413' => ['burg', 7], 'Q751876' => ['schloss', 4], 'Q16560' => ['schloss', 4], 'Q57831' => ['burg', 6],
        'Q17715832' => ['burg', 5], 'Q23397' => ['see', 6], 'Q131681' => ['see', 5],
        'Q2977' => ['kirche', 7], 'Q56242215' => ['kirche', 7], 'Q163687' => ['kirche', 4], 'Q16970' => ['kirche', 3], 'Q44613' => ['kloster', 4],
        'Q11166728' => ['turm', 12], 'Q1440476' => ['turm', 6], 'Q12518' => ['turm', 4],
        'Q483110' => ['stadion', 3], 'Q1154710' => ['stadion', 3],
        'Q12323' => ['staumauer', 5], 'Q134447' => ['kraftwerk', 10], 'Q200141' => ['kraftwerk', 6],
        'Q12280' => ['bruecke', 2], 'Q537127' => ['bruecke', 2], 'Q1068842' => ['bruecke', 2], 'Q12570' => ['bruecke', 3],
        'Q181348' => ['bruecke', 2], 'Q976622' => ['bruecke', 2], self::RAIL_BRIDGE => ['bruecke', 2], 'Q570116' => ['ort', 2],
        // Rheinfall, Völkerschlachtdenkmal, Walhalla, Mainau, Grossmünster,
        // Völklinger Hütte, Bastei, Holstentor, Reichstag - sie fehlten lange,
        // weil ihre Art hier nicht stand.
        'Q34038' => ['wasserfall', 2.5],
        'Q4989906' => ['denkmal', 4], 'Q575759' => ['denkmal', 4], 'Q1516079' => ['denkmal', 3],
        'Q1721546' => ['denkmal', 10], 'Q1046088' => ['denkmal', 6],
        'Q23442' => ['insel', 4], 'Q202199' => ['insel', 4],
        'Q56242063' => ['kirche', 4], 'Q56242235' => ['kirche', 7],
        'Q10832530' => ['industrie', 3], 'Q962715' => ['industrie', 4], 'Q1569871' => ['industrie', 3],
        'Q631305' => ['berg', 6], 'Q3618634' => ['berg', 25], 'Q12059057' => ['berg', 25],
        'Q82117' => ['burg', 1.5], 'Q7138926' => ['schloss', 2], 'Q14908' => ['staumauer', 4],
    ];

    /**
     * Orte des NS-Terrors stehen in Wikidata auch als "Schloss" oder "Burg",
     * Mahnmale als "Denkmal". Neben "Burg Teck, in 4 Minuten rechts" haben sie nichts verloren.
     */
    private const NOT_A_SIGHT = '/t(ö|oe)tungsanstalt|konzentrationslager|vernichtungslager|\bKZ\b|gefängnis|justizvollzug|hinrichtung|massaker|mahnmal|ermordet|holocaust|scho?ah?\b|deport|stolperstein|stalin-?denkmal|opfer (?:des|der|von)/iu';

    /**
     * Eisenbahnbrücken haben eigene Regeln: Die Filstalbrücke, 85 m hoch,
     * steht in nur zwei Sprachen in Wikipedia. Auffällig sind sie trotzdem,
     * erst recht, wenn man selbst darüberfährt.
     */
    private const RAIL_BRIDGE = 'Q1210334';
    /**
     * So nah an der eigenen Strecke heißt: man fährt darüber (in km). Bei
     * hohen Talbrücken mehr: der Punkt der Filstalbrücke liegt 317 m neben
     * der Linie, und eine zweite so hohe steht kaum daneben.
     */
    private const ON_LINE_KM = 0.15;
    private const ON_LINE_HIGH_KM = 0.4;

    /** Eine Kirche in drei Sprachen ist noch keine Sehenswürdigkeit. */
    private const MIN_LINKS = 8;
    private const MIN_LINKS_CHURCH = 14;
    /** Ein Goethe-Denkmal im Park sieht vom Zug aus niemand. */
    private const MIN_LINKS_MONUMENT = 15;

    /**
     * Sehenswertes in einem Feld von einem Grad Breite und Länge.
     *
     * In festen Feldern gefragt, damit alle Strecken durch dieselbe Gegend
     * denselben Eintrag im Zwischenspeicher treffen.
     */
    public static function sightsQuery(int $lat, int $lon): string
    {
        $arten = implode(', ', array_map(static fn(string $q) => 'wd:' . $q, array_keys(self::KINDS)));
        // OHNE OPTIMIERER, in dieser Reihenfolge: erst das Feld, dann die
        // Bekanntheit, dann die Art. Wikidata selbst fing bei den Arten an
        // (alle Kirchen der Welt) und brauchte 23 statt einer Sekunde.
        return 'SELECT ?i ?n ?c ?s ?h ?t ?hoch ?lang ?ende WHERE { hint:Query hint:optimizer "None" .'
            . ' SERVICE wikibase:box { ?i wdt:P625 ?c .'
            . " bd:serviceParam wikibase:cornerSouthWest \"Point($lon $lat)\"^^geo:wktLiteral ."
            . ' bd:serviceParam wikibase:cornerNorthEast "Point(' . ($lon + 1) . ' ' . ($lat + 1) . ')"^^geo:wktLiteral . }'
            . ' ?i wikibase:sitelinks ?s . FILTER(?s >= 1)'
            . " ?i wdt:P31 ?t . FILTER(?t IN ($arten))"
            . ' FILTER(?s >= ' . self::MIN_LINKS . ' || ?t = wd:' . self::RAIL_BRIDGE . ')'
            . ' ?i rdfs:label ?n FILTER(LANG(?n) = "de")'
            . ' OPTIONAL { ?i schema:description ?h FILTER(LANG(?h) = "de") }'
            . ' OPTIONAL { ?i wdt:P2048 ?hoch } OPTIONAL { ?i wdt:P2043 ?lang } OPTIONAL { ?i wdt:P576 ?ende }'
            . '} LIMIT 900';
    }

    /**
     * Der Name, wie man ihn sagt - ohne Zusätze in Klammern und ohne Land:
     * "Filstalbrücke (Neubaustrecke Wendlingen–Ulm)", "Benediktinerkloster
     * Rheinau, Schweiz" oder "Ehemalige Benediktinerabtei Allerheiligen
     * (Kloster/Klosterkirche, Erhard- und Michaeliskapelle, ...)".
     */
    public static function shortName(string $name): string
    {
        $kurz = trim((string) preg_replace(['/\s*\([^()]*(?:\([^()]*\)[^()]*)*\)\s*$/u', '/,\s*(?:Schweiz|Deutschland|Österreich)$/u'], '', $name));
        return $kurz !== '' ? $kurz : $name;
    }

    /**
     * Die Antwort von Wikidata auf das Nötige gekürzt, jede Stelle einmal.
     *
     * @return array<int,array{id:string,name:string,lat:float,lon:float,kind:string,reach:int|float,rank:int,text:string,over:int|float}>
     */
    public static function parseSights(array $json): array
    {
        $out = [];
        foreach ($json['results']['bindings'] ?? [] as $b) {
            $id   = basename((string) ($b['i']['value'] ?? ''));
            $art  = self::KINDS[basename((string) ($b['t']['value'] ?? ''))] ?? null;
            $name = trim((string) ($b['n']['value'] ?? ''));
            if ($art === null || $name === '' || !preg_match('/Point\((-?[\d.]+) (-?[\d.]+)\)/i', (string) ($b['c']['value'] ?? ''), $m)) {
                continue;
            }
            if (preg_match(self::NOT_A_SIGHT, $name . ' ' . ($b['h']['value'] ?? ''))) {
                continue;
            }
            $name = self::shortName($name);
            $rang = (int) ($b['s']['value'] ?? 0);
            if ($art[0] === 'kirche' && $art[1] < 7 && $rang < self::MIN_LINKS_CHURCH) {
                continue;
            }
            // Abgerissen sind Stalin- und Lenindenkmal. Nur hier geprüft: ein
            // aufgelöstes Kloster steht meist noch.
            if ($art[0] === 'denkmal' && (isset($b['ende']) || ($art[1] <= 4 && $rang < self::MIN_LINKS_MONUMENT))) {
                continue;
            }
            $text = trim((string) ($b['h']['value'] ?? ''));
            $over = 0;
            if ($art[0] === 'bruecke') {
                $hoch = (float) ($b['hoch']['value'] ?? 0);
                $lang = (float) ($b['lang']['value'] ?? 0);
                if ($rang < self::MIN_LINKS) {
                    if ($rang < 2 && $hoch < 25 && $lang < 400) {
                        continue;
                    }
                    // Die übrigen nur, wenn man darüberfährt.
                    $art[1] = $hoch >= 25 || $rang >= 4 ? 2 : self::ON_LINE_KM;
                }
                if (basename((string) $b['t']['value']) === self::RAIL_BRIDGE) {
                    $over = $hoch >= 25 ? self::ON_LINE_HIGH_KM : self::ON_LINE_KM;
                }
                $masse = array_filter([$hoch >= 10 && $hoch < 400 ? round($hoch) . ' m hoch' : '', $lang >= 50 && $lang < 20000 ? round($lang) . ' m lang' : '']);
                // Teilen sich Bahn und Autobahn einen Eintrag, passt dessen Text nicht zum Zug.
                $text = implode(', ', $masse) ?: ($over > 0 && preg_match('/autobahn|straßen/iu', $text) ? '' : $text);
            }
            // Ein Hügel, den kaum jemand kennt, ist auch nicht weit zu sehen.
            if ($art[0] === 'berg') {
                $art[1] = max(6, min($art[1], $rang));
            }
            // Dieselbe Stelle in zwei Klassen (Burg und Burgruine): die weiter sichtbare gilt.
            // Bahnbrücke bleibt sie, auch wenn sie zuerst als Viadukt kam.
            $over = max($over, $out[$id]['over'] ?? 0);
            if (isset($out[$id])) {
                $out[$id]['over'] = $over;
            }
            if (isset($out[$id]) && $out[$id]['reach'] >= $art[1]) {
                continue;
            }
            $out[$id] = [
                'id' => $id, 'name' => $name, 'lat' => round((float) $m[2], 5), 'lon' => round((float) $m[1], 5),
                'kind' => $art[0], 'reach' => $art[1], 'rank' => $rang,
                'text' => $text, 'over' => $over,
            ];
        }
        return array_values($out);
    }

    /**
     * Tunnel der Hauptgleise entlang einer Linie. Lange Tunnel stehen in OSM
     * in Stücken; zusammengesetzt wird im Browser, der die Strecke kennt.
     *
     * @param array<int,array{0:float,1:float}> $line
     */
    public static function tunnelQuery(array $line): string
    {
        $pts = implode(',', array_map(static fn(array $p) => sprintf('%.4f,%.4f', $p[0], $p[1]), $line));
        // Zwei genaue Abfragen statt einer mit Mustern: 0,2 statt 30 Sekunden.
        $teil = static fn(string $art) => "way[\"railway\"=\"rail\"][\"tunnel\"=\"yes\"][\"usage\"=\"$art\"](around:350,$pts);";
        return '[out:json][timeout:25];(' . $teil('main') . $teil('branch') . ');out tags geom qt 600;';
    }

    /** @return array<int,array{name:string,a:array,b:array,len:int}> */
    public static function parseTunnels(array $elements): array
    {
        $out = [];
        foreach ($elements as $e) {
            $g = $e['geometry'] ?? [];
            if (count($g) < 2) {
                continue;
            }
            $len = 0.0;
            for ($i = 1, $n = count($g); $i < $n; $i++) {
                $len += Walks::distance((float) $g[$i - 1]['lat'], (float) $g[$i - 1]['lon'], (float) $g[$i]['lat'], (float) $g[$i]['lon']);
            }
            $z = $g[count($g) - 1];
            $out[] = [
                'name' => trim((string) ($e['tags']['tunnel:name'] ?? $e['tags']['name'] ?? '')),
                'a'    => [round((float) $g[0]['lat'], 5), round((float) $g[0]['lon'], 5)],
                'b'    => [round((float) $z['lat'], 5), round((float) $z['lon'], 5)],
                'len'  => (int) round($len),
            ];
        }
        return $out;
    }

    /**
     * `$n` Punkte in gleichen Abständen auf der Linie, Anfang und Ende dabei.
     *
     * @param array<int,array{0:float,1:float}> $line
     * @return array<int,array{0:float,1:float}>
     */
    public static function sample(array $line, int $n): array
    {
        $bei = [0.0];
        for ($i = 1, $c = count($line); $i < $c; $i++) {
            $bei[] = $bei[$i - 1] + Walks::distance($line[$i - 1][0], $line[$i - 1][1], $line[$i][0], $line[$i][1]);
        }
        $ende = $bei[count($bei) - 1];
        $out = [];
        $k = 1;
        for ($i = 0; $i < $n; $i++) {
            $s = $ende * $i / ($n - 1);
            while ($k < count($line) - 1 && $bei[$k] < $s) {
                $k++;
            }
            $lang = $bei[$k] - $bei[$k - 1];
            $f = $lang > 0 ? max(0.0, min(1.0, ($s - $bei[$k - 1]) / $lang)) : 0.0;
            $out[] = [
                round($line[$k - 1][0] + ($line[$k][0] - $line[$k - 1][0]) * $f, 5),
                round($line[$k - 1][1] + ($line[$k][1] - $line[$k - 1][1]) * $f, 5),
            ];
        }
        return $out;
    }
}
