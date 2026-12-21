/**
 * LiveTracker: Gründe, Gleiswechsel und die Echtzeit in der gemerkten Verbindung.
 *
 * Teil von live.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { api } from '../api.js';
import { GRUND_RE, minutenSpaet, tafelGruende } from './util.js';
import { LiveTracker } from './liveTracker.js';

/** Methoden von LiveTracker (siehe liveTracker.js). */
export const journeyStateMethods = {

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
  },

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
  },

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
    return minutenSpaet(plan, t.at);
  },
};

/** Statische Methoden von LiveTracker. */
export const journeyStateStatics = {

  /** Die Gründe vorn in die Meldungen des Zuglaufs, ohne Doppel. */
  withReasons(data, gruende) {
    if (!data || !gruende?.length) return data;
    const text = (m) => (typeof m === 'string' ? m : m?.text) || '';
    const da = new Set((data.messages || []).map(text));
    const neu = gruende.filter((g) => !da.has(g)).map((g) => ({ text: g, from: null, to: null, reason: true }));
    return neu.length ? { ...data, messages: [...neu, ...(data.messages || [])] } : data;
  },

  /**
   * Die Hinweise der DB-Abfahrtstafel zu genau diesem Zug (Name und
   * Planabfahrt am Einstieg). [] ohne Treffer oder bei einem Fehler.
   */
  async boardReasons(leg) {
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
      // AUCH AM AUSSTIEG: Die Verspätung kommt oft erst unterwegs dazu,
      // und dann steht der Grund nur auf der Ankunftstafel (ICE 592 nach
      // Frankfurt: "Technischer Defekt an einem anderen Zug", in München
      // noch nichts).
      const an = String(leg.arrival || '');
      if (!gruende.length && leg.to?.id && an.length >= 16) {
        const resAn = await api.departures({
          station: leg.to.id, lat: leg.to.lat, lon: leg.to.lon,
          date: an.slice(0, 10), time: an.slice(11, 16), type: 'arr', duration: 10,
        });
        const t2 = (resAn.departures || resAn.arrivals || []).find((d) => zug(d.name) === name
          && Date.parse(d.planned) === Date.parse(leg.arrival));
        gruende = (t2?.remarks || []).map((r) => (typeof r === 'string' ? r : r?.text) || '').filter(Boolean);
      }
    } catch { /* dann ohne Grund */ }
    tafelGruende.set(key, { at: Date.now(), gruende });
    return gruende;
  },

  /**
   * Sind zwei Gleisangaben dasselbe Gleis? "7" und "7 A-C" (mit Sektoren)
   * ja, "7" und "17" nicht. Sonst meldete die Verfolgung einen Gleiswechsel,
   * wo nur eine Quelle die Sektoren mitschreibt.
   */
  samePlatform(a, b) {
    const norm = (x) => String(x ?? '').trim().toLowerCase()
      .replace(/^gleis\s*/, '').replace(/\s+/g, '')
      .replace(/^(\d+)(?:[a-h]-[a-h]|[a-h]{2,})$/, '$1');
    return norm(a) === norm(b);
  },

  /**
   * Gleiswechsel eines Abschnitts an Ein- UND Ausstieg.
   *
   * Die Suche nennt das Plangleis, der Zuglauf das aktuelle - HAFAS setzt
   * dort das Ist-Gleis vor das Plangleis. Vorher zählte nur der Einstieg:
   * ein neues Ankunftsgleis (wichtig für den Umstieg) stand nirgends.
   *
   * @returns {{where:'ab'|'an', name:string, planned:string, now:string}[]}
   */
  platformChanges(entry) {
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
  },

  /**
   * Fährt der Zug an einem anderen Gleis ab als bei der Suche angegeben?
   *
   * @returns {?{planned:string, now:string}}
   */
  platformChange(entry) {
    const g = LiveTracker.platformChanges(entry).find((x) => x.where === 'ab');
    return g ? { planned: g.planned, now: g.now } : null;
  },
};
