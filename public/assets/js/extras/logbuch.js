/**
 * DAS LOGBUCH: gefahrene Reisen, schlank und auf Dauer - die Grundlage für
 * Rückblick und Sammlung (rueckblick.js).
 *
 * Gemerkte Reisen verschwinden eine Woche nach der Ankunft. Hier bleibt von
 * ihnen, was der Rückblick braucht: Strecke, Länge, Zeiten, Züge. Zwei Wege
 * hinein: eine bis zur Ankunft verfolgte Fahrt, und eine gemerkte Reise,
 * die vorbei ist. Wer eine Reise gemerkt hat, aber nicht gefahren ist, nimmt
 * sie im Rückblick wieder heraus - das bleibt dann so.
 *
 * Nur auf dem Gerät, und verschlüsselt im Abgleich (sync.js).
 */
import { arrivalOf, isPast, trips, tripKey } from '../trips.js';
import { geometryOf, journeyKm, trainLabel } from '../map.js';
import { modelOf } from '../data/trains.js';
import { duenner, kodiere } from './strecke.js';

const KEY = 'train-maxxing:logbuch';
/** Bei rund 600 Byte je Reise ein gutes Drittel Megabyte. */
const MAX = 600;
const listeners = new Set();

/** Land nach den ersten zwei Ziffern der Bahnhofsnummer (UIC). */
const UIC = {
  80: 'Deutschland', 81: 'Österreich', 85: 'Schweiz', 87: 'Frankreich', 83: 'Italien', 84: 'Niederlande', 88: 'Belgien',
  82: 'Luxemburg', 86: 'Dänemark', 54: 'Tschechien', 51: 'Polen', 56: 'Slowakei', 55: 'Ungarn', 79: 'Slowenien', 78: 'Kroatien',
  70: 'Großbritannien', 74: 'Schweden', 76: 'Norwegen', 71: 'Spanien', 53: 'Rumänien', 72: 'Serbien',
};
export function landVon(halt) {
  const id = String(halt?.id || '');
  if (/^de:/i.test(id)) return 'Deutschland';
  const m = /(?:^|L=0*|^0+)(\d{7})(?:@|$)/.exec(id);
  return m ? UIC[m[1].slice(0, 2)] || null : null;
}

/** Eine Reise als Eintrag. null, wenn sie so nicht gefahren wurde. */
export function eintragVon(journey, quelle = 'v') {
  const zuege = (journey?.legs || []).filter((l) => l.mode === 'train');
  if (!zuege.length || zuege.some((l) => l.cancelled)) return null;
  const [a, b] = [zuege[0], zuege[zuege.length - 1]];
  const [ab, an] = [Date.parse(a.departure || ''), Date.parse(b.arrival || '')];
  if (!Number.isFinite(ab) || !Number.isFinite(an)) return null;
  const echtAb = Date.parse(a.departureReal || '') || ab;
  const echtAn = Date.parse(b.arrivalReal || journey.arrivalReal || '') || an;
  const laender = new Set();
  for (const l of zuege) for (const h of [l.from, ...(l.stops || []), l.to]) { const x = landVon(h); if (x) laender.add(x); }
  const punkte = geometryOf(journey).flat().filter((p) => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]));
  return {
    k: tripKey(journey), q: quelle, at: new Date().toISOString(),
    ab: new Date(ab).toISOString(), an: new Date(echtAn).toISOString(),
    von: a.from?.name || '?', nach: b.to?.name || '?',
    km: Math.round(journeyKm(journey)?.km || 0), min: Math.max(0, Math.round((echtAn - echtAb) / 60_000)),
    spaet: Math.max(0, Math.floor(echtAn / 60_000) - Math.floor(an / 60_000)),
    l: [...laender],
    z: zuege.map((l) => ({ n: trainLabel(l), ...(modelOf(l).model ? { m: modelOf(l).model.id } : {}) })),
    p: punkte.length > 1 ? kodiere(duenner(punkte, 40)) : '',
  };
}

