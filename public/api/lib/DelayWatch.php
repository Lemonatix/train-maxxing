<?php
/**
 * Eigene Ankunftsmessung für Züge, die jemand angesehen hat.
 *
 * WARUM: Das Diagramm "letzte 7 Tage" lebt vom DB-Archiv
 * (DbDelayArchive). Das hat Lücken - seit Ende November fehlen dort an
 * manchen Tagen zehn und mehr Stunden, und wer nachmittags fährt, steht
 * dann gar nicht drin. Nachträglich ist das nicht zu holen: Für vergangene
 * Tage kennt die Auskunft nur noch den Fahrplan.
 *
 * WIE: Jeder Zug aus einer Verbindungssuche kommt für 14 Tage auf eine
 * Liste. Im Minutentakt (push_worker.php -> handlePushTick) fragt der
 * Server für ein paar Züge, deren Ankunft heute vorbei ist, den Lauf ab und
 * legt die Verspätung am Ziel in die eigene Statistik (Punctuality) - wie
 * es auch beim Ansehen eines Zuglaufs geschieht. So hat jeder Zug, der
 * jemanden interessiert, nach einer Woche seine sieben Tage, egal was im
 * Archiv steht.
 *
 * KOSTEN: höchstens BUDGET (5) Züge je Minute, je Zug und Tag eine Messung
 * (zwei Abfragen bei der ÖBB-Auskunft). Die Liste ist auf MAX_TRAINS
 * begrenzt; fliegt etwas heraus, dann der Zug, der am längsten niemanden
 * mehr interessiert hat.
 *
 * DATEI: <cache>/delaywatch.json
 *   {"ICE 562": {"c": "ICE", "n": "562", "at": "17:10", "until": "2026-12-18",
 *                "done": "2026-12-04", "next": 1796400000}, ...}
 *   at    geplante Ankunft (Ortszeit) an einem Halt der gesuchten Verbindung
 *   done  letzter Tag, für den gemessen (oder aufgegeben) wurde
 *   next  frühester nächster Versuch, wenn der Zug noch unterwegs war
 *
 * WANN: Die Auskunft vergisst die Ist-Zeiten bald nach der Ankunft am Ziel.
 * Gefragt wird deshalb ab der geplanten Ankunft am Halt der Verbindung und,
 * solange der Zug noch fährt, zwei Minuten nach seiner erwarteten Ankunft
 * am Ziel - nicht irgendwann am Abend.
 */
final class DelayWatch
{
    /** So viele Züge je Minutentakt. */
    private const BUDGET = 5;
    /** So viele Züge höchstens auf der Liste. */
    private const MAX_TRAINS = 1500;
    /** So lange nach dem letzten Interesse wird gemessen (Tage). */
    private const DAYS = 14;
    /**
     * So lange nach der geplanten Ankunft am Halt der Verbindung wird zum
     * ersten Mal gefragt (Minuten). Kurz: Die Auskunft verwirft die
     * Ist-Zeiten bald nach der Ankunft am Ziel - zwei Stunden später hatte
     * ICE 690 an keinem Halt mehr eine. Gefragt wird deshalb ab der Ankunft
     * an diesem Halt, und solange der Zug noch fährt, wieder kurz nach seiner
     * erwarteten Ankunft am Ziel.
     */
    private const AFTER_MIN = 0;
    /** So lange nach der erwarteten Ankunft am Ziel wird nachgefragt (Minuten). */
    private const RETRY_MIN = 2;
    /** Gattungen ohne eigene Zugnummer im Fernverkehrssinn: nicht messen. */
    private const SKIP = ['BUS', 'TRAM', 'STR', 'U', 'STB', 'FAE', 'SCHIFF', 'TAXI'];

    public function __construct(private string $dir)
    {
    }

    private function pfad(): string
    {
        return rtrim($this->dir, '/') . '/delaywatch.json';
    }

    /**
     * Die Züge einer Trefferliste aufnehmen (oder ihre Frist verlängern).
     *
     * @param array<int,array> $journeys Verbindungen wie aus der Suche
     */
    public function addJourneys(array $journeys, int $jetzt): int
    {
        $neu = [];
        foreach ($journeys as $j) {
            foreach ((array) ($j['legs'] ?? []) as $leg) {
                if (!is_array($leg) || ($leg['mode'] ?? '') !== 'train') {
                    continue;
                }
                $cat = strtoupper(trim((string) ($leg['category'] ?? '')));
                $num = trim((string) ($leg['trainNumber'] ?? ''));
                $an = strtotime((string) ($leg['arrival'] ?? ''));
                if ($cat === '' || !ctype_digit($num) || in_array($cat, self::SKIP, true) || $an === false) {
                    continue;
                }
                $neu["$cat $num"] = [$cat, $num, self::local($an)->format('H:i')];
            }
        }
        if ($neu === []) {
            return 0;
        }
        $bis = self::local($jetzt)->modify('+' . self::DAYS . ' days')->format('Y-m-d');
        $this->update(static function (array $liste) use ($neu, $bis): array {
            foreach ($neu as $id => [$cat, $num, $at]) {
                $alt = $liste[$id] ?? [];
                $liste[$id] = ['c' => $cat, 'n' => $num, 'at' => $at, 'until' => $bis] + $alt;
                $liste[$id]['at'] = $at;
                $liste[$id]['until'] = $bis;
            }
            if (count($liste) > self::MAX_TRAINS) {
                uasort($liste, static fn($a, $b) => strcmp((string) $b['until'], (string) $a['until']));
                $liste = array_slice($liste, 0, self::MAX_TRAINS, true);
            }
            return $liste;
        });
        return count($neu);
    }

