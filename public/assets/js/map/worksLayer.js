/**
 * RouteMap: Baustellen auf der Karte.
 *
 * Teil von map.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { NS } from './util.js';

/** Methoden von RouteMap (siehe routeMap.js). */
export const worksLayerMethods = {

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
  },

  /** Ebene ein-/ausschalten. */
  toggleWorks(on) {
    this.showWorks = !!on;
    if (this.built) this.render();
  },

  /** Auf einen Bauabschnitt zoomen und ihn hervorheben. */
  focusWork(w, { scroll = false } = {}) {
    // Der Verlauf, wenn er bekannt ist: er reicht oft weiter als die
    // Luftlinie zwischen den Endpunkten, und angeschnitten sähe er falsch aus.
    const pts = (w?.geometry?.length > 1 ? w.geometry : []).map((p) => [p[0], p[1]])
      .concat([w?.from, w?.to].filter((p) => p && p.lat != null && p.lon != null).map((p) => [p.lat, p.lon]));
    if (pts.length < 2) return;

    this.showWorks = true;
    this.workAktiv = w.id;
    this.hideRoutePopup();
    this.fitPoints(pts, 60);
    // Ein kurzer Abschnitt füllt sonst den ganzen Bildschirm, und man sieht nicht mehr, wo er liegt.
    this.zoom = Math.min(this.zoom, 11.5);
    this.render();
    if (scroll) this.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    this.onViewChange && this.onViewChange();
  },

  /**
   * Bauarbeiten als markierte Abschnitte.
   *
   * DURCHGEZOGEN, wo der Verlauf der Strecke bekannt ist (ÖBB liefert ihn
   * mit, für Deutschland kommt er aus dem Netz der DB).
   *
   * GEPUNKTETER BOGEN, wo nur Anfang und Ende bekannt sind (Schweiz). Ein
   * Bogen, weil eine Gerade sich wie ein Gleis quer durchs Gelände liest.
   *
   * EIN PUNKT, solange der Abschnitt im Ausschnitt nur ein paar Pixel misst:
   * zwei Ringe und ein Strich übereinander sind nur ein Fleck.
   *
   * Alles auf einem Saum in Kartenfarbe, damit es sich von Straßen und
   * Gleisen abhebt. Was noch nicht begonnen hat, ist blasser.
   */
  renderWorks(svg, w, h, toPx) {
    if (this.works.length === 0) return;
    const neu = (name, attrs) => {
      const n = document.createElementNS(NS, name);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      return n;
    };
    const saum = neu('g', { class: 'map__works-saum' });
    const g = neu('g', { class: 'map__works' });
    const treffer = neu('g', { class: 'map__works-hit' });
    const nah = this.zoom >= 9;
    const jetzt = Date.now();

    // Der ausgewählte Abschnitt zuletzt, also obenauf.
    const reihe = this.works.map((item, idx) => [item, idx])
      .sort(([a], [b]) => (a.id === this.workAktiv) - (b.id === this.workAktiv));
    for (const [item, idx] of reihe) {
      const a = item.from, b = item.to;
      if (a?.lat == null || b?.lat == null) continue;
      const verlauf = item.geometry?.length > 1 ? item.geometry : null;
      const px = (verlauf || [[a.lat, a.lon], [b.lat, b.lon]]).map(toPx);
      const xs = px.map((p) => p[0]), ys = px.map((p) => p[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      // Außerhalb des Ausschnitts nichts zeichnen.
      if (x1 < -20 || y1 < -20 || x0 > w + 20 || y0 > h + 20) continue;

      const aktiv = item.id === this.workAktiv;
      const cls = (aktiv ? ' is-aktiv' : '') + (Date.parse(item.start || '') > jetzt ? ' is-geplant' : '');
      const f = (p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
      let enden = [px[0], px[px.length - 1]];

      if (Math.hypot(x1 - x0, y1 - y0) < 12) {
        enden = [[(x0 + x1) / 2, (y0 + y1) / 2]];
        treffer.append(neu('circle', { cx: enden[0][0].toFixed(1), cy: enden[0][1].toFixed(1), r: 13, class: 'map__work-hit is-punkt', 'data-work': idx }));
      } else {
        const [p, q] = enden;
        const d = verlauf
          ? 'M' + px.map(f).join('L')
          : `M${f(p)}Q${f([(p[0] + q[0]) / 2 + (q[1] - p[1]) * 0.12, (p[1] + q[1]) / 2 - (q[0] - p[0]) * 0.12])} ${f(q)}`;
        saum.append(neu('path', { d, class: 'map__work-saum' + cls }));
        g.append(neu('path', { d, class: 'map__work-line' + (verlauf ? ' is-exact' : '') + cls }));
        treffer.append(neu('path', { d, class: 'map__work-hit', 'data-work': idx }));
        // Aus der Ferne genügt die Linie; die Enden erst, wenn Platz ist.
        if (verlauf && !nah && !aktiv) enden = [];
      }
      for (const [x, y] of enden) {
        g.append(neu('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: aktiv ? 6 : enden.length === 1 ? 5 : 4, class: 'map__work-dot' + cls }));
      }
      const title = document.createElementNS(NS, 'title');
      title.textContent = `${a.name} – ${b.name}: ${item.title}`;
      treffer.lastChild.append(title);
    }
    svg.append(saum, g, treffer);
  },

  /** Fenster zu einer angetippten Baustelle - wie bei den Routen. */
  showWorkPopup(item, x, y) {
    this.hideRoutePopup();
    this.workAktiv = item.id;
    this.render();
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
    t.textContent = `${item.from?.name || '?'} – ${item.to?.name || '?'}`.replace(/\s+/g, ' ');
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
  },
};

/** Statische Methoden von RouteMap. */
export const worksLayerStatics = {
};
