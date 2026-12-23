/**
 * LiveTracker: Teilen, Benachrichtigungen und Push.
 *
 * Teil von live.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { notifyLead } from '../settings.js';
import { api } from '../api.js';
import { siteUrl } from '../site.js';
import { trainLabel } from '../map.js';
import { gleisWort } from '../render/platform.js';
import { DELAY_STEP_MIN, b64uBytes, fmtTime, nativePermission, nativePush, nativeToken, writeNotifyPref } from './util.js';
import { LiveTracker } from './liveTracker.js';

/** Methoden von LiveTracker (siehe liveTracker.js). */
export const notifyMethods = {

  /**
   * Die Fahrt teilen.
   *
   * Die Verbindung geht an den eigenen Server (sie ist zu groß für eine
   * Adresse) und kommt unter einer zufälligen Kennung zurück. Der Link
   * öffnet beim Empfänger dieselbe Verfolgung; die Echtzeit holt sich dessen
   * Browser selbst. Auf dem Telefon öffnet sich das Teilen-Menü, sonst
   * landet Text und Link in der Zwischenablage.
   */
  /** @param {{abholen?: boolean}} [opts] abholen: beim Empfänger steht, wann er losfahren muss */
  async share({ abholen = false } = {}) {
    if (!this.journey) return;
    this.shareWahl = false;
    this.shareState = 'teile …';
    this.render();
    try {
      const res = await api.share(this.journey);
      // Auf die Website, nicht auf die eigene Adresse: in der App wäre das
      // "localhost" (siehe site.js).
      const url = new URL(siteUrl());
      url.searchParams.set('live', res.id);
      if (abholen) url.searchParams.set('abholen', '1');
      const text = this.shareText(abholen);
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
  },

  /**
   * Der Satz zum Link: wo man ist, wann man ankommt.
   * "Unterwegs nach Frankfurt(Main)Hbf mit ICE 724, Ankunft 12:07 (+4 min)."
   */
  shareText(abholen = false) {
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
      + (abholen ? '. Holst du mich ab? Hier steht, wann du losfahren musst:' : '. Live mitverfolgen:');
  },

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
  },

  /**
   * LÄUFT DER SERVER-TAKT INZWISCHEN? Gefragt wurde nur beim Anmelden -
   * stand er da gerade still, blieb der Satz "nur solange die Seite offen
   * ist" stehen, obwohl die Hinweise längst kamen (und umgekehrt).
   * Höchstens alle zwei Minuten, und nur solange die Hinweise an sind.
   */
  async checkPushTakt() {
    if (!this.push?.on || Date.now() - (this.taktGefragt || 0) < 2 * 60_000) return;
    this.taktGefragt = Date.now();
    try {
      const { running } = await api.pushKey();
      if (this.push?.on && Boolean(running) !== this.push.running) {
        this.push.running = Boolean(running);
        this.render();
      }
    } catch { /* dann gilt der letzte Stand */ }
  },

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
  },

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
  },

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
          title: `${gleisWort(entry.leg, true)}wechsel: ${label}`,
          body: g.where === 'ab'
            ? `In ${g.name} jetzt ${gleisWort(entry.leg, true)} ${g.now} statt ${g.planned}.`
            : `Ankunft in ${g.name} jetzt auf ${gleisWort(entry.leg, true)} ${g.now} statt ${g.planned}.`,
        });
      }
    });
    return out;
  },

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
  },
};

/** Statische Methoden von LiveTracker. */
export const notifyStatics = {

  /** Kann dieser Browser überhaupt benachrichtigen? */
  canNotify() {
    if (nativePush()) return true;
    return typeof window !== 'undefined' && 'Notification' in window && window.isSecureContext;
  },

  /**
   * Kann er es auch bei gesperrtem Bildschirm (Web Push)? Auf dem iPhone nur
   * als App vom Home-Bildschirm - in Safari selbst fehlt der PushManager.
   */
  canPush() {
    if (nativePush()) return true;
    return LiveTracker.canNotify() && 'serviceWorker' in navigator && 'PushManager' in window;
  },

  /**
   * Eine Benachrichtigung zeigen.
   *
   * Über den Service Worker, wenn einer läuft: Chrome auf Android wirft bei
   * `new Notification()` einen Fehler und kennt nur diesen Weg. Der
   * Konstruktor bleibt die Rückfallebene für Desktop-Browser ohne
   * Service Worker.
   */
  async showNotification(title, body, kind) {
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
  },
};
