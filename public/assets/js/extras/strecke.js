/**
 * Rechnen entlang der Strecke: was wann links oder rechts liegt, Tunnel,
 * Höhen, und welcher Zug einem entgegenkommt.
 *
 * Reine Funktionen auf den Fahrwegen von live/glide.js (Meter und Zeiten) -
 * ohne Netz und ohne Oberfläche, geprüft in bin/test_units.mjs.
 */
import { metresBetween } from '../map/util.js';
import { kursBei, messen, ortBei, soWeit, stelleAuf } from '../live/glide.js';

/** Linie in der Schreibweise von HAFAS und Google, für die Adresse der Abfrage. */
export function kodiere(pts) {
  let out = '';
  let vor = [0, 0];
  const zahl = (v) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (n >= 32) { s += String.fromCharCode((32 | (n & 31)) + 63); n >>= 5; }
    return s + String.fromCharCode(n + 63);
  };
  for (const p of pts) {
    const jetzt = [Math.round(p[0] * 1e5), Math.round(p[1] * 1e5)];
    out += zahl(jetzt[0] - vor[0]) + zahl(jetzt[1] - vor[1]);
    vor = jetzt;
  }
  return out;
}

/** Eine Linie auf höchstens `max` Punkte ausdünnen, die Form bleibt (Douglas-Peucker). */
export function duenner(line, max = 200) {
  if (line.length <= max) return line;
  const kx = Math.cos((line[0][0] * Math.PI) / 180);
  const abstand = (p, a, b) => {
    const [ax, ay, bx, by] = [(a[1] - p[1]) * kx, a[0] - p[0], (b[1] - a[1]) * kx, b[0] - a[0]];
    const l2 = bx * bx + by * by;
    const f = l2 ? Math.max(0, Math.min(1, -(ax * bx + ay * by) / l2)) : 0;
    return Math.hypot(ax + bx * f, ay + by * f);
  };
  // Je Punkt, ab welcher Genauigkeit er gebraucht wird - dann genügt ein Durchgang.
  const wert = new Array(line.length).fill(0);
  wert[0] = wert[line.length - 1] = Infinity;
  const stapel = [[0, line.length - 1, Infinity]];
  while (stapel.length) {
    const [a, b, deckel] = stapel.pop();
    let best = -1;
    let d = -1;
    for (let i = a + 1; i < b; i++) {
      const x = abstand(line[i], line[a], line[b]);
      if (x > d) { d = x; best = i; }
    }
    if (best < 0) continue;
    wert[best] = Math.min(d, deckel);
    stapel.push([a, best, wert[best]], [best, b, wert[best]]);
  }
  const grenze = [...wert].sort((x, y) => y - x)[max - 1];
  const out = line.filter((_, i) => wert[i] > grenze || wert[i] === Infinity);
  return out.length > 1 ? out : [line[0], line[line.length - 1]];
}

/** Wann ist der Zug bei Meter `s`? Gegenstück zu soWeit(); null außerhalb. */
export function zeitBei({ marken }, s) {
  for (let i = 1; i < marken.length; i++) {
    const a = marken[i - 1];
    const b = marken[i];
    if (s <= b.s && s >= a.s) return b.s > a.s ? a.t + (b.t - a.t) * ((s - a.s) / (b.s - a.s)) : a.t;
  }
  return null;
}

/** Tempo nach Fahrplan zur Zeit `t`, in m/s. */
export const tempoLautPlan = (weg, t) => Math.max(0, (soWeit(weg, t + 15_000) - soWeit(weg, t - 15_000)) / 30);

/** Liegt `pt` in Fahrtrichtung links oder rechts? */
export function seiteVon(mass, s, pt) {
  const kurs = kursBei(mass, s, 250);
  if (kurs == null) return null;
  const hier = ortBei(mass, s);
  const dx = (pt[1] - hier[1]) * Math.cos((hier[0] * Math.PI) / 180);
  const dy = pt[0] - hier[0];
  const peilung = (Math.atan2(dx, dy) * 180) / Math.PI;
  return ((peilung - kurs + 540) % 360) - 180 < 0 ? 'links' : 'rechts';
}

