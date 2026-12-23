/**
 * Zeiten und Halte eines Abschnitts, Bereitstellung.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { formatTime } from '../scoring.js';
import { wantsInbound, inboundFor, inboundText } from '../inbound.js';
import { el } from './util.js';
import { platformLabel } from './platform.js';

/** Differenz zweier ISO-Zeitpunkte in Minuten, null wenn unbekannt. */
export function lateBy(plannedIso, actualIso) {
  const a = Date.parse(plannedIso || '');
  const b = Date.parse(actualIso || '');
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  // In angezeigten Minuten: 7:59:00 und 7:59:40 sind beide "7:59".
  return Math.floor(b / 60000) - Math.floor(a / 60000);
}

/**
 * Uhrzeit eines Abschnitts, bei Abweichung Plan durchgestrichen plus Ist.
 * `base` ist die Abfahrt der ganzen Verbindung: liegt der Abschnitt an
 * einem späteren Tag, steht „+1" dahinter.
 */
export function appendLegTime(line, plan, real, base) {
  const p = formatTime(plan);
  const r = real ? formatTime(real) : null;
  if (!r || r === p) {
    line.append(el('span', 'leg__time', p));
  } else {
    line.append(el('span', 'leg__time leg__time--planned', p));
    const frueh = Date.parse(real) < Date.parse(plan);
    line.append(el('span', 'leg__time leg__time--real' + (frueh ? ' is-early' : ''), r));
  }
  appendDayShift(line, base, real || plan, 'leg__day');
}

/**
 * Kalendertage zwischen zwei Zeitpunkten, in Ortszeit wie formatTime().
 *
 * MEHRTÄGIGE REISEN. München–Sofia fährt 08:12 ab und kommt am nächsten Tag
 * 18:40 an. Ohne Tagesangabe las sich das als zehn Stunden - zusammen mit
 * der früher abgeschnittenen Dauer sah die Verbindung aus wie ein Wunder.
 */
export function dayShift(base, iso) {
  const a = new Date(base);
  const b = new Date(iso);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  const tag = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((tag(b) - tag(a)) / 86400000);
}

/** Hängt „+1", „+2" … an, wenn `iso` an einem späteren Tag liegt als `base`. */
export function appendDayShift(parent, base, iso, cls) {
  const n = base && iso ? dayShift(base, iso) : 0;
  if (n <= 0) return;
  const d = el('span', cls, `+${n}`);
  d.title = n === 1 ? 'am nächsten Tag' : `${n} Tage später`;
  parent.append(d);
}

/**
 * Welche Haltlisten aufgeklappt sind. Am Abschnitt selbst lässt sich das
 * nicht merken: die Reisen-Ansicht liest ihre Verbindungen bei jedem Zeichnen
 * frisch aus dem Speicher, und die Live-Aktualisierung zeichnet neu.
 */
export const offeneHalte = new Set();
export const halteKey = (leg) => `${leg.category || ''}${leg.trainNumber || leg.line || ''}|${leg.departure || ''}`;

/**
 * Ab so vielen Minuten ist ein Halt unterwegs auffällig. Meist steht er so
 * im Fahrplan, weil gebaut wird: der EC 98 fährt im Oktober 2026 schon um
 * 16:31 statt 16:52 in München ab und wartet dafür 20 Minuten in Buchloe.
 * Einen Grund liefern weder HAFAS noch die DB mit.
 */
export const LONG_DWELL_MIN = 10;
export const LONG_DWELL_HINT = 'Laut Fahrplan ungewöhnlich lang — meist wegen Bauarbeiten oder weil der Zug auf '
  + 'eingleisiger Strecke einen Gegenzug abwartet. Aussteigen ist dort meist möglich, der Zug fährt aber '
  + 'nicht früher.';

/**
 * Die Uhrzeit an einem Halt: Plan, bei Abweichung durchgestrichen und die
 * erwartete Zeit darunter; grün, wenn pünktlich gemeldet. Für die
 * Zwischenhalte der Verbindungen und das Zugfenster der Karte.
 */
