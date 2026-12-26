/**
 * RouteMap: Kacheln, Routen-Overlay und das Fenster zu einer Route.
 *
 * Teil von map.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { NS, TILES, TILE_SIZE, geometryOf, stopsOf, trainLabel } from './util.js';
import { placeLabels } from './routeMap.js';

/** Methoden von RouteMap (siehe routeMap.js). */
export const layersMethods = {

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
  },

  hideRoutePopup() {
    this.routePopup?.remove();
    this.routePopup = null;
  },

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
  },

  renderOverlay(w, h, toPx) {
    const svg = this.svg;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.replaceChildren();

    // Im Bahnhof gibt es weder Routen noch Züge — nur Bahnsteige und den Weg.
    if (this.mode === 'station') {
      this.renderStation(svg, w, h, toPx);
      return;
    }

    // Ganz unten das Netz der Hauptstrecken, blass - siehe netz.js.
    this.renderNetz(svg, w, h);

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
    // Die Namen der verfolgten Fahrt suchen sich zuerst ihren Platz, auch
    // wenn sie erst weiter unten gezeichnet werden. Ist sie zugleich die
    // gewählte Verbindung, stehen ihre Halte nur einmal da.
    const belegt = [];
    const verfolgt = this.trackedStopLayer(w, h, toPx, belegt);
    const active = this.ranked[this.activeIdx];
    const dieselbe = active && this.tracked?.journey
      && (active.journey === this.tracked.journey
        || (active.journey.id != null && active.journey.id === this.tracked.journey.id));
    if (active) this.renderWalks(svg, active.journey, toPx);
    if (active && !dieselbe) {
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
      placeLabels(svg, labelled, toPx, w, h, belegt);
    }

    // Bauarbeiten ganz unten: sie sind Hintergrundinformation und dürfen
    // Routen und Züge nicht verdecken.
    if (this.showWorks) this.renderWorks(svg, w, h, toPx);

    // Die verfolgte Route zuletzt vor den Zügen: sie soll über den
    // Suchergebnissen liegen, aber unter den Positionsmarkern.
    this.renderTracked(svg, toPx);
    if (verfolgt) svg.append(verfolgt);
    this.renderLiveTrains(svg, w, h, toPx);
    this.renderUserLocation(svg, w, h, toPx);
  },
};

/** Statische Methoden von RouteMap. */
export const layersStatics = {
};
