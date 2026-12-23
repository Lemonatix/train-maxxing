/**
 * Ansicht "Reisen": die gemerkten Verbindungen.
 *
 * Ganz oben die Pendelstrecken (commuteView.js), dann die kommenden Reisen
 * nach Tag gruppiert, darunter zugeklappt die vergangenen.
 * Für Reisen der nächsten zwölf Stunden holt die Ansicht die Echtzeit des
 * ersten Zuges - dieselbe Abfrage wie die Live-Verfolgung (fetchRun) -, damit
 * "fährt mein Zug pünktlich?" ohne weiteren Tipp beantwortet ist.
 */
import { rueckblickKarte } from './extras/rueckblick.js';
import { geldKarte, geldZurueck, spaeterZeile } from './extras/geldzurueck.js';
import { alarmTeile, preisalarm } from './extras/preisalarm.js';
import { trips, arrivalOf, isPast } from './trips.js';
import { api } from './api.js';
import { tripAlerts } from './live/alerts.js';
import { LiveTracker } from './live.js';
import { bleibtOffen, istGrund } from './live/util.js';
import { trainLabel, RouteMap } from './map.js';
import { journeyToIcs, icsFileName, downloadIcs } from './ics.js';
import { gleisWort, renderJourneyCard } from './render.js';
import { typeOf } from './data/trains.js';
import { pendingLoads } from './prefetch.js';
import { commutes } from './commutes.js';
import { createCommuteView } from './commuteView.js';

/** Nur für bald abfahrende Reisen lohnt die Echtzeit - und sie kostet je Reise eine Abfrage. */
const LIVE_WINDOW_MS = 12 * 3600_000;
/** Echtzeit gilt so lange, dann wird beim nächsten Öffnen neu gefragt. */
const LIVE_TTL_MS = 60_000;
/**
 * So lange nach der geplanten Ankunft wird noch nachgefragt, ob die Reise
 * wirklich vorbei ist. Eine Stunde Verspätung stand sonst schon als
 * "Vergangen" da, während man noch im Zug saß.
 */
const RECHECK_AFTER_MS = 6 * 3600_000;
/**
 * Bis so kurz vor der Abfahrt werden ALLE Züge einer Reise nachgeladen, nicht
 * nur der erste - für den Kasten "Wichtig für deine Reisen": eine Störung auf
 * dem zweiten Abschnitt will man vor dem Losfahren wissen. Gleich dem
 * Fenster des Kastens: mit drei Stunden stand dort bei einer Reise am Abend
 * nur, was den ersten Zug betraf - der Kasten wirkte wie "nur ein Hinweis".
 */
const ALL_RUNS_BEFORE_MS = LIVE_WINDOW_MS;
/** So lange nach der Ankunft kennt die Auskunft den Zuglauf mit Echtzeit meist noch. */
const NACHSEHEN_MS = 36 * 3600_000;
/** So viele Hinweise stehen sofort da, der Rest ist einen Tipp entfernt. */
const ALERTS_VISIBLE = 4;
/** So lange gilt die nächste Fahrt einer Linie, dann wird die Tafel neu gefragt. */
const TAKT_TTL_MS = 5 * 60_000;


/**
 * GRUND FÜR EINEN AUSFALL von der Abfahrtstafel. Der Zuglauf sagt oft nur
 * "Fahrt fällt aus zwischen …", und die DB-Fahrt fehlt, weil die DB einen
 * ausgefallenen Zug in keiner Verbindung mehr anbietet. Ihre Tafel nennt
 * den Grund aber ("Streckensperrung" beim ICE 517 in Stuttgart). Ebenso
 * ab fünf Minuten Verspätung. Nur ohne Grund im Zuglauf - eine Abfrage
 * mehr, und nur dann (LiveTracker.boardReasons, fünf Minuten gemerkt).
 */
async function withBoardReasons(legs, runs) {
  await Promise.all(legs.map(async (leg, i) => {
    const run = runs[i];
    if (!run) return;
    // Ausfall oder ab fünf Minuten spät (wie im Live-Fenster).
    const entry = { leg, data: run };
    if (!LiveTracker.isCancelled(entry) && (LiveTracker.liveDelay(entry) || 0) < 5) return;
    const text = (m) => (typeof m === 'string' ? m : m?.text) || '';
    if ((run.messages || []).some((m) => istGrund(text(m)))) return;
    // Vorne: auf der Tafel steht der Grund, im Zuglauf oft nichts.
    runs[i] = LiveTracker.withReasons(run, await LiveTracker.boardReasons(leg));
  }));
}

