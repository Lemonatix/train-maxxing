<?php
/**
 * Verbindungssuche: handleJourneys und alles, was die Treffer danach anreichert (Gleise, Ausstiegsseite, Umstiege, Preise der DB).
 *
 * Eingebunden von api/index.php; die Funktionen sind global wie vorher dort.
 */

/**
 * Gleise der Münchner U-Bahn aus der MVG-Abfahrtstafel.
 *
 * Die DB nennt für U-Bahn-Abschnitte kein Gleis (Garching -> Hbf: U6, U5,
 * beide ohne), die MVG-Tafel schon. Am Einstieg findet sich die Bahn über
 * Linie und Planminute, am Ausstieg über dieselbe Fahrtnummer - ihre
 * Abfahrt dort ist die Ankunft. An einer Endstation fährt sie nicht weiter;
 * dort gilt das Gleis, von dem die Linie danach wieder abfährt, wenn es
 * eindeutig ist (siehe unten).
 *
 * Nur für die nächsten drei Stunden: weiter reicht die Tafel nicht. Je
 * Haltestelle und 10-Minuten-Fenster eine Tafel (nur U-Bahn), eine Minute
 * gemerkt, alle parallel.
 */
function withMvgPlatforms(Http $http, array $config, Cache $cache, array $journeys): array
{
    if (($config['providers']['mvg']['enabled'] ?? false) !== true) {
        return $journeys;
    }
    $mvg = new Mvg($http, $config['providers']['mvg']);
    $jetzt = time();
    $norm = static fn($l): string => mb_strtolower(str_replace(' ', '', (string) $l));
    $istU = static fn(array $l): bool => ($l['mode'] ?? '') === 'train'
        && (strtoupper(trim((string) ($l['category'] ?? ''))) === 'U' || preg_match('/^U\s*\d/i', (string) ($l['line'] ?? $l['name'] ?? '')));

    // Die U-Bahn-Haltestelle der MVG zu einem Halt (30 Tage gemerkt).
    $gidOf = static function (array $o) use ($mvg, $cache): ?string {
        if (!is_numeric($o['lat'] ?? null) || !is_numeric($o['lon'] ?? null)
            || !Mvg::inArea((float) $o['lat'], (float) $o['lon'])) {
            return null;
        }
        $ukey = sprintf('mvgustation:%.4f,%.4f', $o['lat'], $o['lon']);
        $hit = $cache->get($ukey, 30 * 86400);
        if (is_array($hit)) {
            return $hit['gid'] !== '' ? $hit['gid'] : null;
        }
        $gid = $mvg->nearestWith((float) $o['lat'], (float) $o['lon']);
        $cache->set($ukey, ['gid' => $gid ?? '']);
        return $gid;
    };

    // 1. Welche Seiten brauchen ein Gleis, und welche Tafel dafür?
    $offen = [];   // [i, k, seite, tafel, zeit]
    $tafeln = [];  // tafel => [gid, versatz]
    $fern = [];    // "i:k" => [von, nach, Abfahrt] - weiter weg als die Tafel reicht
    foreach ($journeys as $i => $j) {
        foreach ($j['legs'] ?? [] as $k => $l) {
            if (!$istU($l)) {
                continue;
            }
            // WEITER ALS DREI STUNDEN reicht die Tafel nicht. Dann fragt die
            // MVG-Routensuche dieselbe Fahrt an - sie nennt die Gleise aus
            // dem Fahrplan, an Ein- und Ausstieg. Vorher fehlten sie bei
            // jeder Suche für später (Garching -> Hbf am Nachmittag).
            $ab = strtotime((string) ($l['departure'] ?? ''));
            $fehlt = trim((string) ($l['from']['platform'] ?? '')) === '' || trim((string) ($l['to']['platform'] ?? '')) === '';
            if ($fehlt && $ab !== false && $ab > $jetzt + 3 * 3600 && $ab < $jetzt + 14 * 86400) {
                $von = $gidOf($l['from'] ?? []);
                $nach = $gidOf($l['to'] ?? []);
                if ($von !== null && $nach !== null && $von !== $nach) {
                    $fern["$i:$k"] = [$von, $nach, $ab];
                }
                continue;
            }
            foreach (['from' => 'departure', 'to' => 'arrival'] as $seite => $feld) {
                $o = $l[$seite] ?? [];
                $t = strtotime((string) ($l[$feld] ?? $o[$feld] ?? ''));
                if (trim((string) ($o['platform'] ?? '')) !== '' || $t === false
                    || $t < $jetzt - 300 || $t > $jetzt + 3 * 3600) {
                    continue;
                }
                $gid = $gidOf($o);
                if ($gid === null) {
                    continue;
                }
                $versatz = intdiv(max(0, intdiv($t - $jetzt, 60) - 2), 10) * 10;
                $tafel = "$gid@$versatz";
                $tafeln[$tafel] = [$gid, $versatz];
                $offen[] = [$i, $k, $seite, $tafel, $t];
            }
        }
    }
    $journeys = mvgPlatformsFromRoutes($mvg, $cache, $journeys, $fern, $norm);
    if ($offen === []) {
        return $journeys;
    }

    // 2. Tafeln holen (gemerkte zuerst).
    $daten = [];
    $fehlt = [];
    foreach ($tafeln as $tafel => $q) {
        $hit = $cache->get('mvgboardu:' . $tafel, 60);
        if (is_array($hit)) {
            $daten[$tafel] = $hit;
        } else {
            $fehlt[$tafel] = $q;
        }
    }
    foreach ($mvg->boards($fehlt) as $tafel => $liste) {
        if ($liste !== null) {
            $cache->set('mvgboardu:' . $tafel, $liste);
            $daten[$tafel] = $liste;
        }
    }

    // 3. Zuordnen: erst die Einstiege (sie liefern die Fahrtnummer), dann die Ausstiege.
    $fahrt = []; // "i:k" => tripCode
    usort($offen, static fn($a, $b) => ($a[2] === 'from' ? 0 : 1) <=> ($b[2] === 'from' ? 0 : 1));
    foreach ($offen as [$i, $k, $seite, $tafel, $t]) {
        $linie = $norm($journeys[$i]['legs'][$k]['line'] ?? $journeys[$i]['legs'][$k]['name'] ?? '');
        // Richtung zählt: an Odeonsplatz fährt die U5 nach Laimer Platz
        // (Gl. 1) und nach Neuperlach Süd (Gl. 2) eine Minute auseinander.
        $richtung = $norm($journeys[$i]['legs'][$k]['direction'] ?? '');
        $code = $fahrt["$i:$k"] ?? null;
        $treffer = null;
        foreach ($daten[$tafel] ?? [] as $d) {
            if ($norm($d['line'] ?? '') !== $linie || ($d['platform'] ?? null) === null) {
                continue;
            }
            if ($seite === 'to' && $code !== null && ($d['tripCode'] ?? '') !== '' && $d['tripCode'] !== $code) {
                continue;
            }
            $dRichtung = $norm($d['direction'] ?? '');
            if ($code === null && $richtung !== '' && $dRichtung !== ''
                && !str_contains($richtung, $dRichtung) && !str_contains($dRichtung, $richtung)) {
                continue;
            }
            $p = strtotime((string) ($d['planned'] ?? ''));
            if ($p !== false && abs($p - $t) <= ($seite === 'from' ? 90 : 150)) {
                $treffer = $d;
                break;
            }
        }
        // AN DER ENDSTATION fährt die Bahn nicht weiter und steht deshalb
        // nicht auf der Tafel - die U6 nach Klinikum Großhadern hatte nie
        // ein Endgleis. Sie wendet dort aber und fährt vom selben Gleis
        // wieder ab. Fahren alle Bahnen der Linie in der Viertelstunde nach
        // der Ankunft vom selben Gleis (Großhadern: immer Gl. 1), ist es
        // dieses. Wechseln sie (Garching-Forschungszentrum im dichten Takt:
        // 1, 2, 1, 2), bleibt das Gleis offen - lieber keins als ein
        // falsches.
        if ($treffer === null && $seite === 'to') {
            $gleise = [];
            foreach ($daten[$tafel] ?? [] as $d) {
                $p = strtotime((string) ($d['planned'] ?? ''));
                if ($norm($d['line'] ?? '') === $linie && ($d['platform'] ?? null) !== null
                    && $p !== false && $p >= $t && $p <= $t + 15 * 60) {
                    $gleise[(string) $d['platform']] = $d;
                }
            }
            if (count($gleise) === 1) {
                $treffer = reset($gleise);
            }
        }
        if ($treffer === null) {
            continue;
        }
        if ($seite === 'from' && ($treffer['tripCode'] ?? '') !== '') {
            $fahrt["$i:$k"] = (string) $treffer['tripCode'];
        }
        $journeys[$i]['legs'][$k][$seite]['platform'] = (string) $treffer['platform'];
        $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'mvg';
    }
    return $journeys;
}

/**
 * U-Bahn-Gleise aus der MVG-Routensuche, für Fahrten jenseits der Tafel.
 *
 * Je Abschnitt eine Suche von seiner Einstiegs- zu seiner Ausstiegs-
 * haltestelle zur Abfahrtszeit, alle parallel, einen Tag gemerkt. Treffer
 * ist die Fahrt derselben Linie mit derselben Abfahrtsminute (±90 s).
 *
 * @param array<string, array{0:string,1:string,2:int}> $fern "i:k" => [von, nach, Abfahrt]
 */
