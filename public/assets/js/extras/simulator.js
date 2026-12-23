/**
 * "WAS, WENN DER ZUG SPÄTER KOMMT?" - an jedem Umstieg ein Regler: ab wann
 * wird es knapp, ab wann ist der Anschluss weg, und wann käme man dann an?
 *
 * Zeigt, was wäre, und keine Vorhersage. Die nächste Verbindung kommt aus
 * denselben Abfragen wie an einem knappen Umstieg (app/fallback.js) und
 * wird erst geholt, wenn man den Regler aufklappt.
 */
import { typeOf } from '../data/trains.js';
import { trainLabel } from '../map.js';
import { feederOf, transferWalkMin } from '../prefetch.js';
import { el } from '../render/util.js';

const uhr = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
/** So viel Luft über dem reinen Weg gilt als entspannt. */
const LUFT_MIN = 3;

/**
 * Ab wie viel zusätzlicher Verspätung wird es knapp, ab wann ist er weg?
 *
 * @param {number} luecke  Minuten zwischen Ankunft und Abfahrt
 * @param {number} weg     Minuten für den Weg
 */
export function schwellen(luecke, weg) {
  // Reicht die Zeit schon jetzt nicht für den Weg, zählt nur, ob der Zug noch da ist.
  const ab = Math.max(0, luecke >= weg ? luecke - weg : luecke);
  return { knapp: Math.max(0, luecke - weg - LUFT_MIN), weg: ab };
}

/** Der erste Ersatz, den man mit dieser Ankunft noch erreicht. */
export function ersatzNach(angebote, bereit) {
  return [...(angebote || [])].filter((a) => Number.isFinite(a.ab) && a.ab >= bereit).sort((x, y) => x.an - y.an || x.ab - y.ab)[0] || null;
}

/** Was geladen ist, als [{label, ab, an}]. */
function angeboteVon(leg, ankunft) {
  const out = [];
  const n = leg.nextOnLine;
  if (n) {
    const ab = Date.parse(n.real || n.planned || '');
    const plan = Date.parse(leg.departureReal || leg.departure || '');
    // Dieselbe Linie eine Fahrt später: alles danach verschiebt sich um so viel.
    if (Number.isFinite(ab) && Number.isFinite(plan)) out.push({ label: trainLabel(leg), ab, an: ankunft + (ab - plan), circa: true });
  }
  for (const c of leg.fallbacks || []) {
    const z = c.legs?.find((l) => l.mode === 'train');
    out.push({ label: z ? trainLabel(z) : 'nächste Verbindung', ab: Date.parse(z?.departureReal || z?.departure || c.departure || ''), an: Date.parse(c.arrivalReal || c.arrival || '') });
  }
  return out;
}