/**
 * Die Tunnel aus OpenStreetMap auf die eigene Strecke legen.
 *
 * In der Nähe liegen auch fremde: die Gegenröhre, die S-Bahn unter der
 * Stadt. Es zählt, was an BEIDEN Enden auf der Linie liegt und dazwischen
 * so lang ist, wie der Tunnel sein soll. Kurze Stücke müssen dichter dran
 * sein: die S-Bahn-Röhre neben dem Hauptbahnhof liegt 50 bis 130 m daneben,
 * die eigenen Tunnel höchstens 25 m. Stücke, die sich berühren oder decken
 * (zwei Röhren, zerschnittene Tunnel), werden eins.
 *
 * @returns {Array<{von: number, bis: number, name: string}>} in Metern
 */
export function tunnelAuf(mass, tunnel) {
  const stuecke = [];
  for (const t of tunnel || []) {
    const nah = t.len < 1000 ? 45 : 180;
    const a = stelleAuf(mass, t.a);
    if (a.ab > nah) continue;
    const b = stelleAuf(mass, t.b, { soll: a.s });
    if (b.ab > nah) continue;
    const [von, bis] = a.s < b.s ? [a.s, b.s] : [b.s, a.s];
    if (Math.abs(bis - von - t.len) > Math.max(120, t.len * 0.25)) continue;
    // Der Bezirk der Strecke ist kein Tunnelname.
    const name = /strecke/i.test(t.name) ? '' : t.name;
    stuecke.push({ von, bis, name });
  }
  stuecke.sort((x, y) => x.von - y.von);
  const out = [];
  for (const t of stuecke) {
    const v = out[out.length - 1];
    if (v && t.von <= v.bis + 60) {
      v.bis = Math.max(v.bis, t.bis);
      v.name ||= t.name;
    } else out.push({ ...t });
  }
  return out.filter((t) => t.bis - t.von >= 150);
}

/** Höhe nach `s` Metern aus Werten in gleichen Abständen. */
export function hoeheBei(hoehen, laenge, s) {
  if (!hoehen?.length) return null;
  const i = Math.max(0, Math.min(1, s / laenge)) * (hoehen.length - 1);
  const a = Math.floor(i);
  const b = Math.min(hoehen.length - 1, a + 1);
  return hoehen[a] + (hoehen[b] - hoehen[a]) * (i - a);
}

/**
 * Aus der Höhe des Geländes die des Gleises schätzen.
 *
 * Das Höhenmodell kennt nur die Oberfläche: im Tunnel den Berg darüber, auf
 * der Brücke das Tal darunter. Werte im Tunnel und dicht davor gelten
 * deshalb nicht, dort läuft das Gleis gerade von einer Seite zur anderen.
 * Einzelne Ausreißer fallen weg, der Rest wird leicht geglättet - Züge
 * fahren keine Zacken.
 */
export function gleisHoehen(hoehen, laenge, tunnel = []) {
  const n = hoehen?.length || 0;
  if (n < 3) return hoehen || [];
  const frei = hoehen.map((_, i) => {
    const s = (i / (n - 1)) * laenge;
    return !tunnel.some((t) => s > t.von - 250 && s < t.bis + 250);
  });
  if (!frei.includes(true)) return hoehen;
  let h = hoehen.map((v, i) => {
    if (frei[i]) return v;
    const a = frei.lastIndexOf(true, i);
    const b = frei.indexOf(true, i);
    if (a < 0 || b < 0) return hoehen[a < 0 ? b : a];
    return hoehen[a] + ((hoehen[b] - hoehen[a]) * (i - a)) / (b - a);
  });
  const nachbarn = (i) => [h[Math.max(0, i - 1)], h[i], h[Math.min(n - 1, i + 1)]];
  h = h.map((_, i) => nachbarn(i).sort((x, y) => x - y)[1]);
  return h.map((_, i) => { const [a, b, c] = nachbarn(i); return (a + 2 * b + c) / 4; });
}

/**
 * Welche Tunnel im Höhenprofil zu sehen sind: mit weniger als `kurz` Metern
 * wären sie nur ein Strich, und was dichter als `kurz / 2` liegt, wird eins.
 */
