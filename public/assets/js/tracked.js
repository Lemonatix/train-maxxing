/**
 * DIE VERFOLGTE FAHRT, für den Abgleich zwischen den eigenen Geräten.
 *
 * Wer am Handy "Verfolgen" drückt, hat die Fahrt auch am Laptop, und wer sie
 * dort beendet, beendet sie überall. Verfolgt wird immer nur eine: die
 * zuletzt gestartete gilt.
 *
 * Abgeglichen wird, WELCHE Fahrt es ist, nicht ihr Live-Stand: die Echtzeit
 * holt sich jedes Gerät selbst. Nur die erwartete Ankunft geht mit. Sonst
 * hielte ein Gerät, das lange zu war, einen verspäteten Zug für angekommen.
 *
 * Das GPS ("Mitfahren") und die Benachrichtigungen bleiben Sache des
 * einzelnen Geräts. Eine fremde, geteilte Fahrt wird nie abgeglichen.
 */
import { slimJourney, tripKey } from './trips.js';

/** Die Verbindung selbst, mit Streckenverlauf. */
export const TRACK_KEY = 'train-maxxing:tracked';
/** {active: {k, at, an, stand} | null, stopped: {key: Zeitpunkt}} */
const META_KEY = 'train-maxxing:tracked-meta';
/** So lange nach der erwarteten Ankunft gilt eine Fahrt noch als laufend. */
export const TRACK_GRACE_MS = 15 * 60_000;
const STOPPED_KEEP_MS = 3 * 86400_000;
/** Erst ab so viel Unterschied geht eine neue Ankunft an die anderen Geräte. */
const AN_SCHRITT_MS = 5 * 60_000;

const listeners = new Set();
let ziel = null;

const ms = (t) => Date.parse(t || '') || 0;
/** Die späteste bekannte Ankunft, in ms. */
export const ankunftVon = (j) => Math.max(ms(j?.arrival), ms(j?.arrivalReal));

function lies(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
function schreib(key, wert) {
  try {
    if (wert == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(wert));
  } catch { /* Voller oder gesperrter Speicher darf die Verfolgung nicht abbrechen. */ }
}
function meta() {
  const m = lies(META_KEY);
  return { active: m?.active?.k ? m.active : null, stopped: m?.stopped && typeof m.stopped === 'object' ? m.stopped : {} };
}
const melde = () => { for (const fn of listeners) fn(); };

/** Zwei Stände zusammenführen. Beide Richtungen ergeben dasselbe. */
export function mergeTracked(a, b, now = Date.now()) {
  const stopped = {};
  for (const [k, t] of [...Object.entries(a?.stopped || {}), ...Object.entries(b?.stopped || {})]) {
    if (ms(t) + STOPPED_KEEP_MS > now && (!stopped[k] || ms(t) > ms(stopped[k]))) stopped[k] = t;
  }
  const active = [a?.active, b?.active]
    .filter((x) => x?.k && x.journey?.legs?.length && x.an + TRACK_GRACE_MS > now)
    .filter((x) => !stopped[x.k] || ms(x.at) > ms(stopped[x.k]))
    .sort((x, y) => ms(y.at) - ms(x.at) || ms(y.stand) - ms(x.stand) || (x.k < y.k ? -1 : 1))[0] || null;
  return { active, stopped };
}

export const trackedSignature = (st) => JSON.stringify([
  st?.active ? [st.active.k, st.active.at, st.active.an] : null, Object.entries(st?.stopped || {}).map(([k, t]) => `${k}@${t}`).sort(),
]);

export const tracked = {
  /** Die gespeicherte Verbindung, zum Wiederherstellen nach dem Neuladen. */
  journey: () => lies(TRACK_KEY),

  /**
   * Die laufende Fahrt festhalten. Wird bei jeder neuen Echtzeit gerufen;
   * an die anderen Geräte geht nur, was sich wirklich geändert hat.
   */
  save(journey, now = Date.now()) {
    schreib(TRACK_KEY, journey);
    const m = meta();
    const k = tripKey(journey);
    const an = ankunftVon(journey);
    const jetzt = new Date(now).toISOString();
    if (m.active?.k !== k) m.active = { k, at: jetzt, an, stand: jetzt };
    else if (Math.abs(an - m.active.an) >= AN_SCHRITT_MS) m.active = { ...m.active, an, stand: jetzt };
    else return;
    schreib(META_KEY, m);
    melde();
  },

  /**
   * Nicht mehr verfolgen.
   *
   * @param {{nurHier?: boolean}} [opts] nurHier: dieses Gerät hält die Fahrt
   *   nur nach Fahrplan für vorbei - ein anderes, das die Verspätung kennt,
   *   verfolgt sie weiter.
   */
  clear({ nurHier = false } = {}, now = Date.now()) {
    schreib(TRACK_KEY, null);
    const m = meta();
    if (!m.active) return;
    if (!nurHier) m.stopped = { ...m.stopped, [m.active.k]: new Date(now).toISOString() };
    m.active = null;
    schreib(META_KEY, m);
    if (!nurHier) melde();
  },

  snapshot() {
    const m = meta();
    const j = m.active && lies(TRACK_KEY);
    if (!j?.legs?.length) return { active: null, stopped: m.stopped };
    // Der Streckenverlauf geht mit: es ist nur eine Fahrt, und der Begleiter
    // braucht ihn.
    const journey = slimJourney(j);
    journey.legs.forEach((l, i) => { if (j.legs[i].geometry?.length) l.geometry = j.legs[i].geometry; });
    return { active: { ...m.active, journey }, stopped: m.stopped };
  },

  /** Den zusammengeführten Stand übernehmen und die Verfolgung umstellen. */
  adopt(st) {
    const vorher = meta().active?.k || null;
    const { journey, ...active } = st.active || {};
    schreib(META_KEY, { active: st.active ? active : null, stopped: st.stopped || {} });
    if (st.active) {
      const da = vorher === active.k ? lies(TRACK_KEY) : null;
      const j = da?.legs?.length ? da : journey;
      if (active.an > ankunftVon(j)) j.arrivalReal = new Date(active.an).toISOString();
      schreib(TRACK_KEY, j);
      if (!da) ziel?.start(j);
    } else {
      schreib(TRACK_KEY, null);
      if (vorher) ziel?.stop();
    }
  },

  /** Wer die Verfolgung startet und beendet (app.js). */
  useTracker(t) { ziel = t; },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
