<?php
/**
 * Das Gleis eines Zuges von der Tafel seines Bahnhofs - auch über den
 * gekuppelten Zugteil (siehe withCoupledPlatforms in index.php).
 */
final class CoupledPlatforms
{
    /** Gattungen, die gekuppelt fahren und Fernzüge sind. */
    private const FERN = ['RJ', 'RJX', 'EC', 'EN', 'NJ', 'IC', 'ICE', 'D', 'ECE', 'IR', 'IRE', 'WB', 'TGV', 'RE', 'REX'];

    public static function longDistance(string $category): bool
    {
        return in_array(strtoupper(trim($category)), self::FERN, true);
    }

    /**
     * @param array<int,array{name:string,category:string,planned:?string,platform:?string}> $tafel
     */
    public static function pick(array $tafel, string $name, int $zeit): ?string
    {
        $norm = static fn(string $n): string => strtoupper((string) preg_replace('/\s+/', '', $n));
        $gleich = array_values(array_filter($tafel, static fn($e) => abs((int) strtotime((string) ($e['planned'] ?? '')) - $zeit) < 60));
        // Der eigene Zug, wenn die Tafel sein Gleis kennt.
        foreach ($gleich as $e) {
            if ($norm((string) $e['name']) === $norm($name) && trim((string) ($e['platform'] ?? '')) !== '') {
                return trim((string) $e['platform']);
            }
        }
        // Sonst der Zugteil, der mit ihm fährt: zuerst einer derselben
        // Gattung zur selben Minute (RJX 562 mit RJX 162 - in Salzburg kommt
        // zur selben Minute auch ICE 118 an, auf einem anderen Gleis), dann
        // irgendein Fernzug (EN 40467 mit EC 463). Mehrere Gleise: offen.
        $eigeneGattung = strtoupper((string) preg_replace('/\s.*$/', '', trim($name)));
        foreach ([true, false] as $nurGleiche) {
            $gleise = [];
            foreach ($gleich as $e) {
                $gl = trim((string) ($e['platform'] ?? ''));
                $cat = strtoupper(trim((string) $e['category']));
                // Regionalexpresse nur als Teil derselben Gattung: in Wien
                // kommt um 06:32 neben EN 40467 und EC 463 auch ein REX an.
                $regional = in_array($cat, ['RE', 'REX'], true);
                if ($gl === '' || !self::longDistance($cat) || $norm((string) $e['name']) === $norm($name)
                    || ($nurGleiche && $cat !== $eigeneGattung) || (!$nurGleiche && $regional)) {
                    continue;
                }
                $gleise[$gl] = true;
            }
            if (count($gleise) === 1) {
                return (string) array_key_first($gleise);
            }
            if (count($gleise) > 1) {
                return null;
            }
        }
        return null;
    }
}
