<?php
/**
 * Störungen und Bauarbeiten im Stadtverkehr - für die Städte außer München
 * (dort sind es MVG und MVV, siehe Mvg.php und MvvEfa.php).
 *
 * EINE QUELLE, VIELE STÄDTE. Fast alle deutschen Verkehrsverbünde betreiben
 * dieselbe Auskunft (EFA), und die beantwortet XML_ADDINFO_REQUEST ohne
 * Schlüssel: alle laufenden Meldungen des Verbunds, mit Linien und
 * Zeiträumen. Wien hat stattdessen eine eigene offene Schnittstelle.
 *
 * WAS ZUR STADT GEHÖRT, steht in `codes` (wer die Meldung herausgibt) oder
 * `betreiber` (wessen Linien sie betrifft). Nötig, weil manche Auskunft
 * weit über die Stadt hinausreicht: die des VRR führt siebenhundert
 * Meldungen bis ins Münsterland, die von Baden-Württemberg das ganze Land.
 *
 * WAS FEHLT: Berlin, Hamburg, Köln, Frankfurt, Leipzig, Hannover - für sie
 * ist keine Quelle ohne Schlüssel bekannt. Zürich, Basel und Bern stehen zwar im Datensatz der Schweiz (SwissSiriSx.php), aber mit
 * einer Handvoll verlegter Haltestellen; eine fast leere Liste sähe aus wie
 * "keine Störung". Lieber keine Stadt als eine, die das vortäuscht.
 */
final class CityAlerts
{
    private const UA = ['User-Agent' => 'transit-info/1.0'];

    private const VRR = 'https://efa.vrr.de/vrr';

    /**
     * `stadt` trennt Stadt- von Regionalbussen, wo die Auskunft alles "Bus"
     * nennt: gesucht wird in Betreiber und Linienname. `seite` ist die
     * Meldungsseite des Verbunds, für Meldungen, die nur aus dem Titel bestehen.
     */
    private const CITIES = [
        'muenchen'   => ['name' => 'München', 'land' => 'de', 'quelle' => 'MVG und MVV'],
        'augsburg'   => ['name' => 'Augsburg', 'land' => 'de', 'quelle' => 'AVV', 'url' => 'https://bahnland-bayern.de/efa', 'codes' => ['avv', 'AVG']],
        'bochum'     => ['name' => 'Bochum und Gelsenkirchen', 'land' => 'de', 'quelle' => 'BOGESTRA über den VRR', 'url' => self::VRR, 'codes' => ['BGS']],
        'dortmund'   => ['name' => 'Dortmund', 'land' => 'de', 'quelle' => 'DSW21 über den VRR', 'url' => self::VRR, 'codes' => ['DSW21']],
        'dresden'    => ['name' => 'Dresden', 'land' => 'de', 'quelle' => 'DVB über den VVO', 'url' => 'https://efa.vvo-online.de/VMSSL3', 'codes' => ['DVB'], 'betreiber' => 'DVB'],
        'duesseldorf' => ['name' => 'Düsseldorf', 'land' => 'de', 'quelle' => 'Rheinbahn über den VRR', 'url' => self::VRR, 'codes' => ['Rheinbahn']],
        'duisburg'   => ['name' => 'Duisburg', 'land' => 'de', 'quelle' => 'DVG über den VRR', 'url' => self::VRR, 'codes' => ['DVG']],
        'essen'      => ['name' => 'Essen und Mülheim', 'land' => 'de', 'quelle' => 'Ruhrbahn über den VRR', 'url' => self::VRR, 'codes' => ['VIA', 'EVAG']],
        'freiburg'   => ['name' => 'Freiburg', 'land' => 'de', 'quelle' => 'VAG über die EFA Baden-Württemberg', 'url' => 'https://www.efa-bw.de/nvbw', 'codes' => ['Freiburger Verkehrs AG (VAG)', 'Regio-Verkehrsverbund Freiburg (RVF)']],
        'karlsruhe'  => ['name' => 'Karlsruhe', 'land' => 'de', 'quelle' => 'KVV', 'url' => 'https://projekte.kvv-efa.de/sl3-alone', 'codes' => ['KVV'], 'seite' => 'https://www.kvv.de/fahrplan/verkehrsmeldungen.html', 'stadt' => '/Verkehrsbetriebe Karlsruhe/'],
        'mannheim'   => ['name' => 'Mannheim und Heidelberg', 'land' => 'de', 'quelle' => 'VRN', 'url' => 'https://www.vrn.de/mngvrn', 'codes' => ['vrn'], 'stadt' => '/\bRNV\b/'],
        'nuernberg'  => ['name' => 'Nürnberg', 'land' => 'de', 'quelle' => 'VGN', 'url' => 'https://efa.vgn.de/vgnExt_oeffi', 'codes' => ['vgn'], 'seite' => 'https://www.vgn.de/fahrplanaenderungen/'],
        'stuttgart'  => ['name' => 'Stuttgart', 'land' => 'de', 'quelle' => 'VVS und SSB', 'url' => 'https://www3.vvs.de/mngvvs', 'codes' => ['VVS', 'SSB'], 'stadt' => '/\bSSB\b/'],
        'ulm'        => ['name' => 'Ulm', 'land' => 'de', 'quelle' => 'DING', 'url' => 'https://www.ding.eu/ding3', 'codes' => ['Donau-Iller-Nahverkehrsverbund (DING)']],
        'wuppertal'  => ['name' => 'Wuppertal', 'land' => 'de', 'quelle' => 'WSW über den VRR', 'url' => self::VRR, 'codes' => ['wsw']],
        'linz'       => ['name' => 'Linz', 'land' => 'at', 'quelle' => 'Linz AG', 'url' => 'https://www.linzag.at/linz2', 'codes' => ['LL']],
        'wien'       => ['name' => 'Wien', 'land' => 'at', 'quelle' => 'Wiener Linien'],
    ];