/**
 * Die Ist-Zeiten der nachgeladenen Zugläufe in die gemerkte Verbindung
 * einsetzen - eine Kopie, die gespeicherte bleibt, wie sie war. Danach zeigt
 * der Streckenverlauf an jedem Halt Plan- und Ist-Zeit.
 */
function withRuns(journey, runs) {
  if (!runs?.size) return journey;
  const legs = journey.legs.map((leg) => {
    const run = runs.get(leg);
    if (!run?.stops?.length) return leg;
    const byId = new Map(run.stops.filter((s) => s.id).map((s) => [String(s.id), s]));
    const live = (s) => byId.get(String(s?.id || '')) || run.stops.find((x) => x.name === s?.name);
    const stops = (leg.stops || []).map((s) => {
      const r = live(s);
      return r ? {
        ...s,
        arrivalReal: r.arrivalReal ?? s.arrivalReal,
        departureReal: r.departureReal ?? s.departureReal,
        platform: r.platform ?? s.platform,
        cancelled: r.cancelled || s.cancelled,
      } : s;
    });
    const ein = live(leg.from);
    const aus = live(leg.to);
    // Gleiswechsel aus dem Zuglauf: "Wichtig für deine Reisen" sagte schon
    // "Gleis 15 statt 14", die Karte zeigte weiter Gl. 14.
    const gleis = (ort, r) => (r?.platform && ort && String(r.platform).trim() !== String(ort.platform || '').trim()
      ? { ...ort, platformReal: String(r.platform).trim() } : ort);
    return {
      ...leg,
      from: gleis(leg.from, ein),
      to: gleis(leg.to, aus),
      stops,
      departureReal: ein?.departureReal ?? leg.departureReal,
      arrivalReal: aus?.arrivalReal ?? leg.arrivalReal,
      cancelled: leg.cancelled || Boolean(run.cancelled),
    };
  });
  return { ...journey, legs };
}

const el = (tag, className, text) => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
};

