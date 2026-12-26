/**
 * Gemerkte Reisen.
 *
 * WOZU: Die Verbindung für Freitag sucht man am Dienstag aus - und am Freitag
 * wieder, weil sie nirgends steht. Ein Stern an der Verbindung legt sie hier
 * ab: mit Zügen, Gleisen und Preis, so wie sie gefunden wurde. Am Reisetag
 * lässt sie sich direkt verfolgen, ohne neue Suche.
 *
 * IN DIESEM BROWSER, wie die Favoriten (favorites.js) - und auf Wunsch über
 * einen Sync-Code auf weiteren Geräten, ohne Konto (sync.js). Damit eine
 * gelöschte Reise beim Abgleich nicht vom anderen Gerät zurückkommt, merkt
 * sich die Liste auch, was gelöscht wurde und wann.
 *
 * Gespeichert wird die Verbindung mit Halten, aber ohne die Linie für die
 * Karte (die macht sie zehnmal größer und kommt bei der Verfolgung ohnehin neu). Vergangene Reisen bleiben
 * eine Woche sichtbar - für Fahrgastrechte und Spesenabrechnung -, dann
 * räumt die App sie weg.
 */

const KEY = 'train-maxxing:trips';
/** Gelöschte Reisen: key -> Zeitpunkt. Nur für den Abgleich. */
const REMOVED_KEY = 'train-maxxing:trips-removed';
/** So lange zählt eine Löschung - länger liegt kein Gerät ungeglichen herum. */
const REMOVED_KEEP_MS = 60 * 86400_000;
const MAX_TRIPS = 40;
/** So lange nach der Ankunft steht eine Reise noch unter "Vergangen". */
const KEEP_AFTER_MS = 7 * 86400_000;

const listeners = new Set();

/** Nur, was Anzeige und Verfolgung brauchen. Wie shareSlim() im Backend. */
const JOURNEY_KEYS = ['id', 'departure', 'arrival', 'departureReal', 'arrivalReal', 'durationMin',
  'changes', 'countries', 'legs', 'source', 'trains', 'price', 'co2',
  // Für dieselbe Karte wie in der Trefferliste: Buchungslinks und
  // Pünktlichkeit der Züge (Abzeichen und Reiter "Pünktlichkeit").
  'shops', 'history'];
const LEG_KEYS = ['mode', 'kind', 'jid', 'dbJourneyId', 'category', 'categoryName', 'line', 'trainNumber',
  'name', 'direction', 'operator', 'from', 'to', 'stops', 'departure', 'arrival', 'departureReal',
  'arrivalReal', 'durationMin', 'cancelled', 'transferMin', 'distance',
  // Fußwege: ohne changesPlace blendete die Anzeige sie bei gemerkten Reisen
  // aus, ohne die beiden "ca."-Merker stand die Schätzung als genaue Angabe da.
  'changesPlace', 'durationEstimated', 'distanceEstimated',
  // Baureihe (Wagenreihung oder gelernt): ohne sie fehlte in den Reisen
  // das "ICE 4" am Zug, das die Trefferliste zeigte.
  'series', 'seriesName', 'seriesLearned', 'transferWalkSec',
  // Auslastungsprognose der DB, für das Abzeichen auf der Karte.
  'occupancy'];

// `private`: Koordinaten einer Person, siehe hereLocation() in app.js.
const LOC_KEYS = ['id', 'name', 'kind', 'lat', 'lon', 'country', 'private'];

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));

