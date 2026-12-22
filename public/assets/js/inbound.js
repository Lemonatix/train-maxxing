/**
 * Zubringer: mit welchem Zug kommt der Zug an, der am Einstieg erst beginnt?
 *
 * Ein Zug, der hier beginnt, hat vor der Abfahrt keine Echtzeit - "pünktlich"
 * hieße dort nur "keine Information". Der Server schätzt aus der Gleis-
 * belegung, welcher einfahrende Zug als dieser wieder abfährt (siehe
 * api/lib/Inbound.php); hier wird gefragt und ein Satz daraus gemacht.
 *
 * Eine SCHÄTZUNG, und so steht sie auch da ("vermutlich") - außer am
 * Reisetag die Wagenreihung bestätigt sie: dieselbe Triebzugnummer in
 * beiden Zügen (Server: Inbound::confirm). Sie geht nicht in
 * Benachrichtigungen: eine falsche Meldung "dein Zug kommt zwölf Minuten zu
 * spät" wäre schlimmer als gar keine.
 */
import { api } from './api.js';
import { trainLabel } from './map.js';

/** Gleich wie der Server: eine Antwort je Bahnhof und Viertelstunde. */
const BUCKET_MS = 15 * 60_000;
const TTL_MS = 60_000;
const cache = new Map(); // "station|bucket" -> {at, promise}

const hhmm = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
};

/**
 * Sagt die Ist-Zeit am Einstieg etwas? Eine Abweichung ja. Dieselbe Minute
 * wie der Plan dagegen nicht unbedingt: für Züge, die hier beginnen, liefert
 * HAFAS als "Prognose" einfach die Plan-Zeit - der RE9 München-Augsburg
 * stand so als "pünktlich" da, während sein Zubringer zehn Minuten Verspätung
 * hatte.
 */
function saysSomething(plan, real) {
  if (!real) return false;
  const p = Date.parse(plan || '');
  const r = Date.parse(real);
  return !(Number.isFinite(p) && Number.isFinite(r) && Math.round((r - p) / 60_000) === 0);
}

/**
 * Lohnt die Frage für diesen Abschnitt? Nur Züge mit EVA-Nummer am Einstieg,
 * die noch nicht abgefahren sind und dort keine aussagekräftige Ist-Zeit
 * haben. Ob der Zug wirklich hier beginnt, entscheidet der Server.
 *
 * @param {object} leg      Abschnitt der Verbindung
 * @param {?object} run     nachgeladener Zuglauf, falls schon da
 */
export function wantsInbound(leg, run = null) {
  if (!leg || leg.mode === 'walk' || !/^\d{7}$/.test(String(leg.from?.id || ''))) return false;
  const ab = Date.parse(leg.departure || '');
  if (!Number.isFinite(ab) || Date.now() > ab + 2 * 60_000) return false;
  if (saysSomething(leg.departure, leg.departureReal)) return false;
  const ein = (run?.stops || []).find((s) => String(s.id || '') === String(leg.from.id))
    || (run?.stops || []).find((s) => s.name === leg.from.name);
  return !saysSomething(ein?.departure, ein?.departureReal);
}

/**
 * DER ZUBRINGER WARTET. Je Treffer eine Frage an mehrere Bahnhofstafeln:
 * sechs auf einmal belegten alle Verbindungen des Browsers, und "nächste
 * Fahrt dieser Linie" kam erst nach ihnen dran - zehn Sekunden statt einer
 * halben. Jetzt höchstens zwei zugleich, und erst nach allem, was gerade
 * angestoßen wird.
 */
const ZUGLEICH = 2;
let laufend = 0;
const warteschlange = [];
function weiter() {
  while (laufend < ZUGLEICH && warteschlange.length) {
    laufend++;
    warteschlange.shift()().finally(() => { laufend--; weiter(); });
  }
}
function hintenan(frage) {
  return new Promise((ok, fehler) => {
    warteschlange.push(() => frage().then(ok, fehler));
    setTimeout(weiter, 0);
  });
}

/** Die Antwort des Servers für einen Bahnhof um eine Zeit, kurz gemerkt. */
function linksAt(station, ms) {
  const key = `${station}|${Math.floor(ms / BUCKET_MS)}`;
  let e = cache.get(key);
  if (!e || Date.now() - e.at > TTL_MS) {
    e = {
      at: Date.now(),
      promise: hintenan(() => api.inbound(station, new Date(ms).toISOString())).then((r) => r.links || []).catch(() => []),
    };
    cache.set(key, e);
  }
  return e.promise;
}

/** Der Zubringer zu einem Abschnitt, oder null. Fehler bleiben still. */
export function inboundFor(leg) {
  return inboundAt(String(leg.from.id), leg.departure, leg.trainNumber, leg.line);
}

/**
 * Der Zug, als der ein Zug an seinem STARTBAHNHOF ankam - auch wenn man
 * selbst erst später einsteigt (Zug-Reiter: "kam als ICE 1103").
 */
export async function inboundAt(station, departureIso, trainNumber, line = '') {
  const ab = Date.parse(departureIso || '');
  if (!/^\d{7}$/.test(String(station || '')) || !Number.isFinite(ab)) return null;
  const links = await linksAt(String(station), ab);
  const nr = String(trainNumber || '');
  const minute = Math.floor(ab / 60_000);
  return links.find((l) => nr && l.departure.trainNumber === nr)
    // Ohne passende Nummer (andere Quelle, andere Schreibweise): gleiche
    // Abfahrtsminute und gleiche Linie.
    || links.find((l) => Math.floor(Date.parse(l.departure.planned) / 60_000) === minute
      && l.departure.line && l.departure.line.replace(/\s/g, '') === String(line || '').replace(/\s/g, ''))
    || null;
}