/** "Heute", "Morgen", sonst "Fr., 24. Okt." */
function dayLabel(iso) {
  const d = new Date(iso);
  const tag = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((tag(d) - tag(new Date())) / 86400_000);
  if (diff === 0) return 'Heute';
  if (diff === 1) return 'Morgen';
  if (diff === -1) return 'Gestern';
  return d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * @param {HTMLElement} root  Container der Ansicht
 * @param {object} actions
 *   track(journey)    Live-Verfolgung starten
 *   isTracking(j)     läuft sie für diese Reise?
 *   liveJourney()     die gerade verfolgte Fahrt samt Zugläufen ({journey, runs}) oder null
 *   search(trip)      dieselbe Strecke neu suchen (zur Abfahrtszeit)
 *   state             App-Zustand (Modus, Klasse) für den Streckenverlauf
 *   loadPlatforms, loadSequence  wie in der Trefferliste: Lageplan, Wagenreihung
 *   searchCommute(c, date)       eine Pendelstrecke in der Suche öffnen
 */
export function initTrips(root, actions) {
  const live = new Map(); // key -> {at, delay, cancelled, error}
  const offen = new Set(); // Reisen mit aufgeklapptem Streckenverlauf
  const kmVersucht = new Set(); // Reisen, deren Zuglänge schon nachgeladen wurde
  const takt = new Map(); // "Reise|Abschnitt" -> {at, felder}, siehe ladeTakt()

  /** Was die Tafel schon ergeben hat, in die frisch gelesene Reise einsetzen. */
  function setzeTakt(t, j) {
    j.legs.forEach((leg, i) => Object.assign(leg, takt.get(`${t.key}|${i}`)?.felder));
  }

  /**
   * Knapper Umstieg auf S-Bahn, Bus oder Tram: wann kommt die nächste? Die
   * Trefferliste fragt das selbst (ensureFallbacks), hier fragte niemand -
   * "nächste Fahrt dieser Linie wird geprüft …" blieb für immer stehen.
   * Nur für aufgeklappte Reisen: erst dort steht der Satz.
   */
  function ladeTakt(t, j) {
    if (!actions.loadNextOnLine) return;
    const frei = j.legs.map((leg, i) => {
      const e = takt.get(`${t.key}|${i}`);
      const { nextOnLine, nextOnLineState, fallbacks, fallbackState, ...rest } = leg;
      return e && Date.now() - e.at < TAKT_TTL_MS ? leg : rest;
    });
    for (const { kind, leg, dest } of pendingLoads([{ journey: { ...j, legs: frei } }], 1)) {
      if (kind !== 'nextOnLine') continue;
      const key = `${t.key}|${frei.indexOf(leg)}`;
      // Beim Erneuern bleibt die alte Auskunft stehen, bis die neue da ist.
      const alt = takt.get(key)?.felder;
      takt.set(key, { at: Date.now(), felder: alt || { nextOnLineState: 'loading' } });
      const zeigen = () => {
        const { nextOnLine, nextOnLineState, fallbacks, fallbackState } = leg;
        takt.set(key, { at: Date.now(), felder: { nextOnLine, nextOnLineState, fallbacks, fallbackState } });
        if (aktiv) render();
      };
      actions.loadNextOnLine(leg, dest, alt ? null : zeigen).then(zeigen);
    }
  }

  /**
   * Genaue Kilometer auch für Reisen, die ohne Zuglänge gemerkt wurden:
   * einmal je Reise den Verlauf laden (eine Anfrage für alle) und die Länge
   * festhalten. Danach zeichnet trips.onChange mit der genauen Zahl neu.
   */
  function nachKm(liste) {
    const fehlt = liste.filter((t) => !kmVersucht.has(t.key)
      && t.journey.legs.some((l) => l.mode === 'train' && !(l.railMeters > 0)));
    if (!fehlt.length || !actions.loadLines) return;
    fehlt.forEach((t) => kmVersucht.add(t.key));
    for (const t of fehlt) {
      Promise.resolve(actions.loadLines(t.journey))
        .then(() => trips.noteRailMeters(t.key, t.journey))
        .catch(() => {});
    }
  }
  // "Route auf der Karte" je Reise: Hülle und Karte bleiben über das Neu-
  // zeichnen erhalten (die Echtzeit zeichnet die Liste immer wieder neu).
  const routen = new Map(); // key -> {huelle, map, journey}
  // "Vergangen" bleibt offen, wenn die Liste neu gezeichnet wird - etwa nach
  // dem Löschen einer alten Reise. Vorher klappte es dabei jedes Mal zu.
  let vergangenOffen = false;
  let aktiv = false;

  trips.onChange(() => { if (aktiv) render(); });
  commutes.onChange(() => { if (aktiv) render(); });
  geldZurueck.onChange(() => { if (aktiv) render(); });
  preisalarm.onChange(() => { if (aktiv) render(); });
  const pendeln = createCommuteView({
    track: actions.track,
    isTracking: actions.isTracking,
    search: actions.searchCommute,
    state: actions.state,
    onUpdate: () => { if (aktiv) render(); },
  });

  async function ladeEchtzeit(t) {
    const alt = live.get(t.key);
    if (alt && Date.now() - alt.at < LIVE_TTL_MS) return;
    const legs = LiveTracker.trackableLegs(t.journey);
    const leg = legs[0];
    const src = leg ? LiveTracker.sourceOf(leg) : null;
    if (!src) return;
    live.set(t.key, { ...alt, at: Date.now(), loading: true });
    try {
      const res = await LiveTracker.fetchRun({ leg, jid: leg.jid, src });
      const entry = { leg, data: res.train };
      // Je Zug der Zuglauf, in der Reihenfolge von trackableLegs().
      const runs = legs.map((l, i) => (i === 0 ? res.train : null));
      // Unterwegs: auch die übrigen Züge, damit jeder Halt seine Ist-Zeit
      // hat und die Ankunft am Ziel stimmt.
      if (Date.parse(t.journey.departure) < Date.now() + ALL_RUNS_BEFORE_MS) {
        await Promise.all(legs.map(async (l, i) => {
          const s = LiveTracker.sourceOf(l);
          if (i === 0 || !s) return;
          try { runs[i] = (await LiveTracker.fetchRun({ leg: l, jid: l.jid, src: s })).train; } catch { /* dann ohne */ }
        }));
      }
      await withBoardReasons(legs, runs);
      // Die echte Ankunft festhalten: an ihr hängt, ob die Reise schon
      // unter "Vergangen" gehört.
      const an = LiveTracker.stopTime(runs[runs.length - 1], legs[legs.length - 1].to, 'arrival');
      if (an?.live) trips.noteArrival(t.key, new Date(an.at).toISOString());
      // Den einfahrenden Zug fragt die Karte selbst (readyLine in render.js).
      live.set(t.key, {
        at: Date.now(),
        delay: res.train?.hasRealtime ? LiveTracker.liveDelay(entry) : null,
        cancelled: LiveTracker.isCancelled(entry),
        label: trainLabel(leg),
        runs,
      });
    } catch {
      live.set(t.key, { at: Date.now(), error: true });
    }
    if (aktiv) render();
  }

  function renderTrip(t) {
    const s = live.get(t.key);
    // trips.all() liest bei jedem Zeichnen neu - die Zugläufe hängen
    // deshalb am Index, nicht am Objekt.
    const runs = new Map(LiveTracker.trackableLegs(t.journey).map((l, i) => [l, s?.runs?.[i]]));
    const j = withRuns(t.journey, runs);
    // Ist-Zeiten des ersten und letzten Zuges in den Kopf der Karte, wie in
    // der Trefferliste: Plan durchgestrichen, Ist daneben.
    const zuege = j.legs.filter((l) => l.mode !== 'walk');
    if (zuege.length && j.legs[0] === zuege[0] && zuege[0].departureReal) j.departureReal = zuege[0].departureReal;
    const letzter = zuege[zuege.length - 1];
    if (letzter && j.legs[j.legs.length - 1] === letzter && letzter.arrivalReal) j.arrivalReal = letzter.arrivalReal;
    const li = el('li', 'trip');
    li.dataset.trip = t.key;
    const vorbei = isPast(t);
    if (vorbei) li.classList.add('is-past');

    // Aufgeklappt bleibt aufgeklappt, auch wenn die Echtzeit neu zeichnet.
    j._detailsOpen = offen.has(t.key);
    setzeTakt(t, j);
    if (!vorbei && j._detailsOpen) ladeTakt(t, j);
    const karte = renderJourneyCard(j, actions.state, {
      ...actions,
      trackable: (x) => !vorbei && LiveTracker.trackableLegs(x).length > 0,
      isTracking: actions.isTracking,
      toggle: (x) => { actions.track(x); render(); },
      isSaved: () => true,
      toggleSave: () => { trips.remove(t.key); return false; },
      compact: true,
    });
    karte.classList.add('trip__card');
    karte.querySelector('.journey__details')?.addEventListener('toggle', (e) => {
      if (e.target.open) offen.add(t.key); else offen.delete(t.key);
      if (e.target.open && !vorbei) ladeTakt(t, j);
    });

    // Echtzeit des ersten Zuges, wenn die Reise bald losgeht - und solange
    // sie noch laufen könnte, auch wenn sie nach Fahrplan schon vorbei ist.
    const ab = Date.parse(j.departure);
    const laufend = ab - Date.now() < LIVE_WINDOW_MS && arrivalOf(t) + RECHECK_AFTER_MS > Date.now();
    if (laufend && (!s || Date.now() - s.at > LIVE_TTL_MS)) ladeEchtzeit(t);
    // Schon vorbei, aber die echte Ankunft fehlt: einmal nachsehen, für "Geld zurück".
    else if (vorbei && !t.arrived && !s && Date.now() - arrivalOf(t) < NACHSEHEN_MS) ladeEchtzeit(t);
    const knoepfe = karte.querySelector('.card-actions') || el('div', 'card-actions');
    if (!vorbei && ab - Date.now() < LIVE_WINDOW_MS) {
      let text = 'Echtzeit wird geladen …';
      let cls = 'is-unknown';
      if (s?.cancelled) { text = `${s.label} fällt aus`; cls = 'is-bad'; }
      else if (s?.error) { text = 'Echtzeit gerade nicht verfügbar'; }
      else if (s && !s.loading && s.delay == null) { text = 'Noch keine Echtzeit — Fahrplan'; }
      else if (t.arrived) { text = 'Reise beendet'; cls = 'is-good'; }
      else if (s?.delay > 0) { text = `${s.label}: +${s.delay} min`; cls = s.delay >= 5 ? 'is-bad' : 'is-warn'; }
      else if (s && !s.loading) { text = `${s.label}: pünktlich`; cls = 'is-good'; }
      // Der einfahrende Zug steht schon auf der Karte (readyLine).
      const zeilen = [el('p', `trip__live ${cls}`, text)];
      if (knoepfe.parentNode) knoepfe.before(...zeilen);
      else karte.querySelector('.chain')?.after(...zeilen);
    }

    const neu = el('button', 'live-btn', vorbei ? 'Wieder suchen' : 'Neu suchen');
    neu.type = 'button';
    neu.title = 'Dieselbe Strecke zur selben Zeit suchen - mit aktuellen Preisen und Alternativen.';
    neu.addEventListener('click', (e) => { e.stopPropagation(); actions.search(t); });

    // In den Kalender - nur für Reisen, die noch kommen. Eine vergangene
    // Reise nachträglich einzutragen braucht niemand.
    const kalender = vorbei ? null : el('button', 'live-btn', 'In den Kalender');
    if (kalender) {
      kalender.type = 'button';
      kalender.title = 'Als Termin speichern (.ics) - mit Zügen, Umstiegen und Gleisen.';
      kalender.addEventListener('click', (e) => {
        e.stopPropagation();
        // Fahrplanzeiten, nicht die Ist-Zeiten von eben: der Termin soll
        // stehen, was gebucht ist; die Lage zeigt die App.
        const text = journeyToIcs(t.journey, { uid: `${t.key}@train-maxxing`, label: trainLabel });
        if (text) downloadIcs(icsFileName(t.journey), text);
      });
    }

    // Das ✕ bleibt ganz rechts (margin-left: auto), die Knöpfe davor.
    const weg = knoepfe.querySelector('.trip__remove');
    const alarm = vorbei ? { knopf: null, zeile: null } : alarmTeile(t, render);
    for (const b of [kalender, neu, alarm.knopf].filter(Boolean)) {
      if (weg) weg.before(b); else knoepfe.append(b);
    }
    if (!knoepfe.parentNode) karte.querySelector('.chain')?.after(knoepfe);

    // ROUTE AUF DER KARTE, wie bei den Verbindungen: zugeklappt, die Karte
    // wird erst beim Aufklappen gebaut.
    const vor = karte.querySelector(':scope > .card-actions, :scope > .journey__details');
    karte.insertBefore(routeKarte(t), vor);
    const unten = vorbei ? spaeterZeile(t) : alarm.zeile;
    if (unten) knoepfe.after(unten);

    li.append(karte);
    return li;
  }

  function routeKarte(t) {
    let r = routen.get(t.key);
    if (!r) {
      const huelle = el('details', 'journey__details journey__route');
      huelle.append(el('summary', null, 'Route auf der Karte'));
      huelle.addEventListener('click', (e) => e.stopPropagation());
      // Die Fläche für die Karte steht von Anfang an drin - sonst kam sie
      // erst nach dem Aufklappen dazu und die Höhe sprang, statt zu gleiten.
      const box = el('div', 'map journey__map');
      huelle.append(box);
      r = { huelle, map: null, journey: null };
      huelle.addEventListener('toggle', () => {
        if (!huelle.open) return;
        if (!r.map) r.map = new RouteMap(box);
        // Erst offen im Dokument messen - zugeklappt ist die Karte null Pixel breit.
        r.map.setData([{ journey: r.journey }], 0, null);
        r.map.fit();
        r.map.render();
        // Abschnitte ohne Verlauf (DB) nachladen, wie bei den Verbindungen.
        Promise.resolve(actions.loadLines?.(r.journey)).then((neu) => {
          if (neu && huelle.open) r.map.render();
        }).catch(() => {});
      });
      routen.set(t.key, r);
    }
    r.journey = t.journey;
    return r.huelle;
  }

  /**
   * "Wichtig für deine Reisen": was sich an den kommenden Reisen geändert
   * hat, oben auf einen Blick - die Karten darunter bleiben kompakt. Ein
   * Tipp auf einen Hinweis springt zur Reise.
   */
  function renderAlerts(kommend, jetzt) {
    const zeilen = [];
    for (const t of kommend) {
      if (Date.parse(t.journey.departure) - jetzt > LIVE_WINDOW_MS) continue;
      // Die verfolgte Fahrt hat ihre Hinweise oben in der Live-Verfolgung
      // (v2.0) - hier nicht noch einmal.
      if (actions.isTracking?.(t.journey)) continue;
      const s = live.get(t.key);
      for (const h of tripAlerts(t.journey, s?.runs)) zeilen.push({ ...h, t });
    }
    if (!zeilen.length) return null;
    zeilen.sort((a, b) => b.level - a.level);

    const box = el('section', 'trips__alerts');
    box.append(el('h3', 'trips__alerts-title', 'Wichtig für deine Reisen'));
    const zeile = (h) => {
      const li = el('li', `trips__alert is-l${h.level}`);
      const j = h.t.journey;
      const von = h.t.from?.name || j.legs[0]?.from?.name || '?';
      const nach = h.t.to?.name || j.legs[j.legs.length - 1]?.to?.name || '?';
      const ab = new Date(j.departure);
      const wann = `${dayLabel(j.departure)} ${ab.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`;
      li.append(el('span', 'trips__alert-trip', `${h.t.live ? 'Live · ' : ''}${wann} · ${von} → ${nach}`), el('span', 'trips__alert-text', h.text));
      li.tabIndex = 0;
      li.setAttribute('role', 'button');
      // Die verfolgte, nicht gemerkte Fahrt steht im Live-Fenster darüber.
      const hin = () => (h.t.live ? document.getElementById('live-panel')
        : root.querySelector(`[data-trip="${CSS.escape(h.t.key)}"]`))
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      li.addEventListener('click', hin);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); hin(); } });
      return li;
    };
    const ul = el('ul', 'trips__alerts-list');
    zeilen.slice(0, ALERTS_VISIBLE).forEach((h) => ul.append(zeile(h)));
    box.append(ul);
    if (zeilen.length > ALERTS_VISIBLE) {
      const mehr = bleibtOffen(el('details', 'trips__alerts-more'), 'reisen-hinweise');
      const rest = zeilen.length - ALERTS_VISIBLE;
      mehr.append(el('summary', null, rest === 1 ? 'ein weiterer Hinweis' : `${rest} weitere Hinweise`));
      const ul2 = el('ul', 'trips__alerts-list');
      zeilen.slice(ALERTS_VISIBLE).forEach((h) => ul2.append(zeile(h)));
      mehr.append(ul2);
      box.append(mehr);
    }
    return box;
  }

  /**
   * DIE NÄCHSTE REISE groß obenauf, wenn sie in den nächsten 36 Stunden
   * abfährt: wann, von wo, welches Gleis, wie viel Verspätung. Nur Anzeige -
   * sie fragt nichts eigenes ab und startet keine Verfolgung, sie liest
   * dieselbe Echtzeit wie die Karte darunter. Der Knopf schaltet die
   * Verfolgung genauso wie der in der Karte.
   */
  function renderNext(t, jetzt) {
    const ab0 = Date.parse(t.journey.departure);
    if (!Number.isFinite(ab0) || ab0 - jetzt > 36 * 3600_000) return null;
    const s = live.get(t.key);
    const runs = new Map(LiveTracker.trackableLegs(t.journey).map((l, i) => [l, s?.runs?.[i]]));
    const j = withRuns(t.journey, runs);
    const erster = j.legs.find((l) => l.mode !== 'walk') || j.legs[0];
    const ab = Date.parse(erster?.departureReal || erster?.departure || t.journey.departure);
    const plan = Date.parse(erster?.departure || t.journey.departure);
    const delay = Number.isFinite(ab) && Number.isFinite(plan) ? Math.floor(ab / 60000) - Math.floor(plan / 60000) : 0;
    const uhr = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    const min = Math.round((ab - jetzt) / 60000);
    const von = t.from?.name || j.legs[0]?.from?.name || '?';
    const nach = t.to?.name || j.legs[j.legs.length - 1]?.to?.name || '?';

    const box = el('section', 'trips__next' + (s?.cancelled ? ' is-cancelled' : delay >= 5 ? ' is-late' : ''));
    box.setAttribute('aria-label', 'Nächste Reise');

    // v2.0, aufgebaut wie "Unterwegs" im Entwurf: oben Zug, Richtung und
    // Lage; darunter groß die Abfahrt links und "noch …" rechts.
    const kopf = el('div', 'trips__next-head');
    kopf.append(el('span', 'trips__next-kicker', 'Nächste Reise'));
    if (erster && erster.mode !== 'walk') {
      const chip = el('span', 'chip ' + (typeOf(erster)?.longDistance ? 'chip--fern' : 'chip--nah'), trainLabel(erster));
      kopf.append(chip);
    }
    kopf.append(el('span', 'trips__next-route', `${von} → ${nach}`));
    const lage = s?.cancelled ? ['fällt aus', 'is-bad'] : delay >= 5 ? [`+${delay} min`, 'is-warn']
      : delay > 0 ? [`+${delay} min`, 'is-minor'] : null;
    if (lage) kopf.append(el('span', `trips__next-badge ${lage[1]}`, lage[0]));
    box.append(kopf);

    const eta = el('div', 'trips__next-main');
    const links = el('div', 'trips__next-col');
    // Unterwegs zählt die Ankunft, vorher die Abfahrt.
    const letzter = [...j.legs].reverse().find((l) => l.mode !== 'walk');
    const an = Date.parse(letzter?.arrivalReal || letzter?.arrival || t.journey.arrival);
    const unterwegs = min <= 0 && Number.isFinite(an) && an > jetzt;
    // Angekommen: "beendet", bis die Reise nach ein paar Minuten unter
    // "Vergangen" liegt. Ohne Meldung weiß das niemand - dann "laut Plan".
    const amZiel = min <= 0 && Number.isFinite(an) && an <= jetzt;
    if (amZiel) kopf.querySelector('.trips__next-kicker').textContent = t.arrived ? 'Gerade angekommen' : 'Müsste angekommen sein';
    links.append(el('span', 'trips__next-label', amZiel && t.arrived ? `Angekommen in ${nach}`
      : unterwegs || amZiel ? `Ankunft ${nach}` : `Abfahrt ${erster?.from?.name || von}`));
    const zeit = el('span', 'trips__next-time', uhr(unterwegs || amZiel ? an : ab));
    if (delay > 0 && !unterwegs && !amZiel) zeit.append(el('s', 'trips__next-plan', uhr(plan)));
    links.append(zeit);
    const rechts = el('div', 'trips__next-col trips__next-col--right');
    // Kurz, damit es groß neben die Abfahrt passt: "45 min", "13:30 h".
    // "noch 14:21 h" vor der Abfahrt las sich, als wäre man schon unterwegs.
    const dauer = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`);
    rechts.append(el('span', 'trips__next-label', unterwegs ? 'noch' : amZiel ? 'Reise' : min > 0 ? 'Reise startet in' : ''),
      el('span', 'trips__next-when', unterwegs ? dauer(Math.ceil((an - jetzt) / 60000)) : amZiel ? 'beendet' : min > 0 ? dauer(min) : 'fährt jetzt'));
    eta.append(links, rechts);
    box.append(eta);

    const info = [];
    const gl = erster?.from?.platformReal || erster?.from?.platform;
    if (gl) info.push(erster?.from?.platformReal ? `${gleisWort(erster, true)} ${gl} (statt ${erster.from.platform})` : `${gleisWort(erster, true)} ${gl}`);
    const umstiege = j.legs.filter((l) => l.mode !== 'walk').length - 1;
    info.push(umstiege <= 0 ? 'direkt' : `${umstiege} Umstieg${umstiege === 1 ? '' : 'e'}`);
    box.append(el('p', 'trips__next-info', info.join(' · ')));

    const reihe = el('div', 'trips__next-row');
    if (LiveTracker.trackableLegs(t.journey).length > 0 && !amZiel) {
      const an = actions.isTracking?.(t.journey);
      const b = el('button', 'live-btn' + (an ? ' is-on' : ''), an ? 'Wird verfolgt' : 'Verfolgen');
      b.type = 'button';
      b.addEventListener('click', (e) => { e.stopPropagation(); actions.track(t.journey); render(); });
      reihe.append(b);
    }
    const hin = el('button', 'live-btn', 'Details');
    hin.type = 'button';
    hin.addEventListener('click', () => root.querySelector(`[data-trip="${CSS.escape(t.key)}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    reihe.append(hin);
    box.append(reihe);
    return box;
  }

  // BAUREIHEN DER GEMERKTEN REISEN beim Server nachfragen - höchstens
  // alle 30 Minuten, nur kommende Reisen. Was sich ändert, schreibt
  // trips.refreshSeries() und zeichnet über onChange neu.
  let baureihenAm = 0;
  function frischeBaureihen(kommend) {
    if (Date.now() - baureihenAm < 30 * 60_000) return;
    const liste = [];
    for (const t of kommend) {
      for (const l of t.journey.legs || []) {
        if (l.mode !== 'train' || !l.trainNumber || !/^(ICE|IC|EC|ECE|IR)$/i.test(String(l.category || ''))) continue;
        liste.push(`${String(l.category).toUpperCase()}${l.trainNumber}@${String(l.departure || '').slice(0, 10)}`);
      }
    }
    if (!liste.length) return;
    baureihenAm = Date.now();
    const eindeutig = [...new Set(liste)].slice(0, 40);
    api.fleet(eindeutig)
      .then((r) => trips.refreshSeries(eindeutig.map((x) => x.split('@')[0]), r.series || {}))
      .catch(() => { baureihenAm = 0; });
  }

  /**
   * Die Karte ganz oben. Eine eben beendete Reise steht noch ein paar
   * Minuten da - außer die nächste beginnt schon in der kommenden Stunde.
   */
  function renderNaechste(kommend, jetzt) {
    const danach = kommend[1];
    const vor = kommend[0]?.arrived && danach && Date.parse(danach.journey.departure) - jetzt < 3600_000 ? danach : kommend[0];
    return vor ? renderNext(vor, jetzt) : null;
  }

  /** Was vergangen und was gerade angekommen ist - ändert es sich, wird neu gezeichnet. */
  const standVon = (jetzt) => trips.all().map((t) => `${t.key}:${isPast(t, jetzt)}:${arrivalOf(t) < jetzt}`).join();
  let stand = '';

  /**
   * DIE UHR LÄUFT WEITER, auch wenn sonst nichts zeichnet: nach dem Ende der
   * Verfolgung stand die Reise noch als laufend da, bis man den Tab
   * wechselte. Alle 20 Sekunden: "noch 12 min" nachziehen, und Beendetes
   * nach "Vergangen" schieben.
   */
  setInterval(() => {
    if (!aktiv || document.hidden) return;
    const jetzt = Date.now();
    if (standVon(jetzt) !== stand) { render(); return; }
    const alt = root.querySelector(':scope > .trips__next');
    const neu = alt && renderNaechste(trips.all().filter((t) => !isPast(t, jetzt)), jetzt);
    if (neu && neu.textContent !== alt.textContent) alt.replaceWith(neu);
  }, 20_000);

  function render() {
    const alle = trips.all();
    const jetzt = Date.now();
    const kommend = alle.filter((t) => !isPast(t, jetzt));
    frischeBaureihen(kommend);
    const vorbei = alle.filter((t) => isPast(t, jetzt)).reverse();
    nachKm(kommend);

    // REIHENFOLGE: erst die gemerkten Reisen (mit "Wichtig" und der
    // nächsten Reise obenauf), dann die Pendelstrecken, zuletzt Vergangenes.
    const out = [];
    const pendelTeil = pendeln.render();
    const wichtig = renderAlerts(kommend, jetzt);
    if (wichtig) out.push(wichtig);
    const naechste = renderNaechste(kommend, jetzt);
    if (naechste) out.push(naechste);
    const geld = geldKarte();
    if (geld) out.push(geld);
    if (alle.length === 0) {
      // Den Hinweis aufs Pendeln nur, solange es keine Pendelstrecke gibt.
      out.push(el('p', 'trips__empty',
        'Noch keine Reisen gemerkt. In der Trefferliste merkt der Stern ☆ an einer Verbindung sie hier vor — '
        + 'mit Zügen und Gleisen, und am Reisetag direkt zum Verfolgen.'
        + (pendelTeil.length ? '' : ' Eine Strecke, die du regelmäßig fährst, merkt „Pendelstrecke“ über der Trefferliste.')));
    }

    stand = standVon(jetzt);
    let tag = null;
    let liste = null;
    for (const t of kommend) {
      const d = dayLabel(t.journey.departure);
      if (d !== tag) {
        tag = d;
        out.push(el('h3', 'trips__day', d));
        liste = el('ol', 'trips__list');
        out.push(liste);
      }
      liste.append(renderTrip(t));
    }

    out.push(...pendelTeil);

    // Der Rückblick bleibt, auch wenn die vergangenen Reisen verschwunden sind.
    const rueck = rueckblickKarte();
    if (rueck) out.push(rueck);

    if (vorbei.length) {
      const det = el('details', 'trips__past');
      det.open = vergangenOffen;
      det.addEventListener('toggle', () => { vergangenOffen = det.open; });
      det.append(el('summary', null, `Vergangen (${vorbei.length})`));
      const ol = el('ol', 'trips__list');
      for (const t of vorbei) ol.append(renderTrip(t));
      det.append(ol, el('p', 'trips__note', 'Vergangene Reisen verschwinden nach einer Woche von selbst. Im Rückblick bleiben sie.'));
      out.push(det);
    }

    // Der Abgleich steht jetzt in den Einstellungen (Zahnrad oben).
    root.replaceChildren(...out);
  }

  return {
    activate() { aktiv = true; geldZurueck.sammle(); preisalarm.frische(); render(); },
    deactivate() { aktiv = false; },
    render,
  };
}
