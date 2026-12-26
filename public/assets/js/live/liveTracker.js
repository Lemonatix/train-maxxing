/**
 * Die Klasse LiveTracker: Start, Stopp, Auffrischen und Zeichnen der verfolgten Fahrt. Weitere Methoden liegen in den Nachbardateien und werden angehängt.
 *
 * Teil von live.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { legGeometryFromRun, RouteMap } from '../map.js';
import { ENDED_SHOWN_MS, REFRESH_MS, REFRESH_NAH_AB_MS, REFRESH_NAH_MS, STALE_AFTER_ARRIVAL_MS, bleibtOffen, el, messageBox, nativePush, readNotifyPref } from './util.js';
import { notifyMethods, notifyStatics } from './notify.js';
import { sourcesMethods, sourcesStatics } from './sources.js';
import { journeyStateMethods, journeyStateStatics } from './journeyState.js';
import { optionsMethods, optionsStatics } from './options.js';
import { positionMethods, positionStatics } from './position.js';
import { glideMethods } from './glide.js';
import { viewMethods, viewStatics } from './view.js';
import { ladeUmstiegstage } from '../umstiegstage.js';
import { feineLinien } from '../feinlinie.js';

export class LiveTracker {
  /**
   * @param {HTMLElement} panel  Container unter der Karte
   * @param {object} map         RouteMap, für Standortmarker und Zentrierung
   */
  constructor(panel, map) {
    this.panel = panel;
    this.map = map;
    this.journey = null;
    this.legs = [];          // {leg, jid, data} je Zugabschnitt
    this.messages = [];      // MVG-Meldungen zu den benutzten Linien
    this.updatedAt = null;
    this.error = null;
    /** Zubringer je Abschnitt: Schlüssel -> {at, link} - siehe inboundLine(). */
    this.inbound = new Map();
    this.loading = false;
    this.gps = false;
    this.position = null;    // {lat, lon, acc}
    this.watchId = null;
    this.timer = null;
    this.risk = null;        // {legIndex, station, gap, status, key}
    /** Schon gezeigte Meldungen des laufenden Zeichnens - siehe renderLeg(). */
    this.gezeigteMeldungen = new Set();
    this.options = [];       // Alternativen ab dem Umsteigebahnhof
    this.optionsFor = null;  // zu welchem risk.key die Alternativen gehören
    this.optionsFailed = false; // die Suche danach scheiterte am Netz
    this.taktFor = null;     // zu welchem risk.key die Tafel gefragt wurde
    this.taktNext = null;    // nächste Fahrt derselben Linie, siehe loadTakt()
    this.optionsLoading = false;
    /** Frühere Wege bei aufgehobener Zugbindung - siehe loadChoiceOptions(). */
    this.choice = null;      // {key, anchor, options, loading}
    /** Liefert Klasse, Abos und Verkehrsmittel für Folgeabfragen. */
    this.context = () => ({ travelClass: 2, discounts: [], products: [] });
    /** Wird gerufen, wenn sich der Zustand ändert (für die Buttons in der Liste). */
    this.onChange = null;
    /** Wird mit der verfolgten Verbindung gerufen, damit sie gesichert werden kann. */
    this.onJourneyChange = null;
    /** Zur Live-Karte wechseln - setzt app.js, die Karte liegt in einem eigenen Tab. */
    this.onShowMap = null;

    /** Benachrichtigungen bei Ausfall, Verspätung, Gleiswechsel. */
    this.notify = readNotifyPref() && LiveTracker.canNotify()
      && (nativePush() ? true : Notification.permission === 'granted');
    /**
     * Web Push: der Server verfolgt die Fahrt mit und meldet auch bei
     * gesperrtem Bildschirm. `on` = angemeldet, `running` = sein Minutentakt
     * läuft (sonst meldet weiter die Seite selbst). Siehe lib/PushWatch.php.
     */
    this.push = { on: false, running: false };
    /** Was schon gemeldet wurde: Schlüssel -> Stufe. Siehe checkAlerts(). */
    this.alerted = new Map();
    /** Der erste Stand einer Verfolgung wird nur notiert, nicht gemeldet. */
    this.alertBaseline = true;

    // Beim Wegschalten des Tabs nicht weiter pollen - das spart Akku und
    // schont die Quelle. Beim Zurückkommen sofort auffrischen.
    //
    // AUSSER BEI BENACHRICHTIGUNGEN: die sind ja gerade für den Fall da, in
    // dem man nicht hinschaut. Dann läuft das Auffrischen im Hintergrund
    // weiter, so gut der Browser es lässt - Chrome drosselt Zeitgeber in
    // Hintergrund-Tabs auf einmal pro Minute, und ein Telefon mit dunklem
    // Bildschirm friert die Seite irgendwann ganz ein. Siehe README.
    this._onVisible = () => {
      if (!this.journey) return;
      if (document.hidden) { if (!this.notify) this.stopTimer(); }
      else { this.refresh(); this.startTimer(); }
    };
    document.addEventListener('visibilitychange', this._onVisible);
  }

  /**
   * Läuft gerade eine Verfolgung für diese Verbindung?
   *
   * Verglichen wird die ID, nicht das Objekt: nach einer neuen Suche sind die
   * Verbindungen neue Objekte, dieselbe Fahrt hat aber dieselbe Kennung.
   * Sonst verlöre der Knopf in der Liste nach jeder Suche seinen Zustand.
   */
  isTracking(journey) {
    if (this.journey == null || journey == null) return false;
    return this.journey === journey
      || (this.journey.id != null && this.journey.id === journey.id);
  }

  /** @param {{still?: boolean}} [opts] still: nicht zum Live-Fenster scrollen */
  start(journey, { still = false } = {}) {
    if (this.isTracking(journey)) { this.stop(); return; }

    this.stopGps();
    this.journey = journey;
    this.legs = LiveTracker.trackableLegs(journey)
      .map((leg) => ({ leg, jid: leg.jid, src: LiveTracker.sourceOf(leg), data: null }));
    this.messages = [];
    this.risk = null;
    this.options = [];
    this.optionsFor = null;
    this.optionsFailed = false;
    this.taktFor = null;
    this.taktNext = null;
    this.choice = null;
    this.updatedAt = null;
    this.error = null;
    this.alerted = new Map();
    this.alertBaseline = true;
    this.shareState = null;
    this.shareWahl = false;
    this.panelLeg = null;
    this.panel.hidden = false;

    // Route sofort zeichnen, ohne auf die Echtzeitdaten zu warten.
    this.pushToMap();
    this.map?.fitTracked();
    this.startGlide();

    this.render();
    this.refresh();
    // Für "Das schaffst du" im Begleiter.
    ladeUmstiegstage(journey).then((neu) => { if (neu && this.journey === journey) this.render(); });
    this.startTimer();
    this.onChange?.();
    this.onJourneyChange?.(journey);

    // Sind Benachrichtigungen an, bekommt der Server die (neue) Fahrt - auch
    // nach einem Neuladen oder wenn eine Alternative übernommen wurde.
    if (this.notify) this.enablePush(false).then(() => this.render());

    // HINSCHAUEN LASSEN. Das Feld sitzt unter der Karte, der Knopf steht auf
    // einer Verbindungskarte weiter unten — bei der fünften Verbindung liegt
    // zwischen beiden eine Bildschirmhöhe. Ohne diesen Sprung sah es aus, als
    // täte der Knopf gar nichts.
    //
    // ERST NACH onChange(), und erst im nächsten Frame: onChange baut die
    // Trefferliste neu auf und ändert dabei die Seitenhöhe. Mitten in einer
    // laufenden Scrollanimation landet man sonst irgendwo.
    if (!still) requestAnimationFrame(() => {
      this.panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }

  /**
   * @param {{nurHier?: boolean}} [opts] nurHier: nur nach Fahrplan vorbei,
   *   ohne frische Echtzeit - gilt nicht für die anderen Geräte (tracked.js)
   */
  stop({ nurHier = false } = {}) {
    this.stopTimer();
    this.stopGps();
    this.disablePush();
    this.journey = null;
    this.legs = [];
    this.panelLeg = null;
    this.map?.setTrackedRoute(null);
    this.deskMap?.setTrackedRoute(null);
    this.stopGlide();
    this.panel.hidden = true;
    this.panel.classList.remove('has-map');
    this.panel.replaceChildren();
    this.onChange?.();
    this.onJourneyChange?.(null, { nurHier });
  }

  startTimer() {
    this.stopTimer();
    this.gefragtAm = Date.now();
    this.timer = setInterval(() => {
      // Etwas Luft, damit ein leicht zu früher Takt nicht ausfällt.
      if (Date.now() - this.gefragtAm >= this.takt() - 500) this.refresh();
    }, 5000);
  }

  /** Wie oft gefragt wird: ab 45 min vor der Abfahrt alle 15 s, vorher alle 30 s. */
  takt() {
    const ab = Date.parse(this.legs[0]?.leg?.departureReal || this.legs[0]?.leg?.departure || '');
    return Number.isFinite(ab) && ab - Date.now() > REFRESH_NAH_AB_MS ? REFRESH_MS : REFRESH_NAH_MS;
  }

  stopTimer() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  /**
   * Wann man am Ziel angekommen ist, laut Echtzeit des letzten Zuges - null,
   * solange er fährt, ohne Echtzeit oder mit geplatztem Anschluss.
   */
  arrivedAt(now = Date.now()) {
    if (this.risk?.status === 'missed' || this.risk?.status === 'cancelled') return null;
    const ziel = this.legs[this.legs.length - 1];
    if (!ziel?.data) return null;
    const an = LiveTracker.stopTime(ziel.data, ziel.leg.to, 'arrival');
    return an?.live && an.at <= now ? an.at : null;
  }

  /** Ist die Verbindung längst angekommen, hört das Auffrischen auf. */
  isOver() {
    // Gemeldet angekommen: noch ein paar Minuten "Reise beendet", dann Schluss.
    const da = this.arrivedAt();
    if (da != null) return Date.now() > da + ENDED_SHOWN_MS;
    // Die späteste bekannte Ankunft - refresh() schreibt die erwartete ans
    // Ziel nach. Nach Fahrplan allein endete die Verfolgung bei einer Stunde
    // Verspätung mitten in der Fahrt.
    const plan = Date.parse(this.journey?.arrival || '');
    const real = Date.parse(this.journey?.arrivalReal || '');
    const arr = Math.max(Number.isFinite(plan) ? plan : 0, Number.isFinite(real) ? real : 0);
    return arr > 0 && Date.now() > arr + STALE_AFTER_ARRIVAL_MS;
  }

  async refresh() {
    if (!this.journey || this.loading) return;
    // Angekommen und ein paar Minuten vorbei: die Verfolgung hat sich erledigt.
    if (this.isOver()) { this.stop({ nurHier: this.updatedAt == null }); return; }
    this.gefragtAm = Date.now();
    this.checkPushTakt();

    this.loading = true;
    this.render();

    // Nur Abschnitte mit Kennung lassen sich nachladen. Die übrigen bleiben
    // bei dem, was die Suche mitgeliefert hat - das ist bei DB-Fahrplänen
    // immerhin die Ist-Zeit, siehe renderLeg().
    const nachladbar = this.legs.filter((e) => e.src);
    let fehler = 0;
    let ersterFehler = null;

    // JEDER ABSCHNITT ERSCHEINT, SOBALD ER DA IST.
    //
    // Vorher wurde auf ALLE Antworten gewartet und danach einmal gezeichnet.
    // Die HAFAS-Abfrage je Zuglauf ist aber unterschiedlich schnell -
    // nachgemessen 0,3 s für den einen Abschnitt und 6,8 s für den anderen.
    // Man sah also sieben Sekunden lang "lädt …", obwohl die Hälfte längst
    // dastand.
    let ausCache = false;
    const offen = nachladbar.map((entry) => LiveTracker.fetchRun(entry).then(
      (res) => {
        if (res.fromCache) ausCache = true;
        entry.data = LiveTracker.withReasons(res.train, entry.reasons);
        // Gemerkte und geteilte Reisen kommen ohne Streckenverlauf - der
        // Zuglauf bringt ihn mit. Sonst zeigte die Karte Geraden zwischen
        // den Halten.
        if (!(entry.leg.geometry?.length > 1)) {
          const linie = legGeometryFromRun(entry.leg, res.train);
          if (linie) entry.leg.geometry = linie;
        }
        if (!this.journey) return;
        this.risk = this.assessRisk();
        this.pushToMap();
        this.render();
        // WARUM SPÄT? Nennt der Zuglauf keinen Grund, oft aber die Tafel.
        this.loadReasons(entry);
      },
      (err) => {
        fehler++;
        ersterFehler ??= err?.message;
      }
    ));

    await Promise.allSettled(offen);
    if (!this.journey) { this.loading = false; return; }
    // Grobe Verläufe auf die Gleise legen; der Zug fährt dann auch darauf.
    const fahrt = this.journey;
    feineLinien(this.legs.map((e) => e.leg)).then((neu) => {
      if (!neu || this.journey !== fahrt) return;
      this.pushToMap();
      this.render();
    });

    // Alles fehlgeschlagen ist ein echter Fehler; einzelne Ausfälle nicht.
    this.error = nachladbar.length > 0 && fehler === nachladbar.length
      ? (ersterFehler || 'Echtzeitdaten nicht verfügbar')
      : null;

    this.risk = this.assessRisk();
    // Live-Zeiten und Gleise auch in die Verbindung selbst - damit Liste,
    // gemerkte Reise und Live-Fenster dasselbe sagen.
    if (this.applyLiveToJourney()) {
      this.onJourneyChange?.(this.journey);
      this.onChange?.();
    }
    // Die erwartete Ankunft am Ziel an der Verbindung festhalten: daran
    // hängen isOver(), das Wiederherstellen nach einem Neuladen und ob eine
    // gemerkte Reise schon unter "Vergangen" steht.
    const ziel = this.legs[this.legs.length - 1];
    const an = ziel ? LiveTracker.legTime(ziel, 'arrival') : null;
    if (an?.live) {
      const iso = new Date(an.at).toISOString();
      if (Date.parse(this.journey.arrivalReal || '') !== an.at) {
        this.journey.arrivalReal = iso;
        this.onJourneyChange?.(this.journey);
      }
    }
    // OFFLINE: Der Service Worker hat den letzten Stand geliefert, oder es
    // ging gar nichts. Dann bleibt die Uhrzeit des letzten echten Standes
    // stehen - "Stand 14:32" soll nicht behaupten, es sei 14:32 frisch.
    this.offline = ausCache || !navigator.onLine;
    if (!this.offline) this.updatedAt = new Date();
    if (this.offline && this.error) this.error = null; // der Hinweis steht im Kopf
    this.loading = false;
    this.pushToMap();
    this.render();
    this.checkAlerts();

    // BEIWERK NACHREICHEN, ohne die Anzeige aufzuhalten.
    //
    // Die Alternativen sind eine vollständige Verbindungssuche, die
    // MVG-Meldungen ein weiterer Aufruf. Beides hing bisher SERIELL hinter
    // den Zugläufen und vor dem ersten Zeichnen - die Verspätung, wegen der
    // man hinschaut, wartete also auf zwei Dinge, die sie gar nicht braucht.
    // Jetzt laufen sie nebeneinander und zeichnen nach, wenn sie da sind.
    //
    // Danach noch einmal die Meldungen: ob ein verpasster Bus im Takt
    // aufgefangen wird, steht erst fest, wenn die Tafel geantwortet hat -
    // siehe collectAlerts().
    Promise.allSettled([this.loadOptions(), this.loadMvgMessages()])
      .then(() => this.loadChoiceOptions())
      .then(() => {
        if (!this.journey) return;
        this.render();
        this.checkAlerts();
      });
  }

  /**
   * Der Zugabschnitt, in dem man gerade sitzt - oder null, wenn man gerade
   * umsteigt oder noch gar nicht losgefahren ist.
   */
  currentEntry() {
    const now = Date.now();
    for (const entry of this.legs) {
      const dep = Date.parse(entry.leg.departureReal || entry.leg.departure || '');
      const arr = Date.parse(entry.leg.arrivalReal || entry.leg.arrival || '');
      if (Number.isFinite(dep) && Number.isFinite(arr) && now >= dep && now <= arr) {
        return entry;
      }
    }
    return null;
  }

  // -------------------------------------------------------------------
  // Darstellung
  // -------------------------------------------------------------------

  /**
   * DESKTOP (v2.0): rechts neben der Verfolgung eine Karte nur mit der
   * eigenen Fahrt - Strecke, Start, Ziel und der Zug. Sie wird einmal
   * gebaut und bei jedem Neuzeichnen wieder eingehängt (Ausschnitt und
   * Kacheln bleiben). Der Zug bewegt sich fließend, siehe glide.js.
   */
  renderDeskMap() {
    // Ab 1024 px: auch ein Laptop mit Browser-Zoom 125 % hat dann die Karte.
    const breit = typeof matchMedia === 'function' && matchMedia('(min-width: 1024px)').matches;
    this.panel.classList.toggle('has-map', breit);
    if (!breit) return;
    const neu = !this.deskBox;
    if (neu) {
      this.deskBox = el('div', 'live__card live__map-card');
      const box = el('div', 'map live__map');
      this.deskBox.append(box);
      this.deskMap = new RouteMap(box);
    }
    this.panel.append(this.deskBox);
    if (neu) {
      this.deskMap.setData([], 0, null);
      this.deskShown = null;
    }
    // Neue Fahrt: Ausschnitt auf die ganze Strecke.
    if (this.deskShown !== this.journey) {
      this.deskShown = this.journey;
      this.pushToMap();
      requestAnimationFrame(() => this.deskMap.fitTracked());
    }
  }

  render() {
    if (!this.journey) return;
    const p = this.panel;
    p.replaceChildren();
    // Je Durchlauf neu: dieselbe Meldung soll nur einmal in der ganzen
    // Verfolgung stehen, aber beim nächsten Zeichnen wieder erscheinen.
    this.gezeigteMeldungen = new Set();

    // v2.0, WIE IM ENTWURF: oben was wichtig ist, dann eine Karte mit Zug,
    // Ankunft, kleinem Zug und Knöpfen, darunter eine mit den Halten, ganz
    // unten die Fahrgastrechte.
    // "Wichtig für deine Reise" steht in der Kopfkarte unter den Knöpfen.
    const kopf = el('div', 'live__card live__card--head');
    const head = this.renderHead();
    kopf.append(...[head.querySelector(':scope > .live__title'), this.renderEta(),
      this.renderRideTrack(), head.querySelector(':scope > .live__ctl'),
      head.querySelector(':scope > .live__notify-note'), this.renderAlerts(),
      head.querySelector(':scope > .live__stamp')].filter(Boolean));
    p.append(kopf);
    this.renderDeskMap();
    const koerper = el('div', 'live__card live__card--body');
    p.append(koerper);
    const rechteFuss = this.renderRights();
    // Alles Weitere kommt in die zweite Karte.

    if (this.error) {
      koerper.append(el('p', 'live__error', this.error));
    }

    if (this.legs.length === 0) {
      koerper.append(el('p', 'live__note', 'Diese Verbindung hat keine Zugabschnitte.'));
      return;
    }

    // Ohne eine einzige Zuglauf-Kennung lässt sich nichts auffrischen. Die
    // Abschnitte stehen trotzdem da — mit dem, was die Suche wusste.
    if (this.legs.every((e) => !e.src)) {
      const quelle = String(this.journey.source || '').includes('mvg') ? 'der MVG' : 'der DB';
      koerper.append(el('p', 'live__note',
        `Der Fahrplan dieser Verbindung kommt von ${quelle} und liefert keine `
        + 'Zuglauf-Kennungen — gezeigt ist der Stand der Suche, er frischt '
        + 'sich nicht von selbst auf.'));
    }

    const prog = this.progress();
    if (this.gps) koerper.append(this.renderProgress(prog));

    // Der gefährdete Anschluss steht ganz oben — unterwegs ist das die
    // Information, wegen der man überhaupt hinschaut.
    if (this.risk) koerper.append(this.renderRisk());

    // GLEISWECHSEL stehen jetzt oben im Hinweisblock (renderAlerts) - mit
    // Gleis vorher und nachher, wie vorher hier.

    for (const entry of this.legs) koerper.append(this.renderLeg(entry));

    // MVG-Meldungen: nur die Überschrift, der Fließtext zum Aufklappen, und
    // ab der dritten gebündelt - siehe messageBox().
    const mvg = this.messages.map((m) => messageBox('live__msg', m.title || 'Meldung', m.description));
    koerper.append(...mvg.slice(0, 2));
    if (mvg.length > 2) {
      const mehr = bleibtOffen(el('details', 'live__msgs'), 'live-meldungen');
      mehr.append(el('summary', null,
        mvg.length === 3 ? 'eine weitere Meldung' : `${mvg.length - 2} weitere Meldungen`));
      mehr.append(...mvg.slice(2));
      koerper.append(mehr);
    }

    // Ganz unten, wie im Entwurf: was einem bei Verspätung zusteht.
    if (rechteFuss) {
      rechteFuss.classList.add('live__card', 'live__card--rights');
      p.append(rechteFuss);
    }
  }
}

// Die Methoden aus den Nachbardateien gehören zu LiveTracker - angehängt wie
// Klassenmethoden (nicht aufzählbar).
for (const [ziel, teile] of [[LiveTracker.prototype, [notifyMethods, sourcesMethods, journeyStateMethods, optionsMethods, positionMethods, glideMethods, viewMethods]], [LiveTracker, [notifyStatics, sourcesStatics, journeyStateStatics, optionsStatics, positionStatics, viewStatics]]]) {
  for (const teil of teile) {
    for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(teil))) {
      Object.defineProperty(ziel, name, { ...d, enumerable: false });
    }
  }
}
