<?php
/**
 * Die Live-Verfolgung auf dem Server - für Benachrichtigungen bei
 * gesperrtem Bildschirm.
 *
 * WARUM AUF DEM SERVER: Die Seite im Telefon prüft die Echtzeit nur, solange
 * sie läuft. Mit dunklem Bildschirm friert das Betriebssystem sie ein, und
 * auf dem iPhone sofort. Wer "Benachrichtigen" antippt, gibt die verfolgte
 * Fahrt deshalb hierher ab; ein Cronjob ruft einmal pro Minute tick() auf,
 * und der schickt per Web Push, was es zu sagen gibt.
 *
 * WAS GEMELDET WIRD:
 *   Erinnerungen, zeitgesteuert:
 *     Abfahrt  - 15 Min vor dem ersten Zug
 *     Umstieg  - 5 Min vor der Ankunft am Umsteigebahnhof (Nahverkehr 2),
 *                mit Gleis, Anschlusszug und der Zeit zum Umsteigen
 *     Ankunft  - ebenso vor dem Ziel
 *   Änderungen, sobald sie auftauchen:
 *     Verspätung, sobald sie sich um 5 Min oder mehr geändert hat - nach
 *              oben wie nach unten (+5, +12, wieder +3 …)
 *     Gleiswechsel am Einstieg
 *     Ausfall eines Zuges
 *     Anschluss knapp (unter 2 Min) oder weg
 *
 * Fernverkehr bekommt mehr Vorlauf als die S-Bahn: bis Koffer und Jacke
 * zusammen sind und man an der Tür steht, vergehen im ICE ein paar Minuten;
 * in der S-Bahn steht man einfach auf.
 *
 * Jede Meldung trägt einen Schlüssel und eine Stufe; verschickt wird nur,
 * was neu ist oder eine höhere Stufe erreicht - dieselbe Regel wie in
 * live.js. Was beim Einschalten schon so ist, zählt als bekannt (man hat es
 * gerade auf dem Bildschirm gesehen).
 */
final class PushWatch
{
    /** Vorlauf der Erinnerungen in Minuten: [Fernverkehr, Nahverkehr]. */
    // 15 Minuten in beiden Fällen: bis man aus der Tür und am Gleis ist,
    // reichten 5 bzw. 10 oft nicht.
    public const LEAD_START    = [15, 15];
    public const LEAD_ALIGHT   = [5, 2];

    /** Wie im Frontend (live.js): darunter wird ein Umstieg knapp. */
    public const SAFE_TRANSFER_MIN = 2;
    public const DELAY_STEP_MIN = 5;

    /** Höchstens so viele Anmeldungen - der Cache-Ordner ist kein Datengrab. */
    public const MAX_SUBSCRIPTIONS = 500;

    /** Gattungen, die als Fernverkehr gelten (mehr Vorlauf). */
    private const LONG = ['ICE', 'ICN', 'IC', 'EC', 'ECE', 'RJ', 'RJX', 'NJ', 'EN', 'TGV', 'FLX', 'WB', 'IR',
        'D', 'EST', 'THA', 'ES', 'FR', 'IRE', 'EUR'];

    /**
     * Gattungen im Takt, wie `frequent` in data/trains.js: ein verpasster
     * Umstieg darauf kostet meist eine Taktlücke, nicht die Verbindung.
     */
    private const FREQUENT = ['S', 'U', 'TRAM', 'STR', 'BUS', 'SEV'];

    private string $dir;

    public function __construct(string $cacheDir)
    {
        $this->dir = rtrim($cacheDir, '/') . '/push';
    }

    public function isAvailable(): bool
    {
        return (is_dir($this->dir) || @mkdir($this->dir, 0775, true)) && is_writable($this->dir);
    }

    private function file(string $endpoint): string
    {
        return $this->dir . '/' . hash('sha256', $endpoint) . '.json';
    }

    public function count(): int
    {
        return count(glob($this->dir . '/*.json') ?: []);
    }

    /** Wann lief der Cronjob zuletzt? Für check.php. */
    public function lastTick(): ?int
    {
        $t = @file_get_contents($this->dir . '/.lasttick');
        return $t === false ? null : (int) $t;
    }

