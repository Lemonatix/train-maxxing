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
  },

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
  },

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
  },
};

/** Statische Methoden von RouteMap. */
export const worksLayerStatics = {
};
