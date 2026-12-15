<?php
/**
 * Leser für GTFS-Realtime (Protobuf, FeedMessage) - nur TripUpdates.
 *
 * WOZU: Die Schweiz (opentransportdata.swiss) und Deutschland (gtfs.de)
 * liefern ihre Echtzeit je als eine Datei fürs ganze Land. Die deutsche ist
 * rund 9 MB groß mit 120 000 Fahrten, die meisten davon Busse. Deshalb liest
 * dieser Leser jede Fahrt erst bis zur Kennung (TripDescriptor) und nur die,
 * die $behalten will, bis in die Halte - sonst bräuchte PHP Hunderte MB.
 *
 * Eine Bibliothek braucht es nicht: GTFS-RT nutzt nur Varints und
 * längenbegrenzte Felder.
 *
 * Ergebnis je Fahrt:
 *   trip     trip_id
 *   start    start_time "HH:MM:SS" (Abfahrt am ersten Halt, Ortszeit)
 *   date     start_date "YYYYMMDD"
 *   route    route_id
 *   extra    Feld 8 des TripDescriptor (Schweiz: "ch:1:sjyid:100001:523-001")
 *   rtid     OVapi-Erweiterung 1003, Feld 1 (Niederlande: "IFF:IC:3256")
 *   cancelled  ganze Fahrt fällt aus
 *   stops    [[seq, Verspätung Ankunft s|null, Abfahrt s|null, stop_id, entfällt], ...]
 */
final class GtfsRt
{
    /**
     * @param ?callable(array):bool $behalten bekommt die Fahrt ohne 'stops'
     * @return Generator<int, array>
     */
    public static function trips(string $bin, ?callable $behalten = null): Generator
    {
        $i = 0;
        $n = strlen($bin);
        while ($i < $n) {
            [$feld, $typ] = self::key($bin, $i);
            if ($typ !== 2) {
                self::skip($bin, $i, $typ);
                continue;
            }
            $len = self::varint($bin, $i);
            $ende = $i + $len;
            if ($feld === 2) {               // FeedEntity
                $fahrt = self::entity($bin, $i, $ende, $behalten);
                if ($fahrt !== null) {
                    yield $fahrt;
                }
            }
            $i = $ende;
        }
    }

    /** Eine FeedEntity zwischen $i und $ende; null ohne TripUpdate oder nicht behalten. */
    private static function entity(string $b, int $i, int $ende, ?callable $behalten): ?array
    {
        while ($i < $ende) {
            [$feld, $typ] = self::key($b, $i);
            if ($typ !== 2) {
                self::skip($b, $i, $typ);
                continue;
            }
            $len = self::varint($b, $i);
            if ($feld === 3) {               // trip_update
                return self::tripUpdate($b, $i, $i + $len, $behalten);
            }
            $i += $len;
        }
        return null;
    }

    private static function tripUpdate(string $b, int $i, int $ende, ?callable $behalten): ?array
    {
        $fahrt = null;
        $halte = [];                         // [Anfang, Ende] je StopTimeUpdate
        while ($i < $ende) {
            [$feld, $typ] = self::key($b, $i);
            if ($typ !== 2) {
                self::skip($b, $i, $typ);
                continue;
            }
            $len = self::varint($b, $i);
            if ($feld === 1) {
                $fahrt = self::descriptor(substr($b, $i, $len));
            } elseif ($feld === 2) {
                $halte[] = [$i, $i + $len];
            }
            $i += $len;
        }
        if ($fahrt === null || ($behalten !== null && !$behalten($fahrt))) {
            return null;
        }
        $fahrt['stops'] = [];
        foreach ($halte as [$a, $z]) {
            $fahrt['stops'][] = self::stopTimeUpdate(substr($b, $a, $z - $a));
        }
        return $fahrt;
    }

    private static function descriptor(string $b): array
    {
        $d = ['trip' => '', 'start' => '', 'date' => '', 'route' => '', 'extra' => '', 'rtid' => '', 'cancelled' => false];
        $i = 0;
        $n = strlen($b);
        while ($i < $n) {
            [$feld, $typ] = self::key($b, $i);
            if ($typ === 0) {
                $v = self::varint($b, $i);
                if ($feld === 4 && $v === 3) {
                    $d['cancelled'] = true;  // CANCELED
                }
                continue;
            }
            if ($typ !== 2) {
                self::skip($b, $i, $typ);
                continue;
            }
            $len = self::varint($b, $i);
            $s = substr($b, $i, $len);
            $i += $len;
            match ($feld) {
                1 => $d['trip'] = $s,
                2 => $d['start'] = $s,
                3 => $d['date'] = $s,
                5 => $d['route'] = $s,
                8 => $d['extra'] = $s,
                // OVapi-Erweiterung (Niederlande): realtime_trip_id mit der
                // Zugnummer, "IFF:IC:3256".
                1003 => $d['rtid'] = self::firstString($s),
                default => null,
            };
        }
        return $d;
    }

