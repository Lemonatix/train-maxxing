/**
 * Live-Verfolgung einer ausgewählten Verbindung.
 *
 * ZWEI TEILE, die unabhängig voneinander funktionieren:
 *
 * 1. ECHTZEITLAGE — für jeden Zugabschnitt wird der Lauf nachgeladen
 *    (action=traindetails über die HAFAS-Journey-ID des Abschnitts) und alle
 *    30 Sekunden aufgefrischt: Verspätung, Ist-Zeiten je Halt, Gleiswechsel,
 *    Meldungen. Für München kommen die Störungsmeldungen der MVG dazu,
 *    gefiltert auf die tatsächlich benutzten Linien.
 *
 * 2. ANSCHLUSSWACHE — aus den Ist-Zeiten wird je Umstieg ausgerechnet, ob er
 *    noch zu schaffen ist. Wird es eng oder ist er weg, lädt die App die
 *    nächsten Verbindungen ab dem Umsteigebahnhof und bietet sie zur Auswahl
 *    an; ein Klick übernimmt eine davon und verfolgt sie weiter.
 *
 * 3. MITFAHREN (GPS) — watchPosition schreibt die eigene Position auf die
 *    Karte und ordnet sie der Route zu: welcher Halt liegt hinter mir,
 *    welcher kommt als nächstes, wie weit ist es noch. Das läuft rein im
 *    Browser, es wird keine Position an den Server geschickt.
 *
 * Warum kein eigener Endpunkt für die ganze Verbindung: traindetails ist
 * serverseitig gecacht und pflegt nebenbei die Pünktlichkeitsstatistik. Ein
 * Sammelaufruf müsste die Journey-IDs durch die URL schleusen — die
 * enthalten '|' und '#' und sind hunderte Zeichen lang.
 */

import { notifyLead } from './settings.js';
import { api } from './api.js';
import { siteUrl } from './site.js';
import { wantsInbound, inboundFor, inboundText } from './inbound.js';
// sameTrain war benutzt, aber nie importiert — siehe trainPosition().
import { geometryOf, legGeometryFromRun, trainLabel, sameTrain, snapToLine, geoErrorText, nextOnLine, lineKey } from './map.js';
import { spliceJourney, bridgeOption, mergeAlternatives } from './scoring.js';
import { typeOf } from './data/trains.js';
import { affectsWindow } from './mvgTicker.js';
import { exitSideBadge, platformLabel, gleisNr } from './render.js';

const REFRESH_MS = 30_000;

/**
 * Ab wie vielen Minuten Restumsteigezeit wir Entwarnung geben.
 *
 * Unter zwei Minuten ist ein Umstieg auch bei bestem Willen Glückssache —
 * dann werden Alternativen gezeigt, ohne dass der Anschluss rechnerisch
 * schon weg sein muss.
 */
const SAFE_TRANSFER_MIN = 2;
/**
 * So kurz vor der Abfahrt wird in München nachgefragt, wenn die DB für
 * einen Abschnitt keine Ist-Zeiten hat. Der Server fragt die Auskunft des
 * MVV, sonst die MVG-Tafel (siehe MvvEfa.php). Weiter voraus ist auch
 * deren Prognose nur der Fahrplan.
 */
const MVG_FALLBACK_MIN = 30;

/** Nur solange die Verbindung noch läuft, ist Auffrischen sinnvoll. */
const STALE_AFTER_ARRIVAL_MS = 15 * 60_000;

/**
 * Fahrgastrechte, nachgelesen bei DB und SBB (2026-09):
 *
 *   - Entschädigung ab 60 Minuten Verspätung am Ziel 25 %, ab 120 Minuten
 *     50 % des Fahrpreises. So in der EU (DB, ÖBB) und in der Schweiz.
 *   - Zugbindung aufgehoben (DB): bei erwarteter Verspätung am Ziel ab 20
 *     Minuten auf innerdeutschen Reisen, ab 60 Minuten auf internationalen.
 */
const RIGHTS = [
  { min: 120, share: 50 },
  { min: 60, share: 25 },
];
const RIGHTS_LINKS = {
  de: ['DB', 'https://www.bahn.de/service/informationen-buchung/fahrgastrechte'],
  at: ['ÖBB', 'https://www.oebb.at/de/reiseplanung-services/nach-ihrer-reise/fahrgastrechte'],
  ch: ['SBB', 'https://www.sbb.ch/de/hilfe-und-kontakt/erstattung-entschaedigung/rueckerstattung/entschaedigung-bei-verspaetung.html'],
};

/** Ob Benachrichtigungen gewünscht sind - gilt über die einzelne Fahrt hinaus. */
const NOTIFY_KEY = 'train-maxxing:notify';

/**
 * Ab welcher Verspätung eine Benachrichtigung kommt, und in welchen Stufen.
 *
 * Jede Minute zu melden wäre Lärm: bei einer Verspätung, die langsam
 * anwächst, klingelte das Telefon im Halbminutentakt. Gemeldet wird deshalb
 * erst ab fünf Minuten und danach, sobald sie sich um mindestens fünf
 * Minuten geändert hat - nach oben wie nach unten (+5, +12, wieder +3).
 */
const DELAY_STEP_MIN = 5;

/**
 * Wie viele Alternativen sofort dastehen. Der Rest ist einen Tipp entfernt -
 * vier Vorschläge mit je drei Zeilen füllten auf dem Telefon den ganzen
 * Bildschirm, bevor man überhaupt sah, welcher Zug betroffen ist.
 */
const OPTIONS_VISIBLE = 2;

function readNotifyPref() {
  try { return localStorage.getItem(NOTIFY_KEY) === '1'; } catch { return false; }
}

function writeNotifyPref(on) {
  try { localStorage.setItem(NOTIFY_KEY, on ? '1' : '0'); } catch { /* privat */ }
}

/** Base64url -> Uint8Array, für den VAPID-Schlüssel beim Anmelden. */
function b64uBytes(s) {
  const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

/**
 * PUSH IN DER ANDROID-APP. Im WebView gibt es weder Notification noch
 * PushManager; die App meldet sich über das Capacitor-Plugin bei Firebase an
 * und gibt dem Server das Token als Endpunkt "fcm:<token>" (lib/Fcm.php).
 */
const pushPlugin = () => (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()
  ? window.Capacitor.Plugins?.PushNotifications : null) || null;
const nativePush = () => Boolean(pushPlugin());

let tokenPromise = null;
/** Das FCM-Token dieses Geräts; einmal je Start geholt. */
function nativeToken() {
  const pn = pushPlugin();
  if (!pn) return Promise.reject(new Error('kein Push-Plugin'));
  tokenPromise ??= new Promise((ok, fehler) => {
    const zeit = setTimeout(() => { tokenPromise = null; fehler(new Error('kein Token von Firebase')); }, 15000);
    pn.addListener('registration', (t) => { clearTimeout(zeit); ok(t.value); });
    pn.addListener('registrationError', (e) => { clearTimeout(zeit); tokenPromise = null; fehler(new Error(e?.error || 'Firebase-Anmeldung fehlgeschlagen')); });
    // Eigener Kanal mit hoher Wichtigkeit, damit die Meldung aufpoppt.
    Promise.resolve(pn.createChannel?.({ id: 'reise', name: 'Reise', description: 'Umstiege, Verspätungen, Gleiswechsel', importance: 5, vibration: true }))
      .catch(() => {})
      .then(() => pn.register());
  });
  return tokenPromise;
}

/** Erlaubnis in der App, in den Werten der Notification-API. */
async function nativePermission() {
  const pn = pushPlugin();
  let r = await pn.checkPermissions();
  if (r.receive === 'prompt' || r.receive === 'prompt-with-rationale') r = await pn.requestPermissions();
  return r.receive === 'granted' ? 'granted' : 'denied';
}

/** iPhone/iPad - und läuft die Seite als App vom Home-Bildschirm? */
const IS_IOS = typeof navigator !== 'undefined'
  && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const IS_STANDALONE = typeof window !== 'undefined'
  && (window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true);

const offeneKaesten = new Set();

/**
 * Ein <details>, das offen bleibt, wenn man es geöffnet hat. Die Verfolgung
 * wird bei jedem Auffrischen neu gebaut - ohne das klappten die gelben
 * Kästen dabei mitten im Lesen zu. Zahlen im Schlüssel zählen nicht: aus
 * "bis zu 10 Min" wird "bis zu 15 Min", und es bleibt derselbe Hinweis.
 */
export function bleibtOffen(box, name) {
  const key = String(name).replace(/\d+/g, '#').trim();
  box.open = offeneKaesten.has(key);
  box.addEventListener('toggle', () => {
    if (box.open) offeneKaesten.add(key); else offeneKaesten.delete(key);
  });
  return box;
}

/**
 * Eine Meldung, zugeklappt auf ihre Überschrift.
 *
 * DIE GELBEN KÄSTEN WAREN ZU LANG. Die MVG schickt zu jeder Störung einen
 * Fließtext mit - Ursache, betroffene Halte, Ersatzverkehr, Umleitungen,
 * oft mehrere Absätze. Der stand vollständig in der Verfolgung, und auf dem
 * Telefon schob eine einzige Meldung die Zugabschnitte aus dem Bild. Jetzt
 * steht nur die Überschrift da (höchstens zwei Zeilen); der Rest ist einen
 * Tipp entfernt.
 *
 * @param {string} cls    CSS-Klasse des Kastens
 * @param {string} title  immer sichtbar
 * @param {string} [body] aufklappbar
 */
function messageBox(cls, title, body) {
  const text = (body || '').trim();
  if (!text || text === title) {
    const p = el('p', cls);
    p.append(el('span', 'live__msg-title', title));
    return p;
  }
  const box = bleibtOffen(el('details', `${cls} live__msg--more`), `${cls}|${title}`);
  const sum = el('summary', null);
  sum.append(el('span', 'live__msg-title', title));
  box.append(sum);
  box.append(el('p', 'live__msg-text', text));
  return box;
}

const el = (tag, className, text) => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
};

const fmtTime = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
};

