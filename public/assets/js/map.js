/**
 * Routenkarte mit Kartenhintergrund, Zoom und Live-Zügen.
 *
 * Eigene Slippy-Map statt Leaflet: kein zusätzliches Paket zum Mitliefern,
 * volle Kontrolle über Aussehen und Verhalten, und die Kachel-Quelle steckt an
 * genau einer Stelle (TILES).
 *
 * Aufbau: ein Kachel-Layer aus <img>-Elementen, darüber ein SVG mit Routen,
 * Halten und Zugpositionen. Beides teilt sich dieselbe Projektion.
 *
 * DATENSCHUTZ: Die Kacheln kommen von einem fremden Server, der dabei die
 * IP-Adresse der Betrachter sieht. Das ist der Preis für den Kartenhintergrund.
 * Wer das nicht will, setzt TILES.url auf null — dann rendert die Karte wie
 * vorher ohne Hintergrund und ohne externe Requests.
 */
//
// Aufgeteilt in v2.0: der Code liegt in map/; diese Datei reicht die
// bisherigen Exporte weiter, damit alle Importe gleich bleiben.

export { setMapTheme, levelName, levelWords, trainLabel, TRACKED_JID, sameTrain, lineKey, sameLine, sameDirection, nextOnLine, snapToLine, splitAtTrain, geoErrorText, formatMeters, walkText, legGeometryFromRun, journeyKm, geometryOf, walksOf, trackedStops, metresBetween } from './map/util.js';
export { RouteMap } from './map/routeMap.js';
