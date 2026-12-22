/**
 * Routenkarte mit Kartenhintergrund, Zoom und Live-Zügen.
 *
 * Eigene Slippy-Map statt Leaflet: kein zusätzliches Paket zum Mitliefern,
 * volle Kontrolle über Aussehen und Verhalten, und die Kachel-Quelle steckt an
 * genau einer Stelle (TILES).
 *
 * Aufbau: ein Kachel-Layer aus <img>-Elementen, darüber ein SVG mit Routen,
 * Halten und Zugpositionen. Beides teilt sich dieselbe Projektion.
 *
 * DATENSCHUTZ: Die Kacheln kommen von einem fremden Server, der dabei die
 * IP-Adresse der Betrachter sieht. Das ist der Preis für den Kartenhintergrund.
 * Wer das nicht will, setzt TILES.url auf null — dann rendert die Karte wie
 * vorher ohne Hintergrund und ohne externe Requests.
 */

import { typeOf } from './data/trains.js';

/** So oft wird während einer Geste höchstens voll gezeichnet - siehe renderFast(). */
const FULL_RENDER_MS = 250;
/** So lange muss eine Geste ruhen, bis voll gezeichnet wird. */
const SETTLE_MS = 140;

const NS = 'http://www.w3.org/2000/svg';
/** Abstand der Richtungspfeile auf einem Laufweg im Bahnhof, in Bildpunkten. */
const WALK_ARROW_PX = 46;

/**
 * Kleinster Ausschnitt des Bahnhofsplans, in Metern.
 *
 * Fünfzig, nicht zwanzig: bei zwanzig steht die Maßstabsleiste noch auf
 * „20 m", und der Ausschnitt ist so eng, dass er ausser den beiden Punkten
 * nichts mehr zeigt. Eine Stufe weiter draussen sieht man die Nachbargleise
 * mit und weiss, wo man steht. Liegen die beiden Gleise weiter auseinander,
 * bestimmen sie den Ausschnitt weiterhin selbst.
 */
const MIN_STATION_SPAN_M = 50;

/**
 * Kachelquelle: OpenStreetMap, direkt.
 *
 * WARUM NICHT CARTO, wie vorher: deren Basemap-CDN verlangt inzwischen einen
 * API-Schlüssel. Ohne ihn liefert sie weiterhin HTTP 200 — aber ein Bild mit
 * der Aufschrift "API key required" darin. Für den Browser ist das eine
 * gültige Kachel, `onerror` schlägt nie an, und die Karte besteht aus lauter
 * Fehlermeldungen, ohne dass die App etwas davon merkt. Genau so sah es aus.
 *
 * OSM selbst braucht keinen Schlüssel. Die Nutzungsbedingungen verlangen die
 * Namensnennung (steht unten im Bild) und keine Massenabfragen; für eine
 * Handvoll Kacheln je Seitenaufruf ist das erfüllt.
 *
 * SCHWARZWEISS, und im dunklen Layout zusätzlich invertiert — beides per
 * CSS-Filter auf dem Kachel-Layer (siehe `.map__tiles` im Stylesheet). Die
 * OSM-Standardkacheln sind bunt; als Hintergrund für farbige Routen, Züge
 * und Baustellen ist das zu unruhig. Entsättigt bleibt die Orientierung, und
 * die Linien darüber stechen wieder heraus.
 *
 * Nebenbei löst derselbe Filter das fehlende dunkle Kachelset: OSM hat keins,
 * und statt dafür wieder einen Anbieter mit Schlüsselpflicht zu holen, wird
 * einfach invertiert.
 *
 * Wer lieber CARTO möchte und einen Schlüssel hat, ändert nur diesen Block:
 * 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png'
 * mit subdomains ['a','b','c','d'] und dem Schlüssel als Query-Parameter.
 */
const OSM_TILES = {
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // Die a/b/c-Subdomains sind bei OSM abgeschafft; über HTTP/2 bringen sie
  // ohnehin nichts. Ein leerer Eintrag lässt {s} einfach verschwinden.
  subdomains: [''],
  maxZoom: 19,
  minZoom: 3,
  attribution: '© OpenStreetMap',
};

const TILE_SOURCES = {
  light: { ...OSM_TILES, invert: false },
  dark:  { ...OSM_TILES, invert: true },
};

// Aktuelle Kachel-Quelle. Über setMapTheme() aus app.js umschaltbar.
let TILES = TILE_SOURCES.light;

/**
 * Wählt die Kachel-Quelle passend zum Theme aus. Wird von app.js beim
 * Umschalten des Themes aufgerufen — die Karte selbst lädt die vorhandenen
 * Kacheln danach über applyTheme() neu.
 */
export function setMapTheme(theme) {
  TILES = TILE_SOURCES[theme] || TILE_SOURCES.light;
}

const TILE_SIZE = 256;

// ---------------------------------------------------------------------------
// Projektion (Web-Mercator, Pixelkoordinaten bei gegebenem Zoom)
// ---------------------------------------------------------------------------

function lonToX(lon, z) {
  return ((lon + 180) / 360) * TILE_SIZE * 2 ** z;
}

function latToY(lat, z) {
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE_SIZE * 2 ** z;
}

function xToLon(x, z) {
  return (x / (TILE_SIZE * 2 ** z)) * 360 - 180;
}

function yToLat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / (TILE_SIZE * 2 ** z);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

// ---------------------------------------------------------------------------
// Daten aus den Verbindungen
// ---------------------------------------------------------------------------

/** Ebenenbezeichnung: 0 wird zu "E", der Rest bleibt die Zahl. */
export function levelName(lv) {
  if (lv == null) return '–';
  if (lv === 0) return 'E';
  return lv > 0 ? `+${lv}` : String(lv);
}

/** Ausgeschrieben: "−4" allein sagt wenig, "4. Untergeschoss" schon. */
export function levelWords(lv) {
  if (lv == null) return 'unbekannte Ebene';
  if (lv === 0) return 'Ebene E (Straßenniveau)';
  return lv < 0 ? `Ebene ${levelName(lv)} (${-lv}. Untergeschoss)` : `Ebene ${levelName(lv)} (${lv}. Obergeschoss)`;
}

/**
 * Zugbezeichnung für die Anzeige: "ICE 516", aber "S 33" statt "S 20326".
 *
 * DIE LINIE SCHLÄGT DIE ZUGNUMMER, wo es eine Linie gibt. Im Fernverkehr ist
 * die Nummer der Zug — ein ICE 593 fährt heute so und morgen anders, und am
 * Bahnsteig steht „ICE 593". Im Nahverkehr ist es umgekehrt: dort steht „S 33"
 * angeschrieben, und die Zugnummer 20326 ist eine interne Betriebsnummer, die
 * auf keiner Anzeigetafel auftaucht. Vorher stand genau die in der App —
 * „S 20318" für eine S 11.
 *
 * HAFAS trennt beides sauber: `prodCtx.line` ist bei Linienverkehr gesetzt und
 * im Fernverkehr leer. Manche Linien tragen die Gattung schon in sich ("RE3"),
 * dann wird sie nicht doppelt davorgesetzt.
 *
 * DIE GATTUNG WIRD NORMALISIERT. Was in den Daten steht, ist bei allem, was
 * nicht die DB selbst fährt, ein Sammelkürzel des Betreibers — "DPN RB37"
 * stand so in der Liste, in der Live-Verfolgung und an den Zügen auf der
 * Karte. typeOf() macht daraus die Gattung, die auch am Bahnsteig steht.
 *
 * @param {?object} t Zug mit {category, line, trainNumber, name}
 * @returns {string}
 */
export function trainLabel(t) {
  // Bei wirklich unbekannter Gattung liefert typeOf() das rohe Kürzel zurück
  // — oder '?', wenn gar keins dabei war. Ein Fragezeichen vor die Linie zu
  // setzen hülfe niemandem, deshalb gilt es hier als "keine Gattung".
  const type = typeOf({ ...t, mode: 'train' });
  const cat  = type.label === '?' ? '' : type.label;
  const line = String(t?.line || '').trim();
  const num  = String(t?.trainNumber || '').trim();
  const name = String(t?.name || '').replace(/\s+/g, ' ').trim();

  if (line) {
    if (!cat) return line;
    return line.toUpperCase().startsWith(cat.toUpperCase()) ? line : `${cat} ${line}`;
  }
  if (cat && num) return `${cat} ${num}`;
  if (name) return name;
  return cat || 'Zug';
}

/**
 * Sind das zwei Meldungen desselben Zuges?
 *
 * Die `jid` wäre die eindeutige Antwort, taugt aber nur INNERHALB einer
 * HAFAS-Antwort: sie wird pro Anfrage neu aufgebaut, die Kennung aus der
 * Verbindungssuche und die aus der Positionsmeldung sind deshalb in aller
 * Regel verschieden.
 *
 * DIE ZUGNUMMER ENTSCHEIDET, wo es eine gibt. Die Beschriftung taugt dafür
 * nicht mehr, seit sie im Nahverkehr die LINIE zeigt: auf der S 33 sind zu
 * jeder Zeit mehrere Züge unterwegs, und "S 33" ist kein Zug, sondern eine
 * Linie. Widersprechen sich die Gattungen, ist es ohnehin nicht derselbe Zug.
 *
 * @param {?object} a Zug mit {jid, category, line, trainNumber, name}
 * @param {?object} b dito
 */
/**
 * Kennung des verfolgten Punktes, wenn sein Abschnitt keine jid hat (U-Bahn,
 * Bus, DB-Abschnitte). Vorher bekam er dann keine - und ein Tipp darauf tat
 * nichts. Die App erkennt sie und holt den Lauf über den Abschnitt (`leg`).
 */
export const TRACKED_JID = 'verfolgt';

export function sameTrain(a, b) {
  if (!a || !b) return false;
  if (a.jid && b.jid && a.jid === b.jid) return true;
  // Nach Fahrplan gerechnete U-Bahnen und Trams (MvgRail) haben weder
  // Nummer noch Meldung - "U3" ist eine Linie mit zwanzig Bahnen darauf.
  // Als "der verfolgte Zug" taugt keine von ihnen.
  if (a.source === 'mvg-plan' || b.source === 'mvg-plan') return false;

  const norm = (v) => String(v || '').replace(/\s+/g, '').toUpperCase();

  const ca = norm(a.category);
  const cb = norm(b.category);
  if (ca !== '' && cb !== '' && ca !== cb) return false;

  const na = norm(a.trainNumber);
  const nb = norm(b.trainNumber);
  if (na !== '' && nb !== '') return na === nb;

  // Ohne Nummer bleibt nur der Produktname - der Positionsmeldung fehlt
  // manchmal beides.
  const la = norm(a.name);
  return la !== '' && la === norm(b.name);
}

/**
 * Linienkennung zum Vergleichen: "U 6", "u6" und "U6" sind dieselbe Linie.
 *
 * Abschnitt und Abfahrtstafel fuehren sie beide in `line`; fehlt sie dort,
 * steht sie im Namen ("U6" bei der MVG, "S 3" bei HAFAS). Die GATTUNG ist
 * bewusst KEINE Rueckfallebene: "S" ist eine Produktklasse, keine Linie -
 * damit liesse sich eine S3 mit einer S8 verwechseln.
 */
export function lineKey(x) {
  const norm = (v) => String(v ?? '').replace(/\s+/g, '').toLowerCase();
  return norm(x?.line) || norm(x?.name);
}

/**
 * Dieselbe Linie, auch wenn die Quellen sie verschieden schreiben.
 *
 * Die Verbindung kommt von der DB oder der ÖBB, die Tafel in München von
 * der MVG - und die schreiben "Bus 181" bzw. "181", "STR 17" bzw. "17".
 * Abgeschnitten wird nur ein vorangestelltes Verkehrsmittelwort, und nur,
 * wenn danach noch eine Ziffer steht: "U6" bleibt "U6", "X36" bleibt "X36".
 */
export function sameLine(a, b) {
  const ka = lineKey(a);
  const kb = lineKey(b);
  if (ka === '' || kb === '') return false;
  if (ka === kb) return true;
  const kern = (k) => k.replace(/^(bus|tram|str|stb|sev)(?=\d)/, '');
  return kern(ka) === kern(kb);
}

/**
 * Dieselbe Richtung, auch wenn die Quellen sie verschieden schreiben.
 *
 * "Wallnerstraße via Bayerischer Rundfunk" (DB) und "Wallnerstraße" (MVG)
 * sind derselbe Bus, ebenso "Garching, Forschungszentrum" und
 * "Garching-Forschungszentrum". Früher zählte nur exakte Gleichheit - dann
 * fand sich auf der Tafel kein nächster Bus, und an einem Umstieg mit
 * Sieben-Minuten-Takt stand "kein Anschluss".
 *
 * Gleich ist, was nach dem Abschneiden von "via …" und dem Vereinheitlichen
 * von Schreibweisen übereinstimmt oder mit dem anderen beginnt. Fehlt eine
 * Seite, zählt es: an Quellen ohne Richtungsangabe fände man sonst nie etwas.
 */
export function sameDirection(a, b) {
  const norm = (v) => String(v ?? '')
    .toLowerCase()
    .split(/\s+via\s+/)[0]
    .replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .replace(/[^a-z0-9]/g, '');
  const x = norm(a);
  const y = norm(b);
  if (x === '' || y === '') return true;
  return x.startsWith(y) || y.startsWith(x);
}

/**
 * Die naechste Fahrt DERSELBEN Linie auf einer Abfahrtstafel.
 *
 * WOZU: Ein zweiminuetiger Umstieg auf eine U-Bahn wurde frueher genauso
 * angeschrieben wie einer auf einen ICE - "bei Verspaetung weg". Fuer den
 * ICE stimmt das, fuer die U6 kostet es eine Taktluecke. Was es wirklich
 * kostet, steht auf der Tafel.
 *
 * Gesucht wird die erste Abfahrt der Linie NACH der geplanten, in dieselbe
 * Richtung. Die Richtung wird nur geprueft, wenn beide Seiten eine nennen -
 * sonst fiele die Gegenrichtung mangels Angabe mit durch.
 *
 * @param {object} leg          Abschnitt mit {line|name, direction, departure}
 * @param {object[]} departures Eintraege der Tafel
 * @returns {?{planned:string, real:?string, delay:?number, laterMin:number}}
 */
export function nextOnLine(leg, departures) {
  const plan = Date.parse(leg?.departure || '');
  if (!Number.isFinite(plan) || lineKey(leg) === '') return null;

  const treffer = (departures || [])
    .filter((d) => sameLine(leg, d))
    .filter((d) => sameDirection(leg.direction, d.direction))
    .map((d) => ({ d, at: Date.parse(d.real || d.planned || '') }))
    // Eine halbe Minute Luft: dieselbe Fahrt kann auf der Tafel um
    // Sekunden abweichen und waere sonst ihre eigene Nachfolgerin.
    .filter((x) => Number.isFinite(x.at) && x.at > plan + 30_000)
    .sort((a, b) => a.at - b.at)[0];

  if (!treffer) return null;
  return {
    planned: treffer.d.planned,
    real: treffer.d.real || null,
    delay: typeof treffer.d.delay === 'number' ? treffer.d.delay : null,
    laterMin: Math.round((treffer.at - plan) / 60000),
  };
}

/**
 * Der Punkt auf einem Linienzug, der `pt` am nächsten liegt - oder null,
 * wenn der Linienzug keine Strecke hergibt.
 *
 * Gebraucht für die aus dem Fahrplan hochgerechnete Zugposition: die wird
 * zwischen zwei HALTEN interpoliert, also auf der Luftlinie. Wo die Strecke
 * einen Bogen macht - Rheintal, Gotthard, jede Ausweichkurve -, liegt der
 * Punkt dadurch sichtbar neben der gezeichneten Linie. Auf den Linienzug
 * gezogen sitzt er immer da, wo der Zug auch fährt.
 *
 * Gerechnet wird in Gradkoordinaten mit einem Breitenausgleich für die
 * Länge. Über die Länge eines Streckenabschnitts ist das genau genug und
 * spart die Projektion - für einen Nähe-Vergleich reicht es allemal.
 *
 * @param {[number, number]} pt    [lat, lon]
 * @param {Array<Array<[number, number]>>} parts Linienzüge wie in geometryOf()
 * @returns {?[number, number]}
 */
export function snapToLine(pt, parts) {
  const [lat, lon] = pt;
  // Längengrade rücken polwärts zusammen - sonst zöge es den Punkt in
  // nördlichen Breiten in die falsche Richtung.
  const kx = Math.cos((lat * Math.PI) / 180);

  let best = null;
  let bestDist = Infinity;

  for (const part of parts || []) {
    for (let i = 0; i < part.length - 1; i++) {
      const [aLat, aLon] = part[i];
      const [bLat, bLon] = part[i + 1];

      // Segment relativ zum gesuchten Punkt, der damit im Ursprung liegt.
      const ax = (aLon - lon) * kx;
      const ay = aLat - lat;
      const dx = (bLon - aLon) * kx;
      const dy = bLat - aLat;

      const len2 = dx * dx + dy * dy;
      // Lotfußpunkt, auf das Segment begrenzt - sonst läge er auf der
      // Verlängerung und damit außerhalb der Strecke.
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));

      const px = ax + dx * t;
      const py = ay + dy * t;
      const dist = px * px + py * py;

      if (dist < bestDist) {
        bestDist = dist;
        best = [aLat + (bLat - aLat) * t, aLon + (bLon - aLon) * t];
      }
    }
  }
  return best;
}