export function tunnelImProfil(tunnel, kurz) {
  const out = [];
  for (const t of tunnel) {
    const v = out[out.length - 1];
    if (v && t.von - v.bis < kurz / 2) v.bis = t.bis;
    else out.push({ von: t.von, bis: t.bis });
  }
  return out.filter((t) => t.bis - t.von >= kurz);
}

/** Felder von einem Grad zwischen zwei Stellen der Strecke, für action=sehenswert. */
export function felder(mass, von, bis, max = 8) {
  const out = new Set();
  for (let s = Math.max(0, von); ; s = Math.min(bis, s + 4000)) {
    const [lat, lon] = ortBei(mass, s);
    // Auch das Nachbarfeld, wenn die Strecke dicht an seinem Rand liegt.
    for (const [dy, dx] of [[0, 0], [0.12, 0], [-0.12, 0], [0, 0.17], [0, -0.17]]) {
      out.add(`${Math.floor(lat + dy)},${Math.floor(lon + dx)}`);
    }
    if (s >= bis || s >= mass.laenge) break;
  }
  return [...out].slice(0, max);
}

/**
 * Was unterwegs zu sehen ist, der Reihe nach.
 *
 * @param {object} weg      Fahrweg aus live/glide.js
 * @param {Array}  orte     aus action=sehenswert
 * @param {Array}  tunnel   aus tunnelAuf() - dort sieht man nichts
 * @returns {Array<{name, kind, text, s, ab, seite, t}>}
 */
export function sehenswertes(weg, orte, tunnel = []) {
  const { mass } = weg;
  const out = [];
  const da = new Set();
  for (const o of orte || []) {
    if (da.has(o.id)) continue;
    da.add(o.id);
    const { s, ab } = stelleAuf(mass, [o.lat, o.lon]);
    // Eine Bahnbrücke auf der eigenen Strecke: man fährt darüber, sie hat
    // keine Seite. Tunnel zählen dann nicht - die Filstalbrücke liegt mit
    // 485 m zwischen zweien, so genau ist die Linie nicht.
    // `over` nennt der Server nur bei Eisenbahnbrücken: so nah ist es die eigene.
    const drauf = ab < (o.over || 0) * 1000;
    if (ab > o.reach * 1000 || (ab < 40 && !drauf)) continue;
    if (!drauf && tunnel.some((t) => s > t.von && s < t.bis)) continue;
    // Vor dem Start oder hinter dem Ziel: man fährt nie daran vorbei.
    if ((s <= 1 || s >= mass.laenge - 1) && ab > 2500) continue;
    const t = zeitBei(weg, s);
    const seite = drauf ? 'mitte' : seiteVon(mass, s, [o.lat, o.lon]);
    if (t == null || !seite) continue;
    // Berühmt und nah gewinnt, wo sich in einer Stadt alles drängt.
    out.push({ name: o.name, kind: o.kind, text: o.text, s, ab, seite, t, wert: (drauf ? Math.max(12, o.rank) : o.rank) / (1 + ab / 3000) });
  }
  // Höchstens drei auf vier Kilometern, sonst besteht München nur aus Kirchen.
  const wahl = [];
  for (const o of out.sort((x, y) => y.wert - x.wert)) {
    // Zwei Brücken nebeneinander mit demselben Namen: die nähere genügt.
    if (o.seite === 'mitte' && wahl.some((w) => w.name === o.name && Math.abs(w.s - o.s) < 1500)) continue;
    if (wahl.filter((w) => Math.abs(w.s - o.s) < 4000).length < 3) wahl.push(o);
  }
  return wahl.sort((x, y) => x.s - y.s);
}

/**
 * WELCHE ZÜGE KOMMEN ENTGEGEN?
 *
 * Von jedem Zug der Umgebung sind die Halte mit Zeiten bekannt. Liegen zwei
 * aufeinanderfolgende auf der eigenen Strecke, und der spätere näher am
 * eigenen Start, fährt er einem entgegen. Aus beiden Fahrplänen folgt der
 * Treffpunkt: wo beide zur selben Zeit dieselben Meter haben.
 *
 * Eine Näherung: zwischen zwei Halten gilt gleichmäßiges Tempo.
 *
 * @param {object} weg     eigener Fahrweg
 * @param {{stations: Array, trains: Array}} daten  aus action=begegnungen
 * @returns {Array<{zug, t, s, tempo}>} nach Zeit sortiert, ab `now`
 */
