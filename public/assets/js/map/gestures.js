/**
 * RouteMap: Verschieben, Zoomen und Ausschnitt.
 *
 * Teil von map.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { MIN_STATION_SPAN_M, STATION_MAX_ZOOM, TILES, latToY, lonToX, pointsOf, xToLon, yToLat } from './util.js';

/** Methoden von RouteMap (siehe routeMap.js). */
export const gesturesMethods = {

  bindGestures() {
    const vp = this.viewport;
    let dragging = false;
    let moved = 0;
    let last = null;
    const pointers = new Map();
    let pinchDist = 0;
    // Mitte zwischen den beiden Fingern, im Kasten der Karte. Der Ort darunter
    // bleibt beim Zoomen unter den Fingern - wie bei jeder anderen Karte.
    let pinchMid = null;
    let pinchZoomed = false;
    const mitteVon = (a, b) => {
      const r = vp.getBoundingClientRect();
      return { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
    };
    // Das beim Drücken getroffene Element merken. Nötig, weil
    // setPointerCapture das Ziel späterer Events auf den Viewport umbiegt -
    // beim Klick wäre e.target dann der Viewport und nicht die Route.
    let downTarget = null;

    vp.addEventListener('pointerdown', (e) => {
      // Bedienelemente nicht abfangen: sonst schnappt sich der Viewport per
      // setPointerCapture den Pointer und der Klick erreicht den Knopf nie.
      if (e.target.closest?.('.map__controls, .map__attr')) return;

      // Der erste Finger einer neuen Berührung (bzw. jede Maus) beginnt
      // frisch. Ging vorher ein pointerup verloren - der angetippte Zug wurde
      // beim Nachladen neu gezeichnet und aus dem DOM genommen, oder der
      // Finger verließ die Karte -, bliebe sonst ein "Geisterfinger" in
      // der Liste: jede neue Berührung zählte als zweiter Finger, und die
      // Karte ließ sich nur noch zoomen, nicht mehr verschieben.
      if (e.isPrimary) pointers.clear();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        dragging = true;
        moved = 0;
        last = { x: e.clientX, y: e.clientY };
        downTarget = e.target;
        // Kein setPointerCapture hier: das würde den Klick auf Routen und
        // Züge verschlucken. Es wird erst gesetzt, wenn wirklich gezogen wird.
        vp.classList.add('is-dragging');
      } else if (pointers.size === 2) {
        dragging = false;
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        pinchMid = mitteVon(a, b);
      }
    });

    vp.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mitte = mitteVon(a, b);
        // STUFENLOS: der Zoom folgt dem Fingerabstand (doppelter Abstand =
        // eine Stufe), und die Karte wandert mit der Mitte zwischen den
        // Fingern. Vorher sprang sie bei je 12 px um eine halbe Stufe, und
        // immer um die Kartenmitte statt um die Finger.
        if (pinchDist > 0 && d > 0) {
          if (pinchMid) this.panBy(pinchMid.x - mitte.x, pinchMid.y - mitte.y);
          this.zoomBy(Math.log2(d / pinchDist), mitte.x, mitte.y, true);
          pinchZoomed = true;
        }
        pinchDist = d;
        pinchMid = mitte;
        return;
      }

      if (!dragging || !last) return;
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      moved += Math.abs(dx) + Math.abs(dy);

      // Erst ab einer echten Ziehbewegung den Pointer einfangen. Bis dahin
      // bleibt ein Klick ein Klick - auch wenn die Maus ein, zwei Pixel wackelt.
      if (moved > 6 && !vp.hasPointerCapture?.(e.pointerId)) {
        try { vp.setPointerCapture(e.pointerId); } catch { /* egal */ }
      }
      if (moved <= 6) return;

      last = { x: e.clientX, y: e.clientY };
      this.panBy(-dx, -dy);
    });

    const end = (e) => {
      if (!pointers.delete(e.pointerId)) return;
      if (pointers.size < 2) {
        pinchDist = 0;
        pinchMid = null;
        // Züge erst nach der Geste nachladen, nicht bei jedem Zwischenschritt.
        if (pinchZoomed) this.onViewChange && this.onViewChange();
        pinchZoomed = false;
      }
      if (pointers.size === 1) {
        // Ein Finger vom Zoomen gehoben: mit dem anderen weiter verschieben,
        // statt bis zum Loslassen festzustecken.
        const [rest] = pointers.values();
        dragging = true;
        last = { x: rest.x, y: rest.y };
        moved = Math.max(moved, 7);
      }
      if (pointers.size === 0) {
        dragging = false;
        last = null;
        vp.classList.remove('is-dragging');
        // Erst nach dem Loslassen nachladen, nicht bei jeder Mausbewegung.
        if (moved > 6) this.onViewChange && this.onViewChange();
      }
    };
    // Am Fenster statt am Viewport: endet die Berührung außerhalb der Karte
    // oder auf einem inzwischen entfernten Element, erreicht das Ereignis den
    // Viewport nie - das Fenster schon.
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);

    // Zoom auf den Mauszeiger — gedrosselt, damit Trackpads mit hoher
    // Event-Rate nicht durch die Zoomstufen rasen. Zwei Kniffe:
    //   1. deltaY sammeln und höchstens einmal pro Animationsframe anwenden.
    //   2. Schrittweite proportional zur Rolle, gedeckelt auf ±0.4 pro Frame.
    // Ergebnis: Mausrad-Ticks fühlen sich träger an, Trackpad-Wischer laufen
    // in einer flüssigen Bewegung statt in Sprüngen.
    let wheelAccum = 0;
    let wheelPos = null;
    let wheelRaf = 0;
    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.stopZoomSmooth();
      // deltaMode LINE (Firefox) und PAGE liefern kleine Zahlen — hochskalieren.
      const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      wheelAccum += e.deltaY * factor;
      const r = vp.getBoundingClientRect();
      wheelPos = { x: e.clientX - r.left, y: e.clientY - r.top };

      if (wheelRaf) return;
      wheelRaf = requestAnimationFrame(() => {
        wheelRaf = 0;
        if (Math.abs(wheelAccum) < 1) { wheelAccum = 0; return; }
        // 240 = "Ein voller Maus-Klick" (≈ deltaY 120 * 2) ergibt +0.5 Zoom.
        const raw = -wheelAccum / 240;
        const step = Math.max(-0.4, Math.min(0.4, raw));
        wheelAccum = 0;
        this.zoomBy(step, wheelPos?.x, wheelPos?.y);
      });
    }, { passive: false });

    // Ein Klick, der kein Ziehen war, trifft Zug oder Route.
    vp.addEventListener('click', (e) => {
      if (moved > 6) return;

      // Bevorzugt das beim Drücken getroffene Element - nach einem
      // Pointer-Capture zeigt e.target sonst auf den Viewport.
      const hit = downTarget && vp.contains(downTarget) ? downTarget : e.target;

      // Züge zuerst: sie liegen über den Linien.
      const train = hit.closest?.('.map__train');
      if (train?.dataset.jid) {
        const t = this.trainsOnMap().trains.find((x) => x.jid === train.dataset.jid);
        if (t && this.onTrainClick) {
          this.onTrainClick(t);
          return;
        }
      }

      const bau = hit.closest?.('.map__work-hit');
      if (bau && this.works[Number(bau.dataset.work)]) {
        const r = (this.viewport || this.el).getBoundingClientRect();
        this.showWorkPopup(this.works[Number(bau.dataset.work)], e.clientX - r.left, e.clientY - r.top);
        return;
      }

      const g = hit.closest?.('.map__route');
      if (g && this.onSelect) {
        const idx = Number(g.dataset.index);
        this.onSelect(idx);
        // Welche Verbindung ist das? Ein kleines Fenster an der Stelle des
        // Tipps - die Liste liegt oft weit unter der Karte.
        const r = (this.viewport || this.el).getBoundingClientRect();
        this.showRoutePopup(idx, e.clientX - r.left, e.clientY - r.top);
        return;
      }
      this.hideRoutePopup();
    });

    // Doppelklick zum Reinzoomen auf den Zeiger — klassisches Karten-UX.
    // Auf Bedienelemente nicht reagieren, sonst zoomt der Klick auf "+".
    vp.addEventListener('dblclick', (e) => {
      if (e.target.closest?.('.map__controls, .map__attr')) return;
      e.preventDefault();
      const r = vp.getBoundingClientRect();
      this.zoomSmooth(1, e.clientX - r.left, e.clientY - r.top);
    });

    // Tastaturbedienung bei fokussierter Karte.
    vp.addEventListener('keydown', (e) => {
      // Nur reagieren, wenn der Viewport selbst den Fokus hat — sonst
      // greift die Route-Tastaturlogik (Enter/Space) zusätzlich zu.
      if (e.target !== vp) return;
      const step = e.shiftKey ? 160 : 80;
      let handled = true;
      switch (e.key) {
        case '+': case '=':  this.zoomSmooth(1); break;
        case '-': case '_':  this.zoomSmooth(-1); break;
        case 'ArrowLeft':    this.panBy(-step, 0); break;
        case 'ArrowRight':   this.panBy( step, 0); break;
        case 'ArrowUp':      this.panBy(0, -step); break;
        case 'ArrowDown':    this.panBy(0,  step); break;
        case 'Home':         this.fit(); this.render(); break;
        default:             handled = false;
      }
      if (handled) {
        e.preventDefault();
        this.onViewChange && this.onViewChange();
      }
    });
  },

  panBy(dx, dy) {
    // Das Fenster hängt an der Stelle des Tipps - beim Verschieben passt es nicht mehr.
    this.hideRoutePopup();
    const { lat, lon } = this.center;
    const z = this.zoom;
    this.center = {
      lat: yToLat(latToY(lat, z) + dy, z),
      lon: xToLon(lonToX(lon, z) + dx, z),
    };
    // Beim Ziehen NICHT neu zeichnen: pointermove feuert auf schnellen
    // Mäusen und Trackpads über hundertmal pro Sekunde, und jedes render()
    // baut Kachelgitter und SVG-Overlay komplett neu auf. renderFast()
    // verschiebt nur die fertigen Ebenen.
    this.renderFast();
  },

  /**
   * Zoomen in einer kurzen Bewegung statt in einem Sprung - für Knöpfe,
   * Tasten und Doppelklick. Jeder Frame legt ein Drittel des restlichen Wegs
   * zurück; nach gut 200 ms ist die neue Stufe erreicht. Ein zweiter Druck
   * während der Bewegung verschiebt das Ziel, statt sie abzubrechen: zweimal
   * "+" schnell hintereinander ergibt zwei Stufen.
   */
  zoomSmooth(delta, px, py) {
    const ziel = (this._zoomZiel ?? this.zoom) + delta;
    this._zoomZiel = Math.max(TILES.minZoom, Math.min(this.maxZ(), ziel));
    this._zoomAnker = [px, py];
    if (this._zoomLauf) return;

    const schritt = () => {
      // Animationsframe mit Zeitgeber als Rückfall - in einem Tab im
      // Hintergrund kommt der Frame sonst nie, und der Zoom bliebe hängen.
      cancelAnimationFrame(this._zoomLauf?.raf);
      clearTimeout(this._zoomLauf?.timer);
      const rest = this._zoomZiel - this.zoom;
      const fertig = Math.abs(rest) < 0.02;
      this.zoomBy(fertig ? rest : rest / 3, ...this._zoomAnker, true);
      if (fertig) {
        this._zoomLauf = null;
        this._zoomZiel = null;
        this.onViewChange && this.onViewChange();
        return;
      }
      this._zoomLauf = { raf: requestAnimationFrame(schritt), timer: setTimeout(schritt, 50) };
    };
    this._zoomLauf = { raf: requestAnimationFrame(schritt), timer: setTimeout(schritt, 50) };
  },

  /** Eine laufende zoomSmooth()-Bewegung anhalten, wo sie gerade ist. */
  stopZoomSmooth() {
    if (!this._zoomLauf) return;
    cancelAnimationFrame(this._zoomLauf.raf);
    clearTimeout(this._zoomLauf.timer);
    this._zoomLauf = null;
    this._zoomZiel = null;
  },

  /**
   * @param {boolean} [quiet] Mitten in einer Bewegung: noch keine Züge
   *   nachladen lassen, das passiert am Ende einmal.
   */
  zoomBy(delta, px, py, quiet = false) {
    this.hideRoutePopup();
    const z0 = this.zoom;
    const z1 = Math.max(TILES.minZoom, Math.min(this.maxZ(), z0 + delta));
    if (z1 === z0) return;

    const { w, h } = this.size();
    // Ohne Bezugspunkt um die Mitte zoomen.
    const ax = px ?? w / 2;
    const ay = py ?? h / 2;

    // Geoposition unter dem Zeiger festhalten.
    const cx = lonToX(this.center.lon, z0);
    const cy = latToY(this.center.lat, z0);
    const gx = cx + (ax - w / 2);
    const gy = cy + (ay - h / 2);
    const lat = yToLat(gy, z0);
    const lon = xToLon(gx, z0);

    const nx = lonToX(lon, z1) - (ax - w / 2);
    const ny = latToY(lat, z1) - (ay - h / 2);

    this.zoom = z1;
    this.center = { lat: yToLat(ny, z1), lon: xToLon(nx, z1) };
    // Zoomen kommt fast immer in vielen kleinen Schritten - Mausrad, zwei
    // Finger, die Animation der Knöpfe. Auch hier nur transformieren.
    this.renderFast();
    if (!quiet) this.onViewChange && this.onViewChange();
  },

  /** Setzt Ausschnitt und Zoom so, dass alles Gezeigte hineinpasst. */
  /** Wie nah heran: im Bahnhof über die letzte Kachelstufe hinaus, vergrößert. */
  maxZ() {
    return this.mode === 'station' ? STATION_MAX_ZOOM : TILES.maxZoom;
  },

  /**
   * Rand um die Route: ein Achtel der kürzeren Seite, höchstens `max`. In
   * den kleinen Karten am Handy ging mit festen 40 px ein Drittel der Höhe
   * verloren, und die Route war entsprechend klein.
   */
  randFuer(max) {
    const { w, h } = this.size();
    return Math.max(20, Math.min(max, Math.min(w, h) / 8));
  },

  fit() {
    this.stopZoomSmooth();
    const pts = [];

    // Im Bahnhof zählen die beiden beteiligten Bahnsteige, nicht der ganze
    // Bahnhof: bei Frankfurt Hbf lägen sonst achtundzwanzig Gleise im Bild
    // und die zwei, um die es geht, wären zwei Striche unter vielen. Sind sie
    // nicht bekannt, bleibt der Überblick über alle.
    if (this.mode === 'station') {
      // Es gibt nur noch Punkte, also passen sie auch den Ausschnitt an:
      // erst die beiden beteiligten Gleise, sonst alle.
      const gleise = this.gleispunkte();
      for (const gl of gleise) {
        if (gl.rolle) pts.push(gl.pos);
      }
      // Ein eingezeichneter Laufweg gehört ganz ins Bild - er kann weiter
      // ausholen als die beiden Gleispunkte, etwa über den Querbahnsteig.
      for (const p of this.station?.walk?.points || []) pts.push([p[0], p[1]]);
      for (const p of [...(this.station?.walk?.elbows?.from || []), ...(this.station?.walk?.elbows?.to || [])]) pts.push([p[0], p[1]]);
      // Nur wenn KEINES der beiden Gleise bekannt ist, der ganze Bahnhof.
      // Ein Punkt reicht: Gleis 3 und 4 an einem Bahnsteig liegen oft auf
      // demselben, und die Karte zeigte dann alle Gleise statt des einen.
      if (pts.length < 1) {
        for (const gl of gleise) pts.push(gl.pos);
      }

      // NAH HERAN. Der Ausschnitt richtet sich nach den beiden Gleisen, um
      // die es geht — sonst nichts. Liegen sie nebeneinander, ist das ein
      // sehr enger Ausschnitt, und genau der ist richtig: die Frage lautet
      // „wo genau", nicht „wie sieht der Bahnhof aus".
      //
      // Die Untergrenze verhindert nur den Grenzfall, dass zwei Punkte
      // praktisch aufeinanderliegen und die Karte bis auf den Zentimeter
      // hineinzoomt. Zwanzig Meter reichen dafür.
      if (pts.length >= 1) {
        const mLat = pts.reduce((a, q) => a + q[0], 0) / pts.length;
        const mLon = pts.reduce((a, q) => a + q[1], 0) / pts.length;
        const dLat = MIN_STATION_SPAN_M / 2 / 111_320;
        const dLon = MIN_STATION_SPAN_M / 2
          / (111_320 * Math.max(0.2, Math.cos((mLat * Math.PI) / 180)));
        pts.push([mLat - dLat, mLon - dLon], [mLat + dLat, mLon + dLon]);
      }

      this.fitPoints(pts, this.randFuer(46));
      return;
    }

    // Auf der Baustellenkarte gibt es keine Routen — dort sind die
    // Abschnitte selbst der Inhalt.
    if (this.mode === 'works') {
      for (const w of this.works) {
        for (const p of [w.from, w.to]) {
          if (p && p.lat != null && p.lon != null) pts.push([p.lat, p.lon]);
        }
      }
      this.fitPoints(pts);
      return;
    }


    for (const e of this.ranked) pts.push(...pointsOf(e.journey));
    // Ohne Suchergebnisse trotzdem etwas zeigen: die verfolgte Route.
    if (pts.length < 2 && this.tracked) pts.push(...this.tracked.geometry.flat());
    this.fitPoints(pts, this.randFuer(40));
  },

  /** Ausschnitt so wählen, dass alle Punkte hineinpassen. */
  fitPoints(pts, pad = 40) {
    if (pts.length < 2) return;
    // Verborgen ist die Karte null Pixel groß - der Ausschnitt wäre falsch.
    // Also merken und beim Sichtbarwerden nachholen; der letzte Wunsch gilt.
    if (!this.active) {
      this.pendingView = () => this.fitPoints(pts, pad);
      return;
    }
    // NOCH OHNE ECHTE GRÖSSE: Der Lageplan im Umstieg entsteht manchmal,
    // während sein Kasten noch aufklappt und kaum breit ist. Dann passte
    // nichts hinein, die Schleife unten zoomte bis ganz hinaus, und Weg und
    // Gleise lagen alle auf einem Pixel - "die gelben Linien fehlen". Also
    // warten, bis der Kasten Platz hat, und dann einpassen.
    const vp = this.viewport || this.el;
    if (vp.clientWidth < 2 * pad + 40 || vp.clientHeight < 2 * pad + 40) {
      this.pendingView = () => this.fitPoints(pts, pad);
      this.refitWhenSized();
      return;
    }

    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    for (const [la, lo] of pts) {
      if (la < minLat) minLat = la;
      if (la > maxLat) maxLat = la;
      if (lo < minLon) minLon = lo;
      if (lo > maxLon) maxLon = lo;
    }

    const { w, h } = this.size();
    const stufe = this.mode === 'station' ? 0.25 : 0.5;
    const zoomFuer = (f) => {
      let z = this.maxZ();
      while (z > TILES.minZoom) {
        const dx = Math.abs(lonToX(maxLon, z) - lonToX(minLon, z));
        const dy = Math.abs(latToY(minLat, z) - latToY(maxLat, z));
        if (dx <= f.w - 2 * pad && dy <= f.h - 2 * pad) break;
        z -= stufe;
      }
      return z;
    };
    // Von den freien Flächen die, in der die Route am größten wird.
    let beste = null;
    for (const f of this.freieFlaechen(w, h)) {
      const z = zoomFuer(f);
      if (!beste || z > beste.z) beste = { ...f, z };
    }

    const { z } = beste;
    const x = (lonToX(minLon, z) + lonToX(maxLon, z)) / 2 - (beste.x + beste.w / 2 - w / 2);
    const y = (latToY(minLat, z) + latToY(maxLat, z)) / 2 - (beste.y + beste.h / 2 - h / 2);
    this.zoom = z;
    this.center = { lat: yToLat(y, z), lon: xToLon(x, z) };
  },

  /**
   * Wo auf der Karte ist Platz? Liegt das Fenster mit der Verbindung darüber,
   * rechts davon oder darunter - Frankfurt lag sonst dahinter, und die halbe
   * Route war nicht zu sehen. Ist dort kaum Platz, gilt die ganze Karte.
   */
  freieFlaechen(w, h) {
    const ganz = [{ x: 0, y: 0, w, h }];
    const wahl = ':scope > .side-map__panel';
    const fenster = this.el.querySelector(wahl) || this.el.closest('.side-map')?.querySelector(wahl);
    const f = fenster?.getBoundingClientRect();
    if (!f?.width) return ganz;
    const k = (this.viewport || this.el).getBoundingClientRect();
    const rechts = f.right - k.left;
    const unten = f.bottom - k.top;
    const frei = [{ x: rechts, y: 0, w: w - rechts, h }, { x: 0, y: unten, w, h: h - unten }]
      .filter((r) => r.w >= 220 && r.h >= 180);
    return frei.length ? frei : ganz;
  },

  /**
   * Auf eine einzelne Verbindung zoomen.
   *
   * Gerufen, wenn jemand eine Verbindung auswählt — in der Liste oder auf der
   * Karte. Der Ausschnitt über ALLEN Treffern taugt für den Überblick, aber
   * nicht für die eine, die man sich gerade ansieht: Zürich–Wien und
   * Zürich–Wien über München liegen darin fast übereinander, und wo die
   * gewählte Route entlangführt, erkennt man erst beim Hineinzoomen.
   *
   * Zoomt NICHT, wenn die Route schon vollständig und groß genug im Bild
   * liegt: sonst springt der Ausschnitt bei jedem Klick in der Liste, auch
   * wenn er längst passt. `fitPoints` setzt zudem den Mittelpunkt neu, und
   * das allein ist schon eine sichtbare Bewegung.
   */
  focusJourney(index) {
    const entry = this.ranked[index];
    if (!entry) return;
    if (!this.active) {
      this.pendingView = () => this.focusJourney(index);
      return;
    }

    const pts = pointsOf(entry.journey);
    if (pts.length < 2) return;

    const { w, h } = this.size();
    const xs = pts.map(([, lo]) => lonToX(lo, this.zoom));
    const ys = pts.map(([la]) => latToY(la, this.zoom));
    const bx = Math.max(...xs) - Math.min(...xs);
    const by = Math.max(...ys) - Math.min(...ys);

    // Passt sie ins Bild und füllt es zu mindestens einem Drittel, ist der
    // Ausschnitt in Ordnung — dann nur nachzentrieren, wenn sie herausragt.
    const passt = bx <= w - 80 && by <= h - 80;
    const grossGenug = bx > (w - 80) / 3 || by > (h - 80) / 3;
    if (passt && grossGenug && this.imAusschnitt(pts)) return;

    this.fitPoints(pts);
    this.render();
  },

  /** Liegen alle Punkte im sichtbaren Ausschnitt? */
  imAusschnitt(pts) {
    const { w, h } = this.size();
    const toPx = this.projector();
    return pts.every(([la, lo]) => {
      const [x, y] = toPx([la, lo]);
      return x >= 0 && y >= 0 && x <= w && y <= h;
    });
  },

  /**
   * Einen Zug aus der Zugsuche zeigen: Punkt hervorheben und hinfahren.
   *
   * `t` trägt jid, Name und eine Position (meist aus dem Fahrplan
   * geschätzt). Steht der Zug in den gemeldeten Live-Zügen, gilt deren
   * Position - siehe trainsOnMap(). null nimmt die Hervorhebung weg.
   */
  focusTrain(t) {
    this.focus = t && t.lat != null && t.lon != null ? t : null;
    if (!this.focus) {
      if (this.built) this.render();
      return;
    }
    this.center = { lat: t.lat, lon: t.lon };
    this.zoom = Math.max(this.zoom, 10);
    if (this.built) this.render();
    this.onViewChange && this.onViewChange();
  },

  /** Ausschnitt auf die verfolgte Route setzen. */
  fitTracked() {
    if (!this.tracked) return;
    const pts = this.tracked.geometry.flat();
    if (pts.length < 2) return;
    this.fitPoints(pts);
    this.render();
  },

  /** Einen aufgeschobenen Ausschnitt nachholen, sobald der Kasten Platz hat. */
  refitWhenSized() {
    if (this.sizeWatch || typeof ResizeObserver === 'undefined') return;
    const vp = this.viewport || this.el;
    this.sizeWatch = new ResizeObserver(() => {
      if (vp.clientWidth < 120 || vp.clientHeight < 120) return;
      this.sizeWatch.disconnect();
      this.sizeWatch = null;
      const view = this.pendingView;
      this.pendingView = null;
      view?.();
      if (this.built) this.render();
    });
    this.sizeWatch.observe(vp);
  },
};

/** Statische Methoden von RouteMap. */
export const gesturesStatics = {
};
