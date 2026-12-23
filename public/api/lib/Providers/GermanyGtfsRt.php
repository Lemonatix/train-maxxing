<?php
/**
 * Deutsche Echtzeit für S-Bahn und Regionalzüge: der freie GTFS-RT-Stream
 * von gtfs.de (https://realtime.gtfs.de/realtime-free.pb, CC BY-SA 4.0,
 * Daten von DELFI e.V.). Quelle nennen: "gtfs.de / DELFI".
 *
 * WOZU: Auf der Live-Karte kennt HAFAS (ÖBB) S-Bahnen und Regionalzüge in
 * Deutschland nur nach Fahrplan - in Berlin und Stuttgart hatte im Dezember
 * 2026 keine einzige S-Bahn eine Verspätung. gtfs.de hat sie.
 *
 * ZUORDNUNG: Der Stream kennt seine Fahrten nur unter kurzen Kennungen
 * ("yu31"), ohne Linie und Zugnummer. Die stehen im passenden Fahrplan von
 * gtfs.de (Regional- und Fernverkehr, rund 10 MB als ZIP). Daraus baut der
 * Server einmal am Tag ein Verzeichnis Linie + Abfahrt am Start + Ankunft
 * am Ziel -> Kennungen ("S7|1531|1642"). Dieselben drei Angaben stehen in
 * der HAFAS-jid ("#ZE#S7#…#FT#1531#…#TT#1642#"). Passen mehrere Fahrten
 * (an anderen Tagen), gilt die, die gerade im Stream steht.
 *
 * FAIRER UMGANG: Der Stream ist rund 9 MB groß. Er wird nur geholt, wenn
 * die Karte deutsche Züge ohne Verspätung zeigt, und höchstens alle zwei
 * Minuten. Der Fahrplan einmal am Tag, im Push-Tick (Cron).
 */
final class GermanyGtfsRt
{
    private const STREAM = 'https://realtime.gtfs.de/realtime-free.pb';
    private const FAHRPLAENE = [
        'https://download.gtfs.de/germany/rv_free/latest.zip',
        'https://download.gtfs.de/germany/fv_free/latest.zip',
    ];

    private Http $http;
    private array $cfg;
    private Cache $cache;
    private string $dir;

    public function __construct(Http $http, array $cfg, Cache $cache, string $cacheDir)
    {
        $this->http  = $http;
        $this->cfg   = $cfg;
        $this->cache = $cache;
        $this->dir   = rtrim($cacheDir, '/') . '/gtfsde';
    }

    public function isEnabled(): bool
    {
        return ($this->cfg['enabled'] ?? true) !== false;
    }

    // ------------------------------------------------------------------
    // Live-Karte
    // ------------------------------------------------------------------

    /**
     * Verspätungen für Züge der Live-Karte, je Index der Eingabe.
     *
     * @param array<int,array{jid:string,line:string}> $zuege
     * @return array<int,int> Minuten
     */
    public function liveDelays(array $zuege, int $now): array
    {
        if ($zuege === []) {
            return [];
        }
        $starts = [];
        foreach ($zuege as $z) {
            [$namen, $ab] = self::wanted($z['jid'], $z['line']);
            foreach ($namen as $n) {
                $starts["$n|$ab"] = true;
            }
        }
        $fahrplan = $this->schedule($starts);
        if ($fahrplan === null) {
            return [];
        }
        // Erst sehen, ob überhaupt einer im Fahrplan steht - sonst lohnt der
        // Stream (9 MB) nicht.
        $kandidaten = [];
        foreach ($zuege as $i => $z) {
            $c = self::candidates($fahrplan, $z['jid'], $z['line']);
            if ($c[0] !== []) {
                $kandidaten[$i] = $c;
            }
        }
        if ($kandidaten === []) {
            return [];
        }
        $rt = $this->realtime();
        if ($rt === null) {
            return [];
        }
        $out = [];
        $jetzt = self::minutesNow($now);
        foreach ($kandidaten as $i => [$ids, $genau]) {
            $treffer = array_values(array_filter($ids, static fn(array $t): bool => isset($rt[$t[0]])));
            // Nur über die Startzeit: eindeutig muss es sein. Die Ringbahn
            // (S41/S42) ist bei HAFAS ein Zug über zwei Stunden, bei gtfs.de
            // sind es Fahrten von je einer - da passt nichts sicher.
            if ($treffer === [] || (!$genau && count($treffer) > 1)) {
                continue;
            }
            [$id, $erster, $letzter] = $treffer[0];
            $f = $rt[$id];
            if ($f[0] || !preg_match('/#FT#(\d{3,4})#.*#TT#(\d{3,4})#/', $zuege[$i]['jid'], $m)) {
                continue;
            }
            $pos = GtfsRt::position(
                (int) GtfsRt::minutes(str_pad($m[1], 4, '0', STR_PAD_LEFT)),
                (int) GtfsRt::minutes(str_pad($m[2], 4, '0', STR_PAD_LEFT)),
                $jetzt, $erster, $letzter
            );
            $d = GtfsRt::delayAt($f[1], $pos);
            if ($d !== null) {
                $out[$i] = $d;
            }
        }
        return $out;
    }

