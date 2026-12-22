<?php
/**
 * Pünktlichkeit für die Live-Karte in Deutschland, der Schweiz, Belgien,
 * Frankreich und den Niederlanden.
 *
 * WOZU: Die Positionen der Live-Karte kommen von HAFAS (ÖBB). Für Züge in
 * Belgien und Frankreich kennt HAFAS nur den Fahrplan - die Punkte standen
 * dort ohne Verspätung ("delay": null). Hier wird sie aus denselben
 * Quellen nachgetragen wie in der Live-Verfolgung:
 *
 *   Schweiz:    GTFS-RT von opentransportdata.swiss (SwissGtfsRt), eine
 *               Datei fürs ganze Land, eine Minute im Cache. Zugeordnet
 *               über ersten Halt und Abfahrt dort, auch für S-Bahnen.
 *   Deutschland: GTFS-RT von gtfs.de (GermanyGtfsRt) für S-Bahn und
 *               Regionalzüge, zugeordnet über Linie, Start- und Zielzeit.
 *   Frankreich: der GTFS-RT-Feed der SNCF (FranceSncf). Eine Datei für das
 *               ganze Land, ohnehin eine Minute im Cache - kostet je Zug
 *               nichts.
 *   Belgien:    iRail je Zug (BelgiumIrail::liveDelays), höchstens acht
 *               neue je Kartenabfrage, jedes Ergebnis zwei Minuten im Cache.
 *   Niederlande: GTFS-RT von OVapi (NetherlandsGtfsRt), eine Datei fürs
 *               ganze Land, über die Zugnummer. Was dort fehlt: NS je Zug
 *               (NetherlandsNs::liveDelays), gedeckelt, nur mit Schlüssel. Dazu ersetzt die GPS-Position der NS
 *               den aus dem Fahrplan gerechneten Punkt ('gps' => true).
 *
 * Ergänzt wird nur, wo HAFAS selbst keine Verspätung hat. Die Abfragen
 * laufen mit kurzem Timeout: eine langsame Quelle darf die Karte nicht
 * aufhalten - dann fehlt die Pünktlichkeit eben bis zum nächsten Mal.
 */
final class LiveDelays
{
    private array $config;
    private Cache $cache;

    public function __construct(array $config, Cache $cache)
    {
        $this->config = $config;
        $this->cache  = $cache;
    }

