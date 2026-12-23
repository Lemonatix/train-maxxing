/**
 * Einstellungen, verfolgte Fahrt und Hinfahrt im localStorage; Abgleich der Einstellungen über sync.js.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { api } from '../api.js';
import { TRAIN_MODELS } from '../data/trains.js';
import { $, OUTBOUND_KEY, STORAGE_KEY, TRACK_KEY, live, state } from './state.js';
import { logbuch } from '../extras/logbuch.js';
import { rerankSoon } from './search.js';
import { currentTab, showTab } from './tabs.js';

// ======================================================================
// Persistenz
// ======================================================================

export function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    // 'time' und 'date' bewusst nicht wiederherstellen: beim Aufruf soll immer
    // der aktuelle Zeitpunkt stehen, nicht der von letzter Woche.
    for (const key of [
      'mode', 'from', 'to', 'via', 'via2', 'arrival', 'travelClass', 'ageGroup',
      'minChange', 'walkPace', 'discounts', 'products',
      'modelPrefs', 'routePrefs', 'speedWeight', 'liveTrains', 'liveProducts',
      'sort', 'nightValue',
    ]) {
      if (saved[key] !== undefined) state[key] = saved[key];
    }
    // Ein Standort von gestern ist nicht der von heute. Statt still von dort
    // zu suchen, bleibt das Feld leer - ein Tipp auf "◎ Standort" holt ihn neu.
    if (state.from?.here) state.from = null;
    if (state.to?.here) state.to = null;

    // "egal" (null) gibt es als Wert nicht mehr: dann der kürzestmögliche.
    if (state.minChange == null) state.minChange = 1;
  } catch {
    // Defekter oder gesperrter Storage darf das Tool nicht blockieren.
  }
}

// ======================================================================
// Abos und Lieblingszüge im Abgleich (sync.js)
// ======================================================================

/**
 * Wann Abos oder Lieblingszüge zuletzt von Hand geändert wurden. Beim
 * Abgleich gewinnt die neuere Fassung (mergePrefs in sync.js) - deshalb
 * zählt nur eine echte Änderung, nicht das Übernehmen vom anderen Gerät
 * und nicht ein geteilter Link mit ?abos=…, der nur für diese Suche gilt.
 */
export const PREFS_AT_KEY = 'train-maxxing:prefs-at';
export const prefsListeners = new Set();
export let prefsAdopting = false;

export function prefsChanged() {
  if (prefsAdopting) return;
  try { localStorage.setItem(PREFS_AT_KEY, new Date().toISOString()); } catch { /* dann ohne Zeit */ }
  for (const fn of prefsListeners) fn();
}

export function prefsSnapshot() {
  let at = null;
  try { at = localStorage.getItem(PREFS_AT_KEY); } catch { /* bleibt null */ }
  return { discounts: [...state.discounts], modelPrefs: { ...state.modelPrefs }, at };
}

/** Die Fassung vom anderen Gerät übernehmen - samt Häkchen und Reglern. */
export function adoptPrefs(p) {
  prefsAdopting = true;
  try {
    state.discounts = Array.isArray(p.discounts) ? [...p.discounts] : [];
    state.modelPrefs = p.modelPrefs && typeof p.modelPrefs === 'object' ? { ...p.modelPrefs } : {};
    try {
      if (p.at) localStorage.setItem(PREFS_AT_KEY, p.at);
    } catch { /* dann ohne Zeit */ }
    for (const cb of document.querySelectorAll('#abos input[type="checkbox"]')) {
      cb.checked = state.discounts.includes(cb.value);
    }
    // Die Regler gibt es erst, wenn der Nerd-Modus einmal offen war. Über
    // `input`, damit die Zahl daneben mitzieht; die Neubewertung bündelt
    // rerankSoon().
    for (const m of TRAIN_MODELS) {
      const regler = document.querySelector('#model-' + m.id);
      if (!regler) continue;
      regler.value = String(state.modelPrefs[m.id] ?? 0);
      regler.dispatchEvent(new Event('input', { bubbles: true }));
    }
    saveSettings();
    if (state.lastPayload) rerankSoon();
  } finally {
    prefsAdopting = false;
  }
}

export function saveSettings() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        // 'date' und 'time' fehlen mit Absicht: loadSettings() stellt sie
        // nicht wieder her, beim Aufruf soll immer der aktuelle Zeitpunkt
        // stehen. Sie zu schreiben legte nur eine tote Uhrzeit im Storage ab.
        mode: state.mode, from: state.from, to: state.to, via: state.via, via2: state.via2,
        arrival: state.arrival, travelClass: state.travelClass, ageGroup: state.ageGroup,
        minChange: state.minChange, walkPace: state.walkPace,
        discounts: state.discounts, products: state.products,
        modelPrefs: state.modelPrefs, routePrefs: state.routePrefs,
        speedWeight: state.speedWeight, liveTrains: state.liveTrains,
        liveProducts: state.liveProducts,
        sort: state.sort, nightValue: state.nightValue,
      })
    );
  } catch {
    // Privater Modus o.ae. - kein Grund abzubrechen.
  }
}

