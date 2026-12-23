/**
 * GELD ZURÜCK: eine Stunde oder mehr zu spät am Ziel, und die Bahn schuldet
 * 25 % des Fahrpreises, ab zwei Stunden 50 %. Beantragen muss man selbst,
 * und dafür braucht es Angaben, die man drei Wochen später nicht mehr weiß.
 *
 * Hier werden sie festgehalten: Zug, geplante und echte Ankunft, Preis. Der
 * Kasten steht im Tab Reisen, bis man ihn abhakt, auch wenn die Reise selbst
 * längst aus der Liste verschwunden ist.
 *
 * REGELN, nachgelesen im Dezember 2026 (bahn.de, eba.bund.de, EU-Verordnung
 * 2021/782): Anspruch ab 60 min Verspätung am ZIEL der Fahrkarte; Antrag bis
 * zwölf Monate nach der Reise; unter 4 € wird nichts ausgezahlt. Zeitkarten
 * haben Pauschalen, das steht dabei, gerechnet wird damit nicht.
 *
 * Nur auf dem Gerät, und verschlüsselt im Abgleich (sync.js).
 */
import { trainLabel } from '../map.js';
import { arrivalOf, isPast, tripKey, trips } from '../trips.js';
import { RIGHTS, RIGHTS_LINKS, el } from '../live/util.js';
import { landVon, logbuch } from './logbuch.js';

const KEY = 'train-maxxing:geldzurueck';
const AB_MIN = 60;
const MINDESTENS_EUR = 4;
const listeners = new Set();
const LAND = { Deutschland: 'de', Österreich: 'at', Schweiz: 'ch' };

const uhr = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const datum = (ms) => new Date(ms).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const euro = (v) => `${v.toFixed(2).replace('.', ',')} €`;
const minuten = (a, b) => Math.floor(b / 60_000) - Math.floor(a / 60_000);

export const anteil = (min) => RIGHTS.find((r) => min >= r.min)?.share ?? 0;

/** Zwölf Monate nach der Reise. */
export function frist(ms) {
  const d = new Date(ms);
  d.setFullYear(d.getFullYear() + 1);
  return d.getTime();
}

/** Ein Fall aus einer Verbindung. `an`: die echte Ankunft in ms. */
export function fallVon(journey, an) {
  const zuege = (journey?.legs || []).filter((l) => l.mode === 'train');
  if (!zuege.length || !Number.isFinite(an)) return null;
  const [a, b] = [zuege[0], zuege[zuege.length - 1]];
  const [ab, plan] = [Date.parse(a.departure || ''), Date.parse(b.arrival || '')];
  if (!Number.isFinite(ab) || !Number.isFinite(plan)) return null;
  const preis = journey.price;
  return {
    k: tripKey(journey), ab, plan, an, von: a.from?.name || '?', nach: b.to?.name || '?',
    zuege: zuege.map((l) => trainLabel(l)),
    umstiege: zuege.slice(1).map((l) => l.from?.name).filter(Boolean),
    // Nur ein echter Preis: eine Schätzung wäre im Antrag falsch.
    preis: preis && !preis.estimated && !preis.covered && preis.amount > 0 && (preis.currency || 'EUR') === 'EUR' ? preis.amount : null,
    laender: [...new Set(zuege.flatMap((l) => [landVon(l.from), landVon(l.to)]).map((x) => LAND[x]).filter(Boolean))],
    stand: 'offen',
  };
}

/** Was es gibt: Prozent, Betrag und ob er ausgezahlt wird. */
export function anspruch(fall) {
  const min = minuten(fall.plan, fall.an);
  const share = anteil(min);
  const betrag = share && fall.preis ? Math.round(fall.preis * share) / 100 : null;
  return { min, share, betrag, zuWenig: betrag != null && betrag < MINDESTENS_EUR };
}

/** Die Angaben für den Antrag als Text zum Kopieren. */
export function antragText(fall) {
  const { min, share, betrag } = anspruch(fall);
  return [
    `Reisedatum: ${datum(fall.ab)}`,
    `Von: ${fall.von}`,
    `Nach: ${fall.nach}`,
    `Geplante Abfahrt: ${uhr(fall.ab)}`,
    `Geplante Ankunft: ${uhr(fall.plan)}`,
    `Tatsächliche Ankunft: ${datum(fall.an) !== datum(fall.plan) ? `${datum(fall.an)} ` : ''}${uhr(fall.an)}`,
    `Verspätung am Ziel: ${min} Minuten`,
    `Züge: ${fall.zuege.join(', ')}`,
    ...(fall.umstiege?.length ? [`Umstieg in: ${fall.umstiege.join(', ')}`] : []),
    ...(fall.preis ? [`Fahrpreis: ${euro(fall.preis)}`] : []),
    ...(share ? [`Entschädigung: ${share} %${betrag != null ? ` = ${euro(betrag)}` : ''}`] : []),
  ].join('\n');
}