    private const WIEN = 'https://www.wienerlinien.at/ogd_realtime/';

    private Http $http;

    public function __construct(Http $http)
    {
        $this->http = $http;
    }

    public static function knows(string $city): bool
    {
        return isset(self::CITIES[$city]);
    }

    /** @return array<int,array{id:string,name:string,land:string,quelle:string}> für die Auswahl im Frontend */
    public static function cities(): array
    {
        $out = [];
        foreach (self::CITIES as $id => $c) {
            $out[] = ['id' => $id, 'name' => $c['name'], 'land' => $c['land'], 'quelle' => $c['quelle']];
        }
        return $out;
    }

    /**
     * Die Meldungen einer Stadt. Teilt sie sich die Auskunft mit anderen
     * (Rhein-Ruhr: sechs Städte, drei Megabyte), kommen deren Meldungen
     * gleich mit - dann lädt sie der Nächste nicht noch einmal.
     *
     * @return array{ok:bool,error:?string,data:array<string,array>} je Stadt die Meldungen
     */
    public function messages(string $city): array
    {
        if ($city === 'wien') {
            return $this->vienna();
        }
        $url = self::CITIES[$city]['url'] ?? null;
        if ($url === null) {
            return ['ok' => false, 'error' => 'Unbekannte Stadt', 'data' => []];
        }
        $res = $this->http->getJson($url . '/XML_ADDINFO_REQUEST?' . http_build_query([
            'outputFormat' => 'rapidJSON', 'filterPublicationStatus' => 'current',
        ]), self::UA);
        $infos = $res['json']['infos']['current'] ?? null;
        if (!$res['ok'] || !is_array($infos)) {
            return ['ok' => false, 'error' => self::CITIES[$city]['quelle'] . ': HTTP ' . ($res['status'] ?? 0), 'data' => []];
        }
        $data = [];
        foreach (self::CITIES as $id => $c) {
            if (($c['url'] ?? null) === $url) {
                $data[$id] = self::fromEfa($infos, $id);
            }
        }
        return ['ok' => true, 'error' => null, 'data' => $data];
    }