/** Hinfahrt merken bzw. vergessen. */
export function saveOutbound(entry) {
  try {
    if (!entry) localStorage.removeItem(OUTBOUND_KEY);
    else localStorage.setItem(OUTBOUND_KEY, JSON.stringify(entry));
  } catch {
    // Voller oder gesperrter Storage ist kein Grund abzubrechen.
  }
}

/** Gemerkte Hinfahrt beim Start zurückholen. */
export function loadOutbound() {
  try {
    const roh = localStorage.getItem(OUTBOUND_KEY);
    if (!roh) return;
    const e = JSON.parse(roh);
    if (e?.journey?.legs) state.outbound = e;
  } catch {
    // Defekter Eintrag: dann eben ohne.
  }
}

/** Sichert die verfolgte Verbindung, damit sie ein Neuladen übersteht. */
export function saveTracked(journey) {
  // Eine fremde, geteilte Fahrt überschreibt nicht die eigene. Sie kommt
  // beim Neuladen ohnehin wieder - über den Link in der Adresszeile.
  if (journey?.shared) return;
  try {
    if (!journey) localStorage.removeItem(TRACK_KEY);
    else localStorage.setItem(TRACK_KEY, JSON.stringify(journey));
  } catch {
    // Voller oder gesperrter Storage darf die Verfolgung nicht abbrechen.
  }
}

/**
 * Eine geteilte Fahrt öffnen, wenn die Adresse eine trägt.
 *
 * Der Link aus "Teilen" in der Live-Verfolgung sieht so aus: `?live=<id>`.
 * Die Verbindung liegt auf dem eigenen Server; die Echtzeit holt sich die
 * Verfolgung danach wie bei einer eigenen Fahrt.
 *
 * Der Link führt DIREKT IN DEN REISEN-TAB: nur dort steht die Verfolgung.
 * Wer ihn öffnete, sah sonst die leere Suche. Auch die Hinweise stehen
 * deshalb dort, an der Stelle des Live-Fensters. Steht schon ein anderer
 * Tab in der Adresse (Neuladen bei offener Karte), bleibt es bei dem.
 *
 * @returns {boolean} ob eine geteilte Fahrt angefragt war
 */
export function openSharedFahrt() {
  const id = new URLSearchParams(location.search).get('live');
  if (!id) return false;
  if (!location.hash) showTab('trips');
  const hinweis = document.createElement('p');
  hinweis.className = 'status';
  hinweis.id = 'live-hint';
  hinweis.setAttribute('role', 'status');
  hinweis.textContent = 'Geteilte Fahrt wird geladen …';
  // Neben die Liste, nicht hinein: die zeichnet tripsView jedes Mal neu.
  hinweis.classList.toggle('is-elsewhere', currentTab !== 'trips');
  $('#live-panel').before(hinweis);
  api.shared(id)
    .then((res) => {
      const journey = { ...res.journey, shared: true };
      // Längst angekommen: die Verfolgung würde sich sofort selbst beenden,
      // und man sähe gar nichts. Dann lieber sagen, was los ist.
      const an = Date.parse(journey.arrivalReal || journey.arrival || '');
      if (Number.isFinite(an) && Date.now() > an + 15 * 60_000) {
        hinweis.textContent = 'Die geteilte Fahrt ist schon angekommen — Ankunft '
          + new Date(an).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' }) + '.';
        restoreTracked();
        return;
      }
      hinweis.remove();
      live.start(journey);
    })
    .catch((err) => {
      hinweis.classList.add('status--error');
      hinweis.textContent = `Die geteilte Fahrt lässt sich nicht öffnen: ${err.message}`;
      restoreTracked();
    });
  return true;
}

/**
 * Stellt eine laufende Verfolgung wieder her.
 *
 * Nur, solange die Fahrt noch läuft - eine gestern verfolgte Verbindung
 * wieder aufzumachen wäre Unsinn. Die Echtzeitlage wird ohnehin sofort
 * neu geladen, gespeichert ist nur das Gerüst der Verbindung.
 */
export function restoreTracked() {
  let journey = null;
  try {
    const raw = localStorage.getItem(TRACK_KEY);
    if (raw) journey = JSON.parse(raw);
  } catch {
    return;
  }
  if (!journey?.legs?.length) return;

  // Die späteste bekannte Ankunft - die Verfolgung schreibt die erwartete
  // mit, siehe refresh() in live.js.
  const arrived = Math.max(Date.parse(journey.arrival || '') || 0, Date.parse(journey.arrivalReal || '') || 0);
  if (arrived > 0 && Date.now() > arrived + 15 * 60_000) {
    // Verfolgt und inzwischen angekommen: für den Rückblick festhalten.
    logbuch.note(journey);
    saveTracked(null);
    return;
  }
  live.start(journey);
}
