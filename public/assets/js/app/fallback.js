/**
 * Rückfallebene bei knappen Umstiegen und die Nachlader für Angebote, Wetter, Pünktlichkeit, Tarife, Gleise und Wagenreihung.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { api } from '../api.js';
import { spliceJourney, bridgeOption, mergeAlternatives } from '../scoring.js';
import { lineKey, nextOnLine } from '../map.js';
import { pendingLoads } from '../prefetch.js';
import { LiveTracker } from '../live.js';
import { $, PAGE_SIZE, state } from './state.js';
import { applyStateToForm, draw, rerank, runSearch } from './search.js';
import { saveOutbound, saveSettings } from './persistence.js';

// ======================================================================
// Rückfallebene bei knappen Umstiegen
// ======================================================================

/**
 * Zu jedem knappen Umstieg (1-4 Minuten) den nächstspäteren Anschluss holen.
 *
 * Passiert nachträglich und nur für die sichtbaren Karten - jede Abfrage
 * kostet eine HAFAS-Anfrage, und für eingeklappte Verbindungen wäre sie
 * verschenkt. Das Ergebnis hängt am Abschnitt selbst, damit Neuzeichnen
 * (Auswahl, Moduswechsel, Ausklappen) nichts erneut anfragt.
 */
export async function ensureFallbacks() {
  // Welche Abschnitte noch etwas brauchen, entscheidet prefetch.js - dort
  // als reine Funktion und von den Tests abgedeckt. Hier wird nur geladen.
  // Jede Antwort gleich zeigen, statt auf die langsamste zu warten - was
  // kurz nacheinander kommt, in einem Zug. Das Neuzeichnen findet nur noch
  // 'loading'/'done'/'error' und startet nichts Neues.
  let timer = null;
  const zeigen = () => {
    timer ??= setTimeout(() => { timer = null; draw(); }, 150);
  };
  const jobs = pendingLoads(state.ranked, state.visible).map(({ kind, journey, leg, dest }) => {
    if (kind === 'replacements') return loadReplacements(journey, leg, dest);
    if (kind === 'nextOnLine') return loadNextOnLine(leg, dest, zeigen);
    return loadNextConnection(leg, dest);
  });

  if (jobs.length === 0) return;
  await Promise.all(jobs.map((j) => j.then(zeigen)));
}

/**
 * Die nächste ganze Verbindung zum Ziel, für einen knappen Umstieg auf einen
 * Zug ohne dichten Takt.
 *
 * Gesucht wird ab einer Minute NACH der geplanten Abfahrt: gefragt ist der
 * Zug danach, nicht der, den man gerade verpasst. Drei zur Auswahl, weil man
 * bei vier Minuten Umsteigezeit nicht nur wissen will, was sonst passiert,
 * sondern auch gleich umsteigen können, ohne neu zu suchen.
 */
/** So viel später muss eine Alternative fahren, damit sie nach einem verpassten Anschluss hilft. */
export const FALLBACK_GAP_MIN = 5;

export function loadNextConnection(leg, dest) {
  const at = shiftIso(leg.departure, 1);
  if (!at) {
    // Ohne brauchbare Abfahrtszeit lässt sich nichts suchen. 'skipped' heisst
    // "nicht gefragt" und zeigt nichts an - im Gegensatz zu einer leeren
    // Antwort, die "es gibt nichts" behaupten würde. Der Merker verhindert
    // zugleich, dass jedes Neuzeichnen es erneut versucht.
    leg.fallbackState = 'skipped';
    return Promise.resolve();
  }
  leg.fallbackState = 'loading';

  return api.nextConnection({
    from: leg.from.id,
    to: dest,
    date: at.date,
    time: at.time,
    travelClass: state.travelClass,
    exclude: leg.trainNumber || '',
    discounts: state.discounts,
    products: state.products,
    limit: 4,
  })
    .then((res) => {
      // Wer den Anschluss verpasst, kommt zu spät für ihn - und damit auch
      // für den Zug eine Minute danach. In Zürich stand sonst der 20:37 als
      // Ausweg für den verpassten 20:36. Nur wenn es nichts anderes gibt,
      // bleibt er stehen.
      const alle = res.connections || [];
      const ab = Date.parse(leg.departure || '');
      const spaeter = alle.filter((c) => !(Date.parse(c.departure) < ab + FALLBACK_GAP_MIN * 60_000));
      leg.fallbacks = (spaeter.length ? spaeter : alle).slice(0, 3);
      leg.fallbackState = 'done';
    })
    .catch(() => {
      leg.fallbacks = [];
      leg.fallbackState = 'error';
    });
}

