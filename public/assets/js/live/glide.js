/**
 * LiveTracker: der Zug gleitet über die Karte (v2.0).
 *
 * Gerechnet wird in METERN ENTLANG DER STRECKE, nicht in Koordinaten: der
 * Fahrplan sagt für jeden Augenblick, wie weit der Zug sein müsste, eine
 * gemeldete Position verschiebt diese Rechnung. So fährt der Punkt zwischen
 * zwei Meldungen (15 bis 30 s) einfach weiter und nimmt jeden Bogen mit.
 *
 * Gezeichnet wird dabei nicht die Karte, sondern nur der Punkt - siehe
 * RouteMap.moveTracked().
 */
import { metresBetween } from '../map.js';
import { LiveTracker } from './liveTracker.js';

/** In dieser Zeit schrumpft der Abstand zu einer neuen Meldung auf ein Drittel. */
const AUSGLEICH_MS = 5000;
/** Mit GPS schneller: die eigene Position kommt etwa jede Sekunde. */
const AUSGLEICH_GPS_MS = 900;
/** Ohne neuen Fix (Tunnel) fährt der Punkt so lange mit dem letzten Tempo weiter. */
const TUNNEL_MS = 30_000;
/** Weiter neben der Strecke ist es eine Umleitung - wie RouteMap.aufStrecke(). */
const NEBEN_STRECKE_M = 1500;
/** So lange hält der Server die Positionen der Live-Ebene (handleLiveTrains). */
const MELDUNG_ALT_MS = 30_000;

/** Eine Linie mit den Metern bis zu jedem ihrer Punkte. */
export function messen(line) {
  const bei = [0];
  for (let i = 1; i < line.length; i++) bei.push(bei[i - 1] + metresBetween(line[i - 1], line[i]));
  return { line, bei, laenge: bei[bei.length - 1] };
}

/** Der Punkt nach `s` Metern. */
export function ortBei({ line, bei, laenge }, s) {
  if (!(s > 0)) return line[0];
  if (s >= laenge) return line[line.length - 1];
  let a = 0;
  let b = bei.length - 1;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (bei[m] <= s) a = m; else b = m;
  }
  const f = bei[b] > bei[a] ? (s - bei[a]) / (bei[b] - bei[a]) : 0;
  return [line[a][0] + (line[b][0] - line[a][0]) * f, line[a][1] + (line[b][1] - line[a][1]) * f];
}

/**
 * Fahrtrichtung nach `s` Metern, in Grad (0 = Norden, 90 = Osten).
 *
 * Gemessen über `m` Meter davor und dahinter: die Karte gibt dafür ein paar
 * Pixel vor, sonst zappelte der Pfeil weit herausgezoomt mit jedem Gleisbogen.
 *
 * @returns {?number} null, wenn die Linie dort keine Richtung hat
 */
export function kursBei(mass, s, m = 60) {
  const grad = (a, b) => {
    const dx = (b[1] - a[1]) * Math.cos(((a[0] + b[0]) / 2) * Math.PI / 180);
    const dy = b[0] - a[0];
    return dx === 0 && dy === 0 ? null : (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  };
  const vorn = Math.min(mass.laenge, s + m);
  const hinten = Math.max(0, s - m);
  const [a, b, hier] = [ortBei(mass, hinten), ortBei(mass, vorn), ortBei(mass, s)];
  // Kopfbahnhof in der Mitte: davor und dahinter heben sich auf - dann
  // zählt, wohin es weitergeht.
  if (metresBetween(a, b) < (vorn - hinten) * 0.3) return vorn > s ? grad(hier, b) : grad(a, hier);
  return grad(a, b);
}

/**
 * Wie viele Meter vom Anfang liegt `pt`? Liegt er an mehreren Stellen gleich
 * nah (Kopfbahnhof, Hin- und Rückweg auf denselben Gleisen), zählt die, die
 * `soll` am nächsten ist.
 *
 * @returns {{s: number, ab: number}} Stelle und Abstand zur Linie, in Metern
 */
export function stelleAuf({ line, bei }, pt, { ab = 0, soll = ab } = {}) {
  const kx = Math.cos((pt[0] * Math.PI) / 180);
  const M = 111_195;
  const treffer = [];
  let nah = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    if (bei[i + 1] < ab) continue;
    const ax = (line[i][1] - pt[1]) * kx * M;
    const ay = (line[i][0] - pt[0]) * M;
    const dx = (line[i + 1][1] - line[i][1]) * kx * M;
    const dy = (line[i + 1][0] - line[i][0]) * M;
    const len2 = dx * dx + dy * dy;
    const f = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    const d = Math.hypot(ax + dx * f, ay + dy * f);
    if (d > nah + 40) continue;
    nah = Math.min(nah, d);
    treffer.push({ s: Math.max(ab, bei[i] + (bei[i + 1] - bei[i]) * f), ab: d });
  }
  let beste = null;
  for (const t of treffer) {
    if (t.ab > nah + 40) continue;
    // Der Abstand zählt mit: sonst gewänne ein Stück 40 m vor dem Bahnhof.
    const wert = Math.abs(t.s - soll) + t.ab * 20;
    if (!beste || wert < beste.wert) beste = { ...t, wert };
  }
  return beste ? { s: beste.s, ab: beste.ab } : { s: ab, ab: Infinity };
}

