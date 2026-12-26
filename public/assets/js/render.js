/**
 * Darstellung der Ergebnisliste.
 *
 * Bewusst ohne Framework und ohne innerHTML mit Fremddaten: Stationsnamen und
 * Zugbezeichnungen kommen von externen APIs, deshalb wird alles über
 * textContent gesetzt.
 */
//
// Aufgeteilt in v2.0: der Code liegt in render/; diese Datei reicht die
// bisherigen Exporte weiter, damit alle Importe gleich bleiben.

export { renderTripPair, renderJourneyCard, renderResults } from './render/results.js';
export { exitSideBadge, platformLabel, gleisNr, gleisWort, isBus, platformText, isUBahn, stationsLine } from './render/platform.js';
export { wxSymbol, weatherPoints, legWeatherPoints } from './render/weather.js';
export { swissPart, sbbBeiTarifen, mitSbb, faresBody, britishPart, britishFareBody } from './render/fares.js';
export { taktAuffang } from './render/transfers.js';
export { sectorRange, travelDirection } from './render/sequence.js';
export { modeOf, journeyBar, kmLabel, WALK_PACES, setWalkPace, walkMeters, walkMinutes } from './render/walk.js';
export { dayShift } from './render/stops.js';
export { delayStats, delayChart, punctualitySwitch } from './render/punctuality.js';
export { renderJourneyLegs, renderNotices } from './render/legs.js';
