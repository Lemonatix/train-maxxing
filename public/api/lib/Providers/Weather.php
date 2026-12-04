<?php
/**
 * Wetter am Ziel und an den Umstiegen - Bright Sky (Daten des DWD).
 *
 * WARUM: Am Ziel will man wissen, ob man einen Schirm braucht; und Sturm,
 * Schnee oder Glatteis sind die häufigsten Gründe für Störungen im
 * Bahnverkehr. Bright Sky (api.brightsky.dev) stellt die offenen Daten
 * des Deutschen Wetterdienstes ohne Schlüssel bereit: die MOSMIX-Vorhersage
 * stündlich für rund zehn Tage (auch Schweiz und Österreich, die Stationen
 * reichen über die Grenzen) und die amtlichen Warnungen für Deutschland.
 *
 * Gemerkt wird je Ort (auf ~5 km gerundet) und Stunde eine halbe Stunde -
 * der DWD rechnet die Vorhersage ohnehin nur stündlich neu.
 */
final class Weather
{
    private const BASE = 'https://api.brightsky.dev';

    /** Warnungen, die den Bahnverkehr betreffen können (DWD-Ereigniscodes). */
    private const BAHNRELEVANT = [
        31, 33, 34, 36, 38, 40, 41, 42, 44, 45, 46, 48, 49,      // Gewitter
        51, 52, 53, 54, 55, 56, 57, 58, 74, 75, 76, 77, 78, 79,   // Sturm, Orkan
        61, 62, 63, 64, 65, 66,                                   // Starkregen
        70, 71, 72, 73,                                           // Schneefall
        84, 85, 86, 87, 88, 89,                                   // Glätte, Glatteis
    ];

    public function __construct(private Http $http, private Cache $cache)
    {
    }

    /**
     * Wetter für mehrere Orte und Zeitpunkte auf einmal (parallel).
     *
     * @param array<int,array{lat:float,lon:float,time:int}> $orte
     * @return array<int,?array> je Ort das Wetter zur Stunde, null ohne Daten
     */
    public function forPoints(array $orte): array
    {
        $urls = [];
        $out = [];
        foreach ($orte as $i => $o) {
            $stunde = intdiv($o['time'], 3600) * 3600;
            $lat = round($o['lat'], 2);
            $lon = round($o['lon'], 2);
            $key = sprintf('wx:%.2f:%.2f:%d', $lat, $lon, $stunde);
            $hit = $this->cache->get($key, 1800);
            if (is_array($hit)) {
                $out[$i] = $hit === [] ? null : $hit;
                continue;
            }
            $iso = gmdate('Y-m-d\TH:00:00\Z', $stunde);
            $urls["w$i"] = self::BASE . "/weather?lat=$lat&lon=$lon&date=$iso&last_date=$iso";
            $urls["a$i"] = self::BASE . "/alerts?lat=$lat&lon=$lon";
            $out[$i] = ['_key' => $key, '_time' => $stunde];
        }
        $antworten = $urls === [] ? [] : $this->http->getJsonAll($urls, ['User-Agent' => 'train-maxxing']);
        foreach ($out as $i => $o) {
            if (!is_array($o) || !isset($o['_key'])) {
                continue;
            }
            $w = $antworten["w$i"]['json'] ?? null;
            $a = $antworten["a$i"]['json'] ?? null;
            $wert = is_array($w) ? self::parse($w, is_array($a) ? $a : [], $o['_time']) : null;
            // Leer nur merken, wenn die Antwort da war (sonst gleich neu fragen).
            if ($wert !== null || ($antworten["w$i"]['ok'] ?? false)) {
                $this->cache->set($o['_key'], $wert ?? []);
            }
            $out[$i] = $wert;
        }
        return $out;
    }

    /**
     * Aus Wetter- und Warnungsantwort das Nötige für die Anzeige.
     *
     * @return ?array{temperature:?float, icon:?string, condition:?string,
     *                precipitationProbability:?int, gust:?float, station:?string,
     *                alerts:array<int,array{event:string, headline:string, severity:string, rail:bool}>}
     */
    public static function parse(array $weather, array $alerts, int $zeit): ?array
    {
        $w = $weather['weather'][0] ?? null;
        if (!is_array($w)) {
            return null;
        }
        $station = null;
        foreach ($weather['sources'] ?? [] as $s) {
            if (($s['id'] ?? null) === ($w['source_id'] ?? false)) {
                $station = ucwords(mb_strtolower((string) ($s['station_name'] ?? '')));
            }
        }
        $warnungen = [];
        foreach ($alerts['alerts'] ?? [] as $al) {
            $von = strtotime((string) ($al['onset'] ?? $al['effective'] ?? '')) ?: 0;
            $bis = strtotime((string) ($al['expires'] ?? '')) ?: PHP_INT_MAX;
            // Nur, was zur Reisezeit gilt (eine Stunde Spielraum).
            if ($zeit < $von - 3600 || $zeit > $bis + 3600) {
                continue;
            }
            $stufe = (string) ($al['severity'] ?? 'minor');
            $warnungen[] = [
                'event'    => (string) ($al['event_de'] ?? ''),
                'headline' => (string) ($al['headline_de'] ?? ''),
                'severity' => $stufe,
                'rail'     => in_array((int) ($al['event_code'] ?? 0), self::BAHNRELEVANT, true) && $stufe !== 'minor',
            ];
        }
        $zahl = static fn($v) => is_numeric($v) ? (float) $v : null;
        return [
            'temperature'              => $zahl($w['temperature'] ?? null),
            'icon'                     => isset($w['icon']) ? (string) $w['icon'] : null,
            'condition'                => isset($w['condition']) ? (string) $w['condition'] : null,
            'precipitationProbability' => is_numeric($w['precipitation_probability'] ?? null) ? (int) $w['precipitation_probability'] : null,
            'gust'                     => $zahl($w['wind_gust_speed'] ?? null),
            'station'                  => $station,
            'alerts'                   => $warnungen,
        ];
    }
}