/**
 * Der Fahrplan als Weg über die Zeit.
 *
 * @param {Array<{lat, lon, an: number, ab: number}>} halte  Zeiten in ms, NaN = unbekannt
 */
export function fahrweg(line, halte) {
  const mass = messen(line);
  const marken = [];
  const stellen = [];
  let s = 0;
  halte.forEach((h, i) => {
    // Erster und letzter Halt sind die Enden der Linie.
    if (i === halte.length - 1) s = mass.laenge;
    else if (i > 0) s = stelleAuf(mass, [h.lat, h.lon], { ab: s }).s;
    stellen.push(s);
    for (const t of [h.an, h.ab]) {
      if (!Number.isFinite(t)) continue;
      // Zeiten, die rückwärts laufen (Soll neben Ist), verwerfen.
      if (marken.length && t < marken[marken.length - 1].t) continue;
      marken.push({ t, s });
    }
  });
  return { mass, marken, stellen };
}

/** Wie weit ist der Zug zur Zeit `t` nach diesem Fahrweg? */
export function soWeit({ marken }, t) {
  if (marken.length === 0) return 0;
  if (t <= marken[0].t) return marken[0].s;
  for (let i = 1; i < marken.length; i++) {
    const a = marken[i - 1];
    const b = marken[i];
    if (t <= b.t) return b.t > a.t ? a.s + (b.s - a.s) * ((t - a.t) / (b.t - a.t)) : b.s;
  }
  return marken[marken.length - 1].s;
}

/**
 * Zwischen welchen Halten liegt der Zug nach `s` Metern?
 *
 * @param {number[]} stellen  Meter je Halt, aus fahrweg()
 * @returns {{i: number, f: number}} letzter erreichter Halt und der Anteil (0..1) bis zum nächsten
 */
export function zwischenHalten(stellen, s) {
  let i = 0;
  // Ein paar Meter Luft: der gleitende Punkt trifft den Halt nicht auf den Meter.
  while (i < stellen.length - 1 && s >= stellen[i + 1] - 30) i++;
  const lang = (stellen[i + 1] ?? stellen[i]) - stellen[i];
  return { i, f: lang > 0 ? Math.max(0, Math.min(1, (s - stellen[i]) / lang)) : 0 };
}

const halteKennung = (s) => String(s?.id || s?.name || '');