    /**
     * Fahrplan-Kennungen zu einem Zug der Karte: [[[trip_id, erster Halt,
     * letzter Halt], ...], genau]. genau: Linie, Start- und Zielzeit passen;
     * sonst nur Linie und Startzeit (gtfs.de endet manchmal anders als HAFAS,
     * RE 9 Berlin: 17:25 gegen 17:39).
     *
     * @param array{k:array<string,list<array{0:string,1:int,2:int}>>, s:array<string,list<string>>} $fahrplan
     * @return array{0:list<array{0:string,1:int,2:int}>,1:bool}
     */
    public static function candidates(array $fahrplan, string $jid, string $line): array
    {
        [$namen, $ab, $an] = self::wanted($jid, $line);
        foreach ($namen as $n) {
            if (isset($fahrplan['k']["$n|$ab|$an"])) {
                return [$fahrplan['k']["$n|$ab|$an"], true];
            }
        }
        foreach ($namen as $n) {
            $liste = [];
            foreach ($fahrplan['s']["$n|$ab"] ?? [] as $key) {
                array_push($liste, ...$fahrplan['k'][$key]);
            }
            if ($liste !== []) {
                return [$liste, false];
            }
        }
        return [[], false];
    }

    /**
     * Wonach im Fahrplan zu suchen ist: [Liniennamen, Abfahrt HHMM, Ankunft HHMM].
     *
     * @return array{0:list<string>,1:string,2:string}
     */
    private static function wanted(string $jid, string $line): array
    {
        if (!preg_match('/#FT#(\d{3,4})#.*#TT#(\d{3,4})#/', $jid, $m)) {
            return [[], '', ''];
        }
        $ab = str_pad($m[1], 4, '0', STR_PAD_LEFT);
        $an = str_pad($m[2], 4, '0', STR_PAD_LEFT);
        $namen = [];
        $l = self::norm($line);
        if ($l !== '') {
            $namen[] = $l;
            // Manche Verbünde führen die S-Bahn nur als "1".
            if (preg_match('/^[A-Z]+(\d+)$/', $l, $z)) {
                $namen[] = $z[1];
            }
        }
        // Fernverkehr: Gattung und Nummer ("#ZB#IC 2271#" -> "IC2271").
        if (preg_match('/#ZB#([^#]+)#/', $jid, $zb)) {
            $namen[] = self::norm($zb[1]);
        }
        return [array_values(array_unique($namen)), $ab, $an];
    }

    /** "RE 1" -> "RE1", "S 7" -> "S7". */
    public static function norm(string $s): string
    {
        return strtoupper((string) preg_replace('/\s+/', '', $s));
    }

    // ------------------------------------------------------------------
    // Echtzeit
    // ------------------------------------------------------------------

    /**
     * trip_id -> [ausgefallen, Halte], nur Fahrten aus dem Fahrplan
     * (keine Busse). null: Stream nicht erreichbar.
     */
    private function realtime(): ?array
    {
        // Der Stream ist 9 MB groß: holen dauert Sekunden. Die Karte bekommt
        // deshalb den letzten Stand (bis 15 Minuten alt) sofort, und
        // nachgeladen wird erst nach der Antwort.
        $index = $this->cache->get('dert:index', 900);
        $frisch = $this->cache->get('dert:zeit', 120) !== null;
        if (is_array($index)) {
            if (!$frisch && $this->cache->get('dert:laeuft', 90) === null) {
                $this->cache->set('dert:laeuft', 1);
                register_shutdown_function(function (): void {
                    if (function_exists('fastcgi_finish_request')) {
                        fastcgi_finish_request();
                    }
                    $this->fetchRealtime();
                });
            }
            return $index;
        }
        if ($this->cache->get('dert:fehler', 120) !== null) {
            return null;
        }
        return $this->fetchRealtime();
    }