    /** Die Meldungen einer Stadt aus der Antwort einer EFA, im Format von Mvg::messages(). */
    public static function fromEfa(array $infos, string $city): array
    {
        $c = self::CITIES[$city];
        $out = [];
        foreach ($infos as $m) {
            // "infrastructure" sind Aufzüge und Rolltreppen - keine Störung einer Linie.
            if (!is_array($m) || ($m['type'] ?? '') === 'infrastructure') {
                continue;
            }
            $linien = (array) ($m['affected']['lines'] ?? []);
            $code = (string) ($m['properties']['providerCode'] ?? '');
            $eigene = in_array($code, $c['codes'], true)
                || (isset($c['betreiber']) && in_array($c['betreiber'], array_map(static fn($l) => $l['operator']['name'] ?? '', $linien), true));
            if (!$eigene) {
                continue;
            }
            $link = $m['infoLinks'][0] ?? [];
            $titel = Text::plain((string) (($link['urlText'] ?? '') ?: ($link['title'] ?? '') ?: ($link['subtitle'] ?? '')));
            // Rheinbahn und BOGESTRA: `title` nennt nur die Linien, der Satz steht im Untertitel.
            if (($link['urlText'] ?? '') === '' && ($link['subtitle'] ?? '') !== '') {
                $titel = Text::plain((string) $link['subtitle']);
            }
            $text = Text::plain((string) ($link['content'] ?? ''));
            // "Hier alle Infos" ist kein Text, sondern die Beschriftung des Links.
            if (preg_match('/^hier (alle|weitere) infos?\W*$/iu', $text)) {
                $text = '';
            }
            $titel = trim((string) preg_replace('/\s+/u', ' ', $titel));
            if ($titel === '') {
                $titel = trim(mb_strimwidth(strtok($text, "\n") ?: '', 0, 140, '…'));
            }
            // Dresden hat Probemeldungen im Netz stehen ("test4").
            if ($titel === '' || preg_match('/^test\s*\d*$/i', $titel) || self::isLift($titel)) {
                continue;
            }
            $zeiten = [];
            foreach ((array) ($m['timestamps']['validity'] ?? []) as $z) {
                $zeiten[] = ['from' => $z['from'] ?? null, 'to' => $z['to'] ?? null];
            }
            $out[] = [
                'id'          => $city . ':' . (string) ($m['id'] ?? $titel),
                'type'        => (string) ($m['type'] ?? ''),
                'title'       => $titel,
                'description' => $text,
                'url'         => self::link((string) ($link['url'] ?? ''), (string) ($link['content'] ?? ''))
                    ?? ($text === '' ? ($c['seite'] ?? null) : null),
                'validFrom'   => $m['timestamps']['availability']['from'] ?? null,
                'validTo'     => $m['timestamps']['availability']['to'] ?? null,
                'incidents'   => $zeiten,
                'lines'       => self::lines($linien, $c['stadt'] ?? null),
                'provider'    => $code,
            ];
        }
        return $out;
    }

    /** Ein defekter Aufzug hält keine Bahn auf. "Neubau einer Aufzugsanlage" schon eher - das bleibt. */
    private static function isLift(string $titel): bool
    {
        return preg_match('/\b(aufzug(störung)?|aufzüge|rolltreppen?|fahrtreppen?)\b/iu', $titel) === 1;
    }

    /** Die Linien einer Meldung, jede einmal - die EFA nennt sie je Richtung. */
    private static function lines(array $linien, ?string $stadt): array
    {
        $out = [];
        foreach ($linien as $l) {
            $nummer = trim((string) ($l['number'] ?? ''));
            $name = (string) ($l['name'] ?? '');
            // Flixbus steht bei Bauarbeiten am Busbahnhof mit dabei, siebzig Mal.
            if ($nummer === '' || str_contains($name, 'Flixbus')) {
                continue;
            }
            $art = self::transportType($l, $stadt);
            // "RNV 5" -> "5", "S 1" -> "S1", "RB 26" -> "RB26".
            $label = (string) preg_replace(['/^RNV\s+/', '/^(RB|RE|IRE|MEX|S|U|X|N)\s+(\d)/'], ['', '$1$2'], $nummer);
            $out[$art . $label] ??= [
                'label'         => $label,
                'transportType' => $art,
                'network'       => '',
                'sev'           => str_contains($name, 'Ersatzverkehr') || str_contains($name, 'SEV'),
            ];
        }
        return array_values($out);
    }

    /**
     * Verkehrsmittel in den Typen der MVG. NACH DEM NAMEN, nicht nach der
     * Klasse: Klasse 3 ist beim VVS die Stadtbahn, beim VRN der Bus.
     */
    public static function transportType(array $l, ?string $stadt = null): string
    {
        $name = mb_strtolower((string) ($l['name'] ?? ''));
        $nummer = (string) ($l['number'] ?? '');
        $klasse = (int) ($l['product']['class'] ?? -1);
        return match (true) {
            preg_match('/ersatzverkehr|\bsev/', $name) === 1 => 'BUS',
            preg_match('/^u-bahn/', $name) === 1, $klasse === 2 && $name === '',
            // Stadtbahnen, die sich U nennen: Stuttgart, Dortmund, Düsseldorf.
            preg_match('/stadtbahn/', $name) === 1 && preg_match('/^U\d/', $nummer) === 1 => 'UBAHN',
            preg_match('/s-bahn/', $name) === 1 => 'SBAHN',
            preg_match('/fähre/u', $name) === 1 => 'FAEHRE',
            preg_match('/straßenbahn|strab\b|stadtbahn|schwebebahn|h-bahn|bergbahn|seilbahn|nightliner/u', $name) === 1 => 'TRAM',
            preg_match('/r-bahn|regionalzug|metropolexpress|^ic\b/', $name) === 1 => 'BAHN',
            preg_match('/regional|plusbus|taxi|\bast\b|ast-|rufbus|bürgerbus/u', $name) === 1 => 'REGIONAL_BUS',
            $stadt !== null => preg_match($stadt, ($l['operator']['name'] ?? '') . ' ' . ($l['name'] ?? '')) === 1 ? 'BUS' : 'REGIONAL_BUS',
            $klasse === 4 => 'TRAM',
            $klasse === 6 => 'REGIONAL_BUS',
            default => 'BUS',
        };
    }

