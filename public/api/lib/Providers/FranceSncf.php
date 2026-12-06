<?php
/**
 * Französische Echtzeit: der GTFS-RT-Feed der SNCF auf transport.data.gouv.fr.
 * Offen, ohne Schlüssel, Lizenz ODbL (Quelle nennen: "SNCF, transport.data.gouv.fr").
 *
 * WOZU: HAFAS (ÖBB) kennt französische Züge nur nach Fahrplan. Die
 * SNCF-API (api.sncf.com) bräuchte einen Token, und ihre Anmeldeseite war
 * im Dezember 2026 nicht erreichbar. Der Feed hier enthält dieselbe
 * Echtzeit für TGV INOUI, OUIGO, Intercités, TER, Lyria und die ICE nach
 * Frankreich, als eine Datei für das ganze Land.
 *
 * WIE: Der Feed ist Protobuf (GTFS-Realtime, FeedMessage). Ein kleiner
 * Leser unten reicht dafür, eine Bibliothek braucht es nicht. Jede Fahrt
 * trägt die Zugnummer in ihrer Kennung ("OCESN7693F1187_F:OGO:..." ist
 * OUIGO 7693). Je Halt gibt es Ist-Zeit und Verspätung; die Planzeit ist
 * die Differenz. Zugeordnet wird im Frontend über die UIC-Nummer (die DB
 * schreibt 8775100, der Feed 87751008) oder über die Planzeit (HAFAS
 * nummeriert französische Bahnhöfe eigen: Paris Est ist 8700011).
 *
 * IM FEED STEHEN NUR FAHRTEN MIT ECHTZEIT, rund tausend gleichzeitig. Ein
 * Zug, der fehlt, hat (noch) keine Meldung. Das ist kein Fehler.
 *
 * FAIRER UMGANG: Die Datei ist etwa 700 kB groß. Sie wird höchstens
 * einmal je Minute geholt und als Verzeichnis (Zugnummer -> Fahrten) im
 * Cache abgelegt; jede Anfrage danach liest nur dieses Verzeichnis.
 */
final class FranceSncf
{
    private const FEED = 'https://proxy.transport.data.gouv.fr/resource/sncf-gtfs-rt-trip-updates';
    private const TZ   = 'Europe/Paris';

    private Http $http;
    private array $cfg;
    private ?Cache $cache;

    public function __construct(Http $http, array $cfg, ?Cache $cache = null)
    {
        $this->http  = $http;
        $this->cfg   = $cfg;
        $this->cache = $cache;
    }

    public function isEnabled(): bool
    {
        return ($this->cfg['enabled'] ?? false) === true;
    }

    /**
     * Echtzeit eines Zuges, im Zuglauf-Format der App.
     *
     * @param array{num:string,dep:string} $leg dep: Planabfahrt am ersten französischen Halt
     * @return array{ok:bool,error:?string,data:array}
     */
    public function trip(array $leg): array
    {
        $tDep = strtotime($leg['dep']);
        if ($tDep === false || $leg['num'] === '') {
            return ['ok' => false, 'error' => 'Zugnummer oder Zeit fehlt', 'data' => []];
        }
        $index = $this->index();
        if ($index === null) {
            return ['ok' => false, 'error' => 'Feed der SNCF nicht erreichbar', 'data' => []];
        }
        $fahrt = self::pick($index, $leg['num'], $tDep);
        if ($fahrt === null) {
            // Kein Fehler: der Zug hat schlicht noch keine Meldung.
            return ['ok' => true, 'error' => null, 'data' => ['hasRealtime' => false, 'stops' => [], 'source' => 'sncf']];
        }
        return ['ok' => true, 'error' => null, 'data' => self::toRun($fahrt, time())];
    }

    /**
     * Die passende Fahrt: dieselbe Zugnummer, und einer ihrer Halte hat die
     * gesuchte Planabfahrt. Viele TGV wechseln unterwegs die Nummer um eins
     * (gerade/ungerade, 5516/5517). HAFAS nennt dann nur eine, deshalb
     * zählen die Nachbarn mit.
     */
    public static function pick(array $index, string $num, int $tDep): ?array
    {
        $n = (int) $num;
        foreach ([$n, $n % 2 === 0 ? $n + 1 : $n - 1] as $k) {
            foreach ($index[(string) $k] ?? [] as $fahrt) {
                foreach ($fahrt['stops'] as $s) {
                    if ($s['dep'] !== null && abs($s['dep'] - $tDep) <= 60) {
                        return $fahrt;
                    }
                }
            }
        }
        return null;
    }