// --- Speicher -----------------------------------------------------------------

function lies() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return Array.isArray(v?.items) ? v.items.filter((x) => x?.k && Number.isFinite(x.plan) && Number.isFinite(x.an)) : [];
  } catch { return []; }
}
function schreib(items) {
  const jetzt = Date.now();
  try { localStorage.setItem(KEY, JSON.stringify({ items: items.filter((x) => frist(x.plan) > jetzt) })); } catch { return; }
  for (const fn of listeners) fn();
}

/** Je Reise gilt, was zuletzt geändert wurde. */
export function mergeGeld(a, b) {
  const m = new Map();
  for (const x of [...(a?.items || []), ...(b?.items || [])]) {
    const alt = x?.k && m.get(x.k);
    if (x?.k && (!alt || (x.at || 0) > (alt.at || 0))) m.set(x.k, x);
  }
  return { items: [...m.values()].sort((x, y) => x.plan - y.plan || (x.k < y.k ? -1 : 1)) };
}
export const geldSignature = (st) => JSON.stringify((st?.items || []).map((x) => `${x.k}${x.at || 0}${x.stand}`).sort());

export const geldZurueck = {
  all: lies,
  offen: () => lies().filter((x) => x.stand === 'offen' && anteil(minuten(x.plan, x.an)) > 0),
  hat: (k) => lies().some((x) => x.k === k),

  /** Anlegen. Was schon erledigt oder weggelegt ist, kommt nicht wieder; eine spätere Ankunft zählt nach. */
  note(fall, { selbst = false } = {}) {
    if (!fall || (!selbst && minuten(fall.plan, fall.an) < AB_MIN)) return false;
    const items = lies();
    const alt = items.find((x) => x.k === fall.k);
    if (alt && !selbst && (alt.stand !== 'offen' || alt.selbst || alt.an >= fall.an)) return false;
    const neu = { ...fall, preis: fall.preis ?? alt?.preis ?? null, at: Date.now(), ...(selbst ? { selbst: true } : {}) };
    schreib([...items.filter((x) => x !== alt), neu]);
    return true;
  },
  aendere(k, felder) {
    schreib(lies().map((x) => (x.k === k ? { ...x, ...felder, at: Date.now() } : x)));
  },

  /** Die verfolgte Fahrt ist angekommen: verglichen mit der ursprünglich geplanten Ankunft. */
  noteLive(live) {
    const an = live.arrivedAt?.();
    const spaet = live.destinationDelay?.();
    if (live.journey?.shared || !Number.isFinite(an) || !(spaet >= AB_MIN)) return;
    // Umdisponiert: Fahrkarte und Preis gehören zur ersten Wahl.
    let gebucht = live.journey;
    while (gebucht.original) gebucht = gebucht.original;
    const f = fallVon(live.journey, an);
    if (f) this.note({ ...f, k: tripKey(gebucht), preis: fallVon(gebucht, an)?.preis ?? null, plan: an - spaet * 60_000 });
  },

  /** Gemerkte Reisen und Logbuch durchsehen. */
  sammle(now = Date.now()) {
    for (const t of trips.all()) {
      if (t.arrived && isPast(t, now) && !t.journey.legs.some((l) => l.cancelled)) this.note(fallVon(t.journey, arrivalOf(t)));
    }
    for (const x of logbuch.all()) {
      if (!(x.spaet >= AB_MIN) || this.hat(x.k)) continue;
      const an = Date.parse(x.an);
      this.note({
        k: x.k, ab: Date.parse(x.ab), plan: an - x.spaet * 60_000, an, von: x.von, nach: x.nach, zuege: x.z.map((z) => z.n), umstiege: [],
        preis: null, laender: (x.l || []).map((l) => LAND[l]).filter(Boolean), stand: 'offen',
      });
    }
  },

  snapshot: () => ({ items: lies() }),
  adopt: (st) => schreib(st.items || []),
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};

// --- Anzeige --------------------------------------------------------------------

const knopf = (text, fn, cls = 'live-btn') => {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
  return b;
};

