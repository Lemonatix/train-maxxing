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
        'Q12280' => ['bruecke', 2], 'Q570116' => ['ort', 2],
    ];

    /**
     * Orte des NS-Terrors stehen in Wikidata auch als "Schloss" oder "Burg".
     * Neben "Burg Teck, in 4 Minuten rechts" haben sie nichts verloren.
     */
    private const NOT_A_SIGHT = '/t(ö|oe)tungsanstalt|konzentrationslager|vernichtungslager|\bKZ\b|gefängnis|justizvollzug|hinrichtung|massaker/iu';

    /** Eine Kirche in drei Sprachen ist noch keine Sehenswürdigkeit. */
    private const MIN_LINKS = 8;
    private const MIN_LINKS_CHURCH = 14;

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
        return 'SELECT ?i ?n ?c ?s ?h ?t WHERE { hint:Query hint:optimizer "None" .'
            . ' SERVICE wikibase:box { ?i wdt:P625 ?c .'
            . " bd:serviceParam wikibase:cornerSouthWest \"Point($lon $lat)\"^^geo:wktLiteral ."
            . ' bd:serviceParam wikibase:cornerNorthEast "Point(' . ($lon + 1) . ' ' . ($lat + 1) . ')"^^geo:wktLiteral . }'
            . ' ?i wikibase:sitelinks ?s . FILTER(?s >= ' . self::MIN_LINKS . ')'
            . " ?i wdt:P31 ?t . FILTER(?t IN ($arten))"
            . ' ?i rdfs:label ?n FILTER(LANG(?n) = "de")'
            . ' OPTIONAL { ?i schema:description ?h FILTER(LANG(?h) = "de") }'
            . '} LIMIT 600';
    }

    /**
     * Die Antwort von Wikidata auf das Nötige gekürzt, jede Stelle einmal.
     *
     * @return array<int,array{id:string,name:string,lat:float,lon:float,kind:string,reach:int,rank:int,text:string}>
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
            $rang = (int) ($b['s']['value'] ?? 0);
            if ($art[0] === 'kirche' && $art[1] < 7 && $rang < self::MIN_LINKS_CHURCH) {
                continue;
            }
            // Ein Hügel, den kaum jemand kennt, ist auch nicht weit zu sehen.
            if ($art[0] === 'berg') {
                $art[1] = max(6, min($art[1], $rang));
            }
            // Dieselbe Stelle in zwei Klassen (Burg und Burgruine): die weiter sichtbare gilt.
            if (isset($out[$id]) && $out[$id]['reach'] >= $art[1]) {
                continue;
            }
            $out[$id] = [
                'id' => $id, 'name' => $name, 'lat' => round((float) $m[2], 5), 'lon' => round((float) $m[1], 5),
                'kind' => $art[0], 'reach' => $art[1], 'rank' => $rang,
                'text' => trim((string) ($b['h']['value'] ?? '')),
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
