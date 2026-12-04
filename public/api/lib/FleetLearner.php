<?php
/**
 * Baureihen im Hintergrund lernen - damit "ICE 4" schon Tage vorher dasteht.
 *
 * DAS PROBLEM: bahn.de nennt die Wagenreihung nur am Reisetag (nachgemessen:
 * ICE 800 heute 200, morgen und in vier Tagen 404 WEB_RBL_NOTFOUND). Fleet
 * merkt sich zwar jede beobachtete Baureihe, aber nur von Zügen, die jemand
 * gesucht hat. Für die Suche nach nächster Woche fehlte sie darum meist.
 *
 * DIE ANTWORT: Der minütliche Push-Tick (cron-job.org) nimmt nebenbei ein
 * paar Züge mit. Reihum kommt eine Abfahrtstafel eines großen Knotens dran
 * (DB OpenBoards, nächste zwei Stunden), daraus die ICE/IC/EC, deren
 * Baureihe Fleet nicht frisch kennt. Je Tick höchstens BUDGET Abfragen der
 * Wagenreihung - dieselbe, die die Suche ohnehin stellt.
 *
 * LAST: rund 1000 Fernzüge am Tag; nach den ersten Tagen ist fast jeder
 * gelernt und wird erst nach REFRESH_DAYS wieder gefragt. Nachts (22-5 Uhr)
 * ruht es.
 *
 * ZUSTAND: eine kleine JSON-Datei im Cache-Verzeichnis (Warteschlange,
 * nächster Knoten, schon gefragte Züge des Tages).
 */
final class FleetLearner
{
    /** Große Fernverkehrsknoten, reihum. */
    public const HUBS = [
        '8000261', // München Hbf
        '8000105', // Frankfurt (Main) Hbf
        '8000207', // Köln Hbf
        '8002549', // Hamburg Hbf
        '8011160', // Berlin Hbf
        '8000152', // Hannover Hbf
        '8000284', // Nürnberg Hbf
        '8000096', // Stuttgart Hbf
        '8010205', // Leipzig Hbf
        '8000080', // Dortmund Hbf
        '8000244', // Mannheim Hbf
        '8000191', // Karlsruhe Hbf
        '8010101', // Erfurt Hbf
        '8000085', // Düsseldorf Hbf
        '8010085', // Dresden Hbf
        '8000050', // Bremen Hbf
        '8000013', // Augsburg Hbf
        '8000170', // Ulm Hbf
    ];

    /** Wagenreihungen je Tick. */
    private const BUDGET = 4;
    /** So alt darf eine gelernte Baureihe sein, bevor sie neu gefragt wird. */
    public const REFRESH_DAYS = 7;
    private const CATEGORIES = ['ICE', 'IC', 'EC'];

    public function __construct(
        private string $dir,
        private Fleet $fleet,
        private Closure $board,     // fn(string $eva, int $von, int $bis): array  Abfahrten wie DbApi::openBoard()['data']
        private Closure $sequence,  // fn(array $journeys, string $tag): array     wie CoachSequence::enrichAll()
    ) {
    }

    /**
     * Ein Schritt. Gibt zurück, was passiert ist (für die Tick-Antwort).
     *
     * @return array{hub?:string, queued:int, asked:int, learned:int, skipped?:string}
     */
    public function tick(int $jetzt): array
    {
        $tz = new DateTimeZone('Europe/Berlin');
        $ort = (new DateTimeImmutable('@' . $jetzt))->setTimezone($tz);
        $stunde = (int) $ort->format('G');
        if ($stunde < 5 || $stunde >= 22) {
            return ['queued' => 0, 'asked' => 0, 'learned' => 0, 'skipped' => 'nachts'];
        }
        $tag = $ort->format('Y-m-d');
        $z = $this->load($tag);
        $out = ['queued' => count($z['queue']), 'asked' => 0, 'learned' => 0];

        // Warteschlange auffüllen: eine Tafel je Tick, solange wenig drin ist.
        if (count($z['queue']) < self::BUDGET * 3) {
            $hub = self::HUBS[$z['hub'] % count(self::HUBS)];
            $z['hub']++;
            $out['hub'] = $hub;
            foreach (($this->board)($hub, $jetzt, $jetzt + 2 * 3600) as $x) {
                $cat = strtoupper(trim((string) ($x['category'] ?? '')));
                $num = trim((string) ($x['number'] ?? ''));
                $dep = (string) ($x['dp']['pt'] ?? '');
                if (!in_array($cat, self::CATEGORIES, true) || !ctype_digit($num) || $dep === '' || !empty($x['dp']['cancelled'])) {
                    continue;
                }
                $id = "$cat $num";
                if (isset($z['seen'][$id])) {
                    continue;
                }
                $z['seen'][$id] = 1;
                $alt = $this->fleet->lookup($cat, $num);
                if ($alt !== null && $alt['age'] <= self::REFRESH_DAYS) {
                    continue;
                }
                $z['queue'][] = ['cat' => $cat, 'num' => $num, 'eva' => $hub, 'dep' => $dep];
            }
        }

        // Abarbeiten: nur Abfahrten, die noch nicht weg sind (die Reihung
        // gilt ab dem Bahnhof, und vergangene liefert bahn.de oft nicht mehr).
        $z['queue'] = array_values(array_filter($z['queue'], static fn($q) => strtotime($q['dep']) >= $jetzt - 300));
        $dran = array_splice($z['queue'], 0, self::BUDGET);
        if ($dran !== []) {
            $journeys = array_map(static fn($q) => ['legs' => [[
                'mode' => 'train', 'category' => $q['cat'], 'trainNumber' => $q['num'],
                'from' => ['id' => $q['eva']], 'departure' => $q['dep'],
            ]]], $dran);
            $out['asked'] = count($dran);
            foreach (($this->sequence)($journeys, $tag) as $j) {
                if (($j['legs'][0]['series'] ?? '') !== '') {
                    $this->fleet->learn($j);
                    $out['learned']++;
                }
            }
            $this->fleet->flush();
        }
        $out['queued'] = count($z['queue']);
        $this->save($z);
        return $out;
    }

    /** @return array{tag:string, hub:int, queue:array, seen:array} */
    private function load(string $tag): array
    {
        $raw = @file_get_contents($this->pfad());
        $z = is_string($raw) ? json_decode($raw, true) : null;
        if (!is_array($z) || ($z['tag'] ?? '') !== $tag) {
            // Neuer Tag: Warteschlange und "schon gefragt" leeren, den
            // Knoten-Zeiger behalten, damit nicht jeden Morgen München zuerst kommt.
            return ['tag' => $tag, 'hub' => (int) ($z['hub'] ?? 0), 'queue' => [], 'seen' => []];
        }
        return $z + ['hub' => 0, 'queue' => [], 'seen' => []];
    }

    private function save(array $z): void
    {
        $tmp = $this->pfad() . '.' . getmypid() . '.tmp';
        if (@file_put_contents($tmp, json_encode($z), LOCK_EX) !== false) {
            @rename($tmp, $this->pfad());
        }
    }

    private function pfad(): string
    {
        return rtrim($this->dir, '/') . '/fleet-learner.json';
    }
}