    /** Eine Fahrt aus dem Verzeichnis als Zuglauf der App. */
    public static function toRun(array $fahrt, int $now): array
    {
        $stops = [];
        foreach ($fahrt['stops'] as $s) {
            $stops[] = [
                'id'            => $s['uic'],
                'arrival'       => self::iso($s['arr']),
                'arrivalReal'   => self::iso($s['arrReal']),
                'departure'     => self::iso($s['dep']),
                'departureReal' => self::iso($s['depReal']),
                'delay'         => $s['delay'],
                'cancelled'     => $fahrt['cancelled'] || $s['skipped'],
            ];
        }
        $delay = null;
        foreach ($stops as $s) {
            if ($s['delay'] === null) {
                continue;
            }
            $delay = $s['delay'];
            $t = strtotime((string) ($s['arrivalReal'] ?? $s['departureReal'] ?? ''));
            if ($t !== false && $t > $now) {
                break;
            }
        }
        return [
            'hasRealtime' => true,
            'delay'       => $delay,
            'cancelled'   => $fahrt['cancelled'],
            'stops'       => $stops,
            'source'      => 'sncf',
        ];
    }

    /**
     * Verspätung eines Zuges, der GERADE fährt - für die Live-Karte, wo nur
     * die Zugnummer bekannt ist. Gesucht wird die Fahrt mit dieser Nummer,
     * deren erster Halt höchstens 30 Minuten voraus und deren letzter
     * höchstens 30 Minuten zurück liegt. null: keine Meldung.
     */
    public static function activeDelay(array $index, string $num, int $now): ?int
    {
        foreach ($index[(string) (int) $num] ?? [] as $fahrt) {
            $zeiten = [];
            foreach ($fahrt['stops'] as $s) {
                foreach (['dep', 'arr', 'depReal', 'arrReal'] as $k) {
                    if ($s[$k] !== null) {
                        $zeiten[] = $s[$k];
                    }
                }
            }
            if ($zeiten === [] || $now < min($zeiten) - 1800 || $now > max($zeiten) + 1800) {
                continue;
            }
            return $fahrt['cancelled'] ? null : self::toRun($fahrt, $now)['delay'];
        }
        return null;
    }

    /** Das Verzeichnis für die Live-Karte (siehe LiveDelays). null: Feed nicht erreichbar. */
    public function liveIndex(): ?array
    {
        return $this->index();
    }

    /** Das Verzeichnis Zugnummer -> Fahrten, höchstens eine Minute alt. */
    private function index(): ?array
    {
        $cached = $this->cache?->get('sncfrt:index', 60);
        if (is_array($cached)) {
            return $cached;
        }
        $res = $this->http->request('GET', self::FEED, [
            'User-Agent' => (string) ($this->cfg['user_agent'] ?? 'train-maxxing (Fahrplanwerkzeug)'),
            'Accept'     => 'application/x-protobuf',
        ]);
        if (!$res['ok'] || ($res['body'] ?? '') === '') {
            return null;
        }
        try {
            $index = self::parseFeed($res['body']);
        } catch (Throwable) {
            return null;
        }
        $this->cache?->set('sncfrt:index', $index);
        return $index;
    }

    /**
     * GTFS-RT FeedMessage -> [Zugnummer => [Fahrt, ...]].
     *
     * Fahrt: cancelled, stops[] mit uic (7 Stellen), arr/dep (Plan, Unix),
     * arrReal/depReal, delay (Minuten), skipped.
     */
    public static function parseFeed(string $bin): array
    {
        $index = [];
        foreach (self::fields($bin) as [$f, $entity]) {
            if ($f !== 2 || !is_string($entity)) {
                continue;               // 1 = header
            }
            $tu = null;
            foreach (self::fields($entity) as [$g, $v]) {
                if ($g === 3) {
                    $tu = $v;           // FeedEntity.trip_update
                }
            }
            if ($tu === null) {
                continue;
            }
            $tripId = '';
            $cancelled = false;
            $stops = [];
            foreach (self::fields($tu) as [$h, $v]) {
                if ($h === 1) {         // TripDescriptor
                    foreach (self::fields($v) as [$k, $w]) {
                        if ($k === 1) {
                            $tripId = (string) $w;
                        } elseif ($k === 4 && $w === 3) {
                            $cancelled = true;   // CANCELED
                        }
                    }
                } elseif ($h === 2) {   // StopTimeUpdate
                    $stops[] = self::stopTimeUpdate($v);
                }
            }
            if (!preg_match('/^OCES[A-Z](\d{1,6})[A-Z]/', $tripId, $m)) {
                continue;
            }
            $index[(string) (int) $m[1]][] = ['cancelled' => $cancelled, 'stops' => $stops];
        }
        return $index;
    }