/** Entfernung zweier Punkte in Metern. */
function distance(aLat, aLon, bLat, bLon) {
  const R = 6371000;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

/**
 * Woran man einen VERSPÄTUNGS- ODER AUSFALLGRUND erkennt ("Reparatur am
 * Zug", "Verspätung eines vorausfahrenden Zuges"). Auch tripsView.js.
 */
export const GRUND_RE = /verspät|störung|reparatur|bauarbeit|personal|bereitstellung|polizei|notarzt|unwetter|signal|weiche|stellwerk|vorausfahrend|verzögerung|unbefugt|feuerwehr|sperrung|\btiere?\b|baum|oberleitung/iu;

/** Gründe von der Abfahrtstafel, je Zug fünf Minuten gemerkt. */
const tafelGruende = new Map();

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
   * Die Fahrt teilen.
   *
   * Die Verbindung geht an den eigenen Server (sie ist zu groß für eine
   * Adresse) und kommt unter einer zufälligen Kennung zurück. Der Link
   * öffnet beim Empfänger dieselbe Verfolgung; die Echtzeit holt sich dessen
   * Browser selbst. Auf dem Telefon öffnet sich das Teilen-Menü, sonst
   * landet Text und Link in der Zwischenablage.
   */
  async share() {
    if (!this.journey) return;
    this.shareState = 'teile …';
    this.render();
    try {
      const res = await api.share(this.journey);
      // Auf die Website, nicht auf die eigene Adresse: in der App wäre das
      // "localhost" (siehe site.js).
      const url = new URL(siteUrl());
      url.searchParams.set('live', res.id);
      const text = this.shareText();
      if (navigator.share) {
        try {
          await navigator.share({ title: 'Meine Fahrt', text, url: url.href });
          this.shareState = 'geteilt';
        } catch (err) {
          // Abgebrochen ist kein Fehler; der Link ist trotzdem angelegt.
          if (err?.name !== 'AbortError') throw err;
          this.shareState = null;
        }
      } else {
        await navigator.clipboard.writeText(`${text}
${url.href}`);
        this.shareState = 'Link kopiert';
      }
    } catch (err) {
      this.shareState = null;
      this.error = `Teilen ging nicht: ${err.message}`;
    }
    this.render();
    // Nach ein paar Sekunden wieder der normale Knopf.
    setTimeout(() => { if (this.shareState !== 'teile …') { this.shareState = null; this.render(); } }, 4000);
  }

  /**
   * Der Satz zum Link: wo man ist, wann man ankommt.
   * "Unterwegs nach Frankfurt(Main)Hbf mit ICE 724, Ankunft 12:07 (+4 min)."
   */
  shareText() {
    const trains = this.legs;
    const letzter = trains[trains.length - 1];
    const ziel = letzter?.leg.to?.name || '';
    const jetzt = this.currentEntry() || trains.find((e) =>
      Date.parse(e.leg.departureReal || e.leg.departure || '') > Date.now()) || trains[0];
    const an = letzter ? LiveTracker.legTime(letzter, 'arrival') : null;
    const delay = this.destinationDelay();
    const zeit = an ? fmtTime(new Date(an.at).toISOString()) : fmtTime(this.journey.arrival);
    return `Unterwegs nach ${ziel}`
      + (jetzt ? ` mit ${trainLabel(jetzt.leg)}` : '')
      + (zeit ? `, Ankunft ${zeit}` : '')
      + (delay && delay > 0 ? ` (+${delay} min)` : '')
      + '. Live mitverfolgen:';
  }

  /** Kann dieser Browser überhaupt benachrichtigen? */
  static canNotify() {
    if (nativePush()) return true;
    return typeof window !== 'undefined' && 'Notification' in window && window.isSecureContext;
  }

  /**
   * Kann er es auch bei gesperrtem Bildschirm (Web Push)? Auf dem iPhone nur
   * als App vom Home-Bildschirm - in Safari selbst fehlt der PushManager.
   */
  static canPush() {
    if (nativePush()) return true;
    return LiveTracker.canNotify() && 'serviceWorker' in navigator && 'PushManager' in window;
  }

  /**
   * Beim Server für Push anmelden und ihm die Fahrt geben.
   *
   * @param {boolean} confirm eine Bestätigung schicken lassen (nur beim
   *   Einschalten - dann sieht man gleich, dass es ankommt)
   * @returns {Promise<boolean>} ob es geklappt hat
   */
  async enablePush(confirm = false) {
    if (!LiveTracker.canPush() || !this.journey) return false;
    if (nativePush()) {
      try {
        const token = await nativeToken();
        const res = await api.pushSubscribe({ subscription: { endpoint: 'fcm:' + token }, journey: this.journey, confirm, lead: notifyLead() });
        this.push = { on: true, running: Boolean(res.running) };
        return true;
      } catch (err) {
        console.warn('[push]', err);
        this.push = { on: false, running: false };
        return false;
      }
    }
    try {
      const { key, running } = await api.pushKey();
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, nein) => setTimeout(() => nein(new Error('kein Service Worker')), 6000)),
      ]);
      let sub = await reg.pushManager.getSubscription();
      // Mit einem anderen Serverschlüssel angemeldet (neu erzeugt): neu anmelden.
      const alt = sub?.options?.applicationServerKey;
      if (sub && alt && btoa(String.fromCharCode(...new Uint8Array(alt))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== key) {
        await sub.unsubscribe();
        sub = null;
      }
      if (!sub) {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(key) });
      }
      const res = await api.pushSubscribe({ subscription: sub.toJSON(), journey: this.journey, confirm, lead: notifyLead() });
      this.push = { on: true, running: Boolean(res.running ?? running) };
      return true;
    } catch (err) {
      console.warn('[push]', err);
      this.push = { on: false, running: false };
      return false;
    }
  }

  /** Beim Server abmelden - die Anmeldung im Browser bleibt für das nächste Mal. */
  async disablePush() {
    const war = this.push?.on;
    this.push = { on: false, running: false };
    if (!war || !LiveTracker.canPush()) return;
    if (nativePush()) {
      try { await api.pushUnsubscribe('fcm:' + await nativeToken()); } catch { /* räumt der Server auf */ }
      return;
    }
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) await api.pushUnsubscribe(sub.endpoint);
    } catch { /* der Server räumt nach der Ankunft ohnehin auf */ }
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

  /**
   * Die Zugabschnitte einer Verbindung.
   *
   * ALLE, nicht nur die mit `jid`. Die Kennung braucht es, um den Zuglauf
   * bei HAFAS nachzuladen — sie fehlt aber, wenn der Fahrplan von der DB kam
   * (bei Nahverkehrshalten, die die ÖBB nicht kennt, der Regelfall). Vorher
   * war die Verfolgung dort komplett abgeschaltet: kein Knopf, keine Anzeige,
   * obwohl die DB Ist-Zeiten schon in der Suchantwort mitliefert. Jetzt zeigt
   * der Abschnitt, was bekannt ist, und aufgefrischt wird, was sich
   * auffrischen lässt — siehe refresh().
   */
  static trackableLegs(journey) {
    return (journey.legs || []).filter((l) => l.mode === 'train');
  }

  /**
   * Woher kommt die Echtzeit für diesen Abschnitt?
   *
   * DREI QUELLEN, in dieser Reihenfolge:
   *   hafas - der Zuglauf über die jid; Fernverkehr, Regionalzug, S-Bahn.
   *   db    - der Zuglauf bei der DB (`dbJourneyId`). Kommt der Fahrplan von
   *           der DB, ist das die einzige Kennung - in München bei U-Bahn,
   *           Tram und Bus der Normalfall.
   *   mvg   - für Abschnitte aus der MVG-Verbindungssuche: die Abfahrtstafel
   *           an Ein- und Ausstieg, siehe Mvg::trip().
   * Vorher kannte die Verfolgung nur die erste. Eine U-Bahn stand deshalb
   * immer mit "keine Echtzeitdaten" da.
   */
  static sourceOf(leg) {
    if (leg.jid) return 'hafas';
    if (leg.dbJourneyId) return 'db';
    const mvg = (id) => String(id || '').startsWith('mvg:');
    if (mvg(leg.from?.id) && mvg(leg.to?.id) && leg.line) return 'mvg';
    return null;
  }

  /**
   * Ist-Zeiten der DB in einen Zuglauf von HAFAS einsetzen - außer an
   * Halten in Österreich und der Schweiz, wo ÖBB und SBB selbst messen.
   * Die Verspätung des Laufs ist danach die am nächsten Halt.
   */
  static withDbTimes(run, db) {
    const nachId = new Map((db.stops || []).map((s) => [String(s.id), s]));
    const stops = (run.stops || []).map((s) => {
      // Österreich (81…) und die Schweiz (85…) messen selbst; überall sonst
      // rechnet die DB weiter (auch in die Niederlande hinein).
      const d = /^8[15]\d{5}$/.test(String(s.id)) ? null : nachId.get(String(s.id));
      if (!d || (d.arrivalReal == null && d.departureReal == null)) return s;
      return { ...s, arrivalReal: d.arrivalReal ?? s.arrivalReal, departureReal: d.departureReal ?? s.departureReal, delay: d.delay ?? s.delay };
    });
    const jetzt = Date.now();
    let delay = run.delay;
    for (const s of stops) {
      if (typeof s.delay !== 'number') continue;
      delay = s.delay;
      const wann = Date.parse(s.arrivalReal || s.departureReal || s.arrival || s.departure || '');
      if (wann > jetzt) break;
    }
    // DIE MELDUNGEN DER DB DAZU: Sie nennt oft den Grund ("Unbefugte
    // Personen auf der Strecke"), wo HAFAS für denselben Zug nichts hat -
    // ICE 919 stand mit +49 ohne Grund in "Wichtig für deine Reisen".
    const messages = [...(run.messages || [])];
    const text = (m) => (typeof m === 'string' ? m : m?.text) || '';
    const da = new Set(messages.map(text));
    for (const m of db.messages || []) {
      if (text(m) && !da.has(text(m))) { da.add(text(m)); messages.push(m); }
    }
    return { ...run, stops, delay, messages };
  }

  /** Den Zuglauf eines Abschnitts aus seiner Quelle holen. */
  static async fetchRun(entry) {
    const leg = entry.leg;
    if (entry.src === 'hafas') {
      const res = await api.trainDetails(entry.jid);
      // DIE DB HAT IN DEUTSCHLAND DAS LETZTE WORT. Die Münchner S-Bahn kennt
      // HAFAS oft nur nach Fahrplan, und manchmal hinkt die ÖBB der DB weit
      // hinterher: NJ 420 stand dort mit +4 in Würzburg, die DB sagte +62
      // (technische Störung). Hat der Abschnitt eine DB-Kennung, gelten an
      // deutschen Halten die Ist-Zeiten der DB.
      if (leg.dbJourneyId) {
        try {
          const db = await api.trainRun({ db: leg.dbJourneyId });
          if (db.train?.hasRealtime) {
            if (!res.train?.hasRealtime) {
              // Auch dann zählt in Belgien die SNCB (iRail) vor der DB.
              await LiveTracker.addNeighbours(leg, db);
              return db;
            }
            res.train = LiveTracker.withDbTimes(res.train, db.train);
          }
        } catch { /* dann eben der Stand von HAFAS */ }
      }
      // DER SCHWEIZER TEIL: die Prognose der SBB - über OJP, wenn der Server
      // einen Schlüssel hat, sonst über opendata.ch -, eingesetzt in den
      // Zuglauf von HAFAS. Die Zugnummer findet den Zug auf der Tafel
      // sicherer als Gattung und Minute.
      //
      // Vorher nur, wenn HAFAS gar keine Echtzeit hatte UND Ein- wie
      // Ausstieg in der Schweiz lagen. Ein ECE München-Zürich fiel damit
      // durch - und mit ihm der Zusatzhalt in Wil SG, den er nach einem
      // Personenunfall einlegte: die SBB kannte ihn, HAFAS und die DB nicht.
      const teil = LiveTracker.swissSection(leg, res.train);
      if (teil) {
        try {
          const sbb = await api.trainRun({
            chFrom: teil.from.id, chTo: teil.to.id, cat: leg.category || '',
            num: /^\d{1,6}$/.test(String(leg.trainNumber || '')) ? leg.trainNumber : '',
            dir: leg.direction || '', dep: teil.from.departure, arr: teil.to.arrival,
          });
          if (sbb.train?.hasRealtime) {
            res.train = LiveTracker.withPrognosis(res.train, teil, sbb.train);
          }
        } catch { /* dann eben der Stand von HAFAS */ }
      }
      await LiveTracker.addNeighbours(leg, res);
      return res;
    }
    if (entry.src === 'db') {
      const res = await api.trainRun({ db: leg.dbJourneyId });
      await LiveTracker.addNeighbours(leg, res);
      // DIE U6 UND ANDERE OHNE PROGNOSE BEI DER DB: kurz vor der Abfahrt
      // wissen MVV und MVG am Einstieg mehr. Zugeordnet wird über die
      // Koordinaten - der Abschnitt kennt nur DB-Halte.
      if (!res.train?.hasRealtime && LiveTracker.wantsMvgFallback(leg)) {
        try {
          const mvg = await api.trainRun({
            mvgFrom: `@${leg.from.lat},${leg.from.lon}`, mvgTo: `@${leg.to.lat},${leg.to.lon}`,
            line: LiveTracker.mvgLine(leg), dep: leg.departure, arr: leg.arrival,
            fromName: leg.from.name, toName: leg.to.name,
          });
          if (mvg.train?.hasRealtime) res.train = LiveTracker.withMvgRealtime(res.train, leg, mvg.train);
        } catch { /* dann eben der Fahrplan */ }
      }
      return res;
    }

    const res = await api.trainRun({
      mvgFrom: String(leg.from.id).slice(4), mvgTo: String(leg.to.id).slice(4),
      line: leg.line, dep: leg.departure, arr: leg.arrival,
      fromName: leg.from.name, toName: leg.to.name,
    });
    // Die MVV liefert den ganzen Lauf mit Prognose je Halt - der gilt so.
    // Die MVG (Rückfall) meldet nur Ein- und Ausstieg: dann kommen die Halte
    // dazwischen aus der Verbindung, verschoben um die gemeldete Verspätung -
    // so bleiben Halteliste und Zugposition auf der Karte vollständig.
    if ((res.train?.stops || []).length > 2) return res;
    res.train = { ...res.train, stops: LiveTracker.mergeStops(leg.stops || [], res.train) };
    return res;
  }

  /**
   * Echtzeit der Länder ohne eigene HAFAS-Echtzeit: Belgien, Frankreich,
   * Niederlande, Großbritannien. Je Land höchstens eine Anfrage, und nur, wenn
   * der Abschnitt dort mindestens zweimal hält.
   */
  static async addNeighbours(leg, res) {
    await LiveTracker.addBelgium(leg, res);
    await LiveTracker.addFrance(leg, res);
    await LiveTracker.addNetherlands(leg, res);
    await LiveTracker.addGreatBritain(leg, res);
  }

  /**
   * DER BRITISCHE TEIL: Ist- und erwartete Zeiten, Gleis am Einstieg und
   * Ausfälle von National Rail (GreatBritainDarwin.php). Gefragt wird mit
   * der Lage von Ein- und Ausstieg und der Planabfahrt; HAFAS-Zugnummern
   * kennt Darwin nicht. Ohne Schlüssel auf dem Server bleibt alles, wie es ist.
   */
  static async addGreatBritain(leg, res) {
    const teil = LiveTracker.countrySection(leg, res?.train, LiveTracker.isBritish);
    const pt = (s) => (s?.lat != null && s?.lon != null ? `${s.lat},${s.lon}` : '');
    if (!teil || !pt(teil.to)) return;
    const ab = LiveTracker.britishAnchor(res.train, teil, Date.now());
    if (!ab || !pt(ab)) return;
    try {
      const gb = await api.trainRun({ gbFrom: pt(ab), gbTo: pt(teil.to), dep: ab.departure });
      if (gb.train?.hasRealtime) {
        res.train = LiveTracker.withCountryTimes(res.train, { from: ab, to: teil.to }, gb.train, LiveTracker.isBritish, 'National Rail');
      }
    } catch { /* ohne Schlüssel oder bei Störung: Stand von HAFAS */ }
  }

  /**
   * Wo National Rail gefragt wird: am Einstieg, solange dessen Abfahrt
   * höchstens 100 Minuten zurückliegt. Die Tafel reicht nur zwei Stunden
   * zurück; bei längeren Fahrten nimmt der erste britische Halt danach, der
   * noch im Fenster liegt, den Platz des Einstiegs ein. Er kennt denselben
   * Zug mit den Halten bis zum Ausstieg.
   */
  static britishAnchor(run, teil, jetzt) {
    const grenze = jetzt - 100 * 60_000;
    const frisch = (s) => s?.departure && Date.parse(s.departure) >= grenze;
    if (frisch(teil.from)) return teil.from;
    const stops = run?.stops || [];
    const b = stops.indexOf(teil.to);
    for (let i = stops.indexOf(teil.from) + 1; i >= 1 && i < b; i++) {
      const s = stops[i];
      if (LiveTracker.isBritish(s) && !s.cancelled && s.lat != null && frisch(s)) return s;
    }
    return null;
  }

  /** Halt in Großbritannien? HAFAS schreibt das Land dazu, die DB nur die UIC-Nummer (70…). */
  static isBritish(s) {
    return s?.country === 'gb' || /^70\d{5}$/.test(String(s?.id || ''));
  }

  /**
   * DER NIEDERLÄNDISCHE TEIL: Ist-Zeiten, Gleise und Ausfälle der NS, dazu
   * die GPS-Position des Zuges (NetherlandsNs.php). Braucht einen Schlüssel
   * auf dem Server; ohne antwortet er mit 400, dann bleibt alles, wie es ist.
   */
  static async addNetherlands(leg, res) {
    const teil = LiveTracker.countrySection(leg, res?.train, LiveTracker.isDutch);
    const num = String(leg.trainNumber || '');
    if (!teil || !/^\d{1,6}$/.test(num) || !teil.from.departure) return;
    try {
      const nl = await api.trainRun({ nlNum: num, dep: teil.from.departure });
      if (nl.train?.hasRealtime) {
        res.train = LiveTracker.withCountryTimes(res.train, teil, nl.train, LiveTracker.isDutch, 'NS');
      }
    } catch { /* ohne Schlüssel oder bei Störung: Stand von HAFAS oder der DB */ }
  }

  /** Halt in den Niederlanden? HAFAS und DB nutzen dort beide die UIC-Nummer (84…). */
  static isDutch(s) {
    return s?.country === 'nl' || /^84\d{5}$/.test(String(s?.id || ''));
  }

  /**
   * DER FRANZÖSISCHE TEIL: HAFAS kennt französische Züge nur nach Fahrplan.
   * Die Echtzeit der SNCF kommt aus ihrem offenen GTFS-RT-Feed
   * (FranceSncf.php), gefunden über Zugnummer und Planabfahrt am ersten
   * französischen Halt. Ändert `res.train` an Ort und Stelle.
   */
  static async addFrance(leg, res) {
    const teil = LiveTracker.frenchSection(leg, res?.train);
    const num = String(leg.trainNumber || '');
    if (!teil || !/^\d{1,6}$/.test(num) || !teil.from.departure) return;
    try {
      const fr = await api.trainRun({ frNum: num, dep: teil.from.departure });
      if (fr.train?.hasRealtime) res.train = LiveTracker.withFrenchTimes(res.train, teil, fr.train);
    } catch { /* dann eben der Stand von HAFAS oder der DB */ }
  }

  /** Halt in Frankreich? HAFAS schreibt das Land dazu, die DB nur die UIC-Nummer (87…). */
  static isFrench(s) {
    return s?.country === 'fr' || /^87\d{5}$/.test(String(s?.id || ''));
  }

  static frenchSection(leg, run) {
    return LiveTracker.countrySection(leg, run, LiveTracker.isFrench);
  }

  /**
   * Die Ist-Zeiten der SNCF in einen Zuglauf einsetzen. Zugeordnet wird
   * über die UIC-Nummer (Läufe der DB) oder über die Planzeit (HAFAS
   * nummeriert französische Bahnhöfe eigen: Paris Est ist dort 8700011,
   * bei der SNCF 8711300). In Frankreich gelten die Zeiten der SNCF.
   */
  static withFrenchTimes(run, teil, fr) {
    return LiveTracker.withCountryTimes(run, teil, fr, LiveTracker.isFrench, 'SNCF (transport.data.gouv.fr)');
  }

  /**
   * Ist-Zeiten einer Landesquelle (SNCF, NS, National Rail) in einen
   * Zuglauf einsetzen, an den Halten, für die `inLand` gilt. Zugeordnet über
   * die Kennung, sonst über die Lage, sonst über die Planzeit. Wo die Quelle etwas weiß, gilt ihr Wert, auch
   * vor dem der DB; Halte im eigenen Abschnitt ohne Meldung werden um die
   * Verspätung verschoben. Eine GPS-Position der Quelle geht mit.
   */
  static withCountryTimes(run, teil, quelle, inLand, name) {
    const stops = run?.stops || [];
    const gleich = (a, b) => a && b && Math.abs(Date.parse(a) - Date.parse(b)) <= 60_000;
    // Unter 600 m: derselbe Bahnhof, auch wenn die Quelle ihn anders nennt
    // (National Rail kennt nur CRS-Codes, HAFAS eigene Nummern).
    const nah = (g, s) => s?.lat != null && g?.lat != null
      && Math.hypot((s.lat - g.lat) * 111320, (s.lon - g.lon) * 111320 * Math.cos(s.lat * Math.PI / 180)) < 600;
    const finde = (s) => (quelle.stops || []).find((g) => g.id && String(g.id) === String(s.id))
      ?? (quelle.stops || []).find((g) => nah(g, s))
      ?? (quelle.stops || []).find((g) => gleich(g.departure, s.departure) || gleich(g.arrival, s.arrival));
    const a = stops.indexOf(teil.from);
    const b = stops.indexOf(teil.to);
    const delay = Number.isFinite(quelle.delay) ? quelle.delay : null;
    const shift = (iso) => (iso && delay !== null ? new Date(Date.parse(iso) + delay * 60000).toISOString() : null);
    const neu = stops.map((s, i) => {
      if (!inLand(s)) return s;
      const g = finde(s);
      if (g && (g.arrivalReal || g.departureReal || g.cancelled)) {
        return { ...s,
          arrivalReal: (s.arrival && g.arrivalReal) || s.arrivalReal,
          departureReal: (s.departure && g.departureReal) || s.departureReal,
          delay: Number.isFinite(g.delay) ? g.delay : s.delay,
          platform: g.platform ?? s.platform,
          cancelled: Boolean(s.cancelled || g.cancelled) };
      }
      if (a >= 0 && b > a && i > a && i < b) {
        return { ...s, arrivalReal: s.arrivalReal ?? shift(s.arrival), departureReal: s.departureReal ?? shift(s.departure) };
      }
      return s;
    });
    const jetzt = Date.now();
    let d = run?.delay;
    for (const s of neu) {
      if (typeof s.delay !== 'number') continue;
      d = s.delay;
      const wann = Date.parse(s.arrivalReal || s.departureReal || s.arrival || s.departure || '');
      if (wann > jetzt) break;
    }
    return {
      ...run, stops: neu, hasRealtime: true, delay: d ?? delay,
      cancelled: Boolean(run?.cancelled || quelle.cancelled),
      realtimeSource: run?.hasRealtime && run?.realtimeSource ? `${run.realtimeSource}, ${name}` : name,
      gpsPosition: quelle.gpsPosition ?? run?.gpsPosition,
      // Gründe der Quelle (National Rail) zu den Meldungen, ohne Doppelte.
      messages: [...(run?.messages || []), ...(quelle.messages || []).filter((m) => m?.text
        && !(run?.messages || []).some((x) => (typeof x === 'string' ? x : x?.text) === m.text))],
    };
  }


  /**
   * DER BELGISCHE TEIL: HAFAS kennt belgische Züge nur nach Fahrplan. Die
   * Echtzeit der SNCB kommt über iRail (BelgiumIrail.php) und wird in den
   * Zuglauf eingesetzt, wie bei der Schweiz. Gefragt wird mit der Lage von
   * Ein- und Ausstieg, weil HAFAS und iRail die Bahnhöfe verschieden
   * nummerieren (8800004 und 8814001 sind beide Bruxelles-Midi).
   * Ändert `res.train` an Ort und Stelle; Fehler lassen den Lauf, wie er ist.
   */
  static async addBelgium(leg, res) {
    const teil = LiveTracker.belgianSection(leg, res?.train);
    const pt = (s) => (s?.lat != null && s?.lon != null ? `${s.lat},${s.lon}` : '');
    if (!teil || !pt(teil.from) || !pt(teil.to)) return;
    try {
      const be = await api.trainRun({
        beFrom: pt(teil.from), beTo: pt(teil.to),
        num: /^\d{1,6}$/.test(String(leg.trainNumber || '')) ? leg.trainNumber : '',
        dep: teil.from.departure, arr: teil.to.arrival,
      });
      if (be.train?.hasRealtime) res.train = LiveTracker.withBelgianTimes(res.train, teil, be.train);
    } catch { /* dann eben der Stand von HAFAS oder der DB */ }
  }

  /** Halt in Belgien? HAFAS schreibt das Land dazu, die DB nur die UIC-Nummer (88…). */
  static isBelgian(s) {
    return s?.country === 'be' || /^88\d{5}$/.test(String(s?.id || ''));
  }

  /** Wie swissSection(), für Belgien. */
  static belgianSection(leg, run) {
    return LiveTracker.countrySection(leg, run, LiveTracker.isBelgian);
  }

  /**
   * Die Ist-Zeiten von iRail in einen Zuglauf einsetzen. Zugeordnet wird
   * über die Lage (unter 600 m). Wo iRail Ist-Zeiten hat, gelten die, auch
   * vor denen der DB: die SNCB misst in Belgien selbst. Belgische Halte im
   * eigenen Abschnitt, die iRail nicht nennt (bei der Tafel-Abfrage alle
   * zwischen Ein- und Ausstieg), werden um die Verspätung verschoben.
   */
  static withBelgianTimes(run, teil, be) {
    const stops = run?.stops || [];
    const nah = (s, g) => s?.lat != null && g?.lat != null
      && Math.hypot((s.lat - g.lat) * 111320, (s.lon - g.lon) * 111320 * Math.cos(s.lat * Math.PI / 180)) < 600;
    const a = stops.indexOf(teil.from);
    const b = stops.indexOf(teil.to);
    const delay = Number.isFinite(be.delay) ? be.delay : null;
    const shift = (iso) => (iso && delay !== null ? new Date(Date.parse(iso) + delay * 60000).toISOString() : null);
    const neu = stops.map((s, i) => {
      if (!LiveTracker.isBelgian(s)) return s;
      const g = (be.stops || []).find((x) => nah(s, x));
      if (g) {
        return { ...s,
          arrivalReal: (s.arrival && g.arrivalReal) || s.arrivalReal,
          departureReal: (s.departure && g.departureReal) || s.departureReal,
          delay: Number.isFinite(g.delay) ? g.delay : s.delay,
          platform: g.platform ?? s.platform,
          cancelled: Boolean(s.cancelled || g.cancelled) };
      }
      if (a >= 0 && b > a && i > a && i < b) {
        return { ...s, arrivalReal: s.arrivalReal ?? shift(s.arrival), departureReal: s.departureReal ?? shift(s.departure) };
      }
      return s;
    });
    // Die Verspätung des Laufs: die am nächsten Halt, wie in withDbTimes().
    const jetzt = Date.now();
    let d = run?.delay;
    for (const s of neu) {
      if (typeof s.delay !== 'number') continue;
      d = s.delay;
      const wann = Date.parse(s.arrivalReal || s.departureReal || s.arrival || s.departure || '');
      if (wann > jetzt) break;
    }
    return {
      ...run, stops: neu, hasRealtime: true, delay: d ?? delay,
      cancelled: Boolean(run?.cancelled || be.cancelled),
      realtimeSource: run?.hasRealtime && run?.realtimeSource ? `${run.realtimeSource}, iRail (SNCB)` : 'iRail (SNCB)',
    };
  }

  /**
   * Der Teil des eigenen Abschnitts in einem Land (`test` prüft den Halt):
   * vom ersten Halt dort mit Abfahrt bis zum letzten mit Ankunft. null,
   * wenn der Zug dort nicht mindestens zweimal hält.
   */
  static countrySection(leg, run, test) {
    const stops = run?.stops || [];
    let [von, bis] = LiveTracker.ownSection(leg, stops);
    if (von < 0) [von, bis] = [0, stops.length - 1];
    let a = -1;
    let b = -1;
    for (let i = von; i <= bis; i++) {
      if (!test(stops[i]) || stops[i].cancelled) continue;
      if (a < 0 && stops[i].departure && i < bis) a = i;
      if (stops[i].arrival && i > von) b = i;
    }
    return a >= 0 && b > a ? { from: stops[a], to: stops[b] } : null;
  }

  /**
   * Der Teil des eigenen Abschnitts, der in der Schweiz liegt: vom ersten
   * Schweizer Halt mit Abfahrt bis zum letzten mit Ankunft. null, wenn der
   * Zug dort nicht mindestens zweimal hält.
   *
   * @returns {?{from: object, to: object}} Halte aus `run.stops`
   */
  static swissSection(leg, run) {
    return LiveTracker.countrySection(leg, run, (s) => /^85\d{5}$/.test(String(s?.id || '')));
  }


  /**
   * Lohnt die MVG-Tafel für diesen Abschnitt? Nur im Raum München (wie
   * Mvg::inArea()) und nur kurz vor bis kurz nach der Abfahrt.
   */
  static wantsMvgFallback(leg, now = Date.now()) {
    const { lat, lon } = leg.from || {};
    const zu = leg.to || {};
    const imNetz = (a, o) => a >= 47.85 && a <= 48.45 && o >= 11.10 && o <= 12.10;
    if (lat == null || lon == null || zu.lat == null || zu.lon == null) return false;
    if (!imNetz(lat, lon) || !imNetz(zu.lat, zu.lon)) return false;
    const ab = Date.parse(leg.departure || '');
    return Number.isFinite(ab) && ab - now < MVG_FALLBACK_MIN * 60_000 && now - ab < 15 * 60_000
      && LiveTracker.mvgLine(leg) !== '';
  }

  /** Die Linie, wie die MVG sie schreibt: "U6", "182", "S8" - nicht "Bus 182". */
  static mvgLine(leg) {
    if (leg.line) return String(leg.line);
    return String(leg.name || '').replace(/^(Bus|STR|Tram)\s+/i, '').trim();
  }

  /**
   * Die Ist-Zeiten der MVG in den Lauf der DB einsetzen. Der Einstieg
   * bekommt die gemeldete Abfahrt, der Ausstieg die gemeldete (oder
   * hochgerechnete) Ankunft, und die Halte dazwischen werden um die
   * Verspätung am Einstieg verschoben - der Rest des Laufs bleibt Fahrplan.
   */
  static withMvgRealtime(run, leg, mvg) {
    const stops = (run?.stops || []).map((s) => ({ ...s }));
    const finde = (p) => stops.findIndex((s) => (p?.id && String(s.id) === String(p.id)) || s.name === p?.name);
    const von = finde(leg.from);
    const bis = finde(leg.to);
    // Die MVV liefert inzwischen den GANZEN Lauf, nicht nur Ein- und
    // Ausstieg - die beiden also suchen, nicht den ersten und letzten nehmen.
    // Gefunden über die Lage: die MVV schreibt "Freimann", die DB
    // "Freimann, München".
    const nah = (s, p) => s?.lat != null && p?.lat != null
      && Math.hypot((s.lat - p.lat) * 111320, (s.lon - p.lon) * 111320 * Math.cos(p.lat * Math.PI / 180)) < 250;
    const mStops = mvg.stops || [];
    const mFinde = (p, fallback) => mStops.find((s) => nah(s, p) || s.name === p?.name) ?? fallback;
    const ein = mFinde(leg.from, mStops.length === 2 ? mStops[0] : undefined);
    const aus = mFinde(leg.to, mStops.length === 2 ? mStops[1] : undefined);
    const delay = Number.isFinite(mvg.delay) ? mvg.delay : 0;
    const plus = (iso) => (iso ? new Date(Date.parse(iso) + delay * 60_000).toISOString() : null);
    if (von >= 0 && bis > von) {
      for (let i = von; i <= bis; i++) {
        const s = stops[i];
        s.arrivalReal = s.arrivalReal ?? plus(s.arrival);
        s.departureReal = s.departureReal ?? plus(s.departure);
        s.delay = s.delay ?? delay;
      }
      if (ein?.departureReal) stops[von].departureReal = ein.departureReal;
      if (aus?.arrivalReal) stops[bis].arrivalReal = aus.arrivalReal;
      if (ein?.platform) stops[von].platform = ein.platform;
    }
    return {
      ...run,
      stops,
      hasRealtime: true,
      delay,
      realtimeSource: mvg.source === 'mvv' ? 'MVV' : 'MVG',
      cancelled: Boolean(run?.cancelled || mvg.cancelled),
      messages: [...(run?.messages || []), ...(mvg.messages || [])],
    };
  }

  /**
   * Einen Zuglauf von HAFAS um die Schweizer Prognose ergänzen.
   *
   * Die Prognose gilt für Ein- und Ausstieg; die Halte dazwischen werden
   * um die Verspätung verschoben, der Rest des Laufs bleibt, wie er ist.
   * Kommt sie von OJP, kennt sie jeden Halt dazwischen einzeln (`sbb.stops`,
   * über die UIC-Nummer zugeordnet) - dann gelten deren Zeiten.
   */
  static withPrognosis(run, leg, sbb) {
    const stops = run?.stops || [];
    const idx = (place) => stops.findIndex((s) => String(s.id) === String(place?.id));
    const a = idx(leg.from);
    const b = idx(leg.to);
    const delay = Number.isFinite(sbb.delay) ? sbb.delay : null;
    const shift = (iso) => (iso && delay !== null ? new Date(Date.parse(iso) + delay * 60000).toISOString() : null);
    const genau = new Map((sbb.stops || []).filter((s) => s.id).map((s) => [String(s.id), s]));
    // Was HAFAS schon an Ist-Zeit hat, bleibt, wo die SBB nichts Genaueres
    // weiß - verschoben wird nur, was sonst leer bliebe.
    const neu = stops.map((s, i) => {
      const g = genau.get(String(s.id));
      if (i === a) {
        return { ...s, departureReal: sbb.departureReal ?? s.departureReal ?? shift(s.departure),
          platform: sbb.platformFrom ?? s.platform };
      }
      if (i === b) {
        return { ...s, arrivalReal: sbb.arrivalReal ?? g?.arrivalReal ?? s.arrivalReal ?? shift(s.arrival),
          platform: sbb.platformTo ?? s.platform };
      }
      if (a >= 0 && b > a && i > a && i < b) {
        return g
          ? { ...s, departureReal: g.departureReal ?? s.departureReal ?? shift(s.departure),
            arrivalReal: g.arrivalReal ?? s.arrivalReal ?? shift(s.arrival),
            platform: g.platform ?? s.platform, cancelled: g.cancelled || s.cancelled }
          : { ...s, departureReal: s.departureReal ?? shift(s.departure), arrivalReal: s.arrivalReal ?? shift(s.arrival) };
      }
      return s;
    });
    // HALTE, DIE NUR DIE SBB KENNT: außerplanmäßige Halte stehen in keinem
    // Fahrplan, also auch nicht im Zuglauf von HAFAS. Sie kommen nach der
    // Zeit an ihre Stelle zwischen Ein- und Ausstieg des Schweizer Teils.
    let messages = run?.messages;
    if (a >= 0 && b > a) {
      const bekannt = new Set(stops.map((s) => String(s.id || '')));
      const zeitVon = (s) => Date.parse(s.arrival || s.departure || s.arrivalReal || s.departureReal || '');
      for (const g of sbb.stops || []) {
        if (!g.id || bekannt.has(String(g.id))) continue;
        const t = zeitVon(g);
        if (!Number.isFinite(t)) continue;
        const ende = neu.findIndex((s) => String(s.id) === String(leg.to?.id));
        let pos = neu.findIndex((s, i) => i > a && i <= ende && zeitVon(s) > t);
        if (pos < 0) pos = ende;
        if (pos <= a) continue;
        neu.splice(pos, 0, {
          id: String(g.id), name: g.name, country: 'ch', lat: null, lon: null,
          arrival: g.arrival ?? null, arrivalReal: g.arrivalReal ?? null,
          departure: g.departure ?? null, departureReal: g.departureReal ?? null,
          platform: g.platform ?? null, cancelled: Boolean(g.cancelled), extra: true,
        });
        bekannt.add(String(g.id));
        // Meldungen tragen Haltindizes - die dahinter rücken eins weiter.
        messages = (messages || []).map((m) => (typeof m === 'object' && m ? {
          ...m,
          from: Number.isInteger(m.from) && m.from >= pos ? m.from + 1 : m.from,
          to: Number.isInteger(m.to) && m.to >= pos ? m.to + 1 : m.to,
        } : m));
      }
    }

    return {
      ...run, stops: neu, messages, hasRealtime: true, delay: delay ?? run?.delay,
      cancelled: Boolean(run?.cancelled || sbb.cancelled),
      realtimeSource: sbb.source === 'ojp' ? 'OJP (SBB)' : 'opendata.ch',
    };
  }

  /**
   * Halte einer MVG-Verbindung mit den Ist-Zeiten von Ein- und Ausstieg.
   *
   * @param {object[]} stops  Halte aus der Suche
   * @param {object} run      Antwort von Mvg::trip()
   */
  static mergeStops(stops, run) {
    const [ein, aus] = run?.stops || [];
    const delay = Number.isFinite(run?.delay) ? run.delay : null;
    const shift = (iso) => (iso && delay !== null
      ? new Date(Date.parse(iso) + delay * 60000).toISOString() : null);
    const last = stops.length - 1;
    return stops.map((s, i) => {
      if (i === 0 && ein) {
        return { ...s, departureReal: ein.departureReal ?? null, platform: ein.platform ?? s.platform, cancelled: ein.cancelled };
      }
      if (i === last && aus) {
        return { ...s, arrivalReal: aus.arrivalReal ?? null, platform: aus.platform ?? s.platform, cancelled: aus.cancelled };
      }
      return run?.hasRealtime
        ? { ...s, departureReal: shift(s.departure), arrivalReal: shift(s.arrival) }
        : s;
    });
  }

  start(journey) {
    if (this.isTracking(journey)) { this.stop(); return; }

    this.stopGps();
    this.journey = journey;
    this.legs = LiveTracker.trackableLegs(journey)
      .map((leg) => ({ leg, jid: leg.jid, src: LiveTracker.sourceOf(leg), data: null }));
    this.messages = [];
    this.risk = null;
    this.options = [];
    this.optionsFor = null;
    this.taktFor = null;
    this.taktNext = null;
    this.choice = null;
    this.updatedAt = null;
    this.error = null;
    this.alerted = new Map();
    this.alertBaseline = true;
    this.shareState = null;
    this.panelLeg = null;
    this.panel.hidden = false;

    // Route sofort zeichnen, ohne auf die Echtzeitdaten zu warten.
    this.pushToMap();
    this.map?.fitTracked();

    this.render();
    this.refresh();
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
    requestAnimationFrame(() => {
      this.panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }

  stop() {
    this.stopTimer();
    this.stopGps();
    this.disablePush();
    this.journey = null;
    this.legs = [];
    this.panelLeg = null;
    this.map?.setTrackedRoute(null);
    this.panel.hidden = true;
    this.panel.replaceChildren();
    this.onChange?.();
    this.onJourneyChange?.(null);
  }

  startTimer() {
    this.stopTimer();
    this.timer = setInterval(() => this.refresh(), REFRESH_MS);
  }

  stopTimer() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  /** Ist die Verbindung längst angekommen, hört das Auffrischen auf. */
  isOver() {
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
    // Angekommen und eine Viertelstunde vorbei: die Verfolgung hat sich erledigt.
    if (this.isOver()) { this.stop(); return; }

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
   * Störungsmeldungen der MVG, gefiltert auf die benutzten Linien.
   *
   * Nur wenn die Verbindung München überhaupt berührt — sonst wäre es
   * Rauschen aus einer fremden Stadt.
   *
   * UND NUR FÜR NAHVERKEHRSABSCHNITTE. Die MVG fährt S-Bahn, U-Bahn, Tram
   * und Bus, und deren Linien heißen im Tram- und Busnetz schlicht "19",
   * "58", "722". Genau so heißt aber auch die Linienkennung, die HAFAS im
   * Fernverkehr ersatzweise aus der Zugnummer bildet — und so hingen unter
   * einem ICE 722 von München nach Frankfurt drei Meldungen über eine
   * verlegte Bushaltestelle am Kennedyplatz. Ein Fernzug kann keine
   * MVG-Störung haben; nur was auch wirklich S, U, Tram oder Bus ist, wird
   * abgeglichen.
   */
  async loadMvgMessages() {
    // Die MVG nennt ihre Halte ohne Ort ("Odeonsplatz") - eine Verbindung
    // von der MVG liegt aber ohnehin in München.
    const inMunich = String(this.journey.source || '').includes('mvg')
      || (this.journey.legs || []).some((leg) =>
        leg.operator === 'MVG' || (leg.stops || []).some((s) => /münchen|munchen/i.test(s.name || '')));
    if (!inMunich) { this.messages = []; return; }

    // NUR ABSCHNITTE IN MÜNCHEN. "S6" gibt es auch am Bodensee (Radolfzell–
    // Singen); eine Fahrt München → Zürich bekam deshalb die Sperrungen der
    // Münchner S6. Und je Abschnitt merken, wann man drin sitzt: eine
    // Sperrung in der Nacht zum 13.10. betrifft die Fahrt heute nicht.
    const MVG_TYPES = ['S', 'U', 'Tram', 'Bus'];
    const imMvv = (s) => s?.lat != null && s?.lon != null
      ? s.lat >= 47.85 && s.lat <= 48.45 && s.lon >= 11.10 && s.lon <= 12.10
      : /münchen|munchen/i.test(s?.name || '');
    const fenster = new Map();   // Linie -> [von, bis] in ms
    for (const leg of this.journey.legs || []) {
      if (leg.mode !== 'train') continue;
      if (!MVG_TYPES.includes(typeOf(leg).label)) continue;
      const halte = [leg.from, leg.to, ...(leg.stops || [])];
      if (leg.operator !== 'MVG' && !halte.some(imMvv)) continue;
      const von = Date.parse(leg.departureReal || leg.departure || '') - 30 * 60000;
      const bis = Date.parse(leg.arrivalReal || leg.arrival || '') + 30 * 60000;
      for (const v of [leg.line, leg.name, leg.category]) {
        if (v) fenster.set(String(v).trim().toUpperCase(), [von, bis]);
      }
    }
    if (fenster.size === 0) { this.messages = []; return; }

    try {
      const res = await api.disruptions();
      this.messages = (res.disruptions || []).filter((m) => (m.lines || []).some((l) => {
        const f = fenster.get(String(l.label || '').toUpperCase());
        return f && affectsWindow(m, Number.isFinite(f[0]) ? f[0] : Date.now(), Number.isFinite(f[1]) ? f[1] : Date.now());
      })).slice(0, 4);
    } catch {
      this.messages = []; // Beiwerk - Fehler bleiben still.
    }
  }

  // -------------------------------------------------------------------
  // Benachrichtigungen
  // -------------------------------------------------------------------

  async toggleNotify() {
    if (this.notify) {
      this.notify = false;
      writeNotifyPref(false);
      this.disablePush();
      this.render();
      return;
    }
    if (!LiveTracker.canNotify()) {
      this.error = 'Dieser Browser kann nicht benachrichtigen (oder die Seite läuft nicht über HTTPS).';
      this.render();
      return;
    }
    let perm = nativePush() ? await nativePermission() : Notification.permission;
    if (perm === 'default') {
      try { perm = await Notification.requestPermission(); } catch { perm = 'denied'; }
    }
    if (perm !== 'granted') {
      this.error = 'Benachrichtigungen sind für diese Seite blockiert — freigeben lässt es sich in den Seiteneinstellungen des Browsers.';
      this.render();
      return;
    }
    this.notify = true;
    this.error = null;
    writeNotifyPref(true);
    // Was jetzt schon ist, hat man eben gesehen - gemeldet wird ab hier.
    this.collectAlerts().forEach((a) => this.alerted.set(a.key, a.level));
    this.alertBaseline = false;
    this.render();
    // Und beim Server anmelden, damit es auch mit gesperrtem Bildschirm geht.
    await this.enablePush(true);
    this.render();
  }

  /**
   * Was ist gerade meldenswert?
   *
   * Drei Dinge, und alle drei betreffen nur, was noch VOR einem liegt:
   * ein Ausfall oder geplatzter Anschluss (die Anschlusswache), eine
   * Verspätung ab fünf Minuten in Fünferstufen, und ein Gleiswechsel an
   * einem Einstieg. Jede Meldung trägt einen Schlüssel und eine Stufe;
   * gemeldet wird nur, was neu ist oder eine höhere Stufe erreicht.
   *
   * @returns {{key:string, level:number, title:string, body:string}[]}
   */
  collectAlerts() {
    const out = [];
    const now = Date.now();

    const r = this.risk;
    // Ein Umstieg auf Taktverkehr wird erst gemeldet, wenn die Tafel
    // geantwortet hat. Sonst käme zuerst "Anschluss weg" aufs Telefon und
    // eine Minute später die Entwarnung, dass der nächste Bus in sieben
    // Minuten fährt.
    const wartetAufTafel = r && r.status !== 'cancelled' && this.isTakt(r) && this.taktFor !== r.key;
    if (r && r.status !== 'ok' && !wartetAufTafel) {
      const takt = this.taktFor === r.key ? this.taktNext : null;
      out.push({
        key: `risk|${r.key}`,
        // Im Takt ist ein verpasster Umstieg eine Wartezeit, kein Notfall.
        level: takt && r.status !== 'cancelled' ? 1 : ({ risky: 1, missed: 2, cancelled: 3 }[r.status] || 1),
        title: this.riskTitle(r),
        body: this.riskText(r),
      });
    }

    const rechte = this.rights();
    if (rechte?.share) {
      out.push({
        key: 'rights',
        level: rechte.share,
        title: `Entschädigung: ${rechte.share} %`,
        body: `Ankunft voraussichtlich ${rechte.delay} min später als geplant — `
          + `dir stehen ${rechte.share} % des Fahrpreises zu.`,
      });
    }

    this.legs.forEach((entry, i) => {
      const an = Date.parse(entry.leg.arrivalReal || entry.leg.arrival || '');
      if (Number.isFinite(an) && an < now) return; // liegt hinter einem
      if (LiveTracker.isCancelled(entry)) return;   // steht schon als Ausfall da
      const label = trainLabel(entry.leg);

      // VERSPÄTUNG ALS ÄNDERUNG, wie in PushWatch.php: gemeldet wird, sobald
      // sie um DELAY_STEP_MIN vom zuletzt Gemeldeten abweicht - auch wenn der
      // Zug aufholt. Ohne Echtzeit gibt es nichts zu melden.
      const ankunft = LiveTracker.legTime(entry, 'arrival');
      const delay = Math.max(0, LiveTracker.liveDelay(entry) || 0);
      if (ankunft?.live || entry.data) {
        out.push({
          key: `delay|${i}|${entry.leg.from?.id}|${entry.leg.trainNumber || label}`,
          level: delay,
          change: true,
          title: delay > 0 ? `${label}: +${delay} min` : `${label}: wieder pünktlich`,
          body: ankunft
            ? `Ankunft ${entry.leg.to?.name} jetzt ${fmtTime(new Date(ankunft.at).toISOString())}.`
            : `${label} ist ${delay} Minuten verspätet.`,
        });
      }

      for (const g of LiveTracker.platformChanges(entry)) {
        out.push({
          key: `gleis|${i}|${g.where}|${g.name}|${g.now}`,
          level: 1,
          title: `Gleiswechsel: ${label}`,
          body: g.where === 'ab'
            ? `In ${g.name} jetzt Gleis ${g.now} statt ${g.planned}.`
            : `Ankunft in ${g.name} jetzt auf Gleis ${g.now} statt ${g.planned}.`,
        });
      }
    });
    return out;
  }

  /**
   * Neues melden. Läuft nach jedem vollständigen Auffrischen.
   *
   * Der ERSTE Stand einer Verfolgung wird nur notiert: was beim Start schon
   * so ist, steht ohnehin im Panel, das man gerade ansieht.
   */
  checkAlerts() {
    const alerts = this.collectAlerts();
    if (this.alertBaseline) {
      for (const a of alerts) this.alerted.set(a.key, a.level);
      this.alertBaseline = false;
      return;
    }
    if (!this.notify) return;
    // Meldet der Server (Push, Minutentakt läuft), meldet die Seite nicht
    // noch einmal - sonst käme alles doppelt.
    if (this.push?.on && this.push?.running) return;

    for (const a of alerts) {
      const vorher = this.alerted.get(a.key);
      if (a.change ? Math.abs(a.level - (vorher ?? 0)) < DELAY_STEP_MIN
        : vorher != null && vorher >= a.level) continue;
      this.alerted.set(a.key, a.level);
      LiveTracker.showNotification(a.title, a.body, a.key.split('|')[0]);
    }
  }

  /**
   * Eine Benachrichtigung zeigen.
   *
   * Über den Service Worker, wenn einer läuft: Chrome auf Android wirft bei
   * `new Notification()` einen Fehler und kennt nur diesen Weg. Der
   * Konstruktor bleibt die Rückfallebene für Desktop-Browser ohne
   * Service Worker.
   */
  static async showNotification(title, body, kind) {
    // In der App meldet der Server über Firebase - die Seite selbst kann im
    // WebView keine Benachrichtigung zeigen.
    if (nativePush()) return;
    const opts = {
      body,
      // Eine Sorte ersetzt die vorige, statt sich zu stapeln.
      tag: `train-maxxing-${kind}`,
      renotify: true,
      icon: siteUrl('assets/icons/icon-192.png'),
      badge: siteUrl('assets/icons/badge-96.png'),
    };
    try { navigator.vibrate?.([180, 90, 180]); } catch { /* egal */ }
    try {
      const reg = await navigator.serviceWorker?.getRegistration?.();
      if (reg) { await reg.showNotification(title, opts); return; }
    } catch { /* weiter mit dem Konstruktor */ }
    try { new Notification(title, opts); } catch { /* dann eben nicht */ }
  }

  /**
   * Verspätung eines Abschnitts nach dem nachgeladenen Zuglauf.
   *
   * NICHT delayOf(): das bevorzugt die Ist-Zeiten, die die Suche
   * mitgebracht hat, und die sind nach einer halben Stunde Fahrt veraltet.
   * Für eine Benachrichtigung zählt der frischeste Stand - also der Halt im
   * Zuglauf, Ankunft am Ausstieg vor Abfahrt am Einstieg.
   */
  static liveDelay(entry) {
    const stops = entry.data?.stops || [];
    const find = (place) => stops.find((s) => String(s.id || '') === String(place?.id || ' '))
      || stops.find((s) => s.name === place?.name);
    const aus = find(entry.leg.to);
    const ein = find(entry.leg.from);
    for (const [plan, real] of [[aus?.arrival, aus?.arrivalReal], [ein?.departure, ein?.departureReal]]) {
      const p = Date.parse(plan || '');
      const r = Date.parse(real || '');
      if (Number.isFinite(p) && Number.isFinite(r)) return Math.round((r - p) / 60000);
    }
    return entry.data ? (entry.data.delay ?? 0) : LiveTracker.delayOf(entry);
  }

  /**
   * GRÜNDE AUS DER ABFAHRTSTAFEL: Ab fünf Minuten Verspätung (oder bei
   * einem Ausfall) ohne Grund im Zuglauf fragt die Verfolgung die DB-Tafel
   * am Einstieg - dort steht er oft ("Reparatur am Zug"), im Zuglauf von
   * HAFAS nicht. Eine Abfrage je Zug und fünf Minuten; danach steht der
   * Grund vorne unter dem Abschnitt.
   */
  async loadReasons(entry) {
    const data = entry.data;
    if (!data || entry.reasonsLoading) return;
    const spaet = (LiveTracker.liveDelay(entry) || 0) >= 5 || LiveTracker.isCancelled(entry);
    const text = (m) => (typeof m === 'string' ? m : m?.text) || '';
    if (!spaet || (data.messages || []).some((m) => GRUND_RE.test(text(m)))) return;
    entry.reasonsLoading = true;
    try {
      const gruende = await LiveTracker.boardReasons(entry.leg);
      if (gruende.length && this.journey && this.legs.includes(entry)) {
        entry.reasons = gruende;
        entry.data = LiveTracker.withReasons(entry.data, gruende);
        this.render();
      }
    } finally {
      entry.reasonsLoading = false;
    }
  }

  /** Die Gründe vorn in die Meldungen des Zuglaufs, ohne Doppel. */
  static withReasons(data, gruende) {
    if (!data || !gruende?.length) return data;
    const text = (m) => (typeof m === 'string' ? m : m?.text) || '';
    const da = new Set((data.messages || []).map(text));
    const neu = gruende.filter((g) => !da.has(g)).map((g) => ({ text: g, from: null, to: null, reason: true }));
    return neu.length ? { ...data, messages: [...neu, ...(data.messages || [])] } : data;
  }

  /**
   * Die Hinweise der DB-Abfahrtstafel zu genau diesem Zug (Name und
   * Planabfahrt am Einstieg). [] ohne Treffer oder bei einem Fehler.
   */
  static async boardReasons(leg) {
    const ab = String(leg?.departure || '');
    if (!leg?.from?.id || ab.length < 16) return [];
    const key = `${leg.from.id}|${ab}|${leg.category || ''}${leg.line || leg.trainNumber || ''}`;
    const hit = tafelGruende.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.gruende;
    let gruende = [];
    try {
      const res = await api.departures({
        station: leg.from.id, lat: leg.from.lat, lon: leg.from.lon,
        date: ab.slice(0, 10), time: ab.slice(11, 16), type: 'dep', duration: 10,
      });
      const zug = (x) => String(x || '').replace(/\s+/g, '').toUpperCase();
      const name = zug(`${leg.category || ''}${leg.line || leg.trainNumber || ''}`);
      const treffer = (res.departures || []).find((d) => zug(d.name) === name
        && Date.parse(d.planned) === Date.parse(leg.departure));
      gruende = (treffer?.remarks || []).map((r) => (typeof r === 'string' ? r : r?.text) || '').filter(Boolean);
    } catch { /* dann ohne Grund */ }
    tafelGruende.set(key, { at: Date.now(), gruende });
    return gruende;
  }

  /**
   * Sind zwei Gleisangaben dasselbe Gleis? "7" und "7 A-C" (mit Sektoren)
   * ja, "7" und "17" nicht. Sonst meldete die Verfolgung einen Gleiswechsel,
   * wo nur eine Quelle die Sektoren mitschreibt.
   */
  static samePlatform(a, b) {
    const norm = (x) => String(x ?? '').trim().toLowerCase()
      .replace(/^gleis\s*/, '').replace(/\s+/g, '')
      .replace(/^(\d+)(?:[a-h]-[a-h]|[a-h]{2,})$/, '$1');
    return norm(a) === norm(b);
  }

  /**
   * Gleiswechsel eines Abschnitts an Ein- UND Ausstieg.
   *
   * Die Suche nennt das Plangleis, der Zuglauf das aktuelle - HAFAS setzt
   * dort das Ist-Gleis vor das Plangleis. Vorher zählte nur der Einstieg:
   * ein neues Ankunftsgleis (wichtig für den Umstieg) stand nirgends.
   *
   * @returns {{where:'ab'|'an', name:string, planned:string, now:string}[]}
   */
  static platformChanges(entry) {
    if (!entry?.data) return [];
    const stops = entry.data.stops || [];
    const out = [];
    for (const [where, ort] of [['ab', entry.leg.from], ['an', entry.leg.to]]) {
      const planned = String(ort?.platform || '').trim();
      if (!planned) continue;
      const hit = stops.find((s) => String(s.id || '') === String(ort?.id || ' '))
        || stops.find((s) => s.name === ort?.name);
      const now = String(hit?.platform || '').trim();
      if (now && !LiveTracker.samePlatform(now, planned)) {
        out.push({ where, name: ort?.name || '', planned, now });
      }
    }
    return out;
  }

  /**
   * Fährt der Zug an einem anderen Gleis ab als bei der Suche angegeben?
   *
   * @returns {?{planned:string, now:string}}
   */
  static platformChange(entry) {
    const g = LiveTracker.platformChanges(entry).find((x) => x.where === 'ab');
    return g ? { planned: g.planned, now: g.now } : null;
  }

  /**
   * Die Live-Zeiten und -Gleise in die verfolgte Verbindung schreiben.
   *
   * Vorher stand im Live-Fenster der frische Stand aus dem Zuglauf, in der
   * Trefferliste und bei der gemerkten Reise aber weiter der Stand der
   * Suche - dieselbe Fahrt mit zwei verschiedenen Zeiten. Jetzt zieht die
   * Verbindung nach; app.js speichert sie (auch in der gemerkten Reise) und
   * zeichnet die Liste neu.
   *
   * @returns {boolean} hat sich etwas geändert?
   */
  applyLiveToJourney() {
    if (!this.journey) return false;
    let changed = false;
    const setTime = (obj, k, v) => {
      if (!obj || !v || !Number.isFinite(Date.parse(v))) return;
      if (Date.parse(obj[k] || '') === Date.parse(v)) return;
      obj[k] = v;
      changed = true;
    };
    for (const entry of this.legs) {
      const stops = entry.data?.stops || [];
      if (!stops.length) continue;
      const leg = entry.leg;
      const find = (ort) => stops.find((x) => String(x.id || '') === String(ort?.id || ' '))
        || stops.find((x) => x.name === ort?.name);
      const ein = find(leg.from);
      const aus = find(leg.to);
      setTime(leg, 'departureReal', ein?.departureReal);
      setTime(leg, 'arrivalReal', aus?.arrivalReal);
      for (const halt of leg.stops || []) {
        const r = find(halt);
        if (!r) continue;
        setTime(halt, 'arrivalReal', r.arrivalReal);
        setTime(halt, 'departureReal', r.departureReal);
      }
      for (const g of LiveTracker.platformChanges(entry)) {
        const ort = g.where === 'ab' ? leg.from : leg.to;
        if (ort && ort.platformReal !== g.now) {
          ort.platformReal = g.now;
          changed = true;
        }
      }
      // Ausgefallen laut Zuglauf: auch die Verbindung soll es wissen.
      if (LiveTracker.isCancelled(entry) && !leg.cancelled) {
        leg.cancelled = true;
        changed = true;
      }
    }
    const zuege = LiveTracker.trackableLegs(this.journey);
    setTime(this.journey, 'departureReal', zuege[0]?.departureReal);
    setTime(this.journey, 'arrivalReal', zuege[zuege.length - 1]?.arrivalReal);
    return changed;
  }

  /**
   * Verspätung am Ziel gegenüber dem, was ursprünglich gebucht war.
   *
   * Nach einem Umdisponieren ist die Verbindung eine andere; maßgeblich für
   * die Fahrgastrechte bleibt aber die geplante Ankunft der ersten Wahl.
   * Gezählt wird nur mit Echtzeit - eine Fahrplanzeit sagt nichts über
   * Verspätung.
   *
   * @returns {?number} Minuten, oder null wenn unbekannt
   */
  destinationDelay() {
    const last = this.legs[this.legs.length - 1];
    if (!last || !this.journey) return null;
    let gebucht = this.journey;
    while (gebucht.original) gebucht = gebucht.original;
    // Eine geteilte Verbindung bringt die gebuchte Ankunft als eigenes Feld mit.
    const plan = Date.parse(gebucht.bookedArrival || gebucht.arrival || '');
    const t = LiveTracker.legTime(last, 'arrival');
    if (!t?.live || !Number.isFinite(plan)) return null;
    return Math.round((t.at - plan) / 60000);
  }

  /**
   * Was gilt gerade an Fahrgastrechten?
   *
   * @returns {?{delay:number, share:number, trainChoice:boolean, national:boolean}}
   */
  rights() {
    const delay = this.destinationDelay();
    const ausfall = this.risk?.status === 'cancelled';
    if ((delay == null || delay < 20) && !ausfall) return null;
    const laender = this.journey?.countries || [];
    const national = laender.length > 0 && laender.every((c) => c === 'de');
    const share = RIGHTS.find((r) => (delay ?? 0) >= r.min)?.share ?? 0;
    // Aufgehoben ist die Zugbindung bei der DB ab 20 min (national) bzw.
    // 60 min (international) erwarteter Verspätung - oder bei Ausfall.
    const trainChoice = laender.includes('de')
      && (ausfall || (delay ?? 0) >= (national ? 20 : 60));
    if (!share && !trainChoice) return null;
    return { delay: delay ?? 0, share, trainChoice, national };
  }

  /** Der Kasten zu den Fahrgastrechten, oder null. */
  renderRights() {
    const r = this.rights();
    if (!r) return null;
    const box = el('section', 'live__rights');
    box.append(el('strong', null, 'Fahrgastrechte'));

    if (r.trainChoice) {
      box.append(el('p', 'live__rights-text',
        'Die Zugbindung ist aufgehoben: mit Sparpreis oder Super Sparpreis darfst du '
        + 'einen anderen Zug zum selben Ziel nehmen'
        + (r.national ? ' (DB, ab 20 Minuten erwarteter Verspätung).' : ' (DB, international ab 60 Minuten).')));
    }
    const c = r.trainChoice ? this.choice : null;
    if (c?.loading) {
      box.append(el('p', 'live__risk-note', 'Suche frühere Wege …'));
    } else if (c?.options?.length) {
      box.append(el('p', 'live__risk-note', 'Früher ans Ziel:'));
      const list = el('div', 'live__options');
      for (const { opt, anchor } of c.options) {
        const wo = anchor.stop
          ? `in ${anchor.station.name} aussteigen`
          : anchor.cut > 0 && anchor.stay ? `umsteigen in ${anchor.station.name}` : `ab ${anchor.station.name}`;
        list.append(this.renderOption(opt, () => this.switchToChoice(opt, anchor), wo));
      }
      box.append(list);
    }
    if (r.share) {
      box.append(el('p', 'live__rights-text',
        `Voraussichtlich ${r.delay} Minuten später am Ziel — dir stehen ${r.share} % des Fahrpreises zu `
        + '(ab 60 Minuten 25 %, ab 120 Minuten 50 %). Kleinstbeträge unter 4 € bzw. 5 CHF zahlen DB und SBB nicht aus.'));
    }

    const links = (this.journey?.countries || [])
      .map((c) => RIGHTS_LINKS[c]).filter(Boolean);
    if (links.length > 0) {
      const p = el('p', 'live__rights-links');
      p.append(document.createTextNode('Beantragen: '));
      links.forEach(([name, href], i) => {
        if (i > 0) p.append(document.createTextNode(' · '));
        const a = el('a', null, name);
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        p.append(a);
      });
      box.append(p);
    }
    return box;
  }

  /** Überschrift zur Gefahr - im Panel und in der Benachrichtigung dieselbe. */
  riskTitle(r) {
    const takt = r.status !== 'cancelled' && this.taktFor === r.key && this.taktNext;
    if (takt) return r.status === 'missed' ? 'Umstieg verpasst' : 'Umstieg wird knapp';
    return { cancelled: 'Zug fällt aus', missed: 'Anschluss weg' }[r.status] || 'Anschluss wird knapp';
  }

  /** Fährt der Anschluss im Takt (S, U, Tram, Bus)? Siehe `frequent` in trains.js. */
  isTakt(r) {
    const leg = this.legs[r?.legIndex]?.leg;
    return Boolean(leg && typeOf(leg).frequent && lineKey(leg) !== '');
  }

  /** Der Satz zur Gefahr - im Panel und in der Benachrichtigung derselbe. */
  riskText(r) {
    const n = r.status !== 'cancelled' && this.taktFor === r.key ? this.taktNext : null;
    if (n) {
      const um = fmtTime(n.real || n.planned);
      return r.status === 'missed'
        ? `${r.train} in ${r.station?.name} fährt ${Math.abs(r.gap)} min vor deiner Ankunft — die nächste um ${um}.`
        : `Nur ${r.gap} min für den Umstieg auf ${r.train} in ${r.station?.name} — sonst die nächste um ${um}.`;
    }
    return {
      cancelled: `${r.train} ab ${r.station?.name} fällt aus.`,
      missed: `${r.train} in ${r.station?.name} ist ${Math.abs(r.gap)} min vor deiner Ankunft weg.`,
    }[r.status] || `Nur ${r.gap} min für den Umstieg auf ${r.train} in ${r.station?.name}.`;
  }

  // -------------------------------------------------------------------
  // Anschlusswache
  // -------------------------------------------------------------------

  /**
   * Ist-Zeit eines Halts innerhalb eines geladenen Zuglaufs.
   *
   * @param {object} data   Antwort von traindetails
   * @param {object} place  leg.from oder leg.to
   * @param {'arrival'|'departure'} kind
   */
  static stopTime(data, place, kind) {
    const stops = data?.stops || [];
    const hit = stops.find((s) => String(s.id || '') === String(place?.id || ' '))
      || stops.find((s) => s.name === place?.name);
    if (!hit) return null;

    const real = kind === 'arrival' ? hit.arrivalReal : hit.departureReal;
    const plan = kind === 'arrival' ? hit.arrival : hit.departure;
    const t = Date.parse(real || plan || '');
    return Number.isFinite(t) ? { at: t, live: Boolean(real), platform: hit.platform } : null;
  }

  /**
   * Wann ist der Zug dieses Abschnitts da bzw. weg?
   *
   * Erst aus dem nachgeladenen Zuglauf - der ist frischer und kennt auch
   * Gleiswechsel. Fehlt er (kein `jid`, oder die Abfrage lief ins Leere),
   * zählen die Zeiten am Abschnitt selbst: bei DB-Fahrplänen stehen dort
   * Ist-Zeiten, und genau die entscheiden über einen Anschluss.
   *
   * @param {object} entry  Eintrag aus this.legs
   * @param {'arrival'|'departure'} kind
   */
  static legTime(entry, kind) {
    const place = kind === 'arrival' ? entry.leg.to : entry.leg.from;

    const ausLauf = LiveTracker.stopTime(entry.data, place, kind);
    if (ausLauf) return ausLauf;

    const real = kind === 'arrival' ? entry.leg.arrivalReal : entry.leg.departureReal;
    const plan = kind === 'arrival' ? entry.leg.arrival : entry.leg.departure;
    const t = Date.parse(real || plan || '');
    return Number.isFinite(t)
      ? { at: t, live: Boolean(real), platform: place?.platform }
      : null;
  }

  /**
   * Was ist gerade das größte Problem?
   *
   * EIN AUSFALL SCHLÄGT JEDEN KNAPPEN UMSTIEG. Vorher wurde ausschließlich
   * gerechnet, ob die Lücke zwischen Ankunft und Abfahrt noch reicht — bei
   * einem Zug, der gar nicht fährt, ist diese Lücke aber völlig in Ordnung,
   * und die Verfolgung meldete seelenruhig „alles gut". Genau das ist im
   * Betrieb passiert: der Zug fiel aus, die Information kam nicht an, und
   * Alternativen wurden nie geladen.
   */
  assessRisk() {
    return this.findCancellation() ?? this.assessTransfers();
  }

  /**
   * Fällt einer der noch bevorstehenden Züge aus?
   *
   * Drei Stellen sagen es, und keine ist verlässlich genug allein: der
   * Abschnitt aus der Suche (`leg.cancelled`, die DB setzt ihn), der
   * nachgeladene Zuglauf (`data.cancelled`), und der Einstiegshalt im
   * Zuglauf — ein Zug kann fahren und trotzdem den eigenen Bahnhof
   * auslassen. Das Letzte ist der Fall, den man am ehesten übersieht.
   */
  findCancellation() {
    const now = Date.now();

    for (let i = 0; i < this.legs.length; i++) {
      const entry = this.legs[i];

      // Was hinter einem liegt, ist kein Problem mehr.
      const an = Date.parse(entry.leg.arrivalReal || entry.leg.arrival || '');
      if (Number.isFinite(an) && an < now) continue;

      if (!LiveTracker.isCancelled(entry)) continue;

      // Ab wo geht es weiter? Vom Einstiegsbahnhof dieses Zuges — dort
      // steht man, wenn er nicht kommt.
      const vorher = i > 0 ? LiveTracker.legTime(this.legs[i - 1], 'arrival') : null;
      const planAb = Date.parse(entry.leg.departure || '');
      const ab = vorher?.at ?? (Number.isFinite(planAb) ? planAb : now);

      return {
        legIndex: i,
        station: entry.leg.from,
        gap: 0,
        status: 'cancelled',
        arrivalAt: Math.max(ab, now - 60_000),
        train: trainLabel(entry.leg),
        key: ['cncl', entry.leg.from?.id, entry.leg.trainNumber].join('|'),
      };
    }
    return null;
  }

  /** Fällt dieser Abschnitt aus — als Zug oder nur an unserem Halt? */
  static isCancelled(entry) {
    if (entry.leg.cancelled || entry.data?.cancelled) return true;

    const stops = entry.data?.stops || [];
    const ein = stops.find((s) => String(s.id || '') === String(entry.leg.from?.id || ' '))
      || stops.find((s) => s.name === entry.leg.from?.name);
    return Boolean(ein?.cancelled);
  }

  /**
   * Den kritischsten Umstieg der Verbindung bestimmen.
   *
   * Gerechnet wird mit den Ist-Zeiten: der Zubringer kommt um X an, der
   * Anschluss fährt um Y ab. Ist Y vor X, ist der Anschluss weg — auch wenn
   * im Fahrplan zwanzig Minuten standen.
   */
  assessTransfers() {
    let worst = null;

    for (let i = 0; i < this.legs.length - 1; i++) {
      const inc = this.legs[i];
      const out = this.legs[i + 1];

      const arr = LiveTracker.legTime(inc, 'arrival');
      const dep = LiveTracker.legTime(out, 'departure');
      if (!arr || !dep) continue;

      const gap = Math.round((dep.at - arr.at) / 60000);
      const status = gap < 0 ? 'missed' : gap < SAFE_TRANSFER_MIN ? 'risky' : 'ok';
      // Nur echte Echtzeitdaten rechtfertigen einen Alarm. Ein knapper
      // Fahrplanumstieg ist bereits an der Verbindungskarte vermerkt.
      if (status === 'ok' || (!arr.live && !dep.live)) continue;

      if (worst === null || gap < worst.gap) {
        worst = {
          legIndex: i + 1,               // der Anschlusszug
          station: out.leg.from,
          gap,
          status,
          arrivalAt: arr.at,
          train: trainLabel(out.leg),
          // Kennung, damit Alternativen nicht bei jedem Auffrischen neu geholt werden.
          key: [out.leg.from?.id, out.leg.trainNumber, Math.round(arr.at / 60000)].join('|'),
        };
      }
    }

    return worst;
  }

  /**
   * Die nächste Fahrt derselben Linie nach der tatsächlichen Ankunft.
   *
   * TAKTVERKEHR FÄNGT AUF. Wer den Bus 181 verpasst, nimmt den nächsten 181
   * sieben Minuten später - und braucht keine neue Route über die halbe
   * Stadt. Früher stand hier "Anschluss weg" und "Keine spätere Verbindung
   * gefunden". Gefragt wird die Abfahrtstafel, wie bei der Trefferliste
   * (loadNextOnLine in app.js); gezählt wird ab der Ankunft, nicht ab der
   * geplanten Abfahrt.
   *
   * @returns {Promise<boolean>} true, wenn eine nächste Fahrt feststeht
   */
  async loadTakt() {
    const r = this.risk;
    if (!r || r.status === 'cancelled' || !this.isTakt(r)) return false;
    if (this.taktFor === r.key) return this.taktNext !== null;

    const leg = this.legs[r.legIndex].leg;
    const ab = new Date(r.arrivalAt);
    const p = (n) => String(n).padStart(2, '0');
    let treffer = null;
    try {
      const res = await api.departures({
        station: leg.from.id,
        lat: leg.from.lat, lon: leg.from.lon,
        date: `${ab.getFullYear()}-${p(ab.getMonth() + 1)}-${p(ab.getDate())}`,
        time: `${p(ab.getHours())}:${p(ab.getMinutes())}`,
        type: 'dep',
        duration: 60,
      });
      treffer = nextOnLine({ ...leg, departure: ab.toISOString() }, res.departures || []);
    } catch { /* dann eben die ganze Verbindungssuche */ }
    // Zwischenzeitlich kann sich das Risiko geändert haben.
    // Dann gleich für das neue fragen - sonst blieb "wird geprüft" stehen.
    if (this.risk?.key !== r.key) return this.loadTakt();
    this.taktFor = r.key;
    this.taktNext = treffer;
    return treffer !== null;
  }

  /** Alternativen ab dem gefährdeten Umsteigebahnhof holen. */
  async loadOptions() {
    if (!this.risk) { this.options = []; this.optionsFor = null; return; }
    if (this.optionsFor === this.risk.key || this.optionsLoading) return;

    // Fängt der Takt auf, braucht es keine neue Route.
    if (await this.loadTakt()) {
      this.options = [];
      this.optionsFor = this.risk?.key ?? null;
      return;
    }
    if (!this.risk) return;

    const trains = LiveTracker.trackableLegs(this.journey);
    const dest = trains[trains.length - 1]?.to?.id;
    const from = this.risk.station?.id;
    if (!dest || !from) return;

    // Ab der tatsächlichen Ankunft suchen, plus eine Minute zum Aussteigen.
    const at = new Date(this.risk.arrivalAt + 60_000);
    const p = (n) => String(n).padStart(2, '0');
    const ctx = this.context();

    const date = `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
    const time = `${p(at.getHours())}:${p(at.getMinutes())}`;
    const bedroht = this.legs[this.risk.legIndex]?.leg;

    this.optionsLoading = true;
    try {
      const neu = api.nextConnection({
        from,
        to: dest,
        date,
        time,
        travelClass: ctx.travelClass,
        discounts: ctx.discounts,
        products: ctx.products,
        // Den Zug, den man gerade verpasst, nicht noch einmal anbieten.
        exclude: bedroht?.trainNumber || '',
        limit: 3,
      }).then((res) => res.connections || []).catch(() => []);

      // Fällt der Zug AUS, zusätzlich die Brücke über die MVG: in München
      // kennt nur sie die U-Bahn, und genau die ist bei einer gesperrten
      // Stammstrecke der Weg. Bei einem bloss verpassten Anschluss fährt der
      // Zug ja noch — dort reicht der nächste.
      const bruecke = this.risk.status === 'cancelled'
        && bedroht?.from?.lat != null && bedroht?.to?.lat != null
        ? api.localRoute({
            fromLat: bedroht.from.lat, fromLon: bedroht.from.lon,
            toLat: bedroht.to.lat, toLon: bedroht.to.lon,
            date, time,
          })
            .then((res) => {
              const cut = (this.journey.legs || []).indexOf(bedroht);
              return (res.connections || [])
                .map((b) => bridgeOption(this.journey, cut, b))
                .filter(Boolean);
            })
            .catch(() => [])
        : Promise.resolve([]);

      const [b, n] = await Promise.all([bruecke, neu]);
      // Höchstens zwei Brücken — siehe loadReplacements() in app.js.
      this.options = mergeAlternatives([...b.slice(0, 2), ...n], 4);
      this.optionsFor = this.risk.key;
    } catch {
      this.options = [];
    } finally {
      this.optionsLoading = false;
    }
  }

  /**
   * Auf eine Alternative umschalten.
   *
   * Die bereits gefahrenen Abschnitte bleiben stehen — man sitzt ja im Zug.
   * Ab dem geplatzten Umstieg wird die Verbindung durch die gewählte ersetzt,
   * und die Verfolgung läuft mit der neuen Route weiter.
   */
  switchTo(option) {
    if (!this.journey || !this.risk) return;

    const missed = this.legs[this.risk.legIndex]?.leg;
    const cut = (this.journey.legs || []).indexOf(missed);
    if (cut < 0) return;

    const merged = spliceJourney(this.journey, cut, option);
    const wasGps = this.gps;
    this.start(merged);
    if (wasGps) this.startGps();
  }

  // -------------------------------------------------------------------
  // Zugbindung aufgehoben: früher ans Ziel
  // -------------------------------------------------------------------

  /**
   * Wo kann man gerade auf einen anderen Zug wechseln?
   *
   * Noch nicht eingestiegen: am Einstieg, ab jetzt. Im Zug: am nächsten
   * Halt, der noch kommt - von dort findet die Suche auch die Wege, bei
   * denen man früher aussteigt, statt am Umsteigebahnhof eine Dreiviertel-
   * stunde zu warten. Bleibt bis zum Ausstieg kein Halt, dann der Ausstieg.
   *
   * SITZEN BLEIBEN ZUERST: Im Zug gibt es immer zwei Anker - das Ende des
   * laufenden Zuges (man bleibt sitzen und steigt dort anders um) und den
   * nächsten Halt (man steigt früher aus). Vorher gab es nur den zweiten,
   * und so stand "umsteigen in Böblingen: RE14a" da, obwohl der pünktliche
   * IC in Stuttgart genauso den ICE 1095 erreicht hätte.
   *
   * @returns {{station:object, at:number, cut:number, stop:?object, entry:object, stay:boolean}[]}
   *   cut: Index in journey.legs, ab dem ersetzt wird; stop: Zwischenhalt,
   *   an dem der laufende Abschnitt endet (null = ganzer Abschnitt bleibt
   *   bzw. fällt weg); stay: man bleibt im laufenden Zug
   */
  choiceAnchors() {
    const now = Date.now();
    const legs = this.journey?.legs || [];
    for (const entry of this.legs) {
      const an = LiveTracker.legTime(entry, 'arrival');
      if (!an || an.at <= now) continue;
      const cut = legs.indexOf(entry.leg);
      if (cut < 0) return [];
      const ab = LiveTracker.legTime(entry, 'departure');
      if (!ab || ab.at > now) {
        return [{ station: entry.leg.from, at: now, cut, stop: null, entry, stay: true }];
      }
      const ende = { station: entry.leg.to, at: an.at + 60_000, cut: cut + 1, stop: null, entry, stay: true };
      const alle = entry.data?.stops || [];
      const [von, bis] = LiveTracker.ownSection(entry.leg, alle);
      if (von >= 0) {
        for (let k = von + 1; k < bis; k++) {
          const h = alle[k];
          if (h.cancelled || !h.id) continue;
          const t = Date.parse(h.departureReal || h.departure || '');
          if (Number.isFinite(t) && t > now + 2 * 60_000) {
            return [ende, { station: { id: h.id, name: h.name, lat: h.lat, lon: h.lon }, at: t, cut, stop: h, entry, stay: false }];
          }
        }
      }
      return [ende];
    }
    return [];
  }

  /** Wann ist man nach heutigem Stand am Ziel? Infinity, wenn so gar nicht. */
  expectedArrival() {
    const r = this.risk;
    if (r && (r.status === 'missed' || r.status === 'cancelled')) {
      const opts = this.optionsFor === r.key ? (this.options || []) : [];
      const t = opts.map((o) => Date.parse(o.arrivalReal || o.arrival || '')).filter(Number.isFinite);
      return t.length ? Math.min(...t) : Infinity;
    }
    const ziel = this.legs[this.legs.length - 1];
    return ziel ? (LiveTracker.legTime(ziel, 'arrival')?.at ?? Infinity) : Infinity;
  }

  /**
   * Ist die Zugbindung aufgehoben, darf man jeden Zug nehmen. Dann suchen
   * wir ab dem nächsten Halt nach Wegen, die FRÜHER ankommen als der
   * gebuchte - vorher stand nur der Satz, dass man dürfte.
   */
  async loadChoiceOptions() {
    if (!this.journey || !this.rights()?.trainChoice) { this.choice = null; return; }
    const trains = LiveTracker.trackableLegs(this.journey);
    const dest = trains[trains.length - 1]?.to?.id;
    const anker = this.choiceAnchors()
      .filter((a) => a.station?.id && String(a.station.id) !== String(dest));
    if (!anker.length || !dest) { this.choice = null; return; }

    const key = anker.map((a) => `${a.station.id}|${Math.round(a.at / 300_000)}`).join('/');
    if (this.choice?.key === key) return;
    this.choice = { key, options: [], loading: true, near: anker[anker.length - 1].station };
    this.render();

    const p = (n) => String(n).padStart(2, '0');
    const ctx = this.context();
    const suche = (a) => {
      const at = new Date(a.at);
      return api.nextConnection({
        from: a.station.id,
        to: dest,
        date: `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`,
        time: `${p(at.getHours())}:${p(at.getMinutes())}`,
        travelClass: ctx.travelClass,
        discounts: ctx.discounts,
        products: ctx.products,
        limit: 4,
      }).then((res) => (res.connections || []).map((opt) => ({ opt, anchor: a }))).catch(() => []);
    };
    const listen = await Promise.all(anker.map(suche));
    if (this.choice?.key !== key) return;

    const an = (o) => Date.parse(o.opt.arrivalReal || o.opt.arrival || '');
    const kennung = (o) => `${(o.departure || '').slice(0, 16)}|${(o.trains || []).join(',')}`;
    const schon = new Set((this.options || []).map(kennung));
    // Nur was wirklich früher da ist - fünf Minuten müssen es schon sein.
    const bisher = this.expectedArrival();
    const alle = listen.flat().filter((o) => Number.isFinite(an(o)) && !schon.has(kennung(o.opt)));
    const sitzen = alle.filter((o) => o.anchor.stay && an(o) <= bisher - 5 * 60_000);
    // Früher aussteigen lohnt nur, wenn es gegenüber dem Sitzenbleiben
    // noch einmal fünf Minuten bringt.
    const besteSitzen = Math.min(bisher, ...alle.filter((o) => o.anchor.stay).map(an));
    const raus = alle.filter((o) => !o.anchor.stay && an(o) <= besteSitzen - 5 * 60_000);
    const gesehen = new Set();
    this.choice.options = [...sitzen, ...raus]
      .sort((a, b) => an(a) - an(b) || (a.opt.changes ?? 0) - (b.opt.changes ?? 0))
      .filter((o) => !gesehen.has(kennung(o.opt)) && gesehen.add(kennung(o.opt)))
      .slice(0, 3);
    this.choice.loading = false;
    this.render();
  }

  /**
   * Einen früheren Weg übernehmen. Steigt man unterwegs um, endet der
   * laufende Abschnitt am Wechselhalt; ist der erste Zug der Alternative
   * derselbe, in dem man sitzt, wird er nur verlängert.
   */
  switchToChoice(option, a) {
    if (!this.journey || !a) return;
    let journey = this.journey;
    let cut = a.cut;
    const legs = [...(journey.legs || [])];
    const erster = (option.legs || [])[0];
    const gleicherZug = a.stop && erster?.mode === 'train'
      && String(erster.trainNumber || '') !== '' && String(erster.trainNumber) === String(a.entry.leg.trainNumber || '');

    if (a.stop && gleicherZug) {
      // Sitzen bleiben, dann anders weiter: der Abschnitt beginnt wie gehabt.
      const verlaengert = { ...erster, from: a.entry.leg.from, departure: a.entry.leg.departure,
        departureReal: a.entry.leg.departureReal ?? null };
      option = { ...option, legs: [verlaengert, ...option.legs.slice(1)] };
    } else if (a.stop) {
      const h = a.stop;
      legs[a.cut] = {
        ...a.entry.leg,
        to: { ...a.entry.leg.to, id: h.id, name: h.name, lat: h.lat, lon: h.lon, platform: h.platform || null },
        arrival: h.arrival || h.departure,
        arrivalReal: h.arrivalReal ?? null,
        geometry: undefined,
      };
      journey = { ...journey, legs };
      cut = a.cut + 1;
    }
    const merged = spliceJourney(journey, cut, option);
    const wasGps = this.gps;
    this.start(merged);
    if (wasGps) this.startGps();
  }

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
    if (!this.map) return;
    if (!this.journey) { this.map.setTrackedRoute(null); return; }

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

    this.map.setTrackedRoute({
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
      position: this.trainPosition(),
    });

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
    if (!current) return null;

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
        return { lat: auf[0], lon: auf[1], label, estimated: false, own: true };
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
    const live = (this.map?.liveTrains || []).find(
      (t) => t.lat != null && t.lon != null && sameTrain(current.leg, t)
    );
    if (live) {
      return { lat: live.lat, lon: live.lon, label, estimated: false };
    }

    // 1b. GPS-Position aus dem Zuglauf (NS), höchstens zwei Minuten alt.
    const gps = current.data?.gpsPosition;
    if (gps?.lat != null && gps?.lon != null && now - Date.parse(gps.time || '') < 120_000) {
      return { lat: gps.lat, lon: gps.lon, label, estimated: false };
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

    // Zwischen dem letzten Halt des Laufs und der tatsächlichen Ankunft:
    // der Zug rollt ein, also steht er praktisch am Ziel.
    const last = stops[stops.length - 1];
    const lastTime = timeOf(last, 'arr');
    if (Number.isFinite(lastTime) && now >= lastTime) {
      return { lat: last.lat, lon: last.lon, label, estimated: true };
    }
    return null;
  }

  /**
   * Verspätung eines Abschnitts in Minuten.
   *
   * Bevorzugt die Ist-Zeiten des Abschnitts selbst (die kommen von der DB
   * und sind die genaueren), sonst die Meldung aus dem Zuglauf.
   */
  static delayOf(entry) {
    const pairs = [
      [entry.leg.arrival, entry.leg.arrivalReal],
      [entry.leg.departure, entry.leg.departureReal],
    ];
    for (const [plan, real] of pairs) {
      const p = Date.parse(plan || '');
      const r = Date.parse(real || '');
      if (Number.isFinite(p) && Number.isFinite(r)) return Math.round((r - p) / 60000);
    }
    return Number.isFinite(entry.data?.delay) ? entry.data.delay : 0;
  }

  // -------------------------------------------------------------------
  // GPS
  // -------------------------------------------------------------------

  toggleGps() {
    if (this.gps) this.stopGps();
    else this.startGps();
    this.render();
  }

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
        const { latitude, longitude, accuracy } = pos.coords;
        this.position = { lat: latitude, lon: longitude, acc: accuracy, at: pos.timestamp || Date.now() };
        this.error = null;
        this.map?.setUserLocation(latitude, longitude, accuracy);
        // Der Zugpunkt folgt der eigenen Position - siehe trainPosition().
        this.pushToMap();
        // Mitziehen, aber den Zoom des Nutzers respektieren.
        if (this.map) {
          this.map.center = { lat: latitude, lon: longitude };
          if (this.map.zoom < 9) this.map.zoom = 11;
          this.map.render();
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
  }

  stopGps() {
    if (this.watchId != null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    this.gps = false;
    this.position = null;
  }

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
  }

  // -------------------------------------------------------------------
  // Darstellung
  // -------------------------------------------------------------------

  render() {
    if (!this.journey) return;
    const p = this.panel;
    p.replaceChildren();
    // Je Durchlauf neu: dieselbe Meldung soll nur einmal in der ganzen
    // Verfolgung stehen, aber beim nächsten Zeichnen wieder erscheinen.
    this.gezeigteMeldungen = new Set();

    p.append(this.renderHead());
    const eta = this.renderEta();
    if (eta) p.append(eta);

    if (this.error) {
      p.append(el('p', 'live__error', this.error));
    }

    if (this.legs.length === 0) {
      p.append(el('p', 'live__note', 'Diese Verbindung hat keine Zugabschnitte.'));
      return;
    }

    // Ohne eine einzige Zuglauf-Kennung lässt sich nichts auffrischen. Die
    // Abschnitte stehen trotzdem da — mit dem, was die Suche wusste.
    if (this.legs.every((e) => !e.src)) {
      const quelle = String(this.journey.source || '').includes('mvg') ? 'der MVG' : 'der DB';
      p.append(el('p', 'live__note',
        `Der Fahrplan dieser Verbindung kommt von ${quelle} und liefert keine `
        + 'Zuglauf-Kennungen — gezeigt ist der Stand der Suche, er frischt '
        + 'sich nicht von selbst auf.'));
    }

    const prog = this.progress();
    if (this.gps) p.append(this.renderProgress(prog));

    // Der gefährdete Anschluss steht ganz oben — unterwegs ist das die
    // Information, wegen der man überhaupt hinschaut.
    if (this.risk) p.append(this.renderRisk());

    // GLEISWECHSEL gut sichtbar oben, nicht nur als Zahl im Streckenverlauf:
    // vorher änderte sich dort die Nummer ohne jede Markierung.
    const gleise = this.renderPlatformChanges();
    if (gleise) p.append(gleise);

    // Direkt darunter, was einem deswegen zusteht.
    const rechte = this.renderRights();
    if (rechte) p.append(rechte);

    for (const entry of this.legs) p.append(this.renderLeg(entry));

    // MVG-Meldungen: nur die Überschrift, der Fließtext zum Aufklappen, und
    // ab der dritten gebündelt - siehe messageBox().
    const mvg = this.messages.map((m) => messageBox('live__msg', m.title || 'Meldung', m.description));
    p.append(...mvg.slice(0, 2));
    if (mvg.length > 2) {
      const mehr = bleibtOffen(el('details', 'live__msgs'), 'live-meldungen');
      mehr.append(el('summary', null,
        mvg.length === 3 ? 'eine weitere Meldung' : `${mvg.length - 2} weitere Meldungen`));
      mehr.append(...mvg.slice(2));
      p.append(mehr);
    }
  }

  /** Kasten mit allen Gleiswechseln, die noch vor einem liegen. */
  renderPlatformChanges() {
    const jetzt = Date.now();
    const zeilen = [];
    for (const entry of this.legs) {
      const an = Date.parse(entry.leg.arrivalReal || entry.leg.arrival || '');
      if (Number.isFinite(an) && an < jetzt) continue;
      if (LiveTracker.isCancelled(entry)) continue;
      const label = trainLabel(entry.leg);
      for (const g of LiveTracker.platformChanges(entry)) {
        if (g.where === 'ab') {
          const ab = Date.parse(entry.leg.departureReal || entry.leg.departure || '');
          if (Number.isFinite(ab) && ab < jetzt - 60_000) continue; // schon eingestiegen
        }
        zeilen.push({ label, ...g });
      }
    }
    if (!zeilen.length) return null;
    const box = el('div', 'live__platforms');
    box.setAttribute('role', 'status');
    for (const z of zeilen) {
      const p = el('p', 'live__platform-change');
      p.append(el('strong', null, 'Gleiswechsel'), ` ${z.label} – ${z.where === 'ab' ? 'Abfahrt' : 'Ankunft'} ${z.name}: `);
      const neu = platformLabel('leg__platform is-changed', z.now);
      p.append(neu, ` statt `, el('s', null, `Gl. ${gleisNr(z.planned)}`));
      box.append(p);
    }
    return box;
  }

  /**
   * "Ankunft Stuttgart Hbf voraussichtlich 17:10 (+8 min)" - groß oben, die
   * Frage, wegen der man unterwegs hinschaut. Nur mit Echtzeit: nach
   * Fahrplan steht die Zeit schon in der Verbindung.
   */
  /**
   * Die voraussichtliche Ankunft am Ziel, wenn es Echtzeit gibt.
   *
   * ERST DER ANSCHLUSS. Ist ein Umstieg geplatzt oder fällt ein Zug aus,
   * sagt die Echtzeit des letzten Zuges nichts mehr - der fährt pünktlich
   * ohne einen ab. Dann gilt die nächste Fahrt derselben Linie (Takt) oder
   * die früheste gefundene Ersatzverbindung, und solange keine feststeht,
   * nur: so nicht mehr zu schaffen.
   */
  renderEta() {
    const ziel = this.legs[this.legs.length - 1];
    if (!ziel) return null;
    const an = LiveTracker.legTime(ziel, 'arrival');
    const plan = Date.parse(ziel.leg.arrival || '');
    const name = ziel.leg.to?.name || 'am Ziel';
    const box = el('p', 'live__eta');
    const zeile = (label, at, ca) => {
      const diff = Number.isFinite(plan) ? Math.round((at - plan) / 60000) : null;
      box.append(el('span', 'live__eta-label', label));
      // Weicht sie ab, steht die geplante Ankunft durchgestrichen davor -
      // wie in der Trefferliste: Plan und neue Zeit auf einen Blick.
      if (diff) box.append(el('s', 'live__eta-plan', fmtTime(ziel.leg.arrival)));
      box.append(el('strong', 'live__eta-time', (ca ? 'ca. ' : '') + fmtTime(new Date(at).toISOString())));
      if (diff == null) return;
      if (diff === 0) {
        box.append(el('span', 'live__eta-diff is-ok', 'pünktlich'));
        return;
      }
      const d = el('span', 'live__eta-diff' + (diff < 0 ? ' is-early' : diff >= 5 ? ' is-late' : ' is-slow'),
        diff > 0 ? `+${diff} min` : `${diff} min`);
      d.title = `geplant ${fmtTime(ziel.leg.arrival)}`;
      box.append(d);
    };

    const r = this.risk;
    if (r && (r.status === 'missed' || r.status === 'cancelled')) {
      // Takt: dieselbe Linie eine Fahrt später - die Ankunft verschiebt sich
      // um ungefähr so viel, wie die nächste Fahrt später abfährt.
      const n = this.taktFor === r.key ? this.taktNext : null;
      const leg = this.legs[r.legIndex];
      const ab = leg ? LiveTracker.legTime(leg, 'departure') : null;
      if (n && ab && an && r.status === 'missed') {
        const spaeter = r.arrivalAt + n.laterMin * 60000 - ab.at;
        zeile(`Ankunft ${name} mit der nächsten Fahrt`, an.at + Math.max(0, spaeter), true);
        return box;
      }
      const opts = this.optionsFor === r.key ? (this.options || []) : [];
      const frueh = opts
        .map((o) => Date.parse(o.arrivalReal || o.arrival || ''))
        .filter(Number.isFinite)
        .sort((x, y) => x - y)[0];
      if (frueh) {
        zeile(`Ankunft ${name} mit der nächsten Verbindung`, frueh, false);
        return box;
      }
      box.classList.add('is-broken');
      box.append(el('span', 'live__eta-label',
        r.status === 'cancelled' ? `${r.train} fällt aus — Ankunft ${name}` : `Anschluss ${r.train} weg — Ankunft ${name}`));
      if (Number.isFinite(plan)) box.append(el('s', 'live__eta-time', fmtTime(ziel.leg.arrival)));
      box.append(el('span', 'live__eta-diff is-late',
        this.optionsLoading ? 'suche Alternative …' : 'so nicht zu schaffen'));
      return box;
    }

    if (!an?.live) return null;
    zeile(an.at < Date.now() ? `Angekommen in ${name}` : `Ankunft ${name} voraussichtlich`, an.at, false);
    return box;
  }

  renderHead() {
    const head = el('div', 'live__head');

    const title = el('div', 'live__title');
    title.append(el('strong', null, this.journey.shared ? 'Geteilt' : 'Live'));
    const from = this.journey.legs?.[0]?.from?.name;
    const trains = this.journey.legs?.filter((l) => l.mode === 'train') || [];
    const to = trains[trains.length - 1]?.to?.name;
    if (from && to) title.append(el('span', 'live__route', `${from} → ${to}`));
    if (this.journey.rerouted) {
      const tag = el('span', 'live__rerouted', 'umdisponiert');
      title.append(tag);
      // Zurück zur ursprünglichen Verbindung - im Zug will man eine
      // Fehlentscheidung ohne Neusuche korrigieren können.
      if (this.journey.original) {
        const undo = el('button', 'live__undo', 'zurück');
        undo.type = 'button';
        undo.title = 'Wieder die ursprüngliche Verbindung verfolgen';
        undo.addEventListener('click', () => {
          const wasGps = this.gps;
          this.start(this.journey.original);
          if (wasGps) this.startGps();
        });
        title.append(undo);
      }
    }
    head.append(title);

    const ctl = el('div', 'live__ctl');

    const gpsBtn = el('button', 'live__gps', this.gps ? 'GPS aus' : 'Mitfahren (GPS)');
    gpsBtn.type = 'button';
    if (this.gps) gpsBtn.classList.add('is-on');
    gpsBtn.setAttribute('aria-pressed', String(this.gps));
    gpsBtn.addEventListener('click', () => this.toggleGps());
    ctl.append(gpsBtn);

    // Nur anbieten, wo es auch geht - über HTTP oder in Safari ohne
    // Startbildschirm-App gibt es keine Benachrichtigungen.
    if (LiveTracker.canNotify()) {
      const bell = el('button', 'live__gps live__notify', this.notify ? 'Hinweise an' : 'Benachrichtigen');
      bell.type = 'button';
      if (this.notify) bell.classList.add('is-on');
      bell.setAttribute('aria-pressed', String(this.notify));
      bell.title = this.notify
        ? 'Meldet Umstiege vorher, Ausfall, Verspätung ab 5 min und Gleiswechsel — antippen zum Abschalten.'
        : 'Umstiege ankündigen und bei Ausfall, Verspätung ab 5 min oder Gleiswechsel melden — auch bei gesperrtem Bildschirm.';
      bell.addEventListener('click', () => this.toggleNotify());
      ctl.append(bell);
    }

    // Die Route liegt auf der Live-Karte, einen Tab weiter.
    if (this.onShowMap) {
      const karte = el('button', 'live__gps live__map', 'Karte');
      karte.type = 'button';
      karte.title = 'Die Fahrt mit der Position des Zuges auf der Live-Karte zeigen.';
      karte.addEventListener('click', () => {
        this.map?.fitTracked();
        this.onShowMap();
      });
      ctl.append(karte);
    }

    // Ankunft teilen: ein Link, der beim Empfänger live mitläuft.
    const teilen = el('button', 'live__gps live__share', this.shareState || 'Teilen');
    teilen.type = 'button';
    teilen.title = 'Einen Link verschicken, mit dem andere diese Fahrt live mitverfolgen.';
    teilen.disabled = this.shareState === 'teile …';
    teilen.addEventListener('click', () => this.share());
    ctl.append(teilen);

    const stand = this.updatedAt ? `Stand ${fmtTime(this.updatedAt.toISOString())}` : '';
    const stamp = el('span', 'live__stamp',
      this.loading ? 'aktualisiert …'
        : this.offline ? `offline${stand ? ' · ' + stand : ''}`
        : stand);
    if (this.offline) stamp.classList.add('is-offline');
    ctl.append(stamp);

    const close = el('button', 'live__close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Live-Verfolgung beenden');
    close.addEventListener('click', () => this.stop());
    ctl.append(close);

    head.append(ctl);

    // Was "Hinweise an" gerade bedeutet - das hängt am Gerät und am Server.
    if (this.notify) {
      let text;
      if (this.push?.on && this.push?.running) {
        text = 'Auch bei gesperrtem Bildschirm: Abfahrt 15 Min vorher, Umstieg 5 Min vorher (Nahverkehr 2), '
          + 'Ankunft, Verspätung (sobald sie sich um 5 Min ändert), Gleiswechsel, Ausfall.';
      } else if (this.push?.on) {
        text = 'Hinweise vorerst nur, solange diese Seite offen ist — der Server-Takt für den '
          + 'gesperrten Bildschirm läuft gerade nicht.';
      } else if (IS_IOS && !IS_STANDALONE) {
        text = 'Bei gesperrtem Bildschirm geht es auf dem iPhone nur als App: in Safari Teilen → '
          + '„Zum Home-Bildschirm", dann dort „Benachrichtigen".';
      } else {
        text = 'Hinweise, solange diese Seite offen ist.';
      }
      head.append(el('p', 'live__notify-note', text));
    }
    return head;
  }

  /** Warnung samt auswählbarer Alternativen. */
  renderRisk() {
    const r = this.risk;
    const box = el('section', `live__risk live__risk--${r.status}`);

    const head = el('div', 'live__risk-head');
    head.append(el('strong', null, this.riskTitle(r)));
    head.append(el('span', 'live__risk-text', this.riskText(r)));
    box.append(head);

    // Im Takt ist die nächste Fahrt die ganze Antwort - schon im Satz oben.
    if (r.status !== 'cancelled' && this.taktFor === r.key && this.taktNext) {
      box.classList.add('live__risk--takt');
      return box;
    }
    if (r.status !== 'cancelled' && this.isTakt(r) && this.taktFor !== r.key) {
      box.append(el('p', 'live__risk-note', 'Nächste Fahrt dieser Linie wird geprüft …'));
      return box;
    }

    if (this.optionsLoading) {
      box.append(el('p', 'live__risk-note', 'Suche Alternativen …'));
      return box;
    }
    if (this.options.length === 0) {
      box.append(el('p', 'live__risk-note',
        'Keine spätere Verbindung gefunden — im Zug nach einer Umleitung fragen.'));
      return box;
    }

    box.append(el('p', 'live__risk-note',
      r.status === 'ok' ? 'Falls es nicht klappt:' : 'Stattdessen:'));

    const list = el('div', 'live__options');
    for (const opt of this.options.slice(0, OPTIONS_VISIBLE)) list.append(this.renderOption(opt));
    box.append(list);

    const rest = this.options.slice(OPTIONS_VISIBLE);
    if (rest.length > 0) {
      const mehr = bleibtOffen(el('details', 'live__msgs live__more-options'), 'live-moeglichkeiten');
      mehr.append(el('summary', null,
        rest.length === 1 ? 'eine weitere Möglichkeit' : `${rest.length} weitere Möglichkeiten`));
      const l2 = el('div', 'live__options');
      for (const opt of rest) l2.append(this.renderOption(opt));
      mehr.append(l2);
      box.append(mehr);
    }
    return box;
  }

  /** Eine Alternative als anklickbarer Vorschlag. */
  renderOption(opt, take = () => this.switchTo(opt), wo = null) {
    const btn = el('button', 'live__option');
    btn.type = 'button';

    const times = el('span', 'live__option-times',
      `${fmtTime(opt.departure)} → ${fmtTime(opt.arrival)}`);
    btn.append(times);

    const meta = [];
    // Aus den Abschnitten beschriften, mit derselben Regel wie überall sonst.
    const zuege = (opt.legs || []).filter((l) => l.mode === 'train').map(trainLabel);
    const namen = zuege.length ? zuege : (opt.trains || []);
    if (namen.length) meta.push(namen.join(' · '));
    if (typeof opt.changes === 'number') {
      meta.push(opt.changes === 0 ? 'direkt' : `${opt.changes} Umstieg${opt.changes > 1 ? 'e' : ''}`);
    }
    btn.append(el('span', 'live__option-meta', meta.join(' · ')));
    // Nur das Stück um den Ausfall ist neu, danach geht es wie geplant weiter.
    if (opt.bridged) btn.append(el('span', 'live__option-note', 'weiter wie geplant'));
    if (wo) btn.append(el('span', 'live__option-note', wo));

    // Wie viel später als ursprünglich geplant — die Zahl, die zählt.
    const lost = Math.round(
      (Date.parse(opt.arrival || '') - Date.parse(this.journey.arrival || '')) / 60000
    );
    if (Number.isFinite(lost) && lost > 0) {
      btn.append(el('span', 'live__option-lost', `+${lost} min`));
    }

    btn.append(el('span', 'live__option-take', 'übernehmen'));
    btn.addEventListener('click', take);
    return btn;
  }

  renderProgress(prog) {
    if (!prog) {
      return el('p', 'live__progress live__progress--wait', 'Warte auf Standort …');
    }
    const box = el('p', 'live__progress');
    const km = prog.metres >= 1000
      ? `${(prog.metres / 1000).toFixed(1)} km`
      : `${Math.round(prog.metres)} m`;

    // "in Zürich HB", nicht "an Zürich HB": Bahnhofsnamen tragen die
    // Präposition nicht mit, und "in" passt sowohl auf den Bahnhof als auch
    // auf den Ort. "an" klingt nur bei Halten ohne Ortsnamen richtig.
    box.textContent = prog.atStop
      ? `Du bist in ${prog.from.name}.`
      : prog.to
        ? `Zwischen ${prog.from.name} und ${prog.to.name} — ${km} hinter ${prog.from.name}.`
        : `${km} von ${prog.from.name}.`;

    if (prog.remaining > 0) {
      box.append(el('span', 'live__progress-rest',
        prog.remaining === 1 ? ' Noch 1 Halt.' : ` Noch ${prog.remaining} Halte.`));
    }
    return box;
  }

  /**
   * Die Zeile "Kommt vermutlich als RE 9 aus Ulm …" - nur für Züge, die am
   * Einstieg beginnen und dort noch keine Echtzeit haben (inbound.js).
   *
   * Geholt wird im Hintergrund, höchstens einmal je Minute; ist die Antwort
   * da, zeichnet das Panel neu.
   */
  inboundLine(entry) {
    const { leg, data } = entry;
    if (!wantsInbound(leg, data)) return null;
    const key = `${leg.from.id}|${leg.trainNumber || leg.line}|${leg.departure}`;
    const e = this.inbound.get(key);
    if (!e || (Date.now() - e.at > 60_000 && !e.loading)) {
      this.inbound.set(key, { at: Date.now(), link: e?.link ?? null, loading: true });
      inboundFor(leg).then((link) => {
        this.inbound.set(key, { at: Date.now(), link, loading: false });
        if (this.journey) this.render();
      });
    }
    const link = e?.link;
    if (!link) return null;
    const t = inboundText(link);
    const p = el('p', 'live__inbound' + (t.late ? ' is-late' : ''), t.text);
    p.title = t.title;
    return p;
  }

  renderLeg(entry) {
    const { leg, data, jid } = entry;
    const box = el('section', 'live__leg');

    const head = el('div', 'live__leg-head');
    head.append(el('span', 'live__leg-name', trainLabel(leg)));

    // ZWEI QUELLEN für die Verspätung, und die schlechtere zu nehmen wäre
    // falsch: der nachgeladene Zuglauf ist die frischere, aber die Ist-Zeiten
    // am Abschnitt selbst kommen von der DB und stehen auch dann da, wenn
    // HAFAS nichts weiß. Vorher zählte allein `data.hasRealtime` - dadurch
    // stand "keine Echtzeitdaten" an Abschnitten, deren Verspätung eine
    // Zeile weiter oben in der Trefferliste zu lesen war.
    const echtzeit = leg.hasRealtime || Boolean(leg.departureReal || leg.arrivalReal)
      || Boolean(data?.hasRealtime);
    // Der nachgeladene Zuglauf ist frischer als die Ist-Zeiten der Suche -
    // die stehen nach einer halben Stunde Fahrt noch auf dem alten Stand.
    const delay = LiveTracker.liveDelay(entry);

    const badge = el('span', 'live__delay');
    if (leg.cancelled || data?.cancelled) {
      badge.textContent = 'Fällt aus';
      badge.dataset.state = 'bad';
    } else if (!data && entry.src) {
      badge.textContent = 'lädt …';
      badge.dataset.state = 'unknown';
    } else if (!echtzeit) {
      badge.textContent = 'keine Echtzeitdaten';
      badge.dataset.state = 'unknown';
    } else if (typeof data?.delay === 'number' && delay != null && Math.abs(data.delay - delay) >= 5) {
      // JETZT UND AM AUSSTIEG GEHEN AUSEINANDER: NJ 40490 war unterwegs
      // +66, holte bis Amsterdam aber auf +6 auf. Nur die Zahl am Ausstieg
      // las sich wie ein Widerspruch zur Karte und zu den Zeiten darunter.
      const fmt = (d) => (d > 0 ? `+${d}` : d === 0 ? '±0' : String(d));
      badge.textContent = `jetzt ${fmt(data.delay)} · Ziel ${fmt(delay)} min`;
      badge.title = `Gerade ${data.delay} min verspätet, an ${leg.to?.name || 'deinem Ausstieg'} laut Prognose ${delay} min.`;
      const m = Math.max(data.delay, delay);
      badge.dataset.state = m >= 5 ? 'bad' : m > 0 ? 'warn' : 'good';
    } else if (delay > 0) {
      badge.textContent = `+${delay} min`;
      badge.dataset.state = delay >= 5 ? 'bad' : 'warn';
    } else {
      badge.textContent = 'pünktlich';
      badge.dataset.state = 'good';
    }
    head.append(badge);
    box.append(head);

    const zubringer = this.inboundLine(entry);
    if (zubringer) box.append(zubringer);

    // Ohne nachgeladenen Zuglauf die Halte aus der Suche - die tragen zwar
    // seltener Ist-Zeiten, sagen aber immerhin, wo es langgeht.
    const stops = data?.stops?.length ? data.stops : (leg.stops || []);

    // MELDUNGEN: NUR VOM EIGENEN ABSCHNITT, und nur einmal.
    //
    // Ein Zuglauf reicht weiter als die eigene Fahrt. Auf München–Freiburg
    // standen unter dem ICE ein defekter Aufzug in Salzburg und ein nicht
    // barrierefreier Bahnsteig in Villach — beides richtig, beides Hunderte
    // Kilometer entfernt, weil derselbe Zug dort vorher entlangkam. Jede
    // Meldung bringt deshalb ihren Geltungsbereich mit; hier wird er gegen
    // das eigene Teilstück geschnitten.
    const [vonIdx, bisIdx] = LiveTracker.ownSection(leg, stops);
    const neu = [];
    for (const m of data?.messages || []) {
      const text = typeof m === 'string' ? m : m?.text;
      if (!text || this.gezeigteMeldungen.has(text)) continue;

      // Meldung ohne Verortung gilt für den ganzen Lauf, also auch für uns.
      if (vonIdx >= 0 && typeof m === 'object'
        && Number.isInteger(m.from) && Number.isInteger(m.to)
        && (Math.max(m.from, m.to) < vonIdx || Math.min(m.from, m.to) > bisIdx)) {
        continue;
      }

      this.gezeigteMeldungen.add(text);
      // Ein Grund von der Tafel ist als solcher erkennbar.
      neu.push(typeof m === 'object' && m?.reason ? `Grund: ${text}` : text);
      if (neu.length >= 3) break;
    }

    // Zwei Zeilen, dann "…" - ein Tipp zeigt den ganzen Satz. Die
    // HAFAS-Überschriften sind zwar gekürzt, aber 130 Zeichen sind auf dem
    // Telefon trotzdem vier Zeilen.
    const zeile = (text) => {
      const z = el('p', 'live__leg-msg', text);
      z.title = text;
      z.tabIndex = 0;
      z.setAttribute('role', 'button');
      z.setAttribute('aria-expanded', 'false');
      const umschalten = () => {
        const offen = z.classList.toggle('is-open');
        z.setAttribute('aria-expanded', String(offen));
      };
      z.addEventListener('click', umschalten);
      z.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); umschalten(); }
      });
      return z;
    };
    if (neu.length > 0) box.append(zeile(neu[0]));
    if (neu.length > 1) {
      const mehr = bleibtOffen(el('details', 'live__msgs'), 'live-neu');
      mehr.append(el('summary', null,
        neu.length === 2 ? 'eine weitere Meldung' : `${neu.length - 1} weitere Meldungen`));
      for (const m of neu.slice(1)) mehr.append(zeile(m));
      box.append(mehr);
    }

    if (stops.length) box.append(this.renderStops(leg, stops));
    return box;
  }

  /**
   * Halte des Zuglaufs, beschränkt auf den Teil, den man tatsächlich mitfährt.
   *
   * traindetails liefert den kompletten Lauf — bei einem ICE von Hamburg nach
   * Basel wären das Dutzende Halte, von denen die meisten nichts mit der
   * eigenen Reise zu tun haben.
   */
  /**
   * Welchen Teil des Zuglaufs fährt man selbst?
   *
   * Ein ICE von Graz nach Münster hat vierunddreißig Halte; wer in München
   * einsteigt und in Mannheim aussteigt, fährt sieben davon. Die Grenzen
   * braucht nicht nur die Halteliste, sondern auch die Meldungsauswahl —
   * deshalb steht das hier für sich.
   *
   * @returns {[number, number]} Indizes in `all`, oder [-1, -1]
   */
  static ownSection(leg, all) {
    const idOf = (s) => String(s.id || '');
    let from = leg.from?.id ? all.findIndex((s) => idOf(s) === String(leg.from.id)) : -1;
    let to = leg.to?.id ? all.findIndex((s) => idOf(s) === String(leg.to.id)) : -1;
    // Ohne ID-Treffer über den Namen versuchen.
    if (from < 0) from = all.findIndex((s) => s.name === leg.from?.name);
    if (to < 0) to = all.findIndex((s) => s.name === leg.to?.name);
    return from >= 0 && to > from ? [from, to] : [-1, -1];
  }

  renderStops(leg, all) {
    const [from, to] = LiveTracker.ownSection(leg, all);
    const slice = from >= 0 ? all.slice(from, to + 1) : all;

    const list = el('ol', 'live__stops');
    const now = Date.now();

    slice.forEach((s, i) => {
      const li = el('li', 'live__stop');
      if (s.cancelled) li.classList.add('is-cancelled');
      if (s.extra) li.classList.add('is-extra');

      // Bereits passierte Halte treten zurück - der Blick soll nach vorn gehen.
      const t = Date.parse(s.departureReal || s.departure || s.arrivalReal || s.arrival || '');
      if (Number.isFinite(t) && t < now) li.classList.add('is-past');

      // JE HALT ANKUNFT UND ABFAHRT, jeweils Plan und Erwartung. Vorher
      // stand nur eine Zeit da, an Zwischenhalten die Abfahrt - wann man
      // ankommt, musste man sich denken. Am Einstieg zählt nur die Abfahrt,
      // am Ausstieg nur die Ankunft.
      const zeiten = el('span', 'live__stop-times');
      const zeile = (art, plan, real) => {
        const p = fmtTime(plan);
        if (!p) return;
        const z = el('span', 'live__stop-tline');
        z.append(el('span', 'live__stop-kind', art));
        const time = el('span', 'live__stop-time', p);
        z.append(time);
        const r = fmtTime(real);
        if (r && r !== p) {
          time.classList.add('is-shifted');
          const spaet = Math.round((Date.parse(real) - Date.parse(plan)) / 60000);
          const ist = el('span', 'live__stop-real' + (spaet < 5 ? ' is-minor' : ''), r);
          ist.title = spaet > 0 ? `${spaet} min später als geplant` : `${-spaet} min früher als geplant`;
          z.append(ist);
        } else if (r) {
          // Echtzeit da und pünktlich: das ist eine Auskunft, kein Fahrplan.
          time.classList.add('is-live');
          time.title = 'pünktlich laut Echtzeit';
        }
        zeiten.append(z);
      };
      // EINSTIEG AB: Am Einstieg zählt sonst nur die Abfahrt. Steht der Zug
      // dort schon vorher (Ankunft vor Abfahrt), steht darüber, ab wann man
      // einsteigen kann - mit Echtzeit, wenn es eine gibt.
      if (i === 0 && slice.length > 1 && s.arrival) {
        const an = Date.parse(s.arrivalReal || s.arrival);
        const ab = Date.parse(s.departureReal || s.departure || '');
        if (Number.isFinite(an) && Number.isFinite(ab) && ab - an >= 60000) {
          zeile('Einstieg ab', s.arrival, s.arrivalReal);
          // Eigene Zeile über der ganzen Reihe, nicht in der Zeitenspalte:
          // dort machte sie die Spalte breiter und schob den Namen aus der
          // Flucht der anderen Halte.
          const board = zeiten.lastElementChild;
          if (board) {
            board.classList.add('live__stop-tline--board');
            li.classList.add('has-board');
            li.append(board);
          }
        }
      }
      if (i > 0) zeile('an', s.arrival, s.arrivalReal);
      if (i < slice.length - 1 || slice.length === 1) zeile('ab', s.departure, s.departureReal);
      if (!zeiten.childElementCount) zeiten.append(el('span', 'live__stop-time', '--:--'));
      li.append(zeiten);

      const name = el('span', 'live__stop-name', s.name);
      if (s.extra) {
        const b = el('span', 'live__stop-badge', 'Zusatzhalt');
        b.title = 'Außerplanmäßiger Halt - steht nicht im Fahrplan.';
        name.append(b);
      }
      if (s.cancelled) name.append(el('span', 'live__stop-badge is-bad', 'entfällt'));
      li.append(name);
      // Das Gleis aus dem Zuglauf; fehlt es dort am Ein- oder Ausstieg, das
      // der Verbindung. Die U6 nach Klinikum Großhadern hat ihr Endgleis nur
      // dort (aus der Wende an der Endstation, withMvgPlatforms()).
      const ende = slice.length > 1 && i === slice.length - 1;
      const gleis = s.platform
        || (ende ? leg.to?.platformReal || leg.to?.platform : null)
        || (i === 0 && slice.length > 1 ? leg.from?.platformReal || leg.from?.platform : null)
        || null;
      // Ausstiegsseite am eigenen Ausstieg - nur für das Gleis, für das sie
      // berechnet wurde; nach einem Gleiswechsel stimmt sie nicht mehr.
      // Sie steht VOR dem Gleis, damit die Gleise rechts eine Flucht bilden.
      const geplant = String(leg.to?.platformReal || leg.to?.platform || '');
      if (i === slice.length - 1 && slice.length > 1 && leg.to?.exitSide
        && (!gleis || String(gleis) === geplant)) {
        const b = exitSideBadge(leg.to);
        if (b) li.append(b);
      }
      if (gleis) {
        // Gleiswechsel kenntlich machen: gegen das Plangleis der Verbindung
        // am Ein- und Ausstieg, unterwegs gegen das Plangleis des Zuglaufs.
        const plan = i === 0 && slice.length > 1 ? leg.from?.platform
          : ende ? leg.to?.platform
          : s.platformPlanned;
        const pill = platformLabel('live__stop-platform', gleis);
        if (plan && !LiveTracker.samePlatform(plan, gleis)) {
          pill.classList.add('is-changed');
          pill.title = `Gleiswechsel: jetzt Gleis ${gleis} statt ${plan}`;
          pill.append(el('s', 'live__stop-platform-old', String(plan)));
        }
        li.append(pill);
      }
      list.append(li);
    });
    return list;
  }
}
