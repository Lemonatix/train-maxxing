<?php
/**
 * Liniennummern der Schweizer IR und IC.
 *
 * HAFAS (ÖBB) nennt sie mit der Zugnummer, "IR 2287". Am Bahnsteig und in
 * der SBB-App steht die Linie: IR 37. Welcher Zug auf welcher Linie fährt,
 * steht in data/ch_lines.json, aus den Ist-Daten von opentransportdata.swiss
 * (bin/build_ch_lines.py, nach jedem Fahrplanwechsel neu).
 *
 * Die Zugnummer bleibt daneben erhalten: an ihr hängen Wagenreihung,
 * Pünktlichkeit und das Wiederfinden des Zuges auf den Tafeln.
 */
final class SwissLines
{
    /** @var ?array<string,array<string,string>> */
    private static ?array $linien = null;

    /** @return array<string,array<string,string>> Gattung -> Zugnummer -> Linie */
    private static function linien(): array
    {
        if (self::$linien === null) {
            $roh = @file_get_contents(dirname(__DIR__) . '/data/ch_lines.json');
            $json = $roh === false ? null : json_decode($roh, true);
            self::$linien = is_array($json) ? $json : [];
        }
        return self::$linien;
    }

    /**
     * "37" für den IR 2287, '' ohne Linie.
     *
     * Nur für Läufe, die in der Schweiz beginnen oder enden (UIC 85… in der
     * HAFAS-jid): IR und IC mit denselben Nummern gibt es auch anderswo.
     */
    public static function of(string $gattung, string $nummer, string $jid): string
    {
        if (!preg_match('/#(1S|LS)#85\d{5}#/', $jid)) {
            return '';
        }
        return (string) (self::linien()[strtoupper(trim($gattung))][ltrim(trim($nummer), '0')] ?? '');
    }

    /**
     * Alle Zugnummern einer Linie, für die Zugsuche: "IR 37" kennt HAFAS nicht.
     *
     * @return list<string>
     */
    public static function numbers(string $gattung, string $linie): array
    {
        return array_map('strval', array_keys(self::linien()[strtoupper(trim($gattung))] ?? [], trim($linie), true));
    }
}
