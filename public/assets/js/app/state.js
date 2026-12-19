/**
 * Gemeinsamer Zustand der Startseite: Einstellungen und Suchergebnis (state), Speicherschlüssel, die große Karte und die Live-Verfolgung.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */


// v2: Zugnummern-Regeln wurden durch Modellbewertungen ersetzt.
export const STORAGE_KEY = 'train-maxxing:v2';
export const THEME_KEY = 'train-maxxing:theme';
/**
 * Die verfolgte Verbindung liegt getrennt von den Einstellungen.
 *
 * Sie ist kurzlebig und groß - sie gehört nicht in denselben Eintrag wie
 * Abos und Reglerstellungen, die bei jeder Änderung neu geschrieben werden.
 */
export const TRACK_KEY = 'train-maxxing:tracked';

/**
 * Die gewählte Hinfahrt, getrennt von den Einstellungen abgelegt.
 *
 * Wie die verfolgte Fahrt: gross und kurzlebig, gehört nicht in denselben
 * Eintrag wie Abos und Reglerstellungen. Überlebt ein Neuladen, damit der
 * Reiter „Hin & zurück" nach einem Versehen nicht leer dasteht.
 */
export const OUTBOUND_KEY = 'train-maxxing:outbound';

/**
 * Seitengröße der Ergebnisliste.
 *
 * HAFAS deckelt eine Suchanfrage bei rund sechs Treffern - "einfach mehr
 * anfragen" gibt es nicht. Spätere Abfahrten kommen über den Blätter-
 * Kontext der vorigen Antwort. Deshalb: sechs zeigen, und wer mehr will,
 * löst damit die nächste Seite aus.
 */
export const PAGE_SIZE = 6;

export const state = {
  mode: 'normal',
  from: null,
  to: null,
  via: null,
  via2: null,
  date: todayISO(),
  time: nowHHMM(),
  arrival: false,
  travelClass: 2,
  // Altersgruppe für die DB-Preise; '' = erwachsen (27-64).
  ageGroup: '',
  // Kürzestmöglicher Umstieg als Standard. Unter einer Minute gibt es keinen
  // Umstieg, deshalb ist 1 die Untergrenze.
  minChange: 1,
  walkPace: 'normal',
  discounts: [],
  products: [],        // leer = alle erlaubt
  // Nerd-Parameter
  modelPrefs: {},      // Modell-ID  -> Bonus (-5 … +5)
  routePrefs: {},      // Strecken-ID -> Bonus (-5 … +5)
  speedWeight: 0,      // Gewicht für unbenannte Strecken (0 … 5)
  // Was die durch einen Nachtzug gesparte Hotelnacht wert ist, in Euro.
  // 0 = zählt nicht. Wirkt nur auf die Reihenfolge, nie auf den Preis, der
  // angezeigt wird.
  nightValue: 0,
  liveTrains: true,    // Zugpositionen auf der Karte
  // Welche Verkehrsmittel auf der Karte erscheinen. Leer = alle. Bewusst
  // getrennt von state.products: auf der Karte will man oft nur den
  // Fernverkehr sehen, ohne die Verbindungssuche einzuschränken.
  liveProducts: [],
  // Sortierung der Trefferliste. Chronologisch nach Abfahrt ist die
  // Voreinstellung, weil das die Reihenfolge ist, in der die Züge fahren -
  // man sucht sich die Abfahrt aus, die zeitlich passt, und vergleicht erst
  // dann. Die Empfehlung mischt Preis und Dauer zu einer Punktzahl; als
  // Voreinstellung verbirgt sie, wonach eigentlich sortiert wurde.
  sort: 'departure',
  // Die gewählte Hinfahrt, sobald jemand „Rückfahrt" angetippt hat. Sie
  // überlebt die neue Suche in der Gegenrichtung - sonst wäre sie aus dem
  // Blick, genau wenn man beide vergleichen will.
  outbound: null,
  // Welcher Reiter über der Trefferliste offen ist: 'return' = die Liste
  // der Rückfahrten, 'both' = Hin- und Rückfahrt zusammen.
  tripTab: 'return',
  // Laufzeit
  lastPayload: null,
  ranked: [],
  visible: PAGE_SIZE,  // wie viele Karten die Liste gerade zeigt
  scrollCtx: null,       // Blätter-Kontext für spätere Abfahrten
  scrollBackCtx: null,   // derselbe rückwärts, für frühere Abfahrten
  loadingMore: false,
  loadingEarlier: false,
  selectedIndex: 0,
  productCatalogue: [], // vom Backend geladen: [{id, label, hint}]
  // Welcher Zuglauf gerade unter der Karte offen ist. Steht in der
  // Teilen-URL, damit sich nicht nur eine Suche, sondern auch ein
  // einzelner Zug verschicken lässt.
  trainJid: null,
  // Kommt die Suche aus "Reisen → Neu suchen": diese Verbindung danach wählen.
  pendingTrip: null,
};

export const $ = (sel) => document.querySelector(sel);
export let map = null;
export let live = null;
// Gesetzt beim Start (app.js). Ein Setter, weil ein importiertes `let` nur
// im eigenen Modul beschrieben werden darf.
export function setMap(m) { map = m; }
export function setLive(l) { live = l; }

// ======================================================================
// Hilfsfunktionen
// ======================================================================

export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Aktuelle Uhrzeit als HH:MM. */
export function nowHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
