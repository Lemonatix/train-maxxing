/**
 * Grobe Streckenlinien genau machen.
 *
 * Die Auskunft liefert den Verlauf fast immer mit einem Punkt je Kilometer,
 * auf wenige Meter genau. Bei einzelnen Strecken fehlen die Punkte: Ulm -
 * Friedrichshafen kam mit 18 auf 102 km, die Karte zog Geraden quer über
 * Felder. NUR FÜR SOLCHE Linien fragt die App den Server, der den Weg auf den
 * Gleisen von OpenStreetMap sucht (api/lib/TrackLine.php).
 */
import { api } from './api.js';
import { metresBetween } from './map/util.js';

/** Fehlen dieser Linie Punkte? Gerade Schnellfahrstrecken haben trotzdem welche, sie gelten nicht als grob. */
export function istGrob(linie) {
  if (!(linie?.length > 1) || linie.length > 80) return false;
  let laenge = 0;
  let luecke = 0;
  for (let i = 1; i < linie.length; i++) {
    const m = metresBetween(linie[i - 1], linie[i]);
    laenge += m;
    luecke = Math.max(luecke, m);
  }
  return laenge > 5000 && luecke > 2500 && linie.length / (laenge / 1000) < 0.4;
}

/** Grobe Linie als Text -> Promise mit der genauen. Mehrere Züge derselben Strecke fragen einmal. */
const geholt = new Map();

function genaue(linie) {
  const k = linie.map(([a, b]) => `${a.toFixed(5)},${b.toFixed(5)}`).join(';');
  if (!geholt.has(k)) {
    geholt.set(k, api.gleisweg(k).then((res) => {
      // Quelle hat nicht geantwortet: beim nächsten Mal noch einmal.
      if (res.open) geholt.delete(k);
      return res.found ? res.line : null;
    }).catch(() => { geholt.delete(k); return null; }));
  }
  return geholt.get(k);
}

/**
 * Die groben unter diesen Abschnitten ersetzen.
 *
 * @param {object[]} legs Abschnitte mit `geometry`
 * @returns {Promise<boolean>} ob sich eine Linie geändert hat
 */
export async function feineLinien(legs) {
  const grob = (legs || []).filter((l) => l?.mode === 'train' && !l.feinVersucht && istGrob(l.geometry));
  if (!grob.length) return false;
  for (const l of grob) l.feinVersucht = true;
  const neu = await Promise.all(grob.map(async (l) => {
    const linie = await genaue(l.geometry);
    if (linie) l.geometry = linie;
    return Boolean(linie);
  }));
  return neu.some(Boolean);
}