    /**
     * @param list<array> $zuege Züge aus OebbHafas::liveTrains()
     * @return list<array> dieselben, wo möglich mit 'delay' und 'delaySource'
     */
    public function fill(array $zuege, int $now): array
    {
        $fr = [];
        $be = [];
        $nl = [];
        $ch = [];
        $de = [];
        foreach ($zuege as $i => $t) {
            if (($t['delay'] ?? null) !== null) {
                continue;
            }
            // Schweiz: über Start, Ziel und Abfahrt in der jid, auch ohne
            // Zugnummer (S 11). Start ODER Ziel: die S 36 nach Bülach beginnt
            // in Waldshut und stand deshalb grau auf der Karte.
            if (preg_match('/#(1S|LS)#85\d{5}#/', (string) ($t['jid'] ?? ''))) {
                $ch[$i] = (string) $t['jid'];
            }
            // Deutschland: Start oder Ziel in Deutschland (EVA 80…).
            if (preg_match('/#(1S|LS)#80\d{5}#/', (string) ($t['jid'] ?? ''))) {
                $de[$i] = ['jid' => (string) $t['jid'], 'line' => (string) ($t['line'] ?? '')];
            }
            if (!preg_match('/^\d{1,6}$/', (string) ($t['trainNumber'] ?? ''))) {
                continue;
            }
            $lat = (float) $t['lat'];
            $lon = (float) $t['lon'];
            if (self::inFrance($lat, $lon)) {
                $fr[$i] = (string) $t['trainNumber'];
            }
            if (self::inBelgium($lat, $lon) && self::belgianRun((string) ($t['jid'] ?? ''))) {
                $be[$i] = (string) $t['trainNumber'];
            }
            if (self::inNetherlands($lat, $lon) && self::dutchRun((string) ($t['jid'] ?? ''))) {
                $nl[$i] = (string) $t['trainNumber'];
            }
        }

        $p = $this->config['providers'] ?? [];
        if ($ch !== []) {
            $rt = new SwissGtfsRt(new Http(8), $p['swiss'] ?? [], $this->cache);
            $index = $rt->isConfigured() ? $rt->index() : null;
            foreach ($index === null ? [] : $ch as $i => $jid) {
                $d = SwissGtfsRt::liveDelay($index, $jid, $now);
                if ($d !== null) {
                    $zuege[$i]['delay'] = $d;
                    $zuege[$i]['delaySource'] = 'opentransportdata.swiss';
                }
            }
            // SPEICHER: Jeder Feed ist als Index einige zehn MB groß. Liegt
            // der vorige noch im Speicher, wenn der nächste gelesen wird,
            // reißt eine große Kartenansicht (Süddeutschland mit Schweiz und
            // Elsass) die 128 MB von PHP - die Karte bekam einen Fehler 500.
            unset($index, $rt);
        }
        if ($de !== [] && ($p['gtfsde']['enabled'] ?? true) !== false) {
            $rt = new GermanyGtfsRt(new Http(25), $p['gtfsde'] ?? [], $this->cache, (string) ($this->config['cache_dir'] ?? ''));
            foreach ($rt->liveDelays($de, $now) as $i => $d) {
                $zuege[$i]['delay'] = $d;
                $zuege[$i]['delaySource'] = 'gtfs.de';
            }
            unset($rt);
        }
        if ($fr !== [] && ($p['france']['enabled'] ?? false) === true) {
            $index = (new FranceSncf(new Http(6), $p['france'], $this->cache))->liveIndex();
            foreach ($fr as $i => $num) {
                $d = $index !== null ? FranceSncf::activeDelay($index, $num, $now) : null;
                if ($d !== null) {
                    $zuege[$i]['delay'] = $d;
                    $zuege[$i]['delaySource'] = 'SNCF';
                    unset($be[$i]);
                }
            }
            unset($index);
        }
        if ($be !== [] && ($p['belgium']['enabled'] ?? false) === true) {
            $wanted = [];
            foreach ($be as $i => $num) {
                $wanted[$num] = [(float) $zuege[$i]['lat'], (float) $zuege[$i]['lon'], self::startDay((string) ($zuege[$i]['jid'] ?? ''))];
            }
            $delays = (new BelgiumIrail(new Http(4), $p['belgium'], $this->cache))->liveDelays($wanted, $now);
            foreach ($be as $i => $num) {
                if (($delays[$num] ?? null) !== null) {
                    $zuege[$i]['delay'] = $delays[$num];
                    $zuege[$i]['delaySource'] = 'SNCB';
                }
            }
        }
        // NIEDERLANDE ZUERST AUS EINER DATEI (OVapi): alle Züge des Landes.
        // Die NS je Zug bleibt für die, die dort fehlen, und für die
        // GPS-Positionen.
        if ($nl !== []) {
            $ov = new NetherlandsGtfsRt(new Http(8), $p['ovapi'] ?? [], $this->cache);
            $index = $ov->isEnabled() ? $ov->index() : null;
            foreach ($index === null ? [] : $nl as $i => $num) {
                $d = NetherlandsGtfsRt::liveDelay($index, $num, (string) ($zuege[$i]['jid'] ?? ''), $now);
                if ($d !== null) {
                    $zuege[$i]['delay'] = $d;
                    $zuege[$i]['delaySource'] = 'OVapi';
                }
            }
            unset($index, $ov);
        }
        if ($nl !== [] && (new NetherlandsNs(new Http(4), $p['ns'] ?? []))->isConfigured()) {
            $ns = new NetherlandsNs(new Http(4), $p['ns'], $this->cache);
            // DIE ECHTE POSITION: HAFAS rechnet den Punkt aus dem Fahrplan,
            // die NS meldet GPS. Nur übernehmen, wenn beide nah beieinander
            // liegen - sonst ist es nicht derselbe Zug.
            $gps = $ns->livePositions();
            $wanted = [];
            foreach ($nl as $i => $num) {
                $g = $gps[$num] ?? null;
                if ($g !== null && self::meters($g['lat'], $g['lon'], (float) $zuege[$i]['lat'], (float) $zuege[$i]['lon']) < 15000) {
                    $zuege[$i]['lat'] = $g['lat'];
                    $zuege[$i]['lon'] = $g['lon'];
                    $zuege[$i]['gps'] = true;
                }
                $wanted[$num] = self::startTime((string) ($zuege[$i]['jid'] ?? ''));
            }
            // Vier je Abfrage: eine NS-Antwort ist 25 kB groß, mehr bremst die Karte.
            // Nur noch für die, die OVapi nicht kennt.
            foreach ($nl as $i => $num) {
                if (($zuege[$i]['delaySource'] ?? '') === 'OVapi') {
                    unset($wanted[$num]);
                }
            }
            $delays = $ns->liveDelays($wanted, $now, 4);
            foreach ($nl as $i => $num) {
                if (($zuege[$i]['delaySource'] ?? '') !== 'OVapi' && ($delays[$num] ?? null) !== null) {
                    $zuege[$i]['delay'] = $delays[$num];
                    $zuege[$i]['delaySource'] = 'NS';
                }
            }
        }
        return $zuege;
    }

