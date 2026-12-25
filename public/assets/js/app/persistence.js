/**
 * Einstellungen, verfolgte Fahrt und Hinfahrt im localStorage; Abgleich der Einstellungen über sync.js.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { api } from '../api.js';
import { TRAIN_MODELS } from '../data/trains.js';
import { displayCurrency, setDisplayCurrency } from '../scoring.js';
import { notifyLead, setLead } from '../settings.js';
import { $, OUTBOUND_KEY, STORAGE_KEY, live, state } from './state.js';
import { TRACK_GRACE_MS, ankunftVon, tracked } from '../tracked.js';
import { logbuch } from '../extras/logbuch.js';
import { applyProfileToForm, rerankSoon } from './search.js';
import { formSummary } from './form.js';
import { applyMode } from './controls.js';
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
  } finally {
    mehrLaden();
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
  return { discounts: [...state.discounts], modelPrefs: { ...state.modelPrefs }, at, mehr: { ...mehr } };
}

/**
 * WAS SONST NOCH AUF ALLEN GERÄTEN GLEICH SEIN SOLL. Jeder Wert trägt seine
 * eigene Zeit: Wer am Handy die Währung und am Laptop die Klasse ändert,
 * behält beides.
 *
 * Nicht dabei, weil es zum Gerät gehört: Hell/Dunkel, Sortierung, der Filter
 * der Live-Karte und Start und Ziel. Preisalarme auch nicht - die Mitteilung
 * geht an das Gerät, auf dem sie eingeschaltet wurden.
 *
 * Schlüssel -> [Voreinstellung, lesen, schreiben]
 */
const ausState = (k, sonst) => [sonst, () => state[k], (v) => { state[k] = v; }];
const MEHR = {
  mode: ausState('mode', 'normal'),
  travelClass: ausState('travelClass', 2),
  ageGroup: ausState('ageGroup', ''),
  minChange: ausState('minChange', 1),
  walkPace: ausState('walkPace', 'normal'),
  products: ausState('products', []),
  routePrefs: ausState('routePrefs', {}),
  speedWeight: ausState('speedWeight', 0),
  nightValue: ausState('nightValue', 0),
  currency: ['EUR', displayCurrency, setDisplayCurrency],
  notifyLead: [null, notifyLead, setLead],
};
const MEHR_KEY = 'train-maxxing:prefs-mehr';
/** Schlüssel -> {v, at}: was je eingestellt wurde, und wann. */
let mehr = {};
/** Der zuletzt gesehene Stand je Schlüssel, als Text zum Vergleichen. */
const zuletzt = {};
const alsText = (k) => JSON.stringify(MEHR[k][1]() ?? null);

function mehrSpeichern() {
  try { localStorage.setItem(MEHR_KEY, JSON.stringify(mehr)); } catch { /* privat */ }
}

function mehrLaden() {
  try {
    const v = JSON.parse(localStorage.getItem(MEHR_KEY) || 'null');
    if (v && typeof v === 'object' && !Array.isArray(v)) mehr = v;
  } catch { /* dann von vorn */ }
  for (const k of Object.keys(MEHR)) {
    // Eingestellt, bevor es den Abgleich dafür gab: gilt, bis jemand etwas ändert.
    if (!mehr[k] && alsText(k) !== JSON.stringify(MEHR[k][0])) mehr[k] = { v: MEHR[k][1](), at: '' };
  }
  mehrMerken();
}

/** Den jetzigen Stand als "schon bekannt" nehmen - beim Start, auch nach einem geteilten Link: der gilt nur für diese Suche. */
export function mehrMerken() {
  for (const k of Object.keys(MEHR)) zuletzt[k] = alsText(k);
}

/** Hat jemand etwas davon geändert? Dann Zeit festhalten und abgleichen. */
export function mehrPruefen() {
  if (prefsAdopting) return;
  let neu = false;
  for (const k of Object.keys(MEHR)) {
    const t = alsText(k);
    if (t === zuletzt[k]) continue;
    zuletzt[k] = t;
    mehr = { ...mehr, [k]: { v: JSON.parse(t), at: new Date().toISOString() } };
    neu = true;
  }
  if (!neu) return;
  mehrSpeichern();
  for (const fn of prefsListeners) fn();
}

/** Die Werte vom anderen Gerät übernehmen. @returns {boolean} ob sich hier etwas geändert hat */
function mehrUebernehmen(p) {
  if (!p || typeof p !== 'object') return false;
  let neu = false;
  for (const [k, e] of Object.entries(p)) {
    if (!e || !('v' in e)) continue;
    const vorher = mehr[k];
    mehr = { ...mehr, [k]: e };
    const def = MEHR[k];
    // Ein Schlüssel, den erst eine neuere Fassung kennt, wird nur weitergereicht.
    if (!def || JSON.stringify(vorher?.v) === JSON.stringify(e.v)) continue;
    const passt = def[0] === null || e.v === null ? typeof e.v === 'object' : typeof e.v === typeof def[0] && Array.isArray(e.v) === Array.isArray(def[0]);
    if (!passt || JSON.stringify(e.v) === alsText(k)) continue;
    def[2](JSON.parse(JSON.stringify(e.v)));
    zuletzt[k] = alsText(k);
    neu = true;
  }
  mehrSpeichern();
  return neu;
}

/** Alles, was die übernommenen Werte zeigt, auf den neuen Stand bringen. */
function mehrZeigen() {
  applyMode();
  applyProfileToForm();
  for (const cb of document.querySelectorAll('#products input')) cb.checked = !state.products.length || state.products.includes(cb.value);
  const setze = (regler, wert) => {
    if (!regler || Number(regler.value) === Number(wert)) return;
    regler.value = String(wert);
    regler.dispatchEvent(new Event('input', { bubbles: true }));
  };
  for (const r of document.querySelectorAll('input[type="range"][id^="route-"]')) setze(r, state.routePrefs[r.id.slice(6)] ?? 0);
  setze($('#speed-weight'), state.speedWeight);
  setze($('#night-value'), state.nightValue);
  formSummary();
  document.dispatchEvent(new CustomEvent('train-maxxing:currency'));
  document.dispatchEvent(new CustomEvent('train-maxxing:prefs-neu'));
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
    if (mehrUebernehmen(p.mehr)) mehrZeigen();
    saveSettings();
    if (state.lastPayload) rerankSoon();
  } finally {
    prefsAdopting = false;
  }
}

export function saveSettings() {
  mehrPruefen();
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
export function saveTracked(journey, opts) {
  // Eine fremde, geteilte Fahrt überschreibt nicht die eigene. Sie kommt
  // beim Neuladen ohnehin wieder - über den Link in der Adresszeile.
  if (journey?.shared) return;
  if (journey) tracked.save(journey);
  else tracked.clear(opts);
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
  const journey = tracked.journey();
  if (!journey?.legs?.length) return;

  // Die späteste bekannte Ankunft - die Verfolgung schreibt die erwartete
  // mit, siehe refresh() in live.js.
  const arrived = ankunftVon(journey);
  if (arrived > 0 && Date.now() > arrived + TRACK_GRACE_MS) {
    // Verfolgt und inzwischen angekommen: für den Rückblick festhalten.
    logbuch.note(journey);
    // Nur nach dem letzten Stand dieses Geräts vorbei: ein anderes weiß es
    // vielleicht besser, siehe tracked.js.
    saveTracked(null, { nurHier: true });
    return;
  }
  live.start(journey);
}
