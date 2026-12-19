/**
 * Preise und Tarife: Schweiz, Großbritannien, Fahrkarten-Liste.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { money } from '../scoring.js';
import { el } from './util.js';

/**
 * Der Schweizer Teil einer Verbindung: vom ersten bis zum letzten Halt in
 * der Schweiz, auch mitten in einem Zug (EC München-Zürich: ab
 * St. Margrethen). Null, wenn die Verbindung die Schweiz nicht berührt
 * oder nur einen Halt dort hat.
 *
 * @returns {?{from: string, to: string, dep: string, fromName: string, toName: string, whole: boolean}}
 */
export function swissPart(journey) {
  const punkte = [];
  const ch = (o) => o?.country === 'ch' || String(o?.id || '').startsWith('85');
  for (const leg of journey?.legs || []) {
    if (leg.mode !== 'train') continue;
    punkte.push({ ...leg.from, departure: leg.departure });
    for (const st of leg.stops || []) punkte.push(st);
    punkte.push({ ...leg.to, departure: null });
  }
  const erster = punkte.findIndex((p) => ch(p) && p.departure);
  let letzter = -1;
  for (let i = punkte.length - 1; i > erster; i--) if (ch(punkte[i])) { letzter = i; break; }
  if (erster < 0 || letzter < 0) return null;
  const a = punkte[erster];
  const b = punkte[letzter];
  if (!a.id || !b.id || String(a.id) === String(b.id)) return null;
  return {
    from: String(a.id), to: String(b.id), dep: a.departure,
    fromName: a.name || '', toName: b.name || '',
    whole: erster === 0 && letzter === punkte.length - 1,
  };
}

/**
 * "Preis in der Schweiz": was die Schweizer Preisauskunft (NOVA, über
 * OJP Fare) für den Schweizer Teil verlangt. Erst beim Aufklappen gefragt.
 * Mit GA ist der Teil frei - dann wird gar nicht gefragt.
 */
export function renderSwissFare(journey, state, actions) {
  if (!actions?.loadSwissFare) return null;
  const teil = swissPart(journey);
  if (!teil) return null;

  const box = el('details', 'fares fares--ch');
  const sum = el('summary', 'fares__summary');
  sum.append(el('span', 'fares__title', teil.whole ? 'Preis der SBB' : 'Preis für den Schweizer Teil'));
  sum.append(el('span', 'fares__hint', teil.whole ? 'Schweizer Preisauskunft' : `${teil.fromName} – ${teil.toName}`));
  box.append(sum);
  const body = el('div', 'fares__body', 'Lade Schweizer Preis …');
  box.append(body);

  const geld = (v, cur) => money(v, cur || 'CHF');
  let geladen = false;
  const laden = async () => {
    if (geladen) return;
    geladen = true;
    if ((state.discounts || []).includes('ga')) {
      body.replaceChildren(el('p', 'fares__note', 'Mit dem GA ist dieser Teil frei.'));
      return;
    }
    try {
      const res = await actions.loadSwissFare(teil);
      const fares = res?.fares || [];
      if (!fares.length) {
        geladen = false;
        body.replaceChildren(el('p', 'fares__note', res?.error
          ? `Die Schweizer Preisauskunft nennt hierfür keinen Preis (${res.error}).`
          : 'Die Schweizer Preisauskunft nennt hierfür gerade keinen Preis.'));
        return;
      }
      const out = [];
      const list = el('ul', 'fares__list');
      for (const f of fares.sort((x, y) => (x.class === state.travelClass ? -1 : 0) - (y.class === state.travelClass ? -1 : 0))) {
        const li = el('li', 'fares__row');
        li.append(el('span', 'fares__name', `${f.name}, ${f.class}. Klasse`));
        li.append(el('span', 'fares__price', geld(f.amount, f.currency)));
        if (f.card === 'HTA') li.append(el('span', 'fares__disc', 'mit Halbtax'));
        list.append(li);
      }
      out.push(list);
      out.push(el('p', 'fares__source',
        `Günstigstes Angebot der Schweizer Preisauskunft (NOVA, über opentransportdata.swiss, Beta)`
        + (teil.whole ? '' : ` für ${teil.fromName} – ${teil.toName}`)
        + '. Sparbillette gelten nur für den gewählten Zug. Verbindlich ist der Preis bei der SBB.'));
      body.replaceChildren(...out);
    } catch (err) {
      geladen = false;
      body.replaceChildren(el('p', 'fares__note',
        `Der Schweizer Preis ist gerade nicht abrufbar (${err.message}). Zuklappen und wieder aufklappen versucht es erneut.`));
    }
  };

  box.open = Boolean(journey._chFaresOpen);
  box.addEventListener('toggle', () => {
    journey._chFaresOpen = box.open;
    if (box.open) laden();
  });
  if (box.open) laden();
  return box;
}

/**
 * Der britische Teil einer Verbindung: vom ersten bis zum letzten Halt in
 * Großbritannien. Als Lage, weil die Tarife nach CRS-Codes gehen (der
 * Server sucht den Bahnhof). Null ohne zwei britische Halte.
 *
 * @returns {?{from: string, to: string, fromName: string, toName: string, whole: boolean}}
 */
