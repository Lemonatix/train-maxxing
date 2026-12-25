/**
 * "WAS, WENN DER ZUG SPÄTER KOMMT?" - an jedem Umstieg ein Regler: ab wann
 * wird es knapp, ab wann ist der Anschluss weg, und wann käme man dann an?
 *
 * Zeigt, was wäre, und keine Vorhersage. Darunter die bis zu drei nächsten
 * Verbindungen, die man mit dieser Ankunft noch erreicht - jede übernehmbar.
 *
 * GESUCHT WIRD AB DER VERSPÄTETEN ANKUNFT, nicht nur einmal kurz nach dem
 * verpassten Zug: Bei +60 min in Karlsruhe blieb sonst von den drei
 * geladenen Verbindungen die letzte übrig, ein RE1 - der ICE danach stand
 * in keiner Liste.
 */
import { trainLabel } from '../map.js';
import { feederOf, transferWalkMin } from '../prefetch.js';
import { formatDuration } from '../scoring.js';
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

/**
 * Die nächsten Verbindungen, die man noch erreicht: höchstens drei, die mit
 * der frühesten Ankunft zuerst. Wer keine Ankunft nennt, steht hinten.
 */
export function naechsteDrei(angebote, bereit, n = 3) {
  const an = (a) => (Number.isFinite(a.an) ? a.an : Infinity);
  const out = [];
  for (const a of [...(angebote || [])].filter((x) => Number.isFinite(x.ab) && x.ab >= bereit)
    .sort((x, y) => (an(x) === an(y) ? 0 : an(x) - an(y)) || (x.conn ? 0 : 1) - (y.conn ? 0 : 1) || x.ab - y.ab)) {
    // Dieselbe Fahrt aus zwei Quellen (Tafel und Suche).
    if (out.some((b) => b.label === a.label && Math.abs(b.ab - a.ab) < 2 * 60_000)) continue;
    out.push(a);
  }
  return out.slice(0, n);
}

/** "München Hbf Gl.5-10" -> "München Hbf" */
const ohneGleis = (name) => String(name).replace(/\s+Gl\.?\s*[\d-].*$/, '');

/** Eine Verbindung vom Server als Angebot. */
function angebot(c) {
  const zuege = (c.legs || []).filter((l) => l.mode === 'train');
  const z = zuege[0];
  return {
    label: z ? trainLabel(z) : 'nächste Verbindung',
    kette: zuege.map((l) => `${trainLabel(l)} nach ${ohneGleis(l.to?.name || l.direction || '?')}`),
    ab: Date.parse(z?.departureReal || z?.departure || c.departure || ''),
    an: Date.parse(c.arrivalReal || c.arrival || ''),
    conn: c,
  };
}

/**
 * Die nächste Fahrt derselben Linie von der Abfahrtstafel. Wann man damit
 * am Ziel ist, steht nur fest, wenn sie der letzte Zug der Reise ist oder
 * der Anschluss danach trotzdem klappt.
 */
function vonDerTafel(journey, leg, ankunft) {
  const n = leg.nextOnLine;
  const ab = Date.parse(n?.real || n?.planned || '');
  const plan = Date.parse(leg.departureReal || leg.departure || '');
  if (!Number.isFinite(ab) || !Number.isFinite(plan)) return [];
  const danach = (journey.legs || []).slice(journey.legs.indexOf(leg) + 1).find((l) => l.mode === 'train');
  const spaeter = ab - plan;
  let an = ankunft + spaeter;
  if (danach) {
    const da = Date.parse(leg.arrivalReal || leg.arrival || '') + spaeter + transferWalkMin(danach) * 60_000;
    an = da <= Date.parse(danach.departureReal || danach.departure || '') ? ankunft : NaN;
  }
  return [{ label: trainLabel(leg), kette: [`${trainLabel(leg)} nach ${leg.direction || leg.to?.name || '?'}`], ab, an }];
}

/**
 * Gesuchtes je Umstieg, über das Neuzeichnen hinweg - und nicht am
 * Abschnitt, sonst wanderte es beim Merken einer Reise mit in den Speicher.
 * Schlüssel -> [{von, liste, state}]
 */