function mvgPlatformsFromRoutes(Mvg $mvg, Cache $cache, array $journeys, array $fern, callable $norm): array
{
    if ($fern === []) {
        return $journeys;
    }
    $daten = [];
    $fragen = [];
    foreach ($fern as $ik => [$von, $nach, $ab]) {
        $key = 'mvgroutegl:' . $von . '|' . $nach . '|' . $ab;
        $hit = $cache->get($key, 86400);
        if (is_array($hit)) {
            $daten[$ik] = $hit;
        } else {
            $fragen[$ik] = [$von, $nach, gmdate('Y-m-d\TH:i:00.000\Z', $ab - 120), false];
        }
    }
    foreach (array_chunk($fragen, 8, true) as $teil) {
        foreach ($mvg->routesMany($teil, 6) as $ik => $res) {
            if (!($res['ok'] ?? false)) {
                continue;
            }
            [$von, $nach, $ab] = $fern[$ik];
            $legs = [];
            foreach ($res['data'] ?? [] as $j) {
                foreach ($j['legs'] ?? [] as $l) {
                    if (($l['from']['id'] ?? '') === 'mvg:' . $von) {
                        $legs[] = [
                            'line' => (string) ($l['line'] ?? $l['name'] ?? ''),
                            'dep'  => strtotime((string) ($l['departure'] ?? '')) ?: 0,
                            'from' => $l['from']['platform'] ?? null,
                            'to'   => ($l['to']['id'] ?? '') === 'mvg:' . $nach ? ($l['to']['platform'] ?? null) : null,
                        ];
                    }
                }
            }
            $cache->set('mvgroutegl:' . $von . '|' . $nach . '|' . $ab, $legs);
            $daten[$ik] = $legs;
        }
    }
    foreach ($daten as $ik => $legs) {
        [$i, $k] = array_map('intval', explode(':', (string) $ik));
        $leg = $journeys[$i]['legs'][$k] ?? null;
        if ($leg === null) {
            continue;
        }
        $ab = $fern[$ik][2];
        $linie = $norm($leg['line'] ?? $leg['name'] ?? '');
        foreach ($legs as $m) {
            if ($norm($m['line']) !== $linie || abs($m['dep'] - $ab) > 90) {
                continue;
            }
            foreach (['from', 'to'] as $seite) {
                if (trim((string) ($leg[$seite]['platform'] ?? '')) === '' && ($m[$seite] ?? null) !== null && $m[$seite] !== '') {
                    $journeys[$i]['legs'][$k][$seite]['platform'] = (string) $m[$seite];
                    $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'mvg';
                }
            }
            break;
        }
    }
    return $journeys;
}

/**
 * DELFI-Sollfahrplan (bin/delfi_import.py): fehlende Gleise nach Zugnummer
 * und Koordinate, und an Umstiegen die Gehzeit von Gleis zu Gleis aus dem
 * offiziellen Wegenetz des Bahnhofs - als transferWalkSec am abgehenden
 * Zug. Die App zieht sie statt pauschaler zwei Minuten vom Puffer ab.
 */
/**
 * Ausstieg links oder rechts, in Fahrtrichtung - an jedem Ausstieg eines
 * Zuges (`to.exitSide`: links, rechts, beidseitig).
 *
 * Keine Auskunft nennt die Seite. bin/build_exit_sides.py legt sie je Gleis
 * aus OpenStreetMap ab: in welcher Richtung das Gleis liegt und auf welcher
 * Seite der Bahnsteig. Hier kommt die Fahrtrichtung dazu - aus dem
 * Streckenverlauf die Stelle gut 300 m vor dem Halt, sonst der Halt davor.
 *
 * LIEBER NICHTS ALS FALSCH: Steht die Anfahrt quer zum Gleis (60 bis 120
 * Grad), lässt sich die Richtung nicht sicher sagen - dann bleibt das Feld
 * leer. Eine falsche Seite wäre schlimmer als keine.
 */
function withExitSides(array $journeys): array
{
    static $seiten = null;
    if ($seiten === null) {
        $seiten = json_decode((string) @file_get_contents(API_DIR . '/data/exit_sides.json'), true) ?: [];
        // Teilbahnhöfe wie "München Hbf Gl.5-10" (8098262) unter dem
        // Hauptbahnhof - dieselbe Liste wie bei den Wegenetzen.
        $alias = json_decode((string) @file_get_contents(API_DIR . '/data/walks/aliases.json'), true) ?: [];
        foreach ($alias as $von => $nach) {
            if (!isset($seiten[$von]) && isset($seiten[$nach])) {
                $seiten[$von] = $seiten[$nach];
            }
        }
    }
    if ($seiten === []) {
        return $journeys;
    }
    foreach ($journeys as $ji => $j) {
        foreach (($j['legs'] ?? []) as $li => $leg) {
            if (($leg['mode'] ?? '') !== 'train') {
                continue;
            }
            $seite = exitSide($leg, $seiten);
            if ($seite !== null) {
                $journeys[$ji]['legs'][$li]['to']['exitSide'] = $seite;
            }
        }
    }
    return $journeys;
}

/** Siehe withExitSides(). */
function exitSide(array $leg, array $seiten): ?string
{
    $to = $leg['to'] ?? [];
    $gleise = $seiten[(string) ($to['id'] ?? '')] ?? null;
    $gleis = trim((string) ($to['platformReal'] ?? $to['platform'] ?? ''));
    if ($gleise === null || $gleis === '' || !is_numeric($to['lat'] ?? null) || !is_numeric($to['lon'] ?? null)) {
        return null;
    }
    $eintrag = $gleise[trackWithoutSectors($gleis, $gleise)] ?? null;
    if (!is_array($eintrag) || count($eintrag) < 2) {
        return null;
    }
    $ziel = [(float) $to['lat'], (float) $to['lon']];
    $kx = cos(deg2rad($ziel[0]));
    $meter = static fn(array $a, array $b): float =>
        hypot(($a[0] - $b[0]) * 111320, ($a[1] - $b[1]) * 111320 * $kx);

    // Woher kommt der Zug? Vom Ende des Streckenverlaufs rückwärts die
    // erste Stelle, die 300 m vor dem Halt liegt (höchstens 5 km).
    $von = null;
    $geo = $leg['geometry'] ?? [];
    if (is_array($geo) && count($geo) > 1) {
        $ende = null;
        for ($i = count($geo) - 1; $i >= 0; $i--) {
            $p = [(float) ($geo[$i][0] ?? 0), (float) ($geo[$i][1] ?? 0)];
            $d = $meter($p, $ziel);
            if ($ende === null) {
                if ($d > 1000) {
                    continue; // der Verlauf reicht über den Halt hinaus
                }
                $ende = $i;
            }
            if ($d >= 300) {
                $von = $d <= 5000 ? $p : null;
                break;
            }
        }
    }
    if ($von === null) {
        $halte = array_values(array_filter($leg['stops'] ?? [],
            static fn($h) => is_numeric($h['lat'] ?? null) && is_numeric($h['lon'] ?? null)));
        for ($i = count($halte) - 1; $i >= 0; $i--) {
            $p = [(float) $halte[$i]['lat'], (float) $halte[$i]['lon']];
            if ($meter($p, $ziel) >= 300) {
                $von = $p;
                break;
            }
        }
        if ($von === null && is_numeric($leg['from']['lat'] ?? null) && is_numeric($leg['from']['lon'] ?? null)) {
            $von = [(float) $leg['from']['lat'], (float) $leg['from']['lon']];
        }
    }
    if ($von === null || $meter($von, $ziel) < 300) {
        return null;
    }
    $richtung = fmod(rad2deg(atan2(($ziel[1] - $von[1]) * $kx, $ziel[0] - $von[0])) + 360, 360);
    $abweichung = abs(fmod($richtung - (float) $eintrag[0] + 540, 360) - 180);
    if ($abweichung > 60 && $abweichung < 120) {
        return null;
    }
    if ($eintrag[1] === 'B') {
        return 'beidseitig';
    }
    $links = $eintrag[1] === 'L';
    if ($abweichung >= 120) {
        $links = !$links;
    }
    return $links ? 'links' : 'rechts';
}

function withDelfi(array $journeys): array
{
    $delfi = new DelfiData(API_DIR . '/data/delfi');
    if (!$delfi->isAvailable()) {
        return $journeys;
    }
    $ort = static fn($o): ?array => is_numeric($o['lat'] ?? null) && is_numeric($o['lon'] ?? null)
        ? [(float) $o['lat'], (float) $o['lon']] : null;
    foreach ($journeys as $i => $j) {
        $vorher = null; // Index des letzten Zuges
        foreach ($j['legs'] ?? [] as $k => $l) {
            if (($l['mode'] ?? '') !== 'train') {
                continue;
            }
            foreach (['from', 'to'] as $seite) {
                $p = $ort($l[$seite] ?? null);
                if ($p !== null && trim((string) ($l[$seite]['platform'] ?? '')) === '') {
                    $gl = $delfi->platform((string) ($l['trainNumber'] ?? ''), $p[0], $p[1]);
                    if ($gl !== null) {
                        $journeys[$i]['legs'][$k][$seite]['platform'] = $gl;
                        $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'delfi';
                    }
                }
            }
            if ($vorher !== null) {
                $an = $journeys[$i]['legs'][$vorher]['to'] ?? [];
                $ab = $journeys[$i]['legs'][$k]['from'] ?? [];
                $pa = $ort($an);
                $pb = $ort($ab);
                // Bei einem Gleiswechsel das neue Gleis.
                $glA = trim((string) ($an['platformReal'] ?? $an['platform'] ?? ''));
                $glB = trim((string) ($ab['platformReal'] ?? $ab['platform'] ?? ''));
                // U-Bahn-Gleise sind keine DB-Gleise: "1" ist am Hbf auch
                // die S-Bahn tief. Dafür gilt das Wegenetz nicht.
                $u = static fn(array $l): bool => strtoupper(trim((string) ($l['category'] ?? ''))) === 'U'
                    || preg_match('/^U\s*\d/i', (string) ($l['line'] ?? $l['name'] ?? ''));
                if ($pa !== null && $pb !== null && $glA !== '' && $glB !== ''
                    && !$u($journeys[$i]['legs'][$vorher]) && !$u($l)
                    && hypot(($pa[0] - $pb[0]) * 111320, ($pa[1] - $pb[1]) * 75000) < 400) {
                    $w = $delfi->walk($pa[0], $pa[1], $glA, $glB);
                    if ($w !== null) {
                        $journeys[$i]['legs'][$k]['transferWalkSec'] = $w['seconds'];
                    }
                }
            }
            $vorher = $k;
        }
    }
    return $journeys;
}

/**
 * Gleise, die keine Quelle nennt, aus dem Fahrplan der letzten Tage
 * (DB-Archiv, siehe DbDelayArchive::platforms). Markiert mit
 * platformSource = 'archiv', damit die Anzeige "laut Fahrplan" sagen kann.
 * Nur deutsche Halte; fragt nur, wenn wirklich eines fehlt.
 */