    private function fetchRealtime(): ?array
    {
        $raw = @file_get_contents($this->dir . '/fahrplan.json');
        if ($raw === false) {
            return null;
        }
        $ids = self::tripIds($raw);
        unset($raw);
        $res = $this->http->request('GET', self::STREAM, [
            'User-Agent' => (string) ($this->cfg['user_agent'] ?? 'train-maxxing (Fahrplanwerkzeug)'),
            'Accept'     => 'application/x-protobuf',
        ]);
        if (!$res['ok'] || ($res['body'] ?? '') === '') {
            $this->cache->set('dert:fehler', 1);
            return null;
        }
        $index = [];
        try {
            foreach (GtfsRt::trips((string) $res['body'], static fn(array $d): bool => isset($ids[$d['trip']])) as $f) {
                $halte = [];
                foreach ($f['stops'] as $s) {
                    $halte[] = [$s[0], $s[1], $s[2], '', $s[4]];
                }
                $index[$f['trip']] = [$f['cancelled'], $halte];
            }
        } catch (Throwable) {
            $this->cache->set('dert:fehler', 1);
            return null;
        }
        $this->cache->set('dert:index', $index);
        $this->cache->set('dert:zeit', time());
        return $index;
    }

    // ------------------------------------------------------------------
    // Fahrplan (einmal am Tag)
    // ------------------------------------------------------------------

    /**
     * Der Ausschnitt des Fahrplans für die gesuchten Züge, oder null, solange
     * keiner gebaut ist.
     *
     * SPEICHER: Mit json_decode() belegte der ganze Fahrplan (2,5 MB als
     * Datei, 70 000 Einträge) 64 MB. Zusammen mit dem Stream und den Feeds der
     * Nachbarländer riss die weit herausgezoomte Karte die 128 MB von PHP und
     * bekam einen Fehler 500. Deshalb wird die Datei als Text durchgegangen,
     * und nur was gesucht ist, wird zum Array.
     *
     * @param array<string,true> $starts "LINIE|HHMM" (Abfahrt am ersten Halt)
     */
    private function schedule(array $starts): ?array
    {
        $raw = @file_get_contents($this->dir . '/fahrplan.json');
        return $raw === false ? null : self::pick($raw, $starts);
    }

    /**
     * Aus fahrplan.json nur die Einträge mit diesen Linien und Abfahrten.
     *
     * @param array<string,true> $starts
     * @return array{k:array<string,list<array{0:string,1:int,2:int}>>, s:array<string,list<string>>}
     */
    public static function pick(string $raw, array $starts): array
    {
        $out = ['k' => [], 's' => []];
        $i = 0;
        while (preg_match('/"((?:[^"\\\\]|\\\\.)*)\|(\d{4})":(\[\[.*?\]\])/', $raw, $m, PREG_OFFSET_CAPTURE, $i)) {
            $i = $m[0][1] + strlen($m[0][0]);
            $start = $m[1][0];
            if (str_contains($start, '\\')) {
                $start = (string) json_decode('"' . $start . '"');
            }
            if (isset($starts[$start])) {
                $key = $start . '|' . $m[2][0];
                $out['k'][$key] = json_decode($m[3][0], true);
                $out['s'][$start][] = $key;
            }
        }
        return $out;
    }

    /** Alle Fahrt-Kennungen aus fahrplan.json, als Schlüssel. */
    public static function tripIds(string $raw): array
    {
        $ids = [];
        $i = 0;
        while (preg_match('/\["([^"]+)",\d+,\d+\]/', $raw, $m, PREG_OFFSET_CAPTURE, $i)) {
            $ids[$m[1][0]] = true;
            $i = $m[0][1] + strlen($m[0][0]);
        }
        return $ids;
    }

