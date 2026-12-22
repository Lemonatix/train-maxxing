/**
 * LiveTracker: Position des Zuges, GPS und Fortschritt.
 *
 * Teil von live.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { geometryOf, trainLabel, sameTrain, snapToLine, geoErrorText } from '../map.js';
import { distance } from './util.js';
import { LiveTracker } from './liveTracker.js';

/** Methoden von LiveTracker (siehe liveTracker.js). */
export const positionMethods = {

  // -------------------------------------------------------------------
  // Darstellung auf der Karte
  // -------------------------------------------------------------------

  /**
   * Die verfolgte Route an die Karte geben: Verlauf, Start, Ziel und die
   * aktuelle Zugposition.
   *
   * Läuft nach jedem Auffrischen, damit sich der Zug auf der Karte bewegt.
   */
  pushToMap() {
    if (!this.map && !this.deskMap) return;
    if (!this.journey) { this.map?.setTrackedRoute(null); this.deskMap?.setTrackedRoute(null); return; }

    const geometry = geometryOf(this.journey);
    const trains = LiveTracker.trackableLegs(this.journey);
    const first = (trains[0]?.stops || []).find((s) => s.lat != null);
    const lastStops = trains[trains.length - 1]?.stops || [];
    const last = [...lastStops].reverse().find((s) => s.lat != null);

    // Der Abschnitt, in dem man gerade sitzt. Die Kennung geht getrennt von
    // der Position mit: die Karte muss den Zug in ihrer Live-Ebene bei JEDEM
    // Schwenk und Zoom wiedererkennen können, nicht nur alle 30 s, wenn hier
    // neu gerechnet wird.
    const current = this.currentEntry();
    this.aufKarte = current;

    const route = {
      // Für die Halte auf der Karte - welche, hängt am Zoom (trackedStops).
      journey: this.journey,
      geometry,
      from: first ? [first.lat, first.lon] : null,
      to: last ? [last.lat, last.lon] : null,
      label: `${trains[0]?.from?.name || ''} → ${trains[trains.length - 1]?.to?.name || ''}`,
      train: current ? {
        jid: current.jid || null,
        category: current.leg.category || '',
        trainNumber: current.leg.trainNumber || '',
        name: current.leg.name || '',
        direction: current.leg.direction || '',
        line: current.leg.line || '',
        // Für den Tipp auf den Punkt: ohne jid (U-Bahn, Bus aus der MVG,
        // DB-Abschnitte) holt die App den Lauf über den Abschnitt selbst.
        leg: current.leg,
      } : null,
      position: this.glidePosition(true),
      fahrt: this.fahrtStand(current),
    };
    this.map?.setTrackedRoute(route);
    // Die Karte neben der Verfolgung (Desktop) zeigt dieselbe Fahrt.
    this.deskMap?.setTrackedRoute(route);

    // DAS ZUGFENSTER gleich mit aufmachen - wie beim Antippen des Punkts.
    // Einmal je Zug: zu Beginn der Verfolgung (vor der Abfahrt der erste
    // Zug) und nach jedem Umstieg. Wer es schließt, hat bis zum nächsten
    // Zug Ruhe.
    const fuers = current || this.legs.find((e) => Date.parse(e.leg.departureReal || e.leg.departure || '') > Date.now());
    if (fuers && fuers.leg !== this.panelLeg) {
      this.panelLeg = fuers.leg;
      const l = fuers.leg;
      this.onTrainChange?.({
        jid: fuers.jid || null,
        category: l.category || '',
        trainNumber: l.trainNumber || '',
        name: l.name || '',
        direction: l.direction || l.to?.name || '',
        line: l.line || '',
        leg: l,
      });
    }
  },

  /**
   * Wie weit die Reise ist, als Stelle in geometryOf(): `teil` = der
   * Linienzug des laufenden Zuges (beim Umstieg der des nächsten, nach der
   * Ankunft hinter dem letzten), `anteil` = davon nach Zeit gefahren.
   */
  fahrtStand(current = this.currentEntry(), now = Date.now()) {
    const zeit = (leg, kind) => Date.parse(leg[`${kind}Real`] || leg[kind] || '');
    const dran = current || this.legs.find((e) => zeit(e.leg, 'departure') > now);
    const legs = this.journey?.legs || [];
    const bis = dran ? legs.indexOf(dran.leg) : legs.length;
    if (bis < 0) return null;
    const ab = dran ? zeit(dran.leg, 'departure') : NaN;
    const an = dran ? zeit(dran.leg, 'arrival') : NaN;
    const anteil = an > ab ? Math.max(0, Math.min(1, (now - ab) / (an - ab))) : 0;
    return { teil: geometryOf({ legs: legs.slice(0, bis) }).length, anteil };
  },

  /**
   * Wo der Punkt steht, wenn gerade kein Zug fährt: am Abfahrtsbahnhof des
   * nächsten Zuges (vor der Fahrt, beim Umstieg), sonst am Ziel.
   */
  waitingPosition(now = Date.now()) {
    const ort = (p, s) => (Number.isFinite(p?.lat) && Number.isFinite(p?.lon) ? [p.lat, p.lon]
      : Number.isFinite(s?.lat) && Number.isFinite(s?.lon) ? [s.lat, s.lon] : null);
    const naechster = this.legs.find((e) => Date.parse(e.leg.departureReal || e.leg.departure || '') > now);
    if (naechster) {
      const s0 = (naechster.data?.stops || naechster.leg.stops || []).find((s) => s.lat != null);
      const p = ort(naechster.leg.from, s0);
      if (p) return { lat: p[0], lon: p[1], label: trainLabel(naechster.leg), estimated: true, waiting: true };
    }
    const letzter = this.legs[this.legs.length - 1];
    if (!letzter) return null;
    const st = [...(letzter.data?.stops || letzter.leg.stops || [])].reverse().find((s) => s.lat != null);
    const p = ort(letzter.leg.to, st);
    return p ? { lat: p[0], lon: p[1], label: trainLabel(letzter.leg), estimated: true, waiting: true } : null;
  },

  /**
   * Wo ist der Zug gerade?
   *
   * Zwei Wege, in dieser Reihenfolge:
   *
   *   1. Eine GEMELDETE Position. Die Karte hält ohnehin die Live-Züge des
   *      Ausschnitts vor; passt einer davon zum Zug, ist das die genaueste
   *      Auskunft, die zu haben ist.
   *   2. Sonst aus dem Fahrplan HOCHGERECHNET: zwischen dem letzten
   *      passierten und dem nächsten Halt linear nach Zeit interpoliert,
   *      mit Ist-Zeiten wo vorhanden. Das ist eine Schätzung und wird auch
   *      so gekennzeichnet — aber besser als gar kein Punkt, denn gemeldete
   *      Positionen gibt es nur im aktuellen Kartenausschnitt.
   *
   * Welcher der beiden Punkte am Ende gezeichnet wird, entscheidet die
   * Karte - sie kennt die Live-Züge des Augenblicks, hier ist der Stand bis
   * zu 30 s alt. Siehe RouteMap.trackedLiveTrain().
   */
  trainPosition() {
    const now = Date.now();

    const current = this.currentEntry();
    // KEIN ZUG UNTERWEGS (vor der Abfahrt, beim Umstieg, nach der Ankunft):
    // der Punkt steht am Bahnhof, an dem es als Nächstes losgeht - oder am
    // Ziel. Vorher fehlte er dann ganz.
    if (!current) return this.waitingPosition(now);

    const label = trainLabel(current.leg);

    // 0. MITFAHREN: Sitzt man im Zug, ist die eigene Position die des
    // Zuges - genauer als jede Hochrechnung. Die lief sonst weiter, während
    // der ICE 1095 planmäßig "pünktlich" in Wendlingen stand, und der Zug
    // auf der Karte war dem eigenen Punkt voraus. Nur, wenn man auf der
    // Strecke ist (höchstens 500 m daneben) und der Fix frisch und genau.
    const ich = this.gps ? this.position : null;
    if (ich && now - (ich.at || 0) < 60_000 && (ich.acc ?? Infinity) < 300) {
      const strecke = Array.isArray(current.leg.geometry) && current.leg.geometry.length > 1
        ? [current.leg.geometry] : [];
      const auf = strecke.length ? snapToLine([ich.lat, ich.lon], strecke) : null;
      // Vor der gemeldeten Position: die der Live-Ebene ist für deutsche
      // Züge selbst nur aus dem Fahrplan gerechnet.
      if (auf && distance(ich.lat, ich.lon, auf[0], auf[1]) < 500) {
        return { lat: auf[0], lon: auf[1], label, estimated: false, own: true, at: ich.at, v: ich.v };
      }
    }

    // 1. Gemeldete Position aus den Live-Zügen der Karte.
    //
    // sameTrain() war hier lange benutzt, ohne importiert zu sein: jede
    // Positionsbestimmung warf einen ReferenceError, und weil pushToMap() im
    // finally-Zweig von refresh() steckt, riss das die ganze Auffrischung mit
    // sich. Und zwar genau dann, wenn man tatsächlich im Zug saß — vorher
    // und nachher liefert currentEntry() null und die Zeile wird gar nicht
    // erreicht.
    // Nur frische: geholt werden sie bloß bei offener Live-Karte. Im Tab
    // "Reisen" blieb der Zug sonst an der Stelle von vorhin stehen.
    const geholt = this.map?.liveTrainsAt ?? now;
    const live = now - geholt < 90_000 ? (this.map?.liveTrains || []).find(
      (t) => t.lat != null && t.lon != null && sameTrain(current.leg, t)
    ) : null;
    if (live) {
      return { lat: live.lat, lon: live.lon, label, estimated: false, at: geholt, grob: true };
    }

    // 1b. GPS-Position aus dem Zuglauf (NS), höchstens zwei Minuten alt.
    const gps = current.data?.gpsPosition;
    if (gps?.lat != null && gps?.lon != null && now - Date.parse(gps.time || '') < 120_000) {
      return { lat: gps.lat, lon: gps.lon, label, estimated: false, at: Date.parse(gps.time) };
    }

    // 2. Aus dem Fahrplan hochrechnen.
    const stops = (current.data?.stops || current.leg.stops || [])
      .filter((s) => s.lat != null && s.lon != null);
    if (stops.length < 2) return null;

    // Die Halte eines Zuglaufs tragen oft nur Soll-Zeiten, während für den
    // Abschnitt selbst eine Verspätung bekannt ist. Ohne Korrektur läge der
    // Zug bei einem verspäteten Lauf außerhalb jedes Zeitfensters und wäre
    // gar nicht auffindbar. Deshalb wird der Restfahrplan um die bekannte
    // Verspätung verschoben — genau das, was die Anzeigetafeln auch tun.
    const shift = LiveTracker.liveDelay(current) * 60_000;

    const timeOf = (s, kind) => {
      const real = kind === 'dep' ? s.departureReal : s.arrivalReal;
      const plan = kind === 'dep' ? s.departure : s.arrival;
      if (real) return Date.parse(real);
      const t = Date.parse(plan || s.departure || s.arrival || '');
      return Number.isFinite(t) ? t + shift : NaN;
    };

    // Der gezeichnete Streckenverlauf des Abschnitts. Er ist der Maßstab
    // dafür, wo der Punkt liegen darf - siehe unten.
    const line = Array.isArray(current.leg.geometry) && current.leg.geometry.length > 1
      ? [current.leg.geometry]
      : [];

    for (let i = 0; i < stops.length - 1; i++) {
      const t0 = timeOf(stops[i], 'dep');
      const t1 = timeOf(stops[i + 1], 'arr');
      if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) continue;
      if (now < t0 || now > t1) continue;

      // Zeitanteil zwischen den beiden Halten - aber auf der LUFTLINIE.
      const f = (now - t0) / (t1 - t0);
      const guess = [
        stops[i].lat + (stops[i + 1].lat - stops[i].lat) * f,
        stops[i].lon + (stops[i + 1].lon - stops[i].lon) * f,
      ];

      // Deshalb auf den Streckenverlauf ziehen: zwischen zwei Halten macht
      // die Strecke Bögen, die Luftlinie schneidet sie ab. Ungezogen saß
      // der Punkt sichtbar neben der Linie, auf der er fahren sollte.
      const [lat, lon] = snapToLine(guess, line) || guess;
      return { lat, lon, label, estimated: true };
    }

    // AM BAHNSTEIG: zwischen Ankunft und Abfahrt eines Halts steht der Zug
    // dort - vorher fiel diese Zeit durch jedes Fahrt-Stück, und der Punkt
    // verschwand bei jedem Halt. Ebenso vor der Abfahrt am ersten Halt.
    for (const [k, st] of stops.entries()) {
      const an = k === 0 ? -Infinity : timeOf(st, 'arr');
      const ab = k === stops.length - 1 ? Infinity : timeOf(st, 'dep');
      if (Number.isFinite(an) || Number.isFinite(ab)) {
        if ((Number.isFinite(an) ? now >= an : true) && (Number.isFinite(ab) ? now <= ab : true)) {
          return { lat: st.lat, lon: st.lon, label, estimated: true };
        }
      }
    }

    // Zwischen dem letzten Halt des Laufs und der tatsächlichen Ankunft:
    // der Zug rollt ein, also steht er praktisch am Ziel.
    const last = stops[stops.length - 1];
    const lastTime = timeOf(last, 'arr');
    if (Number.isFinite(lastTime) && now >= lastTime) {
      return { lat: last.lat, lon: last.lon, label, estimated: true };
    }
    return null;
  },

  // -------------------------------------------------------------------
  // GPS
  // -------------------------------------------------------------------

  toggleGps() {
    if (this.gps) this.stopGps();
    else this.startGps();
    this.render();
  },

  startGps() {
    if (!('geolocation' in navigator)) {
      this.error = 'Der Browser unterstützt keine Standortermittlung.';
      return;
    }
    if (!window.isSecureContext) {
      this.error = geoErrorText(null);
      return;
    }

    this.gps = true;
    this.error = null;
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude, accuracy, speed } = pos.coords;
        const erster = !this.position;
        const at = Math.min(pos.timestamp || Date.now(), Date.now());
        this.position = { lat: latitude, lon: longitude, acc: accuracy, at,
          v: Number.isFinite(speed) && speed >= 0 ? speed : null };
        this.error = null;
        // Zugpunkt, eigener Punkt und Ausschnitt gleiten gemeinsam weiter -
        // siehe glide.js. Neu gezeichnet wird nur, wenn das nicht geht: beim
        // ersten Fix und abseits der Strecke.
        if (this.gleiter) this.gleiter.gelesen = 0;
        const mit = this.glidePosition();
        if (this.map) {
          this.map.userLocation = { lat: latitude, lon: longitude, acc: accuracy };
          if (erster || !mit?.own) {
            this.map.center = { lat: latitude, lon: longitude };
            // Mitziehen, aber den Zoom des Nutzers respektieren.
            if (this.map.zoom < 9) this.map.zoom = 11;
            this.pushToMap();
          }
        }
        this.render();
      },
      (err) => {
        this.error = geoErrorText(err);
        // Nur ein Nein beendet das Mitfahren. Kein Empfang im Tunnel oder
        // ein langsamer erster Fix sind vorübergehend - die Beobachtung
        // läuft weiter und meldet sich, sobald wieder eine Position kommt.
        if (err.code === err.PERMISSION_DENIED) this.stopGps();
        this.render();
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 }
    );
  },

  stopGps() {
    if (this.watchId != null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    this.gps = false;
    this.position = null;
  },

  /**
   * Wo auf der Route bin ich?
   *
   * Gesucht wird nicht der nächstgelegene Halt, sondern der ABSCHNITT
   * zwischen zwei Halten, zu dem die Position am besten passt — dafür wird
   * die Summe der Entfernungen zu beiden Enden minimiert. Der nächstgelegene
   * Halt allein reicht nicht: zwischen Augsburg und Günzburg ist Günzburg
   * womöglich näher, man ist aber noch davor, nicht dahinter.
   *
   * Eine echte Projektion auf die Streckengeometrie wäre genauer, aber
   * „zwischen Augsburg und Günzburg" beantwortet die Frage genauso gut und
   * bleibt auch bei ungenauem GPS stabil.
   */
  progress() {
    if (!this.position) return null;

    const stops = [];
    for (const leg of this.journey?.legs || []) {
      if (leg.mode !== 'train') continue;
      for (const s of leg.stops || []) {
        if (s.lat != null && s.lon != null) stops.push(s);
      }
    }
    if (stops.length === 0) return null;

    const { lat, lon } = this.position;
    const distances = stops.map((s) => distance(lat, lon, s.lat, s.lon));

    // Steht man direkt an einem Halt, ist das die klarere Auskunft.
    let nearest = 0;
    for (let i = 1; i < stops.length; i++) {
      if (distances[i] < distances[nearest]) nearest = i;
    }
    if (distances[nearest] < 700) {
      return {
        atStop: true,
        from: stops[nearest],
        to: stops[nearest + 1] || null,
        metres: distances[nearest],
        remaining: stops.length - nearest - 1,
      };
    }

    if (stops.length === 1) {
      return { atStop: false, from: stops[0], to: null, metres: distances[0], remaining: 0 };
    }

    // Abschnitt mit der kleinsten Summe der Entfernungen zu beiden Enden.
    let seg = 0;
    let bestSum = Infinity;
    for (let i = 0; i < stops.length - 1; i++) {
      const sum = distances[i] + distances[i + 1];
      if (sum < bestSum) { bestSum = sum; seg = i; }
    }

    return {
      atStop: false,
      from: stops[seg],
      to: stops[seg + 1],
      metres: distances[seg],
      remaining: stops.length - seg - 1,
    };
  },
};

/** Statische Methoden von LiveTracker. */
export const positionStatics = {
};