export function britishPart(journey) {
  const punkte = [];
  const gb = (o) => o?.country === 'gb' || /^70\d{5}$/.test(String(o?.id || ''));
  for (const leg of journey?.legs || []) {
    if (leg.mode !== 'train') continue;
    punkte.push({ ...leg.from, departure: leg.departure });
    for (const st of leg.stops || []) punkte.push(st);
    punkte.push({ ...leg.to, departure: null });
  }
  const erster = punkte.findIndex((p) => gb(p) && p.departure && p.lat != null);
  let letzter = -1;
  for (let i = punkte.length - 1; i > erster; i--) if (gb(punkte[i]) && punkte[i].lat != null) { letzter = i; break; }
  if (erster < 0 || letzter < 0) return null;
  const a = punkte[erster];
  const b = punkte[letzter];
  if (a.lat === b.lat && a.lon === b.lon) return null;
  return {
    from: `${a.lat},${a.lon}`, to: `${b.lat},${b.lon}`,
    fromName: a.name || '', toName: b.name || '',
    whole: erster === 0 && letzter === punkte.length - 1,
  };
}

/**
 * "Preis in Großbritannien": die Fahrkarten vom Automaten (Anytime,
 * Off-Peak, Super Off-Peak) aus den Tarifdaten der Rail Delivery Group.
 * Je Fahrkarte der Preis über beliebige Route ("Any Permitted"); ist eine
 * an einen Betreiber oder Weg gebundene günstiger, steht sie daneben.
 */
export function renderBritishFare(journey, state, actions) {
  if (!actions?.loadBritishFare) return null;
  const teil = britishPart(journey);
  if (!teil) return null;

  const box = el('details', 'fares fares--gb');
  const sum = el('summary', 'fares__summary');
  sum.append(el('span', 'fares__title', teil.whole ? 'Preise von National Rail' : 'Preis für den britischen Teil'));
  sum.append(el('span', 'fares__hint', teil.whole ? 'Anytime, Off-Peak, Super Off-Peak' : `${teil.fromName} – ${teil.toName}`));
  box.append(sum);
  const body = el('div', 'fares__body', 'Lade britische Preise …');
  box.append(body);

  const geld = (v) => money(v, 'GBP');
  let geladen = false;
  const laden = async () => {
    if (geladen) return;
    geladen = true;
    try {
      const res = await actions.loadBritishFare(teil);
      body.replaceChildren(...britishFareBody(res, state, teil, geld));
      if (!(res?.fares?.length)) geladen = false;
    } catch (err) {
      geladen = false;
      body.replaceChildren(el('p', 'fares__note',
        `Die britischen Preise sind gerade nicht abrufbar (${err.message}). Zuklappen und wieder aufklappen versucht es erneut.`));
    }
  };

  box.open = Boolean(journey._gbFaresOpen);
  box.addEventListener('toggle', () => {
    journey._gbFaresOpen = box.open;
    if (box.open) laden();
  });
  if (box.open) laden();
  return box;
}

export function britishFareBody(res, state, teil, geld) {
  const fares = res?.fares || [];
  if (!fares.length) {
    return [el('p', 'fares__note', res?.note || 'Für diese Strecke steht in den britischen Tarifdaten kein Preis.')];
  }
  const out = [];
  const erste = state.travelClass === 1 ? 1 : 2;
  // Reihenfolge wie am Automaten: Super Off-Peak, Off-Peak, Anytime.
  const rang = (n) => (n.startsWith('Super') ? 0 : n.startsWith('Off') ? 1 : 2) + (n.includes(' Day ') ? 0.5 : 0);
  for (const hin of [false, true]) {
    const rows = fares.filter((f) => f.class === erste && f.return === hin)
      .sort((x, y) => rang(x.name) - rang(y.name));
    if (!rows.length) continue;
    out.push(el('p', 'fares__class', `${hin ? 'Hin und zurück' : 'Einfach'}, ${erste}. Klasse`));
    const list = el('ul', 'fares__list');
    for (const f of rows) {
      const li = el('li', 'fares__row');
      li.append(el('span', 'fares__name', f.name));
      // Hauptpreis: beliebige Route. Nur gebundene gibt es? Dann die, mit Hinweis.
      const frei = f.route ? f.anyPermitted : f.amount;
      li.append(el('span', 'fares__price', geld(frei ?? f.amount)));
      // Routen heißen in den Daten "Greater Ang Only", "Via Tottenhm Hle" ...
      const weg = f.route ? (/\sOnly$/i.test(f.route) ? `nur ${f.route.replace(/\sOnly$/i, '')}` : f.route) : '';
      if (f.route && frei != null) li.append(el('span', 'fares__cond', `ab ${geld(f.amount)} (${weg})`));
      else if (f.route) li.append(el('span', 'fares__cond', weg));
      list.append(li);
    }
    out.push(list);
  }
  const stand = res.generated ? new Date(res.generated).toLocaleDateString('de-DE') : '';
  out.push(el('p', 'fares__source',
    `Tarifdaten der Rail Delivery Group (Rail Data Marketplace${stand ? `, Stand ${stand}` : ''})`
    + (teil.whole ? '' : ` für ${res.from || teil.fromName} – ${res.to || teil.toName}`)
    + '. Off-Peak und Super Off-Peak gelten nicht zu allen Zeiten; ob dein Zug passt, sagt der Automat oder '
    + 'nationalrail.co.uk. Advance-Tickets (zuggebunden, oft günstiger) und Railcards sind nicht eingerechnet.'));
  return out;
}