/**
 * WENDET AUF: als welcher Zug es am ZIEL weitergeht - dieselbe Zuordnung
 * wie beim Zubringer, nur von der anderen Seite. Am Reisetag mit der
 * Wagenreihung bestätigt (confidence "units"), sonst geschätzt.
 */
export async function onwardAt(station, arrivalIso, trainNumber) {
  const an = Date.parse(arrivalIso || '');
  const nr = String(trainNumber || '');
  if (!/^\d{7}$/.test(String(station || '')) || !Number.isFinite(an) || !nr) return null;
  const links = await linksAt(String(station), an);
  return links.find((l) => l.inbound?.trainNumber === nr) || null;
}

/** Am Reisetag bestätigt: dieselben Triebzüge laut Wagenreihung. */
const sicher = (link) => link?.confidence === 'units';
const tzTitel = (link) => `Laut Wagenreihung derselbe Triebzug (Tz ${(link.units || []).join(', ')}).`;

/** Der Satz zu "kam als" am Startbahnhof eines Zuges. */
export function cameAsText(link, station) {
  const z = link.inbound;
  const name = trainLabel({ category: z.category, line: z.line, trainNumber: z.trainNumber, name: z.name });
  const zeit = hhmm(z.real || z.planned);
  return {
    text: sicher(link)
      ? `Kam in ${station} als ${name} aus ${z.from} an (${zeit})`
      : `Kam in ${station} vermutlich als ${name} aus ${z.from} an (${zeit})`,
    title: sicher(link) ? tzTitel(link)
      : 'Geschätzt aus der Gleisbelegung. Am Reisetag prüft die Wagenreihung, ob es dasselbe Fahrzeug ist.',
  };
}

/** Der Satz zu "wendet auf". */
export function onwardText(link, station) {
  const d = link.departure;
  const name = trainLabel({ category: d.category, line: d.line, trainNumber: d.trainNumber, name: d.name });
  const ziel = d.to ? ` nach ${d.to}` : '';
  return {
    text: sicher(link)
      ? `Wendet in ${station} auf ${name}${ziel}, ab ${hhmm(d.planned)}`
      : `Fährt in ${station} vermutlich weiter als ${name}${ziel}, ab ${hhmm(d.planned)}`,
    title: sicher(link) ? tzTitel(link)
      : 'Geschätzt aus der Gleisbelegung: der Zug, der danach an diesem Gleis beginnt. Am Reisetag prüft die Wagenreihung, ob es dasselbe Fahrzeug ist.',
  };
}

/**
 * So lange nach der Ankunft, bis man einsteigen kann: erst steigen die
 * Fahrgäste des einfahrenden Zuges aus. In der Regionalbahn geht das
 * schnell, zwei Minuten sind eine vorsichtige Schätzung.
 */
const BOARD_AFTER_MIN = 2;
/** Ab so viel Wartezeit am Gleis keine Einsteige-Zeit mehr versprechen. */
const LONG_WAIT_MIN = 20;

/**
 * Der Satz dazu.
 *
 * `text` ist die ausführliche Fassung (Live-Verfolgung, Zuglauf), `board`
 * die kurze für die Trefferkarte: ab wann man einsteigen kann.
 *
 * @returns {{text: string, board: string, late: boolean, title: string}}
 */
export function inboundText(link) {
  const z = link.inbound;
  const name = trainLabel({ category: z.category, line: z.line, trainNumber: z.trainNumber, name: z.name });
  const an = z.real || z.planned;
  const schonDa = Date.parse(an) <= Date.now();
  const verspaetung = z.delay > 0 ? ` (+${z.delay})` : '';
  const verm = sicher(link) ? '' : 'vermutlich ';
  let text = schonDa
    ? `Steht ${verm}schon da — kam als ${name} aus ${z.from} um ${hhmm(an)}`
    : `Kommt ${verm}als ${name} aus ${z.from} um ${hhmm(z.planned)}${verspaetung}`;
  if (!schonDa && !z.real) text += ' nach Fahrplan';
  if (link.expectedDeparture) text += ` — Abfahrt wohl erst gegen ${hhmm(link.expectedDeparture)}`;

  // Steht der Zug lange vor der Abfahrt da, wird er oft abgeschlossen oder
  // zum Reinigen abgestellt - dann keine Einsteige-Zeit versprechen, nur
  // sagen, ab wann er am Gleis ist.
  const herkunft = `${name} aus ${z.from}`;
  const bereitAb = Date.parse(an) + BOARD_AFTER_MIN * 60_000;
  const lange = Date.parse(link.departure?.planned || '') - bereitAb > LONG_WAIT_MIN * 60_000;
  let board;
  if (schonDa) {
    board = `Steht ${verm}schon am Gleis · kam als ${herkunft}`;
  } else {
    board = (lange ? `Zug ${verm}ab ca. ${hhmm(new Date(bereitAb).toISOString())} am Gleis`
      : `Einsteigen ${verm}ab ca. ${hhmm(new Date(bereitAb).toISOString())}`)
      + ` · kommt als ${herkunft} um ${hhmm(an)}${verspaetung}${z.real ? '' : ' (Fahrplan)'}`;
  }
  if (link.expectedDeparture) board += ` · Abfahrt wohl erst ${hhmm(link.expectedDeparture)}`;
  return {
    text,
    board,
    late: Boolean(link.expectedDeparture),
    title: sicher(link) ? tzTitel(link)
      : 'Geschätzt aus der Gleisbelegung: der Zug, der vorher an diesem Gleis ankommt und hier endet. '
      + 'Am Reisetag prüft die Wagenreihung, ob es dasselbe Fahrzeug ist.'
      + (link.confidence === 'line' ? ' Ohne Gleisangabe nur über die Linie zugeordnet.' : ''),
  };
}