function withArchivePlatforms(Http $http, array $config, Cache $cache, array $journeys): array
{
    if (($config['providers']['delayarchive']['enabled'] ?? true) !== true) {
        return $journeys;
    }
    $offen = [];
    $stellen = [];
    foreach ($journeys as $i => $j) {
        foreach ($j['legs'] ?? [] as $k => $l) {
            if (($l['mode'] ?? '') !== 'train') {
                continue;
            }
            $cat = trim((string) ($l['category'] ?? ''));
            $num = trim((string) ($l['trainNumber'] ?? ''));
            foreach (['from', 'to'] as $seite) {
                $eva = ltrim((string) ($l[$seite]['id'] ?? ''), '0');
                if ($cat !== '' && ctype_digit($num) && str_starts_with($eva, '80')
                    && trim((string) ($l[$seite]['platform'] ?? '')) === '') {
                    $offen["$cat $num"] = [$cat, $num];
                    $stellen[] = [$i, $k, $seite, "$cat $num", $eva];
                }
            }
        }
    }
    if ($offen === []) {
        return $journeys;
    }
    try {
        $gleise = (new DbDelayArchive($http, $cache, $config['providers']['delayarchive'] ?? []))
            ->platforms(array_values($offen));
    } catch (Throwable) {
        return $journeys;
    }
    foreach ($stellen as [$i, $k, $seite, $zug, $eva]) {
        $gl = $gleise[$zug][$eva] ?? null;
        if ($gl !== null && $gl !== '') {
            $journeys[$i]['legs'][$k][$seite]['platform'] = $gl;
            $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'archiv';
        }
    }
    return $journeys;
}

/**
 * Fehlt an einem Schweizer Halt (EVA 85…) das Gleis, das von der Tafel der
 * SBB (opendata.ch). Die ÖBB-Auskunft liefert es für DB-Züge in der Schweiz
 * oft nicht - der IC Schaffhausen-Stuttgart hatte überall ein Gleis außer
 * in Schaffhausen. Je Halt eine Stunde gemerkt, auch wenn nichts kam.
 */
function withSwissPlatforms(Http $http, array $config, Cache $cache, array $journeys): array
{
    $cfg = $config['providers']['swiss'] ?? [];
    if (($cfg['enabled'] ?? true) !== true) {
        return $journeys;
    }
    $wants = [];
    $stellen = [];
    $fertig = [];
    foreach ($journeys as $i => $j) {
        foreach ($j['legs'] ?? [] as $k => $l) {
            if (($l['mode'] ?? '') !== 'train') {
                continue;
            }
            foreach (['from' => 'departure', 'to' => 'arrival'] as $seite => $kind) {
                $id = ltrim((string) ($l[$seite]['id'] ?? ''), '0');
                $t = strtotime((string) ($l[$kind] ?? ''));
                if (!str_starts_with($id, '85') || strlen($id) !== 7 || $t === false
                    || trim((string) ($l[$seite]['platform'] ?? '')) !== '') {
                    continue;
                }
                $key = 'chgl2:' . $id . ':' . $kind . ':' . $t . ':' . ($l['trainNumber'] ?? '');
                $stellen[] = [$i, $k, $seite, $key];
                $alt = $cache->get($key, 3600);
                if (is_string($alt)) {
                    $fertig[$key] = $alt;
                    continue;
                }
                $wants[$key] = [
                    'id' => $id, 'kind' => $kind, 't' => $t,
                    'cat' => (string) ($l['category'] ?? ''),
                    'num' => (string) ($l['trainNumber'] ?? ''),
                    'dir' => (string) ($l['direction'] ?? ''),
                ];
            }
        }
    }
    if ($wants !== []) {
        try {
            $neu = (new SwissOpenData($http, $cfg))->platforms($wants);
        } catch (Throwable) {
            $neu = [];
        }
        foreach ($neu as $key => $gl) {
            $fertig[$key] = $gl;
            $cache->set($key, $gl);
        }
    }
    foreach ($stellen as [$i, $k, $seite, $key]) {
        $gl = $fertig[$key] ?? '';
        if ($gl !== '') {
            $journeys[$i]['legs'][$k][$seite]['platform'] = $gl;
            $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'sbb';
            // Auch im Halt des Zuglaufs, sonst zeigt die Halteliste keins.
            foreach ($journeys[$i]['legs'][$k]['stops'] ?? [] as $s => $stop) {
                if (($stop['id'] ?? null) === ($journeys[$i]['legs'][$k][$seite]['id'] ?? '')
                    && trim((string) ($stop['platform'] ?? '')) === '') {
                    $journeys[$i]['legs'][$k]['stops'][$s]['platform'] = $gl;
                }
            }
        }
    }
    return $journeys;
}

/**
 * Gleise von Flügelzügen. Fahren zwei Züge gekuppelt (RJX 562 und RJX 162
 * nach Salzburg, EN 40467 mit EC 463 nach Wien), nennt die ÖBB das Gleis
 * oft nur bei EINEM Teil - beim anderen fehlte es am Ziel ganz. Dann hilft
 * die Tafel des Bahnhofs: erst der eigene Zug dort, sonst das Gleis eines
 * Fernzugs zur selben Minute, wenn es genau eines gibt.
 *
 * Nur für Abschnitte ohne Gleis, höchstens sechs Tafeln je Suche, eine
 * Stunde gemerkt.
 */
function withCoupledPlatforms(Http $http, array $config, Cache $cache, array $journeys): array
{
    $stellen = [];
    $tafeln = [];
    foreach ($journeys as $i => $j) {
        foreach ($j['legs'] ?? [] as $k => $l) {
            if (($l['mode'] ?? '') !== 'train' || !CoupledPlatforms::longDistance((string) ($l['category'] ?? ''))) {
                continue;
            }
            foreach (['from' => 'departure', 'to' => 'arrival'] as $seite => $kind) {
                $id = ltrim((string) ($l[$seite]['id'] ?? ''), '0');
                $iso = (string) ($l[$kind] ?? '');
                if (!preg_match('/^\d{7}$/', $id) || $iso === '' || trim((string) ($l[$seite]['platform'] ?? '')) !== '') {
                    continue;
                }
                try {
                    $t = new DateTimeImmutable($iso);
                } catch (Throwable) {
                    continue;
                }
                $tafel = $id . '|' . $kind . '|' . $t->format('Y-m-d H:i');
                $stellen[] = [$i, $k, $seite, $tafel, (string) ($l['name'] ?? ''), $t->getTimestamp()];
                $tafeln[$tafel] = [$id, $kind, $t];
            }
        }
    }
    if ($stellen === []) {
        return $journeys;
    }
    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    $daten = [];
    foreach (array_slice($tafeln, 0, 6, true) as $tafel => [$id, $kind, $t]) {
        $key = 'flgl:' . $tafel;
        $hit = $cache->get($key, 3600);
        if (is_array($hit)) {
            $daten[$tafel] = $hit;
            continue;
        }
        $res = $oebb->stationBoard($id, $t->format('Y-m-d'), $t->format('H:i'), $kind === 'arrival', 2, 30);
        $daten[$tafel] = $res['ok'] ? array_map(static fn($e) => [
            'name' => $e['name'], 'category' => $e['category'], 'planned' => $e['planned'], 'platform' => $e['platform'],
        ], $res['data']) : [];
        $cache->set($key, $daten[$tafel]);
    }
    foreach ($stellen as [$i, $k, $seite, $tafel, $name, $zeit]) {
        $gl = CoupledPlatforms::pick($daten[$tafel] ?? [], $name, $zeit);
        if ($gl === null) {
            continue;
        }
        $journeys[$i]['legs'][$k][$seite]['platform'] = $gl;
        $journeys[$i]['legs'][$k][$seite]['platformSource'] = 'board';
        foreach ($journeys[$i]['legs'][$k]['stops'] ?? [] as $s => $stop) {
            if (($stop['id'] ?? null) === ($journeys[$i]['legs'][$k][$seite]['id'] ?? '')
                && trim((string) ($stop['platform'] ?? '')) === '') {
                $journeys[$i]['legs'][$k]['stops'][$s]['platform'] = $gl;
            }
        }
    }
    return $journeys;
}

/**
 * Für jeden Zubringer die Verspätung AM UMSTIEGSBAHNHOF an den letzten 14
 * Tagen (DB-Archiv, nur deutsche Halte) - als history[Zug].stops[EVA].
 * Die App rechnet damit, wie oft der Umstieg gereicht hätte; ohne diese
 * Werte nimmt sie die Verspätung am Ziel des Zuges.
 */
function withTransferStopDays(Http $http, Cache $cache, array $config, array $journeys): array
{
    if (($config['providers']['delayarchive']['enabled'] ?? true) !== true) {
        return $journeys;
    }
    $wuensche = [];
    $orte = []; // [Verbindung, Zug, EVA]
    foreach ($journeys as $i => $j) {
        $zuege = array_values(array_filter($j['legs'] ?? [], static fn($l) => ($l['mode'] ?? '') === 'train'));
        for ($k = 0; $k < count($zuege) - 1; $k++) {
            $l = $zuege[$k];
            $cat = trim((string) ($l['category'] ?? ''));
            $num = trim((string) ($l['trainNumber'] ?? ''));
            $eva = ltrim((string) ($l['to']['id'] ?? ''), '0');
            // Nur deutsche Halte stehen im Archiv (EVA 80...).
            if ($cat === '' || $num === '' || !ctype_digit($eva) || !str_starts_with($eva, '80')
                || !isset($j['history']["$cat $num"])) {
                continue;
            }
            $wuensche["$cat $num $eva"] = [$cat, $num, $eva];
            $orte[] = [$i, "$cat $num", $eva];
        }
    }
    if ($wuensche === []) {
        return $journeys;
    }
    try {
        $tage = (new DbDelayArchive($http, $cache, $config['providers']['delayarchive'] ?? []))
            ->stopDays(array_values($wuensche), 14);
    } catch (Throwable) {
        return $journeys;
    }
    foreach ($orte as [$i, $zug, $eva]) {
        if (isset($tage[$zug][$eva])) {
            $journeys[$i]['history'][$zug]['stops'][$eva] = $tage[$zug][$eva];
        }
    }
    return $journeys;
}

/**
 * Dieselben Tage für einzelne Umstiege, wenn jemand die Verbindung öffnet:
 * ?z=ICE|618|8000013;RE|4711|8000105 (Gattung, Nummer, EVA des Umstiegs).
 *
 * Antwort: {stops: {"ICE 618": {"8000013": [{d, v}, ...]}}}
 */
function handleTransferDays(Http $http, array $config, Cache $cache): void
{
    $wuensche = [];
    foreach (array_slice(explode(';', (string) ($_GET['z'] ?? '')), 0, 8) as $teil) {
        [$cat, $num, $eva] = array_pad(array_map('trim', explode('|', $teil)), 3, '');
        if (!preg_match('/^[\p{L}\d ]{1,12}$/u', $cat) || !preg_match('/^[0-9A-Za-z]{1,8}$/', $num) || !preg_match('/^80\d{5}$/', $eva)) {
            fail('Parameter "z": Gattung|Nummer|EVA, mehrere mit ";" getrennt.', 400);
        }
        $wuensche[] = [$cat, $num, $eva];
    }
    if (($config['providers']['delayarchive']['enabled'] ?? true) !== true) {
        ok(['stops' => new stdClass()]);
    }
    $tage = (new DbDelayArchive($http, $cache, $config['providers']['delayarchive'] ?? []))->stopDays($wuensche, 14);
    ok(['stops' => $tage ?: new stdClass()]);
}