export function renderFares(journey, state, actions) {
  if (!journey.dbRecon || !actions?.loadOffers) return null;

  const box = el('details', 'fares');
  const sum = el('summary', 'fares__summary');
  sum.append(el('span', 'fares__title', 'Tarife und Bedingungen'));
  sum.append(el('span', 'fares__hint', 'Spar-, Flexpreis, Reservierung'));
  box.append(sum);
  const body = el('div', 'fares__body', 'Lade Tarife …');
  box.append(body);

  let geladen = false;
  const laden = async () => {
    if (geladen) return;
    geladen = true;
    try {
      const res = await actions.loadOffers(journey);
      body.replaceChildren(...faresBody(res, state, journey));
      // Leer: beim nächsten Aufklappen neu fragen.
      if (!(res?.fares?.length)) geladen = false;
    } catch (err) {
      geladen = false; // beim nächsten Aufklappen neu versuchen
      body.replaceChildren(el('p', 'fares__note',
        `Die DB liefert die Tarife gerade nicht (${err.message}). Zuklappen und wieder aufklappen versucht es erneut.`));
    }
  };

  box.open = Boolean(journey._faresOpen);
  box.addEventListener('toggle', () => {
    journey._faresOpen = box.open;
    if (box.open) laden();
  });
  if (box.open) laden();
  return box;
}

export function faresBody(res, state, journey) {
  const out = [];
  const geld = (v, cur) => money(v, cur || 'EUR');
  const fares = res?.fares || [];

  if (fares.length === 0) {
    out.push(el('p', 'fares__note', 'Die DB nennt für diese Verbindung gerade keine Tarife. '
      + 'Oft ist das nur eine leere Antwort – zuklappen und wieder aufklappen fragt neu. '
      + 'Bleibt es leer, verkauft die DB diese Verbindung wohl nicht selbst.'));
    return out;
  }

  // Die gewählte Klasse zuerst, die andere als Vergleich darunter.
  const erste = state.travelClass === 1 ? 1 : 2;
  for (const klasse of [erste, erste === 1 ? 2 : 1]) {
    const rows = fares.filter((f) => f.class === klasse);
    if (rows.length === 0) continue;
    out.push(el('p', 'fares__class', `${klasse}. Klasse`));
    const list = el('ul', 'fares__list');
    for (const f of rows) {
      const li = el('li', 'fares__row');
      li.append(el('span', 'fares__name', f.name));
      li.append(el('span', 'fares__price', geld(f.amount, f.currency)));
      const bed = (f.conditions || []).map((c) => c.text).filter(Boolean);
      if (bed.length) li.append(el('span', 'fares__cond', bed.join(' · ')));
      if (f.discountNote) li.append(el('span', 'fares__disc', f.discountNote));
      list.append(li);
    }
    out.push(list);
  }

  const seat = res.seat;
  if (seat) {
    const text = seat.included ? 'Sitzplatzreservierung ist inklusive.'
      : !seat.available ? 'Sitzplatzreservierung: ausgebucht oder nicht möglich.'
      : `Sitzplatz reservieren: ${geld(seat.amount, seat.currency)}`
        + (seat.required ? ' — Reservierungspflicht.' : '.');
    out.push(el('p', 'fares__seat', text));
  }

  // Was eine BahnCard hier brächte - die DB rechnet es selbst vor.
  const mitBc = (res.withBahnCard || []).filter((f) => f.class === erste);
  if (mitBc.length > 0) {
    const ab = Math.min(...mitBc.map((f) => f.amount));
    const probe = (res.bahncard || []).map((b) => `${b.name} ${geld(b.amount, b.currency)}`);
    out.push(el('p', 'fares__bc',
      `Mit BahnCard ab ${geld(ab, mitBc[0].currency)}`
      + (probe.length ? ` (zum Ausprobieren: ${probe.join(', ')})` : '') + '.'));
  }

  // Eigene Abos, die die DB nicht kennt, stecken in diesen Preisen nicht.
  const fremd = journey.price?.source === 'db+abo';
  out.push(el('p', 'fares__source',
    'Preise der DB für die ganze Verbindung, Stand jetzt. Spar- und Super Sparpreise sind '
    + 'kontingentiert und können beim Buchen schon weg sein.'
    + (fremd ? ' Halbtax, GA, Vorteilscard und KlimaTicket sind hier nicht eingerechnet.' : '')));
  return out;
}