    /**
     * Eine Fahrt zur Überwachung ablegen - oder ersetzen, wenn dasselbe Gerät
     * schon eine hat (neue Verbindung übernommen, Rückfahrt …).
     *
     * @return bool true, wenn das Gerät neu ist
     */
    /**
     * Vorlauf aus den Einstellungen: ['start' => Min, 'alight' => Min], je
     * 1 bis 60. Alles andere: null, dann gelten LEAD_START/LEAD_ALIGHT.
     */
    public static function cleanLead(mixed $lead): ?array
    {
        if (!is_array($lead)) {
            return null;
        }
        $ok = static fn($v): ?int => is_int($v) && $v >= 1 && $v <= 60 ? $v : null;
        $start = $ok($lead['start'] ?? null);
        $alight = $ok($lead['alight'] ?? null);
        return $start === null && $alight === null ? null : array_filter(['start' => $start, 'alight' => $alight], static fn($v) => $v !== null);
    }

    public function save(array $sub, array $journey, ?array $lead = null): bool
    {
        if (!$this->isAvailable()) {
            return false;
        }
        $datei = $this->file((string) $sub['endpoint']);
        $neu = !is_file($datei);
        $alt = $neu ? [] : (json_decode((string) @file_get_contents($datei), true) ?: []);
        $gleicheFahrt = ($alt['journey']['id'] ?? null) === ($journey['id'] ?? null);
        $daten = [
            'sub'      => ['endpoint' => (string) $sub['endpoint'], 'keys' => [
                'p256dh' => (string) ($sub['keys']['p256dh'] ?? ''),
                'auth'   => (string) ($sub['keys']['auth'] ?? ''),
            ]],
            'journey'  => $journey,
            'lead'     => $lead,
            'created'  => $alt['created'] ?? time(),
            // Dieselbe Fahrt noch einmal angemeldet (Seite neu geladen): was
            // schon verschickt ist, nicht noch einmal schicken.
            'sent'     => $gleicheFahrt ? ($alt['sent'] ?? []) : [],
            'baseline' => $gleicheFahrt ? ($alt['baseline'] ?? false) : false,
        ];
        file_put_contents($datei, json_encode($daten, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), LOCK_EX);
        return $neu;
    }

    public function remove(string $endpoint): bool
    {
        $datei = $this->file($endpoint);
        return is_file($datei) && @unlink($datei);
    }

    /**
     * Einmal alle Anmeldungen durchgehen. Vom Cronjob, jede Minute.
     *
     * @param int $interval Abstand der Aufrufe in Sekunden - bei einem
     *                      Fünf-Minuten-Cron kommen Erinnerungen entsprechend
     *                      früher, statt zu spät.
     * @param callable(array):array $realtime Ist-Lage eines Abschnitts, siehe pushRealtime()
     * @param callable(array,array):array $send  verschickt eine Nachricht, liefert {ok, gone}
     * @return array<string,int|bool>
     */
    public function tick(callable $realtime, callable $send, int $now, int $interval = 60): array
    {
        if (!$this->isAvailable()) {
            return ['error' => true];
        }
        $lock = fopen($this->dir . '/.tick.lock', 'c');
        if ($lock === false || !flock($lock, LOCK_EX | LOCK_NB)) {
            return ['busy' => true];
        }
        @file_put_contents($this->dir . '/.lasttick', (string) $now);

        $frueh = max(0, $interval - 60);
        $stat = ['subscriptions' => 0, 'sent' => 0, 'removed' => 0];
        foreach (glob($this->dir . '/*.json') ?: [] as $datei) {
            $s = json_decode((string) @file_get_contents($datei), true);
            if (!is_array($s) || !isset($s['sub'], $s['journey'])) {
                @unlink($datei);
                continue;
            }
            $stat['subscriptions']++;

            $legs = self::normalize($s['journey']);
            $ende = $legs === [] ? 0 : ($legs[count($legs) - 1]['arrReal'] ?? $legs[count($legs) - 1]['arr']);
            // Angekommen (plus Luft) oder uralt: aufräumen.
            if ($legs === [] || $now > $ende + 1800 || $now - (int) ($s['created'] ?? $now) > 3 * 86400) {
                @unlink($datei);
                $stat['removed']++;
                continue;
            }

            // Echtzeit nur für die Abschnitte, um die es gerade geht: ab
            // anderthalb Stunden vor der Abfahrt bis zur Ankunft.
            foreach ($legs as $i => $l) {
                if ($now >= $l['dep'] - 5400 && $now <= ($l['arrReal'] ?? $l['arr']) + 300) {
                    $legs[$i] = array_merge($l, array_filter(
                        (array) $realtime($s['journey']['legs'][$l['idx']]),
                        static fn($v) => $v !== null
                    ));
                }
            }

            $meldungen = self::events($legs, $now, $frueh, self::cleanLead($s['lead'] ?? null));
            $gesendet = $s['sent'] ?? [];
            if (empty($s['baseline'])) {
                // Erster Durchlauf: Änderungen, die schon bestehen, gelten
                // als gesehen. Erinnerungen bleiben - die sind zeitgesteuert.
                foreach ($meldungen as $m) {
                    if (!$m['reminder']) {
                        $gesendet[$m['key']] = !empty($m['change'])
                            ? $m['level']
                            : max($gesendet[$m['key']] ?? 0, $m['level']);
                    }
                }
                $s['baseline'] = true;
            }
            foreach ($meldungen as $m) {
                if (!self::isNew($m, $gesendet[$m['key']] ?? null)) {
                    continue;
                }
                $r = $send($s['sub'], [
                    'title' => $m['title'], 'body' => $m['body'], 'tag' => $m['tag'], 'url' => './',
                ]);
                if ($r['gone']) {
                    @unlink($datei);
                    $stat['removed']++;
                    continue 2;
                }
                if ($r['ok']) {
                    $gesendet[$m['key']] = $m['level'];
                    $stat['sent']++;
                }
            }
            $s['sent'] = $gesendet;
            file_put_contents($datei, json_encode($s, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), LOCK_EX);
        }
        flock($lock, LOCK_UN);
        fclose($lock);
        return $stat;
    }