export function stopTime(plan, real) {
  const zeit = el('span', 'stop__time');
  zeit.append(el('span', 'stop__plan', formatTime(plan)));
  const spaet = lateBy(plan, real);
  if (spaet != null && spaet !== 0) {
    // Plan UND erwartete Zeit: "+7" allein hieß Kopfrechnen am Bahnsteig.
    zeit.classList.add('is-shifted');
    const ist = el('span', 'stop__real' + (spaet >= 5 ? ' is-bad' : spaet > 0 ? ' is-warn' : ''), formatTime(real));
    ist.title = spaet > 0 ? `${spaet} min später als geplant` : `${-spaet} min früher als geplant`;
    zeit.append(ist);
  } else if (spaet === 0) {
    zeit.classList.add('is-live');
    zeit.title = 'pünktlich laut Echtzeit';
  }
  return zeit;
}

/**
 * Ein Halt als Zeile der senkrechten Liste: Uhrzeit (mit Verspätung, wo
 * bekannt) und Name; im Nerd-Mode Haltezeit und Gleis. `land.last` trägt das
 * Land des vorigen Halts, damit der Grenzübertritt markiert werden kann.
 */
export function stopRow(s, nerd, land) {
  const li = el('li', 'stop');
  if (s.cancelled) li.classList.add('is-cancelled');

  // Ankunft zählt: dann ist man dort. Am Startpunkt eines Flügelzugs
  // gibt es nur die Abfahrt.
  const plan = s.arrival || s.departure;
  const real = s.arrival ? s.arrivalReal : s.departureReal;
  const zeit = stopTime(plan, real);
  li.classList.toggle('is-shifted', zeit.classList.contains('is-shifted'));
  li.append(zeit);
  const name = el('span', 'stop__name', s.name || '?');
  // Grenzübertritt sichtbar machen: daran hängen Tarife und Abos.
  if (s.country && land.last && s.country !== land.last) {
    const b = el('span', 'stop__border', s.country.toUpperCase());
    b.title = `Ab hier ${s.country.toUpperCase()}`;
    name.append(b);
  }
  if (s.country) land.last = s.country;
  // Gleis direkt hinter den Namen, wie bei Ein- und Ausstieg - nicht in
  // die Zeile darunter, wo es bei Verspätung neben der Echtzeit landete.
  if (nerd && s.platform) name.append(platformLabel('stop__platform', s.platform));
  li.append(name);

  const halt = s.arrival && s.departure ? lateBy(s.arrival, s.departure) : null;
  if (halt != null && halt >= LONG_DWELL_MIN) {
    // In beiden Modi: wer 20 Minuten in Buchloe steht, will das vorher wissen.
    const lang = el('span', 'stop__meta stop__meta--long', `${halt} min Aufenthalt`);
    lang.title = LONG_DWELL_HINT;
    li.append(lang);
  }
  if (nerd) {
    const meta = [];
    if (halt != null && halt >= 2 && halt < LONG_DWELL_MIN) meta.push(`${halt} min Halt`);
    if (meta.length) li.append(el('span', 'stop__meta', meta.join(' · ')));
  }
  if (s.cancelled) li.append(el('span', 'stop__meta stop__meta--bad', 'Halt entfällt'));
  return li;
}

/**
 * Zwischenhalte eines Abschnitts, zugeklappt als "12 Zwischenhalte",
 * aufgeklappt untereinander zwischen Ein- und Ausstieg - mit Uhrzeit und,
 * wo bekannt, Verspätung.
 *
 * Im Nerd-Mode zusätzlich Gleis, Haltezeit und der Grenzübertritt. Die
 * Zeiten stehen nicht zur Zierde: zeitlich begrenzte Abos wie das GA Night
 * gelten je Teilstück, ein ECE ab München 17:03 ist in der Schweiz also
 * trotzdem im Fenster.
 */
