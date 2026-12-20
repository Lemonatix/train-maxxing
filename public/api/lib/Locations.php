<?php
/**
 * Ortssuche aus mehreren Quellen.
 *
 * WARUM MEHRERE:
 * Die ÖBB-Suche ist auf Österreich geeicht. Die Anfrage "Marienplatz" liefert
 * dort Graz, Viehofen und Hafnerbach - aber nicht München. Umgekehrt kennt die
 * DB-Suche den deutschen Nahverkehr bis hinunter zur einzelnen U-Bahn-Station,
 * ist aber bei kleinen österreichischen und Schweizer Halten dünner. Beide
 * verpassen regelmäßig die reinen Münchner U-Bahn-/Tram-Halte (Odeonsplatz,
 * Sendlinger Tor); dafür ergänzt die MVG die Trefferliste.
 *
 * Die Quellen werden abgefragt, über die ID und ersatzweise über den
 * normalisierten Namen zusammengeführt und nach Bedeutung sortiert:
 * Fernverkehrsknoten zuerst, dann Regional-, dann Stadtverkehr. Das
 * entspricht in der Praxis der Größe des Ortes.
 *
 * Die Fahrplansuche läuft weiterhin über HAFAS. Halte, die nur die MVG
 * kennt, werden mit noJourneys=true markiert - die Endpoints der MVG-API
 * kennen keine Verbindungsauskunft, und HAFAS würde die MVG-globalIds
 * nicht verstehen.
 */
final class Locations
{
    /**
     * Gewicht je Produktgattung - der Ersatz für "Größe des Ortes", den die
     * APIs nicht mitliefern.
     *
     * U-Bahn und S-Bahn zählen bewusst hoch: Ein U-Bahn-Netz gibt es im
     * deutschsprachigen Raum nur in Großstädten. Ohne diese Gewichtung
     * gewinnt "Marienplatz, Schwerin" (Regionalhalt) gegen "München
     * Marienplatz" (S-/U-Bahn-Knoten mit 150.000 Fahrgästen am Tag).
     */
    /**
     * Sekunden, nach denen die Ortssuche nicht mehr auf langsame Quellen
     * wartet, wenn eine schon geantwortet hat. Beim Tippen zählt jede
     * Zehntelsekunde; der nächste Buchstabe fragt ohnehin neu.
     */
    private const SOFT_DEADLINE = 1.2;

    private const PRODUCT_SCORE = [
        'ICE'            => 1000,
        'EC_IC'          => 600,
        'IR'             => 300,
        'UBAHN'          => 200,
        'REGIONAL'       => 150,
        'SBAHN'          => 120,
        'TRAM'           => 40,
        'BUS'            => 6,
        'SCHIFF'         => 4,
        'ANRUFPFLICHTIG' => 1,
    ];

    private Http $http;
    private array $cfg;

    public function __construct(Http $http, array $cfg)
    {
        $this->http = $http;
        $this->cfg  = $cfg;
    }

    /**
     * Wie gut passt der Name auf die Suche?
     *
     * Das ist der WICHTIGSTE Faktor, wichtiger als die Größe des Bahnhofs.
     * Ohne ihn gewinnt "Schendlingen (Bregenz)" gegen "Sendlinger Tor,
     * München", weil HAFAS unscharf sucht und Schendlingen ein
     * Fernverkehrshalt ist. Erst bei gleicher Namensqualität entscheidet,
     * wie bedeutend die Station ist.
     */
    private static function nameRelevance(string $query, string $name): int
    {
        $q = self::normalize($query);
        $n = self::normalize($name);

        if ($q === '' || $n === '') {
            return 0;
        }
        if ($n === $q) {
            return 5;                       // exakt
        }
        // Als ganzes Wort enthalten - egal ob vorn oder hinten. Bahnhofsnamen
        // stellen die Stadt mal voran ("München Marienplatz") und mal
        // nach ("Marienplatz, München"); beides ist gleich gut.
        if (preg_match('/(^|[\s,\-\/])' . preg_quote($q, '/') . '($|[\s,\-\/\(])/', $n) === 1) {
            return 4;
        }
        if (str_starts_with($n, $q)) {
            return 4;                       // "Wien" -> "Wien Hbf"
        }
        if (str_contains($n, $q)) {
            return 2;                       // irgendwo enthalten
        }
        // Alle Wörter der Suche kommen vor, nur in anderer Reihenfolge
        $words = array_filter(explode(' ', $q));
        if ($words !== []) {
            foreach ($words as $w) {
                if (!str_contains($n, $w)) {
                    return 0;
                }
            }
            return 1;
        }
        return 0;
    }