/** Methoden von LiveTracker (siehe liveTracker.js). */
export const glideMethods = {

  /** Der Fahrweg des laufenden Zuges - neu gerechnet, wenn sich Zeiten ändern. */
  fahrwegVon(entry) {
    const leg = entry.leg;
    const shift = LiveTracker.liveDelay(entry) * 60_000;
    const zeit = (s, kind) => {
      const real = Date.parse(s[`${kind}Real`] || '');
      return Number.isFinite(real) ? real : Date.parse(s[kind] || '') + shift;
    };
    let stops = (entry.data?.stops || leg.stops || []).filter((s) => s.lat != null && s.lon != null);
    // Der Zuglauf reicht oft über Ein- und Ausstieg hinaus - die Linie nicht.
    const nah = (s, ort) => (ort?.lat != null && ort?.lon != null
      ? metresBetween([s.lat, s.lon], [ort.lat, ort.lon]) < 1500 : s.name === ort?.name);
    const von = stops.findIndex((s) => nah(s, leg.from));
    const bis = stops.findIndex((s, i) => i > von && nah(s, leg.to));
    if (von >= 0 && bis > von) stops = stops.slice(von, bis + 1);
    else if (stops !== leg.stops && entry.data?.stops) {
      const eigene = (leg.stops || []).filter((s) => s.lat != null && s.lon != null);
      if (eigene.length > 1) stops = eigene;
    }
    if (stops.length < 2) return null;
    const line = leg.geometry?.length > 1 ? leg.geometry : stops.map((s) => [s.lat, s.lon]);
    return { ...fahrweg(line, stops.map((s, i) => ({
      lat: s.lat,
      lon: s.lon,
      an: i === 0 ? NaN : zeit(s, 'arrival'),
      ab: i === stops.length - 1 ? NaN : zeit(s, 'departure'),
    }))), halte: stops.map(halteKennung) };
  },

  /**
   * Der Zug in der Halteliste, mit derselben Rechnung wie auf der Karte.
   * null, wenn gerade ein anderer oder gar kein Zug fährt.
   *
   * @returns {?{i: number, f: number}} Zeile in `slice` und Anteil bis zur nächsten
   */
  zugInListe(entry, slice, now = Date.now()) {
    if (this.currentEntry() !== entry) return null;
    this.glidePosition(false, now);
    const weg = this.gleiter?.weg;
    if (!weg) return null;
    const { i, f } = zwischenHalten(weg.stellen, this.gleiter.gezeigt ?? soWeit(weg, now));
    const zeile = (k) => slice.findIndex((s) => halteKennung(s) === weg.halte[k]);
    const von = zeile(i);
    if (von < 0) return null;
    // Halte ohne Lage stehen in der Liste, aber nicht im Fahrweg.
    const nach = i + 1 < weg.halte.length ? Math.max(von, zeile(i + 1)) : von;
    const wo = von + f * (nach - von);
    const reihe = Math.min(slice.length - 1, Math.floor(wo));
    return { i: reihe, f: wo - reihe };
  },

  /** Den Punkt in der Halteliste an seine Stelle setzen (Aussehen: v2.css). */
  setzeListenZug() {
    const l = this.listenZug;
    if (!l) return;
    const wo = this.zugInListe(l.entry, l.slice);
    if (!wo) {
      l.punkt.remove();
      for (const li of l.list.children) li.classList.remove('is-current');
      return;
    }
    [...l.list.children].forEach((li, k) => {
      li.classList.toggle('is-past', k < wo.i || (k === wo.i && wo.f > 0));
      li.classList.toggle('is-current', k === wo.i);
    });
    const li = l.list.children[wo.i];
    li.style.setProperty('--weg', wo.f.toFixed(4));
    if (l.punkt.parentNode !== li) li.append(l.punkt);
  },

  /**
   * Wie trainPosition(), aber fließend: für jedes Bild die passende Stelle.
   * Wo es keine Strecke gibt (am Bahnhof wartend, Umleitung), kommt die
   * Position unverändert zurück.
   *
   * @param {boolean} [frisch] neue Daten: Fahrweg und Meldung neu lesen
   */
  glidePosition(frisch = false, now = Date.now()) {
    const entry = this.currentEntry();
    if (!entry) { this.gleiter = null; return this.mitWarteKurs(this.trainPosition(), now); }

    let g = this.gleiter;
    if (g?.entry !== entry) g = this.gleiter = { entry, rest: 0, versatz: 0, fest: null, gezeigt: null, zuletzt: 0, gelesen: 0 };
    // Mitfahren (GPS): der letzte Fix, mit dem gemessenen Tempo weitergedacht.
    // Sonst der Fahrplan, verschoben um das, was die letzte Meldung sagte.
    const zielJetzt = () => Math.max(0, Math.min(g.weg.mass.laenge, g.fest
      ? g.fest.s + g.fest.v * Math.max(0, Math.min(TUNNEL_MS, now - g.fest.at)) / 1000
      : soWeit(g.weg, now) + g.versatz));
    let vorher = null;
    if (frisch || now - g.gelesen >= 1000) {
      if (g.weg && g.gezeigt != null) vorher = zielJetzt();
      g.gelesen = now;
      if (frisch || !g.weg) g.weg = this.fahrwegVon(entry);
      g.roh = this.trainPosition();
      g.neu = true;
    }
    const { weg, roh } = g;
    if (!weg || !roh) return roh;
    // Die Richtung für den Pfeil auf der Karte - wie weit davor und dahinter
    // gemessen wird, weiß erst sie (Zoom).
    const mitKurs = (pos, s) => ({ ...pos, kurs: (m) => kursBei(weg.mass, s, m) });
    if (weg.marken.length < 2 || roh.waiting) return mitKurs(roh, stelleAuf(weg.mass, [roh.lat, roh.lon]).s);

    if (g.neu) {
      g.neu = false;
      const alt = g.fest;
      g.versatz = 0;
      g.fest = null;
      g.neben = false;
      if (roh.at) {
        const plan = soWeit(weg, roh.at);
        const auf = stelleAuf(weg.mass, [roh.lat, roh.lon], { soll: roh.own && alt ? alt.s : plan });
        if (auf.ab > NEBEN_STRECKE_M) g.neben = true;
        else if (roh.own) {
          // Manche Geräte melden kein Tempo - dann aus den letzten zwei Fixes.
          let v = roh.v ?? alt?.v ?? 0;
          if (roh.v == null && alt && roh.at > alt.at) v = (auf.s - alt.s) / ((roh.at - alt.at) / 1000);
          g.fest = { s: auf.s, at: roh.at, v: v > 1 && v < 110 ? v : 0 };
        }
        else {
          // Eine Meldung der Live-Ebene kann schon MELDUNG_ALT_MS alt sein
          // (Zwischenspeicher des Servers). Was der Zug in der Zeit fährt,
          // ist keine Abweichung - sonst führe der Punkt im Stop-and-go.
          const luft = roh.grob ? plan - soWeit(weg, roh.at - MELDUNG_ALT_MS) + 200 : 0;
          const d = auf.s - plan;
          g.versatz = Math.sign(d) * Math.max(0, Math.abs(d) - luft);
        }
      }
    }
    if (g.neben) { g.gezeigt = null; return mitKurs(roh, stelleAuf(weg.mass, [roh.lat, roh.lon], { soll: soWeit(weg, now) }).s); }

    const ziel = zielJetzt();
    const pause = now - g.zuletzt;
    let s = ziel;
    // Nach einer Pause (Tab im Hintergrund) gleich an die richtige Stelle.
    if (g.gezeigt != null && pause < 3000) {
      // Neues Ziel: der Punkt bleibt, wo er ist, und holt den Rest auf.
      if (vorher != null) g.rest += vorher - ziel;
      g.rest *= Math.exp(-pause / (roh.own ? AUSGLEICH_GPS_MS : AUSGLEICH_MS));
      s = ziel + g.rest;
      // Kein Zug rollt zurück, weil eine Meldung etwas hinterherhinkt - er
      // wartet, bis die Rechnung ihn einholt. Nur große Fehler laufen zurück.
      if (!roh.own && s < g.gezeigt && g.gezeigt - ziel < 1500) {
        s = g.gezeigt;
        g.rest = s - ziel;
      }
    } else {
      g.rest = 0;
    }
    g.gezeigt = s;
    g.zuletzt = now;
    const [lat, lon] = ortBei(weg.mass, s);
    return mitKurs({ ...roh, lat, lon, gleitet: true }, s);
  },

  /**
   * Am Bahnhof wartend zeigt der Pfeil dorthin, wo es weitergeht - am Ziel
   * so, wie der Zug angekommen ist.
   */
  mitWarteKurs(pos, now = Date.now()) {
    if (!pos) return pos;
    const naechster = this.legs.find((e) => Date.parse(e.leg.departureReal || e.leg.departure || '') > now);
    const line = (naechster || this.legs[this.legs.length - 1])?.leg.geometry;
    if (!(line?.length > 1)) return pos;
    if (this.warteMass?.line !== line) this.warteMass = messen(line);
    const mass = this.warteMass;
    return { ...pos, kurs: (m) => kursBei(mass, naechster ? 0 : mass.laenge, m) };
  },

  /** Den Punkt bewegen, solange eine Karte mit ihm zu sehen ist. */
  startGlide() {
    if (this.gleitTakt) return;
    const ruhig = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const weiter = (ms) => {
      const einmal = () => {
        cancelAnimationFrame(this.gleitTakt?.raf);
        clearTimeout(this.gleitTakt?.timer);
        if (this.gleitTakt) schritt();
      };
      // Mit Zeitgeber als Rückfall - siehe RouteMap.renderSoon().
      this.gleitTakt = { raf: ms ? 0 : requestAnimationFrame(einmal), timer: setTimeout(einmal, ms || 1000) };
    };
    let listeUm = 0;
    const schritt = () => {
      // Der Punkt in der Halteliste kriecht nur - einmal je Sekunde genügt.
      if (this.journey && !document.hidden && !this.panel.hidden && Date.now() - listeUm >= 1000) {
        listeUm = Date.now();
        this.setzeListenZug();
      }
      const karten = [];
      if (this.map?.active && this.map.tracked) karten.push(this.map);
      if (this.deskMap?.tracked && this.deskBox?.isConnected && !this.panel.hidden
        && !this.panel.classList.contains('is-elsewhere')) karten.push(this.deskMap);
      if (!this.journey || document.hidden || karten.length === 0) { weiter(500); return; }
      // Losgefahren, umgestiegen, angekommen: die Karte braucht den neuen Zug.
      if (this.currentEntry() !== this.aufKarte) this.pushToMap();
      const pos = this.glidePosition();
      if (pos) for (const k of karten) k.moveTracked(pos, () => this.fahrtStand());
      if (pos?.own && this.map?.active) this.map.follow(pos);
      weiter(ruhig ? 1000 : 0);
    };
    weiter(0);
  },

  stopGlide() {
    cancelAnimationFrame(this.gleitTakt?.raf);
    clearTimeout(this.gleitTakt?.timer);
    this.gleitTakt = null;
    this.gleiter = null;
  },
};
