/**
 * RouteMap: eigener Standort.
 *
 * Teil von map.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { IOS, NS, STANDALONE, geoErrorText } from './util.js';

/** Methoden von RouteMap (siehe routeMap.js). */
export const locationMethods = {

  /**
   * Fragt per Browser-Geolocation-API den aktuellen Standort ab und zoomt
   * die Karte darauf. Zeigt einen Marker mit Genauigkeitshalo, so lange
   * die Position bekannt ist.
   *
   * Ablauf (auf maximale Genauigkeit optimiert):
   *   1) Hochgenau (enableHighAccuracy: true, maximumAge: 0) — nutzt GPS
   *      wenn vorhanden, sonst WLAN-Ortung; kein Cache, damit wir eine
   *      frische Position bekommen.
   *   2) Netzbasiert (enableHighAccuracy: false) — falls (1) fehlschlägt,
   *      z.B. weil GPS abgeschaltet ist.
   *   3) IP-Fallback (ipapi.co) — nur, wenn beide Browser-Wege scheitern.
   *   4) Anschließend läuft watchPosition weiter und aktualisiert die
   *      Position, bis eine Zielgenauigkeit erreicht ist oder ein Timeout
   *      abläuft. So wird der erste GPS-Fix mit der Zeit präziser.
   *
   * Geolocation braucht einen Secure Context (HTTPS oder localhost).
   * Fehler landen im Hinweis-Text unter der Karte, mit dem tatsächlichen
   * Grund in der Konsole.
   */
  locate(btn) {
    if (!('geolocation' in navigator)) {
      this.setHint('Der Browser unterstützt keine Standortermittlung.', true);
      return;
    }
    if (!window.isSecureContext) {
      this.setHint(geoErrorText(null), true);
      return;
    }
    // Falls ein alter Watch noch läuft: erst aufräumen.
    this.stopGeoWatch();
    btn?.classList.add('is-busy');
    btn?.setAttribute('aria-busy', 'true');
    const done = () => {
      btn?.classList.remove('is-busy');
      btn?.removeAttribute('aria-busy');
    };
    const apply = (lat, lon, accuracy, source) => {
      done();
      this.setUserLocation(lat, lon, accuracy);
      this.center = { lat, lon };
      // Erst hineinzoomen, wenn wir noch weit draußen sind — sonst behält
      // der Nutzer seinen Detailgrad.
      if (this.zoom < 12) this.zoom = 13;
      this.render();
      this.onViewChange && this.onViewChange();
      if (source === 'ip') {
        this.setHint('Ungefährer Standort per IP (Browser-GPS nicht verfügbar).');
      } else if (accuracy > 100) {
        this.setHint('Position verfeinert sich… (aktuell ±' + Math.round(accuracy) + ' m)');
      }
    };
    const errMsg = geoErrorText;

    // Schritt 1: hochgenau, ohne Cache — maximale Präzision.
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        apply(latitude, longitude, accuracy, 'fine');
        // Wenn der erste Fix noch nicht sehr präzise ist, watchPosition
        // starten, damit spätere GPS-Fixes die Position verfeinern.
        if (accuracy > 20) this.startGeoWatch();
      },
      (errFine) => {
        console.warn('[locate] fine failed:', errFine.code, errFine.message);
        if (errFine.code === errFine.PERMISSION_DENIED) {
          // iOS-Web-App: lehnt oft ab, obwohl alles erlaubt ist (siehe
          // geoErrorText). Dann wenigstens ungefähr über die IP, mit einer
          // kurzen Erklärung statt der langen roten Anleitung.
          if (IOS && STANDALONE) {
            this.locateByIp()
              .then(({ lat, lon, acc }) => {
                apply(lat, lon, acc, 'ip');
                this.setHint('Ungefährer Standort per IP — iOS gibt der Web-App das GPS nicht. '
                  + 'In Safari geöffnet klappt es meist genau.');
              })
              .catch(() => { done(); this.setHint(errMsg(errFine), true); });
            return;
          }
          done();
          this.setHint(errMsg(errFine), true);
          return;
        }
        // Schritt 2: netzbasiert als Fallback.
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const { latitude, longitude, accuracy } = pos.coords;
            apply(latitude, longitude, accuracy, 'coarse');
          },
          (errCoarse) => {
            console.warn('[locate] coarse failed:', errCoarse.code, errCoarse.message);
            // Schritt 3: IP-Fallback.
            this.locateByIp()
              .then(({ lat, lon, acc }) => apply(lat, lon, acc, 'ip'))
              .catch((ipErr) => {
                console.warn('[locate] ip fallback failed:', ipErr);
                done();
                this.setHint(errMsg(errCoarse), true);
              });
          },
          { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 },
        );
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  },

  /**
   * Startet watchPosition und verfeinert die Position, bis
   * entweder die Zielgenauigkeit (~15 m) erreicht ist oder das
   * Zeitfenster (30 s) abläuft. Danach wird der Watch beendet.
   */
  startGeoWatch() {
    const TARGET_ACC = 15;      // Meter — GPS-typische Zielgenauigkeit
    const MAX_WATCH_MS = 30000; // 30 s — danach reicht es, um Akku zu schonen
    this._geoWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        const prevAcc = this.userLocation?.acc ?? Infinity;
        // Nur übernehmen, wenn die neue Messung mindestens so gut ist
        // wie die alte — sonst springt der Marker unnötig hin und her.
        if (accuracy <= prevAcc + 5) {
          this.setUserLocation(latitude, longitude, accuracy);
          this.center = { lat: latitude, lon: longitude };
          this.render();
        }
        if (accuracy <= TARGET_ACC) this.stopGeoWatch();
      },
      (err) => {
        console.warn('[locate] watch error:', err.code, err.message);
        this.stopGeoWatch();
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
    this._geoWatchStop = setTimeout(() => this.stopGeoWatch(), MAX_WATCH_MS);
  },

  /** Beendet einen laufenden watchPosition-Aufruf. */
  stopGeoWatch() {
    if (this._geoWatchId != null) {
      navigator.geolocation.clearWatch(this._geoWatchId);
      this._geoWatchId = null;
    }
    if (this._geoWatchStop) {
      clearTimeout(this._geoWatchStop);
      this._geoWatchStop = null;
    }
  },

  /**
   * Notfall-Fallback: fragt einen kostenlosen IP-Geolocation-Dienst an,
   * wenn der Browser den Standort nicht liefern kann. Genauigkeit ist grob
   * (meist stadtgenau), reicht aber, um die Karte sinnvoll zu zentrieren.
   */
  async locateByIp() {
    const res = await fetch('https://ipapi.co/json/', { cache: 'no-store' });
    if (!res.ok) throw new Error('ipapi: HTTP ' + res.status);
    const data = await res.json();
    const lat = Number(data.latitude);
    const lon = Number(data.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error('ipapi: keine Koordinaten');
    }
    // IP-Ortung ist typischerweise auf Stadt genau; ~5 km Halo als Hinweis.
    return { lat, lon, acc: 5000 };
  },

  /** Speichert den letzten Standort und rendert die Karte neu. */
  setUserLocation(lat, lon, accuracy = 0) {
    this.userLocation = { lat, lon, acc: accuracy };
    if (this.built) this.render();
  },

  /**
   * Zeichnet den Standortmarker (ein einfacher blauer Punkt),
   * sofern der Nutzer per "◎"-Button seinen Standort freigegeben hat.
   */
  renderUserLocation(svg, w, h, toPx) {
    this._ich = null;
    if (!this.userLocation) return;
    // Beim Mitfahren steht man IM Zug: beide Punkte an derselben Stelle, der
    // eigene als blauer Kern im Punkt des Zuges - siehe moveTracked().
    const imZug = this.tracked?.position?.own ? this.tracked.position : null;
    const u = imZug || this.userLocation;
    const [x, y] = toPx([u.lat, u.lon]);
    if (x < -50 || y < -50 || x > w + 50 || y > h + 50) return;

    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'map__me');
    g.setAttribute('aria-hidden', 'true');

    const dot = document.createElementNS(NS, 'circle');
    dot.setAttribute('cx', x.toFixed(1));
    dot.setAttribute('cy', y.toFixed(1));
    dot.setAttribute('r', imZug ? '3.5' : '6');
    dot.setAttribute('class', 'map__me-dot');
    g.append(dot);

    const title = document.createElementNS(NS, 'title');
    title.textContent = 'Dein Standort';
    g.append(title);

    svg.append(g);
    if (imZug) this._ich = g;
  },
};

/** Statische Methoden von RouteMap. */
export const locationStatics = {
};
