/**
 * Hilfen rund um die Karte: Kacheln und Projektion, Zugnamen und -vergleich, Ebenen, Streckenverlauf, Laufweg-Texte.
 *
 * Teil von map.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { typeOf } from '../data/trains.js';

/** So oft wird während einer Geste höchstens voll gezeichnet - siehe renderFast(). */
export const FULL_RENDER_MS = 250;
/** So lange muss eine Geste ruhen, bis voll gezeichnet wird. */
export const SETTLE_MS = 140;

export const NS = 'http://www.w3.org/2000/svg';
/** Abstand der Richtungspfeile auf einem Laufweg im Bahnhof, in Bildpunkten. */
export const WALK_ARROW_PX = 46;

/**
 * Kleinster Ausschnitt des Bahnhofsplans, in Metern.
 *
 * Fünfzig, nicht zwanzig: bei zwanzig steht die Maßstabsleiste noch auf
 * „20 m", und der Ausschnitt ist so eng, dass er ausser den beiden Punkten
 * nichts mehr zeigt. Eine Stufe weiter draussen sieht man die Nachbargleise
 * mit und weiss, wo man steht. Liegen die beiden Gleise weiter auseinander,
 * bestimmen sie den Ausschnitt weiterhin selbst.
 */
export const MIN_STATION_SPAN_M = 40;
/** Im Lageplan näher als die feinste Kachelstufe (19) - die Kacheln werden dann vergrößert. */
export const STATION_MAX_ZOOM = 21;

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
export const OSM_TILES = {
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  // Die a/b/c-Subdomains sind bei OSM abgeschafft; über HTTP/2 bringen sie
  // ohnehin nichts. Ein leerer Eintrag lässt {s} einfach verschwinden.
  subdomains: [''],
  maxZoom: 19,
  minZoom: 3,
  attribution: '© OpenStreetMap',
};

export const TILE_SOURCES = {
  light: { ...OSM_TILES, invert: false },
  dark:  { ...OSM_TILES, invert: true },
};

// Aktuelle Kachel-Quelle. Über setMapTheme() aus app.js umschaltbar.
export let TILES = TILE_SOURCES.light;

/**
 * Wählt die Kachel-Quelle passend zum Theme aus. Wird von app.js beim
 * Umschalten des Themes aufgerufen — die Karte selbst lädt die vorhandenen
 * Kacheln danach über applyTheme() neu.
 */
export function setMapTheme(theme) {
  TILES = TILE_SOURCES[theme] || TILE_SOURCES.light;
}

export const TILE_SIZE = 256;

// ---------------------------------------------------------------------------
// Projektion (Web-Mercator, Pixelkoordinaten bei gegebenem Zoom)
// ---------------------------------------------------------------------------

export function lonToX(lon, z) {
  return ((lon + 180) / 360) * TILE_SIZE * 2 ** z;
}

export function latToY(lat, z) {
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE_SIZE * 2 ** z;
}

export function xToLon(x, z) {
  return (x / (TILE_SIZE * 2 ** z)) * 360 - 180;
}