    public static function inNetherlands(float $lat, float $lon): bool
    {
        return $lat >= 50.7 && $lat <= 53.6 && $lon >= 3.3 && $lon <= 7.25;
    }

    /** Beginnt oder endet der Lauf in den Niederlanden (84… in der jid)? */
    public static function dutchRun(string $jid): bool
    {
        return (bool) preg_match('/#(1S|LS|FR|TO)#84\d{5}#/', $jid);
    }

    /**
     * Abfahrt am Start aus der HAFAS-jid: "#DA#51226#...#1T#2350#" ->
     * "2026-12-05T23:50:00+01:00". null, wenn die jid das nicht hergibt.
     */
    public static function startTime(string $jid): ?string
    {
        $tag = self::startDay($jid);
        if ($tag === null || !preg_match('/#1T#(\d{3,4})#/', $jid, $m)) {
            return null;
        }
        $hm = str_pad($m[1], 4, '0', STR_PAD_LEFT);
        $t = DateTimeImmutable::createFromFormat('dmyHi', $tag . $hm, new DateTimeZone('Europe/Amsterdam'));
        return $t === false ? null : $t->format('Y-m-d\TH:i:00P');
    }

    private static function meters(float $a1, float $o1, float $a2, float $o2): float
    {
        return hypot(($a1 - $a2) * 111320, ($o1 - $o2) * 111320 * cos(deg2rad(($a1 + $a2) / 2)));
    }

    /** Der Starttag aus der HAFAS-jid ("#DA#51226#" -> "051226"), null wenn keiner drinsteht. */
    public static function startDay(string $jid): ?string
    {
        return preg_match('/#DA#(\d{5,6})#/', $jid, $m) ? str_pad($m[1], 6, '0', STR_PAD_LEFT) : null;
    }

    /** Grobes Rechteck um Frankreich (ohne Korsika). Überschneidungen klärt die Quelle. */
    public static function inFrance(float $lat, float $lon): bool
    {
        return $lat >= 42.3 && $lat <= 51.1 && $lon >= -4.8 && $lon <= 8.25;
    }

    public static function inBelgium(float $lat, float $lon): bool
    {
        return $lat >= 49.45 && $lat <= 51.55 && $lon >= 2.5 && $lon <= 6.45;
    }

    /**
     * Beginnt oder endet der Lauf in Belgien (Halte 88… in der HAFAS-jid)?
     * Sonst wäre jeder Zug um Aachen oder Lille ein Kandidat für iRail.
     */
    public static function belgianRun(string $jid): bool
    {
        return (bool) preg_match('/#(1S|LS|FR|TO)#88\d{5}#/', $jid);
    }
}