export function begegnungen(weg, daten, now = Date.now(), bis = now + 45 * 60_000) {
  const { mass } = weg;
  const stellen = (daten?.stations || []).map(([, lat, lon]) => {
    const w = stelleAuf(mass, [lat, lon]);
    return w.ab < 700 ? w.s : null;
  });
  const out = [];
  for (const zug of daten?.trains || []) {
    for (let i = 1; i < zug.stops.length; i++) {
      const [a, , ab] = zug.stops[i - 1];
      const [b, an] = zug.stops[i];
      const [sa, sb] = [stellen[a], stellen[b]];
      if (sa == null || sb == null || sa - sb < 1000 || !(an > ab)) continue;
      const [t0, t1] = [ab * 1000, an * 1000];
      const v = (sa - sb) / ((t1 - t0) / 1000);
      // Schneller als jeder Zug: er nimmt eine andere, kürzere Strecke.
      if (v > 85 || t1 < now || t0 > bis) continue;
      const luecke = (t) => soWeit(weg, t) - (sa - (v * (t - t0)) / 1000);
      let [x, y] = [Math.max(t0, weg.marken[0]?.t ?? t0), Math.min(t1, weg.marken[weg.marken.length - 1]?.t ?? t1)];
      if (!(y > x) || luecke(x) > 0 || luecke(y) < 0) continue;
      while (y - x > 500) {
        const m = (x + y) / 2;
        if (luecke(m) < 0) x = m; else y = m;
      }
      if (y < now || y > bis) break;
      const eigen = tempoLautPlan(weg, y);
      // Im Bahnhof stehend ist es keine Begegnung, sondern ein Nachbargleis.
      if (eigen > 3) out.push({ zug, t: y, s: soWeit(weg, y), tempo: eigen + v });
      break;
    }
  }
  // DERSELBE ZUG MEHRFACH: Die ÖBB führt manche Züge je Zugteil einzeln, die
  // S3 nach Karlsruhe stand dreimal um 18:31 da. Zwei Züge derselben Linie
  // zum selben Ziel im Abstand von weniger als 90 Sekunden gibt es nicht.
  const einmal = [];
  for (const x of out.sort((p, q) => p.t - q.t)) {
    if (!einmal.some((y) => x.t - y.t < 90_000 && zugKennung(x.zug) === zugKennung(y.zug))) einmal.push(x);
  }
  return einmal;
}

/** Linie (sonst Name) und Ziel - die Zugnummer unterscheidet nur die Zugteile. */
const zugKennung = (z) => `${z.line || z.name || ''}|${z.direction || ''}`;

/**
 * Auf welcher Seite kommt der Gegenzug? In Deutschland und Österreich fahren
 * Züge rechts, in der Schweiz, Frankreich, Belgien, Italien und
 * Großbritannien links. Das Land steht in der Bahnhofsnummer.
 */
export function gegenzugSeite(halt) {
  const land = String(halt?.id || '').replace(/^0+/, '').slice(0, 2);
  if (['85', '87', '88', '83', '70'].includes(land)) return 'rechts';
  return ['80', '81', '84', '86'].includes(land) ? 'links' : null;
}

/** Umgebung der Strecke zwischen zwei Stellen: [süd, west, nord, ost] mit Rand. */
export function ausschnitt(mass, von, bis, rand = 0.08) {
  let [s, w, n, o] = [90, 180, -90, -180];
  for (let i = 0; i <= 24; i++) {
    const [lat, lon] = ortBei(mass, von + ((bis - von) * i) / 24);
    s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lon); o = Math.max(o, lon);
  }
  return [s - rand, w - rand, n + rand, o + rand];
}

export { messen, metresBetween, ortBei, soWeit, stelleAuf };