/**
 * Pünktlichkeit für Abschnitte, die erst nach Schritt 5 dazukommen: die
 * MVG-Zubringer und Stadtfahrten in München. Ohne das trug dieselbe U6 von
 * der DB eine Schätzung und von der MVG keine. Vorhandenes bleibt.
 */
function withLaterHistory(array $config, array $journeys): array
{
    $punct = new Punctuality((string) $config['cache_dir']);
    if (!$punct->isAvailable()) {
        return $journeys;
    }
    foreach ($journeys as $i => $j) {
        $h = ($j['history'] ?? []) + $punct->forJourney($j);
        if ($h !== []) {
            $journeys[$i]['history'] = $h;
        }
    }
    return $journeys;
}

/**
 * Zugbezogene Angaben zwischen Abschnitten desselben Zuges teilen.
 *
 * Ob das Deutschlandticket in einem IC gilt (IC 87 Stuttgart-Singen, IC 17
 * Rostock-Warnemünde ...), steht nur in den Verbindungen von bahn.de. Kam
 * derselbe Zug von der ÖBB, fehlte es - und die Schätzung verlangte Geld.
 * Gemerkt wird es je Zug 30 Tage, damit auch die nächste Suche es weiß.
 */
function shareTrainFacts(array $journeys, Cache $cache): array
{
    $schluessel = static function (array $l): ?string {
        $cat = strtoupper(trim((string) ($l['category'] ?? '')));
        $num = trim((string) ($l['trainNumber'] ?? ''));
        return $cat !== '' && preg_match('/^\d{1,6}$/', $num) ? $cat . ' ' . $num : null;
    };
    $wissen = [];
    foreach ($journeys as $j) {
        foreach ($j['legs'] ?? [] as $l) {
            $k = ($l['mode'] ?? '') === 'train' ? $schluessel($l) : null;
            if ($k !== null && !empty($l['dTicket'])) {
                $wissen[$k] = (string) $l['dTicket'];
                $cache->set('dtk:' . $k, (string) $l['dTicket']);
            }
        }
    }
    foreach ($journeys as $ji => $j) {
        foreach ($j['legs'] ?? [] as $li => $l) {
            $k = ($l['mode'] ?? '') === 'train' ? $schluessel($l) : null;
            if ($k === null || !empty($l['dTicket'])) {
                continue;
            }
            $wert = $wissen[$k] ?? $cache->get('dtk:' . $k, 30 * 86400);
            if (is_string($wert) && $wert !== '') {
                $journeys[$ji]['legs'][$li]['dTicket'] = $wert;
            }
        }
    }
    return $journeys;
}

/**
 * Die nächsten Anschlüsse ab einem Umsteigebahnhof.
 *
 * WOZU: Bei ein bis vier Minuten Umsteigezeit ist die Frage nicht "schaffe ich
 * das", sondern "was passiert, wenn nicht". Und während der Fahrt, wenn der
 * Zubringer Verspätung hat, wird daraus "was nehme ich stattdessen".
 *
 * Deshalb liefert der Endpunkt vollständige Verbindungen (mit Abschnitten,
 * Halten und Zuglauf-IDs), nicht nur eine Kurzfassung: die Live-Verfolgung
 * soll direkt auf eine davon umschalten können, ohne neu zu suchen.
 *
 * Bewusst ein eigener Endpunkt und kein Teil von handleJourneys: die Suche
 * braucht eine zusätzliche HAFAS-Abfrage je betroffenem Umstieg. Im
 * Suchlauf würde das jede Suche spürbar verlangsamen, obwohl die Antwort
 * nur für die wenigen Fälle gebraucht wird, in denen es eng wird.
 */
function handleNextConnection(Http $http, array $config, Cache $cache): void
{
    $from = trim((string) ($_GET['from'] ?? ''));
    $to   = trim((string) ($_GET['to'] ?? ''));
    $date = trim((string) ($_GET['date'] ?? ''));
    $time = trim((string) ($_GET['time'] ?? ''));

    if ($from === '' || $to === '') {
        fail('Parameter "from" und "to" sind erforderlich.', 400);
    }
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        fail('Parameter "date" muss YYYY-MM-DD sein.', 400);
    }
    if (!preg_match('/^\d{2}:\d{2}$/', $time)) {
        fail('Parameter "time" muss HH:MM sein.', 400);
    }

    $travelClass = ((string) ($_GET['class'] ?? '2')) === '1' ? 1 : 2;
    // Zugnummer des Anschlusses, den man verpasst hätte - der darf nicht
    // als eigene Rückfallebene zurückkommen.
    $exclude = trim((string) ($_GET['exclude'] ?? ''));
    // Wie viele Alternativen. Eine reicht für den Hinweis an der Karte,
    // während der Fahrt will man die Wahl haben.
    $limit = max(1, min(5, (int) ($_GET['limit'] ?? 1)));

    $discounts = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['discounts'] ?? ''))),
        static fn($d) => $d !== ''
    ));

    $products = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['products'] ?? ''))),
        static fn($p) => $p !== '' && in_array($p, Products::allIds(), true)
    ));

    $key = 'next:' . implode('|', [
        $from, $to, $date, $time, $travelClass, $exclude, $limit,
        implode('+', $discounts), implode('+', $products),
    ]) . ageKey();
    $cached = $cache->get($key, (int) $config['cache_ttl']['journeys']);
    if ($cached !== null) {
        ok(['connections' => $cached ?: [], 'cached' => true]);
    }

    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    // Etwas mehr anfragen als gebraucht: der verpasste Zug selbst und
    // Verbindungen vor dem Stichzeitpunkt fallen unten noch heraus.
    // Immer mit Echtzeit: gesucht wird der Weg JETZT, um einen Ausfall oder
    // einen geplatzten Anschluss herum. Die Fahrplansuche bot hier die
    // nächste S-Bahn derselben gesperrten Strecke an.
    $res = $oebb->journeys(
        $from, $to, $date, $time, false, $limit + 3, $travelClass, [],
        Products::bitmask($products), 1, null, isNearNow($date, $time)
    );

    if (!$res['ok']) {
        // Beiwerk: lieber keine Rückfallebene zeigen als die Karte kaputt machen.
        ok(['connections' => [], 'error' => $res['error']]);
    }

    // Verglichen wird auf der Wanduhr des Bahnhofs, nicht auf Unixzeit: die
    // Anfrage nennt eine Ortszeit ohne Zonenangabe, und der Server muss nicht
    // in derselben Zone stehen wie die Strecke.
    $planned = $date . ' ' . $time;
    $out = [];

    foreach ($res['data'] as $j) {
        $dep = wallClock($j['departure'] ?? null);
        if ($dep === null || $dep < $planned) {
            continue;
        }
        // Denselben Zug noch einmal anzubieten wäre sinnlos.
        if ($exclude !== '' && firstTrainNumber($j) === $exclude) {
            continue;
        }
        // Eine Alternative, die selbst ausfällt, ist keine. Bei einer
        // gesperrten Strecke ist das der Normalfall: die nächste S-Bahn auf
        // derselben Linie fällt genauso aus wie die, für die hier Ersatz
        // gesucht wird - `exclude` erwischt nur die eine Zugnummer.
        if (hasCancelledLeg($j)) {
            continue;
        }

        // Vollständig aufbereiten, damit die Live-Verfolgung ohne weitere
        // Abfrage auf diese Verbindung umschalten kann.
        $j = annotateTransfers($j);
        $j = Fares::apply($j, $discounts, $travelClass);
        $j['trains'] = trainLabels($j);

        $out[] = $j;
        if (count($out) >= $limit) {
            break;
        }
    }

    // Auch ein negativer Befund wird gecacht - sonst fragt jede Neuzeichnung
    // der Liste erneut an.
    $cache->set($key, $out);
    ok(['connections' => $out, 'cached' => false]);
}

/**
 * Ersatzweg innerhalb des MVV - über die MVG statt über HAFAS.
 *
 * WOZU: Die Fahrplanquelle der ÖBB kennt die Münchner U-Bahn nicht. Fällt
 * die S-Bahn-Stammstrecke aus, konnte die App deshalb nur weitere S-Bahnen
 * anbieten - die ebenfalls ausfallen - und nie die U-Bahn, mit der man
 * tatsächlich weiterkommt. Die MVG kennt das ganze Netz samt Echtzeit.
 *
 * Gesucht wird zwischen zwei PUNKTEN, nicht zwischen HAFAS-Kennungen: die
 * MVG versteht EVA-Nummern nicht. Beide Enden werden auf die nächste
 * MVG-Haltestelle abgebildet; liegt eines ausserhalb (weiter als 400 m von
 * jeder Haltestelle), gibt es hier nichts zu holen, und die Antwort ist leer.
 *
 * Gedacht als ÜBERBRÜCKUNG eines ausgefallenen Abschnitts: vom Einstieg des
 * ausgefallenen Zuges bis zu seinem Ausstieg. Was danach kommt, setzt das
 * Frontend wieder an.
 */