/**
 * Bis zu fünf Verbindungen zum Ziel ab einem Zeitpunkt am Umsteigebahnhof,
 * für "Was, wenn … später kommt?" (extras/simulator.js).
 *
 * @param {number} ab Zeitstempel in ms
 */
export function verbindungenAb(leg, dest, ab) {
  const at = shiftIso(leg.departure, Math.floor((ab - Date.parse(leg.departure || '')) / 60_000));
  if (!at) return Promise.resolve([]);
  return api.nextConnection({
    from: leg.from.id,
    to: dest,
    date: at.date,
    time: at.time,
    travelClass: state.travelClass,
    exclude: leg.trainNumber || '',
    discounts: state.discounts,
    products: state.products,
    limit: 5,
  }).then((res) => {
    if (res.error) throw new Error(res.error);
    return res.connections || [];
  });
}

/**
 * Holt die Abfahrtstafel der Umsteigestation und merkt sich die nächste
 * Fahrt derselben Linie am Abschnitt.
 *
 * Nachgeschaut statt geschätzt: eine Tabelle mit Taktzeiten wäre abends und
 * auf dem Land falsch. Die Tafel weiss es wirklich - sie liefert für
 * München auch die MVG-Halte, die die Fahrplanquelle der ÖBB nicht kennt.
 *
 * Das Auswerten der Tafel steckt in nextOnLine() in map.js: dort ist es
 * eine reine Funktion und wird von bin/test_units.mjs geprüft. Hier bleibt
 * nur das Laden samt Zustand, damit ensureFallbacks() nicht zweimal fragt.
 *
 * Ohne Treffer in der nächsten Stunde ist es kein Takt, der einen auffängt:
 * die S 27 Baden-Koblenz fährt stündlich. Dann wird die nächste ganze
 * Verbindung zum Ziel gesucht, wie bei jedem anderen Zug - vorher stand dort
 * nur "bei Verspätung weg", ohne Ausweg.
 */
export function loadNextOnLine(leg, dest, zwischen = null) {
  const at = shiftIso(leg.departure, 0);
  if (!at || lineKey(leg) === '' || !Number.isFinite(Date.parse(leg.departure || ''))) {
    // Ohne Zeit oder Linienkennung laesst sich auf der Tafel nichts zuordnen.
    leg.nextOnLineState = 'none';
    return Promise.resolve();
  }

  leg.nextOnLineState = 'loading';
  // Die Tafel hilft nicht weiter: dann die ganze Verbindung. `zwischen` zeigt
  // das gleich an - sonst stand "wird geprüft" noch die zweite Suche lang da.
  const danach = () => {
    if (!dest) return undefined;
    const suche = loadNextConnection(leg, dest);
    zwischen?.();
    return suche;
  };

  return api.departures({
    station: leg.from.id,
    lat: leg.from.lat, lon: leg.from.lon,
    date: at.date, time: at.time,
    type: 'dep',
    // Eine Stunde reicht: was danach kommt, ist keine Taktluecke mehr.
    duration: 60,
  })
    .then((res) => {
      const treffer = nextOnLine(leg, res.departures || []);
      if (!treffer) {
        leg.nextOnLineState = 'none';
        return danach();
      }
      leg.nextOnLine = treffer;
      leg.nextOnLineState = 'done';
      return undefined;
    })
    .catch(() => {
      leg.nextOnLineState = 'error';
      return danach();
    });
}

/**
 * Ersatz für einen ausgefallenen Zug.
 *
 * Vorher wurde an einem Ausfall nur „Dieser Zug fällt aus" angeschrieben —
 * und dann nichts. Nachgeladen wurde ausschliesslich bei knappen Umstiegen,
 * und ein ausgefallener Zug ist nicht knapp, er ist weg. Im Betrieb hiess
 * das: S-Bahn-Stammstrecke in München gesperrt, die App wusste es, und man
 * stand ohne Vorschlag da.
 *
 * Zwei Quellen, zusammengeführt:
 *
 *   ÜBERBRÜCKUNG über die MVG — vom Einstieg des ausgefallenen Zuges zu
 *   seinem Ausstieg, mit U-Bahn, Tram oder Bus, und dahinter die Reise wie
 *   geplant. Das ist in München der eigentliche Ersatz: die Fahrplanquelle
 *   der ÖBB kennt die Münchner U-Bahn nicht und kann ihn gar nicht anbieten.
 *
 *   NEUE VERBINDUNG über HAFAS — vom Einstieg bis zum Ziel. Greift überall,
 *   und auch dort, wo die Brücke den nächsten Zug nicht mehr erreicht.
 *
 * Gesucht wird ab der geplanten Abfahrt des ausgefallenen Zuges, nicht eine
 * Minute danach wie beim knappen Umstieg: der Zug fährt ja nicht, also ist
 * alles ab seiner Abfahrtszeit eine Möglichkeit.
 */
