/**
 * RouteMap: Live-Züge und die verfolgte Fahrt.
 *
 * Teil von map.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { NS, TRACKED_JID, metresBetween, sameTrain, snapToLine, splitAtTrain, trackedStops, trainLabel } from './util.js';
import { placeLabels } from './routeMap.js';

/** Methoden von RouteMap (siehe routeMap.js). */
export const liveLayerMethods = {

  setLiveTrains(trains) {
    this.liveTrains = trains || [];
    if (this.built) this.render();
  },

  /**
   * Die gerade verfolgte Verbindung auf der Karte hervorheben.
   *
   * Sie wird zusätzlich zu den Suchergebnissen gezeichnet und liegt darüber:
   * wer im Zug sitzt, will seine Route sehen, auch wenn die Liste inzwischen
   * eine ganz andere Suche zeigt. `position` ist die aktuelle Zugposition,
   * soweit bekannt — sonst null.
   *
   * @param {?object} route {journey, geometry: [[lat,lon][]], from, to, label, position,
   *   fahrt: {teil, anteil}} - fahrt siehe splitAtTrain()
   */
  setTrackedRoute(route) {
    this.tracked = route || null;
    if (this.built) this.render();
  },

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
    // Die gesuchte Verbindung bekommt daneben einen anderen Rotton (CSS).
    svg.classList.toggle('has-tracked', Boolean(t));
    if (!t) return;

    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'map__tracked');
    if (t.label) {
      const title = document.createElementNS(NS, 'title');
      title.textContent = 'Verfolgt: ' + t.label;
      g.append(title);
    }

    const zeichne = (parts, cls) => {
      for (const part of parts || []) {
        if (part.length < 2) continue;
        const line = document.createElementNS(NS, 'path');
        line.setAttribute('d', part
          .map((pt, k) => `${k === 0 ? 'M' : 'L'}${toPx(pt).map((v) => v.toFixed(1)).join(' ')}`)
          .join(' '));
        line.setAttribute('class', cls);
        g.append(line);
      }
    };
    // Geteilt genau dort, wo der Punkt des Zuges gezeichnet wird: erst was
    // noch kommt (grau), darüber das Gefahrene (rot) - wie im Balken.
    const zug = this.trainsOnMap().own || t.position;
    const { gefahren, offen } = splitAtTrain(t.geometry, t.fahrt, zug?.lat != null ? [zug.lat, zug.lon] : null);
    zeichne(t.geometry, 'map__tracked-casing');
    zeichne(offen, 'map__tracked-line is-open');
    zeichne(gefahren, 'map__tracked-line');

    // Start und Ziel als Ringe - die übrigen Halte zeichnet trackedStopLayer().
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
  },

  /**
   * Die Halte der verfolgten Verbindung als Punkte mit Namen. Welche, sagt
   * trackedStops(); wessen Name keinen Platz hat, behält nur den Punkt.
   *
   * Gibt die fertige Ebene zurück, statt sie einzuhängen: ihre Namen haben
   * Vorrang und müssen vor denen der Suchergebnisse platziert werden,
   * gezeichnet wird sie aber darüber.
   *
   * @param {Array} belegt  vergebene Flächen, wird ergänzt (placeLabels)
   * @returns {?SVGGElement}
   */
  trackedStopLayer(w, h, toPx, belegt) {
    const t = this.tracked;
    if (!t?.journey) return null;
    const halte = trackedStops(t.journey, this.zoom);
    if (halte.length === 0) return null;

    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'map__tracked');
    for (const s of halte) {
      // Start und Ziel haben schon ihre Ringe (renderTracked).
      if (s.rank === 0) continue;
      const [x, y] = toPx([s.lat, s.lon]);
      if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', x.toFixed(1));
      c.setAttribute('cy', y.toFixed(1));
      c.setAttribute('r', s.major ? '4.5' : '3');
      c.setAttribute('class', 'map__tracked-stop' + (s.major ? ' is-major' : ''));
      g.append(c);
    }

    // Der eigene Zug trägt sein Schild rechts neben dem Punkt - den Platz
    // freihalten, sonst liegt der Name des Bahnhofs darunter.
    const { own } = this.trainsOnMap();
    if (own) {
      const [x, y] = toPx([own.lat, own.lon]);
      // Nicht größer als ein Halt: steht der Zug im Bahnhof, muss dessen
      // Name noch daneben passen.
      belegt.push({ x: x - 5, y: y - 5, w: 10, h: 10 },
        { x: x + 10, y: y - 15, w: trainLabel(own).length * 6.5, h: 13 });
    }
    placeLabels(g, halte, toPx, w, h, belegt);
    return g;
  },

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
  },

  /**
   * Der verfolgte Zug gehört AUF seine Linie: Gemeldete Positionen liegen oft
   * ein paar hundert Meter daneben (gerundet, aus dem Fahrplan gerechnet).
   * Wer weiter weg ist, fährt wohl eine Umleitung - der bleibt, wo er ist.
   * Am Bahnhof wartend auch: dort liegt der Punkt auf dem Ring des Halts.
   */
  aufStrecke(zug) {
    const t = this.tracked;
    if (t.position?.waiting || !(t.geometry || []).length) return zug;
    const teil = t.geometry[t.fahrt?.teil];
    const p = snapToLine([zug.lat, zug.lon], teil?.length > 1 ? [teil] : t.geometry);
    return p && metresBetween([zug.lat, zug.lon], p) < 1500 ? { ...zug, lat: p[0], lon: p[1] } : zug;
  },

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
      const own = this.aufStrecke(found);
      trains[trains.indexOf(found)] = own;
      return { trains, own, focus: focus === found ? own : focus };
    }

    const own = this.aufStrecke({
      ...(ident || {}),
      // Ohne jid ist der Punkt trotzdem antippbar - siehe TRACKED_JID.
      jid: ident?.jid || TRACKED_JID,
      lat: pos.lat,
      lon: pos.lon,
      onRoute: true,
      // Ohne ausdrückliches Gegenteil ist die Position hochgerechnet.
      estimated: pos.estimated !== false,
    });
    trains.push(own);
    return { trains, own, focus };
  },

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
  },
};

/** Statische Methoden von RouteMap. */
export const liveLayerStatics = {
};