    /** Kleinschreibung, Umlaute aufgelöst, Sonderzeichen vereinheitlicht. */
    private static function normalize(string $s): string
    {
        $s = mb_strtolower(trim($s));
        $s = strtr($s, [
            'ä' => 'ae', 'ö' => 'oe', 'ü' => 'ue', 'ß' => 'ss',
            'à' => 'a', 'á' => 'a', 'â' => 'a', 'è' => 'e', 'é' => 'e',
            'ê' => 'e', 'ì' => 'i', 'í' => 'i', 'ò' => 'o', 'ó' => 'o',
            'ù' => 'u', 'ú' => 'u', 'ç' => 'c',
        ]);
        return preg_replace('/\s+/', ' ', $s) ?? $s;
    }

    /**
     * @return array{ok:bool,error:?string,data:array,sources:array}
     */
    public function search(string $query, int $limit = 10): array
    {
        $byId    = [];
        $sources = [];
        $errors  = [];
        // Adressen und POIs, je Quelle in deren Reihenfolge. DB zuerst: sie
        // kennt Deutschland, die ÖBB Österreich.
        $orte    = [];

        // Alle Quellen gleichzeitig: erst aufzeichnen, was sie fragen
        // würden, dann alles auf einmal schicken - siehe Http::record().
        // Nacheinander addierten sich drei Antwortzeiten zu einer Sekunde.
        //
        // Wer schon geantwortet hat, wartet nicht auf den Nachzügler: die ÖBB
        // braucht ab und zu fünf Sekunden für "Graz", die DB hat Graz Hbf
        // längst geliefert. Nach SOFT_DEADLINE gilt, was da ist - aber nur,
        // wenn eine fertige Antwort den gesuchten Namen überhaupt enthält.
        // Für "Wien Mitte-Landstraße" liefert die DB Dortmund-Mitte; dann
        // wird auf die ÖBB gewartet, die den Bahnhof kennt.
        $genug = static function (array $fertig) use ($query): bool {
            foreach ($fertig as $res) {
                if ($res['ok'] && mb_stripos($res['body'], $query) !== false) {
                    return true;
                }
            }
            return false;
        };
        $komplett = Http::prefetch(Http::record(fn () => $this->ask($query, $limit)), self::SOFT_DEADLINE, $genug);
        $antworten = $this->ask($query, $limit);

        // DB: beste Abdeckung für Deutschland inkl. Stadtverkehr.
        // ÖBB: ergänzt AT/CH-Halte, die die DB nicht kennt.
        // MVG: schließt die Münchner Nahverkehrslücke (Odeonsplatz & Co).
        $umwandeln = ['db' => 'fromDb', 'oebb' => 'fromOebb', 'mvg' => 'fromMvg'];
        $ausland = [];   // DB-Halte im Ausland mit DB-eigener Nummer, siehe unten
        $oebbHalte = [];
        foreach ($antworten as $quelle => $res) {
            $sources[$quelle] = $res['ok'];
            if (!$res['ok']) {
                $errors[] = $res['error'];
                continue;
            }
            foreach ($res['data'] as $i => $loc) {
                $l = $this->{$umwandeln[$quelle]}($loc, $i);
                if ($quelle === 'db' && self::dbForeignLocalId($l)) {
                    $ausland[] = $l;
                    continue;
                }
                if ($quelle === 'oebb') {
                    $oebbHalte[] = $l;
                }
                $this->merge($byId, $l);
            }
            // Die MVG liefert nur Haltestellen; Adressen kommen von DB und ÖBB.
            if ($quelle !== 'mvg') {
                array_push($orte, ...($res['places'] ?? []));
            }
        }

        // DB-NUMMERN IM AUSLAND: Für Halte in Österreich und der Schweiz hat
        // die DB eigene Nummern ("Niederau Wildenbach, Wildschönau (A)" ist
        // 313363). Die Verbindungssuche fragt aber die ÖBB, und die liest
        // 313363 als ihre eigene Nummer - Peygarten-Ottenstein in
        // Niederösterreich. In Deutschland sind die Nummern beider gleich.
        // Also: die ÖBB-Haltestelle an derselben Stelle nehmen; gibt es
        // keine, den Treffer weglassen statt in einen falschen Ort zu führen.
        foreach ($ausland as $l) {
            $nah = self::nearest($l, $oebbHalte, 300);
            if ($nah !== null) {
                $this->merge($byId, ['id' => $nah['id']] + $l);
            }
        }

        // Zweiter Pass: MVG-only-Treffer (mvg:...-IDs) mit HAFAS-Treffern
        // gleichen Namens zusammenführen, damit "Marienplatz" nicht zweimal
        // in der Liste steht. Der HAFAS-Eintrag gewinnt die Anzeige, die MVG
        // steuert nur zusätzliche Verkehrsmittel bei.
        $this->foldMvgIntoHafas($byId);

        // Schweizer Adressen, falls die DB ausgefallen ist - VOR die der ÖBB,
        // die in diesem Fall nur österreichische Namensvettern liefert.
        $ch = $this->swissFallback($query, $antworten);
        if ($ch !== []) {
            $orte = array_merge($ch, $orte);
            $sources['ch'] = true;
        }

        $orte = self::pickPlaces($query, $orte);

        if ($byId === []) {
            return [
                'ok'      => $errors === [] || $orte !== [],
                'error'   => $orte === [] ? ($errors[0] ?? null) : null,
                'data'    => $orte,
                'sources' => $sources,
                'complete' => $komplett,
            ];
        }

        // Endgültige Reihenfolge: erst wie gut der Name passt, dann wie weit
        // vorn die Quelle den Treffer selbst sieht, zuletzt die Bedeutung der
        // Station. Treffer, deren Name gar nicht passt, fliegen raus - HAFAS
        // sucht unscharf und liefert sonst Orte, die niemand gemeint hat.
        $out = [];
        foreach ($byId as $row) {
            $rel = self::nameRelevance($query, $row['name']);
            if ($rel === 0) {
                continue;
            }
            $row['relevance'] = $rel;
            $out[] = $row;
        }

        // Bleibt nichts übrig, lieber die unscharfen Treffer zeigen als nichts.
        if ($out === []) {
            $out = array_values($byId);
            foreach ($out as &$r) {
                $r['relevance'] = 0;
            }
            unset($r);
        }

        usort($out, static function ($a, $b) {
            // Effektive Namens-Passung: reine MVG-Halte (kein Fahrplan) werden
            // um 2 abgewertet. So lässt ein exakter Bushaltestellen-Treffer
            // ("Marienplatz" in Kleinstädten, relevance 5, noJourneys) den
            // "München Marienplatz" (relevance 4, routbar) vorbei. Ohne diese
            // Abwertung gewinnen die MVG-Bus-Halte ausschließlich per Namen,
            // obwohl von ihnen keine Fahrplansuche möglich ist.
            $aRel = $a['relevance'] - (($a['noJourneys'] ?? false) ? 2 : 0);
            $bRel = $b['relevance'] - (($b['noJourneys'] ?? false) ? 2 : 0);
            if ($aRel !== $bRel) {
                return $bRel <=> $aRel;
            }
            if ($a['score'] !== $b['score']) {
                return $b['score'] <=> $a['score'];
            }
            return $a['rank'] <=> $b['rank'];
        });

        $out = array_slice($out, 0, $limit);
        foreach ($out as &$row) {
            unset($row['score'], $row['rank'], $row['relevance']);
            // Interne Merge-Felder gehören nicht ins JSON.
            unset($row['place']);
        }
        unset($row);

        // Adressen hinter die Bahnhöfe - außer die Eingabe sieht nach einer
        // Adresse aus. Dann ist die Hausnummer gemeint, nicht der Bahnhof
        // "Leopoldstraße" in Lahr.
        $out = self::looksLikeAddress($query)
            ? array_merge($orte, $out)
            : array_merge($out, $orte);

        return ['ok' => true, 'error' => null, 'data' => $out, 'sources' => $sources, 'complete' => $komplett];
    }