const suchen = new Map();
/** Auf so viele Minuten wird die Suchzeit abgerundet: nicht für jede Reglerstellung fragen. */
const RASTER_MS = 5 * 60_000;

/** Der Hinweis in der zugeklappten Zeile: was als Nächstes fährt. */
function kurzhinweis(angebote, ab) {
  const a = naechsteDrei(angebote, ab + 30_000, 1)[0];
  return a ? `sonst ${a.label} um ${uhr(a.ab)}, ${formatDuration(Math.max(1, Math.round((a.ab - ab) / 60_000)))} später` : '';
}

/** @returns {?HTMLElement} der Ausklapper, null wo es nichts zu rechnen gibt */
export function renderSimulator(journey, leg, actions = null) {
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
  const max = Math.min(120, Math.max(60, Math.ceil((s.weg + 30) / 10) * 10));
  const alt = Date.parse(journey.arrivalReal || journey.arrival || '');

  const zuege = journey.legs.filter((l) => l.mode === 'train');
  const ziel = zuege[zuege.length - 1]?.to?.id;
  const schluessel = [leg.from?.id, leg.trainNumber || trainLabel(leg), leg.departure, ziel].join('|');
  const meine = suchen.get(schluessel) || [];
  const angebote = () => [...vonDerTafel(journey, leg, alt), ...(leg.fallbacks || []).map(angebot),
    ...meine.flatMap((x) => x.liste || [])];

  const det = el('details', 'xfer sim');
  const sum = el('summary', 'xfer__summary');
  const hinweis = el('span', 'xfer__hint', kurzhinweis(angebote(), ab));
  sum.append(el('span', null, `Was, wenn ${trainLabel(zubringer)} später kommt?`), hinweis);
  det.append(sum);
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
    regler.value = String(leg._sim?.wert ?? Math.min(max, s.weg + 1));
    regler.setAttribute('aria-label', `Angenommene Verspätung von ${trainLabel(zubringer)} in Minuten`);
    spur.append(regler);
    const skala = el('div', 'sim__skala');
    skala.append(el('span', null, '0'), el('span', null, `ab +${s.weg + 1} weg`), el('span', null, `+${max}`));
    const satz = el('p', 'sim__satz');
    const folge = el('div', 'begl__karte begl__zwei');
    const titel = el('h4', 'sim__titel');
    const liste = el('div', 'sim__liste');
    inhalt.append(gross, spur, skala, satz, folge, titel, liste);

    /** Ab wann man am Anschlussgleis steht. Kommt der Zug noch rechtzeitig, zählt, was nach dem Anschluss fährt. */
    const bereitBei = (v) => (v > s.weg ? jetztAn + (v + weg) * 60_000 : ab + 60_000);
    const sucheFuer = (bereit) => meine.find((x) => x.von === Math.floor(bereit / RASTER_MS) * RASTER_MS);

    const zeige = () => {
      const v = Number(regler.value);
      leg._sim = { ...leg._sim, wert: v, offen: true };
      const ton = v > s.weg ? 'schlecht' : v > s.knapp || luecke < weg ? 'knapp' : 'gut';
      gross.className = `sim__gross is-${ton}`;
      gross.replaceChildren(el('small', null, `${trainLabel(zubringer)} kommt`),
        el('b', null, v ? `+${v} min` : 'wie geplant'), el('small', null, `Ankunft ${uhr(jetztAn + v * 60_000)}`));
      const rest = luecke - v;
      satz.className = `sim__satz is-${ton}`;
      satz.textContent = ton === 'schlecht' ? `${trainLabel(leg)} um ${uhr(ab)} ist weg.`
        : ton === 'gut' ? `${rest} min zum Umsteigen, ${trainLabel(leg)} um ${uhr(ab)} klappt.`
          : `Nur ${rest} min zum Umsteigen in ${trainLabel(leg)} um ${uhr(ab)}.`;

      const bereit = bereitBei(v);
      const suche = sucheFuer(bereit);
      const sucht = Boolean(ziel && leg.from?.id) && (!suche || suche.state === 'loading');
      const drei = naechsteDrei(angebote(), bereit);
      // Solange noch gesucht wird, keine Ankunft behaupten: die schnellere
      // Verbindung kann erst mit der Antwort kommen.
      const neu = ton !== 'schlecht' ? alt : sucht ? NaN : drei[0]?.an ?? NaN;
      const w = (l, t, cls = '') => { const d = el('div', `begl__wert ${cls}`.trim()); d.append(el('small', null, l), el('strong', null, t)); return d; };
      folge.replaceChildren(
        w('Dann bist du da um', Number.isFinite(neu) ? uhr(neu) : sucht ? '…' : '–', ton === 'schlecht' && Number.isFinite(neu) ? 'is-schlecht' : ''),
        ton === 'schlecht' ? w('statt', Number.isFinite(alt) ? uhr(alt) : '–') : w('Ankunft', 'bleibt gleich'));

      titel.textContent = ton === 'schlecht' ? 'Damit geht es weiter' : 'Falls du ihn verpasst';
      liste.replaceChildren(...drei.map(zeile));
      if (sucht) liste.append(el('p', 'begl__hin', 'Suche Verbindungen …'));
      else if (!drei.length) {
        liste.append(el('p', 'begl__hin', suche?.state === 'error' ? 'Die Auskunft ist gerade nicht erreichbar.' : 'Keine spätere Verbindung gefunden.'));
      }
    };

    /** Eine der drei Verbindungen: welche Züge wohin, wann, wie viel später. */
    const zeile = (a) => {
      const waehlbar = Boolean(a.conn && actions?.takeAlternative);
      const b = el(waehlbar ? 'button' : 'div', 'sim__weiter');
      if (waehlbar) b.type = 'button';
      const zeiten = el('span', 'sim__weiter-zeit');
      zeiten.append(el('b', null, uhr(a.ab)), el('span', null, Number.isFinite(a.an) ? `an ${uhr(a.an)}` : ''));
      const text = el('span', 'sim__weiter-zug');
      a.kette.forEach((k, i) => text.append(el(i ? 'span' : 'b', null, i ? `dann ${k}` : k)));
      const spaet = Math.round((a.an - alt) / 60_000);
      if (spaet > 0) text.append(el('span', 'sim__weiter-spaet', `${formatDuration(spaet)} später am Ziel`));
      else if (!Number.isFinite(a.an)) text.append(el('span', null, `${formatDuration(Math.round((a.ab - ab) / 60_000))} später`));
      b.append(zeiten, text);
      if (waehlbar) {
        b.append(el('span', 'sim__weiter-nimm', 'übernehmen'));
        b.addEventListener('click', (e) => {
          e.stopPropagation();   // nicht zugleich die Karte auswählen
          actions.takeAlternative(journey, leg, a.conn);
        });
      }
      return b;
    };

    async function suche() {
      const bereit = bereitBei(Number(regler.value));
      if (!ziel || !leg.from?.id || sucheFuer(bereit)) return;
      const e = { von: Math.floor(bereit / RASTER_MS) * RASTER_MS, liste: null, state: 'loading' };
      meine.push(e);
      suchen.set(schluessel, meine);
      zeige();
      try {
        const f = await import('../app/fallback.js');
        e.liste = (await f.verbindungenAb(leg, ziel, e.von)).map(angebot);
        e.state = 'done';
      } catch {
        e.state = 'error';
        // Beim nächsten Schieben noch einmal versuchen.
        setTimeout(() => { const i = meine.indexOf(e); if (i >= 0) meine.splice(i, 1); }, 15_000);
      }
      hinweis.textContent = kurzhinweis(angebote(), ab);
      zeige();
    }

    let timer = null;
    regler.addEventListener('input', () => {
      zeige();
      clearTimeout(timer);
      timer = setTimeout(suche, 350);
    });
    zeige();
    suche();
  }

  if (det.open) baue();
  return det;
}
