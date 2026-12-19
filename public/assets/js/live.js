/**
 * Live-Verfolgung einer ausgewählten Verbindung.
 *
 * ZWEI TEILE, die unabhängig voneinander funktionieren:
 *
 * 1. ECHTZEITLAGE — für jeden Zugabschnitt wird der Lauf nachgeladen
 *    (action=traindetails über die HAFAS-Journey-ID des Abschnitts) und alle
 *    30 Sekunden aufgefrischt: Verspätung, Ist-Zeiten je Halt, Gleiswechsel,
 *    Meldungen. Für München kommen die Störungsmeldungen der MVG dazu,
 *    gefiltert auf die tatsächlich benutzten Linien.
 *
 * 2. ANSCHLUSSWACHE — aus den Ist-Zeiten wird je Umstieg ausgerechnet, ob er
 *    noch zu schaffen ist. Wird es eng oder ist er weg, lädt die App die
 *    nächsten Verbindungen ab dem Umsteigebahnhof und bietet sie zur Auswahl
 *    an; ein Klick übernimmt eine davon und verfolgt sie weiter.
 *
 * 3. MITFAHREN (GPS) — watchPosition schreibt die eigene Position auf die
 *    Karte und ordnet sie der Route zu: welcher Halt liegt hinter mir,
 *    welcher kommt als nächstes, wie weit ist es noch. Das läuft rein im
 *    Browser, es wird keine Position an den Server geschickt.
 *
 * Warum kein eigener Endpunkt für die ganze Verbindung: traindetails ist
 * serverseitig gecacht und pflegt nebenbei die Pünktlichkeitsstatistik. Ein
 * Sammelaufruf müsste die Journey-IDs durch die URL schleusen — die
 * enthalten '|' und '#' und sind hunderte Zeichen lang.
 */
//
// Aufgeteilt in v2.0: der Code liegt in live/; diese Datei reicht die
// bisherigen Exporte weiter, damit alle Importe gleich bleiben.

export { GRUND_RE } from './live/util.js';
export { LiveTracker } from './live/liveTracker.js';