    /**
     * Die Zugabschnitte einer Verbindung in der Form, mit der events()
     * rechnet. Fußwege hängen als Gehzeit am Zug davor.
     *
     * @return array<int,array<string,mixed>>
     */
    public static function normalize(array $journey): array
    {
        $out = [];
        foreach ($journey['legs'] ?? [] as $idx => $leg) {
            if (($leg['mode'] ?? '') === 'walk') {
                if ($out !== [] && !empty($leg['changesPlace'])) {
                    $out[count($out) - 1]['walkAfter'] += (int) ($leg['durationMin'] ?? 0);
                }
                continue;
            }
            if (($leg['mode'] ?? '') !== 'train') {
                continue;
            }
            $dep = strtotime((string) ($leg['departure'] ?? ''));
            $arr = strtotime((string) ($leg['arrival'] ?? ''));
            if ($dep === false || $arr === false) {
                continue;
            }
            $cat = strtoupper(trim((string) ($leg['category'] ?? '')));
            $real = static fn($k) => ($t = strtotime((string) ($leg[$k] ?? ''))) === false ? null : $t;
            $out[] = [
                'idx'         => $idx,
                'label'       => self::label($leg),
                'long'        => in_array($cat, self::LONG, true),
                'frequent'    => in_array($cat, self::FREQUENT, true),
                'direction'   => trim((string) ($leg['direction'] ?? '')),
                'fromName'    => (string) ($leg['from']['name'] ?? ''),
                'toName'      => (string) ($leg['to']['name'] ?? ''),
                'dep'         => $dep,
                'arr'         => $arr,
                'depReal'     => $real('departureReal'),
                'arrReal'     => $real('arrivalReal'),
                'platPlanned' => self::platform($leg['from']['platform'] ?? null),
                'plat'        => null,
                'arrPlat'     => self::platform($leg['to']['platform'] ?? null),
                // Plangleis am Ausstieg: arrPlat wird mit dem Ist-Gleis aus
                // dem Zuglauf überschrieben, der Vergleich braucht beide.
                'arrPlatPlanned' => self::platform($leg['to']['platform'] ?? null),
                // Ausstieg links/rechts, siehe withExitSides() in index.php.
                'exitSide'    => in_array($leg['to']['exitSide'] ?? null, ['links', 'rechts', 'beidseitig'], true)
                    ? $leg['to']['exitSide'] : null,
                'cancelled'   => !empty($leg['cancelled']),
                'walkAfter'   => 0,
            ];
        }
        return $out;
    }