export function loadReplacements(journey, leg, dest) {
  const at = shiftIso(leg.departure, 0);
  if (!at || !leg.from?.id) {
    leg.fallbacks = [];
    leg.fallbackState = 'done';
    return Promise.resolve();
  }
  leg.fallbackState = 'loading';

  const cut = (journey.legs || []).indexOf(leg);

  const neu = api.nextConnection({
    from: leg.from.id,
    to: dest,
    date: at.date,
    time: at.time,
    travelClass: state.travelClass,
    exclude: leg.trainNumber || '',
    discounts: state.discounts,
    products: state.products,
    limit: 3,
  }).then((res) => res.connections || []).catch(() => []);

  const hatKoordinaten = leg.from?.lat != null && leg.to?.lat != null;
  const bruecke = hatKoordinaten
    ? api.localRoute({
        fromLat: leg.from.lat, fromLon: leg.from.lon,
        toLat: leg.to.lat, toLon: leg.to.lon,
        date: at.date, time: at.time,
      })
        .then((res) => (res.connections || [])
          .map((b) => bridgeOption(journey, cut, b))
          .filter(Boolean))
        .catch(() => [])
    : Promise.resolve([]);

  return Promise.all([bruecke, neu]).then(([b, n]) => {
    // Höchstens zwei Brücken: sie unterscheiden sich oft nur in der Abfahrt
    // um zwei Minuten und kommen alle zur selben Zeit an — vier davon
    // verdrängten die neuen Verbindungen bis zum Ziel aus der Liste.
    leg.fallbacks = mergeAlternatives([...b.slice(0, 2), ...n], 4);
    leg.fallbackState = 'done';
  });
}

/**
 * Eine übernommene Alternative wieder zurücknehmen.
 *
 * Umdisponieren ist eine Entscheidung unter Zeitdruck — sie muss ohne
 * Neusuche rückgängig zu machen sein. `spliceJourney()` hängt die
 * ursprüngliche Verbindung an die neue, hier wird sie zurückgetauscht.
 */
export function undoAlternative(journey) {
  const back = journey?.original;
  if (!back || !state.lastPayload) return;

  const list = state.lastPayload.journeys;
  const at = list.indexOf(journey);
  if (at >= 0) list[at] = back;
  else list.push(back);

  rerank();

  const idx = state.ranked.findIndex((e) => e.journey === back);
  if (idx >= 0) {
    state.selectedIndex = idx;
    if (idx >= state.visible) {
      state.visible = Math.min(
        Math.ceil((idx + 1) / PAGE_SIZE) * PAGE_SIZE,
        state.ranked.length
      );
    }
  }
  draw();
}

/**
 * Bahnsteige eines Bahnhofs holen, für den Umstiegsplan.
 *
 * BEWUSST ERST AUF ANFORDERUNG: die Daten kommen von Overpass, einem
 * kostenlos betriebenen Gemeinschaftsdienst. Für jeden sichtbaren Umstieg
 * ungefragt eine Abfrage abzusetzen wäre unfair — deshalb passiert das erst,
 * wenn jemand den Umstiegsplan aufklappt. Ergebnisse werden je Sitzung
 * gemerkt und serverseitig eine Woche gecacht.
 */
/**
 * Wie lange nach der Ankunft die Rückfahrt frühestens losgeht. Eine Stunde
 * ist ein Kompromiss: wer nur umsteigt, will früher, wer einen Tag bleibt,
 * später - beides ist mit der Uhrzeit im Formular ein Tipp entfernt, und
 * der Hinweis unter der Suche sagt, womit gerechnet wurde.
 */
export const RETURN_AFTER_MIN = 60;

/**
 * Rückfahrt zu einer Verbindung suchen.
 *
 * Getauscht werden die Orte der SUCHE, nicht Start und Ziel der
 * Verbindung: die Suche kann über einen MVG-Halt, einen Zwischenhalt oder
 * eine andere Kennung laufen als der erste Zug der Verbindung - die
 * Verbindung selbst endet vielleicht in "München Hbf (tief)".
 */
