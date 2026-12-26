/**
 * Das Netz der Hauptstrecken als dünne Linien unter allem anderen - wie auf
 * den Bildschirmen im ICE. So sieht man, wo die eigene Strecke im Netz liegt;
 * die eigene bleibt kräftig darüber.
 *
 * Die Linien stehen in assets/data/hauptstrecken.json, gebaut von
 * bin/build_main_lines.py aus OpenStreetMap. Geladen einmal, mit der ersten
 * sichtbaren Karte. Fehlt die Datei, fehlt nur das Netz.
 */
import { NS, TILE_SIZE, latToY, lonToX } from './util.js';

/** Näher heran zeigt die Karte selbst jedes Gleis; dann laufen die Linien aus. */
const VOLL_BIS = 11;
const WEG_AB = 12.5;
/**
 * Punkte, die dichter beieinander liegen, sieht niemand auseinander. Weit
 * herausgezoomt gröber: da ist das ganze Netz im Bild, und das Handy zeichnet mit.
 */
const punktPx = (zoom) => (zoom < 8 ? 3.2 : 1.6);

/** @type {?Array<{x: Float64Array, y: Float64Array, box: number[]}>} Web-Mercator, 0 bis 1 */
let netz = null;
let laedt = null;

/** Kodierte Linie (vier Nachkommastellen) -> Punkte im Einheitsquadrat, mit Umriss. */
export function dekodiere(text) {
  const xs = [];
  const ys = [];
  const v = [0, 0];
  for (let i = 0; i < text.length;) {
    for (const k of [0, 1]) {
      let [n, s, b] = [0, 0, 32];
      while (b >= 32) { b = text.charCodeAt(i++) - 63; n |= (b & 31) << s; s += 5; }
      v[k] += n & 1 ? ~(n >> 1) : n >> 1;
    }
    const sin = Math.sin((v[0] / 1e4) * (Math.PI / 180));
    xs.push((v[1] / 1e4 + 180) / 360);
    ys.push(0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI));
  }
  return { x: Float64Array.from(xs), y: Float64Array.from(ys), box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
}

function lade() {
  laedt ??= fetch(new URL('../../data/hauptstrecken.json', import.meta.url))
    .then((r) => (r.ok ? r.json() : { n: [] }))
    .then((d) => { netz = d.n.map(dekodiere); })
    // Kein Netz: beim nächsten Öffnen der Karte noch einmal.
    .catch(() => { laedt = null; });
  return laedt;
}

/** Der Pfad aller Linien im Ausschnitt; `welt` = Breite der Welt in Pixeln, x0/y0 = linke obere Ecke. */
export function netzPfad(linien, welt, x0, y0, w, h, abstand = 1.6, rand = 60) {
  const [l, o, r, u] = [(x0 - rand) / welt, (y0 - rand) / welt, (x0 + w + rand) / welt, (y0 + h + rand) / welt];
  let d = '';
  for (const { x, y, box } of linien) {
    if (box[2] < l || box[0] > r || box[3] < o || box[1] > u) continue;
    let [ax, ay, offen] = [0, 0, false];
    const n = x.length;
    for (let i = 0; i < n; i++) {
      // Ein Stück zählt, wenn sein Rechteck den Ausschnitt berührt.
      const j = i + 1 < n ? i + 1 : i - 1;
      const k = i > 0 ? i - 1 : i;
      if (Math.max(x[i], x[j], x[k]) < l || Math.min(x[i], x[j], x[k]) > r || Math.max(y[i], y[j], y[k]) < o || Math.min(y[i], y[j], y[k]) > u) {
        offen = false;
        continue;
      }
      const px = x[i] * welt - x0;
      const py = y[i] * welt - y0;
      if (offen && i < n - 1 && Math.abs(px - ax) + Math.abs(py - ay) < abstand) continue;
      d += `${offen ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`;
      [ax, ay, offen] = [px, py, true];
    }
  }
  return d;
}

/** Methoden von RouteMap (siehe routeMap.js). */
export const netzMethods = {
  /** Zeichnet das Netz als unterste Ebene; lädt es beim ersten Mal nach. */
  renderNetz(svg, w, h) {
    if (this.mode !== 'routes' || this.zoom >= WEG_AB) return;
    if (!netz) {
      lade()?.then(() => { if (netz && this.built && this.active) this.renderSoon(); });
      return;
    }
    const d = netzPfad(netz, TILE_SIZE * 2 ** this.zoom,
      lonToX(this.center.lon, this.zoom) - w / 2, latToY(this.center.lat, this.zoom) - h / 2, w, h, punktPx(this.zoom));
    if (!d) return;
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    // Neben anderen, ebenfalls grauen Verbindungen nur ganz leise.
    p.setAttribute('class', 'map__netz' + (this.ranked.length > 1 ? ' is-leise' : ''));
    if (this.zoom > VOLL_BIS) p.style.opacity = String(1 - (this.zoom - VOLL_BIS) / (WEG_AB - VOLL_BIS));
    svg.append(p);
  },
};
export const netzStatics = {};