/** @returns {?HTMLElement} der Ausklapper, null wo es nichts zu rechnen gibt */
export function renderSimulator(journey, leg) {
  const zubringer = feederOf(journey, leg);
  if (!zubringer || leg.cancelled) return null;
  const planAn = Date.parse(zubringer.arrival || '');
  const jetztAn = Date.parse(zubringer.arrivalReal || '') || planAn;
  const ab = Date.parse(leg.departureReal || leg.departure || '');
  if (!Number.isFinite(jetztAn) || !Number.isFinite(ab) || ab < Date.now()) return null;
  const luecke = Math.floor((ab - jetztAn) / 60_000);
  if (luecke < 0 || luecke > 120) return null;
  const weg = transferWalkMin(leg);
  const s = schwellen(luecke, weg);
  const max = Math.min(120, Math.max(30, Math.ceil((s.weg + 20) / 10) * 10));

  const det = el('details', 'xfer sim');
  det.append(el('summary', 'xfer__summary', `Was, wenn ${trainLabel(zubringer)} später kommt?`));
  // Gemerkt an der Verbindung: Echtzeit zeichnet die Karte neu.
  det.open = Boolean(leg._sim?.offen);
  det.addEventListener('toggle', () => { leg._sim = { ...leg._sim, offen: det.open }; if (det.open) baue(); });

  const inhalt = el('div', 'sim__inhalt');
  det.append(inhalt);
  let gebaut = false;

  function baue() {
    if (gebaut) return;
    gebaut = true;
    const gross = el('p', 'sim__gross');
    const spur = el('div', 'sim__spur');
    for (const [von, bis, cls] of [[0, s.knapp, 'is-gut'], [s.knapp, s.weg, 'is-knapp'], [s.weg, max, 'is-schlecht']]) {
      if (bis <= von) continue;
      const i = el('i', cls);
      i.style.flexGrow = String(bis - von);
      spur.append(i);
    }
    const regler = el('input', 'sim__regler');
    regler.type = 'range';
    regler.min = '0';
    regler.max = String(max);
    regler.value = String(leg._sim?.wert ?? Math.min(max, s.weg));
    regler.setAttribute('aria-label', `Angenommene Verspätung von ${trainLabel(zubringer)} in Minuten`);
    spur.append(regler);
    const skala = el('div', 'sim__skala');
    skala.append(el('span', null, '0'), el('span', null, `ab +${s.weg + 1} weg`), el('span', null, `+${max}`));
    const kette = el('div', 'sim__kette');
    const folge = el('div', 'begl__karte begl__zwei');
    inhalt.append(gross, spur, skala, kette, folge);

    const zeige = () => {
      const v = Number(regler.value);
      leg._sim = { ...leg._sim, wert: v, offen: true };
      const ton = v > s.weg ? 'schlecht' : v > s.knapp || luecke < weg ? 'knapp' : 'gut';
      gross.className = `sim__gross is-${ton}`;
      gross.replaceChildren(el('small', null, `${trainLabel(zubringer)} kommt`), el('b', null, v ? `+${v} min` : 'wie geplant'));
      const an = jetztAn + v * 60_000;
      const zeile = (name, zeit, cls) => { const d = el('div', cls); d.append(el('b', null, name), el('span', null, zeit)); return d; };
      const teile = [zeile(trainLabel(zubringer), `an ${uhr(an)}`)];
      const alt = Date.parse(journey.arrivalReal || journey.arrival || '');
      let neu = alt;
      if (ton !== 'schlecht') {
        const rest = luecke - v;
        teile.push(el('p', `sim__satz is-${ton}`, ton === 'gut' ? `${rest} min Umsteigezeit, das reicht` : `Nur ${rest} min für den Umstieg`), zeile(trainLabel(leg), `ab ${uhr(ab)}`));
      } else {
        teile.push(el('p', 'sim__satz is-schlecht', `${trainLabel(leg)} um ${uhr(ab)} ist weg`));
        const laedt = [leg.fallbackState, leg.nextOnLineState].includes('loading');
        const e = ersatzNach(angeboteVon(leg, alt), an + weg * 60_000);
        neu = e?.an ?? NaN;
        if (e) teile.push(zeile(e.label, `ab ${uhr(e.ab)}`, 'is-neu'));
        else teile.push(el('p', 'begl__hin', laedt ? 'Suche die nächste Verbindung …' : 'Dafür ist keine spätere Verbindung geladen. Such ab diesem Bahnhof neu.'));
      }
      kette.replaceChildren(...teile);
      const w = (l, t, cls = '') => { const d = el('div', `begl__wert ${cls}`.trim()); d.append(el('small', null, l), el('strong', null, t)); return d; };
      const wann = Number.isFinite(neu) ? uhr(neu) : '–';
      folge.replaceChildren(w('Dann bist du da um', wann, ton === 'schlecht' && Number.isFinite(neu) ? 'is-schlecht' : ''),
        ton === 'schlecht' ? w('statt', Number.isFinite(alt) ? uhr(alt) : '–') : w('Ankunft', 'bleibt gleich'));
    };
    regler.addEventListener('input', zeige);
    zeige();
    lade().then(zeige, zeige);
  }

  async function lade() {
    if (leg.fallbackState === 'done' || leg.nextOnLine || leg._sim?.laedt) return;
    const zuege = journey.legs.filter((l) => l.mode === 'train');
    const ziel = zuege[zuege.length - 1]?.to?.id;
    if (!ziel || !leg.from?.id) return;
    leg._sim = { ...leg._sim, laedt: true };
    const f = await import('../app/fallback.js');
    if (typeOf(leg).frequent) await f.loadNextOnLine(leg, ziel);
    else await f.loadNextConnection(leg, ziel);
  }

  if (det.open) baue();
  return det;
}
