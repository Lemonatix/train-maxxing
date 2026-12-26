/**
 * Die Umstiegstage: wie spät der Zubringer an den letzten 14 Tagen AM
 * UMSTIEGSBAHNHOF ankam - daraus wird "Umstieg hätte an 13 von 14 Tagen
 * gereicht" (missChance in prefetch.js).
 *
 * ERST BEIM ÖFFNEN. Früher kamen sie mit jeder Suche, für alle Treffer:
 * bis zu 108 Dateien aus dem Archiv, zwölf von sechzehn Sekunden. Angesehen
 * wird davon eine Verbindung oder zwei. Bis sie da sind, rechnet die Karte
 * mit der Verspätung am Ziel des Zuges.
 */

import { api } from './api.js';

/** "ICE 618|8000013" am heutigen Tag -> Promise mit den Tagen; ein Fehlschlag wird vergessen. */
const geholt = new Map();
/** Dasselbe, sobald es da ist - beim Neuzeichnen steht der Wert sofort. */
const da = new Map();

const heute = () => new Date().toDateString();
const schluessel = (w) => `${w.zug}|${w.eva}|${heute()}`;

/** Welche Züge an welchem Umstiegsbahnhof einer Verbindung noch fehlen. */
export function fehlendeUmstiegstage(journey) {
  const zuege = (journey?.legs || []).filter((l) => l.mode === 'train');
  const out = [];
  for (const l of zuege.slice(0, -1)) {
    const cat = String(l.category || '').trim();
    const num = String(l.trainNumber || '').trim();
    const eva = String(l.to?.id || '').replace(/^0+/, '');
    const zug = `${cat} ${num}`;
    // Nur deutsche Halte stehen im Archiv (EVA 80...), und ohne Statistik
    // des Zuges rechnet missChance gar nicht.
    if (!cat || !num || !/^80\d{5}$/.test(eva) || !journey.history?.[zug]) continue;
    if (journey.history[zug].stops?.[eva] || out.some((w) => w.zug === zug && w.eva === eva)) continue;
    out.push({ zug, cat, num, eva });
  }
  return out;
}

function eintragen(journey, w, tage) {
  if (!tage?.length) return false;
  const h = journey.history[w.zug];
  h.stops = { ...h.stops, [w.eva]: tage };
  return true;
}

/** Schon Geladenes gleich einsetzen - vor dem Zeichnen, ohne Anfrage. @returns {boolean} ob etwas dazukam */
export function bekannteUmstiegstage(journey) {
  return fehlendeUmstiegstage(journey).map((w) => eintragen(journey, w, da.get(schluessel(w)))).some(Boolean);
}

/** Kommt für diese Verbindung noch etwas - oder für diesen einen Zubringer? */
export function wartetAufTage(journey, feeder = null) {
  return fehlendeUmstiegstage(journey).some((w) => !da.has(schluessel(w))
    && (!feeder || (w.num === String(feeder.trainNumber || '').trim() && w.eva === String(feeder.to?.id || '').replace(/^0+/, ''))));
}

/**
 * Die fehlenden Tage holen und in `journey.history` eintragen.
 *
 * @returns {Promise<boolean>} ob etwas dazugekommen ist
 */
export async function ladeUmstiegstage(journey) {
  const schon = bekannteUmstiegstage(journey);
  const fehlt = fehlendeUmstiegstage(journey).filter((w) => !da.has(schluessel(w)));
  if (!fehlt.length) return schon;
  const neu = fehlt.filter((w) => !geholt.has(schluessel(w)));
  if (neu.length) {
    // Eine Anfrage für alle Umstiege der Verbindung.
    const p = api.umstiegstage(neu);
    for (const w of neu) {
      const k = schluessel(w);
      geholt.set(k, p.then((res) => {
        // Auch "keine Tage" ist eine Antwort - sonst fragt jedes Öffnen neu.
        da.set(k, res?.stops?.[w.zug]?.[w.eva] || []);
      }).catch(() => { geholt.delete(k); }));
    }
  }
  await Promise.all(fehlt.map((w) => geholt.get(schluessel(w))));
  return fehlt.map((w) => eintragen(journey, w, da.get(schluessel(w)))).some(Boolean) || schon;
}