    /**
     * Ist diese Meldung neu? Erinnerungen und Störungen, sobald ihre Stufe
     * höher ist als die gemeldete; Änderungen (Verspätung), sobald sie um
     * DELAY_STEP_MIN vom zuletzt Gemeldeten abweichen - ohne Vorgeschichte
     * gilt 0, also erst ab +5.
     */
    public static function isNew(array $m, ?int $vorher): bool
    {
        if (!empty($m['change'])) {
            return abs($m['level'] - ($vorher ?? 0)) >= self::DELAY_STEP_MIN;
        }
        return $vorher === null || $vorher < $m['level'];
    }

    /**
     * Was ist gerade zu melden? Rein rechnerisch, ohne Netz - so testbar.
     *
     * @param int $frueh Sekunden, um die Erinnerungen früher fallen dürfen
     *                   (bei einem Cron seltener als jede Minute)
     * @return array<int,array{key:string,level:int,title:string,body:string,tag:string,reminder:bool}>
     */
    public static function events(array $legs, int $now, int $frueh = 0, ?array $lead = null): array
    {
        // Selbst gewählt (Einstellungen): eine Zeit für Fern- und Nahverkehr.
        $leadStart = isset($lead['start']) ? [$lead['start'], $lead['start']] : self::LEAD_START;
        $leadAlight = isset($lead['alight']) ? [$lead['alight'], $lead['alight']] : self::LEAD_ALIGHT;
        $out = [];
        $n = count($legs);
        $uhr = static fn(int $t): string => (new DateTimeImmutable('@' . $t))
            ->setTimezone(new DateTimeZone('Europe/Berlin'))->format('H:i');
        $minuten = static fn(int $t): int => max(0, (int) round(($t - $now) / 60));
        // Ein Bus hält an einem Steig, nicht an einem Gleis.
        $bus = static fn(array $l): bool => preg_match('/^(Bus|SEV)\b/i', (string) ($l['label'] ?? '')) === 1;
        $wort = static fn(array $l): string => $bus($l) ? 'Steig' : 'Gleis';
        $gl = static fn(?string $p, array $l): string => $p !== null && $p !== ''
            ? ($bus($l) ? ' · Steig ' : ' · Gl. ') . $p : '';
        $seite = static fn(array $l): string => ($l['exitSide'] ?? null) !== null ? ' · Ausstieg ' . $l['exitSide'] : '';
        $add = static function (string $key, int $level, string $title, string $body, bool $reminder, bool $change = false) use (&$out): void {
            $out[] = ['key' => $key, 'level' => $level, 'title' => $title, 'body' => $body, 'change' => $change,
                // Eine Sorte ersetzt die vorige auf dem Sperrbildschirm.
                'tag' => 'train-maxxing-' . explode('|', $key)[0] . (str_contains($key, '|') ? '-' . explode('|', $key)[1] : ''),
                'reminder' => $reminder];
        };

        foreach ($legs as $i => $l) {
            $ab = $l['depReal'] ?? $l['dep'];
            $an = $l['arrReal'] ?? $l['arr'];
            $plat = $l['plat'] ?? $l['platPlanned'];
            $vorlauf = static fn(array $lead) => ($l['long'] ? $lead[0] : $lead[1]) * 60;

            // --- Erinnerungen --------------------------------------------
            if ($i === 0 && !$l['cancelled'] && $now >= $ab - $vorlauf($leadStart) - $frueh && $now < $ab) {
                $add('start', 1, 'Abfahrt in ' . $minuten($ab) . ' Min',
                    $l['label'] . ($l['direction'] !== '' ? ' → ' . $l['direction'] : '')
                    . ' · ' . $uhr($ab) . $gl($plat, $l) . ' · ' . $l['fromName'], true);
            }
            if ($now >= $an - $vorlauf($leadAlight) - $frueh && $now < $an + 120 && !$l['cancelled']) {
                $wann = $minuten($an) > 0 ? 'in ' . $minuten($an) . ' Min' : 'jetzt';
                if ($i < $n - 1) {
                    $weiter = $legs[$i + 1];
                    $weiterAb = $weiter['depReal'] ?? $weiter['dep'];
                    $zeit = (int) floor(($weiterAb - $an) / 60) - $l['walkAfter'];
                    $body = 'Ankunft ' . $uhr($an) . $gl($l['arrPlat'], $l) . $seite($l)
                        . ($l['walkAfter'] > 0 ? ' · ' . $l['walkAfter'] . ' Min zu Fuß nach ' . $weiter['fromName'] : '')
                        . ' → ' . $weiter['label'] . ($weiter['direction'] !== '' ? ' nach ' . $weiter['direction'] : '')
                        . ' um ' . $uhr($weiterAb) . $gl($weiter['plat'] ?? $weiter['platPlanned'], $weiter)
                        . ($weiter['cancelled'] ? ' — fällt aus, in der App nach Alternativen schauen'
                            : ' (' . max(0, $zeit) . ' Min zum Umsteigen)');
                    $add('umstieg|' . $i, 1, 'Umstieg ' . $wann . ': ' . $l['toName'], $body, true);
                } else {
                    $add('ziel', 1, 'Ankunft ' . $wann . ': ' . $l['toName'], $uhr($an) . $gl($l['arrPlat'], $l) . $seite($l), true);
                }
            }

            // --- Änderungen (nur, was noch vor einem liegt) ----------------
            if ($now >= $an) {
                continue;
            }
            if ($l['cancelled']) {
                $add('ausfall|' . $i, 3, $l['label'] . ' fällt aus',
                    'Zwischen ' . $l['fromName'] . ' und ' . $l['toName'] . '. In der App nach Alternativen schauen.', false);
                continue;
            }
            $verspaetung = $l['arrReal'] !== null ? (int) round(($l['arrReal'] - $l['arr']) / 60)
                : ($l['depReal'] !== null ? (int) round(($l['depReal'] - $l['dep']) / 60) : 0);
            // VERSPÄTUNG ALS ÄNDERUNG: Stufe ist die Verspätung selbst, gemeldet
            // wird, sobald sie um DELAY_STEP_MIN vom zuletzt Gemeldeten
            // abweicht - auch nach unten. Vorher kamen nur steigende
            // Fünferstufen; dass ein Zug aufgeholt hat, erfuhr man nicht.
            if ($l['arrReal'] !== null || $l['depReal'] !== null) {
                $verspaetung = max(0, $verspaetung);
                $add('delay|' . $i, $verspaetung,
                    $l['label'] . ($verspaetung > 0 ? ': +' . $verspaetung . ' Min' : ': wieder pünktlich'),
                    'Ankunft ' . $l['toName'] . ' jetzt ' . $uhr($an) . '.', false, true);
            }
            if ($now < $ab && $l['plat'] !== null && $l['platPlanned'] !== null && !self::samePlatform($l['plat'], $l['platPlanned'])) {
                $add('gleis|' . $i . '|' . $l['plat'], 1, $wort($l) . 'wechsel: ' . $l['label'],
                    'In ' . $l['fromName'] . ' jetzt ' . $wort($l) . ' ' . $l['plat'] . ' statt ' . $l['platPlanned'] . '.', false);
            }
            // Auch am Ausstieg: das neue Ankunftsgleis entscheidet über den
            // Weg zum Anschluss. Vorher meldete nur die Abfahrt.
            $arrPlan = $l['arrPlatPlanned'] ?? null;
            if ($now < $an && $l['arrPlat'] !== null && $arrPlan !== null && !self::samePlatform($l['arrPlat'], $arrPlan)) {
                $add('gleisan|' . $i . '|' . $l['arrPlat'], 1, $wort($l) . 'wechsel: ' . $l['label'],
                    'Ankunft in ' . $l['toName'] . ' jetzt auf ' . $wort($l) . ' ' . $l['arrPlat'] . ' statt ' . $arrPlan . '.', false);
            }
            if ($i < $n - 1) {
                $weiter = $legs[$i + 1];
                $weiterAb = $weiter['depReal'] ?? $weiter['dep'];
                if ($now < $weiterAb && !$weiter['cancelled']) {
                    $luecke = (int) floor(($weiterAb - $an) / 60) - $l['walkAfter'];
                    if ($luecke < self::SAFE_TRANSFER_MIN) {
                        $weg = $luecke < 0;
                        // TAKT: Wer den Bus 181 verpasst, nimmt den nächsten.
                        // Das ist eine Wartezeit, kein Notfall - also keine
                        // höhere Stufe und kein "Anschluss weg". Wann der
                        // nächste fährt, weiss erst die Abfahrtstafel; die
                        // fragt die App, nicht der Cronjob.
                        if ($weiter['frequent'] ?? false) {
                            $add('risk|' . $i, 1, $weg ? 'Umstieg verpasst' : 'Umstieg wird knapp',
                                $weiter['label'] . ' in ' . $weiter['fromName'] . ' fährt ' . $uhr($weiterAb)
                                . ($weg ? ' — ' . abs($luecke) . ' Min vor deiner Ankunft. Nimm die nächste Fahrt der Linie; die App zeigt, wann sie kommt.'
                                    : ' — nur ' . max(0, $luecke) . ' Min zum Umsteigen, sonst die nächste Fahrt der Linie.'), false);
                        } else {
                            $add('risk|' . $i, $weg ? 2 : 1, $weg ? 'Anschluss weg' : 'Anschluss wird knapp',
                                $weiter['label'] . ' in ' . $weiter['fromName'] . ' fährt ' . $uhr($weiterAb)
                                . ($weg ? ' — ' . abs($luecke) . ' Min vor deiner Ankunft. In der App nach Alternativen schauen.'
                                    : ' — nur ' . max(0, $luecke) . ' Min zum Umsteigen.'), false);
                        }
                    }
                }
            }
        }
        return $out;
    }