    /**
     * Die Quellen fragen - in fester Reihenfolge, DB zuerst: sie kennt
     * Deutschland, die ÖBB Österreich.
     *
     * @return array<string,array{ok:bool,error:?string,data:array,places?:array}>
     */
    private function ask(string $query, int $limit): array
    {
        $out = [];
        if (($this->cfg['db']['enabled'] ?? false) === true) {
            $out['db'] = (new DbVendo($this->http, $this->cfg['db']))->locations($query, $limit);
        }
        $out['oebb'] = (new OebbHafas($this->http, $this->cfg['oebb']))->locations($query, $limit);
        if (($this->cfg['mvg']['enabled'] ?? false) === true) {
            $out['mvg'] = (new Mvg($this->http, $this->cfg['mvg']))->locations($query, $limit);
        }
        return $out;
    }

    /**
     * Schweizer Adressen von opendata.ch - NUR wenn die DB ausgefallen ist.
     *
     * Nachgemessen (Dezember 2026, sechs Adressen in Zürich, Wädenswil, Genf,
     * Lugano, Basel, Bern): die DB findet Schweizer Adressen alle selbst. Die
     * ÖBB findet keine einzige und schlägt stattdessen österreichische vor -
     * für "Dorfstrasse 5 Wädenswil" Going am Wilden Kaiser. Fällt die DB aus
     * (Akamai blockt Rechenzentrums-IPs, siehe README), bliebe für die
     * Schweiz also nur dieser Unsinn. Genau dann springt opendata.ch ein.
     *
     * Bewusst NICHT parallel zu den anderen: die Ortssuche läuft bei jedem
     * Tastendruck, und opendata.ch drosselt bei Last mit HTTP 429. Im
     * Normalfall - DB erreichbar - kostet das hier keine einzige Anfrage.
     *
     * @param array<string,array> $antworten die Antworten aus ask()
     * @return array<int,array<string,mixed>> Adressen, nach Namen gefiltert
     */
    private function swissFallback(string $query, array $antworten): array
    {
        $dbOk = ($antworten['db']['ok'] ?? false) === true;
        if ($dbOk
            || ($this->cfg['swiss']['enabled'] ?? false) !== true
            || ($this->cfg['swiss']['addresses'] ?? true) !== true
            || !self::looksLikeAddress($query)) {
            return [];
        }
        $res = (new SwissTransport($this->http, $this->cfg['swiss']))->addresses($query);
        // "Bahnhofstrasse 1" gibt es in jedem Schweizer Ort. Wer "Leopold-
        // straße 50 München" sucht, soll keine Zürcher Leopoldstrasse
        // untergeschoben bekommen: nur, was alle Wörter der Eingabe enthält.
        return array_values(array_filter(
            $res['places'] ?? [],
            fn($p) => self::nameRelevance($query, (string) $p['name']) > 0
        ));
    }

