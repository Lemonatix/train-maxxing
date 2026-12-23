/**
 * WAGEN-TIPP: in welchem Wagen man beim Aussteigen an der Treppe steht.
 *
 * Gerechnet wird auf dem Server (lib/WagenTipp.php), aus der Wagenreihung
 * und der Lage der Treppen. Hier: wann sich die Frage lohnt, und die Antwort
 * in einem Satz. Gefragt wird erst, wenn die Zeile auf dem Bildschirm
 * erscheint - jede Antwort kostet eine Abfrage bei DB, SBB oder NS.
 */
import { api } from '../api.js';
import { el } from './util.js';
import { isUBahn } from './platform.js';
import { hatReihung } from './sequence.js';

const ABGANG = { steps: 'Treppe', escalator: 'Rolltreppe', elevator: 'Aufzug', end: 'Ausgang am Bahnsteigende' };
/** Näher als so ist "direkt". */
const DIREKT_M = 12;
/** Früher nennt niemand eine Wagenreihung. */
const VORHER_MS = 20 * 3600_000;

const nummer = (id) => (/^\d{7}$/.test(String(id || '')) ? String(id) : '');
const gleisVon = (ort) => String(ort?.platformReal || ort?.platform || '');

/**
 * Die Frage an den Server für den AUSSTIEG aus diesem Zug, oder null, wenn
 * es darauf keine Antwort geben kann.
 */
export function tippFrage(journey, leg, klasse = 2, now = Date.now()) {
  const an = Date.parse(leg?.arrival || '');
  const eva = nummer(leg?.to?.id);
  if (!eva || !Number.isFinite(an) || an < now || an - now > VORHER_MS || leg.cancelled || !hatReihung(leg, eva)) return null;
  const p = { eva, cat: String(leg.category).trim().toUpperCase(), num: String(leg.trainNumber), time: leg.arrival, klasse };
  if (gleisVon(leg.to)) p.track = gleisVon(leg.to);

  // Der Anschluss am selben Bahnhof: dann zählt die Treppe zu seinem Gleis.
  const legs = journey?.legs || [];
  const danach = legs.slice(legs.indexOf(leg) + 1);
  const weiter = danach.find((l) => l.mode === 'train');
  if (weiter && !isUBahn(weiter) && nummer(weiter.from?.id) === eva && gleisVon(weiter.from)) p.to = gleisVon(weiter.from);

  // Der Halt davor: am Endbahnhof gibt die DB keine Reihung heraus.
  const st = leg.stops || [];
  const vor = st.length >= 2 ? st[st.length - 2] : leg.from;
  const ab = vor?.departure || (vor === leg.from || nummer(vor?.id) === nummer(leg.from?.id) ? leg.departure : null);
  if (nummer(vor?.id) && ab) Object.assign(p, { prevEva: nummer(vor.id), prevTime: ab });
  return p;
}

const wagenName = (w, tip) => (w.n ? `Wagen ${w.n}` : tip.fromFront ? `${w.place}. Wagen von vorn` : null);

/**
 * Die Antwort in Worten.
 *
 * @returns {?{titel:string, text:string, wagen:?string}} wagen: die Nummer, wo es eine gibt
 */
export function tippSatz(tip, umstieg = false) {
  if (!tip) return null;
  const etwa = tip.exact ? '' : 'Etwa ';
  const t = tip.target;
  if (t && wagenName(t, tip)) {
    const ort = t.kind ? `${{ steps: 'der Treppe', escalator: 'der Rolltreppe', elevator: 'dem Aufzug', end: 'dem Ausgang' }[t.kind]}` : 'deinem Weg';
    return {
      titel: `${etwa}${wagenName(t, tip)}`,
      text: t.m <= DIREKT_M ? `hält für den Umstieg direkt an ${ort}` : `hält dem Umstieg am nächsten, ${Math.round(t.m / 5) * 5} m vor ${ort}`,
      wagen: t.n || null,
    };
  }
  // Ohne gezeichneten Weg: jeder Abgang mit seinem Wagen, höchstens vier.
  const liste = (tip.exits || []).filter((x) => wagenName(x, tip));
  if (!liste.length) return null;
  const kurz = (x) => (x.n ? x.n : `${x.place}.`);
  const teile = liste.slice(0, 4).map((x) => `${kurz(x)} (${x.kinds.map((k) => ABGANG[k] || k).join(', ')})`);
  return {
    titel: `${etwa}${liste[0].n ? 'Wagen' : 'Wagen von vorn'} ${teile.join(' · ')}`,
    text: umstieg ? 'halten an den Abgängen des Bahnsteigs' : 'halten beim Aussteigen am nächsten zum Ausgang',
    wagen: liste.length === 1 ? liste[0].n || null : null,
  };
}

/** Frage -> {at, tip}. Keine Antwort gilt fünf Minuten, eine gute zwanzig. */
const gemerkt = new Map();
const laeuft = new Map();

/** Was schon bekannt ist: der Tipp, null (keiner) oder undefined (nie gefragt). */
export function tippGemerkt(p) {
  const e = gemerkt.get(JSON.stringify(p));
  return e && Date.now() - e.at < (e.tip ? 20 : 5) * 60_000 ? e.tip : undefined;
}

export function holeTipp(p) {
  const key = JSON.stringify(p);
  const da = tippGemerkt(p);
  if (da !== undefined) return Promise.resolve(da);
  if (!laeuft.has(key)) {
    laeuft.set(key, api.wagenTipp(p).then((r) => r?.tip || null).catch(() => null).then((tip) => {
      gemerkt.set(key, { at: Date.now(), tip });
      laeuft.delete(key);
      return tip;
    }));
  }
  return laeuft.get(key);
}

let beobachter = null;
const wartend = new WeakMap();
function wennSichtbar(node, fn) {
  if (!('IntersectionObserver' in window)) { fn(); return; }
  beobachter ??= new IntersectionObserver((liste) => {
    for (const e of liste) {
      if (!e.isIntersecting) continue;
      beobachter.unobserve(e.target);
      wartend.get(e.target)?.();
    }
  }, { rootMargin: '120px' });
  wartend.set(node, fn);
  beobachter.observe(node);
}

/** Die Zeile im Streckenverlauf. Bleibt leer, solange es keinen Tipp gibt. */
export function renderWagenTipp(journey, leg, state) {
  const p = tippFrage(journey, leg, state?.travelClass === 1 ? 1 : 2);
  if (!p) return null;
  const box = el('p', 'leg__tipp');
  const zeigen = (tip) => {
    const s = tippSatz(tip, Boolean(p.to));
    if (!s) { box.remove(); return; }
    box.replaceChildren(el('b', null, s.titel), document.createTextNode(` ${s.text}`));
    box.title = `Wagen-Tipp für den Ausstieg in ${leg.to?.name || ''}. ${tip.exact
      ? 'Aus der Wagenreihung und der Lage der Treppen am Bahnsteig.'
      : 'Die Lage am Bahnsteig ist geschätzt, es kann einen Wagen daneben liegen.'}`;
  };
  const da = tippGemerkt(p);
  if (da === null) return null;
  if (da) zeigen(da);
  else wennSichtbar(box, () => holeTipp(p).then(zeigen));
  return box;
}