    /** "ICE 522", "S8", "Tram 19", "U6" - wie trainLabel() im Frontend. */
    public static function label(array $leg): string
    {
        $cat = trim((string) ($leg['category'] ?? ''));
        $line = trim((string) ($leg['line'] ?? ''));
        $num = trim((string) ($leg['trainNumber'] ?? ''));
        if ($line !== '' && !ctype_digit($line)) {
            return $line;                                   // "S8", "RE5", "U6"
        }
        if ($line !== '' && $cat !== '') {
            return $cat . ' ' . $line;                      // "Tram 19", "Bus 68"
        }
        if ($cat !== '' && $num !== '') {
            return $cat . ' ' . $num;                       // "ICE 522"
        }
        return trim((string) ($leg['name'] ?? '')) ?: ($cat !== '' ? $cat : 'Zug');
    }

    private static function platform($p): ?string
    {
        $p = trim((string) $p);
        return $p === '' ? null : $p;
    }

    /**
     * Dasselbe Gleis? "7" und "7 A-C" (mit Sektoren) ja, "7" und "17" nicht -
     * wie LiveTracker.samePlatform. Sonst meldete der Server einen
     * Gleiswechsel, wo nur eine Quelle die Sektoren mitschreibt.
     */
    public static function samePlatform(?string $a, ?string $b): bool
    {
        $norm = static function (?string $x): string {
            $x = strtolower((string) preg_replace('/\s+/', '', (string) $x));
            $x = (string) preg_replace('/^gleis/', '', $x);
            return (string) preg_replace('/^(\d+)(?:[a-h]-[a-h]|[a-h]{2,})$/', '$1', $x);
        };
        return $norm($a) === $norm($b);
    }