    /** Höchstens so viele Adressen bzw. POIs je Suche. */
    private const MAX_ADDRESSES = 4;
    private const MAX_POIS = 2;

    /**
     * Die Adressen und POIs, die in die Vorschlagsliste kommen: ohne
     * Doppelte (DB und ÖBB kennen beide die Grenzregion), gedeckelt.
     *
     * @param array<int,array<string,mixed>> $orte
     * @return array<int,array<string,mixed>>
     */
    private static function pickPlaces(string $query, array $orte): array
    {
        $out = [];
        $gesehen = [];
        $anzahl = ['address' => 0, 'poi' => 0];
        $max = ['address' => self::MAX_ADDRESSES, 'poi' => self::MAX_POIS];
        foreach ($orte as $o) {
            $kind = $o['kind'] === 'poi' ? 'poi' : 'address';
            // Gleicher Ort: auf rund 30 m gleiche Koordinaten.
            $key = sprintf('%.4f,%.4f', $o['lat'], $o['lon']);
            if (isset($gesehen[$key]) || $anzahl[$kind] >= $max[$kind]) {
                continue;
            }
            // POIs sucht HAFAS sehr unscharf ("Bahnhofstrasse 10" liefert
            // jeden Zahnarzt an einer Bahnhofstraße). Nur behalten, wenn der
            // Name wirklich passt.
            if ($kind === 'poi' && self::nameRelevance($query, (string) $o['name']) === 0) {
                continue;
            }
            $gesehen[$key] = true;
            $anzahl[$kind]++;
            $out[] = $o;
        }
        // Adressen vor POIs.
        usort($out, static fn($a, $b) => ($a['kind'] === 'poi') <=> ($b['kind'] === 'poi'));
        return $out;
    }