    /**
     * Die Seite zur Meldung - nur eine, die es im Netz auch gibt: viele
     * Auskünfte tragen dort "http://noHost" oder eine interne Adresse ein.
     */
    public static function link(string $url, string $html): ?string
    {
        preg_match_all('/href\s*=\s*["\']([^"\']+)["\']/i', $html, $m);
        foreach ([$url, ...array_map('html_entity_decode', $m[1])] as $u) {
            $host = (string) parse_url($u, PHP_URL_HOST);
            if (preg_match('#^https?://#i', $u) && preg_match('/^([a-z0-9-]+\.)+[a-z]{2,}$/i', $host) && !str_contains($u, 'SHOWADDINFO')) {
                return $u;
            }
        }
        return null;
    }

    /** Wien: laufende Störungen und angekündigte Änderungen, zwei Abfragen. */
    private function vienna(): array
    {
        $res = $this->http->getJsonAll([
            'jetzt'  => self::WIEN . 'trafficInfoList',
            'planung' => self::WIEN . 'newsList?name=news',
        ], self::UA);
        $jetzt = $res['jetzt']['json']['data']['trafficInfos'] ?? null;
        $planung = $res['planung']['json']['data']['pois'] ?? null;
        // Ohne die laufenden Störungen wäre "nichts gemeldet" gelogen.
        if (!is_array($jetzt)) {
            return ['ok' => false, 'error' => 'Wiener Linien: HTTP ' . ($res['jetzt']['status'] ?? 0), 'data' => []];
        }
        return ['ok' => true, 'error' => null, 'data' => ['wien' => self::fromVienna($jetzt, is_array($planung) ? $planung : [])]];
    }

    public static function fromVienna(array $jetzt, array $planung): array
    {
        $out = [];
        foreach ([...$jetzt, ...$planung] as $m) {
            // Kategorie 1 sind Aufzüge, die übrigen Aufzüge stehen unter den Neuigkeiten.
            if (!is_array($m) || (int) ($m['refTrafficInfoCategoryId'] ?? 0) === 1 || self::isLift((string) ($m['title'] ?? ''))) {
                continue;
            }
            $lines = [];
            foreach ((array) ($m['relatedLinesDetails'] ?? []) as $l) {
                $label = trim((string) ($l['lineName'] ?? ''));
                if ($label !== '') {
                    $lines[$label] = [
                        'label'         => $label,
                        'transportType' => match ((string) ($l['vehicleType'] ?? '')) {
                            'ptMetro' => 'UBAHN', 'ptTrainS' => 'SBAHN', 'ptTram', 'ptTramWLB' => 'TRAM', default => 'BUS',
                        },
                        'network'       => '',
                        'sev'           => false,
                    ];
                }
            }
            $zeit = (array) ($m['time'] ?? []);
            // "2026-12-25T16:02:00.000+0100": die Zone ohne Doppelpunkt liest nicht jeder Browser.
            $iso = static function (?string $t): ?string {
                $s = $t ? strtotime($t) : false;
                return $s === false ? null : date('c', $s);
            };
            $von = $iso($zeit['start'] ?? null);
            $bis = $iso($zeit['end'] ?? null);
            $out[] = [
                'id'          => 'wien:' . (string) ($m['name'] ?? md5((string) ($m['title'] ?? ''))),
                'type'        => '',
                'title'       => trim((string) preg_replace('/\s+/u', ' ', Text::plain((string) ($m['title'] ?? '')))),
                'description' => Text::plain((string) ($m['description'] ?? '')),
                'url'         => null,
                'validFrom'   => null,
                'validTo'     => $bis,
                'incidents'   => $von !== null ? [['from' => $von, 'to' => $bis]] : [],
                'lines'       => array_values($lines),
                'provider'    => 'WL',
            ];
        }
        return $out;
    }
}
