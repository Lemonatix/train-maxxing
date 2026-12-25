/**
 * Die Live-Karte: Zugpositionen holen, regelmäßig auffrischen, Hinweis darunter.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { api } from '../api.js';
import { LiveTracker } from '../live.js';
import { $, live, map, state } from './state.js';
import { nextStopDelay } from './search.js';
import { currentTab, showTab } from './tabs.js';
import { initWorks } from '../works.js';
import { initStoerungen } from '../mvgTicker.js';

// ======================================================================
// Live-Züge
// ======================================================================

export let liveTimer = null;
export let liveAbort = null;

/**
 * Holt die Züge im aktuellen Kartenausschnitt. Gedrosselt, damit Ziehen und
 * Zoomen nicht bei jedem Frame eine Anfrage auslöst.
 */
export function scheduleLiveTrains() {
  if (!state.liveTrains) {
    map.setLiveTrains([]);
    return;
  }
  clearTimeout(liveTimer);
  liveTimer = setTimeout(fetchLiveTrains, 600);
}

/** Die Züge alle 30 s neu holen, solange die Live-Karte offen ist - so lange hält auch der Server sie. */
export const LIVE_REFRESH_MS = 30_000;
export let liveRefresh = null;

/**
 * Die Live-Karte wurde geöffnet.
 *
 * Die Züge laden SOFORT, ohne vorher zu suchen. Früher erschienen sie erst
 * nach der ersten Suche - die Karte hing unter der Suchmaske, und ohne
 * Route gab es keinen Grund, Positionen zu holen. Im eigenen Tab ist das
 * anders: wer ihn öffnet, will sehen, was fährt.
 *
 * Der Überblick beim ersten Öffnen ist dafür zu groß (der Server liefert
 * höchstens 6 × 10 Grad, siehe handleLiveTrains). Ohne Route wird deshalb
 * so weit hineingezoomt, dass er passt.
 */
export function openLiveMap() {
  if (karte !== 'zuege') {
    map?.setActive(false);
    stopLiveRefresh();
    andere[karte].zeige();
    return;
  }
  map?.setActive(true);
  if (state.ranked.length === 0 && !live?.journey) {
    for (let i = 0; i < 6; i++) {
      const [s, w, n, e] = map.bounds();
      if (n - s <= 6 && e - w <= 10) break;
      map.zoom += 0.5;
    }
    map.render();
  }
  fetchLiveTrains();
  stopLiveRefresh();
  liveRefresh = setInterval(() => {
    if (document.visibilityState === 'visible') fetchLiveTrains();
  }, LIVE_REFRESH_MS);
}

/**
 * Zur Live-Karte springen, von einem Knopf weiter unten auf der Seite aus.
 * Ohne Hochscrollen stünde man mitten in der Karte oder darunter.
 */