    /**
     * Ein Halt aus der DB-Suche mit DB-eigener Nummer im Ausland: keine
     * siebenstellige Bahnhofsnummer, und der Name endet mit dem Länderzusatz
     * der DB ("(A)", "(CH)").
     */
    public static function dbForeignLocalId(array $loc): bool
    {
        return !preg_match('/^\d{7}$/', (string) ($loc['id'] ?? ''))
            && preg_match('/\((A|CH|I|F|CZ|SK|SLO|H|FL)\)\s*$/u', (string) ($loc['name'] ?? '')) === 1;
    }

    /** Der nächste Halt aus $liste höchstens $maxM Meter von $loc, sonst null. */
    private static function nearest(array $loc, array $liste, float $maxM): ?array
    {
        if (!isset($loc['lat'], $loc['lon'])) {
            return null;
        }
        $best = null;
        foreach ($liste as $o) {
            if (!isset($o['lat'], $o['lon'])) {
                continue;
            }
            $m = hypot(($o['lat'] - $loc['lat']) * 111320, ($o['lon'] - $loc['lon']) * 111320 * cos(deg2rad($loc['lat'])));
            if ($m <= $maxM && ($best === null || $m < $best[0])) {
                $best = [$m, $o];
            }
        }
        return $best[1] ?? null;
    }

    /** Hausnummer oder typische Straßenendung in der Eingabe? */
    public static function looksLikeAddress(string $query): bool
    {
        return preg_match('/\d|stra(ss|ß)e\b|str\.|weg\b|gasse\b|allee\b|ring\b|platz\s+\d/iu', $query) === 1;
    }

    /**
     * Führt Treffer beider Quellen zusammen. Gleiche EVA = gleicher Ort;
     * fehlende Angaben werden aus der jeweils anderen Quelle ergänzt.
     */
    private function merge(array &$byId, array $loc): void
    {
        $key = $loc['id'] !== '' ? $loc['id'] : mb_strtolower($loc['name']);
        if (!isset($byId[$key])) {
            $byId[$key] = $loc;
            return;
        }

        $old = $byId[$key];
        // Das höhere Gewicht gewinnt, fehlende Felder werden aufgefüllt.
        $byId[$key] = [
            'id'           => $old['id'] !== '' ? $old['id'] : $loc['id'],
            'name'         => $old['name'] !== '' ? $old['name'] : $loc['name'],
            'place'        => $old['place'] !== '' ? $old['place'] : ($loc['place'] ?? ''),
            'country'      => $old['country'] !== '' ? $old['country'] : $loc['country'],
            'lat'          => $old['lat'] ?? $loc['lat'],
            'lon'          => $old['lon'] ?? $loc['lon'],
            'products'     => array_values(array_unique(array_merge($old['products'], $loc['products']))),
            'longDistance' => $old['longDistance'] || $loc['longDistance'],
            'score'        => max($old['score'], $loc['score']),
            'rank'         => min($old['rank'], $loc['rank']),
            'noJourneys'   => ($old['noJourneys'] ?? false) && ($loc['noJourneys'] ?? false),
        ];
    }

    /**
     * MVG-only-Einträge (id-Prefix "mvg:") mit HAFAS-Einträgen gleichen
     * Namens verschmelzen. HAFAS liefert oft kombinierte Namen ("München,
     * Marienplatz"), MVG splittet in `place` + `name`. Deshalb werden beide
     * Seiten in einen sortierten Wort-Kanon gebracht: Reihenfolge egal,
     * "München Marienplatz" == "Marienplatz, München" == "Marienplatz München".
     */
    private function foldMvgIntoHafas(array &$byId): void
    {
        // Index: sortierter Wortkanon -> Key eines Nicht-MVG-Eintrags.
        $anchor = [];
        foreach ($byId as $key => $row) {
            if (str_starts_with((string) $key, 'mvg:')) {
                continue;
            }
            $canon = self::nameCanon(($row['place'] ?? '') . ' ' . $row['name']);
            if ($canon !== '') {
                $anchor[$canon] = $key;
            }
        }

        foreach ($byId as $key => $row) {
            if (!str_starts_with((string) $key, 'mvg:')) {
                continue;
            }
            $canon = self::nameCanon(($row['place'] ?? '') . ' ' . $row['name']);
            if ($canon === '' || !isset($anchor[$canon])) {
                continue;
            }
            $target = $byId[$anchor[$canon]];
            $target['products'] = array_values(array_unique(array_merge(
                $target['products'],
                $row['products']
            )));
            $target['lat'] = $target['lat'] ?? $row['lat'];
            $target['lon'] = $target['lon'] ?? $row['lon'];
            // MVG-Portfolio kann die Bedeutung erhöhen (U-Bahn-Anschluss zählt).
            $target['score'] = $this->scoreOf($target['products']);
            $byId[$anchor[$canon]] = $target;
            unset($byId[$key]);
        }
    }

