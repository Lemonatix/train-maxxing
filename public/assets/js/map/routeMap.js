/**
 * Die Klasse RouteMap: Aufbau, Zustand und Zeichnen. Weitere Methoden liegen in den Nachbardateien und werden angehängt.
 *
 * Teil von map.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { ORT_ICON } from '../icons.js';
import { FULL_RENDER_MS, NS, SETTLE_MS, TILES, latToY, levelName, lonToX, xToLon, yToLat } from './util.js';
import { gesturesMethods, gesturesStatics } from './gestures.js';
import { liveLayerMethods, liveLayerStatics } from './liveLayer.js';
import { stationMethods, stationStatics } from './station.js';
import { worksLayerMethods, worksLayerStatics } from './worksLayer.js';
import { layersMethods, layersStatics } from './layers.js';
import { locationMethods, locationStatics } from './location.js';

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
      if (label.startsWith('<svg')) b.innerHTML = label;
      else b.textContent = label;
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
      controls.append(btn(ORT_ICON, 'Meinen Standort zeigen', (b) => this.locate(b), 'map__btn--locate'));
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

  size() {
    return {
      w: this.viewport?.clientWidth || this.el.clientWidth || 800,
      h: this.viewport?.clientHeight || 380,
    };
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

  /** Zeigt kurz einen Text unter der Karte an; bei err=true rötlich. */
  setHint(text, err = false) {
    if (!this.hint) return;
    this.hint.textContent = text;
    this.hint.classList.toggle('is-error', !!err);
    clearTimeout(this._hintTimer);
    this._hintTimer = setTimeout(() => this.updateHint(), 4000);
  }
}

// Die Methoden aus den Nachbardateien gehören zu RouteMap - angehängt wie
// Klassenmethoden (nicht aufzählbar).
for (const [ziel, teile] of [[RouteMap.prototype, [gesturesMethods, liveLayerMethods, stationMethods, worksLayerMethods, layersMethods, locationMethods]], [RouteMap, [gesturesStatics, liveLayerStatics, stationStatics, worksLayerStatics, layersStatics, locationStatics]]]) {
  for (const teil of teile) {
    for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(teil))) {
      Object.defineProperty(ziel, name, { ...d, enumerable: false });
    }
  }
}

// ---------------------------------------------------------------------------
// Beschriftungen ohne Überlappung
// ---------------------------------------------------------------------------

export const CHAR_W = 5.6;
export const LABEL_H = 12;

export function overlaps(a, b, pad = 2) {
  return !(a.x + a.w + pad < b.x || b.x + b.w + pad < a.x ||
           a.y + a.h + pad < b.y || b.y + b.h + pad < a.y);
}

/**
 * Platziert Haltestellennamen kollisionsfrei. Für jeden Halt werden mehrere
 * Positionen probiert; passt keine, bleibt der Name weg — ein fehlender Name
 * ist besser als zwei übereinandergedruckte. Start und Ziel haben Vorrang,
 * danach entscheidet `rank`, wo es einen gibt.
 *
 * `placed` sind schon belegte Flächen; die neuen kommen dazu. So weichen
 * auch zwei Ebenen (verfolgte Fahrt und Suchergebnis) einander aus.
 */
export function placeLabels(svg, stops, toPx, W, H, placed = []) {

  for (const s of stops) {
    const [x, y] = toPx([s.lat, s.lon]);
    placed.push({ x: x - 5, y: y - 5, w: 10, h: 10 });
  }

  const order = [...stops.keys()].sort((a, b) => {
    const rank = (i) => stops[i].rank ?? (stops[i].major ? 0 : 1);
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