/** iPhone oder iPad - auch das iPad, das sich als Mac ausgibt. */
const IOS = typeof navigator !== 'undefined'
  && (/iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

/** Vom Home-Bildschirm gestartet, nicht im Browser. */
const STANDALONE = typeof window !== 'undefined'
  && (navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)')?.matches === true);

/**
 * Warum der Standort nicht kommt - mit dem Weg, es zu ändern.
 *
 * Auf dem iPhone reicht "abgelehnt" nicht: Safari fragt nach einem Nein
 * nicht wieder, und die Web-App vom Home-Bildschirm hat gar keinen eigenen
 * Schalter. Beide hängen an "Safari-Websites" in den Ortungsdiensten - das
 * muss man wissen, sonst sucht man in den Einstellungen der App, die es
 * nicht gibt.
 *
 * @param {GeolocationPositionError|null} err  null = kein sicherer Kontext
 */
export function geoErrorText(err) {
  if (err == null) {
    return 'Standort geht nur über HTTPS. Bitte die Seite mit https:// öffnen'
      + (IOS ? ' und die App auf dem Home-Bildschirm neu anlegen.' : '.');
  }
  if (err.code === 1) {
    if (!IOS) {
      return 'Standortzugriff wurde abgelehnt. Über das Schloss-Symbol in der Adresszeile lässt er sich wieder erlauben.';
    }
    // VOM HOME-BILDSCHIRM fehlt das "aA"-Menü, auf das der Safari-Weg
    // verweist - die frühere Anleitung lief dort ins Leere.
    //
    // UND EINE ABLEHNUNG BLEIBT AM SYMBOL. iOS merkt sich die Antwort je
    // Home-Bildschirm-App, und kein Schalter in den Einstellungen setzt sie
    // zurück: gemeldet von einem iPhone, auf dem systemweit alles erlaubt
    // war und die App trotzdem sofort ablehnte, ohne zu fragen. Was hilft,
    // ist das Symbol zu löschen und neu anzulegen - dann fragt sie wieder.
    return STANDALONE
      ? 'iOS lehnt den Standort für dieses Symbol ab, ohne zu fragen. Meist hat es sich eine frühere Ablehnung '
        + 'gemerkt, die sich in den Einstellungen nicht zurücksetzen lässt. So fragt es wieder: '
        + '1. Symbol von train-maxxing auf dem Home-Bildschirm gedrückt halten → „App entfernen“ '
        + '(gemerkte Reisen bleiben nur mit Sync-Code erhalten). '
        + '2. In Safari die Seite öffnen → Teilen → „Zum Home-Bildschirm“. '
        + '3. Die neue App öffnen, „Standort“ tippen und erlauben. '
        + 'Fragt sie dann immer noch nicht: Einstellungen → Apps → Safari → Standort auf „Fragen“, '
        + 'und Datenschutz & Sicherheit → Ortungsdienste → Safari-Websites auf „Beim Verwenden der App“.'
      : 'Standortzugriff ist blockiert. Einstellungen → Datenschutz & Sicherheit → Ortungsdienste '
        + '→ Safari-Websites → „Beim Verwenden der App“. In Safari zusätzlich „aA“ → Website-Einstellungen '
        + '→ Standort → Erlauben. Danach neu laden.';
  }
  if (err.code === 2) {
    return IOS
      ? 'Standort nicht verfügbar. Sind die Ortungsdienste an? Einstellungen → Datenschutz & Sicherheit → Ortungsdienste.'
      : 'Standort ist gerade nicht verfügbar (kein GPS/Ortungsdienst).';
  }
  if (err.code === 3) return 'Standortabfrage hat zu lange gedauert. Unter freiem Himmel klappt es meist schneller.';
  return 'Standort konnte nicht ermittelt werden.';
}

/** "450 m" bzw. "1,2 km" - Fußwege in der Einheit, in der man sie geht. */
export function formatMeters(m) {
  if (!(m > 0)) return '';
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return `${(m / 1000).toFixed(1).replace('.', ',')} km`;
}

/** Gehzeit und Länge eines Fußwegs: "ca. 6 Min · 450 m". */
export function walkText(leg) {
  const teile = [];
  if (leg.durationMin > 0) teile.push(`${leg.durationEstimated ? 'ca. ' : ''}${leg.durationMin} Min`);
  const m = formatMeters(leg.distance);
  if (m) teile.push((leg.distanceEstimated ? 'ca. ' : '') + m);
  return teile.join(' · ');
}

/**
 * Das eigene Teilstück aus dem Streckenverlauf eines ganzen Zuglaufs.
 *
 * Der Zuglauf (`traindetails`) bringt die Linie von Anfang bis Ende des
 * Zuges mit; man selbst fährt meist nur ein Stück davon. Die Halte liegen
 * darauf als Stützpunkte (siehe OebbHafas::thin()), also schneidet der
 * jeweils nächste Punkt an Ein- und Ausstieg sauber.
 *
 * @returns {?Array<[number, number]>} null, wenn es nicht passt
 */
export function legGeometryFromRun(leg, run) {
  const g = run?.geometry;
  if (!Array.isArray(g) || g.length < 2) return null;
  const halte = (leg.stops || []).filter((s) => s.lat != null && s.lon != null);
  const a = halte[0] ?? leg.from;
  const b = halte[halte.length - 1] ?? leg.to;
  if (a?.lat == null || a?.lon == null || b?.lat == null || b?.lon == null) return null;

  const kx = Math.cos((a.lat * Math.PI) / 180);
  const naechster = (p, ab) => {
    let best = -1;
    let bestD = Infinity;
    for (let i = ab; i < g.length; i++) {
      const d = (g[i][0] - p.lat) ** 2 + ((g[i][1] - p.lon) * kx) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    // Rund drei Kilometer: weiter weg ist es nicht dieser Halt, sondern
    // ein anderer Zuglauf.
    return Math.sqrt(bestD) * 111 > 3 ? -1 : best;
  };
  const i = naechster(a, 0);
  if (i < 0) return null;
  const j = naechster(b, i + 1);
  if (j < 0) return null;
  return g.slice(i, j + 1);
}

/**
 * Wie viele Kilometer eine Verbindung auf der Schiene zurücklegt.
 *
 * Aus dem Streckenverlauf, wo es einen gibt; sonst aus den Geraden zwischen
 * den Halten - das unterschätzt, weil keine Strecke gerade ist. `exact`
 * sagt, ob jeder Zug seinen Verlauf hatte. Fußwege zählen nicht mit.
 *
 * @returns {?{km: number, exact: boolean}} null ohne brauchbare Koordinaten
 */
export function journeyKm(journey) {
  const zuege = (journey?.legs || []).filter((l) => l.mode === 'train');
  if (zuege.length === 0) return null;
  let meter = 0;
  let exact = true;
  for (const leg of zuege) {
    // Gemerkte Reisen haben keinen Verlauf mehr, aber dessen Länge (trips.js).
    const genau = Array.isArray(leg.geometry) && leg.geometry.length > 1;
    if (!genau && leg.railMeters > 0) {
      meter += leg.railMeters;
      continue;
    }
    if (!genau) exact = false;
    for (const part of geometryOf({ legs: [leg] })) {
      for (let i = 1; i < part.length; i++) meter += metresBetween(part[i - 1], part[i]);
    }
  }
  if (meter < 100) return null;
  return { km: meter / 1000, exact };
}

function metresBetween(a, b) {
  const r = 6371000;
  const p1 = (a[0] * Math.PI) / 180;
  const p2 = (b[0] * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((b[1] - a[1]) * Math.PI) / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function geometryOf(journey) {
  const parts = [];
  for (const leg of journey.legs || []) {
    if (leg.mode !== 'train') continue;
    if (Array.isArray(leg.geometry) && leg.geometry.length > 1) {
      parts.push(leg.geometry);
      continue;
    }
    const pts = (leg.stops || [])
      .filter((s) => s.lat != null && s.lon != null)
      .map((s) => [s.lat, s.lon]);
    if (pts.length > 1) parts.push(pts);
  }
  return parts;
}

/**
 * Die Fußwege einer Verbindung, die man auf der Karte sehen soll: jeder,
 * der den Ort wechselt und an beiden Enden Koordinaten hat. Mit der Linie
 * auf der Straße, wo es eine gibt, sonst mit der Luftlinie.
 *
 * @returns {{points: Array<[number, number]>, leg: object, exact: boolean}[]}
 */
export function walksOf(journey) {
  const out = [];
  for (const leg of journey.legs || []) {
    if (leg.mode !== 'walk' || !leg.changesPlace) continue;
    const a = leg.from, b = leg.to;
    if (a?.lat == null || a?.lon == null || b?.lat == null || b?.lon == null) continue;
    const exact = Array.isArray(leg.geometry) && leg.geometry.length > 1;
    out.push({ points: exact ? leg.geometry : [[a.lat, a.lon], [b.lat, b.lon]], leg, exact });
  }
  return out;
}

/** Alle Punkte einer Verbindung, für den Kartenausschnitt - Fußwege inklusive. */
function pointsOf(journey) {
  const pts = [];
  for (const part of geometryOf(journey)) pts.push(...part);
  for (const w of walksOf(journey)) pts.push(...w.points);
  return pts;
}

function stopsOf(journey) {
  const out = [];
  const seen = new Set();
  const all = journey.legs || [];
  const legs = all.filter((l) => l.mode === 'train');

  // Beginnt oder endet die Reise an einer Adresse, gehört die als großer
  // Punkt auf die Karte - sonst endet die gestrichelte Linie im Nichts.
  const ende = (p) => {
    if (p?.lat == null || p?.lon == null || !p.name) return;
    const key = `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ...p, major: true });
  };
  if (all[0]?.mode === 'walk') ende(all[0].from);

  legs.forEach((leg, i) => {
    const stops = (leg.stops || []).filter((s) => s.lat != null && s.lon != null);
    stops.forEach((s, j) => {
      const key = `${s.lat.toFixed(4)},${s.lon.toFixed(4)}`;
      if (seen.has(key)) return;
      seen.add(key);
      const major =
        (i === 0 && j === 0) ||
        (i === legs.length - 1 && j === stops.length - 1) ||
        j === 0 || j === stops.length - 1;
      out.push({ ...s, major });
    });
  });
  const last = all[all.length - 1];
  if (last?.mode === 'walk') ende(last.to);
  return out;
}

// ---------------------------------------------------------------------------
// Karte
// ---------------------------------------------------------------------------

export class RouteMap {
  /** Für eindeutige Verlaufs-IDs der Treppenstücke. */
  static gradZaehler = 0;

  /**
   * @param {HTMLElement} container
   * @param {{mode?: 'routes'|'works'|'station'}} [opts]
   *   `works` macht daraus eine reine Baustellenkarte: keine Routen, keine
   *   Live-Züge, eigene Beschriftung. `station` zeigt die Bahnsteige eines
   *   Bahnhofs, mit Umschalter für die Ebene. Sonst ist alles gleich —
   *   dieselbe Kachelquelle, dasselbe Zoomen und Ziehen, dieselbe
   *   Maßstabsleiste. Eine zweite Karte zu bauen hätte all das doppelt
   *   bedeutet.
   */
  constructor(container, opts = {}) {
    this.el = container;
    this.mode = ['works', 'station'].includes(opts.mode) ? opts.mode : 'routes';
    // Bahnhofsmodus: die Bahnsteige und die Ebene, die gerade gezeigt wird.
    // Siehe setStation().
    this.station = null;
    this.level = null;
    this.zoom = 7;
    this.center = { lat: 47.8, lon: 10.5 };
    // Sichtbar oder in einem verborgenen Tab? Siehe setActive().
    this.active = true;
    this.pendingView = null;
    this.ranked = [];
    this.activeIdx = 0;
    this.onSelect = null;
    this.liveTrains = [];
    // Die gerade live verfolgte Verbindung. Wird über allen Suchergebnissen
    // gezeichnet und bleibt stehen, auch wenn die Liste etwas anderes zeigt.
    this.tracked = null;
    // Bauarbeiten im Netz als eigene Ebene: sie gehören zu keiner Route und
    // sollen auch ohne Suchergebnis sichtbar sein.
    this.works = [];
    this.showWorks = false;
    this.built = false;
    // Maßstabsleiste unten links; wird bei jedem render() aktualisiert.
    this.scaleEl = null;
    // Zuletzt ermittelter Nutzer-Standort ({ lat, lon, acc } in m). Wird
    // vom "◎"-Button gefüllt und in renderOverlay() als Marker gezeichnet.
    this.userLocation = null;
    // Laufende watchPosition-ID zum Verfeinern der Genauigkeit; wird
    // gestoppt, sobald acc <= LOCATE_TARGET_ACC oder LOCATE_MAX_WATCH_MS.
    this._geoWatchId = null;
    this._geoWatchStop = null;
  }

  /** Baut das Grundgerüst einmalig auf. */
  build() {
    if (this.built) return;
    this.el.replaceChildren();
    this.el.classList.remove('is-empty');

    this.viewport = document.createElement('div');
    this.viewport.className = 'map__viewport';

    this.tileLayer = document.createElement('div');
    this.tileLayer.className = 'map__tiles';
    if (!TILES.url) this.tileLayer.classList.add('is-off');

    this.svg = document.createElementNS(NS, 'svg');
    this.svg.setAttribute('class', 'map__svg');
    this.svg.setAttribute('role', 'img');
    this.svg.setAttribute('aria-label', this.mode === 'works'
      ? 'Karte der Baustellen im Netz'
      : 'Karte der gefundenen Zugverbindungen');

    this.viewport.append(this.tileLayer, this.svg);

    // --- Bedienelemente ---
    const controls = document.createElement('div');
    controls.className = 'map__controls';
    const btn = (label, title, fn, extraClass = '') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'map__btn' + (extraClass ? ' ' + extraClass : '');
      b.textContent = label;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
      return b;
    };
    const zeigAlles = {
      works: 'Alle Baustellen zeigen',
      station: 'Ganzen Weg zeigen',
    }[this.mode] || 'Ganze Route zeigen';

    controls.append(
      btn('+', 'Hineinzoomen', () => this.zoomSmooth(1)),
      btn('−', 'Herauszoomen', () => this.zoomSmooth(-1)),
      btn('⤢', zeigAlles, () => { this.fit(); this.render(); }),
    );
    // Im Bahnhof hilft der eigene Standort nicht weiter: die Karte zeigt
    // ohnehin nur den Umstieg, und drinnen taugt GPS nichts.
    if (this.mode !== 'station') {
      // Kleine Lücke vor dem Standort-Button, damit er als eigene Gruppe wirkt.
      controls.append(btn('◎', 'Meinen Standort zeigen', (b) => this.locate(b), 'map__btn--locate'));
    }

    const attr = document.createElement('a');
    attr.className = 'map__attr';
    attr.href = 'https://www.openstreetmap.org/copyright';
    attr.target = '_blank';
    attr.rel = 'noopener noreferrer';
    attr.textContent = TILES.attribution;

    // Maßstabsleiste — Standard-UX-Element unten links; wird pro Render neu skaliert.
    this.scaleEl = document.createElement('div');
    this.scaleEl.className = 'map__scale';
    this.scaleEl.setAttribute('aria-hidden', 'true');
    const scaleBar = document.createElement('span');
    scaleBar.className = 'map__scale-bar';
    const scaleLbl = document.createElement('span');
    scaleLbl.className = 'map__scale-label';
    this.scaleEl.append(scaleBar, scaleLbl);

    this.viewport.append(controls, attr, this.scaleEl);
    if (this.mode === 'station') this.viewport.append(this.buildLevelControl());
    this.el.append(this.viewport);

    // Karte tastaturbedienbar machen (Pfeile / +- / Home).
    this.viewport.setAttribute('tabindex', '0');
    this.viewport.setAttribute('role', 'application');
    this.viewport.setAttribute('aria-label',
      'Karte — Pfeiltasten verschieben, Plus und Minus zoomen, Home zeigt alles');

    this.hint = document.createElement('p');
    this.hint.className = 'map__hint';
    this.hint.textContent = this.hintText();
    this.el.append(this.hint);

    this.bindGestures();
    this.built = true;
  }

  bindGestures() {
    const vp = this.viewport;
    let dragging = false;
    let moved = 0;
    let last = null;
    const pointers = new Map();
    let pinchDist = 0;
    // Mitte zwischen den beiden Fingern, im Kasten der Karte. Der Ort darunter
    // bleibt beim Zoomen unter den Fingern - wie bei jeder anderen Karte.
    let pinchMid = null;
    let pinchZoomed = false;
    const mitteVon = (a, b) => {
      const r = vp.getBoundingClientRect();
      return { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
    };
    // Das beim Drücken getroffene Element merken. Nötig, weil
    // setPointerCapture das Ziel späterer Events auf den Viewport umbiegt -
    // beim Klick wäre e.target dann der Viewport und nicht die Route.
    let downTarget = null;

    vp.addEventListener('pointerdown', (e) => {
      // Bedienelemente nicht abfangen: sonst schnappt sich der Viewport per
      // setPointerCapture den Pointer und der Klick erreicht den Knopf nie.
      if (e.target.closest?.('.map__controls, .map__attr')) return;

      // Der erste Finger einer neuen Berührung (bzw. jede Maus) beginnt
      // frisch. Ging vorher ein pointerup verloren - der angetippte Zug wurde
      // beim Nachladen neu gezeichnet und aus dem DOM genommen, oder der
      // Finger verließ die Karte -, bliebe sonst ein "Geisterfinger" in
      // der Liste: jede neue Berührung zählte als zweiter Finger, und die
      // Karte ließ sich nur noch zoomen, nicht mehr verschieben.
      if (e.isPrimary) pointers.clear();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        dragging = true;
        moved = 0;
        last = { x: e.clientX, y: e.clientY };
        downTarget = e.target;
        // Kein setPointerCapture hier: das würde den Klick auf Routen und
        // Züge verschlucken. Es wird erst gesetzt, wenn wirklich gezogen wird.
        vp.classList.add('is-dragging');
      } else if (pointers.size === 2) {
        dragging = false;
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        pinchMid = mitteVon(a, b);
      }
    });

    vp.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mitte = mitteVon(a, b);
        // STUFENLOS: der Zoom folgt dem Fingerabstand (doppelter Abstand =
        // eine Stufe), und die Karte wandert mit der Mitte zwischen den
        // Fingern. Vorher sprang sie bei je 12 px um eine halbe Stufe, und
        // immer um die Kartenmitte statt um die Finger.
        if (pinchDist > 0 && d > 0) {
          if (pinchMid) this.panBy(pinchMid.x - mitte.x, pinchMid.y - mitte.y);
          this.zoomBy(Math.log2(d / pinchDist), mitte.x, mitte.y, true);
          pinchZoomed = true;
        }
        pinchDist = d;
        pinchMid = mitte;
        return;
      }

      if (!dragging || !last) return;
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      moved += Math.abs(dx) + Math.abs(dy);

      // Erst ab einer echten Ziehbewegung den Pointer einfangen. Bis dahin
      // bleibt ein Klick ein Klick - auch wenn die Maus ein, zwei Pixel wackelt.
      if (moved > 6 && !vp.hasPointerCapture?.(e.pointerId)) {
        try { vp.setPointerCapture(e.pointerId); } catch { /* egal */ }
      }
      if (moved <= 6) return;

      last = { x: e.clientX, y: e.clientY };
      this.panBy(-dx, -dy);
    });

    const end = (e) => {
      if (!pointers.delete(e.pointerId)) return;
      if (pointers.size < 2) {
        pinchDist = 0;
        pinchMid = null;
        // Züge erst nach der Geste nachladen, nicht bei jedem Zwischenschritt.
        if (pinchZoomed) this.onViewChange && this.onViewChange();
        pinchZoomed = false;
      }
      if (pointers.size === 1) {
        // Ein Finger vom Zoomen gehoben: mit dem anderen weiter verschieben,
        // statt bis zum Loslassen festzustecken.
        const [rest] = pointers.values();
        dragging = true;
        last = { x: rest.x, y: rest.y };
        moved = Math.max(moved, 7);
      }
      if (pointers.size === 0) {
        dragging = false;
        last = null;
        vp.classList.remove('is-dragging');
        // Erst nach dem Loslassen nachladen, nicht bei jeder Mausbewegung.
        if (moved > 6) this.onViewChange && this.onViewChange();
      }
    };
    // Am Fenster statt am Viewport: endet die Berührung außerhalb der Karte
    // oder auf einem inzwischen entfernten Element, erreicht das Ereignis den
    // Viewport nie - das Fenster schon.
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);

    // Zoom auf den Mauszeiger — gedrosselt, damit Trackpads mit hoher
    // Event-Rate nicht durch die Zoomstufen rasen. Zwei Kniffe:
    //   1. deltaY sammeln und höchstens einmal pro Animationsframe anwenden.
    //   2. Schrittweite proportional zur Rolle, gedeckelt auf ±0.4 pro Frame.
    // Ergebnis: Mausrad-Ticks fühlen sich träger an, Trackpad-Wischer laufen
    // in einer flüssigen Bewegung statt in Sprüngen.
    let wheelAccum = 0;
    let wheelPos = null;
    let wheelRaf = 0;
    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.stopZoomSmooth();
      // deltaMode LINE (Firefox) und PAGE liefern kleine Zahlen — hochskalieren.
      const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      wheelAccum += e.deltaY * factor;
      const r = vp.getBoundingClientRect();
      wheelPos = { x: e.clientX - r.left, y: e.clientY - r.top };

      if (wheelRaf) return;
      wheelRaf = requestAnimationFrame(() => {
        wheelRaf = 0;
        if (Math.abs(wheelAccum) < 1) { wheelAccum = 0; return; }
        // 240 = "Ein voller Maus-Klick" (≈ deltaY 120 * 2) ergibt +0.5 Zoom.
        const raw = -wheelAccum / 240;
        const step = Math.max(-0.4, Math.min(0.4, raw));
        wheelAccum = 0;
        this.zoomBy(step, wheelPos?.x, wheelPos?.y);
      });
    }, { passive: false });

    // Ein Klick, der kein Ziehen war, trifft Zug oder Route.
    vp.addEventListener('click', (e) => {
      if (moved > 6) return;

      // Bevorzugt das beim Drücken getroffene Element - nach einem
      // Pointer-Capture zeigt e.target sonst auf den Viewport.
      const hit = downTarget && vp.contains(downTarget) ? downTarget : e.target;

      // Züge zuerst: sie liegen über den Linien.
      const train = hit.closest?.('.map__train');
      if (train?.dataset.jid) {
        const t = this.trainsOnMap().trains.find((x) => x.jid === train.dataset.jid);
        if (t && this.onTrainClick) {
          this.onTrainClick(t);
          return;
        }
      }

      const bau = hit.closest?.('.map__work-hit');
      if (bau && this.works[Number(bau.dataset.work)]) {
        const r = (this.viewport || this.el).getBoundingClientRect();
        this.showWorkPopup(this.works[Number(bau.dataset.work)], e.clientX - r.left, e.clientY - r.top);
        return;
      }

      const g = hit.closest?.('.map__route');
      if (g && this.onSelect) {
        const idx = Number(g.dataset.index);
        this.onSelect(idx);
        // Welche Verbindung ist das? Ein kleines Fenster an der Stelle des
        // Tipps - die Liste liegt oft weit unter der Karte.
        const r = (this.viewport || this.el).getBoundingClientRect();
        this.showRoutePopup(idx, e.clientX - r.left, e.clientY - r.top);
        return;
      }
      this.hideRoutePopup();
    });

    // Doppelklick zum Reinzoomen auf den Zeiger — klassisches Karten-UX.
    // Auf Bedienelemente nicht reagieren, sonst zoomt der Klick auf "+".
    vp.addEventListener('dblclick', (e) => {
      if (e.target.closest?.('.map__controls, .map__attr')) return;
      e.preventDefault();
      const r = vp.getBoundingClientRect();
      this.zoomSmooth(1, e.clientX - r.left, e.clientY - r.top);
    });

    // Tastaturbedienung bei fokussierter Karte.
    vp.addEventListener('keydown', (e) => {
      // Nur reagieren, wenn der Viewport selbst den Fokus hat — sonst
      // greift die Route-Tastaturlogik (Enter/Space) zusätzlich zu.
      if (e.target !== vp) return;
      const step = e.shiftKey ? 160 : 80;
      let handled = true;
      switch (e.key) {
        case '+': case '=':  this.zoomSmooth(1); break;
        case '-': case '_':  this.zoomSmooth(-1); break;
        case 'ArrowLeft':    this.panBy(-step, 0); break;
        case 'ArrowRight':   this.panBy( step, 0); break;
        case 'ArrowUp':      this.panBy(0, -step); break;
        case 'ArrowDown':    this.panBy(0,  step); break;
        case 'Home':         this.fit(); this.render(); break;
        default:             handled = false;
      }
      if (handled) {
        e.preventDefault();
        this.onViewChange && this.onViewChange();
      }
    });
  }

  size() {
    return {
      w: this.viewport?.clientWidth || this.el.clientWidth || 800,
      h: this.viewport?.clientHeight || 380,
    };
  }

  panBy(dx, dy) {
    // Das Fenster hängt an der Stelle des Tipps - beim Verschieben passt es nicht mehr.
    this.hideRoutePopup();
    const { lat, lon } = this.center;
    const z = this.zoom;
    this.center = {
      lat: yToLat(latToY(lat, z) + dy, z),
      lon: xToLon(lonToX(lon, z) + dx, z),
    };
    // Beim Ziehen NICHT neu zeichnen: pointermove feuert auf schnellen
    // Mäusen und Trackpads über hundertmal pro Sekunde, und jedes render()
    // baut Kachelgitter und SVG-Overlay komplett neu auf. renderFast()
    // verschiebt nur die fertigen Ebenen.
    this.renderFast();
  }

  /**
   * Höchstens ein render() je Animationsframe.
   *
   * Mit Rückfallebene: geht der Frame verloren - Seite im Hintergrund, App
   * pausiert, WebView zeichnet nach dem Zurückkehren nicht neu -, blieb
   * `_renderRaf` für immer gesetzt. Jedes weitere Verschieben kehrte dann
   * hier sofort um, nur das Zoomen (das direkt zeichnet) ging noch. Genau
   * so sah der Fehler auf dem Telefon aus.
   */
  renderSoon() {
    if (this._renderRaf) return;
    const jetzt = () => {
      cancelAnimationFrame(this._renderRaf);
      clearTimeout(this._renderTimer);
      this._renderRaf = null;
      this._renderTimer = null;
      this.render();
    };
    this._renderRaf = requestAnimationFrame(jetzt);
    this._renderTimer = setTimeout(jetzt, 150);
  }

  /**
   * Zoomen in einer kurzen Bewegung statt in einem Sprung - für Knöpfe,
   * Tasten und Doppelklick. Jeder Frame legt ein Drittel des restlichen Wegs
   * zurück; nach gut 200 ms ist die neue Stufe erreicht. Ein zweiter Druck
   * während der Bewegung verschiebt das Ziel, statt sie abzubrechen: zweimal
   * "+" schnell hintereinander ergibt zwei Stufen.
   */
  zoomSmooth(delta, px, py) {
    const ziel = (this._zoomZiel ?? this.zoom) + delta;
    this._zoomZiel = Math.max(TILES.minZoom, Math.min(TILES.maxZoom, ziel));
    this._zoomAnker = [px, py];
    if (this._zoomLauf) return;

    const schritt = () => {
      // Animationsframe mit Zeitgeber als Rückfall - in einem Tab im
      // Hintergrund kommt der Frame sonst nie, und der Zoom bliebe hängen.
      cancelAnimationFrame(this._zoomLauf?.raf);
      clearTimeout(this._zoomLauf?.timer);
      const rest = this._zoomZiel - this.zoom;
      const fertig = Math.abs(rest) < 0.02;
      this.zoomBy(fertig ? rest : rest / 3, ...this._zoomAnker, true);
      if (fertig) {
        this._zoomLauf = null;
        this._zoomZiel = null;
        this.onViewChange && this.onViewChange();
        return;
      }
      this._zoomLauf = { raf: requestAnimationFrame(schritt), timer: setTimeout(schritt, 50) };
    };
    this._zoomLauf = { raf: requestAnimationFrame(schritt), timer: setTimeout(schritt, 50) };
  }

  /** Eine laufende zoomSmooth()-Bewegung anhalten, wo sie gerade ist. */
  stopZoomSmooth() {
    if (!this._zoomLauf) return;
    cancelAnimationFrame(this._zoomLauf.raf);
    clearTimeout(this._zoomLauf.timer);
    this._zoomLauf = null;
    this._zoomZiel = null;
  }

  /**
   * @param {boolean} [quiet] Mitten in einer Bewegung: noch keine Züge
   *   nachladen lassen, das passiert am Ende einmal.
   */
  zoomBy(delta, px, py, quiet = false) {
    this.hideRoutePopup();
    const z0 = this.zoom;
    const z1 = Math.max(TILES.minZoom, Math.min(TILES.maxZoom, z0 + delta));
    if (z1 === z0) return;

    const { w, h } = this.size();
    // Ohne Bezugspunkt um die Mitte zoomen.
    const ax = px ?? w / 2;
    const ay = py ?? h / 2;

    // Geoposition unter dem Zeiger festhalten.
    const cx = lonToX(this.center.lon, z0);
    const cy = latToY(this.center.lat, z0);
    const gx = cx + (ax - w / 2);
    const gy = cy + (ay - h / 2);
    const lat = yToLat(gy, z0);
    const lon = xToLon(gx, z0);

    const nx = lonToX(lon, z1) - (ax - w / 2);
    const ny = latToY(lat, z1) - (ay - h / 2);

    this.zoom = z1;
    this.center = { lat: yToLat(ny, z1), lon: xToLon(nx, z1) };
    // Zoomen kommt fast immer in vielen kleinen Schritten - Mausrad, zwei
    // Finger, die Animation der Knöpfe. Auch hier nur transformieren.
    this.renderFast();
    if (!quiet) this.onViewChange && this.onViewChange();
  }

  /** Setzt Ausschnitt und Zoom so, dass alles Gezeigte hineinpasst. */
  fit() {
    this.stopZoomSmooth();
    const pts = [];

    // Im Bahnhof zählen die beiden beteiligten Bahnsteige, nicht der ganze
    // Bahnhof: bei Frankfurt Hbf lägen sonst achtundzwanzig Gleise im Bild
    // und die zwei, um die es geht, wären zwei Striche unter vielen. Sind sie
    // nicht bekannt, bleibt der Überblick über alle.
    if (this.mode === 'station') {
      // Es gibt nur noch Punkte, also passen sie auch den Ausschnitt an:
      // erst die beiden beteiligten Gleise, sonst alle.
      const gleise = this.gleispunkte();
      for (const gl of gleise) {
        if (gl.rolle) pts.push(gl.pos);
      }
      // Ein eingezeichneter Laufweg gehört ganz ins Bild - er kann weiter
      // ausholen als die beiden Gleispunkte, etwa über den Querbahnsteig.
      for (const p of this.station?.walk?.points || []) pts.push([p[0], p[1]]);
      if (pts.length < 2) {
        for (const gl of gleise) pts.push(gl.pos);
      }

      // NAH HERAN. Der Ausschnitt richtet sich nach den beiden Gleisen, um
      // die es geht — sonst nichts. Liegen sie nebeneinander, ist das ein
      // sehr enger Ausschnitt, und genau der ist richtig: die Frage lautet
      // „wo genau", nicht „wie sieht der Bahnhof aus".
      //
      // Die Untergrenze verhindert nur den Grenzfall, dass zwei Punkte
      // praktisch aufeinanderliegen und die Karte bis auf den Zentimeter
      // hineinzoomt. Zwanzig Meter reichen dafür.
      if (pts.length >= 2) {
        const mLat = pts.reduce((a, q) => a + q[0], 0) / pts.length;
        const mLon = pts.reduce((a, q) => a + q[1], 0) / pts.length;
        const dLat = MIN_STATION_SPAN_M / 2 / 111_320;
        const dLon = MIN_STATION_SPAN_M / 2
          / (111_320 * Math.max(0.2, Math.cos((mLat * Math.PI) / 180)));
        pts.push([mLat - dLat, mLon - dLon], [mLat + dLat, mLon + dLon]);
      }

      this.fitPoints(pts, 55);
      return;
    }

    // Auf der Baustellenkarte gibt es keine Routen — dort sind die
    // Abschnitte selbst der Inhalt.
    if (this.mode === 'works') {
      for (const w of this.works) {
        for (const p of [w.from, w.to]) {
          if (p && p.lat != null && p.lon != null) pts.push([p.lat, p.lon]);
        }
      }
      this.fitPoints(pts);
      return;
    }


    for (const e of this.ranked) pts.push(...pointsOf(e.journey));
    // Ohne Suchergebnisse trotzdem etwas zeigen: die verfolgte Route.
    if (pts.length < 2 && this.tracked) pts.push(...this.tracked.geometry.flat());
    this.fitPoints(pts);
  }

  /** Ausschnitt so wählen, dass alle Punkte hineinpassen. */
  fitPoints(pts, pad = 40) {
    if (pts.length < 2) return;
    // Verborgen ist die Karte null Pixel groß - der Ausschnitt wäre falsch.
    // Also merken und beim Sichtbarwerden nachholen; der letzte Wunsch gilt.
    if (!this.active) {
      this.pendingView = () => this.fitPoints(pts, pad);
      return;
    }
    // NOCH OHNE ECHTE GRÖSSE: Der Lageplan im Umstieg entsteht manchmal,
    // während sein Kasten noch aufklappt und kaum breit ist. Dann passte
    // nichts hinein, die Schleife unten zoomte bis ganz hinaus, und Weg und
    // Gleise lagen alle auf einem Pixel - "die gelben Linien fehlen". Also
    // warten, bis der Kasten Platz hat, und dann einpassen.
    const vp = this.viewport || this.el;
    if (vp.clientWidth < 2 * pad + 40 || vp.clientHeight < 2 * pad + 40) {
      this.pendingView = () => this.fitPoints(pts, pad);
      this.refitWhenSized();
      return;
    }

    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    for (const [la, lo] of pts) {
      if (la < minLat) minLat = la;
      if (la > maxLat) maxLat = la;
      if (lo < minLon) minLon = lo;
      if (lo > maxLon) maxLon = lo;
    }

    const { w, h } = this.size();
    let z = TILES.maxZoom;
    while (z > TILES.minZoom) {
      const dx = Math.abs(lonToX(maxLon, z) - lonToX(minLon, z));
      const dy = Math.abs(latToY(minLat, z) - latToY(maxLat, z));
      if (dx <= w - 2 * pad && dy <= h - 2 * pad) break;
      z -= 0.5;
    }

    this.zoom = z;
    this.center = { lat: (minLat + maxLat) / 2, lon: (minLon + maxLon) / 2 };
  }

  setData(ranked, activeIdx, onSelect) {
    const hadNone = this.ranked.length === 0;
    // Eine neue Liste: die Nummer im offenen Fenster stimmt nicht mehr.
    if (ranked !== this.ranked && this.routePopup && ranked?.[this.popupIndex ?? -1]?.journey !== this.ranked[this.popupIndex ?? -1]?.journey) this.hideRoutePopup();
    this.ranked = ranked || [];
    this.activeIdx = activeIdx || 0;
    this.onSelect = onSelect;

    // Die Karte bleibt immer sichtbar - ohne Ergebnisse zeigt sie den
    // Überblick über den deutschsprachigen Raum, und die Routen kommen dazu,
    // sobald eine Suche läuft.
    this.build();
    if (this.ranked.length > 0 && hadNone) this.fit();
    this.render();
    this.updateHint();
  }

  /**
   * Auf eine einzelne Verbindung zoomen.
   *
   * Gerufen, wenn jemand eine Verbindung auswählt — in der Liste oder auf der
   * Karte. Der Ausschnitt über ALLEN Treffern taugt für den Überblick, aber
   * nicht für die eine, die man sich gerade ansieht: Zürich–Wien und
   * Zürich–Wien über München liegen darin fast übereinander, und wo die
   * gewählte Route entlangführt, erkennt man erst beim Hineinzoomen.
   *
   * Zoomt NICHT, wenn die Route schon vollständig und groß genug im Bild
   * liegt: sonst springt der Ausschnitt bei jedem Klick in der Liste, auch
   * wenn er längst passt. `fitPoints` setzt zudem den Mittelpunkt neu, und
   * das allein ist schon eine sichtbare Bewegung.
   */
  focusJourney(index) {
    const entry = this.ranked[index];
    if (!entry) return;
    if (!this.active) {
      this.pendingView = () => this.focusJourney(index);
      return;
    }

    const pts = pointsOf(entry.journey);
    if (pts.length < 2) return;

    const { w, h } = this.size();
    const xs = pts.map(([, lo]) => lonToX(lo, this.zoom));
    const ys = pts.map(([la]) => latToY(la, this.zoom));
    const bx = Math.max(...xs) - Math.min(...xs);
    const by = Math.max(...ys) - Math.min(...ys);

    // Passt sie ins Bild und füllt es zu mindestens einem Drittel, ist der
    // Ausschnitt in Ordnung — dann nur nachzentrieren, wenn sie herausragt.
    const passt = bx <= w - 80 && by <= h - 80;
    const grossGenug = bx > (w - 80) / 3 || by > (h - 80) / 3;
    if (passt && grossGenug && this.imAusschnitt(pts)) return;

    this.fitPoints(pts);
    this.render();
  }

  /** Liegen alle Punkte im sichtbaren Ausschnitt? */
  imAusschnitt(pts) {
    const { w, h } = this.size();
    const toPx = this.projector();
    return pts.every(([la, lo]) => {
      const [x, y] = toPx([la, lo]);
      return x >= 0 && y >= 0 && x <= w && y <= h;
    });
  }

  updateHint() {
    if (!this.hint) return;
    this.hint.classList.remove('is-error');
    this.hint.textContent = this.hintText();
  }

  /** Die Zeile unter der Karte — sie sagt, was hier zu sehen und zu tun ist. */
  hintText() {
    if (this.mode === 'station') {
      if (this.levelsPresent().length < 2) return 'Ziehen zum Verschieben, Scrollen zum Zoomen.';
      const z = this.transferLevels();
      const L = this.level;
      if (z && L != null && (this.station?.connectors || []).length > 0) {
        // Beide Gleise auf derselben Ebene, aber nicht am selben Bahnsteig:
        // dann führt der Weg fast immer über die Unterführung.
        // Am selben Bahnsteig gibt es keinen Weg über die Unterführung.
        if (this.station?.samePlatform && z.target === L && z.from === L) {
          return 'Beide Gleise liegen am selben Bahnsteig — nur die Seite wechseln.';
        }
        if (z.target === L && z.from === L) {
          return 'Beide Gleise liegen auf dieser Ebene — der Weg führt über Treppe, '
            + 'Rolltreppe oder Aufzug in die Unter- bzw. Überführung. Mit ▲ ▼ die Ebene wechseln.';
        }
        if (z.target === L) return 'Ebene des Abfahrtsgleises. Mit ▲ ▼ die Ebene wechseln.';
        return `Das Abfahrtsgleis liegt auf Ebene ${levelName(z.target)} — hervorgehoben ist, `
          + `was von hier nach ${z.target < L ? 'unten' : 'oben'} führt. Mit ▲ ▼ die Ebene wechseln.`;
      }
      return 'Ziehen und zoomen. Mit ▲ ▼ die Ebene wechseln — was woanders liegt, ist blass.';
    }
    if (this.mode === 'works') {
      if (this.works.length === 0) return 'Zurzeit sind keine größeren Baustellen gemeldet.';
      // Zwei Darstellungen, zwei Aussagen — das gehört dazugesagt, sonst
      // liest man die dünne Verbindung als Streckenverlauf.
      const exakt = this.works.filter((w) => w.geometry?.length > 1).length;
      return exakt === 0
        ? 'Ringe: Anfang und Ende des gesperrten Abschnitts — der Verlauf dazwischen ist nicht bekannt.'
        : 'Kräftige Linie: der gesperrte Abschnitt auf der Strecke. Ringe: Anfang und Ende, '
          + 'wo der Verlauf nicht bekannt ist.';
    }
    return this.ranked.length === 0
      ? 'Start und Ziel wählen — die Routen erscheinen hier.'
      : 'Ziehen zum Verschieben, Scrollen zum Zoomen. Auf eine Linie tippen wählt die Verbindung.';
  }

  setLiveTrains(trains) {
    this.liveTrains = trains || [];
    if (this.built) this.render();
  }

  /**
   * Die gerade verfolgte Verbindung auf der Karte hervorheben.
   *
   * Sie wird zusätzlich zu den Suchergebnissen gezeichnet und liegt darüber:
   * wer im Zug sitzt, will seine Route sehen, auch wenn die Liste inzwischen
   * eine ganz andere Suche zeigt. `position` ist die aktuelle Zugposition,
   * soweit bekannt — sonst null.
   *
   * @param {?object} route {geometry: [[lat,lon][]], stops: [], label, position}
   */
  setTrackedRoute(route) {
    this.tracked = route || null;
    if (this.built) this.render();
  }

  // -------------------------------------------------------------------
  // Bahnhofsmodus
  // -------------------------------------------------------------------

  /**
   * Bahnsteige setzen.
   *
   * @param {object} st {platforms, from, to, fromTrack, toTrack, trackPoints}
   *   `from`/`to` sind die beiden beteiligten Bahnsteige aus `platforms`,
   *   soweit die Gleisnummern bekannt sind — sonst null. `trackPoints` sind
   *   die Haltepunkte auf den Gleisen, Gleisnummer → [lat, lon].
   */
  setStation(st) {
    this.station = st ? RouteMap.wholeLevels(st) : null;
    this.level = this.defaultLevel();
    if (!this.built) return;
    this.fit();
    this.render();
    this.updateLevelControl();
    this.updateHint();
  }

  /**
   * NUR GANZE EBENEN. OSM kennt Zwischenstufen - Rampen und Podeste auf
   * 0.2, 0.3, 0.5, 0.7 (Erfurt, Stuttgart). Als eigene Ebenen im Umschalter
   * zeigten sie fast nichts, und was darauf lag, stand auf jeder anderen
   * Ebene blass da. Jede Angabe wird auf die nächste ganze Ebene gerundet
   * (0.5 nach oben); die Grundrisse vom Server sind schon ganzzahlig.
   */
  static wholeLevels(st) {
    const r = (lv) => {
      if (lv == null || lv === '') return lv ?? null;
      const n = Number(lv);
      return Number.isFinite(n) ? (Math.round(n) || 0) : lv;
    };
    const mitEbene = (o) => (o && typeof o === 'object' && 'level' in o ? { ...o, level: r(o.level) } : o);
    return {
      ...st,
      platforms: (st.platforms || []).map(mitEbene),
      from: mitEbene(st.from),
      to: mitEbene(st.to),
      connectors: (st.connectors || []).map((c) => ({
        ...c,
        levels: [...new Set((c.levels || []).map(r))],
      })),
      walk: st.walk ? {
        ...st.walk,
        points: (st.walk.points || []).map((p) => [p[0], p[1], r(p[2]), ...p.slice(3)]),
      } : st.walk,
    };
  }

  /**
   * Welche Ebene wird zuerst gezeigt?
   *
   * Die des ABFAHRTSGLEISES, nicht die des Ankunftsgleises: der Weg dorthin
   * ist die Frage, und dort will man wissen, wo man herauskommt. Kennt OSM
   * keine Ebenen, bleibt es bei null — dann gibt es auch nichts umzuschalten.
   */
  defaultLevel() {
    const st = this.station;
    if (!st) return null;
    // MIT TREPPEN UND AUFZÜGEN beginnt der Plan dort, wo man aussteigt: dort
    // steht hervorgehoben, welcher Aufgang Richtung Abfahrtsgleis führt, und
    // ▲ ▼ folgt dem Weg Ebene für Ebene. Ohne sie gibt es auf der
    // Ankunftsebene nichts zu sehen, was weiterhilft.
    if ((st.connectors || []).length > 0 && st.from?.level != null
      && st.to?.level != null && st.from.level !== st.to.level) {
      return st.from.level;
    }
    // Mit gezeichnetem Weg beginnt der Plan an seinem Anfang - auch wenn
    // ein Ende eine U-Bahn ist, die OSM nicht als Gleis des Bahnhofs führt.
    const weg = st.walk?.points;
    if ((st.from?.level == null || st.to?.level == null) && weg?.length) return Number(weg[0][2]) || 0;
    if (st.to?.level != null) return st.to.level;
    if (st.from?.level != null) return st.from.level;
    // Ohne bekanntes Gleis: die Ebene mit den MEISTEN Gleisen. Vorher galt
    // E, sobald dort irgendetwas lag - in Karlsruhe die Haltestellen am
    // Vorplatz (21-24), in Stuttgart nur Treppen. Die Fernbahngleise auf +1
    // standen dann blass da, als lägen sie woanders.
    const zahl = new Map();
    for (const p of st.platforms || []) {
      if (p.level == null) continue;
      zahl.set(p.level, (zahl.get(p.level) || 0) + Math.max(1, (p.tracks || []).length));
    }
    if (zahl.size > 0) {
      return [...zahl].sort((x, y) => y[1] - x[1] || Math.abs(x[0]) - Math.abs(y[0]))[0][0];
    }
    const ebenen = this.levelsPresent();
    // Gleise ohne Ebene, aber Treppen mit: die Gleise liegen dann fast
    // immer auf 0, und dort beginnt der Plan.
    if (ebenen.includes(0)) return 0;
    return ebenen[0] ?? null;
  }

  /**
   * Alle Ebenen, die im Bild vorkommen, von oben nach unten.
   *
   * Dazu gehören auch die Ebenen, zu denen nur Treppen und Aufzüge führen:
   * das Untergeschoss zwischen Gleis 8 (Ebene 0) und Gleis 33 (Ebene −4) in
   * Zürich hat keinen einzigen Bahnsteig, ist aber genau der Weg.
   */
  levelsPresent() {
    const st = this.station;
    if (!st) return [];
    const set = new Set();
    for (const p of st.platforms || []) if (p.level != null) set.add(p.level);
    // Die Ebenen des gezeichneten Weges: am Münchner Hbf führt er von den
    // Gleisen auf 0 bis zur U-Bahn auf −4.
    for (const p of st.walk?.points || []) if (Number.isInteger(Number(p[2]))) set.add(Number(p[2]));
    const [lo, hi] = this.levelRange();
    for (const c of st.connectors || []) {
      for (const lv of c.levels || []) if (lv >= lo && lv <= hi) set.add(lv);
    }
    return [...set].sort((a, b) => b - a);
  }

  /**
   * Welche Ebenen gehören zum Bahnhof?
   *
   * Im Umkreis stehen auch Bürohäuser mit Aufzügen bis in den fünften
   * Stock - an Zürich HB kamen so die Ebenen +1 bis +5 in den Umschalter,
   * auf denen es nichts zu sehen gibt. Gezählt wird deshalb von zwei Ebenen
   * unter dem tiefsten bis eine über dem höchsten Bahnsteig. Kennt OSM gar
   * keine Bahnsteigebenen - an deutschen Bahnhöfen häufig -, gelten die
   * Gleise als Ebene 0.
   */
  levelRange() {
    const lv = (this.station?.platforms || []).map((p) => p.level).filter((v) => v != null)
      .concat((this.station?.walk?.points || []).map((p) => Number(p[2])).filter(Number.isFinite));
    if (lv.length === 0) return [-3, 1];
    return [Math.min(...lv) - 2, Math.max(...lv) + 1];
  }

  /**
   * Wohin geht es? Die Ebene des Abfahrtsgleises - und von der des
   * Ankunftsgleises aus gesehen die Richtung dorthin.
   *
   * @returns {?{target:number, from:?number}}
   */
  transferLevels() {
    const st = this.station;
    const target = st?.to?.level ?? null;
    return target == null ? null : { target, from: st?.from?.level ?? null };
  }

  /** Der Umschalter am Bildrand: eine Ebene hoch, eine tiefer. */
  buildLevelControl() {
    const box = document.createElement('div');
    box.className = 'map__levels';
    box.hidden = true;

    const mk = (label, title, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'map__level-btn';
      b.textContent = label;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      return b;
    };

    this.levelUp = mk('▲', 'Eine Ebene höher', () => this.stepLevel(1));
    this.levelOut = document.createElement('span');
    this.levelOut.className = 'map__level-value';
    this.levelDown = mk('▼', 'Eine Ebene tiefer', () => this.stepLevel(-1));

    box.append(this.levelUp, this.levelOut, this.levelDown);
    this.levelBox = box;
    return box;
  }

  /** Eine Ebene weiter, so weit es welche gibt. */
  stepLevel(richtung) {
    const ebenen = this.levelsPresent();
    if (ebenen.length < 2) return;
    // Die Liste ist von oben nach unten sortiert — "höher" heißt rückwärts.
    const i = Math.max(0, ebenen.indexOf(this.level));
    const next = ebenen[Math.min(ebenen.length - 1, Math.max(0, i - richtung))];
    if (next === this.level) return;
    this.level = next;
    this.render();
    this.updateLevelControl();
    this.updateHint();
  }

  updateLevelControl() {
    if (!this.levelBox) return;
    const ebenen = this.levelsPresent();

    // Ohne Ebenenangaben in OSM gibt es nichts umzuschalten — dann bleibt der
    // Knopf ganz weg, statt untätig herumzustehen.
    this.levelBox.hidden = ebenen.length < 2;
    if (this.levelBox.hidden) return;

    const i = ebenen.indexOf(this.level);
    this.levelOut.textContent = levelName(this.level);
    this.levelOut.title = levelWords(this.level);
    this.levelUp.disabled = i <= 0;
    this.levelDown.disabled = i < 0 || i >= ebenen.length - 1;
  }

  /**
   * Die Bahnsteige des Bahnhofs, Ankunfts- und Abfahrtsgleis hervorgehoben.
   *
   * NACH EBENEN GETRENNT: was auf der gerade gezeigten Ebene liegt, ist
   * kräftig gezeichnet, alles andere tritt blass zurück. Ein Umstieg über
   * vier Ebenen ist sonst ein Gewirr, in dem sich Bahnsteig, Unterführung
   * und Halle ununterscheidbar überlagern.
   *
   * KEIN LAUFWEG. Hier stand einmal der aus den OSM-Fußwegen gerechnete
   * Weg von Gleis zu Gleis. Er setzte voraus, dass ein Bahnhof innen
   * vollständig kartiert ist, und das ist er fast nirgends — herausgekommen
   * sind Wege, die es so nicht gibt. Wo die beiden Bahnsteige liegen, reicht
   * für die Frage „muss ich rennen".
   */
  renderStation(svg, w, h, toPx) {
    const st = this.station;
    if (!st) return;

    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'map__station');
    const zeigeEbene = this.level;
    const aufEbene = (lv) => zeigeEbene == null || lv == null || lv === zeigeEbene;

    // Ganz unten der Grundriss der gezeigten Ebene, dann die Verbinder,
    // damit die Gleispunkte obenauf liegen.
    this.renderLevelPlan(g, toPx);
    this.renderConnectors(g, w, h, toPx);
    this.renderStationWalk(g, toPx, aufEbene);

    for (const gl of this.gleispunkte()) {
      const [x, y] = toPx(gl.pos);
      if (x < -40 || y < -40 || x > w + 40 || y > h + 40) continue;

      const rolle = gl.rolle ? ' ' + gl.rolle : '';
      const blass = aufEbene(gl.level) ? '' : ' is-other-level';

      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', x.toFixed(1));
      c.setAttribute('cy', y.toFixed(1));
      c.setAttribute('r', gl.rolle ? '7' : '4');
      c.setAttribute('class', 'map__track' + rolle + blass);
      const t = document.createElementNS(NS, 'title');
      t.textContent = (gl.rolle === 'is-from' ? 'Ankunftsgleis — ' : gl.rolle === 'is-to' ? 'Abfahrtsgleis — ' : '')
        + `Gleis ${gl.label}`
        + (gl.level != null ? ` · Ebene ${levelName(gl.level)}` : '');
      c.append(t);
      g.append(c);

      // Beschriftung nur, wo sie auch lesbar landet.
      if (x > 14 && y > 20 && x < w - 14 && y < h - 6 && (gl.rolle || aufEbene(gl.level))) {
        const lbl = document.createElementNS(NS, 'text');
        lbl.setAttribute('x', x.toFixed(1));
        lbl.setAttribute('y', (y - 11).toFixed(1));
        lbl.setAttribute('text-anchor', 'middle');
        lbl.setAttribute('class', 'map__track-tag' + rolle + blass);
        lbl.textContent = gl.label;
        g.append(lbl);
      }
    }

    svg.append(g);
  }

  /**
   * DER GRUNDRISS DER EBENE: alle Fußwege des Wegenetzes auf der gerade
   * gezeigten Ebene, hell unter Weg und Gleisen (StationWalks::levelPlan).
   * Die Kartenkacheln zeigen nur das Straßenniveau - in Zürich von Gleis 33
   * (−4) auf Ebene E gewechselt, sah man von der Ebene −4 nichts als zwei
   * Punkte. Ohne bekannte Ebene (null) kein Grundriss.
   */
  renderLevelPlan(g, toPx) {
    const plan = this.station?.levelPlan;
    // UNTER dem Straßenniveau zeigen die Kacheln die falsche Ebene - dann
    // treten sie zurück, und der Grundriss trägt das Bild (Zürich −4).
    // DARÜBER nicht: Was oben liegt, sieht man von oben - die Gleishalle
    // in Stuttgart und Karlsruhe (+1) zeichnen die Kacheln mit allen
    // Bahnsteigen. Abgeblendet sah man auf der Ebene der Gleise die Gleise
    // kaum, auf E dagegen schon.
    const woanders = !!plan && this.level != null && this.level < 0 && (plan[String(this.level)] || []).length > 0;
    this.el?.classList.toggle('is-other-floor', woanders);
    if (!plan || this.level == null) return;
    const zuege = plan[String(this.level)] || [];
    if (!zuege.length) return;
    const d = zuege.map((zug) => zug.map((p, i) => {
      const [x, y] = toPx(p);
      return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }).join('')).join('');
    const pfad = document.createElementNS(NS, 'path');
    pfad.setAttribute('d', d);
    pfad.setAttribute('class', 'map__level-plan');
    g.append(pfad);
  }

  /**
   * Der Laufweg von Gleis zu Gleis, wo es ein gezeichnetes Wegenetz gibt
   * (StationWalks.php). Abschnitte auf einer anderen Ebene als der gezeigten
   * treten zurück - wie die Gleispunkte.
   */
  renderStationWalk(g, toPx, aufEbene) {
    const walk = this.station?.walk;
    const pts = walk?.points || [];
    if (pts.length < 2) {
      this.renderAcrossArrow(g, toPx, aufEbene);
      return;
    }
    // In Stücke je Ebene teilen: jedes Stück eine Linie. Dazwischen die
    // Übergänge (Treppe, Rolltreppe, Aufzug) - die bekommen einen
    // Farbverlauf: kräftig am Ende auf der gezeigten Ebene, blass am anderen.
    // So sieht man, dass es dort in die andere Etage geht.
    const laeufe = [];
    for (const p of pts) {
      const letzter = laeufe[laeufe.length - 1];
      if (letzter && letzter.lv === p[2]) letzter.pts.push(p);
      else laeufe.push({ lv: p[2], pts: [p] });
    }
    const stuecke = laeufe.filter((l) => l.pts.length >= 2);
    const uebergaenge = [];
    for (let k = 1; k < laeufe.length; k++) {
      const a = laeufe[k - 1].pts[laeufe[k - 1].pts.length - 1];
      const b = laeufe[k].pts[0];
      uebergaenge.push({ a, b });
    }
    // DAS STÜCK AM BAHNSTEIG: vom Gleispunkt bis zum Anfang des Wegs und vom
    // Ende bis zum Gleispunkt. Wie lang es ist, hängt am Wagen - deshalb
    // eine Spur blasser, aber da, sonst hängen Weg und Gleise lose im Bild.
    // Mit Knick (walk.elbows): erst am Bahnsteig entlang, dann hinüber.
    const rolle = Object.fromEntries(this.gleispunkte().filter((gl) => gl.rolle).map((gl) => [gl.rolle, gl.pos]));
    // Je Seite eine Liste von Punkten in Laufrichtung; ein einzelner Punkt
    // (Server vor dem 12.12.) geht auch.
    const knick = walk.elbows || {};
    const punkte = (k) => (!k ? [] : typeof k[0] === 'number' ? [k] : k);
    const anfang = rolle['is-from'] ? [rolle['is-from'], ...punkte(knick.from), pts[0]] : null;
    const ende = rolle['is-to'] ? [pts[pts.length - 1], ...punkte(knick.to), rolle['is-to']] : null;
    for (const [linie, lv] of [[anfang, pts[0][2]], [ende, pts[pts.length - 1][2]]]) {
      if (!linie) continue;
      for (const cls of ['map__xwalk-board-casing', 'map__xwalk-board']) {
        const pl = document.createElementNS(NS, 'polyline');
        pl.setAttribute('points', linie.map((q) => toPx([q[0], q[1]]).map((v) => v.toFixed(1)).join(',')).join(' '));
        pl.setAttribute('class', cls + (aufEbene(lv) ? '' : ' is-other-level'));
        g.append(pl);
      }
    }
    for (const s of stuecke) {
      const d = s.pts.map((p) => toPx([p[0], p[1]]).map((v) => v.toFixed(1)).join(',')).join(' ');
      const blass = aufEbene(s.lv) ? '' : ' is-other-level';
      for (const cls of ['map__xwalk-casing', 'map__xwalk']) {
        const pl = document.createElementNS(NS, 'polyline');
        pl.setAttribute('points', d);
        pl.setAttribute('class', cls + blass + (walk.reviewed ? '' : ' is-unreviewed'));
        g.append(pl);
      }
    }
    const defs = document.createElementNS(NS, 'defs');
    g.append(defs);
    for (const { a, b } of uebergaenge) {
      const [x0, y0] = toPx([a[0], a[1]]);
      const [x1, y1] = toPx([b[0], b[1]]);
      const id = `xwalk-grad-${++RouteMap.gradZaehler}`;
      const grad = document.createElementNS(NS, 'linearGradient');
      grad.setAttribute('id', id);
      grad.setAttribute('gradientUnits', 'userSpaceOnUse');
      grad.setAttribute('x1', x0.toFixed(1)); grad.setAttribute('y1', y0.toFixed(1));
      grad.setAttribute('x2', x1.toFixed(1)); grad.setAttribute('y2', y1.toFixed(1));
      for (const [off, lv] of [['0', a[2]], ['1', b[2]]]) {
        const st = document.createElementNS(NS, 'stop');
        st.setAttribute('offset', off);
        st.setAttribute('class', 'map__xwalk-stop');
        st.setAttribute('stop-opacity', aufEbene(lv) ? '1' : '0.25');
        grad.append(st);
      }
      defs.append(grad);
      const pfad = `${x0.toFixed(1)},${y0.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
      const casing = document.createElementNS(NS, 'polyline');
      casing.setAttribute('points', pfad);
      casing.setAttribute('class', 'map__xwalk-casing' + (aufEbene(a[2]) || aufEbene(b[2]) ? '' : ' is-other-level'));
      g.append(casing);
      const pl = document.createElementNS(NS, 'polyline');
      pl.setAttribute('points', pfad);
      pl.setAttribute('class', 'map__xwalk is-level-change');
      // Inline, sonst gewinnt die gelbe Linienfarbe aus dem Stylesheet.
      pl.style.stroke = `url(#${id})`;
      g.append(pl);
    }
    // Pfeile über den ganzen Weg, die Stücke am Bahnsteig eingeschlossen -
    // die sind oft der längste Teil (München Hbf: Gleis 6 bis zum Querbahnsteig).
    const ganz = [];
    if (anfang) ganz.push({ lv: pts[0][2], pts: anfang });
    for (let k = 0; k < laeufe.length; k++) {
      if (k > 0) ganz.push({ lv: uebergaenge[k - 1].b[2], pts: [uebergaenge[k - 1].a, uebergaenge[k - 1].b] });
      if (laeufe[k].pts.length >= 2) ganz.push(laeufe[k]);
    }
    if (ende) ganz.push({ lv: pts[pts.length - 1][2], pts: ende });
    this.renderWalkArrows(g, ganz, toPx, aufEbene);
  }

  /**
   * GLEIS GEGENÜBER (2 -> 3): kein Weg, nur die Seite wechseln. Ein kurzer
   * Pfeil vom Ankunfts- zum Abfahrtsgleis, gelb wie die Laufwege - sonst
   * stehen die zwei Punkte ohne Richtung nebeneinander. Nur bei demselben
   * Bahnsteig laut Server: zwischen zwei Bahnsteigen ohne Wegenetz wäre
   * ein gerader Pfeil eine erfundene Abkürzung über die Gleise.
   */
  renderAcrossArrow(g, toPx, aufEbene) {
    if (!this.station?.samePlatform) return;
    const rolle = Object.fromEntries(this.gleispunkte().filter((gl) => gl.rolle).map((gl) => [gl.rolle, gl]));
    const von = rolle['is-from'];
    const nach = rolle['is-to'];
    if (!von || !nach) return;
    const [x0, y0] = toPx(von.pos);
    const [x1, y1] = toPx(nach.pos);
    const len = Math.hypot(x1 - x0, y1 - y0);
    // Unter 22 Bildpunkten berühren sich die Gleispunkte fast: kein Platz.
    if (len < 22) return;
    const ux = (x1 - x0) / len;
    const uy = (y1 - y0) / len;
    // Vom Rand des einen Gleispunkts (r = 7) bis kurz vor den anderen.
    const a = [x0 + ux * 10, y0 + uy * 10];
    const b = [x1 - ux * 13, y1 - uy * 13];
    const blass = aufEbene(nach.level) ? '' : ' is-other-level';
    for (const cls of ['map__xwalk-casing', 'map__xwalk']) {
      const pl = document.createElementNS(NS, 'polyline');
      pl.setAttribute('points', [a, b].map((q) => q.map((v) => v.toFixed(1)).join(',')).join(' '));
      pl.setAttribute('class', cls + blass);
      g.append(pl);
    }
    const pfeil = document.createElementNS(NS, 'path');
    pfeil.setAttribute('d', 'M 5 0 L -3.5 -4.5 L -3.5 4.5 Z');
    pfeil.setAttribute('transform', `translate(${(b[0] + ux * 3).toFixed(1)},${(b[1] + uy * 3).toFixed(1)}) `
      + `rotate(${((Math.atan2(uy, ux) * 180) / Math.PI).toFixed(1)}) scale(1.3)`);
    pfeil.setAttribute('class', 'map__xwalk-arrow' + blass);
    g.append(pfeil);
  }

  /**
   * PFEILE IN LAUFRICHTUNG, alle WALK_ARROW_PX Bildpunkte entlang des Wegs -
   * vom Ankunfts- zum Abfahrtsgleis (die Punkte des Wegs stehen schon in
   * dieser Reihenfolge). Der Abstand zählt über die Stücke hinweg weiter,
   * damit an einem Ebenenwechsel nicht zwei Pfeile aufeinander sitzen. In
   * Bildpunkten, nicht in Metern: beim Hineinzoomen kommen Pfeile dazu,
   * statt dass sie auseinanderlaufen.
   */
  renderWalkArrows(g, stuecke, toPx, aufEbene) {
    const ABSTAND = WALK_ARROW_PX;
    let bisZumNaechsten = ABSTAND / 2;
    for (const s of stuecke) {
      const px = s.pts.map((p) => toPx([p[0], p[1]]));
      const blass = aufEbene(s.lv) ? '' : ' is-other-level';
      for (let i = 1; i < px.length; i++) {
        const [x0, y0] = px[i - 1];
        const [x1, y1] = px[i];
        const laenge = Math.hypot(x1 - x0, y1 - y0);
        if (laenge === 0) continue;
        const winkel = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
        let t = bisZumNaechsten;
        while (t <= laenge) {
          const f = t / laenge;
          const pfeil = document.createElementNS(NS, 'path');
          pfeil.setAttribute('d', 'M 5 0 L -3.5 -4.5 L -3.5 4.5 Z');
          pfeil.setAttribute('transform',
            `translate(${(x0 + (x1 - x0) * f).toFixed(1)},${(y0 + (y1 - y0) * f).toFixed(1)}) rotate(${winkel.toFixed(1)})`);
          pfeil.setAttribute('class', 'map__xwalk-arrow' + blass);
          g.append(pfeil);
          t += ABSTAND;
        }
        bisZumNaechsten = t - laenge;
      }
    }
  }

  /**
   * Treppen, Rolltreppen und Aufzüge der gezeigten Ebene.
   *
   * KEIN LAUFWEG, sondern die Stellen, an denen es die Ebene wechselt —
   * Tatsachen aus OSM statt einer Rechnung über unvollständig kartierte
   * Gänge. Das ist es auch, was die Bahnen selbst am Bahnsteig zeigen: wo
   * der nächste Aufgang ist.
   *
   * HERVORGEHOBEN sind die, die Richtung Abfahrtsgleis führen: liegt es
   * tiefer, alles, was von hier nach unten geht, und umgekehrt. Auf der
   * Ebene des Abfahrtsgleises selbst ist man angekommen — dort tritt alles
   * zurück. An jedem Verbinder steht, wohin er führt ("−2").
   */
  renderConnectors(g, w, h, toPx) {
    const liste = this.station?.connectors || [];
    const L = this.level;
    if (liste.length === 0 || L == null) return;

    const ziel = this.transferLevels();
    const richtung = ziel && ziel.target !== L ? Math.sign(ziel.target - L) : 0;
    const svgEl = (tag, attrs, text) => {
      const n = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      if (text != null) n.textContent = text;
      return n;
    };
    const imBild = ([x, y]) => x > -20 && y > -20 && x < w + 20 && y < h + 20;
    const NAMEN = { elevator: 'Aufzug', escalator: 'Rolltreppe', steps: 'Treppe' };

    // Beschriftung nur, solange es übersichtlich bleibt.
    const sichtbar = liste.filter((c) => (c.levels || []).includes(L) && imBild(toPx(c.pos)));
    const beschriften = sichtbar.length <= 30;

    const [lo, hi] = this.levelRange();
    for (const c of sichtbar) {
      const andere = c.levels.filter((lv) => lv !== L && lv >= lo && lv <= hi);
      const nuetzlich = richtung !== 0 && andere.some((lv) => Math.sign(lv - L) === richtung);
      // Zustand von der DB (FaSta), wo bekannt: ein Aufzug, der nicht
      // fährt, ist kein Weg - er steht durchgestrichen da, nicht hervorgehoben.
      const kaputt = c.state === 'inactive';
      const cls = `map__conn map__conn--${c.type}${nuetzlich && !kaputt ? ' is-useful' : ''}${kaputt ? ' is-broken' : ''}`;
      const titel = `${NAMEN[c.type] || 'Verbinder'} · Ebene ${c.levels.map(levelName).join(' ↔ ')}`
        + (c.description ? ` · ${c.description}` : '')
        + (kaputt ? ` · AUSSER BETRIEB${c.stateText && c.stateText !== 'außer Betrieb' ? ` (${c.stateText})` : ''} laut DB` : '')
        + (c.state === 'active' ? ' · in Betrieb laut DB' : '')
        + (c.wheelchair === false ? ' · nicht rollstuhlgerecht' : '');

      const [x, y] = toPx(c.pos);
      const gruppe = svgEl('g', { class: cls });
      gruppe.append(svgEl('title', {}, titel));

      if (c.type === 'elevator' || !(c.line?.length === 2)) {
        gruppe.append(svgEl('rect', {
          x: (x - 6).toFixed(1), y: (y - 6).toFixed(1), width: 12, height: 12, rx: 2,
          class: 'map__conn-box',
        }));
        gruppe.append(svgEl('text', {
          x: x.toFixed(1), y: (y + 3.5).toFixed(1), 'text-anchor': 'middle', class: 'map__conn-glyph',
        }, c.type === 'elevator' ? '⇅' : '≡'));
      } else {
        const [a, b] = c.line.map((pt) => toPx(pt));
        gruppe.append(svgEl('line', {
          x1: a[0].toFixed(1), y1: a[1].toFixed(1), x2: b[0].toFixed(1), y2: b[1].toFixed(1),
          class: 'map__conn-line',
        }));
        // Pfeil in Fahrtrichtung - nur bei Rolltreppen mit fester Richtung.
        const pfeil = (von, nach) => {
          const dx = nach[0] - von[0];
          const dy = nach[1] - von[1];
          const len = Math.hypot(dx, dy);
          if (len < 4) return;
          const ux = dx / len;
          const uy = dy / len;
          const s = 5;
          const pts = [
            [nach[0], nach[1]],
            [nach[0] - ux * s * 1.6 - uy * s, nach[1] - uy * s * 1.6 + ux * s],
            [nach[0] - ux * s * 1.6 + uy * s, nach[1] - uy * s * 1.6 - ux * s],
          ];
          gruppe.append(svgEl('polygon', {
            points: pts.map((q) => q.map((v) => v.toFixed(1)).join(',')).join(' '),
            class: 'map__conn-arrow',
          }));
        };
        if (c.type === 'escalator' && c.dir === 'forward') pfeil(a, b);
        if (c.type === 'escalator' && c.dir === 'backward') pfeil(b, a);
      }

      if (kaputt) {
        gruppe.append(svgEl('text', {
          x: x.toFixed(1), y: (y + 4.5).toFixed(1), 'text-anchor': 'middle', class: 'map__conn-x',
        }, '✕'));
      }

      // Wohin führt er? Bei einem Aufzug über fünf Ebenen die äußersten.
      if (beschriften && andere.length > 0) {
        const ziele = andere.length > 2 ? [andere[0], andere[andere.length - 1]] : andere;
        gruppe.append(svgEl('text', {
          x: (x + 9).toFixed(1), y: (y - 7).toFixed(1), class: 'map__conn-tag',
        }, ziele.map(levelName).join('/')));
      }
      g.append(gruppe);
    }
  }

  /**
   * Ein Punkt je Gleis — mehr zeigt der Bahnhofsplan nicht.
   *
   * NUR PUNKTE, KEINE FLÄCHEN. Hier wurden einmal die Bahnsteigumrisse als
   * Linien gezeichnet. Das sah nach mehr Auskunft aus, als darin steckte: ein
   * Umriss sagt, wo der Bahnsteig liegt, nicht wo der Zug hält — und bei
   * einem Bahnsteig zwischen zwei Gleisen ist er für beide derselbe. Dazu
   * kamen die Gleise selbst ins Bild, sobald OSM sie als Fläche führt, und
   * am Ende war der Plan ein Liniengewirr, in dem die zwei Punkte untergingen,
   * um die es geht.
   *
   * Die Lage kommt, wo OSM sie kennt, vom HALTEPUNKT auf dem Gleis; sonst
   * vom Schwerpunkt der Bahnsteigfläche. Zwei Gleise ohne eigenen Haltepunkt
   * fallen dabei auf denselben Punkt — dann steht dort eben "2/3", und das
   * ist ehrlicher als zwei Punkte, die Genauigkeit vortäuschen.
   *
   * @returns {Array<{pos:[number,number], label:string, level:?number, rolle:string}>}
   */
  gleispunkte() {
    const st = this.station;
    if (!st) return [];

    const punkte = st.trackPoints || {};
    const nachOrt = new Map();

    const eintragen = (pos, gleis, level, rolle) => {
      if (!Array.isArray(pos) || pos.length !== 2 || pos[0] == null || pos[1] == null) return;
      const key = pos[0].toFixed(6) + ',' + pos[1].toFixed(6);
      const vorhanden = nachOrt.get(key);
      if (vorhanden) {
        if (gleis && !vorhanden.gleise.includes(gleis)) vorhanden.gleise.push(gleis);
        vorhanden.rolle = vorhanden.rolle || rolle;
        return;
      }
      nachOrt.set(key, { pos, gleise: gleis ? [gleis] : [], level, rolle });
    };

    for (const p of st.platforms || []) {
      const gleise = (p.tracks || []).length ? p.tracks : [''];
      for (const gleis of gleise) {
        const rolle = String(gleis) === String(st.fromTrack) ? 'is-from'
          : String(gleis) === String(st.toTrack) ? 'is-to'
          : '';
        eintragen(punkte[gleis] || [p.lat, p.lon], String(gleis), p.level ?? null, rolle);
      }
    }

    // Haltepunkte, zu denen wir keine Bahnsteigfläche haben, gehören trotzdem
    // ins Bild - an kleinen Bahnhöfen sind sie oft alles, was OSM kennt.
    for (const [gleis, pos] of Object.entries(punkte)) {
      const rolle = gleis === String(st.fromTrack) ? 'is-from'
        : gleis === String(st.toTrack) ? 'is-to'
        : '';
      eintragen(pos, gleis, null, rolle);
    }

    return [...nachOrt.values()].map((e) => ({
      pos: e.pos,
      label: e.gleise.filter(Boolean).join('/') || '?',
      level: e.level,
      rolle: e.rolle,
    }));
  }

  /**
   * Bauarbeiten setzen. Gezeichnet wird nur, wenn die Ebene aktiv ist.
   *
   * Auf der Baustellenkarte wird der Ausschnitt beim ERSTEN Datensatz
   * einmal passend gesetzt und danach nicht mehr angefasst: wer
   * hineingezoomt hat, will nach der stündlichen Aktualisierung nicht wieder
   * bei der Übersicht landen.
   */
  setWorks(works) {
    const warLeer = this.works.length === 0;
    this.works = works || [];
    if (!this.built) return;
    if (this.mode === 'works' && warLeer && this.works.length > 0) this.fit();
    if (this.showWorks) this.render();
    this.updateHint();
  }

  /** Ebene ein-/ausschalten. */
  toggleWorks(on) {
    this.showWorks = !!on;
    if (this.built) this.render();
  }

  /** Auf einen Bauabschnitt zoomen. */
  focusWork(w) {
    // Der Verlauf, wenn er bekannt ist: er reicht oft weiter als die
    // Luftlinie zwischen den Endpunkten, und angeschnitten sähe er falsch aus.
    const pts = (w?.geometry?.length > 1 ? w.geometry : [])
      .map((p) => [p[0], p[1]])
      .concat([w?.from, w?.to]
        .filter((p) => p && p.lat != null && p.lon != null)
        .map((p) => [p.lat, p.lon]));
    if (pts.length === 0) return;

    this.showWorks = true;
    if (pts.length === 2) {
      this.fitPoints(pts);
      // Ein einzelner Abschnitt füllt sonst den ganzen Bildschirm.
      this.zoom = Math.min(this.zoom, 11);
    } else {
      this.center = { lat: pts[0][0], lon: pts[0][1] };
      this.zoom = 10;
    }
    this.render();
    this.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    this.onViewChange && this.onViewChange();
  }

  /**
   * Einen Zug aus der Zugsuche zeigen: Punkt hervorheben und hinfahren.
   *
   * `t` trägt jid, Name und eine Position (meist aus dem Fahrplan
   * geschätzt). Steht der Zug in den gemeldeten Live-Zügen, gilt deren
   * Position - siehe trainsOnMap(). null nimmt die Hervorhebung weg.
   */
  focusTrain(t) {
    this.focus = t && t.lat != null && t.lon != null ? t : null;
    if (!this.focus) {
      if (this.built) this.render();
      return;
    }
    this.center = { lat: t.lat, lon: t.lon };
    this.zoom = Math.max(this.zoom, 10);
    if (this.built) this.render();
    this.onViewChange && this.onViewChange();
  }

  /** Ausschnitt auf die verfolgte Route setzen. */
  fitTracked() {
    if (!this.tracked) return;
    const pts = this.tracked.geometry.flat();
    if (pts.length < 2) return;
    this.fitPoints(pts);
    this.render();
  }

  /** Aktueller Kartenausschnitt als [südLat, westLon, nordLat, ostLon]. */
  bounds() {
    const { w, h } = this.size();
    const z = this.zoom;
    const cx = lonToX(this.center.lon, z);
    const cy = latToY(this.center.lat, z);
    return [
      yToLat(cy + h / 2, z),
      xToLon(cx - w / 2, z),
      yToLat(cy - h / 2, z),
      xToLon(cx + w / 2, z),
    ];
  }

  // -------------------------------------------------------------------------

  /** [lat, lon] → Bildschirmpixel im aktuellen Ausschnitt. */
  projector() {
    const { w, h } = this.size();
    const z = this.zoom;
    const cx = lonToX(this.center.lon, z);
    const cy = latToY(this.center.lat, z);
    return ([la, lo]) => [lonToX(lo, z) - cx + w / 2, latToY(la, z) - cy + h / 2];
  }

  /**
   * Die Karte in einen verborgenen Tab legen oder zurückholen.
   *
   * WOZU: Kachelgitter und SVG-Overlay neu aufzubauen ist das Teuerste auf
   * der ganzen Seite. Solange die Karte im Tab "Live-Karte" lag und trotzdem
   * bei jeder Suche, jeder Auswahl und jedem Positionsupdate gezeichnet
   * wurde, ruckelte die Trefferliste auf schwachen Geräten. Verborgen nimmt
   * sie jetzt nur Daten an; gezeichnet wird beim Sichtbarwerden, einmal.
   */
  /**
   * Das Fenster zu einer angetippten Route: Nummer in der Liste, Zeiten,
   * Umstiege, Züge - und ein Knopf zur Karte in der Liste (onShowJourney).
   */
  showRoutePopup(index, x, y) {
    const j = this.ranked[index]?.journey;
    if (!j) return;
    this.hideRoutePopup();
    const uhr = (iso) => (iso ? new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '–');
    const dauer = Number.isFinite(j.durationMin)
      ? `${Math.floor(j.durationMin / 60)}:${String(j.durationMin % 60).padStart(2, '0')} h` : '';
    const zuege = (j.legs || []).filter((l) => l.mode === 'train').map((l) => trainLabel(l)).filter(Boolean);

    const box = document.createElement('div');
    box.className = 'map__pop';
    box.addEventListener('pointerdown', (e) => e.stopPropagation());
    box.addEventListener('click', (e) => e.stopPropagation());

    const kopf = document.createElement('div');
    kopf.className = 'map__pop-head';
    const nr = document.createElement('strong');
    nr.textContent = `Verbindung ${index + 1}`;
    const zu = document.createElement('button');
    zu.type = 'button';
    zu.className = 'map__pop-close';
    zu.textContent = '×';
    zu.setAttribute('aria-label', 'Schließen');
    zu.addEventListener('click', () => this.hideRoutePopup());
    kopf.append(nr, zu);

    const zeit = document.createElement('p');
    zeit.className = 'map__pop-time';
    const umst = j.changes === 0 ? 'direkt' : `${j.changes} Umstieg${j.changes === 1 ? '' : 'e'}`;
    zeit.textContent = `${uhr(j.departureReal || j.departure)} – ${uhr(j.arrivalReal || j.arrival)}`
      + (dauer ? ` · ${dauer}` : '') + ` · ${umst}`;

    const linien = document.createElement('p');
    linien.className = 'map__pop-trains';
    linien.textContent = zuege.join(' → ');

    box.append(kopf, zeit);
    if (zuege.length) box.append(linien);
    if (this.onShowJourney) {
      const hin = document.createElement('button');
      hin.type = 'button';
      hin.className = 'map__pop-go';
      hin.textContent = 'In der Liste zeigen ↓';
      hin.addEventListener('click', () => { this.hideRoutePopup(); this.onShowJourney(index); });
      box.append(hin);
    }

    // In die Kartenfläche, nicht in den äußeren Kasten: der ist nicht
    // positioniert, und das Fenster landete über der Karte.
    const flaeche = this.viewport || this.el;
    flaeche.append(box);
    this.popupIndex = index;
    // Im Kasten halten: rechts und unten nicht hinausragen.
    const { width: bw, height: bh } = box.getBoundingClientRect();
    const W = flaeche.clientWidth, H = flaeche.clientHeight;
    // Rechts Platz für die Zoom-Knöpfe lassen.
    box.style.left = `${Math.max(8, Math.min(x + 12, W - bw - 58))}px`;
    box.style.top = `${Math.max(8, Math.min(y + 12, H - bh - 8))}px`;
    this.routePopup = box;
  }

  hideRoutePopup() {
    this.routePopup?.remove();
    this.routePopup = null;
  }

  /** Einen aufgeschobenen Ausschnitt nachholen, sobald der Kasten Platz hat. */
  refitWhenSized() {
    if (this.sizeWatch || typeof ResizeObserver === 'undefined') return;
    const vp = this.viewport || this.el;
    this.sizeWatch = new ResizeObserver(() => {
      if (vp.clientWidth < 120 || vp.clientHeight < 120) return;
      this.sizeWatch.disconnect();
      this.sizeWatch = null;
      const view = this.pendingView;
      this.pendingView = null;
      view?.();
      if (this.built) this.render();
    });
    this.sizeWatch.observe(vp);
  }

  setActive(on) {
    this.active = Boolean(on);
    if (!this.active) return;
    const view = this.pendingView;
    this.pendingView = null;
    view?.();
    this.render();
  }

  render() {
    if (!this.built || !this.active) return;
    const { w, h } = this.size();
    const z = this.zoom;
    const cx = lonToX(this.center.lon, z);
    const cy = latToY(this.center.lat, z);

    const toPx = this.projector();

    this.renderTiles(w, h, cx, cy);
    this.renderOverlay(w, h, toPx);
    this.renderScale();

    // Stand der Ebenen merken: bis zum nächsten vollen Zeichnen verschiebt
    // renderFast() sie nur noch. Die Transformation von eben ist damit
    // eingerechnet und fällt weg.
    this._base = { zoom: z, cx, cy, w, h };
    this._fullAt = performance.now();
    this.tileLayer.style.transform = '';
    this.svg.style.transform = '';
  }

  /**
   * Zeichnen während einer Geste: die fertigen Ebenen per CSS-Transformation
   * verschieben und skalieren, statt sie neu aufzubauen.
   *
   * WARUM: render() setzt jede Kachel neu und baut das SVG mit allen Routen
   * und Zügen komplett neu auf. Bei jedem Zwischenschritt einer Geste - beim
   * Ziehen über hundertmal pro Sekunde - kostete das Layout und Zeichnen,
   * und gerade Firefox unter Linux kam dabei sichtbar ins Stocken. Eine
   * Transformation erledigt die Grafikkarte, ohne dass sich am Dokument
   * etwas ändert.
   *
   * Voll gezeichnet wird trotzdem: höchstens alle FULL_RENDER_MS, damit am
   * Rand neue Kacheln nachkommen, und noch einmal, sobald die Bewegung
   * SETTLE_MS lang ruht - dann stimmen Linienbreiten und Beschriftungen
   * wieder.
   */
  renderFast() {
    const b = this._base;
    const { w, h } = this.size();
    if (!b || b.w !== w || b.h !== h || !this.built || !this.active) {
      this.renderSoon();
      return;
    }
    if (!this._fastRaf) {
      const anwenden = () => {
        cancelAnimationFrame(this._fastRaf?.raf);
        clearTimeout(this._fastRaf?.timer);
        this._fastRaf = null;
        const base = this._base;
        if (!base) return;
        const z = this.zoom;
        const s = 2 ** (z - base.zoom);
        const cx = lonToX(this.center.lon, z);
        const cy = latToY(this.center.lat, z);
        // Ein Punkt p der Ebene von damals liegt jetzt bei s·p + t.
        const tx = w / 2 - s * (w / 2) + s * base.cx - cx;
        const ty = h / 2 - s * (h / 2) + s * base.cy - cy;
        const t = `translate(${tx}px, ${ty}px) scale(${s})`;
        this.tileLayer.style.transform = t;
        this.svg.style.transform = t;
        this.renderScale();
      };
      // Mit Zeitgeber als Rückfall - siehe renderSoon().
      this._fastRaf = { raf: requestAnimationFrame(anwenden), timer: setTimeout(anwenden, 50) };
    }
    clearTimeout(this._settleTimer);
    this._settleTimer = setTimeout(() => this.render(), SETTLE_MS);
    if (performance.now() - (this._fullAt || 0) > FULL_RENDER_MS) this.renderSoon();
  }

  /**
   * Aktualisiert die Maßstabsleiste. Ausgangspunkt ist die klassische
   * Web-Mercator-Formel meters_per_pixel = 156543,03 · cos(lat) / 2^zoom.
   * Anschließend wird eine "schöne" Zahl aus 1/2/5·10^n gesucht, die
   * ungefähr 100 px breit ist.
   */
  renderScale() {
    if (!this.scaleEl) return;
    const mPerPx = 156543.03392 * Math.cos((this.center.lat * Math.PI) / 180) / 2 ** this.zoom;
    const rawM = mPerPx * 100;

    const pow = Math.pow(10, Math.floor(Math.log10(rawM)));
    const rel = rawM / pow;
    const nice = rel < 1.5 ? 1 : rel < 3.5 ? 2 : rel < 7.5 ? 5 : 10;
    const meters = nice * pow;
    const px = meters / mPerPx;

    const label = meters >= 1000
      ? `${(meters / 1000).toFixed(meters >= 10000 ? 0 : 1).replace(/\.0$/, '')} km`
      : `${Math.round(meters)} m`;

    const [bar, lbl] = this.scaleEl.children;
    bar.style.width = `${Math.round(px)}px`;
    lbl.textContent = label;
  }

  /**
   * Nach einem Theme-Wechsel: alle Kacheln verwerfen (sie kommen ja von
   * einer anderen Quelle) und neu rendern. Die Attribution wird ebenfalls
   * angepasst, falls sich die Quelle ändert.
   */
  applyTheme() {
    if (!this.built) return;
    if (this.tiles) {
      for (const img of this.tiles.values()) img.remove();
      this.tiles.clear();
    }
    const attr = this.viewport.querySelector('.map__attr');
    if (attr) attr.textContent = TILES.attribution;
    this.render();
  }

  /**
   * Fragt per Browser-Geolocation-API den aktuellen Standort ab und zoomt
   * die Karte darauf. Zeigt einen Marker mit Genauigkeitshalo, so lange
   * die Position bekannt ist.
   *
   * Ablauf (auf maximale Genauigkeit optimiert):
   *   1) Hochgenau (enableHighAccuracy: true, maximumAge: 0) — nutzt GPS
   *      wenn vorhanden, sonst WLAN-Ortung; kein Cache, damit wir eine
   *      frische Position bekommen.
   *   2) Netzbasiert (enableHighAccuracy: false) — falls (1) fehlschlägt,
   *      z.B. weil GPS abgeschaltet ist.
   *   3) IP-Fallback (ipapi.co) — nur, wenn beide Browser-Wege scheitern.
   *   4) Anschließend läuft watchPosition weiter und aktualisiert die
   *      Position, bis eine Zielgenauigkeit erreicht ist oder ein Timeout
   *      abläuft. So wird der erste GPS-Fix mit der Zeit präziser.
   *
   * Geolocation braucht einen Secure Context (HTTPS oder localhost).
   * Fehler landen im Hinweis-Text unter der Karte, mit dem tatsächlichen
   * Grund in der Konsole.
   */
  locate(btn) {
    if (!('geolocation' in navigator)) {
      this.setHint('Der Browser unterstützt keine Standortermittlung.', true);
      return;
    }
    if (!window.isSecureContext) {
      this.setHint(geoErrorText(null), true);
      return;
    }
    // Falls ein alter Watch noch läuft: erst aufräumen.
    this.stopGeoWatch();
    btn?.classList.add('is-busy');
    btn?.setAttribute('aria-busy', 'true');
    const done = () => {
      btn?.classList.remove('is-busy');
      btn?.removeAttribute('aria-busy');
    };
    const apply = (lat, lon, accuracy, source) => {
      done();
      this.setUserLocation(lat, lon, accuracy);
      this.center = { lat, lon };
      // Erst hineinzoomen, wenn wir noch weit draußen sind — sonst behält
      // der Nutzer seinen Detailgrad.
      if (this.zoom < 12) this.zoom = 13;
      this.render();
      this.onViewChange && this.onViewChange();
      if (source === 'ip') {
        this.setHint('Ungefährer Standort per IP (Browser-GPS nicht verfügbar).');
      } else if (accuracy > 100) {
        this.setHint('Position verfeinert sich… (aktuell ±' + Math.round(accuracy) + ' m)');
      }
    };
    const errMsg = geoErrorText;

    // Schritt 1: hochgenau, ohne Cache — maximale Präzision.
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        apply(latitude, longitude, accuracy, 'fine');
        // Wenn der erste Fix noch nicht sehr präzise ist, watchPosition
        // starten, damit spätere GPS-Fixes die Position verfeinern.
        if (accuracy > 20) this.startGeoWatch();
      },
      (errFine) => {
        console.warn('[locate] fine failed:', errFine.code, errFine.message);
        if (errFine.code === errFine.PERMISSION_DENIED) {
          // iOS-Web-App: lehnt oft ab, obwohl alles erlaubt ist (siehe
          // geoErrorText). Dann wenigstens ungefähr über die IP, mit einer
          // kurzen Erklärung statt der langen roten Anleitung.
          if (IOS && STANDALONE) {
            this.locateByIp()
              .then(({ lat, lon, acc }) => {
                apply(lat, lon, acc, 'ip');
                this.setHint('Ungefährer Standort per IP — iOS gibt der Web-App das GPS nicht. '
                  + 'In Safari geöffnet klappt es meist genau.');
              })
              .catch(() => { done(); this.setHint(errMsg(errFine), true); });
            return;
          }
          done();
          this.setHint(errMsg(errFine), true);
          return;
        }
        // Schritt 2: netzbasiert als Fallback.
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const { latitude, longitude, accuracy } = pos.coords;
            apply(latitude, longitude, accuracy, 'coarse');
          },
          (errCoarse) => {
            console.warn('[locate] coarse failed:', errCoarse.code, errCoarse.message);
            // Schritt 3: IP-Fallback.
            this.locateByIp()
              .then(({ lat, lon, acc }) => apply(lat, lon, acc, 'ip'))
              .catch((ipErr) => {
                console.warn('[locate] ip fallback failed:', ipErr);
                done();
                this.setHint(errMsg(errCoarse), true);
              });
          },
          { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 },
        );
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  }

  /**
   * Startet watchPosition und verfeinert die Position, bis
   * entweder die Zielgenauigkeit (~15 m) erreicht ist oder das
   * Zeitfenster (30 s) abläuft. Danach wird der Watch beendet.
   */
  startGeoWatch() {
    const TARGET_ACC = 15;      // Meter — GPS-typische Zielgenauigkeit
    const MAX_WATCH_MS = 30000; // 30 s — danach reicht es, um Akku zu schonen
    this._geoWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        const prevAcc = this.userLocation?.acc ?? Infinity;
        // Nur übernehmen, wenn die neue Messung mindestens so gut ist
        // wie die alte — sonst springt der Marker unnötig hin und her.
        if (accuracy <= prevAcc + 5) {
          this.setUserLocation(latitude, longitude, accuracy);
          this.center = { lat: latitude, lon: longitude };
          this.render();
        }
        if (accuracy <= TARGET_ACC) this.stopGeoWatch();
      },
      (err) => {
        console.warn('[locate] watch error:', err.code, err.message);
        this.stopGeoWatch();
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
    this._geoWatchStop = setTimeout(() => this.stopGeoWatch(), MAX_WATCH_MS);
  }

  /** Beendet einen laufenden watchPosition-Aufruf. */
  stopGeoWatch() {
    if (this._geoWatchId != null) {
      navigator.geolocation.clearWatch(this._geoWatchId);
      this._geoWatchId = null;
    }
    if (this._geoWatchStop) {
      clearTimeout(this._geoWatchStop);
      this._geoWatchStop = null;
    }
  }

  /**
   * Notfall-Fallback: fragt einen kostenlosen IP-Geolocation-Dienst an,
   * wenn der Browser den Standort nicht liefern kann. Genauigkeit ist grob
   * (meist stadtgenau), reicht aber, um die Karte sinnvoll zu zentrieren.
   */
  async locateByIp() {
    const res = await fetch('https://ipapi.co/json/', { cache: 'no-store' });
    if (!res.ok) throw new Error('ipapi: HTTP ' + res.status);
    const data = await res.json();
    const lat = Number(data.latitude);
    const lon = Number(data.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error('ipapi: keine Koordinaten');
    }
    // IP-Ortung ist typischerweise auf Stadt genau; ~5 km Halo als Hinweis.
    return { lat, lon, acc: 5000 };
  }

  /** Speichert den letzten Standort und rendert die Karte neu. */
  setUserLocation(lat, lon, accuracy = 0) {
    this.userLocation = { lat, lon, acc: accuracy };
    if (this.built) this.render();
  }

  /** Zeigt kurz einen Text unter der Karte an; bei err=true rötlich. */
  setHint(text, err = false) {
    if (!this.hint) return;
    this.hint.textContent = text;
    this.hint.classList.toggle('is-error', !!err);
    clearTimeout(this._hintTimer);
    this._hintTimer = setTimeout(() => this.updateHint(), 4000);
  }

  renderTiles(w, h, cx, cy) {
    if (!TILES.url) return;

    // Dunkles Layout: dieselben Kacheln, umgefärbt. Siehe TILE_SOURCES.
    this.tileLayer.classList.toggle('is-dark', !!TILES.invert);

    // Kacheln gibt es nur ganzzahlig; der Rest wird per CSS skaliert.
    //
    // MIT SPIELRAUM: die Stufe wechselt erst, wenn der Zoom 0,7 von ihr weg
    // ist, nicht schon bei 0,5. Beim stufenlosen Zoomen pendelt der Wert
    // sonst um die Grenze, und jedes Pendeln lädt das ganze Kachelgitter neu.
    if (this.tileZ == null || Math.abs(this.zoom - this.tileZ) > 0.7) {
      this.tileZ = Math.round(this.zoom);
    }
    const zi = Math.max(TILES.minZoom, Math.min(TILES.maxZoom, this.tileZ));
    const scale = 2 ** (this.zoom - zi);
    const n = 2 ** zi;

    // Mittelpunkt in Kachelpixeln der ganzzahligen Stufe
    const cxi = cx / 2 ** (this.zoom - zi);
    const cyi = cy / 2 ** (this.zoom - zi);

    // Eine Kachelreihe über den Rand hinaus laden. Beim Ziehen ist der neue
    // Ausschnitt dadurch schon abgedeckt, statt erst weiß aufzublitzen und
    // dann nachzuladen.
    const halfW = w / 2 / scale + TILE_SIZE;
    const halfH = h / 2 / scale + TILE_SIZE;
    const x0 = Math.floor((cxi - halfW) / TILE_SIZE);
    const x1 = Math.floor((cxi + halfW) / TILE_SIZE);
    const y0 = Math.floor((cyi - halfH) / TILE_SIZE);
    const y1 = Math.floor((cyi + halfH) / TILE_SIZE);

    const wanted = new Map();
    const retina = window.devicePixelRatio > 1.5 ? '@2x' : '';

    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        if (y < 0 || y >= n) continue;
        const wx = ((x % n) + n) % n; // horizontal umlaufend
        const key = `${zi}/${wx}/${y}`;
        const left = (x * TILE_SIZE - cxi) * scale + w / 2;
        const top = (y * TILE_SIZE - cyi) * scale + h / 2;
        wanted.set(key, { zi, x, wx, y, left, top, size: TILE_SIZE * scale });
      }
    }

    // Vorhandene Kacheln weiterverwenden, überflüssige entfernen.
    //
    // AUSSER BEIM STUFENWECHSEL: die neuen Kacheln blenden erst ein, wenn
    // sie geladen sind. Wurden die alten sofort entfernt, stand die Karte
    // dazwischen leer - das Aufblitzen beim Zoomen. Jetzt bleiben die Kacheln
    // der vorigen Stufe darunter liegen, mitskaliert, bis die neue Stufe
    // vollständig da ist.
    this.tiles = this.tiles || new Map();
    this.oldTiles = this.oldTiles || new Map();
    for (const [key, img] of this.tiles) {
      if (wanted.has(key)) continue;
      this.tiles.delete(key);
      if (Number(img.dataset.z) !== zi && img.classList.contains('is-loaded')) {
        img.classList.add('is-old');
        this.oldTiles.set(key, img);
      } else {
        img.remove();
      }
    }
    for (const [key, img] of this.oldTiles) {
      const oz = Number(img.dataset.z);
      // Nur eine Stufe Abstand: weiter weg wären es zu viele oder zu grobe.
      if (wanted.has(key)) {
        // Zurück auf dieser Stufe: die Kachel ist schon geladen.
        img.classList.remove('is-old');
        this.oldTiles.delete(key);
        this.tiles.set(key, img);
        continue;
      }
      if (Math.abs(oz - zi) > 1) {
        img.remove();
        this.oldTiles.delete(key);
        continue;
      }
      const f = 2 ** (this.zoom - oz);
      const ox = cx / f;
      const oy = cy / f;
      img.style.left = `${(Number(img.dataset.x) * TILE_SIZE - ox) * f + w / 2}px`;
      img.style.top = `${(Number(img.dataset.y) * TILE_SIZE - oy) * f + h / 2}px`;
      img.style.width = `${TILE_SIZE * f}px`;
      img.style.height = `${TILE_SIZE * f}px`;
    }
    const alteWeg = () => {
      if (this.oldTiles.size === 0) return;
      for (const t of this.tiles.values()) {
        if (!t.classList.contains('is-loaded') && !t.classList.contains('is-error')) return;
      }
      for (const img of this.oldTiles.values()) img.remove();
      this.oldTiles.clear();
    };

    for (const [key, t] of wanted) {
      let img = this.tiles.get(key);
      if (!img) {
        img = document.createElement('img');
        img.className = 'map__tile';
        img.alt = '';
        // Kein loading="lazy": die Kacheln liegen absolut positioniert in
        // einem Container mit CSS-containment. Der Browser kann ihre
        // Sichtbarkeit dann nicht bestimmen und fordert sie nie an.
        img.decoding = 'async';
        img.draggable = false;
        img.dataset.z = String(t.zi);
        img.dataset.x = String(t.x);
        img.dataset.y = String(t.y);
        const sub = TILES.subdomains[Math.abs(t.wx + t.y) % TILES.subdomains.length];
        img.src = TILES.url
          .replace('{s}', sub)
          .replace('{z}', String(t.zi))
          .replace('{x}', String(t.wx))
          .replace('{y}', String(t.y))
          .replace('{r}', retina);
        // Fehlende Kacheln nicht als kaputtes Bild stehen lassen.
        img.addEventListener('error', () => { img.classList.add('is-error'); alteWeg(); }, { once: true });
        // Sanftes Einblenden nach dem Laden, damit Zoom-Wechsel nicht flackert.
        img.addEventListener('load', () => { img.classList.add('is-loaded'); alteWeg(); }, { once: true });
        this.tileLayer.append(img);
        this.tiles.set(key, img);
      }
      img.style.left = `${t.left}px`;
      img.style.top = `${t.top}px`;
      img.style.width = `${t.size}px`;
      img.style.height = `${t.size}px`;
    }
    alteWeg();
  }

  renderOverlay(w, h, toPx) {
    const svg = this.svg;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.replaceChildren();

    // Im Bahnhof gibt es weder Routen noch Züge — nur Bahnsteige und den Weg.
    if (this.mode === 'station') {
      this.renderStation(svg, w, h, toPx);
      return;
    }

    // Aktive Route zuletzt zeichnen, damit sie obenauf liegt.
    const order = this.ranked
      .map((_, i) => i)
      .sort((a, b) => (a === this.activeIdx ? 1 : b === this.activeIdx ? -1 : 0));

    for (const i of order) {
      const active = i === this.activeIdx;
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'map__route' + (active ? ' is-active' : ''));
      g.dataset.index = String(i);
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');

      const label = this.ranked[i].journey.legs
        .filter((l) => l.mode === 'train')
        .map((l) => trainLabel(l))
        .join(' → ');
      g.setAttribute('aria-label', `Route ${i + 1}: ${label}`);

      for (const part of geometryOf(this.ranked[i].journey)) {
        if (part.length < 2) continue;
        const d = part
          .map((pt, k) => `${k === 0 ? 'M' : 'L'}${toPx(pt).map((v) => v.toFixed(1)).join(' ')}`)
          .join(' ');

        const hit = document.createElementNS(NS, 'path');
        hit.setAttribute('d', d);
        hit.setAttribute('class', 'map__hit');
        g.append(hit);

        // Aktive Route bekommt zusätzlich einen hellen Casing-Strich darunter
        // — klassische Kartografie, damit die farbige Linie auf bunten
        // Kacheln immer eindeutig lesbar bleibt.
        if (active) {
          const casing = document.createElementNS(NS, 'path');
          casing.setAttribute('d', d);
          casing.setAttribute('class', 'map__casing');
          g.append(casing);
        }

        const p = document.createElementNS(NS, 'path');
        p.setAttribute('d', d);
        p.setAttribute('class', 'map__line');
        g.append(p);
      }

      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.onSelect && this.onSelect(i);
        }
      });
      svg.append(g);
    }

    // --- Halte der aktiven Route ---
    const active = this.ranked[this.activeIdx];
    if (active) {
      this.renderWalks(svg, active.journey, toPx);
      const stops = stopsOf(active.journey);
      for (const s of stops) {
        const [x, y] = toPx([s.lat, s.lon]);
        if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
        const c = document.createElementNS(NS, 'circle');
        c.setAttribute('cx', x.toFixed(1));
        c.setAttribute('cy', y.toFixed(1));
        c.setAttribute('r', s.major ? '4.5' : '2.2');
        c.setAttribute('class', 'map__stop' + (s.major ? ' is-major' : ''));
        const t = document.createElementNS(NS, 'title');
        t.textContent = s.name + (s.country ? ` (${s.country.toUpperCase()})` : '');
        c.append(t);
        svg.append(c);
      }
      // Ab Zoom 9 auch Zwischenhalte beschriften, sonst nur die wichtigen.
      const labelled = this.zoom >= 9 ? stops : stops.filter((s) => s.major);
      placeLabels(svg, labelled, toPx, w, h);
    }

    // Bauarbeiten ganz unten: sie sind Hintergrundinformation und dürfen
    // Routen und Züge nicht verdecken.
    if (this.showWorks) this.renderWorks(svg, w, h, toPx);

    // Die verfolgte Route zuletzt vor den Zügen: sie soll über den
    // Suchergebnissen liegen, aber unter den Positionsmarkern.
    this.renderTracked(svg, toPx);
    this.renderLiveTrains(svg, w, h, toPx);
    this.renderUserLocation(svg, w, h, toPx);
  }

  /**
   * Fußwege der gewählten Verbindung: gestrichelt, mit der Gehzeit daneben.
   *
   * Nur für die gewählte - fünf Verbindungen mit je drei Fußwegen wären
   * ein Strichmuster, in dem keiner mehr etwas findet. Wo der Fahrplan
   * keine Linie mitgeliefert hat, steht erst die Luftlinie da; app.js holt
   * den Weg auf der Straße nach (loadWalks) und zeichnet dann neu.
   */
  renderWalks(svg, journey, toPx) {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'map__walks');
    for (const w of walksOf(journey)) {
      const px = w.points.map((p) => toPx(p));
      const d = px.map(([x, y], k) => `${k === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');

      const casing = document.createElementNS(NS, 'path');
      casing.setAttribute('d', d);
      casing.setAttribute('class', 'map__walk-casing');
      g.append(casing);

      const line = document.createElementNS(NS, 'path');
      line.setAttribute('d', d);
      line.setAttribute('class', 'map__walk' + (w.exact ? ' is-exact' : ''));
      const title = document.createElementNS(NS, 'title');
      title.textContent = walkText(w.leg);
      line.append(title);
      g.append(line);

      // Gehzeit an die Mitte des Weges - aber nur, wo Platz ist. Bei einem
      // Umstieg über zwanzig Pixel stünde sie auf dem Bahnhof.
      let laenge = 0;
      for (let k = 1; k < px.length; k++) {
        laenge += Math.hypot(px[k][0] - px[k - 1][0], px[k][1] - px[k - 1][1]);
      }
      if (laenge < 60 || !(w.leg.durationMin > 0)) continue;
      let rest = laenge / 2;
      let mitte = px[0];
      for (let k = 1; k < px.length; k++) {
        const seg = Math.hypot(px[k][0] - px[k - 1][0], px[k][1] - px[k - 1][1]);
        if (seg >= rest) {
          const t = seg === 0 ? 0 : rest / seg;
          mitte = [px[k - 1][0] + (px[k][0] - px[k - 1][0]) * t, px[k - 1][1] + (px[k][1] - px[k - 1][1]) * t];
          break;
        }
        rest -= seg;
      }
      const label = document.createElementNS(NS, 'text');
      label.setAttribute('x', (mitte[0] + 7).toFixed(1));
      label.setAttribute('y', (mitte[1] - 6).toFixed(1));
      label.setAttribute('class', 'map__walk-label');
      label.textContent = `🚶 ${w.leg.durationEstimated ? 'ca. ' : ''}${w.leg.durationMin} Min`;
      g.append(label);
    }
    svg.append(g);
  }

  /**
   * Bauarbeiten als markierte Abschnitte.
   *
   * ZWEI DARSTELLUNGEN, je nachdem, was die Quelle hergibt:
   *
   *   Mit Streckenverlauf — die ÖBB liefert ihn mit, für die deutschen
   *   Abschnitte kommt er aus OpenStreetMap. Dann folgt die Linie der
   *   Schiene, und man sieht, welcher Bogen betroffen ist.
   *
   *   Ohne — dann bleibt die gerade Verbindung der beiden Betriebsstellen.
   *   Sie zeigt, WELCHER Abschnitt betroffen ist, nicht wie die Schiene dort
   *   verläuft; gestrichelt, damit das auch so gelesen wird. Der Verlauf
   *   wird nach und nach nachgeladen, die Linie also mit der Zeit genauer.
   */
  renderWorks(svg, w, h, toPx) {
    if (this.works.length === 0) return;

    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'map__works');
    const off = (x, y) => x < -200 || y < -200 || x > w + 200 || y > h + 200;

    this.works.forEach((item, idx) => {
      const a = item.from, b = item.to;
      if (a?.lat == null || b?.lat == null) return;

      const [x1, y1] = toPx([a.lat, a.lon]);
      const [x2, y2] = toPx([b.lat, b.lon]);
      // Außerhalb des Ausschnitts nichts zeichnen - bei hundert Abschnitten
      // spart das spürbar Arbeit.
      if (off(x1, y1) && off(x2, y2)) return;

      const verlauf = item.geometry?.length > 1 ? item.geometry : null;
      let shape;
      if (verlauf) {
        const d = verlauf
          .map((p, i) => `${i === 0 ? 'M' : 'L'}${toPx(p).map((v) => v.toFixed(1)).join(' ')}`)
          .join(' ');
        shape = document.createElementNS(NS, 'path');
        shape.setAttribute('d', d);
        shape.setAttribute('class', 'map__work-line is-exact');
      } else {
        shape = document.createElementNS(NS, 'line');
        shape.setAttribute('x1', x1.toFixed(1));
        shape.setAttribute('y1', y1.toFixed(1));
        shape.setAttribute('x2', x2.toFixed(1));
        shape.setAttribute('y2', y2.toFixed(1));
        shape.setAttribute('class', 'map__work-line');
      }
      g.append(shape);

      // ANTIPPBAR: eine breite, unsichtbare Linie darüber - die sichtbare
      // ist auf dem Telefon kaum zu treffen. Der Tipp öffnet die Details.
      const hit = shape.cloneNode();
      hit.setAttribute('class', 'map__work-hit');
      hit.dataset.work = String(idx);
      g.append(hit);

      // Ohne Verlauf als RINGE: die beiden Enden sind bekannt, der Weg
      // dazwischen nicht - siehe .map__work-line im Stylesheet.
      for (const [x, y] of [[x1, y1], [x2, y2]]) {
        const dot = document.createElementNS(NS, 'circle');
        dot.setAttribute('cx', x.toFixed(1));
        dot.setAttribute('cy', y.toFixed(1));
        dot.setAttribute('r', verlauf ? '3.5' : '4.5');
        dot.setAttribute('class', 'map__work-dot' + (verlauf ? '' : ' is-ends'));
        g.append(dot);
      }

      const title = document.createElementNS(NS, 'title');
      title.textContent = `${a.name} – ${b.name}: ${item.title}`
        + (item.end ? ` (bis ${item.end})` : '');
      hit.append(title);
    });

    svg.append(g);
  }

  /** Fenster zu einer angetippten Baustelle - wie bei den Routen. */
  showWorkPopup(item, x, y) {
    this.hideRoutePopup();
    const datum = (v) => {
      const d = v ? new Date(v) : null;
      return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric', year: 'numeric' }) : null;
    };
    const box = document.createElement('div');
    box.className = 'map__pop map__pop--work';
    box.addEventListener('pointerdown', (e) => e.stopPropagation());
    box.addEventListener('click', (e) => e.stopPropagation());
    const kopf = document.createElement('div');
    kopf.className = 'map__pop-head';
    const t = document.createElement('strong');
    t.textContent = `${item.from?.name || '?'} – ${item.to?.name || '?'}`;
    const zu = document.createElement('button');
    zu.type = 'button';
    zu.className = 'map__pop-close';
    zu.textContent = '×';
    zu.setAttribute('aria-label', 'Schließen');
    zu.addEventListener('click', () => this.hideRoutePopup());
    kopf.append(t, zu);
    box.append(kopf);
    const titel = document.createElement('p');
    titel.className = 'map__pop-time';
    titel.textContent = item.title || 'Bauarbeiten';
    box.append(titel);
    if (item.text && item.text !== item.title) {
      const text = document.createElement('p');
      text.className = 'map__pop-text';
      text.textContent = item.text;
      box.append(text);
    }
    const von = datum(item.start), bis = datum(item.end);
    const meta = [von && bis ? `${von} – ${bis}` : bis ? `bis ${bis}` : von ? `ab ${von}` : null,
      item.lines?.length ? `Strecke ${item.lines.slice(0, 4).join(', ')}` : null].filter(Boolean);
    if (meta.length) {
      const m = document.createElement('p');
      m.className = 'map__pop-trains';
      m.textContent = meta.join(' · ');
      box.append(m);
    }
    const flaeche = this.viewport || this.el;
    flaeche.append(box);
    this.popupIndex = null;
    const { width: bw, height: bh } = box.getBoundingClientRect();
    const W = flaeche.clientWidth, H = flaeche.clientHeight;
    box.style.left = `${Math.max(8, Math.min(x + 12, W - bw - 58))}px`;
    box.style.top = `${Math.max(8, Math.min(y + 12, H - bh - 8))}px`;
    this.routePopup = box;
  }

  /**
   * Die live verfolgte Verbindung: Streckenverlauf, Start und Ziel, und wo
   * der Zug gerade ist.
   *
   * Bewusst eine eigene Ebene und nicht bloß eine weitere Route aus der
   * Liste — sie überlebt neue Suchen und muss deshalb unabhängig von
   * `ranked` gezeichnet werden.
   */
  renderTracked(svg, toPx) {
    const t = this.tracked;
    if (!t) return;

    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'map__tracked');
    if (t.label) {
      const title = document.createElementNS(NS, 'title');
      title.textContent = 'Verfolgt: ' + t.label;
      g.append(title);
    }

    for (const part of t.geometry || []) {
      if (part.length < 2) continue;
      const d = part
        .map((pt, k) => `${k === 0 ? 'M' : 'L'}${toPx(pt).map((v) => v.toFixed(1)).join(' ')}`)
        .join(' ');

      const casing = document.createElementNS(NS, 'path');
      casing.setAttribute('d', d);
      casing.setAttribute('class', 'map__tracked-casing');
      g.append(casing);

      const line = document.createElementNS(NS, 'path');
      line.setAttribute('d', d);
      line.setAttribute('class', 'map__tracked-line');
      g.append(line);
    }

    // Start und Ziel als Ringe - der Rest der Halte steckt schon in der Linie.
    for (const [pt, cls] of [[t.from, 'is-start'], [t.to, 'is-end']]) {
      if (!pt) continue;
      const [x, y] = toPx(pt);
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', x.toFixed(1));
      c.setAttribute('cy', y.toFixed(1));
      c.setAttribute('r', '5');
      c.setAttribute('class', 'map__tracked-end ' + cls);
      g.append(c);
    }

    svg.append(g);
  }

  /**
   * Zeichnet den Standortmarker (ein einfacher blauer Punkt),
   * sofern der Nutzer per "◎"-Button seinen Standort freigegeben hat.
   */
  renderUserLocation(svg, w, h, toPx) {
    const u = this.userLocation;
    if (!u) return;
    const [x, y] = toPx([u.lat, u.lon]);
    if (x < -50 || y < -50 || x > w + 50 || y > h + 50) return;

    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'map__me');
    g.setAttribute('aria-hidden', 'true');

    const dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('cx', x.toFixed(1));
    dot.setAttribute('cy', y.toFixed(1));
    dot.setAttribute('r', '6');
    dot.setAttribute('class', 'map__me-dot');
    g.append(dot);

    const title = document.createElementNS(NS, 'title');
    title.textContent = 'Dein Standort';
    g.append(title);

    svg.append(g);
  }

  /**
   * Die Züge, die auf der Karte erscheinen sollen — plus der verfolgte.
   *
   * Der verfolgte Zug MUSS immer dabei sein. Die Positionsantwort endet bei
   * 40 Zügen im Ausschnitt; beim Herauszoomen fällt ausgerechnet er
   * regelmäßig heraus, und dann wäre der eine Zug unsichtbar, auf den es
   * ankommt. Steht er nicht in der Live-Liste, wird er aus seiner zuletzt
   * bekannten Position ergänzt.
   *
   * Zugeordnet wird über sameTrain(): die jid taugt dafür nicht, sie wird
   * je HAFAS-Antwort neu vergeben.
   *
   * @returns {{trains: Array, own: ?object}}
   */
  /**
   * Verspätung aus dem Zuglauf für den Punkt übernehmen. Die Positionsmeldung
   * der ÖBB hinkt manchmal weit hinterher: NJ 40490 stand mit +9 auf der
   * Karte, der Zuglauf und die DB sagten +63. Gilt zehn Minuten.
   */
  setTrainDelay(jid, delay) {
    if (!jid || typeof delay !== 'number') return;
    (this.delayFix ??= new Map()).set(jid, { delay, at: Date.now() });
    this.render();
  }

  trainsOnMap() {
    const fix = this.delayFix;
    const trains = this.liveTrains.map((t) => {
      const f = fix?.get(t.jid);
      return f && Date.now() - f.at < 600_000 ? { ...t, delay: f.delay } : t;
    });
    // Der Zug aus der Zugsuche: gemeldet, wenn er in den Live-Zügen steht,
    // sonst an seiner geschätzten Stelle ergänzt - auch wenn der Filter
    // ("nur High-speed") ihn sonst ausblenden würde.
    let focus = null;
    if (this.focus) {
      focus = trains.find((t) => (this.focus.jid && t.jid === this.focus.jid) || sameTrain(this.focus, t)) || null;
      if (!focus) {
        focus = { ...this.focus, estimated: this.focus.estimated !== false };
        trains.push(focus);
      }
    }
    const pos = this.tracked?.position;
    if (!pos || pos.lat == null || pos.lon == null) {
      return { trains, own: null, focus };
    }

    // Schon gemeldet? Dann ist das die genauere Position - außer man fährt
    // mit (GPS): dann ist die eigene Position die des Zuges, und der Punkt
    // der Live-Ebene wird an sie versetzt statt doppelt gezeichnet.
    const ident = this.tracked.train;
    const found = ident ? trains.find((t) => sameTrain(ident, t)) : null;
    if (found && pos.own) {
      const own = { ...found, lat: pos.lat, lon: pos.lon, estimated: false };
      trains[trains.indexOf(found)] = own;
      return { trains, own, focus: focus === found ? own : focus };
    }
    if (found) {
      // Der verfolgte Zug gehört AUF seine Linie: Gemeldete Positionen liegen
      // oft ein paar hundert Meter daneben. Wer weiter weg ist, fährt wohl
      // eine Umleitung - der bleibt, wo er ist.
      const p = snapToLine([found.lat, found.lon], this.tracked.geometry);
      if (!p || metresBetween([found.lat, found.lon], p) >= 1500) return { trains, own: found, focus };
      const own = { ...found, lat: p[0], lon: p[1] };
      trains[trains.indexOf(found)] = own;
      return { trains, own, focus: focus === found ? own : focus };
    }

    const own = {
      ...(ident || {}),
      // Ohne jid ist der Punkt trotzdem antippbar - siehe TRACKED_JID.
      jid: ident?.jid || TRACKED_JID,
      lat: pos.lat,
      lon: pos.lon,
      onRoute: true,
      // Ohne ausdrückliches Gegenteil ist die Position hochgerechnet.
      estimated: pos.estimated !== false,
    };
    trains.push(own);
    return { trains, own, focus };
  }

  renderLiveTrains(svg, w, h, toPx) {
    // Der verfolgte Zug bekommt eine eigene Farbe, damit man ihn zwischen
    // den anderen findet - und er wird IMMER gezeichnet, notfalls aus seiner
    // zuletzt bekannten Position ergänzt. Das ist kein Randfall: die
    // Positionsantwort endet bei 40 Zügen im Ausschnitt, beim Herauszoomen
    // fällt er also regelmäßig heraus. Sonst wäre ausgerechnet der Zug
    // unsichtbar, den man verfolgt.
    const { trains, own, focus } = this.trainsOnMap();

    // GEKOPPELTE ZÜGE: Nightjets fahren als mehrere Teile (NJ 420, NJ 492,
    // NJ 40490) mit genau derselben Position. Übereinander gezeichnet sah
    // man einen gelben Punkt mit grünem Ring. Jetzt ein Punkt, gefärbt nach
    // der größten Verspätung, mit allen Teilen im Tooltip. Nur Nachtzüge:
    // Busse und S-Bahnen stehen an einer Haltestelle oft am selben Fleck,
    // ohne gekoppelt zu sein.
    const gekoppelt = new Map();
    const zuZeichnen = [];
    for (const t of trains) {
      if (t.lat == null || t.lon == null) continue;
      const nacht = /^(NJ|EN|D)$/i.test(String(t.category || '').trim())
        || /^(NJ|EN)\s/i.test(String(t.name || ''));
      const k = nacht ? `${t.lat.toFixed(5)},${t.lon.toFixed(5)}` : null;
      const gruppe = k && gekoppelt.get(k);
      if (gruppe) { gruppe.push(t); continue; }
      const neu = [t];
      if (k) gekoppelt.set(k, neu);
      zuZeichnen.push(neu);
    }
    const vertreter = (g) => g.find((x) => x === own) || g.find((x) => x === focus)
      || [...g].sort((a, b) => (b.delay ?? -1) - (a.delay ?? -1))[0];

    for (const gruppe of zuZeichnen) {
      const t = vertreter(gruppe);
      // Gekoppelt heißt gleich spät: die größte Verspätung gilt für alle.
      const max = Math.max(...gruppe.map((x) => (typeof x.delay === 'number' ? x.delay : -Infinity)));
      const delay = Number.isFinite(max) ? max : t.delay;
      const andere = gruppe.filter((x) => x !== t);
      const [x, y] = toPx([t.lat, t.lon]);
      if (x < 0 || y < 0 || x > w || y > h) continue;

      const g = document.createElementNS(NS, 'g');
      // U-Bahn und Tram in eigener Farbe: in München rechnet sie das Backend
      // aus dem Fahrplan (MvgRail), in Wien meldet HAFAS sie selbst.
      const stadt = t.category === 'U' ? ' is-subway' : /^(tram|str)$/i.test(t.category || '') ? ' is-tram' : '';
      g.setAttribute('class', 'map__train'
        + (t.onRoute ? ' is-onroute' : '')
        + (t === own ? ' is-tracked' : '')
        + (t === focus ? ' is-focus' : '')
        + stadt
        + (t.source === 'mvg-plan' ? ' is-plan' : '')
        // Pünktlichkeit als Farbe: grün, ab 3 min gelb, ab 10 rot; grau,
        // wo HAFAS keine Echtzeit hat und die Stelle nur gerechnet ist.
        + (delay == null ? ' is-nort' : delay >= 10 ? ' is-late' : delay >= 3 ? ' is-slow' : '')
        // Hochgerechnete Position: derselbe Punkt, nur hohl - damit man
        // sieht, dass die Stelle geschätzt und nicht gemeldet ist.
        + (t.estimated ? ' is-estimated' : ''));
      if (t.jid) {
        g.dataset.jid = t.jid;
        g.setAttribute('tabindex', '0');
        g.setAttribute('role', 'button');
        g.setAttribute('aria-label',
          `${trainLabel(t)}${t.direction ? ' nach ' + t.direction : ''} — Details anzeigen`);
      }

      // Großzügige, unsichtbare Trefferfläche: der Punkt allein ist auf
      // dem Telefon kaum zu treffen.
      const hit = document.createElementNS(NS, 'circle');
      hit.setAttribute('cx', x.toFixed(1));
      hit.setAttribute('cy', y.toFixed(1));
      hit.setAttribute('r', '13');
      hit.setAttribute('class', 'map__train-hit');
      g.append(hit);

      const halo = document.createElementNS(NS, 'circle');
      halo.setAttribute('cx', x.toFixed(1));
      halo.setAttribute('cy', y.toFixed(1));
      halo.setAttribute('r', t === focus ? '12' : t === own ? '14' : '7');
      halo.setAttribute('class', 'map__train-halo');
      g.append(halo);

      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', x.toFixed(1));
      dot.setAttribute('cy', y.toFixed(1));
      dot.setAttribute('r', t === focus ? '5' : t === own ? '6' : '3.2');
      dot.setAttribute('class', 'map__train-dot');
      g.append(dot);

      const title = document.createElementNS(NS, 'title');
      title.textContent = `${trainLabel(t)}${t.direction ? ' → ' + t.direction : ''}`
        + (delay > 0 ? ` · +${delay} min` : delay === 0 ? ' · pünktlich' : '')
        + (t.nextStop ? ` — nächster Halt ${t.nextStop}` : '')
        + (t.estimated ? ' — Position aus dem Fahrplan geschätzt' : '')
        + (andere.length ? ` — gekoppelt mit ${andere.map((x) => trainLabel(x)).join(', ')}` : '')
        + (t.jid ? ' (antippen für Details)' : '');
      g.append(title);

      // Ab Stadtzoom steht die Linie neben U-Bahn und Tram - bei zwanzig
      // Punkten in der Innenstadt fragt man sonst jeden einzeln ab.
      if (t === focus || t === own || (stadt && this.zoom >= 13 && t.line)) {
        const lab = document.createElementNS(NS, 'text');
        lab.setAttribute('x', (x + 6).toFixed(1));
        lab.setAttribute('y', (y - 5).toFixed(1));
        lab.setAttribute('class', 'map__train-label');
        lab.setAttribute('x', (x + (t === own ? 10 : 6)).toFixed(1));
        lab.textContent = t === focus || t === own ? trainLabel(t) : t.line;
        g.append(lab);
      }

      if (t.jid) {
        g.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            this.onTrainClick && this.onTrainClick(t);
          }
        });
      }

      svg.append(g);
    }
  }
}

// ---------------------------------------------------------------------------
// Beschriftungen ohne Überlappung
// ---------------------------------------------------------------------------

const CHAR_W = 5.6;
const LABEL_H = 12;

function overlaps(a, b, pad = 2) {
  return !(a.x + a.w + pad < b.x || b.x + b.w + pad < a.x ||
           a.y + a.h + pad < b.y || b.y + b.h + pad < a.y);
}

/**
 * Platziert Haltestellennamen kollisionsfrei. Für jeden Halt werden mehrere
 * Positionen probiert; passt keine, bleibt der Name weg — ein fehlender Name
 * ist besser als zwei übereinandergedruckte. Start und Ziel haben Vorrang.
 */
function placeLabels(svg, stops, toPx, W, H) {
  const placed = [];

  for (const s of stops) {
    const [x, y] = toPx([s.lat, s.lon]);
    placed.push({ x: x - 5, y: y - 5, w: 10, h: 10 });
  }

  const order = [...stops.keys()].sort((a, b) => {
    const rank = (i) => (stops[i].major ? 0 : 1);
    return rank(a) - rank(b);
  });

  for (const idx of order) {
    const s = stops[idx];
    const [x, y] = toPx([s.lat, s.lon]);
    if (x < 0 || y < 0 || x > W || y > H) continue;

    const text = s.name.length > 22 ? s.name.slice(0, 21) + '…' : s.name;
    const w = text.length * CHAR_W;

    const candidates = [
      { x: x + 8,     y: y + 3.5 },
      { x: x - 8 - w, y: y + 3.5 },
      { x: x - w / 2, y: y - 9 },
      { x: x - w / 2, y: y + 16 },
      { x: x + 8,     y: y - 9 },
      { x: x + 8,     y: y + 16 },
      { x: x - 8 - w, y: y - 9 },
      { x: x - 8 - w, y: y + 16 },
    ];

    let chosen = null;
    for (const c of candidates) {
      const box = { x: c.x, y: c.y - LABEL_H + 3, w, h: LABEL_H };
      if (box.x < 2 || box.x + box.w > W - 2 || box.y < 2 || box.y + box.h > H - 2) continue;
      if (placed.some((p) => overlaps(box, p))) continue;
      chosen = { c, box };
      break;
    }
    if (!chosen) continue;

    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', chosen.c.x.toFixed(1));
    t.setAttribute('y', chosen.c.y.toFixed(1));
    t.setAttribute('class', 'map__label' + (s.major ? ' is-major' : ''));
    t.textContent = text;
    svg.append(t);
    placed.push(chosen.box);
  }
}