export function returnTrip(entry) {
  // Angenommen wird der Eintrag; aufgerufen wurde früher mit der blossen
  // Verbindung, deshalb beides zulassen.
  const hin = entry?.journey ? entry : { journey: entry };
  const journey = hin.journey;
  const an = new Date(journey?.arrivalReal || journey?.arrival || '');
  if (Number.isNaN(an.getTime()) || !state.from || !state.to) return;

  // Die Hinfahrt merken, bevor die Suche auf die Gegenrichtung umstellt.
  state.outbound = hin;
  state.tripTab = 'return';
  saveOutbound(hin);

  // Auf volle fünf Minuten aufrunden - 13:07 als Suchzeit liest sich schlecht.
  const ab = new Date(an.getTime() + RETURN_AFTER_MIN * 60000);
  ab.setMinutes(Math.ceil(ab.getMinutes() / 5) * 5, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');

  [state.from, state.to] = [state.to, state.from];
  state.date = `${ab.getFullYear()}-${pad(ab.getMonth() + 1)}-${pad(ab.getDate())}`;
  state.time = `${pad(ab.getHours())}:${pad(ab.getMinutes())}`;
  state.arrival = false;
  applyStateToForm();
  saveSettings();

  $('#search-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  runSearch().then(() => {
    const status = $('#status');
    if (status && !status.classList.contains('status--error')) {
      status.textContent += ` · Rückfahrt ab ${state.time}, eine Stunde nach der Ankunft — Uhrzeit oben anpassbar`;
    }
  });
}

/**
 * Tarife je Verbindung, einmal geladen. Der Schlüssel enthält Klasse und
 * Abos: dieselbe Verbindung kostet mit BahnCard etwas anderes. Ein Fehler
 * wird nicht gemerkt - beim nächsten Aufklappen soll es erneut versucht
 * werden.
 */
export const offersCache = new Map();

/** Wetter je Ortsliste, auf die Stunde - eine Abfrage je Verbindung. */
export const weatherCache = new Map();

export function loadWeather(punkte) {
  const key = punkte.map((p) => `${p.lat.toFixed(2)},${p.lon.toFixed(2)},${Math.floor(p.time / 3600)}`).join(';');
  if (!weatherCache.has(key)) {
    weatherCache.set(key, api.weather(punkte).catch((err) => {
      weatherCache.delete(key);
      throw err;
    }));
  }
  return weatherCache.get(key);
}

/**
 * Pünktlichkeit eines Zuges über bis zu 31 Tage (Monatsblick im Reiter
 * "Pünktlichkeit"). Je Zug und Tag einmal - die Werte ändern sich erst
 * mit dem nächsten Archivtag.
 */
export const punctualityCache = new Map();

export function loadPunctuality(cat, num, days = 30) {
  const key = `${cat} ${num}:${days}:${new Date().toDateString()}`;
  if (!punctualityCache.has(key)) {
    punctualityCache.set(key, api.punctuality(cat, num, days).catch((err) => {
      punctualityCache.delete(key);
      throw err;
    }));
  }
  return punctualityCache.get(key);
}

/** Schweizer Echtpreise je Abschnitt und Halbtax - eine Abfrage je Aufklappen. */
export const swissFareCache = new Map();

export function loadSwissFare(teil) {
  const halbtax = state.discounts.includes('halbtax');
  const key = [teil.from, teil.to, teil.dep, halbtax].join('|');
  if (!swissFareCache.has(key)) {
    swissFareCache.set(key, api.swissFare({ ...teil, halbtax }).then((res) => {
      if (!(res?.fares?.length)) swissFareCache.delete(key);
      return res;
    }).catch((err) => {
      swissFareCache.delete(key);
      throw err;
    }));
  }
  return swissFareCache.get(key);
}

/** Britische Preise je Abschnitt - aus Dateien auf dem Server, eine Abfrage je Aufklappen. */
export const britishFareCache = new Map();

export function loadBritishFare(teil) {
  const key = [teil.from, teil.to].join('|');
  if (!britishFareCache.has(key)) {
    britishFareCache.set(key, api.britishFare(teil).then((res) => {
      if (!(res?.fares?.length)) britishFareCache.delete(key);
      return res;
    }).catch((err) => {
      britishFareCache.delete(key);
      throw err;
    }));
  }
  return britishFareCache.get(key);
}

export function loadOffers(journey) {
  const key = [journey.dbRecon, state.travelClass, state.discounts.join('+')].join('|');
  if (!offersCache.has(key)) {
    offersCache.set(key, api.offers({
      ctx: journey.dbRecon,
      travelClass: state.travelClass,
      discounts: state.discounts,
    }).then((res) => {
      // Leere Antwort nicht merken - beim nächsten Aufklappen neu fragen.
      if (!(res?.fares?.length)) offersCache.delete(key);
      return res;
    }).catch((err) => {
      offersCache.delete(key);
      throw err;
    }));
  }
  return offersCache.get(key);
}

