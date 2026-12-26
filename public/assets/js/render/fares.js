/**
 * Preise und Tarife: Schweiz, Großbritannien, Fahrkarten-Liste.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { money, originalMoney } from '../scoring.js';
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
 * Gehören die Preise der SBB mit in "Tarife und Bedingungen"? Nur bei einer
 * Fahrt ganz in der Schweiz, für die auch die DB Tarife nennt. Die DB
 * verkauft dort dasselbe Billett in Euro - in zwei Bereichen standen 27,40 €
 * und "≈ 27,03 €" (Franken zum EZB-Kurs) wie zwei Angebote untereinander.
 *
 * @returns {?object} der Schweizer Teil (swissPart) oder null
 */
export function sbbBeiTarifen(journey, actions) {
  if (!journey?.dbRecon || !actions?.loadOffers || !actions?.loadSwissFare) return null;
  const teil = swissPart(journey);
  return teil?.whole ? teil : null;
}

/**
 * Tarife der DB und der SBB in einer Liste. Dasselbe Billett (Name und
 * Klasse gleich) steht einmal da und trägt den Preis der SBB als `sbb`; was
 * nur die SBB hat (Sparbillett, Preis mit Halbtax), kommt als eigene Zeile.
 */
export function mitSbb(fares, sbb) {
  const out = (fares || []).map((f) => ({ ...f }));
  const db = out.length;
  for (const s of sbb || []) {
    const gleich = s.card === 'HTA' ? null
      : out.slice(0, db).find((f) => !f.sbb && f.class === s.class && f.name === s.name);
    if (gleich) gleich.sbb = s;
    else out.push({ ...s, sbb: s, nurSbb: true });
  }
  return out;
}

/**
 * "Preis in der Schweiz": was die Schweizer Preisauskunft (NOVA, über
 * OJP Fare) für den Schweizer Teil verlangt. Erst beim Aufklappen gefragt.
 * Mit GA ist der Teil frei - dann wird gar nicht gefragt.
 */
export function renderSwissFare(journey, state, actions) {
  if (!actions?.loadSwissFare) return null;
  const teil = swissPart(journey);
  // Ganz in der Schweiz stehen die Preise der SBB bei den Tarifen (renderFares).
  if (!teil || sbbBeiTarifen(journey, actions)) return null;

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
      // Quelle und Bedingungen stehen im Info-Dialog (v2.0); hier nur, für
      // welches Stück der Preis gilt, wenn es nicht die ganze Fahrt ist.
      if (!teil.whole) out.push(el('p', 'fares__source', `Für ${teil.fromName} – ${teil.toName}.`));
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
  // Quelle und Bedingungen stehen im Info-Dialog (v2.0).
  if (!teil.whole) out.push(el('p', 'fares__source', `Für ${res.from || teil.fromName} – ${res.to || teil.toName}.`));
  return out;
}

export function renderFares(journey, state, actions) {
  if (!journey.dbRecon || !actions?.loadOffers) return null;

  const box = el('details', 'fares');
  const sum = el('summary', 'fares__summary');
  sum.append(el('span', 'fares__title', 'Tarife und Bedingungen'));
  const schweiz = sbbBeiTarifen(journey, actions);
  sum.append(el('span', 'fares__hint', schweiz ? 'DB und SBB' : 'Spar-, Flexpreis, Reservierung'));
  box.append(sum);
  const body = el('div', 'fares__body', 'Lade Tarife …');
  box.append(body);

  let geladen = false;
  const laden = async () => {
    if (geladen) return;
    geladen = true;
    // Beide zugleich fragen; die DB ist meist schneller und steht schon da.
    let sbb = null;
    const ga = (state.discounts || []).includes('ga');
    const sbbFrage = !schweiz ? null : ga ? Promise.resolve({ fares: [], ga: true })
      : Promise.resolve(actions.loadSwissFare(schweiz)).catch((err) => ({ fares: [], error: err.message }));
    if (sbbFrage) sbb = { laedt: true };
    try {
      const res = await actions.loadOffers(journey).catch((err) => {
        // Nennt die SBB einen Preis, soll ein Fehler der DB ihn nicht verdecken.
        if (!sbbFrage) throw err;
        return { fares: [], error: err.message };
      });
      body.replaceChildren(...faresBody(res, state, journey, sbb));
      if (sbbFrage) {
        sbb = await sbbFrage;
        body.replaceChildren(...faresBody(res, state, journey, sbb));
      }
      // Leer: beim nächsten Aufklappen neu fragen.
      if (!(res?.fares?.length) || sbb?.error) geladen = false;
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

/** @param {?object} sbb Antwort der Schweizer Preisauskunft, `laedt` solange sie fehlt; null = gehört nicht hierher */
export function faresBody(res, state, journey, sbb = null) {
  const out = [];
  const geld = (v, cur) => money(v, cur || 'EUR');
  const fares = mitSbb(res?.fares, sbb?.fares);

  if (!(res?.fares?.length)) {
    out.push(el('p', 'fares__note', res?.error ? `Die DB liefert die Tarife gerade nicht (${res.error}).`
      : 'Die DB nennt für diese Verbindung gerade keine Tarife. '
      + 'Oft ist das nur eine leere Antwort – zuklappen und wieder aufklappen fragt neu. '
      + 'Bleibt es leer, verkauft die DB diese Verbindung wohl nicht selbst.'));
    if (!fares.length) {
      out.push(...sbbHinweis(sbb));
      return out;
    }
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
      // In Franken, wie die SBB ihn verlangt - umgerechnet sähe er wie ein
      // zweiter Preis für dasselbe Billett aus.
      if (f.sbb) li.append(el('span', 'fares__cond fares__cond--sbb', `bei der SBB ${originalMoney(f.sbb.amount, f.sbb.currency || 'CHF')}`));
      if (f.nurSbb && f.card === 'HTA') li.append(el('span', 'fares__disc', 'mit Halbtax'));
      const bed = (f.conditions || []).map((c) => c.text).filter(Boolean);
      if (bed.length) li.append(el('span', 'fares__cond', bed.join(' · ')));
      if (f.discountNote) li.append(el('span', 'fares__disc', f.discountNote));
      list.append(li);
    }
    out.push(list);
  }

  out.push(...sbbHinweis(sbb));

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

  // Bedingungen (Kontingente, nicht eingerechnete Abos) stehen im
  // Info-Dialog (v2.0). Nur der Hinweis auf eigene Abos bleibt kurz hier,
  // weil er die Zahlen darüber direkt betrifft.
  if (journey.price?.source === 'db+abo') {
    out.push(el('p', 'fares__source', sbb
      ? 'In den Preisen der DB sind Halbtax, GA, Vorteilscard und KlimaTicket nicht eingerechnet.'
      : 'Halbtax, GA, Vorteilscard und KlimaTicket sind hier nicht eingerechnet.'));
  }
  return out;
}

/** Was zur SBB zu sagen ist, wenn unter den Tarifen kein Preis von ihr steht. */
function sbbHinweis(sbb) {
  if (!sbb || sbb.fares?.length) return [];
  return [el('p', 'fares__source', sbb.laedt ? 'Lade Preis der SBB …'
    : sbb.ga ? 'Mit dem GA ist diese Fahrt frei.'
      : `Die Schweizer Preisauskunft nennt hierfür gerade keinen Preis${sbb.error ? ` (${sbb.error})` : ''}.`)];
}