    private static function stopTimeUpdate(string $b): array
    {
        $s = ['uic' => '', 'arr' => null, 'arrReal' => null, 'dep' => null, 'depReal' => null, 'delay' => null, 'skipped' => false];
        foreach (self::fields($b) as [$k, $v]) {
            if ($k === 4) {
                // "StopPoint:OCETGV INOUI-87751008": UIC mit Prüfziffer -> 7 Stellen
                $s['uic'] = preg_match('/-(\d{7})\d?$/', (string) $v, $m) ? $m[1] : '';
            } elseif ($k === 5 && $v === 1) {
                $s['skipped'] = true;   // SKIPPED
            } elseif ($k === 2 || $k === 3) {
                $delay = 0;
                $time = null;
                foreach (self::fields($v) as [$e, $x]) {
                    if ($e === 1) {
                        $delay = self::int32($x);
                    } elseif ($e === 2) {
                        $time = $x;
                    }
                }
                if ($time === null) {
                    continue;
                }
                $real = $k === 2 ? 'arrReal' : 'depReal';
                $plan = $k === 2 ? 'arr' : 'dep';
                $s[$real] = $time;
                $s[$plan] = $time - $delay;
                if ($k === 3 || $s['delay'] === null) {
                    $s['delay'] = (int) round($delay / 60);
                }
            }
        }
        return $s;
    }

    /**
     * Die Felder einer Protobuf-Nachricht: [[Feldnummer, Wert], ...].
     * Varint als int, längenbegrenzt als string; feste Breiten werden
     * übersprungen (kommen in den genutzten Feldern nicht vor).
     *
     * @return list<array{0:int,1:int|string|null}>
     */
    public static function fields(string $b): array
    {
        $out = [];
        $i = 0;
        $n = strlen($b);
        while ($i < $n) {
            $key = self::varint($b, $i);
            $typ = $key & 7;
            $feld = $key >> 3;
            if ($typ === 0) {
                $out[] = [$feld, self::varint($b, $i)];
            } elseif ($typ === 2) {
                $len = self::varint($b, $i);
                if ($len < 0 || $i + $len > $n) {
                    throw new RuntimeException('Protobuf: Länge außerhalb');
                }
                $out[] = [$feld, substr($b, $i, $len)];
                $i += $len;
            } elseif ($typ === 1) {
                $i += 8;
                $out[] = [$feld, null];
            } elseif ($typ === 5) {
                $i += 4;
                $out[] = [$feld, null];
            } else {
                throw new RuntimeException('Protobuf: unbekannter Typ ' . $typ);
            }
        }
        return $out;
    }

    private static function varint(string $b, int &$i): int
    {
        $r = 0;
        $shift = 0;
        $n = strlen($b);
        do {
            if ($i >= $n || $shift > 63) {
                throw new RuntimeException('Protobuf: Varint abgeschnitten');
            }
            $c = ord($b[$i++]);
            $r |= ($c & 0x7f) << $shift;
            $shift += 7;
        } while ($c & 0x80);
        return $r;
    }

    /** int32 kommt als 64-Bit-Varint, wenn er negativ ist (früher dran als geplant). */
    private static function int32(int $v): int
    {
        $v &= 0xFFFFFFFF;
        return $v >= 0x80000000 ? $v - 0x100000000 : $v;
    }

    private static function iso(?int $t): ?string
    {
        return $t === null ? null
            : (new DateTimeImmutable('@' . $t))->setTimezone(new DateTimeZone(self::TZ))->format('c');
    }
}