/** Länge eines Linienzugs [[lat, lon], …] in Metern. */
export function lineMeters(pts) {
  let m = 0;
  for (let i = 1; i < (pts?.length || 0); i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const p1 = (a[0] * Math.PI) / 180;
    const p2 = (b[0] * Math.PI) / 180;
    const h = Math.sin((p2 - p1) / 2) ** 2
      + Math.cos(p1) * Math.cos(p2) * Math.sin((((b[1] - a[1]) * Math.PI) / 180) / 2) ** 2;
    m += 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  return m;
}

/** Eine Verbindung auf das Nötige gekürzt, zum Speichern und Abgleichen. */
export function slimJourney(journey) {
  const j = pick(journey, JOURNEY_KEYS);
  j.legs = (journey.legs || []).map((l) => {
    const leg = pick(l, LEG_KEYS);
    // Den Fußweg auf der Straße mit: er ist kurz und sonst auf der Karte
    // nur eine gerade Linie. Streckenverläufe der Züge bleiben weg - die
    // sind groß und kommen bei Bedarf neu (loadLines).
    if (l.mode === 'walk' && Array.isArray(l.geometry) && l.geometry.length <= 200) leg.geometry = l.geometry;
    // Aber ihre LÄNGE bleibt: sonst stand in den Reisen „ca. 270 km“, wo
    // die Trefferliste 331 km zeigte (journeyKm in map.js).
    if (l.mode === 'train' && Array.isArray(l.geometry) && l.geometry.length > 1) leg.railMeters = Math.round(lineMeters(l.geometry));
    else if (l.railMeters > 0) leg.railMeters = l.railMeters;
    return leg;
  });
  return j;
}

/**
 * Woran man dieselbe Reise wiedererkennt. Die `id` der Verbindung reicht
 * nicht immer: sie bezeichnet bei manchen Quellen eine Antwort, nicht eine
 * Fahrt. Abfahrt plus Züge ist eindeutig genug.
 */
export function tripKey(journey) {
  const zuege = (journey.legs || [])
    .filter((l) => l.mode !== 'walk')
    .map((l) => `${l.category || ''}${l.trainNumber || l.line || ''}`)
    .join('+');
  return `${String(journey.departure || '').slice(0, 16)}|${zuege}`;
}

function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((t) => t?.journey?.legs?.length) : [];
  } catch {
    return [];
  }
}

