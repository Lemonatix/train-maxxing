/**
 * Zugriff auf das PHP-Backend.
 *
 * Alle Aufrufe gehen relativ auf ./api/ - dadurch funktioniert das Tool in
 * jedem Unterordner deiner Website, ohne dass du eine Domain konfigurieren musst.
 * In der Android-App auf ./api/ der Website - siehe site.js.
 */

import { siteUrl } from './site.js';

const BASE = siteUrl('api/');

/**
 * ALTER FÜR DIE DB-PREISE (Einstellungen): Altersgruppe -> ein Alter darin,
 * das die DB als Gruppe erkennt. Erwachsen ('') schickt nichts mit.
 */
const AGE_OF_GROUP = { jugend: 20, senior: 70 };
let reiseAlter = '';

/** Nur die Aufrufe mit DB-Preisen tragen das Alter. */
const MIT_ALTER = new Set(['journeys', 'bestprices', 'offers', 'nextconnection']);

async function call(action, params = {}, { signal } = {}) {
  const url = new URL(BASE);
  url.searchParams.set('action', action);
  if (reiseAlter !== '' && MIT_ALTER.has(action)) url.searchParams.set('age', String(reiseAlter));
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }

  // EINMAL WIEDERHOLEN, wenn der Webserver selbst mit einem Fehler
  // antwortet (5xx ohne JSON). Unser PHP liefert auch bei Fehlern JSON -
  // eine HTML-Fehlerseite kommt vom Apache des Hosters, meist kurz und
  // vorübergehend (Grenze an gleichzeitigen Prozessen). Am 08.01.27 von
  // Trudering nach Luxembourg kam so ein 500, kurz danach ging dieselbe
  // Suche wieder.
  let res;
  let data;
  for (let versuch = 0; ; versuch++) {
    try {
      res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new Error(
        'Das Backend ist nicht erreichbar. Läuft api/index.php auf dem Server und ist PHP aktiv?'
      );
    }
    try {
      data = await res.clone().json();
      break;
    } catch {
      if (versuch === 0 && res.status >= 500) {
        await new Promise((ok) => setTimeout(ok, 1500));
        if (signal?.aborted) throw new DOMException('Abgebrochen', 'AbortError');
        continue;
      }
      data = undefined;
      break;
    }
  }

  if (data === undefined) {
    // HTML statt JSON, auch nach der Wiederholung: Fehlerseite des Webservers.
    throw new Error(
      res.status >= 500
        ? `Der Server ist gerade überlastet (HTTP ${res.status}). Versuch es in ein paar Sekunden noch einmal.`
        : `Das Backend hat keine gültige Antwort geliefert (HTTP ${res.status}). Ruf api/index.php?action=health direkt auf, um die Fehlermeldung zu sehen.`
    );
  }

  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Fehler ${res.status}`);
  }

  // Ohne Netz liefert der Service Worker die letzte Antwort - das soll die
  // App wissen, damit sie den Stand nicht als aktuell ausgibt.
  if (res.headers.get('X-From-Cache') === '1') data.fromCache = true;
  // Auch der Offline-Hinweis oben hängt daran: "navigator.onLine" sagt nur,
  // ob das Gerät ein Netz hat, nicht, ob der Server erreichbar ist.
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('train-maxxing:net', { detail: { fromCache: Boolean(data.fromCache) } }));
  }

  return data;
}

/** Koordinate auf fünf Stellen (rund ein Meter), leer wenn unbekannt. */
const coord = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(5) : '');

/**
 * POST ans Backend: Teilen einer Fahrt, Push-Anmeldung, Abgleich der Reisen -
 * alles, was zu groß für eine Adresse ist.
 */
async function post(action, body) {
  const url = new URL(BASE);
  url.searchParams.set('action', action);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Das Backend ist nicht erreichbar.');
  }
  let data;
  try { data = await res.json(); } catch { throw new Error(`Ungültige Antwort (HTTP ${res.status})`); }
  if (!res.ok || data.ok === false) throw new Error(data.error || `Fehler ${res.status}`);
  return data;
}

/**
 * Prüfmodus für die gezeichneten Laufwege: ?wegpruefung in der Adresse.
 *
 * Beim Laden gelesen und für den Tab gemerkt - app.js schreibt die Adresse
 * gleich nach dem Start mit den Suchparametern neu, und danach wäre der
 * Schalter weg. Ein neuer Tab ohne den Parameter ist wieder normal.
 */
const REVIEW_WALKS = (() => {
  const KEY = 'train-maxxing:wegpruefung';
  try {
    if (new URLSearchParams(location.search).has('wegpruefung')) sessionStorage.setItem(KEY, '1');
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
})();

export function reviewWalks() {
  return REVIEW_WALKS;
}

export const api = {
  /** Altersgruppe aus den Einstellungen ('' = erwachsen, 27-64). */
  setAgeGroup(group) {
    reiseAlter = AGE_OF_GROUP[group] ?? '';
  },
  /** Das Alter für die DB-Preise, null = erwachsen. */
  age: () => (reiseAlter === '' ? null : reiseAlter),

  health: (opts) => call('health', {}, opts),

  /** Die neueste Android-App: { app: { version, build, released, download } }. */
  appVersion: (opts) => call('appversion', {}, opts),

  catalogue: (opts) => call('catalogue', {}, opts),

  locations: (q, opts) => call('locations', { q }, opts),

  /**
   * Benachrichtigungen bei gesperrtem Bildschirm (Web Push). `pushKey` liefert
   * den öffentlichen Schlüssel des Servers und ob sein Minutentakt läuft;
   * 404, wenn der Server kein Push eingerichtet hat.
   */
  pushKey: (opts) => call('pushkey', {}, opts),
  pushSubscribe: (body) => post('pushsubscribe', body),
  /** Preisalarm: { op: 'set'|'remove'|'list', subscription, … }, siehe extras/preisalarm.js. */
  priceWatch: (body) => post('pricewatch', body),
  pushUnsubscribe: (endpoint) => post('pushunsubscribe', { endpoint }),

  /** Gemerkte Reisen abgleichen - `data` ist verschlüsselt, siehe sync.js. */
  syncGet: (id, extra = {}) => call('sync', { id, ...extra }),
  syncPut: (id, base, data) => post('sync', { id, base, data }),

  /**
   * Fußweg zwischen zwei Punkten, auf der Straße: `{ geometry, distance,
   * durationMin }`. Für die gestrichelte Linie von der Haustür zur
   * Haltestelle, wenn der Fahrplan keine mitliefert.
   */
  walkRoute: (a, b, opts) =>
    call('walkroute', {
      from: `${a.lat.toFixed(6)},${a.lon.toFixed(6)}`,
      to: `${b.lat.toFixed(6)},${b.lon.toFixed(6)}`,
    }, opts),

  /** @param {number[]} bounds [süd, west, nord, ost] */
  liveTrains: (bounds, products, opts) =>
    call('livetrains', {
      bbox: bounds.map((v) => v.toFixed(4)).join(','),
      products: (products || []).join(','),
    }, opts),

  trainDetails: (jid, opts) => call('traindetails', { jid }, opts),

  /**
   * Züge nach Namen oder Nummer finden ("RJ 80", "690", "Bus 181") - an
   * `date` (YYYY-MM-DD), sonst heute. `near` ("lat,lon", die Kartenmitte):
   * in München kommen die Münchner Linien zuerst.
   */
  trainSearch: (q, date, near, opts) => call('trainsearch', { q, date: date || '', near: near || '' }, opts),

  /**
   * Streckenverlauf eines Abschnitts ohne jid (aus der DB-Suche), über die
   * Zugnummer bei der ÖBB gefunden. Antwort `{ geometry: [[lat, lon], …] }`,
   * leer, wenn sich der Zug nicht finden ließ.
   */
  trainLine: (params, opts) =>
    call('trainline', { from: params.from, to: params.to, num: params.num, dep: params.dep }, opts),

  /**
   * Dasselbe für viele Abschnitte in einer Anfrage (v2.0): `legs` ist eine
   * Liste aus {from, to, num, dep}, höchstens 24. Antwort `{ lines: [...] }`
   * in derselben Reihenfolge, [] wo sich der Zug nicht finden ließ.
   */
  lines: (legs, opts) => call('lines', { legs: JSON.stringify(legs) }, opts),

  /** Vermutliche Zubringer der Züge, die an diesem Bahnhof beginnen - siehe inbound.js. */
  inbound: (station, time, opts) => call('inbound', { station, time }, opts),
  /** Gelernte Baureihen einzelner Züge: ["ICE562@2026-12-22", …] */
  fleet: (trains, opts) => call('fleet', { trains: trains.join(',') }, opts),

  /**
   * Zuglauf aus einer anderen Quelle als HAFAS: `{ db: journeyId }` für
   * Abschnitte mit DB-Kennung, oder `{ mvgFrom, mvgTo, line, dep, arr }`
   * für Abschnitte aus der MVG-Suche. Antwort im selben Format.
   */
  trainRun: (params, opts) => call('traindetails', params, opts),

  /**
   * Nächste Verbindungen ab einem Umsteigebahnhof.
   *
   * Zwei Verwendungen: ein Treffer als Rückfallebene an der Karte, drei als
   * Auswahl während der Fahrt, wenn der Anschluss zu platzen droht.
   */
  nextConnection: (params, opts) =>
    call('nextconnection', {
      from: params.from, to: params.to, date: params.date, time: params.time,
      class: params.travelClass || 2,
      exclude: params.exclude || '',
      limit: params.limit || 1,
      discounts: (params.discounts || []).join(','),
      products: (params.products || []).join(','),
    }, opts),

  /**
   * Ersatzweg im MVV (U-Bahn, Tram, Bus) zwischen zwei Punkten — über die
   * MVG, weil die Fahrplanquelle der ÖBB die Münchner U-Bahn nicht kennt.
   * Liegt ein Ende außerhalb des MVG-Netzes, ist die Antwort leer.
   */
  localRoute: (params, opts) =>
    call('localroute', {
      fromLat: params.fromLat, fromLon: params.fromLon,
      toLat: params.toLat, toLon: params.toLon,
      date: params.date, time: params.time,
    }, opts),

  /**
   * Ein geteilter DB-Link ("Verbindung teilen", ...?vbid=...): Start, Ziel,
   * Datum und Uhrzeit der Verbindung.
   */
  dbLink: (vbid, opts) => call('dblink', { vbid }, opts),

  /**
   * Alle DB-Tarife einer Verbindung (Super Sparpreis bis Flexpreis, beide
   * Klassen, mit Bedingungen). `ctx` ist der ctxRecon, den die Suche an der
   * Verbindung als `dbRecon` mitliefert.
   */
  offers: (params, opts) =>
    call('offers', {
      ctx: params.ctx,
      class: params.travelClass || 2,
      discounts: (params.discounts || []).join(','),
    }, opts),

  /**
   * Schweizer Echtpreis (OJP Fare) für den Schweizer Teil einer Verbindung:
   * von/bis UIC-Nummer, Abfahrt dort, mit oder ohne Halbtax.
   */
  swissFare: (params, opts) =>
    call('chfare', {
      from: params.from,
      to: params.to,
      dep: params.dep,
      halbtax: params.halbtax ? '1' : '',
    }, opts),

  /**
   * Britische Fahrpreise (Tarifdaten der Rail Delivery Group) für den
   * britischen Teil einer Verbindung: von/bis als Lage "lat,lon".
   */
  britishFare: (params, opts) =>
    call('gbfare', { from: params.from, to: params.to }, opts),

  /** Ankunftsverspätung eines Zuges je Tag, bis 31 Tage zurück: {days: [{d, v?, r?, x?}]}. */
  /** Eine grobe Linie auf die Gleise legen: 'lat,lon;lat,lon;…' - siehe feinlinie.js. */
  gleisweg: (p, opts) => call('gleisweg', { p }, opts),

  /** Verspätung am Umstiegsbahnhof an den letzten 14 Tagen: [{cat, num, eva}]. */
  umstiegstage: (z, opts) => call('umstiegstage', { z: z.map((w) => `${w.cat}|${w.num}|${w.eva}`).join(';') }, opts),

  punctuality: (cat, num, days, opts) => call('punctuality', { cat, num, days }, opts),

  /** Wetter und DWD-Warnungen an bis zu sechs Orten: [{lat, lon, time (Unix)}]. */
  weather: (points, opts) =>
    call('weather', {
      p: points.map((p) => `${p.lat.toFixed(3)},${p.lon.toFixed(3)},${p.time}`).join(';'),
    }, opts),

  /**
   * Abfahrts- oder Ankunftstafel. lat/lon helfen dem Server, in München die
   * MVG-Haltestellen des Bahnhofs zu finden.
   */
  departures: (params, opts) =>
    call('departures', {
      station: params.station,
      lat: coord(params.lat), lon: coord(params.lon),
      date: params.date, time: params.time,
      type: params.type || 'dep',
      duration: params.duration || 60,
    }, opts),

  /**
   * Wagenreihung eines Zuges an einem Bahnhof: Sektoren des Bahnsteigs und
   * wo jeder Wagen hält. Nur am Reisetag: deutscher Fernverkehr, Schweiz,
   * Niederlande, Belgien (dort braucht es die Lage des Halts dazu).
   */
  sequence: (p, opts) => call('sequence', { eva: p.eva, cat: p.cat, num: p.num, time: p.time, ...(p.lat != null ? { lat: p.lat, lon: p.lon } : {}) }, opts),

  /** In welchem Wagen man am Ausstieg an der Treppe steht: { tip }. Siehe render/wagenTipp.js. */
  wagenTipp: (p, opts) => call('wagentipp', p, opts),

  /** Höhen (teil 'hoehen') oder Tunnel ('tunnel') entlang einer Strecke (kodierte Linie, siehe extras/strecke.js). */
  route: (line, teil, opts) => call('strecke', { l: line, teil }, opts),

  /** Sehenswertes in Feldern von einem Grad: ['48,9', '48,10']. */
  sights: (tiles, opts) => call('sehenswert', { f: tiles.join(';') }, opts),

  /** Züge im Ausschnitt [süd, west, nord, ost] mit Halten und Zeiten. */
  encounters: (bbox, opts) => call('begegnungen', { bbox: bbox.map((v) => v.toFixed(2)).join(',') }, opts),

  /** Alle Bahnhöfe, die man in `max` Minuten mit höchstens `chg` Umstiegen erreicht. */
  reach: (p, opts) => call('reichweite', { station: p.station, date: p.date, time: p.time, max: p.max, chg: String(p.chg) }, opts),


  /** Mit dem Auto von A nach B ([lat, lon]), ohne Verkehrslage. */
  drive: (from, to, opts) => call('autofahrt', { from: from.map((v) => v.toFixed(5)).join(','), to: to.map((v) => v.toFixed(5)).join(',') }, opts),

  /** Eine verfolgte Fahrt zum Teilen ablegen. Liefert `{ id }`. */
  share: (journey) => post('share', { journey }),

  /** Eine geteilte Fahrt abholen. */
  shared: (id, opts) => call('shared', { id }, opts),

  /** Ohne Stadt München - so fragt die Live-Verfolgung. */
  disruptions: (city, opts) => call('disruptions', { city }, opts),

  /** EZB-Tageskurse, um Preise auch in Franken zu zeigen. */
  fxRate: (opts) => call('fxrate', {}, opts),

  /** Bauarbeiten im Netz, mit Abschnitt und Zeitraum. */
  works: (opts) => call('works', { days: 30 }, opts),

  /**
   * Die nummerierten Bahnsteige eines Bahnhofs aus OpenStreetMap.
   *
   * from/to sind die beiden Gleise des Umstiegs; der Server sagt damit, ob
   * sie am selben Bahnsteig liegen. Beide dürfen leer bleiben - dann kommt
   * schlicht der ganze Bahnhof zurück.
   */
  platforms: (lat, lon, from, to, eva, opts, extra = {}) =>
    call('platforms', {
      // U-Bahn ohne Gleisnummer: Linie und nächster Halt (StationWalks::trackFor).
      fromLine: extra.fromLine || '', fromToward: extra.fromToward || '',
      toLine: extra.toLine || '', toToward: extra.toToward || '',
      // Halt davor/danach: vorne oder hinten im Zug (walkTrainParts).
      fromPrev: extra.fromPrev || '', toNext: extra.toNext || '',
      lat: lat.toFixed(5), lon: lon.toFixed(5),
      from: from || '', to: to || '',
      // Mit EVA-Nummer kommt an deutschen Bahnhöfen der Zustand der Aufzüge
      // und Rolltreppen von der DB dazu (FaSta).
      eva: /^\d{6,7}$/.test(String(eva || '')) ? String(eva) : '',
      // Prüfmodus für die gezeichneten Laufwege (?wegpruefung in der
      // Adresse): dann kommen auch noch nicht abgenommene Wege mit.
      review: reviewWalks() ? '1' : '',
    }, opts),

  bestPrices: (params, opts) =>
    call('bestprices', {
      from: params.from, to: params.to, date: params.date,
      class: params.travelClass || 2,
      discounts: (params.discounts || []).join(','),
      products: (params.products || []).join(','),
    }, opts),

  journeys(params, opts) {
    return call(
      'journeys',
      {
        from: params.from,
        to: params.to,
        date: params.date,
        time: params.time,
        arrival: params.arrival ? '1' : '0',
        class: params.travelClass || 2,
        results: params.results || 8,
        discounts: (params.discounts || []).join(','),
        products: (params.products || []).join(','),
        via: (params.via || []).join(','),
        minchange: params.minChange || '',
        // Blätter-Kontext der vorigen Antwort; leer = erste Seite.
        scroll: params.scroll || '',
        // Die Umstiegstage kommen erst beim Öffnen - siehe umstiegstage.js.
        umstieg: 'spaeter',
        // Koordinaten der beiden Enden. Damit erkennt der Server Stadtfahrten
        // in München, ohne jeden Bahnhof erst nachschlagen zu müssen.
        fromLat: coord(params.fromLat), fromLon: coord(params.fromLon),
        toLat: coord(params.toLat), toLon: coord(params.toLon),
      },
      opts
    );
  },
};
