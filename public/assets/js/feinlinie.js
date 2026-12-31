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

/** Kürzere Geraden von Halt zu Halt fallen nicht auf. */
const LOCH_M = 5000;
/** So nah liegt ein Halt an seinem Punkt der Linie. */
const AM_HALT_M = 200;

/**
 * Einzelne Löcher in einer sonst genauen Linie: Wo die Auskunft einen Zug
 * völlig falsch führte (RE 8 Heilbronn - Bietigheim über Heidelberg), nimmt
 * der Server den Abschnitt heraus, und es bleibt eine Gerade von Halt zu Halt.
 * NUR SOLCHE zählen: Schnellfahrstrecken und lange Tunnel kommen auch mit 10
 * bis 25 km ohne Punkt und stimmen trotzdem.
 *
 * @returns {number[]} Nummer des Punkts hinter jedem Loch
 */
export function loecher(leg) {
  const linie = leg?.geometry;
  const halte = [leg?.from, ...(leg?.stops || []), leg?.to]
    .filter((h) => Number.isFinite(h?.lat) && Number.isFinite(h?.lon))
    .map((h) => [h.lat, h.lon]);
  const amHalt = (p) => halte.some((h) => metresBetween(h, p) < AM_HALT_M);
  const out = [];
  for (let i = 1; i < (linie?.length ?? 0); i++) {
    if (metresBetween(linie[i - 1], linie[i]) > LOCH_M && amHalt(linie[i - 1]) && amHalt(linie[i])) out.push(i);
  }
  return out;
}

/** Nur die Löcher füllen lassen, der Rest der Linie bleibt. null: nichts gefunden. */
async function gestopft(leg) {
  const linie = leg.geometry;
  const wo = loecher(leg);
  const teile = await Promise.all(wo.map((i) => genaue([linie[i - 1], linie[i]])));
  if (!teile.some(Boolean)) return null;
  return linie.flatMap((p, i) => {
    const teil = teile[wo.indexOf(i)];
    return teil ? [...teil.slice(1, -1), p] : [p];
  });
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
  const grob = (legs || []).filter((l) => l?.mode === 'train' && !l.feinVersucht
    && (istGrob(l.geometry) || loecher(l).length));
  if (!grob.length) return false;
  for (const l of grob) l.feinVersucht = true;
  const neu = await Promise.all(grob.map(async (l) => {
    const linie = await (istGrob(l.geometry) ? genaue(l.geometry) : gestopft(l));
    if (linie) l.geometry = linie;
    return Boolean(linie);
  }));
  return neu.some(Boolean);
}