function handleLocalRoute(Http $http, array $config, Cache $cache): void
{
    if (($config['providers']['mvg']['enabled'] ?? false) !== true) {
        ok(['connections' => [], 'note' => 'MVG-Provider ist abgeschaltet.']);
    }

    $num = static fn(string $k): ?float => is_numeric($_GET[$k] ?? null) ? (float) $_GET[$k] : null;
    $fromLat = $num('fromLat');
    $fromLon = $num('fromLon');
    $toLat   = $num('toLat');
    $toLon   = $num('toLon');
    $date = trim((string) ($_GET['date'] ?? ''));
    $time = trim((string) ($_GET['time'] ?? ''));

    if ($fromLat === null || $fromLon === null || $toLat === null || $toLon === null) {
        fail('Parameter "fromLat", "fromLon", "toLat" und "toLon" sind erforderlich.', 400);
    }
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) || !preg_match('/^\d{2}:\d{2}$/', $time)) {
        fail('Parameter "date" (YYYY-MM-DD) und "time" (HH:MM) sind erforderlich.', 400);
    }

    // Kurz halten: gesucht wird ein Weg um einen AKTUELLEN Ausfall herum, und
    // die Echtzeitlage ändert sich minütlich.
    $key = sprintf('localroute:%.4f,%.4f|%.4f,%.4f|%s %s', $fromLat, $fromLon, $toLat, $toLon, $date, $time);
    $ttl = (int) ($config['cache_ttl']['disruptions'] ?? 120);
    $cached = $cache->get($key, $ttl);
    if ($cached !== null) {
        ok(['connections' => $cached, 'cached' => true]);
    }

    $mvg = new Mvg($http, $config['providers']['mvg']);
    $von = $mvg->nearestStation($fromLat, $fromLon);
    $bis = $mvg->nearestStation($toLat, $toLon);

    if ($von === null || $bis === null || $von['globalId'] === $bis['globalId']) {
        $cache->set($key, []);
        ok(['connections' => [], 'note' => 'Nicht im MVG-Netz.']);
    }

    // Die Anfrage nennt Münchner Ortszeit; die MVG will UTC.
    try {
        $utc = (new DateTimeImmutable($date . ' ' . $time, new DateTimeZone('Europe/Berlin')))
            ->setTimezone(new DateTimeZone('UTC'))
            ->format('Y-m-d\TH:i:s.000\Z');
    } catch (Exception) {
        fail('Ungültige Zeitangabe.', 400);
    }

    $res = $mvg->routes($von['globalId'], $bis['globalId'], $utc, 4);
    if (!$res['ok']) {
        ok(['connections' => [], 'error' => $res['error']]);
    }

    $out = [];
    foreach ($res['data'] as $j) {
        $j = annotateTransfers($j);
        $j['trains'] = trainLabels($j);
        $out[] = $j;
    }

    $cache->set($key, $out);
    ok(['connections' => $out, 'cached' => false]);
}

/**
 * Alle Tarife einer Verbindung bei der DB.
 *
 * Die Trefferliste zeigt den günstigsten Preis. Ob der eine Zugbindung hat,
 * was der Flexpreis kostet und ob sich die 1. Klasse lohnt, steht dort
 * nicht - das liefert die DB erst auf Nachfrage für genau eine Verbindung,
 * über deren ctxRecon (siehe DbVendo::offers()). Das Frontend fragt beim
 * Aufklappen.
 */
/**
 * Ein geteilter DB-Link ("Verbindung teilen" in der DB-App, ?vbid=...)
 * -> Start, Ziel, Datum und Uhrzeit für die Suche hier.
 */
function handleDbLink(Http $http, array $config, Cache $cache): void
{
    $vbid = strtolower(trim((string) ($_GET['vbid'] ?? '')));
    if (!preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/', $vbid)) {
        fail('Parameter "vbid" fehlt oder ist ungültig.', 400);
    }
    if (($config['providers']['db']['enabled'] ?? false) !== true) {
        fail('Die DB-Anbindung ist abgeschaltet.', 400);
    }
    $key = 'dblink:' . $vbid;
    $cached = $cache->get($key, 86400);
    if ($cached !== null) {
        ok($cached + ['cached' => true]);
    }
    $res = (new DbVendo($http, $config['providers']['db']))->sharedConnection($vbid);
    if (!$res['ok']) {
        fail((string) $res['error'], 502);
    }
    $cache->set($key, $res['data']);
    ok($res['data']);
}

/**
 * Baureihen der Schweizer Züge aus dem Train Formation Service.
 *
 * Wie CoachSequence::enrichAll() für die DB: nur am Reisetag, höchstens
 * acht Züge je Suche, gleichzeitig. Was gefunden wird, merkt sich danach
 * Fleet unter der Zugnummer - dann weiß auch die Suche für nächste Woche,
 * dass der IC 861 ein Giruno ist.
 */
function enrichSwissSeries(Http $http, array $config, Cache $cache, array $journeys, string $date): array
{
    $sf = new SwissFormation($http, $config['providers']['swiss'] ?? []);
    $heute = (new DateTimeImmutable('now', new DateTimeZone('Europe/Zurich')))->format('Y-m-d');
    if (!$sf->isConfigured() || $date !== $heute) {
        return $journeys;
    }
    $offen = [];
    $stellen = [];
    foreach ($journeys as $ji => $j) {
        foreach ($j['legs'] ?? [] as $li => $leg) {
            if (($leg['mode'] ?? '') !== 'train' || ($leg['series'] ?? null) !== null) {
                continue;
            }
            $num = trim((string) ($leg['trainNumber'] ?? ''));
            $cat = strtoupper(trim((string) ($leg['category'] ?? '')));
            $schweiz = str_starts_with((string) ($leg['from']['id'] ?? ''), '85')
                || str_starts_with((string) ($leg['to']['id'] ?? ''), '85');
            if (!$schweiz || !preg_match('/^\d{1,6}$/', $num)
                || !in_array($cat, ['IC', 'IR', 'EC', 'ECE', 'ICN', 'IRE', 'RE'], true)) {
                continue;
            }
            $stellen[$num][] = [$ji, $li];
            $offen[$num] = $num;
        }
    }
    if ($offen === []) {
        return $journeys;
    }
    $formation = [];
    $fragen = [];
    foreach ($offen as $num) {
        $hit = $cache->get('sf:' . $date . ':' . $num, 1800);
        if ($hit !== null) {
            $formation[$num] = $hit;
        } elseif (count($fragen) < 8) {
            $fragen['n' . $num] = $num;
        }
    }
    foreach ($fragen === [] ? [] : $sf->fullMany($fragen, $date) as $k => $full) {
        $num = $fragen[$k];
        $formation[$num] = $full ?? [];
        $cache->set('sf:' . $date . ':' . $num, $formation[$num]);
    }
    foreach ($formation as $num => $full) {
        $serie = $full === [] ? null : SwissFormation::seriesOf($full);
        if ($serie === null) {
            continue;
        }
        foreach ($stellen[$num] ?? [] as [$ji, $li]) {
            $journeys[$ji]['legs'][$li]['series'] = $serie['series'];
            $journeys[$ji]['legs'][$li]['seriesName'] = $serie['seriesName'];
        }
    }
    return $journeys;
}