function fallKarte(f) {
  const { min, share, betrag, zuWenig } = anspruch(f);
  const li = el('li', 'geld__fall');
  li.append(el('small', null, `${datum(f.ab)} · ${f.zuege.join(', ')} · ${f.von} → ${f.nach}`));
  li.append(el('strong', null, betrag != null ? `${euro(betrag)} zurück` : `${share} % des Fahrpreises zurück`));
  li.append(el('p', null, `Geplant ${uhr(f.plan)}, angekommen ${uhr(f.an)}, also ${min} min zu spät.`
    + (betrag != null ? ` Das sind ${share} % von ${euro(f.preis)}.` : '')
    + (zuWenig ? ` Unter ${MINDESTENS_EUR} € zahlt die Bahn nichts aus.` : '')));

  const preis = el('label', 'geld__preis', 'Was hat dein Ticket gekostet?');
  const feld = el('input');
  Object.assign(feld, { type: 'text', inputMode: 'decimal', placeholder: 'z. B. 49,90', value: f.preis ? f.preis.toFixed(2).replace('.', ',') : '' });
  feld.addEventListener('click', (e) => e.stopPropagation());
  feld.addEventListener('change', () => {
    const v = Number.parseFloat(feld.value.replace(/[^\d,.]/g, '').replace(',', '.'));
    geldZurueck.aendere(f.k, { preis: v > 0 && v < 5000 ? Math.round(v * 100) / 100 : null });
  });
  const euroFeld = el('span', 'geld__euro');
  euroFeld.append(feld, '€');
  preis.append(euroFeld);
  li.append(preis);

  const reihe = el('div', 'geld__reihe');
  const laender = f.laender?.length ? f.laender : ['de'];
  for (const l of laender) {
    const [name, href] = RIGHTS_LINKS[l];
    const a = el('a', 'live-btn', laender.length > 1 ? `Antrag bei ${name}` : 'Zum Antrag');
    Object.assign(a, { href, target: '_blank', rel: 'noopener noreferrer' });
    a.addEventListener('click', (e) => e.stopPropagation());
    reihe.append(a);
  }
  reihe.append(knopf('Angaben kopieren', async (b) => {
    try { await navigator.clipboard.writeText(antragText(f)); b.textContent = 'Kopiert'; } catch { b.textContent = 'Kopieren ging nicht'; }
    setTimeout(() => { b.textContent = 'Angaben kopieren'; }, 2500);
  }));
  reihe.append(knopf('Beantragt', () => geldZurueck.aendere(f.k, { stand: 'beantragt' })));
  reihe.append(knopf('Nicht nötig', () => geldZurueck.aendere(f.k, { stand: 'weg' })));
  li.append(reihe, el('small', null, `Beantragen kannst du bis ${datum(frist(f.plan))}.`));
  return li;
}

/** Der Kasten im Tab Reisen, oder null. */
export function geldKarte() {
  const offen = geldZurueck.offen().sort((a, b) => b.plan - a.plan);
  if (!offen.length) return null;
  const box = el('section', 'geld');
  box.append(el('h3', 'trips__alerts-title', 'Geld zurück'));
  const ul = el('ul', 'geld__liste');
  for (const f of offen) ul.append(fallKarte(f));
  box.append(ul, el('p', 'geld__hin', 'Es zählt die Ankunft am Ziel deiner Fahrkarte. Bei Hin- und Rückfahrkarten zählt der Preis der betroffenen Richtung. Mit Zeitkarte, Deutschlandticket oder BahnCard 100 gelten feste Pauschalen statt Prozent.'));
  return box;
}

/** Formulare, die offen bleiben sollen, wenn die Liste neu gezeichnet wird. */
const formulare = new Map();

/**
 * "Später angekommen?" an einer vergangenen Reise: Fiel ein Zug aus oder war
 * der Anschluss weg, kennt niemand die echte Ankunft außer dir.
 */
export function spaeterZeile(trip) {
  if (geldZurueck.hat(trip.key)) return null;
  const f = fallVon(trip.journey, arrivalOf(trip));
  if (!f) return null;
  let box = formulare.get(trip.key);
  if (box) return box;
  box = el('details', 'geld__selbst');
  box.addEventListener('click', (e) => e.stopPropagation());
  box.append(el('summary', null, 'Später angekommen?'));
  const label = el('label', 'geld__preis', 'Echte Ankunft am Ziel');
  const feld = el('input');
  const lokal = new Date(f.an - new Date(f.an).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  Object.assign(feld, { type: 'datetime-local', value: lokal, min: lokal.slice(0, 10) + 'T00:00' });
  label.append(feld);
  const antwort = el('p', 'geld__hin');
  box.append(label, knopf('Prüfen', () => {
    const an = Date.parse(feld.value);
    const min = Number.isFinite(an) ? minuten(f.plan, an) : null;
    if (min == null || min > 48 * 60) { antwort.textContent = 'Bitte Tag und Uhrzeit der Ankunft eintragen.'; return; }
    if (!anteil(min)) { antwort.textContent = `Das sind ${Math.max(0, min)} min. Entschädigung gibt es ab ${AB_MIN} min.`; return; }
    formulare.delete(trip.key);
    geldZurueck.note({ ...f, an }, { selbst: true });
  }), antwort);
  formulare.set(trip.key, box);
  return box;
}