    /**
     * Die Ist-Lage eines Abschnitts aus einem Zuglauf im App-Format: Abfahrt
     * am Einstieg, Ankunft am Ausstieg, Gleise, Ausfall.
     *
     * @return array{depReal:?int,arrReal:?int,plat:?string,arrPlat:?string,cancelled:bool}|array{}
     */
    public static function fromRun(array $leg, array $run): array
    {
        $stops = $run['stops'] ?? [];
        $finde = static function (array $ort, int $ab) use ($stops): ?int {
            foreach ($stops as $k => $s) {
                if ($k < $ab) {
                    continue;
                }
                if ((string) ($ort['id'] ?? '') !== '' && (string) ($s['id'] ?? '') === (string) $ort['id']) {
                    return $k;
                }
            }
            foreach ($stops as $k => $s) {
                if ($k >= $ab && (string) ($ort['name'] ?? '') !== '' && ($s['name'] ?? '') === $ort['name']) {
                    return $k;
                }
            }
            return null;
        };
        $a = $finde($leg['from'] ?? [], 0);
        $b = $finde($leg['to'] ?? [], $a ?? 0);
        if ($a === null && $b === null) {
            return [];
        }
        $zeit = static fn($iso) => ($t = strtotime((string) $iso)) === false ? null : $t;
        $ein = $a !== null ? $stops[$a] : [];
        $aus = $b !== null ? $stops[$b] : [];
        return [
            'depReal'   => $zeit($ein['departureReal'] ?? null),
            'arrReal'   => $zeit($aus['arrivalReal'] ?? null),
            'plat'      => self::platform($ein['platform'] ?? null),
            'arrPlat'   => self::platform($aus['platform'] ?? null),
            'cancelled' => !empty($run['cancelled']) || !empty($ein['cancelled']) || !empty($aus['cancelled']),
        ];
    }
}