function handleJourneys(Http $http, array $config, Cache $cache): void
{
    $from = trim((string) ($_GET['from'] ?? ''));
    $to   = trim((string) ($_GET['to'] ?? ''));
    $date = trim((string) ($_GET['date'] ?? ''));
    $time = trim((string) ($_GET['time'] ?? '08:00'));

    if ($from === '' || $to === '') {
        fail('Parameter "from" und "to" sind erforderlich (EVA-Nummern oder Adressen).', 400);
    }
    if (strlen($from) > 300 || strlen($to) > 300) {
        fail('Parameter "from" oder "to" ist zu lang.', 400);
    }
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        fail('Parameter "date" muss YYYY-MM-DD sein.', 400);
    }
    if (!preg_match('/^\d{2}:\d{2}$/', $time)) {
        fail('Parameter "time" muss HH:MM sein.', 400);
    }

    $arrival     = ($_GET['arrival'] ?? '0') === '1';
    $travelClass = ((string) ($_GET['class'] ?? '2')) === '1' ? 1 : 2;
    $results     = max(1, min(12, (int) ($_GET['results'] ?? 8)));

    $discounts = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['discounts'] ?? ''))),
        static fn($d) => $d !== ''
    ));

    $viaIds = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['via'] ?? ''))),
        static fn($v) => $v !== ''
    ));

    // Verkehrsmittel-Auswahl. Fehlt der Parameter, ist alles erlaubt.
    $products = array_values(array_filter(
        array_map('trim', explode(',', (string) ($_GET['products'] ?? ''))),
        static fn($p) => $p !== '' && in_array($p, Products::allIds(), true)
    ));

    // Mindestumsteigezeit. Unter einer Minute ist keine Umsteigezeit, deshalb
    // ist 1 die Untergrenze; 60 Minuten sind die sinnvolle Obergrenze.
    $minChange = isset($_GET['minchange'])
        ? max(1, min(60, (int) $_GET['minchange']))
        : null;

    // Blättern: Kontext aus der vorigen Antwort. HAFAS liefert je Anfrage
    // nur rund sechs Treffer, weitere Abfahrten gibt es nur so. Der Kontext
    // trägt seine Richtung selbst - der aus 'scrollBack' führt zu früheren
    // Abfahrten, der aus 'scroll' zu späteren.
    $scroll = trim((string) ($_GET['scroll'] ?? ''));

    // ECHTZEIT-ROUTING für alles, was bald fährt. Wer jetzt losfahren will,
    // braucht keine Verbindung, deren Anschluss eine Verspätung längst
    // gekappt hat - und keine, die über einen ausgefallenen Zug führt. Für
    // die Suche nach nächster Woche gibt es keine Echtzeitlage; dort bleibt
    // es beim Fahrplan.
    $realtime = isNearNow($date, $time);

    // Die Verspätungen am Umstiegsbahnhof holt die Seite seit v178 erst beim
    // Öffnen einer Verbindung (action=umstiegstage). Ohne den Parameter - die
    // App 2.0 - kommen sie wie bisher mit.
    $ohneTage = ($_GET['umstieg'] ?? '') === 'spaeter';

    $cacheKey = 'jny:' . ($ohneTage ? 'o:' : '') . implode('|', [
        $realtime ? 'rt' : 'plan',
        $from, $to, $date, $time, $arrival ? 'a' : 'd',
        $travelClass, $results, implode('+', $discounts), implode('+', $viaIds),
        implode('+', $products), $minChange ?? '-',
        $scroll === '' ? '-' : substr(sha1($scroll), 0, 12),
    ]) . ageKey();
    $cached = $cache->get($cacheKey, (int) $config['cache_ttl']['journeys']);
    if ($cached !== null) {
        ok($cached + ['cached' => true]);
    }

    $notices = [];

    // --- 0. Stadtfahrt oder Zubringer in München? ----------------------
    //
    // Siehe CityTrips. Kurz: liegen beide Enden im MVG-Netz, sucht (auch)
    // die MVG. Ist nur ein Ende ein reiner MVG-Halt, sucht HAFAS ab bzw. bis
    // München Hbf, und die MVG liefert das Stück dazu.
    $coord = static fn(string $k): ?float => is_numeric($_GET[$k] ?? null) ? (float) $_GET[$k] : null;
    $mvg = ($config['providers']['mvg']['enabled'] ?? false) === true
        ? new Mvg($http, $config['providers']['mvg']) : null;
    $city = null;          // 'local' | 'from' | 'to'
    $fromGid = null;
    $toGid = null;
    $hubGid = null;
    $fromIsMvg = str_starts_with($from, 'mvg:');
    $toIsMvg   = str_starts_with($to, 'mvg:');
    $mvgScroll = CityTrips::parseScroll($scroll);
    // Ein Zeit-Kontext (MVG, oder Rückfall ohne HAFAS-Kontext): weiter ab
    // diesem Zeitpunkt, auch für HAFAS.
    if ($mvgScroll !== null) {
        [$date, $time] = $mvgScroll;
    }
    if ($mvg !== null && $viaIds === []) {
        $fromGid = CityTrips::station($mvg, $cache, $from, $coord('fromLat'), $coord('fromLon'));
        if ($fromGid !== null || $toIsMvg) {
            $toGid = CityTrips::station($mvg, $cache, $to, $coord('toLat'), $coord('toLon'));
        }
        if ($fromGid !== null && $toGid !== null && $fromGid !== $toGid) {
            $city = 'local';
        } elseif ($fromIsMvg xor $toIsMvg) {
            $hubGid = CityTrips::hub($mvg, $cache);
            if ($hubGid !== null && ($fromIsMvg ? $fromGid : $toGid) !== null) {
                $city = $fromIsMvg ? 'from' : 'to';
            }
        }
    }

    // Stadtfahrt mit einem reinen MVG-Halt: den kennt HAFAS nicht, dann
    // bleibt es bei der MVG allein. Ebenso beim Weiterblättern einer solchen
    // Liste - der Kontext ist dann ein Zeitpunkt, siehe CityTrips::scrollFor().
    $localJourneys = [];
    $mvgOnly = $city === 'local' && ($fromIsMvg || $toIsMvg || $mvgScroll !== null);

    // Zubringer: HAFAS sucht ab bzw. bis München Hbf. Auf der ersten Seite
    // verschiebt sich dabei die Uhrzeit um die Fahrt in der Stadt - wer um
    // 8:00 am Odeonsplatz losfährt, erreicht keinen ICE um 8:01.
    $hFrom = $from;
    $hTo   = $to;
    $hDate = $date;
    $hTime = $time;
    if ($city === 'from' || $city === 'to') {
        if ($city === 'from') {
            $hFrom = CityTrips::HUB_EVA;
        } else {
            $hTo = CityTrips::HUB_EVA;
        }
        $verschieben = $scroll === '' && (($city === 'from' && !$arrival) || ($city === 'to' && $arrival));
        if ($verschieben) {
            $iso = CityTrips::utc($date, $time);
            $probe = $iso !== null
                ? $mvg->routes($city === 'from' ? $fromGid : $hubGid, $city === 'from' ? $hubGid : $toGid, $iso, 1, $arrival)
                : ['data' => []];
            $dauer = (int) ($probe['data'][0]['durationMin'] ?? 15) + CityTrips::TRANSFER_MIN;
            try {
                $t = (new DateTimeImmutable($date . ' ' . $time, new DateTimeZone('Europe/Berlin')))
                    ->modify(sprintf('%+d minutes', $city === 'from' ? $dauer : -$dauer));
                $hDate = $t->format('Y-m-d');
                $hTime = $t->format('H:i');
            } catch (Exception) {
                // Bleibt bei der eingegebenen Zeit.
            }
        }
        $notices[] = $city === 'from'
            ? 'Fernverkehr ab ' . CityTrips::HUB_NAME . ', dorthin mit U-Bahn, Tram oder Bus (MVG).'
            : 'Fernverkehr bis ' . CityTrips::HUB_NAME . ', von dort weiter mit U-Bahn, Tram oder Bus (MVG).';
    }

    // --- 1. Fahrplan von der ÖBB -------------------------------------
    $oebb = new OebbHafas($http, $config['providers']['oebb']);
    $dbEnabled = ($config['providers']['db']['enabled'] ?? false) === true && !$mvgOnly;
    $db        = $dbEnabled ? new DbVendo($http, $config['providers']['db']) : null;
    $hScroll = $scroll === '' || $mvgScroll !== null ? null : $scroll;

    // BEIDE GLEICHZEITIG: Fahrplan (ÖBB) und Preise (DB) fragen nach
    // demselben Zeitpunkt, keine wartet auf die andere. Das spart die
    // Antwortzeit der schnelleren, meist die der DB: 0,6 bis 2 Sekunden.
    // Unten finden beide ihre Antwort schon vor (Http::record). Beim Blättern
    // geht es nur nacheinander: da sagt erst der Fahrplan, wann.
    if ($db !== null && $scroll === '') {
        Http::prefetch(Http::record(static function () use (
            $oebb, $db, $hFrom, $hTo, $hDate, $hTime, $arrival, $results, $travelClass,
            $viaIds, $products, $minChange, $realtime, $discounts
        ): void {
            $oebb->journeys(
                $hFrom, $hTo, $hDate, $hTime, $arrival, $results, $travelClass, $viaIds,
                Products::bitmask($products), $minChange, null, $realtime
            );
            $db->journeys($hFrom, $hTo, $hDate, $hTime, $arrival, $travelClass, $discounts, true, $products, $minChange);
        }));
    }

    if ($mvgOnly) {
        // Reiner MVG-Halt oder MVG-Blätterkontext: HAFAS kann damit nichts.
        $sched = ['ok' => true, 'error' => null, 'data' => [], 'scrollF' => null, 'scrollB' => null];
    } else {
        $sched = $oebb->journeys(
            $hFrom, $hTo, $hDate, $hTime, $arrival, $results, $travelClass, $viaIds,
            Products::bitmask($products), $minChange, $hScroll, $realtime
        );
        // Findet die Echtzeitsuche gar nichts, zeigt der Fahrplan wenigstens,
        // was eigentlich fahren sollte - samt Ausfall-Kennzeichnung und Ersatz.
        if ($realtime && $sched['ok'] && $sched['data'] === []) {
            $sched = $oebb->journeys(
                $hFrom, $hTo, $hDate, $hTime, $arrival, $results, $travelClass, $viaIds,
                Products::bitmask($products), $minChange, $hScroll
            );
        }
    }

    $journeys    = $sched['ok'] ? $sched['data'] : [];

    // Beim Weiterblättern liegt das Zeitfenster woanders als in $time. Für
    // die Preisabfrage zählt, wann die gelieferten Verbindungen tatsächlich
    // fahren - sonst holt die DB Preise für den falschen Tagesabschnitt.
    $priceDate = $hDate;
    $priceTime = $hTime;
    if ($scroll !== '' && $journeys !== []) {
        $firstDep = $journeys[0]['departure'] ?? null;
        if ($firstDep !== null) {
            try {
                $d = new DateTimeImmutable($firstDep);
                $priceDate = $d->format('Y-m-d');
                $priceTime = $d->format('H:i');
            } catch (Exception $e) {
                // Bleibt beim ursprünglichen Zeitfenster.
            }
        }
    }
    // Stadtfahrt: die MVG-Treffer für dasselbe Zeitfenster. Beim Blättern
    // einer gemischten Liste ist das der Anfang der neuen HAFAS-Seite.
    if ($city === 'local') {
        [$lDate, $lTime] = $mvgScroll ?? [$priceDate, $priceTime];
        $iso = CityTrips::utc($lDate, $lTime);
        $lr = $iso !== null
            ? $mvg->routes($fromGid, $toGid, $iso, max(4, $results), $arrival && $scroll === '')
            : ['ok' => false, 'data' => [], 'error' => null];
        foreach ($lr['data'] as $j) {
            $j['id'] = CityTrips::stableId($j);
            $j = annotateTransfers($j);
            $j['trains'] = trainLabels($j);
            $localJourneys[] = $j;
        }
    }

    $priceSource = 'estimate';

    // --- 2. Preise von der DB, notfalls auch den Fahrplan --------------
    //
    // Die ÖBB kennt nur Stationen mit echter EVA-Nummer. Nahverkehrshalte
    // wie "Sendlinger Tor, München" haben lokale Kennungen und werden dort
    // mit "location missing or invalid" abgelehnt. Die DB kennt sie - also
    // übernimmt sie in dem Fall auch den Fahrplan.
    if ($db !== null) {
        $priced = $db->journeys(
            $hFrom, $hTo, $priceDate, $priceTime, $arrival, $travelClass, $discounts, true, $products, $minChange
        );

        if ($journeys === [] && $priced['ok'] && $priced['data'] !== []) {
            $journeys    = $priced['data'];
            $priceSource = 'db';
            // Bei einer Adresse ist das der Normalfall: die ÖBB findet Adressen
            // nur in Österreich. Das ist keine Meldung wert.
            if (!Walks::isPlace($hFrom) && !Walks::isPlace($hTo)) {
                $notices[] = 'Fahrplan von der DB — die ÖBB kennt diese Station nicht. '
                           . 'Auf der Karte fehlt dadurch der genaue Streckenverlauf.';
            }
        } elseif ($journeys !== [] && $priced['ok'] && $priced['data'] !== []) {
            // Läuft auch ohne Preise: der Merge bringt Echtzeit und Auslastung.
            $matched = mergePrices($journeys, $priced['data']);
            if ($matched > 0) {
                $priceSource = 'db';
                $notices[]   = $matched . ' von ' . count($journeys) . ' Verbindungen mit Echtpreis der DB.';
            }
            // Abos, die die DB nicht kennt, rechnet unser Modell ein. Das sagt
            // der Info-Dialog unter "Preise" - als Hinweis über jeder Suche
            // war es nur Text (v2.0).
        } elseif (!$priced['ok'] && $journeys !== []) {
            $notices[] = $priced['error'];
        }
    }

    // --- 2b. Schweizer Stadtfahrt: opendata.ch ergänzt -----------------
    //
    // Zürcher Trams kennt die ÖBB nicht; die DB schon, aber ohne Prognose -
    // und Bellevue -> Stadelhofen fand keine der beiden. opendata.ch hat den
    // offiziellen Schweizer Fahrplan samt Prognose. Gleiche Fahrten behalten
    // Preis und Kennung der DB und bekommen die Echtzeit dazu; was nur
    // opendata.ch kennt, kommt hinzu. Siehe CityTrips::complement() und
    // SwissTransport::isCityPair(). Eine Minute gemerkt: die Schnittstelle
    // drosselt, und Prognosen ändern sich nicht schneller.
    $swissCfg = $config['providers']['swiss'] ?? [];
    if (($swissCfg['enabled'] ?? false) === true && ($swissCfg['citytrips'] ?? false) === true
        && $city === null && $viaIds === []
        && SwissTransport::isCityPair($from, $to, $coord('fromLat'), $coord('fromLon'), $coord('toLat'), $coord('toLon'))) {
        $iso = CityTrips::utc($priceDate, $priceTime);
        $ckey = 'chcity:' . md5(implode('|', [$from, $to, $iso, $arrival && $scroll === '' ? 'an' : 'ab']));
        $ch = $cache->get($ckey, 60);
        if ($ch === null && $iso !== null) {
            $res = (new SwissTransport(new Http(6), $swissCfg))
                ->routes($from, $to, $iso, max(4, min(6, $results)), $arrival && $scroll === '');
            $ch = $res['ok'] ? $res['data'] : [];
            if ($res['ok']) {
                $cache->set($ckey, $ch);
            }
        }
        $ch = array_map(static function (array $j): array {
            $j = annotateTransfers($j);
            $j['trains'] = trainLabels($j);
            return $j;
        }, $ch ?? []);
        if ($ch !== []) {
            $journeys = CityTrips::complement($journeys, $ch);
            if ($scroll === '') {
                $notices[] = 'Stadtfahrt: Tram, Bus und S-Bahn mit Prognose von transport.opendata.ch.';
            }
        }
    }


    if ($journeys === [] && $localJourneys === []) {
        if (!$sched['ok'] && $db === null) {
            fail('Fahrplanabfrage fehlgeschlagen: ' . $sched['error'], 502);
        }
        $hint = $products !== [] || $viaIds !== []
            ? 'Keine Verbindungen gefunden. Vielleicht sind die Filter zu eng.'
            : 'Keine Verbindungen gefunden.';
        ok([
            'journeys' => [], 'priceSource' => $priceSource,
            'notices' => $scroll === '' ? [$hint] : [],
            'scroll' => null, 'scrollBack' => null, 'cached' => false,
        ]);
    }

    // --- 3. Baureihe ergänzen ------------------------------------------
    //
    // ZWEI STUFEN. Die Wagenreihung ist die harte Quelle, aber sie gilt nur
    // am Reisetag, nur für deutschen Fernverkehr und - aus Rücksicht auf
    // bahn.expert - für höchstens drei Züge je Verbindung. Alles, was sie je
    // geliefert hat, merkt sich Fleet unter der Zugnummer und füllt damit
    // auch die Abschnitte, für die gerade nicht gefragt werden konnte: die
    // vierte Etappe, die Rückfahrt, die Suche für nächsten Dienstag.
    $fleet = new Fleet((string) $config['cache_dir']);
    $lernt = $fleet->isAvailable();

    // Erst das Gelernte einsetzen - was hier schon steht, muss gar nicht
    // erst abgefragt werden.
    if ($lernt) {
        foreach ($journeys as $i => $j) {
            $journeys[$i] = $fleet->fill($j);
        }
    }

    if (($config['providers']['wagenreihung']['enabled'] ?? false) === true) {
        $cs = new CoachSequence($http, $config['providers']['wagenreihung'], $cache);
        // Alle Verbindungen auf einmal: die Abfragen laufen gleichzeitig und
        // doppelte Züge werden nur einmal geholt - siehe enrichAll().
        $journeys = $cs->enrichAll($journeys, $date);
    }
    // Dasselbe für Schweizer Züge, mit dem Train Formation Service.
    $journeys = enrichSwissSeries($http, $config, $cache, $journeys, $date);

    if ($lernt) {
        foreach ($journeys as $j) {
            $fleet->learn($j);
        }
        $fleet->flush();
    }

    // --- 4. Umstiege bewerten, zu knappe aussortieren ------------------
    foreach ($journeys as $i => $j) {
        $journeys[$i] = annotateTransfers($j);
    }

    // Beide Quellen kennen eine Mindestumsteigezeit und wurden entsprechend
    // gefragt. Dieser Nachfilter ist nur das Sicherheitsnetz, falls doch
    // etwas Zu-Knappes durchrutscht. Bleibt nichts übrig, zeigen wir lieber
    // die knappen Verbindungen als eine leere Liste.
    if ($minChange !== null) {
        $kept = array_values(array_filter(
            $journeys,
            static fn($j) => ($j['minTransferMin'] ?? null) === null
                          || $j['minTransferMin'] >= $minChange
        ));
        if ($kept !== []) {
            $journeys = $kept;
        } elseif ($journeys !== []) {
            $notices[] = 'Keine Verbindung erreicht ' . $minChange
                . ' Minuten Umsteigezeit — es werden die knapperen gezeigt.';
        }
    }

    // Was die DB über einen Zug weiß (gilt das Deutschlandticket?), auf
    // denselben Zug aus anderer Quelle übertragen - sonst kostete der IC 87
    // Stuttgart-Singen einmal etwas und einmal nicht.
    $journeys = shareTrainFacts($journeys, $cache);

    // Fehlt ein Gleis, das planmäßige der letzten Tage aus dem DB-Archiv,
    // dann aus dem DELFI-Sollfahrplan. Danach die Gehzeit von Gleis zu Gleis.
    $journeys = withMvgPlatforms($http, $config, $cache, $journeys);
    $journeys = withArchivePlatforms($http, $config, $cache, $journeys);
    $journeys = withSwissPlatforms($http, $config, $cache, $journeys);
    $journeys = withCoupledPlatforms($http, $config, $cache, $journeys);
    $journeys = withDelfi($journeys);
    $journeys = withExitSides($journeys);

    // --- 5. Abos anwenden bzw. schätzen ------------------------------
    foreach ($journeys as $i => $j) {
        $journeys[$i] = Fares::apply($journeys[$i], $discounts, $travelClass);
        // Ticketshops der berührten Länder, Startland zuerst.
        $journeys[$i]['shops'] = Shops::forJourney($journeys[$i], $date, $time, $travelClass);
    }

    // Pünktlichkeitshistorie, soweit wir schon welche gesammelt haben.
    $punct = new Punctuality((string) $config['cache_dir']);
    if ($punct->isAvailable()) {
        foreach ($journeys as $i => $j) {
            $h = $punct->forJourney($j);
            foreach ($h as $zug => $s) {
                [$cat, $num] = array_pad(explode(' ', $zug, 2), 2, '');
                $h[$zug]['days'] = withArchiveDays($http, $cache, $config, $cat, $num, $s['days'] ?? []);
            }
            if ($h !== []) {
                $journeys[$i]['history'] = $h;
            }
        }
        if (!$ohneTage) {
            $journeys = withTransferStopDays($http, $cache, $config, $journeys);
        }
    }

    // Die Züge dieser Suche zwei Wochen lang täglich messen - das DB-Archiv
    // hat Lücken, siehe DelayWatch. Fehler hier dürfen die Suche nie stören.
    try {
        (new DelayWatch((string) $config['cache_dir']))->addJourneys($journeys, time());
    } catch (Throwable) {
    }

    // --- 6. München: Zubringer anhängen, Stadtfahrten dazunehmen -------
    if ($city === 'from' || $city === 'to') {
        $mitZubringer = CityTrips::attachFeeders(
            $mvg, $city === 'from' ? $fromGid : $toGid, $hubGid, $journeys, $city
        );
        if ($mitZubringer !== []) {
            // Der Umstieg zwischen U-Bahn und Fernzug zählt jetzt mit.
            $journeys = withLaterHistory($config, array_map('annotateTransfers', $mitZubringer));
        } elseif ($journeys !== []) {
            $notices[] = 'Für das Stück in der Stadt hat die MVG gerade keine Verbindung geliefert - '
                . 'gezeigt ist nur der Fernverkehr ab bzw. bis ' . CityTrips::HUB_NAME . '.';
        }
    }

    $scrollF = $sched['scrollF'] ?? null;
    $scrollB = $sched['scrollB'] ?? null;
    // Kein Blätterkontext von HAFAS (Fehler, DB-Rückfall, Zeit-Kontext):
    // dann über die Uhrzeit weiterblättern, sonst fehlten die Knöpfe
    // "Frühere" und "Spätere Verbindungen".
    if ($scrollF === null && $scrollB === null && $journeys !== []) {
        $abfahrten = array_filter(array_map(static fn($j) => $j['departure'] ?? null, $journeys));
        usort($abfahrten, static fn($x, $y) => strtotime($x) <=> strtotime($y));
        if ($abfahrten !== []) {
            $scrollF = CityTrips::scrollFor(end($abfahrten), 1);
            $scrollB = CityTrips::scrollFor($abfahrten[0], -60);
        }
    }
    if ($localJourneys !== []) {
        $journeys = CityTrips::merge($journeys, $localJourneys, 'trainLabels');
        $journeys = withLaterHistory($config, $journeys);
        // Reine Stadtfahrt: kein Preis zu schätzen, die MVG nennt Tarifzonen.
        // Ohne das stünde oben "alle Preise sind Schätzungen".
        if ($mvgOnly && $priceSource === 'estimate') {
            $priceSource = 'mvv';
        }
        if ($mvgOnly || ($scrollF === null && $scrollB === null)) {
            // Die MVG blättert nicht; weiter geht es ab der letzten Abfahrt.
            // Ebenso, wenn der Rest der Liste von der DB kam - die liefert
            // keinen Blätterkontext, den HAFAS verstünde.
            $scrollF = CityTrips::scrollFor(end($localJourneys)['departure'] ?? null, 1);
            $scrollB = CityTrips::scrollFor($localJourneys[0]['departure'] ?? null, -30);
        }

        // EIN PREIS FÜR DIESELBE FAHRT. Die Verbindungen der DB trugen den
        // geschätzten Entfernungspreis, die der MVG nur ihre Tarifzonen - für
        // dieselbe Strecke zu einer anderen Uhrzeit stand mal "ca. 4,48 €",
        // mal "MVV". Im MVV zählen nur die Zonen, und die sind für Start und
        // Ziel dieselben, egal ob U-Bahn oder Bus. Also bekommt jede reine
        // Nahverkehrsfahrt dieser Suche den MVV-Preis, mit den Zonen, die die
        // MVG genannt hat. Echtpreise der DB bleiben, wie sie sind.
        $zonen = [];
        foreach ($localJourneys as $lj) {
            if (($lj['tariffZones'] ?? []) !== []) {
                $zonen = $lj['tariffZones'];
                break;
            }
        }
        $mvvPreis = $zonen !== [] ? Fares::mvvPrice($zonen, $discounts) : null;
        if ($mvvPreis !== null) {
            $alle = true;
            foreach ($journeys as $i => $j) {
                $echt = ($j['price']['estimated'] ?? true) === false && ($j['price']['source'] ?? '') !== 'mvv';
                if (Fares::isLocalOnly($j) && !$echt) {
                    $journeys[$i]['price'] = $mvvPreis;
                    $journeys[$i]['tariffZones'] = $zonen;
                } else {
                    $alle = false;
                }
            }
            if ($alle) {
                $priceSource = 'mvv';
            }
        }
    }

    // Zubringer in München: das Stück in der Stadt kostet eine eigene
    // MVV-Fahrkarte - die steht mit Betrag an der Verbindung, nicht nur mit
    // den Zonen. Siehe CityTrips::compose().
    foreach ($journeys as $i => $j) {
        if (isset($j['feeder']) && ($j['feeder']['tariffZones'] ?? []) !== []) {
            $journeys[$i]['feeder']['price'] = Fares::mvvPrice($j['feeder']['tariffZones'], $discounts);
        }
    }

    // Fußwege: Koordinaten an beiden Enden, Länge, notfalls geschätzte
    // Gehzeit - die Karte zeichnet sie gestrichelt. Siehe Walks.
    $endpunkt = static function (string $id, string $prefix) use ($coord): array {
        $adresse = Walks::parse($id);
        return $adresse ?? ['lat' => $coord($prefix . 'Lat'), 'lon' => $coord($prefix . 'Lon'), 'name' => ''];
    };
    $vonPunkt = $endpunkt($from, 'from');
    $nachPunkt = $endpunkt($to, 'to');
    foreach ($journeys as $i => $j) {
        $journeys[$i] = Walks::complete($j, $vonPunkt, $nachPunkt);
        // Für alle Quellen gleich, auch die, die annotateTransfers() nicht
        // durchlaufen: Ist-Zeiten der Reise um den Fußweg verschoben.
        $enden = CityTrips::realEnds($journeys[$i]);
        if ($enden !== null) {
            [$journeys[$i]['departureReal'], $journeys[$i]['arrivalReal']] = $enden;
        }
    }
    // DIESELBEN ZÜGE, NUR EIN ANDERER FUSSWEG: dann bleibt die schnellste.
    // Auch innerhalb einer Quelle - die DB bietet zum selben Zug gern den
    // Weg über zwei verschiedene Ausgänge an.
    $journeys = CityTrips::fastestPerTrains($journeys);

    $payload = [
        'journeys'    => $journeys,
        'priceSource' => $priceSource,
        'discounts'   => $discounts,
        'notices'     => $notices,
        // Womit sich die nächste Seite holen lässt; null = Ende der Fahne.
        'scroll'      => $scrollF,
        // Dasselbe rückwärts, für den Knopf "Frühere Verbindungen".
        'scrollBack'  => $scrollB,
    ];

    // Leere Ergebnisse NICHT cachen. Sonst friert eine einmalige leere
    // Antwort (temporärer Provider-Aussetzer, kaputter Konfig-Zustand,
    // exotische Kombination) den Nutzer für die nächsten Minuten in
    // "0 Verbindungen" ein, obwohl schon der nächste Live-Aufruf wieder
    // Treffer hätte.
    if ($journeys !== []) {
        $cache->set($cacheKey, $payload);
    }
    ok($payload + ['cached' => false]);
}