    /**
     * Fahrplan neu bauen, wenn er älter als 20 Stunden ist (Push-Tick).
     * Gibt zurück, was passiert ist - für das Protokoll des Cron.
     */
    public function refreshIfStale(int $now): array
    {
        $datei = $this->dir . '/fahrplan.json';
        if (is_file($datei) && filemtime($datei) > $now - 20 * 3600) {
            return ['gtfsde' => 'aktuell'];
        }
        // Nach einem Fehlschlag frühestens in einer Stunde wieder.
        if ($this->cache->get('gtfsde:versuch', 3600) !== null) {
            return ['gtfsde' => 'wartet'];
        }
        $this->cache->set('gtfsde:versuch', $now);
        @set_time_limit(120);
        // Der Bau braucht rund 80 MB (stop_times.txt: 1,3 Mio. Zeilen).
        if ((int) ini_get('memory_limit') > 0 && (int) ini_get('memory_limit') < 256) {
            @ini_set('memory_limit', '256M');
        }
        $t0 = microtime(true);
        $k = [];
        foreach (self::FAHRPLAENE as $url) {
            $res = $this->http->request('GET', $url, ['User-Agent' => 'train-maxxing (Fahrplanwerkzeug)']);
            if (!$res['ok'] || ($res['body'] ?? '') === '') {
                return ['gtfsde' => 'Download fehlgeschlagen: ' . $url];
            }
            try {
                foreach (self::buildFromZip((string) $res['body']) as $key => $liste) {
                    foreach ($liste as $t) {
                        $k[$key][] = $t;
                    }
                }
            } catch (Throwable $e) {
                return ['gtfsde' => 'Fahrplan unlesbar: ' . $e->getMessage()];
            }
        }
        if ($k === []) {
            return ['gtfsde' => 'Fahrplan leer'];
        }
        @mkdir($this->dir, 0775, true);
        $tmp = $datei . '.tmp';
        if (@file_put_contents($tmp, json_encode(['built' => $now, 'k' => $k], JSON_UNESCAPED_UNICODE)) === false || !@rename($tmp, $datei)) {
            return ['gtfsde' => 'nicht schreibbar'];
        }
        return ['gtfsde' => 'neu gebaut', 'fahrten' => array_sum(array_map('count', $k)), 's' => round(microtime(true) - $t0, 1)];
    }

    /**
     * Ein gtfs.de-ZIP -> "LINIE|HHMM|HHMM" => [[trip_id, erster Halt, letzter Halt], ...].
     */
    public static function buildFromZip(string $zip): array
    {
        $dateien = self::zipEntries($zip);
        foreach (['routes.txt', 'trips.txt', 'stop_times.txt'] as $n) {
            if (!isset($dateien[$n])) {
                throw new RuntimeException("$n fehlt");
            }
        }
        // Linien: route_id -> Name
        $linien = [];
        self::csv($zip, $dateien['routes.txt'], static function (array $r, array $k) use (&$linien): void {
            $name = (string) ($r[$k['route_short_name'] ?? -1] ?? '');
            $linien[$r[$k['route_id']]] = self::norm($name !== '' ? $name : (string) ($r[$k['route_long_name'] ?? -1] ?? ''));
        });
        $fahrtLinie = [];
        self::csv($zip, $dateien['trips.txt'], static function (array $r, array $k) use (&$fahrtLinie, $linien): void {
            $fahrtLinie[$r[$k['trip_id']]] = $linien[$r[$k['route_id']]] ?? '';
        });
        // Erster und letzter Halt je Fahrt, gepackt in eine Zahl:
        // Halt-Nr. << 12 | Minuten (Speicher: 90 000 Fahrten, kein Array je Fahrt).
        $ab = [];
        $an = [];
        self::csv($zip, $dateien['stop_times.txt'], static function (array $r, array $k) use (&$ab, &$an): void {
            $id = $r[$k['trip_id']];
            $seq = (int) $r[$k['stop_sequence']];
            $abfahrt = $r[$k['departure_time']] !== '' ? $r[$k['departure_time']] : $r[$k['arrival_time']];
            $ankunft = $r[$k['arrival_time']] !== '' ? $r[$k['arrival_time']] : $r[$k['departure_time']];
            if (!isset($ab[$id]) || $seq < $ab[$id] >> 12) {
                $ab[$id] = ($seq << 12) | ((int) GtfsRt::minutes($abfahrt) & 4095);
            }
            if (!isset($an[$id]) || $seq > $an[$id] >> 12) {
                $an[$id] = ($seq << 12) | ((int) GtfsRt::minutes($ankunft) & 4095);
            }
        });
        $out = [];
        $hhmm = static fn(int $m): string => sprintf('%02d%02d', intdiv($m, 60) % 24, $m % 60);
        foreach ($fahrtLinie as $id => $linie) {
            if ($linie === '' || !isset($ab[$id], $an[$id])) {
                continue;
            }
            $key = $linie . '|' . $hhmm($ab[$id] & 4095) . '|' . $hhmm($an[$id] & 4095);
            $out[$key][] = [(string) $id, $ab[$id] >> 12, $an[$id] >> 12];
        }
        return $out;
    }