/** Rückwärts zu kodiere() in strecke.js. */
export function dekodiere(s) {
  const out = [];
  let i = 0;
  const jetzt = [0, 0];
  while (i < s.length) {
    for (const k of [0, 1]) {
      let [n, shift, b] = [0, 0, 0];
      do { b = s.charCodeAt(i++) - 63; n |= (b & 31) << shift; shift += 5; } while (b >= 32);
      jetzt[k] += n & 1 ? ~(n >> 1) : n >> 1;
    }
    out.push([jetzt[0] / 1e5, jetzt[1] / 1e5]);
  }
  return out;
}

const ueberlappt = (x, y) => Date.parse(x.ab) < Date.parse(y.an) && Date.parse(y.ab) < Date.parse(x.an);

/**
 * Einen Eintrag einsortieren. Man sitzt nur in einem Zug: überschneiden sich
 * zwei Reisen, gilt die verfolgte vor der bloß gemerkten, sonst die, die
 * schon dasteht.
 *
 * @returns {?Array} die neue Liste, oder null, wenn sich nichts ändert
 */
export function einsortiert(liste, neu) {
  const alt = liste.find((x) => x.k === neu.k);
  if (alt) return alt.q === 'g' && neu.q === 'v' ? liste.map((x) => (x === alt ? neu : x)) : null;
  const im = liste.filter((x) => ueberlappt(x, neu));
  if (im.some((x) => x.q === 'v' || neu.q !== 'v')) return null;
  return [...liste.filter((x) => !im.includes(x)), neu].sort((x, y) => Date.parse(x.ab) - Date.parse(y.ab)).slice(-MAX);
}

function lies() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return { items: Array.isArray(v?.items) ? v.items : [], removed: v?.removed && typeof v.removed === 'object' ? v.removed : {} };
  } catch { return { items: [], removed: {} }; }
}
function schreib(st) {
  try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { return; }
  for (const fn of listeners) fn();
}

export function mergeLogbuch(a, b) {
  const removed = { ...(a?.removed || {}), ...(b?.removed || {}) };
  let items = [];
  // Feste Reihenfolge, damit zwei Geräte zum selben Ergebnis kommen.
  const alle = [...(a?.items || []), ...(b?.items || [])].filter((x) => x?.k && !removed[x.k])
    .sort((x, y) => (x.q === y.q ? 0 : x.q === 'v' ? -1 : 1) || String(x.at).localeCompare(String(y.at)) || String(x.k).localeCompare(String(y.k)));
  for (const x of alle) items = einsortiert(items, x) || items;
  return { items, removed };
}
export const logbuchSignature = (st) => JSON.stringify([(st?.items || []).map((x) => `${x.k}${x.q}`).sort(), Object.keys(st?.removed || {}).sort()]);

export const logbuch = {
  all: () => lies().items,
  note(journey, quelle = 'v') {
    if (!journey || journey.shared) return;
    const st = lies();
    if (st.removed[tripKey(journey)]) return;
    const e = eintragVon(journey, quelle);
    const items = e && einsortiert(st.items, e);
    if (items) schreib({ ...st, items });
  },
  remove(k) {
    const st = lies();
    schreib({ items: st.items.filter((x) => x.k !== k), removed: { ...st.removed, [k]: new Date().toISOString() } });
  },
  /** Vergangene gemerkte Reisen übernehmen, bevor sie nach einer Woche verschwinden. */
  sammle(now = Date.now()) {
    const da = new Set(lies().items.map((x) => x.k));
    for (const t of trips.all()) if (!da.has(t.key) && isPast(t, now) && arrivalOf(t) > 0) this.note(t.journey, 'g');
  },
  snapshot: lies,
  adopt: (st) => schreib({ items: st.items || [], removed: st.removed || {} }),
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