    /**
     * Ein Schritt im Minutentakt.
     *
     * @param Closure $run    fn(string $cat, string $num, string $tag): ?array
     *                        der Lauf an diesem Tag wie OebbHafas::journeyDetails()['data'], null = keiner;
     *                        wirft, wenn die Auskunft nicht antwortet
     * @param Closure $record fn(array $lauf): void  die Verspätung am Ziel festhalten
     * @return array{due:int, asked:int, recorded:int, watched:int}
     */
    public function tick(int $jetzt, Closure $run, Closure $record): array
    {
        $out = ['due' => 0, 'asked' => 0, 'recorded' => 0, 'watched' => 0];
        $liste = $this->read();
        $out['watched'] = count($liste);
        $dran = self::due($liste, $jetzt);
        $out['due'] = count($dran);
        if ($dran === []) {
            return $out;
        }
        $ergebnis = [];
        foreach (array_slice($dran, 0, self::BUDGET) as [$id, $tag]) {
            $e = $liste[$id];
            $out['asked']++;
            try {
                $lauf = $run($e['c'], $e['n'], $tag);
            } catch (Throwable) {
                // Auskunft gerade nicht erreichbar: bald noch einmal, nicht aufgeben.
                $ergebnis[$id] = ['next' => $jetzt + 10 * 60];
                continue;
            }
            $letzter = $lauf !== null ? (end($lauf['stops']) ?: []) : [];
            $an = strtotime((string) ($letzter['arrivalReal'] ?? $letzter['arrival'] ?? ''));
            if ($lauf !== null && $an !== false && $an > $jetzt) {
                // Noch unterwegs: wieder fragen, kurz nachdem er angekommen
                // sein sollte - bevor die Auskunft die Ist-Zeiten vergisst.
                $ergebnis[$id] = ['next' => $an + self::RETRY_MIN * 60];
                continue;
            }
            if ($lauf !== null && !empty($lauf['hasRealtime'])) {
                $record($lauf);
                $out['recorded']++;
            }
            // Gemessen, oder es gibt nichts zu messen (fuhr nicht, keine
            // Echtzeit): für diesen Tag erledigt.
            $ergebnis[$id] = ['done' => $tag, 'next' => null];
        }
        $this->update(static function (array $liste) use ($ergebnis): array {
            foreach ($ergebnis as $id => $neu) {
                if (!isset($liste[$id])) {
                    continue;
                }
                foreach ($neu as $k => $v) {
                    if ($v === null) {
                        unset($liste[$id][$k]);
                    } else {
                        $liste[$id][$k] = $v;
                    }
                }
            }
            return $liste;
        });
        return $out;
    }

    /**
     * Welche Züge sind jetzt dran? Heute, wenn die geplante Ankunft plus
     * AFTER_MIN vorbei ist; kurz nach Mitternacht auch noch gestern - für
     * Züge, die spät ankommen. DIE JÜNGSTEN ZUERST: Die Auskunft hält die
     * Ist-Zeiten nur etwa eine Viertelstunde nach der Ankunft (ICE 599 kam
     * 19:18 an - um 19:32 noch da, um 19:38 weg). Staut es sich, ist ein
     * frisch fälliger Zug noch zu retten, ein lange überfälliger kaum.
     *
     * @return array<int,array{0:string,1:string}> [Zug, Tag]
     */
    public static function due(array $liste, int $jetzt): array
    {
        $ort = self::local($jetzt);
        $heute = $ort->format('Y-m-d');
        $tage = [$heute];
        if ((int) $ort->format('G') < 3) {
            $tage[] = $ort->modify('-1 day')->format('Y-m-d');
        }
        $dran = [];
        foreach ($liste as $id => $e) {
            if (($e['next'] ?? 0) > $jetzt) {
                continue;
            }
            foreach ($tage as $tag) {
                if (($e['done'] ?? '') >= $tag || ($e['until'] ?? '') < $tag) {
                    continue;
                }
                $faellig = strtotime("$tag {$e['at']} Europe/Berlin") + self::AFTER_MIN * 60;
                if ($faellig <= $jetzt && $faellig > $jetzt - 30 * 3600) {
                    $dran[] = [$faellig, (string) $id, $tag];
                    break;
                }
            }
        }
        usort($dran, static fn($a, $b) => $b[0] <=> $a[0]);
        return array_map(static fn($x) => [$x[1], $x[2]], $dran);
    }

    /** @return array<string,array> */
    public function read(): array
    {
        $raw = @file_get_contents($this->pfad());
        $z = is_string($raw) ? json_decode($raw, true) : null;
        return is_array($z) ? $z : [];
    }

    /** Lesen, ändern, schreiben - unter Sperre, Suche und Takt laufen gleichzeitig. */
    private function update(Closure $f): void
    {
        $h = @fopen($this->pfad(), 'c+');
        if ($h === false) {
            return;
        }
        try {
            if (!flock($h, LOCK_EX)) {
                return;
            }
            $raw = stream_get_contents($h);
            $z = is_string($raw) && $raw !== '' ? json_decode($raw, true) : [];
            $z = $f(is_array($z) ? $z : []);
            ftruncate($h, 0);
            rewind($h);
            fwrite($h, json_encode($z, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
            fflush($h);
            flock($h, LOCK_UN);
        } finally {
            fclose($h);
        }
    }

    private static function local(int $ts): DateTimeImmutable
    {
        return (new DateTimeImmutable('@' . $ts))->setTimezone(new DateTimeZone('Europe/Berlin'));
    }
}