    /**
     * Die Einträge eines ZIP aus dem Zentralverzeichnis:
     * Name -> [Methode, Anfang der Daten, gepackte Länge].
     */
    public static function zipEntries(string $zip): array
    {
        $eocd = strrpos($zip, "PK\x05\x06");
        if ($eocd === false) {
            throw new RuntimeException('kein ZIP');
        }
        $e = unpack('vdisk/vcdisk/vnum/vtotal/Vsize/Voffset', substr($zip, $eocd + 4, 16));
        $i = $e['offset'];
        $out = [];
        for ($n = 0; $n < $e['total']; $n++) {
            if (substr($zip, $i, 4) !== "PK\x01\x02") {
                throw new RuntimeException('ZIP-Verzeichnis kaputt');
            }
            $c = unpack('vmethod', substr($zip, $i + 10, 2)) + unpack('Vcsize', substr($zip, $i + 20, 4))
               + unpack('vnlen/vxlen/vklen', substr($zip, $i + 28, 6)) + unpack('Vlocal', substr($zip, $i + 42, 4));
            $name = substr($zip, $i + 46, $c['nlen']);
            $l = unpack('vnlen/vxlen', substr($zip, $c['local'] + 26, 4));
            $out[basename($name)] = [$c['method'], $c['local'] + 30 + $l['nlen'] + $l['xlen'], $c['csize']];
            $i += 46 + $c['nlen'] + $c['xlen'] + $c['klen'];
        }
        return $out;
    }

    /**
     * Eine CSV-Datei im ZIP Zeile für Zeile entpacken (stop_times.txt ist
     * entpackt über 40 MB - nie ganz im Speicher).
     *
     * @param array{0:int,1:int,2:int} $eintrag
     * @param callable(list<string>, array<string,int>):void $zeile  Felder, Spalte -> Index
     */
    private static function csv(string $zip, array $eintrag, callable $zeile): void
    {
        [$methode, $anfang, $laenge] = $eintrag;
        $z = $methode === 8 ? inflate_init(ZLIB_ENCODING_RAW) : null;
        $kopf = null;
        $rest = '';
        for ($p = 0; $p < $laenge; $p += 1 << 20) {
            $stueck = substr($zip, $anfang + $p, min(1 << 20, $laenge - $p));
            $rest .= $z !== null ? inflate_add($z, $stueck, ZLIB_SYNC_FLUSH) : $stueck;
            $zeilen = explode("\n", $rest);
            $rest = array_pop($zeilen);
            foreach ($zeilen as $roh) {
                self::zeile($roh, $kopf, $zeile);
            }
        }
        if ($z !== null) {
            $rest .= inflate_add($z, '', ZLIB_FINISH);
        }
        foreach (explode("\n", $rest) as $roh) {
            self::zeile($roh, $kopf, $zeile);
        }
    }

    private static function zeile(string $roh, ?array &$kopf, callable $zeile): void
    {
        $roh = rtrim($roh, "\r");
        if ($roh === '') {
            return;
        }
        // gtfs.de setzt nur Namen mit Komma in Anführungszeichen.
        $f = str_contains($roh, '"') ? str_getcsv($roh, ',', '"', '') : explode(',', $roh);
        if ($kopf === null) {
            $f[0] = (string) preg_replace('/^\xEF\xBB\xBF/', '', (string) $f[0]);
            $kopf = array_flip($f);
            return;
        }
        if (count($f) === count($kopf)) {
            $zeile($f, $kopf);
        }
    }

    private static function minutesNow(int $now): int
    {
        $t = (new DateTimeImmutable('@' . $now))->setTimezone(new DateTimeZone('Europe/Berlin'));
        return (int) $t->format('G') * 60 + (int) $t->format('i');
    }
}