    /**
     * Sortierter Wort-Kanon für den Merge-Vergleich. Kleinschreibung,
     * Umlaute aufgelöst, Kommas & Bindestriche entfernt, dann Wörter
     * alphabetisch sortiert. "München, Marienplatz" -> "marienplatz muenchen".
     */
    private static function nameCanon(string $s): string
    {
        $n = self::normalize($s);
        $n = str_replace([',', '-', '/', '(', ')'], ' ', $n);
        $words = array_values(array_filter(explode(' ', $n), static fn($w) => $w !== ''));
        sort($words);
        return implode(' ', $words);
    }

    private function fromDb(array $loc, int $rank): array
    {
        $products = $loc['products'] ?? [];
        return [
            'id'           => (string) ($loc['evaId'] ?? ''),
            'name'         => (string) ($loc['name'] ?? ''),
            // Ort/Stadt-Teil für den Namen-Merge mit MVG. Die DB liefert ihn
            // nicht separat, deshalb fällt der Vergleich auf den Namen zurück.
            'place'        => '',
            'country'      => (string) ($loc['country'] ?? ''),
            'lat'          => $loc['lat'] ?? null,
            'lon'          => $loc['lon'] ?? null,
            'products'     => $products,
            'longDistance' => (bool) array_intersect($products, ['ICE', 'EC_IC']),
            'score'        => $this->scoreOf($products),
            // Verschachtelte Ränge: bei Gleichstand gewinnt die DB, weil sie
            // den Nahverkehr feiner auflöst.
            'rank'         => $rank * 2,
            'noJourneys'   => false,
        ];
    }

    private function fromOebb(array $loc, int $rank): array
    {
        // Die Produkte kommen aus der HAFAS-Klassenmaske und tragen dieselben
        // Namen wie bei der DB - dadurch ist die Bewertung vergleichbar.
        $products = $loc['products'] ?? [];

        return [
            'id'           => (string) ($loc['id'] ?? ''),
            'name'         => (string) ($loc['name'] ?? ''),
            'place'        => '',
            'country'      => (string) ($loc['country'] ?? ''),
            'lat'          => $loc['lat'] ?? null,
            'lon'          => $loc['lon'] ?? null,
            'products'     => $products,
            'longDistance' => (bool) ($loc['longDistance'] ?? false),
            'score'        => $this->scoreOf($products),
            'rank'         => $rank * 2 + 1,
            'noJourneys'   => false,
        ];
    }

    /**
     * MVG-Treffer. Für HAFAS unbekannte Halte lassen sich mit diesen IDs
     * nicht anrouten - das Flag noJourneys sagt dem Frontend, dass die
     * Verbindungssuche für diesen Halt nicht funktioniert. In der Praxis
     * wird das aber selten sichtbar, weil `foldMvgIntoHafas` die meisten
     * MVG-Einträge in die zugehörigen HAFAS-Treffer verschmilzt.
     */
    private function fromMvg(array $loc, int $rank): array
    {
        $products = $loc['products'] ?? [];
        return [
            'id'           => (string) ($loc['id'] ?? ''),
            'name'         => (string) ($loc['name'] ?? ''),
            'place'        => (string) ($loc['place'] ?? ''),
            'country'      => (string) ($loc['country'] ?? 'de'),
            'lat'          => $loc['lat'] ?? null,
            'lon'          => $loc['lon'] ?? null,
            'products'     => $products,
            'longDistance' => (bool) ($loc['longDistance'] ?? false),
            'score'        => $this->scoreOf($products),
            // MVG darf im Zweifel nach DB/ÖBB gereiht werden - HAFAS-Halte
            // sind für die App wertvoller, weil sie anroutbar sind.
            'rank'         => $rank * 2 + 5,
            'noJourneys'   => true,
        ];
    }

    /** @param string[] $products */
    private function scoreOf(array $products): int
    {
        $score = 0;
        foreach ($products as $p) {
            $score += self::PRODUCT_SCORE[$p] ?? 0;
        }
        return $score;
    }
}