export function showLiveMap() {
  waehleKarte('zuege');
  showTab('map');
  $('.tabs')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

/** Der Reiter wird verlassen: alles darin ruht. */
export function closeLiveMap() {
  map?.setActive(false);
  andere?.[karte]?.verberge();
  stopLiveRefresh();
}

/** Was der Reiter zeigt: 'zuege', 'bau' oder 'stoer'. */
let karte = 'zuege';
/** Baustellen und Störungen, je mit zeige() und verberge(). */
let andere = null;

function waehleKarte(welche) {
  if (karte === welche || !andere) return;
  andere[karte]?.verberge();
  karte = welche;
  for (const b of document.querySelectorAll('.kartenwahl button')) b.setAttribute('aria-pressed', String(b.dataset.karte === karte));
  // Das Übrige der Zugkarte (Filter, Zugsuche, Karte) blendet das Stylesheet aus.
  $('.map-wrap').classList.toggle('ohne-zuege', karte !== 'zuege');
  if (currentTab === 'map') openLiveMap();
}

/** Der Umschalter "Züge | Baustellen | Störungen" über der Karte. */
export function setupKartenwahl() {
  andere = { bau: initWorks($('#works')), stoer: initStoerungen($('#stoerungen')) };
  for (const b of document.querySelectorAll('.kartenwahl button')) b.addEventListener('click', () => waehleKarte(b.dataset.karte));
}

export function stopLiveRefresh() {
  clearInterval(liveRefresh);
  liveRefresh = null;
}

export async function fetchLiveTrains() {
  // Bei offener Live-Karte immer, auch ohne Suche. Bei verborgener Karte nur
  // noch, wenn eine Fahrt verfolgt wird: dann braucht die Live-Verfolgung
  // die gemeldete Position des eigenen Zuges. Sonst würde für eine Karte
  // geladen, die niemand sieht.
  if (!state.liveTrains) return;
  if ((currentTab !== 'map' || karte !== 'zuege') && !live?.journey) return;

  if (liveAbort) liveAbort.abort();
  liveAbort = new AbortController();

  try {
    const res = await api.liveTrains(map.bounds(), state.liveProducts, { signal: liveAbort.signal });
    map.setLiveTrains(res.trains || []);
    const box = $('#live-note');
    if (box) box.textContent = liveNote(res);
    britishDelays(res.trains || [], liveAbort.signal);
  } catch (err) {
    if (err.name !== 'AbortError') map.setLiveTrains([]);
  }
}

/**
 * BRITISCHE ZÜGE FARBIG, OHNE ANTIPPEN. Die Positionen kommen von HAFAS,
 * das in Großbritannien keine Echtzeit hat - die Punkte standen grau da und
 * wurden erst grün, wenn man einen antippte (dann fragt der Zuglauf
 * National Rail). Jetzt fragt die Karte für die Züge im Ausschnitt selbst
 * nach, höchstens BRIT_MAX auf einmal und jeden Zug höchstens alle fünf
 * Minuten; die Verspätung am nächsten Halt färbt den Punkt (setTrainDelay).
 */
export const BRIT_MAX = 12;
export const britGefragt = new Map();
export async function britishDelays(trains, signal) {
  const jetzt = Date.now();
  const inGb = (t) => t.lat > 49.8 && t.lat < 61 && t.lon > -8.7 && t.lon < 1.9;
  const offen = trains.filter((t) => t.jid && t.delay == null && inGb(t)
    && !(jetzt - (britGefragt.get(t.jid) || 0) < 300_000)).slice(0, BRIT_MAX);
  for (const t of offen) britGefragt.set(t.jid, jetzt);
  // Zu dritt nebeneinander - die Karte soll nicht auf zwölf Antworten warten.
  const reihe = [...offen];
  const arbeiter = async () => {
    while (reihe.length && !signal.aborted) {
      const t = reihe.shift();
      try {
        const res = await api.trainDetails(t.jid, { signal });
        // Wie beim Antippen (showTrainDetails): National Rail trägt die
        // Ist-Zeiten nach - HAFAS hat dort nur den Fahrplan.
        if (res?.train && !res.train.hasRealtime) await LiveTracker.addGreatBritain({}, res);
        if (!res?.train?.hasRealtime) continue;
        const d = nextStopDelay(res.train.stops);
        if (d != null) map?.setTrainDelay(t.jid, d);
      } catch { /* bleibt grau */ }
    }
  };
  await Promise.all([arbeiter(), arbeiter(), arbeiter()]);
}

/**
 * Die Zeile unter der Karte: was gerade im Ausschnitt fährt.
 *
 * Gezählt wird nur, was im Ausschnitt LIEGT - siehe handleLiveTrains. Mit
 * Filter heißt es "dieser Auswahl", damit "0 Züge" im Allgäu mit "nur ICE"
 * nicht nach einer Störung aussieht.
 */
export function liveNote(res) {
  if (res.note) return res.note;
  const live = res.counts?.live ?? (res.trains || []).length;
  const plan = res.counts?.plan ?? 0;
  const auswahl = state.liveProducts.length > 0 ? ' dieser Auswahl' : '';
  const teile = [];
  if (live > 0) teile.push(`${live} ${live === 1 ? 'Zug' : 'Züge'}${auswahl} gerade im Ausschnitt`);
  if (plan > 0) teile.push(`${plan} U-Bahnen/Trams nach Fahrplan`);
  if (teile.length === 0) teile.push(`Gerade kein Zug${auswahl} im Ausschnitt`);
  if (res.planNote) teile.push(res.planNote);
  return teile.join(' · ');
}