export function yToLat(y, z) {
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

/**
 * Teilt die verfolgte Strecke am Zug: was gefahren ist und was noch kommt.
 *
 * `teil` ist der Linienzug, auf dem der Zug gerade ist - alles davor ist
 * gefahren, alles danach offen. Nur dieser wird geteilt: An Kopfbahnhöfen
 * liegen Ankunft und Weiterfahrt auf denselben Gleisen, der Punkt allein sagt
 * dort nicht, welche Fahrt gemeint ist. Kehrt der Zug mitten im Abschnitt um,
 * entscheidet `anteil` (0..1, nach Zeit), welche Stelle passt.
 *
 * @param {Array<Array<[number, number]>>} parts Linienzüge wie in geometryOf()
 * @param {?{teil:number, anteil?:number}} fahrt null = nichts gefahren
 * @param {?[number, number]} pt Stelle des Zuges; null = `teil` noch ganz offen
 * @returns {{gefahren: Array, offen: Array}}
 */
export function splitAtTrain(parts, fahrt, pt) {
  const alle = parts || [];
  if (!fahrt) return { gefahren: [], offen: alle };
  const gefahren = alle.slice(0, fahrt.teil);
  const offen = alle.slice(fahrt.teil + 1);
  const part = alle[fahrt.teil];
  if (!part) return { gefahren, offen };
  if (!pt || part.length < 2) return { gefahren, offen: [part, ...offen] };

  let laenge = 0;
  const stellen = [];
  for (let i = 0; i < part.length - 1; i++) {
    const p = snapToLine(pt, [[part[i], part[i + 1]]]);
    stellen.push({ i, p, ab: metresBetween(pt, p), bei: laenge + metresBetween(part[i], p) });
    laenge += metresBetween(part[i], part[i + 1]);
  }
  const nah = Math.min(...stellen.map((s) => s.ab)) + 40;
  const soll = (fahrt.anteil ?? 0) * laenge;
  let beste = null;
  for (const s of stellen) {
    if (s.ab > nah) continue;
    if (!beste || Math.abs(s.bei - soll) < Math.abs(beste.bei - soll)) beste = s;
  }
  return {
    gefahren: [...gefahren, [...part.slice(0, beste.i + 1), beste.p]],
    offen: [[beste.p, ...part.slice(beste.i + 1)], ...offen],
  };
}

/** iPhone oder iPad - auch das iPad, das sich als Mac ausgibt. */
export const IOS = typeof navigator !== 'undefined'
  && (/iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

/** Vom Home-Bildschirm gestartet, nicht im Browser. */
export const STANDALONE = typeof window !== 'undefined'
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

export function metresBetween(a, b) {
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
export function pointsOf(journey) {
  const pts = [];
  for (const part of geometryOf(journey)) pts.push(...part);
  for (const w of walksOf(journey)) pts.push(...w.points);
  return pts;
}

export function stopsOf(journey) {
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

/**
 * Mindestabstand der Zwischenhalte in Bildpunkten, ab dem sie bei einer
 * verfolgten Fahrt erscheinen - siehe trackedStops().
 */
const HALT_ABSTAND = {
  // Nur Nah- und Regionalverkehr: die Karte ist ohnehin nah dran.
  ohneFern: { regio: 14, nah: 14 },
  // Mit Fernzug: S-Bahn, U-Bahn, Tram und Bus nur Ein- und Ausstieg, bis
  // man wirklich auf sie hineinzoomt.
  mitFern: { regio: 24, nah: 30 },
};

/** Näher beieinander gelten Aus- und Einstieg als derselbe Umstieg. */
const UMSTIEG_M = 500;

/**
 * Welche Halte einer verfolgten Verbindung auf die Karte gehören.
 *
 * Start, Ziel, Umstiege und alle Halte der Fernzüge stehen immer da. Bei den
 * übrigen Abschnitten entscheidet, wie dicht die Halte auf dem Bildschirm
 * liegen: Eine kurze S-Bahn-Fahrt füllt die Karte und zeigt alle, dieselbe
 * S-Bahn als Zubringer zum ICE ist nur ein Fleck und zeigt Ein- und
 * Ausstieg. Beim Hineinzoomen kommen ihre Halte dazu.
 *
 * Sortiert nach Wichtigkeit, damit bei Platzmangel der kleinere Halt seinen
 * Namen verliert: 0 Start/Ziel, 1 Umstieg, 2 Fernzug, 3 Regio, 4 Nahverkehr.
 *
 * @returns {{name: string, lat: number, lon: number, rank: number, major: boolean}[]}
 */
export function trackedStops(journey, zoom) {
  const abschnitte = (journey?.legs || []).filter((l) => l.mode === 'train').map((leg) => {
    const typ = typeOf(leg);
    const art = typ.longDistance ? 'fern'
      : ['S', 'U', 'Tram', 'Bus'].includes(typ.label) ? 'nah' : 'regio';
    const mitOrt = (s) => s?.lat != null && s?.lon != null;
    let halte = (leg.stops || []).filter(mitOrt);
    if (halte.length < 2) halte = [leg.from, leg.to].filter(mitOrt);
    return { art, halte };
  }).filter((a) => a.halte.length > 0);
  if (abschnitte.length === 0) return [];

  const meter = (a, b) => metresBetween([a.lat, a.lon], [b.lat, b.lon]);
  const grenze = abschnitte.some((a) => a.art === 'fern') ? HALT_ABSTAND.mitFern : HALT_ABSTAND.ohneFern;
  const wahl = [];
  const dazu = (s, rank) => wahl.push({ name: s.name || '', lat: s.lat, lon: s.lon, rank, major: rank < 2 });

  abschnitte.forEach(({ art, halte }, i) => {
    const erster = halte[0];
    const letzter = halte[halte.length - 1];
    if (i === 0) dazu(erster, 0);
    const danach = abschnitte[i + 1];
    if (!danach) {
      dazu(letzter, 0);
    } else {
      // Ein Umstieg, ein Punkt: "München Hbf" und "München Hbf (tief)" lägen
      // sonst übereinander. Es gilt der Name beim Fernzug.
      const ein = danach.halte[0];
      if (meter(letzter, ein) > UMSTIEG_M) { dazu(letzter, 1); dazu(ein, 1); }
      else dazu(danach.art === 'fern' && art !== 'fern' ? ein : letzter, 1);
    }

    if (halte.length < 3) return;
    if (art !== 'fern') {
      let px = 0;
      for (let k = 1; k < halte.length; k++) {
        px += Math.hypot(
          lonToX(halte[k].lon, zoom) - lonToX(halte[k - 1].lon, zoom),
          latToY(halte[k].lat, zoom) - latToY(halte[k - 1].lat, zoom),
        );
      }
      if (px / (halte.length - 1) < grenze[art]) return;
    }
    // Ein Halt, der entfällt, ist keiner.
    for (const s of halte.slice(1, -1)) {
      if (!s.cancelled) dazu(s, { fern: 2, regio: 3, nah: 4 }[art]);
    }
  });

  // Derselbe Bahnhof auf zwei Abschnitten: der wichtigere Eintrag bleibt.
  const out = [];
  for (const s of wahl.sort((a, b) => a.rank - b.rank)) {
    if (!out.some((o) => meter(o, s) < (o.name === s.name ? UMSTIEG_M : 30))) out.push(s);
  }
  return out;
}