function mergeLegFlags(array &$legs, array $dbLegs): void
{
    $byNumber = [];
    $dbTrains = [];
    foreach ($dbLegs as $dl) {
        if (($dl['mode'] ?? '') !== 'train') {
            continue;
        }
        $dbTrains[] = $dl;
        $num = trim((string) ($dl['trainNumber'] ?? ''));
        if ($num !== '') {
            $byNumber[$num] = $dl;
        }
    }

    // Eigene Zugabschnitte in derselben Reihenfolge - Grundlage für den
    // Positionsabgleich weiter unten.
    $ownTrains = [];
    foreach ($legs as $i => $leg) {
        if (($leg['mode'] ?? '') === 'train') {
            $ownTrains[] = $i;
        }
    }
    $sameShape = count($ownTrains) === count($dbTrains);

    foreach ($legs as $i => $leg) {
        if (($leg['mode'] ?? '') !== 'train') {
            continue;
        }
        $num = trim((string) ($leg['trainNumber'] ?? ''));
        $match = $num !== '' ? ($byNumber[$num] ?? null) : null;

        // Bei S-Bahnen nennt die DB die Linie ("S8"), die ÖBB die Zugnummer
        // ("35884") - über die Nummer findet sich da nichts. Haben beide
        // Quellen gleich viele Zugabschnitte, ist die Position eindeutig
        // genug: die Verbindung wurde ja bereits über Ab- UND Ankunftszeit
        // zugeordnet.
        if ($match === null && $sameShape) {
            $pos = array_search($i, $ownTrains, true);
            $match = $pos !== false ? ($dbTrains[$pos] ?? null) : null;
        }

        if ($match === null) {
            continue;
        }
        if (!empty($match['dTicket'])) {
            $legs[$i]['dTicket'] = $match['dTicket'];
        }
        if (!empty($match['occupancy'])) {
            $legs[$i]['occupancy'] = $match['occupancy'];
        }
        if (($leg['operator'] ?? '') === '' && ($match['operator'] ?? '') !== '') {
            $legs[$i]['operator'] = $match['operator'];
        }

        // Echtzeit übernehmen, wenn die DB welche hat - aber nur für ein
        // Ende, an dem auch der DB-Abschnitt beginnt bzw. endet. Die DB
        // bietet zum selben Zug gern einen anderen Weg an: ICE 562 München
        // -> Ulm und dort umsteigen, ankommend 17:02 statt 17:10 - das passte
        // zur Verbindung, und die Ankunft in Ulm (ist 16:20) stand dann
        // grün als Ankunft in Stuttgart da.
        $gleichAb = sameStopPlace($leg['from'] ?? [], $match['from'] ?? []);
        $gleichAn = sameStopPlace($leg['to'] ?? [], $match['to'] ?? []);
        foreach (['departureReal' => $gleichAb, 'arrivalReal' => $gleichAn, 'delay' => $gleichAb] as $k => $gilt) {
            if ($gilt && ($match[$k] ?? null) !== null) {
                $legs[$i][$k] = $match[$k];
            }
        }
        if (!empty($match['hasRealtime'])) {
            $legs[$i]['hasRealtime'] = true;
        }
        if (!empty($match['remarks'])) {
            $legs[$i]['remarks'] = $match['remarks'];
        }
        // Ausstattung (Bordrestaurant, WLAN, Reservierungspflicht) und
        // gestörte Aufzüge am Ein- und Ausstieg - beides kennt nur die DB.
        if (!empty($match['amenities'])) {
            $legs[$i]['amenities'] = $match['amenities'];
        }
        if (!empty($match['stationNotes']) && $gleichAb && $gleichAn) {
            $legs[$i]['stationNotes'] = $match['stationNotes'];
        }
        // Zweite Quelle für die Live-Verfolgung: kennt HAFAS für die
        // Münchner S-Bahn nur den Fahrplan, hat die DB oft die Ist-Zeit.
        if (!empty($match['dbJourneyId'])) {
            $legs[$i]['dbJourneyId'] = $match['dbJourneyId'];
        }
    }
}