    /** Das erste Textfeld (Nummer 1) einer Untermeldung, sonst ''. */
    private static function firstString(string $b): string
    {
        $i = 0;
        $n = strlen($b);
        while ($i < $n) {
            [$feld, $typ] = self::key($b, $i);
            if ($typ !== 2) {
                self::skip($b, $i, $typ);
                continue;
            }
            $len = self::varint($b, $i);
            if ($feld === 1) {
                return substr($b, $i, $len);
            }
            $i += $len;
        }
        return '';
    }

    /** @return array{0:int,1:?int,2:?int,3:string,4:bool} */
    private static function stopTimeUpdate(string $b): array
    {
        $s = [0, null, null, '', false];
        $i = 0;
        $n = strlen($b);
        while ($i < $n) {
            [$feld, $typ] = self::key($b, $i);
            if ($typ === 0) {
                $v = self::varint($b, $i);
                if ($feld === 1) {
                    $s[0] = $v;              // stop_sequence
                } elseif ($feld === 5 && $v === 1) {
                    $s[4] = true;            // SKIPPED
                }
                continue;
            }
            if ($typ !== 2) {
                self::skip($b, $i, $typ);
                continue;
            }
            $len = self::varint($b, $i);
            $teil = substr($b, $i, $len);
            $i += $len;
            if ($feld === 2 || $feld === 3) {
                $s[$feld === 2 ? 1 : 2] = self::eventDelay($teil);
            } elseif ($feld === 4) {
                $s[3] = $teil;               // stop_id
            }
        }
        return $s;
    }

    /** StopTimeEvent.delay in Sekunden; null, wenn nur eine Zeit drinsteht. */
    private static function eventDelay(string $b): ?int
    {
        $i = 0;
        $n = strlen($b);
        while ($i < $n) {
            [$feld, $typ] = self::key($b, $i);
            if ($typ === 0) {
                $v = self::varint($b, $i);
                if ($feld === 1) {
                    $v &= 0xFFFFFFFF;
                    return $v >= 0x80000000 ? $v - 0x100000000 : $v;
                }
                continue;
            }
            self::skip($b, $i, $typ);
        }
        return null;
    }

    /**
     * Verspätung in Minuten an Position $pos der Fahrt (Halt-Nummer, darf
     * zwischen zwei Halten liegen). Eine Meldung gilt ab ihrem Halt weiter,
     * bis die nächste kommt (GTFS-RT: "propagiert"). Vor dem ersten Halt mit
     * Meldung zählt dieser. null: gar keine Meldung.
     *
     * @param list<array{0:int,1:?int,2:?int,3:string,4:bool}> $stops
     */
    public static function delayAt(array $stops, float $pos): ?int
    {
        $wert = null;
        foreach ($stops as $s) {
            $d = $s[2] ?? $s[1];
            if ($d === null || $s[4]) {
                continue;
            }
            if ($wert === null || $s[0] <= $pos) {
                $wert = $d;
            }
            if ($s[0] > $pos) {
                break;
            }
        }
        return $wert === null ? null : (int) round($wert / 60);
    }

    /**
     * Wo auf ihrem Lauf ist die Fahrt gerade, als Halt-Nummer? Aus der
     * Planzeit am Start und am Ziel (HAFAS-jid, "#FT#1531#…#TT#1642#") und
     * der Zahl der Halte, gleichmäßig verteilt - genauer muss es für die
     * Farbe eines Punkts nicht sein.
     */
    public static function position(int $abMin, int $anMin, int $nowMin, int $erster, int $letzter): float
    {
        if ($anMin < $abMin) {
            $anMin += 1440;                  // über Mitternacht
        }
        if ($nowMin < $abMin - 720) {
            $nowMin += 1440;
        }
        $anteil = $anMin > $abMin ? ($nowMin - $abMin) / ($anMin - $abMin) : 0.0;
        $anteil = max(0.0, min(1.0, $anteil));
        return $erster + $anteil * ($letzter - $erster);
    }

    /** "15:31:00" oder "1531" -> Minuten seit Mitternacht; null bei Unsinn. */
    public static function minutes(string $t): ?int
    {
        if (preg_match('/^(\d{1,2}):(\d{2})/', $t, $m) || preg_match('/^(\d{1,2})(\d{2})$/', $t, $m)) {
            return (int) $m[1] * 60 + (int) $m[2];
        }
        return null;
    }

    /** @return array{0:int,1:int} Feldnummer, Typ */
    private static function key(string $b, int &$i): array
    {
        $k = self::varint($b, $i);
        return [$k >> 3, $k & 7];
    }

    private static function skip(string $b, int &$i, int $typ): void
    {
        if ($typ === 0) {
            self::varint($b, $i);
        } elseif ($typ === 1) {
            $i += 8;
        } elseif ($typ === 2) {
            $len = self::varint($b, $i);
            $i += $len;
        } elseif ($typ === 5) {
            $i += 4;
        } else {
            throw new RuntimeException('GTFS-RT: unbekannter Typ ' . $typ);
        }
    }

    private static function varint(string $b, int &$i): int
    {
        $r = 0;
        $shift = 0;
        $n = strlen($b);
        do {
            if ($i >= $n || $shift > 63) {
                throw new RuntimeException('GTFS-RT: Varint abgeschnitten');
            }
            $c = ord($b[$i++]);
            $r |= ($c & 0x7f) << $shift;
            $shift += 7;
        } while ($c & 0x80);
        return $r;
    }
}