function readRemoved() {
  try {
    const v = JSON.parse(localStorage.getItem(REMOVED_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function writeRemoved(map) {
  const grenze = Date.now() - REMOVED_KEEP_MS;
  const frisch = Object.fromEntries(Object.entries(map).filter(([, t]) => Date.parse(t) > grenze));
  try { localStorage.setItem(REMOVED_KEY, JSON.stringify(frisch)); } catch { /* dann nicht */ }
}

function forget(key) {
  writeRemoved({ ...readRemoved(), [key]: new Date().toISOString() });
}

/**
 * Zwei Stände zusammenführen: alle Reisen beider Seiten, außer denen, die
 * NACH dem Merken gelöscht wurden. Wer eine Reise löscht und später wieder
 * merkt, hat sie danach wieder - das neuere Merken gewinnt.
 *
 * @param {{trips: object[], removed: Object<string,string>}} a
 * @param {{trips: object[], removed: Object<string,string>}} b
 */
export function mergeTrips(a, b) {
  const removed = { ...(a.removed || {}) };
  for (const [k, t] of Object.entries(b.removed || {})) {
    if (!removed[k] || Date.parse(t) > Date.parse(removed[k])) removed[k] = t;
  }
  const byKey = new Map();
  for (const t of [...(a.trips || []), ...(b.trips || [])]) {
    if (!t?.key || !t.journey?.legs?.length) continue;
    const alt = byKey.get(t.key);
    if (!alt || Date.parse(t.savedAt || 0) > Date.parse(alt.savedAt || 0)) byKey.set(t.key, t);
  }
  // Abgelaufene gleich weglassen: sonst brächte der Abgleich zurück, was
  // all() eben aufgeräumt hat, und beide Seiten schaukelten sich hoch.
  const jetzt = Date.now();
  const list = [...byKey.values()]
    .filter((t) => arrivalOf(t) + KEEP_AFTER_MS > jetzt)
    .filter((t) => !removed[t.key] || Date.parse(t.savedAt || 0) > Date.parse(removed[t.key]))
    .sort((x, y) => Date.parse(x.savedAt || 0) - Date.parse(y.savedAt || 0))
    .slice(-MAX_TRIPS);
  return { trips: list, removed };
}

/** Kurzer Fingerabdruck eines Stands: welche Reisen, welche Löschungen. */
export function tripsSignature(state) {
  const t = (state.trips || []).map((x) => `${x.key}@${x.savedAt}`).sort();
  const r = Object.entries(state.removed || {}).map(([k, v]) => `${k}@${v}`).sort();
  return JSON.stringify([t, r]);
}

function write(list) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Voller Speicher: die ältesten vergangenen Reisen opfern und es noch
    // einmal versuchen, statt die neue still zu verlieren.
    try { localStorage.setItem(KEY, JSON.stringify(list.slice(-Math.floor(MAX_TRIPS / 2)))); } catch { /* dann nicht */ }
  }
  for (const fn of listeners) fn();
}

/**
 * Ankunft einer gemerkten Reise als Zeitstempel - die späteste, die bekannt
 * ist. Die Ist-Zeit aus der Suche ist oft Stunden alt; eine Stunde
 * Verspätung, die erst unterwegs dazukam, kennt nur die Echtzeit, die
 * noteArrival() nachträgt.
 */
export function arrivalOf(trip) {
  const plan = Date.parse(trip.journey.arrival || '');
  const real = Date.parse(trip.journey.arrivalReal || '');
  const t = Math.max(Number.isFinite(plan) ? plan : 0, Number.isFinite(real) ? real : 0);
  return t;
}

/**
 * So lange nach der (bekannten) Ankunft gilt eine Reise noch als laufend.
 * Ohne Echtzeit weiß niemand, ob der Zug nicht doch später ist - und wer
 * noch drinsitzt, soll seine Reise nicht unter "Vergangen" suchen müssen.
 */
export const PAST_GRACE_MS = 20 * 60_000;
/** Ist die Ankunft gemeldet (noteArrival), genügt so lange "Reise beendet". */
export const ARRIVED_GRACE_MS = 5 * 60_000;

/** Ist die Reise vorbei? */
export function isPast(trip, now = Date.now()) {
  if (trip.arrived) return Date.parse(trip.journey.arrivalReal || '') + ARRIVED_GRACE_MS < now;
  return arrivalOf(trip) + PAST_GRACE_MS < now;
}

export const trips = {
  /** Alle Reisen, nach Abfahrt sortiert; abgelaufene sind schon weg. */
  all() {
    const jetzt = Date.now();
    const list = read();
    const frisch = list.filter((t) => arrivalOf(t) + KEEP_AFTER_MS > jetzt);
    if (frisch.length !== list.length) write(frisch);
    return frisch.sort((a, b) => Date.parse(a.journey.departure) - Date.parse(b.journey.departure));
  },

  has(journey) {
    const k = tripKey(journey);
    return read().some((t) => t.key === k);
  },

  /**
   * Merken oder vergessen.
   *
   * @param {object} journey die Verbindung, wie die Trefferliste sie hat
   * @param {object} ctx     Suchkontext: from, to, travelClass, discounts
   * @returns {boolean} ob sie jetzt gemerkt ist
   */
  toggle(journey, ctx = {}) {
    const k = tripKey(journey);
    const list = read();
    const i = list.findIndex((t) => t.key === k);
    if (i >= 0) {
      list.splice(i, 1);
      forget(k);
      write(list);
      return false;
    }
    list.push({
      key: k,
      savedAt: new Date().toISOString(),
      journey: slimJourney(journey),
      // Was zur Suche gehörte - für "Neu suchen" und die Abo-Preise.
      from: ctx.from ? pick(ctx.from, LOC_KEYS) : null,
      to: ctx.to ? pick(ctx.to, LOC_KEYS) : null,
      travelClass: ctx.travelClass || 2,
      discounts: ctx.discounts || [],
    });
    write(list.slice(-MAX_TRIPS));
    return true;
  },

  /**
   * Fehlende Angaben aus einer neuen Suche nachtragen: Taucht eine gemerkte
   * Reise wieder auf, übernimmt sie die Baureihe ihrer Züge. Reisen, die
   * vor diesem Feld gemerkt wurden, zeigen so auch "ICE 4".
   */
  fillFrom(journeys) {
    const list = read();
    if (!list.length || !journeys?.length) return;
    const nachKey = new Map(journeys.map((j) => [tripKey(j), j]));
    let geaendert = false;
    for (const t of list) {
      const neu = nachKey.get(t.key);
      if (!neu) continue;
      const zuege = (neu.legs || []).filter((l) => l.mode === 'train');
      for (const leg of (t.journey.legs || []).filter((l) => l.mode === 'train')) {
        // Gemessen (Wagenreihung am Reisetag) bleibt; gelernt wird ersetzt,
        // wenn die neue Suche etwas Frischeres weiß.
        if (leg.series && leg.seriesLearned == null) continue;
        const gleich = zuege.find((z) => z.trainNumber === leg.trainNumber && z.category === leg.category);
        if (!gleich?.series) continue;
        if (leg.series === gleich.series && (gleich.seriesLearned ?? 0) >= (leg.seriesLearned ?? 0)) continue;
        for (const f of ['series', 'seriesName', 'seriesLearned']) if (gleich[f] !== undefined) leg[f] = gleich[f];
        geaendert = true;
      }
    }
    if (geaendert) write(list);
  },

  /**
   * Die Ist-Ankunft einer gemerkten Reise nachtragen - aus der
   * Live-Verfolgung oder der Echtzeit in der Reisen-Ansicht. Ändert
   * `savedAt` nicht: das ist der Zeitpunkt des Merkens, nach dem der
   * Abgleich entscheidet.
   */
  /**
   * Die Länge der Züge nachtragen, sobald ihr Verlauf geladen ist - für
   * Reisen, die ohne gemerkt wurden (oder vor dieser Änderung).
   */
  /**
   * BAUREIHEN AUFFRISCHEN, ohne neue Suche (action=fleet). Vorher stand an
   * einer gemerkten Reise für immer, was der Server am Tag des Merkens
   * wusste - ICE 562 als ICE 4, obwohl er inzwischen als ICE 3 gelernt war.
   * Gemessenes (Wagenreihung am Reisetag) bleibt; Gelerntes wird ersetzt,
   * und fällt weg, wenn der Server zu dem Zug nichts mehr weiß.
   *
   * @param {string[]} gefragt Schlüssel "ICE562", die gefragt wurden
   * @param {Object<string, {series:string, seriesName:string, age:number, sameDay:boolean}>} wissen
   */
  refreshSeries(gefragt, wissen) {
    const list = read();
    const fragen = new Set(gefragt);
    let geaendert = false;
    for (const t of list) {
      for (const leg of (t.journey.legs || []).filter((l) => l.mode === 'train')) {
        const k = `${String(leg.category || '').toUpperCase()}${leg.trainNumber || ''}`;
        if (!fragen.has(k)) continue;
        if (leg.series && leg.seriesLearned == null) continue; // gemessen
        const w = wissen?.[k];
        if (w?.series) {
          if (leg.series === w.series && leg.seriesLearned === w.age) continue;
          leg.series = w.series;
          leg.seriesName = w.seriesName;
          leg.seriesLearned = w.age;
          leg.seriesLearnedDay = w.sameDay;
          geaendert = true;
        } else if (leg.series) {
          delete leg.series; delete leg.seriesName; delete leg.seriesLearned; delete leg.seriesLearnedDay;
          geaendert = true;
        }
      }
    }
    if (geaendert) write(list);
    return geaendert;
  },

  noteRailMeters(key, journey) {
    const list = read();
    const t = list.find((x) => x.key === key);
    if (!t) return;
    let neu = false;
    (journey?.legs || []).forEach((l, i) => {
      const ziel = t.journey.legs[i];
      if (!ziel || ziel.mode !== 'train' || ziel.railMeters > 0) return;
      if (!(Array.isArray(l.geometry) && l.geometry.length > 1)) return;
      ziel.railMeters = Math.round(lineMeters(l.geometry));
      neu = true;
    });
    if (neu) write(list);
  },

  /** Die Umstiegstage nachtragen, die erst nach dem Merken kamen (umstiegstage.js). */
  noteHistory(key, journey) {
    const list = read();
    const t = list.find((x) => x.key === key);
    if (!t || !Object.values(journey?.history || {}).some((h) => h.stops)) return;
    t.journey.history = structuredClone(journey.history);
    write(list);
  },

  noteArrival(key, iso, now = Date.now()) {
    if (!key || !Number.isFinite(Date.parse(iso || ''))) return;
    const list = read();
    const t = list.find((x) => x.key === key);
    // Liegt die gemeldete Ankunft hinter uns, ist man da. Meldet die Bahn
    // danach doch eine spätere, fährt der Zug noch.
    const da = Date.parse(iso) <= now;
    if (!t || (t.journey.arrivalReal === iso && Boolean(t.arrived) === da)) return;
    t.journey.arrivalReal = iso;
    if (da) t.arrived = true; else delete t.arrived;
    write(list);
  },

  /**
   * Live-Zeiten und -Gleise der verfolgten Fahrt in die gemerkte Reise
   * übernehmen. Sonst stand dieselbe Fahrt im Live-Fenster mit +12 und in
   * der gemerkten Reise mit dem Stand vom Merken.
   *
   * Abschnitt für Abschnitt nach Position - die verfolgte Verbindung ist
   * dieselbe, die gemerkt wurde. Nur Ist-Felder, nie die Planzeiten.
   */
  noteLive(key, journey) {
    if (!key || !journey?.legs) return;
    const list = read();
    const t = list.find((x) => x.key === key);
    if (!t || (t.journey.legs || []).length !== journey.legs.length) return;
    let changed = false;
    const copy = (ziel, quelle, k) => {
      if (!ziel || !quelle || quelle[k] == null || ziel[k] === quelle[k]) return;
      ziel[k] = quelle[k];
      changed = true;
    };
    t.journey.legs.forEach((leg, i) => {
      const neu = journey.legs[i];
      if (!neu || neu.mode !== leg.mode) return;
      copy(leg, neu, 'departureReal');
      copy(leg, neu, 'arrivalReal');
      copy(leg, neu, 'cancelled');
      copy(leg.from, neu.from, 'platformReal');
      copy(leg.to, neu.to, 'platformReal');
      (leg.stops || []).forEach((halt, k) => {
        const n = neu.stops?.[k];
        if (!n || n.name !== halt.name) return;
        copy(halt, n, 'arrivalReal');
        copy(halt, n, 'departureReal');
      });
    });
    copy(t.journey, journey, 'departureReal');
    copy(t.journey, journey, 'arrivalReal');
    if (changed) write(list);
  },

  remove(key) {
    forget(key);
    write(read().filter((t) => t.key !== key));
  },

  /** Der ganze Stand, für den Abgleich (sync.js). */
  snapshot() {
    return { trips: read(), removed: readRemoved() };
  },

  /** Einen zusammengeführten Stand übernehmen. */
  adopt(state) {
    writeRemoved(state.removed || {});
    write(state.trips || []);
  },

  onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

// Andere Tabs desselben Browsers mitziehen.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY || e.key === REMOVED_KEY) for (const fn of listeners) fn();
  });
}