/**
 * Markiert knappe Umstiege.
 *
 * Die Umsteigezeit ist die Lücke zwischen Ankunft des einen und Abfahrt des
 * nächsten Zuges. Was knapp ist, hängt vom Bahnhof ab - als Faustregel
 * gelten unter 5 Minuten als riskant und unter 10 als knapp. Fußwege
 * zwischen den Zügen werden mitgerechnet, denn die zählen ja auch.
 *
 * Liegen Ist-Zeiten vor (von der DB), wird ZUSAETZLICH mit ihnen gerechnet:
 * ein im Fahrplan bequemer Umstieg kann durch eine Verspätung schon vor der
 * Abfahrt geplatzt sein. Das steht dann als eigener Wert an der Verbindung,
 * damit die Anzeige Plan und Wirklichkeit auseinanderhalten kann.
 *
 * Zusätzlich wird die knappste Umsteigezeit der ganzen Verbindung vermerkt,
 * damit die Liste danach warnen kann.
 */
function annotateTransfers(array $journey): array
{
    $legs = $journey['legs'] ?? [];
    $minGap = null;
    $minLiveGap = null;

    for ($i = 0; $i < count($legs); $i++) {
        if (($legs[$i]['mode'] ?? '') !== 'train') {
            continue;
        }
        // Nächsten Zug suchen; Fußwege dazwischen überspringen.
        $next = null;
        for ($k = $i + 1; $k < count($legs); $k++) {
            if (($legs[$k]['mode'] ?? '') === 'train') {
                $next = $k;
                break;
            }
        }
        if ($next === null) {
            break;
        }

        $arr = toTimestamp($legs[$i]['arrival'] ?? null);
        $dep = toTimestamp($legs[$next]['departure'] ?? null);
        if ($arr === null || $dep === null) {
            continue;
        }

        $gap = (int) round(($dep - $arr) / 60);
        $legs[$next]['transferMin'] = $gap;
        $legs[$next]['transferRisk'] = $gap < 5 ? 'risky' : ($gap < 10 ? 'tight' : 'ok');

        if ($minGap === null || $gap < $minGap) {
            $minGap = $gap;
        }

        // Dasselbe noch einmal mit den Ist-Zeiten, soweit vorhanden.
        $arrReal = toTimestamp($legs[$i]['arrivalReal'] ?? null) ?? $arr;
        $depReal = toTimestamp($legs[$next]['departureReal'] ?? null) ?? $dep;
        if (($legs[$i]['arrivalReal'] ?? null) !== null || ($legs[$next]['departureReal'] ?? null) !== null) {
            $liveGap = (int) round(($depReal - $arrReal) / 60);
            $legs[$next]['transferMinLive'] = $liveGap;
            if ($minLiveGap === null || $liveGap < $minLiveGap) {
                $minLiveGap = $liveGap;
            }
        }
    }

    $journey['legs'] = $legs;
    $journey['minTransferMin'] = $minGap;
    $journey['transferRisk'] = $minGap === null
        ? null
        : ($minGap < 5 ? 'risky' : ($minGap < 10 ? 'tight' : 'ok'));
    $journey['minTransferLive'] = $minLiveGap;

    // Größte Verspätung über alle Abschnitte, für die Trefferliste.
    $delay = null;
    foreach ($legs as $l) {
        if (($l['delay'] ?? null) !== null) {
            $delay = $delay === null ? (int) $l['delay'] : max($delay, (int) $l['delay']);
        }
    }
    $journey['delay'] = $delay;

    // Ist-Abfahrt und Ist-Ankunft der ganzen Reise: erster und letzter Zug -
    // um den Fußweg davor bzw. danach verschoben, siehe CityTrips::realEnds().
    [$journey['departureReal'], $journey['arrivalReal']] = CityTrips::realEnds($journey)
        ?? [$journey['departureReal'] ?? null, $journey['arrivalReal'] ?? null];

    return $journey;
}
