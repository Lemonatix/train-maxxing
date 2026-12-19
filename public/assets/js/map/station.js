/**
 * RouteMap: Bahnhofsplan mit Ebenen, Laufwegen und Treppen.
 *
 * Teil von map.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { NS, WALK_ARROW_PX, levelName, levelWords, walkText, walksOf } from './util.js';
import { RouteMap } from './routeMap.js';

/** Methoden von RouteMap (siehe routeMap.js). */
export const stationMethods = {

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },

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
  },
};

/** Statische Methoden von RouteMap. */
export const stationStatics = {

  /**
   * NUR GANZE EBENEN. OSM kennt Zwischenstufen - Rampen und Podeste auf
   * 0.2, 0.3, 0.5, 0.7 (Erfurt, Stuttgart). Als eigene Ebenen im Umschalter
   * zeigten sie fast nichts, und was darauf lag, stand auf jeder anderen
   * Ebene blass da. Jede Angabe wird auf die nächste ganze Ebene gerundet
   * (0.5 nach oben); die Grundrisse vom Server sind schon ganzzahlig.
   */
  wholeLevels(st) {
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
  },
};