/** Wagenreihungen je Zug und Bahnhof - eine Abfrage je Umstiegsplan. */
export const sequenceCache = new Map();

/**
 * Zuglauf eines Abschnitts für die Fahrtinfo - dieselbe Abfrage wie die
 * Live-Verfolgung, mit denselben Rückfallquellen (DB, SBB).
 */
export function canRun(leg) {
  return Boolean(LiveTracker.sourceOf(leg));
}

export function loadRun(leg) {
  return LiveTracker.fetchRun({ leg, jid: leg.jid, src: LiveTracker.sourceOf(leg) });
}

export function loadSequence(p) {
  const key = [p.eva, p.cat, p.num, String(p.time).slice(0, 16)].join('|');
  if (!sequenceCache.has(key)) {
    sequenceCache.set(key, api.sequence(p).then((res) => {
      // Ohne Reihung nicht merken: sie kommt oft erst Stunden vor der
      // Abfahrt, und die App bleibt auf dem Handy tagelang offen.
      if (!res?.sequence) sequenceCache.delete(key);
      return res;
    }).catch((err) => {
      sequenceCache.delete(key);
      throw err;
    }));
  }
  return sequenceCache.get(key);
}

export const platformCache = new Map();

export async function loadPlatforms(lat, lon, from, to, eva, extra = {}) {
  // Die Bahnsteige hängen nur am Bahnhof, die Hervorhebung am Gleispaar -
  // deshalb steht beides im Schlüssel. `extra`: Linie und Richtung einer
  // U-Bahn ohne Gleisnummer.
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}|${from}|${to}|${eva || ''}|${JSON.stringify(extra)}`;
  if (platformCache.has(key)) return platformCache.get(key);

  // Ein leeres Ergebnis kommt gar nicht erst in den Zwischenspeicher: Overpass
  // antwortet unter Last mit Zeitüberschreitungen, und ein einmaliger
  // Aussetzer soll den Plan nicht bis zum Neuladen der Seite blockieren.
  //
  // Aufgeräumt wird VOR dem Zurückgeben, nicht in einem angehängten `then` —
  // sonst hängt es vom Zeitpunkt ab, ob der nächste Versuch die verworfene
  // Antwort noch einmal bekommt.
  const promise = (async () => {
    let res;
    try {
      res = await api.platforms(lat, lon, from, to, eva, undefined, extra);
    } catch {
      // Den Grund mitgeben: die Anzeige unterscheidet "Dienst gerade nicht
      // erreichbar" von "Bahnhof nicht kartiert" - zweierlei für den Leser.
      res = { platforms: [], error: 'Netzwerkfehler' };
    }
    if (!res?.platforms?.length) platformCache.delete(key);
    return res;
  })();

  platformCache.set(key, promise);
  return promise;
}

/**
 * Eine angebotene Alternative in der Trefferliste übernehmen.
 *
 * Die Verbindung wird an Ort und Stelle durch die umdisponierte Variante
 * ersetzt und ausgewählt — nicht zusätzlich eingefügt. Sonst stünden zwei
 * Karten mit demselben ersten Zugabschnitt nebeneinander, und man müsste
 * raten, welche die eigene ist.
 */
export function takeAlternative(journey, leg, option) {
  const legs = journey.legs || [];
  const cut = legs.indexOf(leg);
  if (cut < 0 || !state.lastPayload) return;

  const merged = spliceJourney(journey, cut, option);

  const list = state.lastPayload.journeys;
  const at = list.indexOf(journey);
  if (at >= 0) list[at] = merged;
  else list.push(merged);

  rerank();

  // Auf die neue Variante springen, damit die Karte sie zeigt.
  const idx = state.ranked.findIndex((e) => e.journey === merged);
  if (idx >= 0) {
    state.selectedIndex = idx;
    if (idx >= state.visible) {
      state.visible = Math.min(
        Math.ceil((idx + 1) / PAGE_SIZE) * PAGE_SIZE,
        state.ranked.length
      );
    }
    draw();
  }
}

/**
 * Datum und Uhrzeit eines ISO-Stempels, um Minuten verschoben.
 *
 * Gerechnet wird auf der Wanduhr des Stempels selbst (deshalb UTC-Arithmetik
 * auf den abgelesenen Feldern): der Zonenoffset der Quelle bleibt so außen
 * vor, und der Tageswechsel um Mitternacht stimmt trotzdem.
 */
export function shiftIso(iso, minutes = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso || '');
  if (!m) return null;
  const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) + minutes * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return {
    date: `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`,
    time: `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`,
  };
}