export function renderStops(leg, state) {
  const stops = leg.stops || [];
  if (stops.length <= 2) return null;
  const mid = stops.slice(1, -1);
  const nerd = state.mode === 'nerd';

  const box = el('details', 'leg__stops');
  const key = halteKey(leg);
  box.open = offeneHalte.has(key);
  box.addEventListener('toggle', () => {
    if (box.open) offeneHalte.add(key);
    else offeneHalte.delete(key);
  });
  const sum = el('summary', 'leg__stops-sum', `${mid.length} Zwischenhalt${mid.length === 1 ? '' : 'e'}`);
  // Ein langer Aufenthalt gehört schon in die zugeklappte Zeile.
  const lang = mid.map((st) => ({ st, h: st.arrival && st.departure ? lateBy(st.arrival, st.departure) : 0 }))
    .filter((x) => x.h >= LONG_DWELL_MIN)
    .sort((a, b) => b.h - a.h)[0];
  if (lang) {
    const hinweis = el('span', 'leg__stops-long', ` · ${lang.h} min Aufenthalt in ${lang.st.name}`);
    hinweis.title = LONG_DWELL_HINT;
    sum.append(hinweis);
  }
  box.append(sum);

  const list = el('ol', 'stops');
  const land = { last: stops[0]?.country || leg.from?.country || '' };
  for (const s of mid) list.append(stopRow(s, nerd, land));
  // IN EINEM RAHMEN MIT INNENABSTAND, nicht mit Außenabstand an der Liste:
  // der rutschte durch den aufklappenden Bereich nach außen - beim Öffnen
  // war er sofort da, beim Schließen erst am Ende weg. Das war der Sprung.
  const rahmen = el('div', 'leg__stops-body');
  rahmen.append(list);
  box.append(rahmen);
  return box;
}

/**
 * BEREITSTELLUNG: Ab wann steht der Zug, der am Einstieg beginnt?
 *
 * Gerade im Regionalverkehr ist das die Frage am Bahnsteig: der RE nach
 * Augsburg beginnt in München, hat vor der Abfahrt keine Echtzeit, und
 * "pünktlich" hieße dort nur "keine Information". Der einfahrende Zug
 * dagegen ist unterwegs und hat eine - geschätzt aus der Gleisbelegung,
 * siehe inbound.js.
 *
 * Nur für Abfahrten der nächsten Stunden: weiter vorn gibt es keine
 * Echtzeit, und der Satz wäre nur ein zweiter Fahrplan. Die Antwort wird
 * eine Minute gemerkt, damit das Neuzeichnen der Liste nicht flackert.
 */
export const READY_WINDOW_MS = 4 * 3600_000;
/** So lange gilt eine Antwort; danach wird beim nächsten Zeichnen neu gefragt. */
export const READY_TTL_MS = 60_000;
export const bereitstellung = new Map(); // halteKey -> {at, link, laden}

export function readyLine(leg, cls) {
  const ab = Date.parse(leg.departure || '');
  if (!wantsInbound(leg) || !(ab - Date.now() < READY_WINDOW_MS)) return null;
  const key = halteKey(leg);
  const p = el('p', cls);
  p.hidden = true;
  p.dataset.ready = key;
  const fuellen = () => {
    const link = bereitstellung.get(key)?.link;
    if (!link) return;
    const z = inboundText(link);
    p.textContent = z.board;
    p.title = z.title;
    p.classList.toggle('is-late', z.late);
    p.hidden = false;
  };
  p.addEventListener('ready', fuellen);

  // Was schon da ist, gleich zeigen - auch wenn es gleich neu geholt wird.
  const da = bereitstellung.get(key);
  fuellen();
  if (!da || (!da.laden && Date.now() - da.at > READY_TTL_MS)) {
    bereitstellung.set(key, { at: Date.now(), link: da?.link ?? null, laden: true });
    inboundFor(leg).then((link) => {
      bereitstellung.set(key, { at: Date.now(), link, laden: false });
      // Dieselbe Karte kann inzwischen neu gezeichnet sein: alle Platzhalter
      // dieses Abschnitts füllen.
      for (const n of document.querySelectorAll(`[data-ready="${CSS.escape(key)}"]`)) n.dispatchEvent(new Event('ready'));
    });
  }
  return p;
}
