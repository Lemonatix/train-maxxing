/**
 * Die Suche selbst und die Trefferliste: runSearch, draw, Nachladen von Laufwegen, Linien und weiteren Seiten.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { api } from '../api.js';
import { rank, highlights } from '../scoring.js';
import { renderResults, renderNotices, kmLabel, setWalkPace } from '../render.js';
import { legGeometryFromRun } from '../map.js';
import { LiveTracker } from '../live.js';
import { isStation } from '../autocomplete.js';
import { places } from '../favorites.js';
import { trips, tripKey } from '../trips.js';
import { $, PAGE_SIZE, live, map, state } from './state.js';
import { showTab } from './tabs.js';
import { addRouteStubs, hideRoutePreview, previewJourney, routePreview, select, showRoutePreview } from './selection.js';
import { saveSettings } from './persistence.js';
import { applyMode, drawTripTabs, showSortBar } from './controls.js';
import { localDateTime, renderStars, renderVia, saveTrip, viaIds } from './form.js';
import { canRun, ensureFallbacks, loadBritishFare, loadOffers, loadPlatforms, loadPunctuality, loadRun, loadSequence, loadSwissFare, loadWeather, returnTrip, takeAlternative, undoAlternative } from './fallback.js';
import { scheduleLiveTrains } from './livemap.js';
import { loadBestPrices } from './prices.js';
import { updateShareUrl } from './share.js';

export let searchAbort = null;

// ======================================================================
// Formular / Suche
// ======================================================================

export function setupForm() {
  $('#search-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await runSearch();
  });

  // "Jetzt": Datum und Uhrzeit auf den Augenblick. Stehen Start und Ziel
  // schon, geht die Suche gleich los - wer "jetzt" drückt, will wissen, was
  // jetzt fährt, und nicht noch einmal auf "Verbindungen suchen" tippen.
  $('#time-now')?.addEventListener('click', () => {
    const wann = localDateTime(Date.now());
    state.date = wann.date;
    state.time = wann.time;
    state.arrival = false;
    $('#date').value = state.date;
    $('#time').value = state.time;
    $('#arrival').checked = false;
    saveSettings();
    if (state.from && state.to) runSearch();
  });

  // Ein Klick irgendwo aufs Feld öffnet Kalender bzw. Uhr (v2.0: das
  // kleine Symbol im Feld gibt es nicht mehr).
  for (const id of ['#date', '#time']) {
    $(id)?.addEventListener('click', (e) => { try { e.target.showPicker?.(); } catch { /* nicht erlaubt */ } });
  }
  // Der sichtbare Text zu Datum und Uhrzeit folgt jedem neuen Wert - auch
  // denen, die der Code setzt (Jetzt, Tagespreise, geteilte Suche).
  const zeige = () => {
    const d = $('#date')?.value;
    const t = $('#time')?.value;
    const dt = $('#date-text');
    const tt = $('#time-text');
    if (dt) {
      dt.textContent = d
        ? new Date(`${d}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: '2-digit' })
        : 'Datum';
    }
    if (tt) tt.textContent = t || 'Uhrzeit';
  };
  const wert = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  for (const id of ['#date', '#time']) {
    const f = $(id);
    if (!f || !wert) continue;
    Object.defineProperty(f, 'value', {
      configurable: true,
      get() { return wert.get.call(this); },
      set(v) { wert.set.call(this, v); zeige(); },
    });
    f.addEventListener('input', zeige);
    f.addEventListener('change', zeige);
  }
  zeige();
  $('#date').addEventListener('change', (e) => { state.date = e.target.value; });
  $('#time').addEventListener('change', (e) => { state.time = e.target.value; saveSettings(); });
  $('#arrival').addEventListener('change', (e) => { state.arrival = e.target.checked; saveSettings(); });
  $('#class').addEventListener('change', (e) => { state.travelClass = Number(e.target.value); saveSettings(); });
  $('#age-group').addEventListener('change', (e) => {
    state.ageGroup = e.target.value;
    api.setAgeGroup(state.ageGroup);
    saveSettings();
  });
  $('#min-change').addEventListener('change', (e) => {
    state.minChange = Math.max(1, Number(e.target.value) || 1);
    saveSettings();
  });
  $('#walk-pace').addEventListener('change', (e) => {
    state.walkPace = e.target.value;
    setWalkPace(state.walkPace);
    saveSettings();
    // Offene Umstiegspläne zeigen die Minuten gleich im neuen Tempo.
    if (state.ranked?.length) rerank({ keepSelection: true });
  });
}

export function applyStateToForm() {
  applyMode();
  $('#from').value = state.from?.name || '';
  $('#to').value = state.to?.name || '';
  $('#date').value = state.date;
  $('#time').value = state.time;
  $('#arrival').checked = state.arrival;
  $('#class').value = String(state.travelClass);
  // Nur was das Feld kennt; sonst erwachsen.
  if (!['', 'jugend', 'senior'].includes(state.ageGroup)) state.ageGroup = '';
  $('#age-group').value = state.ageGroup;
  api.setAgeGroup(state.ageGroup);
  $('#min-change').value = String(state.minChange ?? 1);
  $('#walk-pace').value = state.walkPace || 'normal';
  setWalkPace(state.walkPace);

  $('#via').value = state.via?.name || '';
  $('#via2').value = state.via2?.name || '';
  renderVia();
  renderStars();
}

/** Koordinaten von Start und Ziel für die Suche - siehe api.journeys(). */
export function endCoords() {
  return {
    fromLat: state.from?.lat, fromLon: state.from?.lon,
    toLat: state.to?.lat, toLon: state.to?.lon,
  };
}

/** Weicht der Feldinhalt von der gespeicherten Auswahl ab? */
export function needsLookup(sel, aktuell) {
  return ($(sel)?.value.trim() || '') !== (aktuell?.name || '');
}

/**
 * Bringt ein Bahnhofsfeld und die dahinterliegende Auswahl in Deckung.
 *
 * ZWEI FÄLLE, die vorher beide danebengingen:
 *
 *   NIE AUSGEWÄHLT — wer "München Hbf" vollständig tippt und Enter drückt,
 *     hat den Bahnhof gemeint. Die Suche antwortete darauf mit "Bitte Start
 *     und Ziel aus der Vorschlagsliste auswählen" und schickte einen zurück
 *     zu der Liste, die man gerade weggeklickt hatte.
 *
 *   ÜBERSCHRIEBEN — im Feld stand "Zürich HB", gesucht wurde München, weil
 *     noch die Auswahl von vorhin im Zustand lag. Das war das
 *     unangenehmere von beiden: es sah aus, als hätte die Suche gearbeitet,
 *     nur eben mit dem falschen Bahnhof. Deshalb zählt ab jetzt der
 *     Feldinhalt, und eine Auswahl gilt nur so lange, wie sie dazu passt.
 *
 * Genommen wird der erste Treffer, weil die Ortssuche schon nach Relevanz
 * sortiert - derselbe Eintrag, der oben in der Vorschlagsliste gestanden
 * hätte. Der Feldinhalt wird danach auf den offiziellen Namen gezogen,
 * damit sichtbar ist, wonach tatsächlich gesucht wird.
 *
 * @returns {Promise<?object>} der gewählte Ort, oder null
 */
export async function resolveTyped(sel, aktuell, stationsOnly = false) {
  const input = $(sel);
  const q = input?.value.trim() || '';
  if (aktuell && q === aktuell.name) return aktuell;
  // Leeres oder zu kurzes Feld: keine Auswahl, auch wenn noch eine dastand.
  if (q.length < 2) return null;

  try {
    const res = await api.locations(q);
    const hit = (res.locations || []).find((l) => !stationsOnly || isStation(l)) || null;
    if (hit) input.value = hit.name;
    return hit;
  } catch {
    // Keine Verbindung zur Ortssuche - dann bleibt es bei der Meldung unten.
    return null;
  }
}

export async function runSearch() {
  const status = $('#status');
  const results = $('#results-list');

  // Erst die Felder auflösen, dann suchen. Passt alles schon zusammen,
  // kostet das keinen einzigen Aufruf - resolveTyped() vergleicht nur.
  if (needsLookup('#from', state.from) || needsLookup('#to', state.to)
    || needsLookup('#via', state.via) || needsLookup('#via2', state.via2)) {
    status.className = 'status status--busy';
    status.textContent = 'Suche Bahnhöfe …';
  }
  const [von, nach, via, via2] = await Promise.all([
    resolveTyped('#from', state.from),
    resolveTyped('#to', state.to),
    resolveTyped('#via', state.via, true),
    resolveTyped('#via2', state.via2, true),
  ]);
  if (von !== state.from || nach !== state.to || via !== state.via || via2 !== state.via2) {
    state.from = von;
    state.to = nach;
    state.via = via;
    state.via2 = via2;
    renderVia();
    saveSettings();
    renderStars();
  }
  // Für die Vorschlagsliste: was gesucht wurde, steht beim nächsten Mal
  // unter "Zuletzt".
  // Der eigene Standort gehört nicht in den Verlauf - morgen ist er woanders.
  if (!state.from?.here) places.remember(state.from);
  if (!state.to?.here) places.remember(state.to);

  if (!state.from || !state.to) {
    status.className = 'status status--error';
    status.textContent = 'Bitte Start und Ziel eintragen - am besten aus der Vorschlagsliste.';
    return;
  }

  if (searchAbort) searchAbort.abort();
  searchAbort = new AbortController();

  status.className = 'status status--busy';
  status.textContent = 'Suche Verbindungen …';
  // Platzhalter in der Form der Ergebnisse, statt einer leeren Fläche - die
  // Liste ersetzt sie, sobald die Antwort da ist.
  results.replaceChildren(...skeletonCards(3));
  $('#notices').replaceChildren();
  state.selectedIndex = 0;
  state.visible = PAGE_SIZE;
  state.scrollCtx = null;
  state.scrollBackCtx = null;
  state.loadingMore = false;
  state.loadingEarlier = false;
  // Die Verfolgung läuft weiter: wer im Zug sitzt und nebenbei die
  // Rückfahrt sucht, will sie nicht jedes Mal neu starten.

  try {
    const payload = await api.journeys(
      {
        from: state.from.id,
        to: state.to.id,
        date: state.date,
        time: state.time,
        arrival: state.arrival,
        travelClass: state.travelClass,
        results: PAGE_SIZE,
        minChange: state.minChange,
        discounts: state.discounts,
        products: state.products,
        // Der Zwischenhalt ist bewusst nur im Nerd-Modus wirksam.
        via: viaIds(),
        ...endCoords(),
      },
      { signal: searchAbort.signal }
    );

    state.lastPayload = payload;
    // Gemerkte Reisen, die hier wieder auftauchen, bekommen nach, was
    // ihnen fehlt (Baureihe aus der Wagenreihung, z. B. "ICE 4").
    trips.fillFrom(payload.journeys || []);
    state.scrollCtx = payload.scroll || null;
    state.scrollBackCtx = payload.scrollBack || null;
    const n = payload.journeys.length;
    if (n === 0) {
      // Konkreter Hinweis statt kommentarlosem "0 Verbindungen": in der Praxis
      // ist meistens Datum/Uhrzeit oder ein zu enger Verkehrsmittel-Filter
      // schuld — beide sind ein Klick weit weg.
      status.className = 'status status--error';
      const reasons = [];
      if (state.from.noJourneys) reasons.push('Start ist ein Halt ohne Fahrplan');
      if (state.to.noJourneys) reasons.push('Ziel ist ein Halt ohne Fahrplan');
      // Aktive Verkehrsmittel-Auswahl mitanzeigen, damit sichtbar wird,
      // dass ein Filter greift (Auswahl "nur Fernverkehr" verhindert z. B.
      // eine reine U-Bahn-Verbindung wie Odeonsplatz → Garching).
      const total = state.productCatalogue.length;
      if (state.products.length > 0 && (total === 0 || state.products.length < total)) {
        const labels = state.products.map((id) => {
          const p = state.productCatalogue.find((x) => x.id === id);
          return p ? p.label : id;
        });
        reasons.push(`Verkehrsmittel-Filter aktiv: ${labels.join(', ')}`);
      }
      const suffix = reasons.length ? ` (${reasons.join(' · ')})` : ' — Datum/Zeit oder Verkehrsmittel prüfen';
      status.textContent = `Keine Verbindungen für ${state.from.name} → ${state.to.name}${suffix}.`;
    } else {
      status.className = 'status';
      status.textContent = `${n} Verbindungen · ${state.from.name} → ${state.to.name}`
        + (payload.fromCache ? ' · offline, gespeicherter Stand' : '');
    }
    updateShareUrl();
    // Die Treffer einer neuen Suche gleiten nacheinander herein - nur jetzt,
    // nicht bei jedem Neusortieren. Siehe .results.is-entering.
    animateNextDraw = true;
    rerank();
    // Neue Suche, neuer Ausschnitt: sonst zeigt die Karte nach Zürich-Wien
    // weiter den Alpenraum, während die Liste Berlin-Hamburg führt. Nur
    // beim Blättern (showMore) bleibt der Ausschnitt stehen.
    map.fit();
    map.render();
    loadBestPrices();
  } catch (err) {
    if (err.name === 'AbortError') return;
    status.className = 'status status--error';
    status.textContent = err.message;
    for (const p of results.querySelectorAll('.journey--skeleton')) p.remove();
  }
}

/** Graue Platzhalterkarten, solange die Suche läuft. */
export function skeletonCards(n) {
  return Array.from({ length: n }, () => {
    const k = document.createElement('div');
    k.className = 'journey journey--skeleton';
    k.setAttribute('aria-hidden', 'true');
    for (const cls of ['is-time', 'is-meta', 'is-bar']) {
      const z = document.createElement('span');
      z.className = `skeleton__line ${cls}`;
      k.append(z);
    }
    return k;
  });
}

/**
 * Neu bewerten ohne neue Netzabfrage - z.B. nach Moduswechsel.
 *
 * @param {{keepSelection?: boolean}} [opts]
 *   keepSelection=false springt zurück an den Listenanfang. Gedacht für die
 *   ausdrückliche Umsortierung: dort ist die Frage "was steht jetzt oben",
 *   und die Karte über der Liste soll das auch zeigen. Bei Modus- und
 *   Reglerwechseln bleibt die Auswahl dagegen an ihrer Verbindung hängen -
 *   da hat man sich für eine bestimmte entschieden und schraubt nur an der
 *   Reihenfolge drumherum.
 */
export function rerank(opts) {
  const { keepSelection = true } = opts || {};
  const payload = state.lastPayload;
  if (!payload) return;

  // Die Auswahl hängt an der Verbindung, nicht an ihrer Position: nach
  // einem Moduswechsel oder einer nachgeladenen Seite steht sie woanders.
  const selected = keepSelection ? (state.ranked[state.selectedIndex]?.journey ?? null) : null;

  const ranked = rank(payload.journeys, {
    mode: state.mode,
    sort: state.sort,
    modelPrefs: state.modelPrefs,
    routePrefs: state.routePrefs,
    speedWeight: state.speedWeight,
    nightValue: state.nightValue,
  });

  state.ranked = ranked;
  let again = selected ? ranked.findIndex((e) => e.journey === selected) : -1;
  // Kommt die Suche aus "Reisen → Neu suchen", die gemerkte Verbindung wählen.
  if (state.pendingTrip) {
    const i = ranked.findIndex((e) => tripKey(e.journey) === state.pendingTrip);
    if (i >= 0) again = i;
    state.pendingTrip = null;
  }
  state.selectedIndex = again >= 0 ? again : 0;
  state.visible = Math.min(Math.max(state.visible, PAGE_SIZE), ranked.length);
  // Ist die Auswahl durch die Neusortierung nach hinten gerutscht, muss sie
  // sichtbar bleiben - sonst zeigt die Karte eine Route ohne zugehörige Karte.
  if (state.selectedIndex >= state.visible) {
    state.visible = Math.min(
      Math.ceil((state.selectedIndex + 1) / PAGE_SIZE) * PAGE_SIZE,
      ranked.length
    );
  }

  renderNotices($('#notices'), payload.notices, payload.priceSource);
  draw();
}

/**
 * Neu bewerten, aber gebündelt: für die Regler.
 *
 * Ein Regler feuert beim Ziehen bei jedem Schritt ein `input`, und jedes
 * davon bewertete die Liste neu und baute sie komplett auf - auf einem
 * Mittelklasse-Telefon über 100 ms je Schritt, der Regler hing hinterher.
 * Die Zahl neben dem Regler folgt weiter sofort; die Liste kommt, sobald
 * man kurz innehält. Gespeichert wird dabei gleich mit.
 */
export const RERANK_DELAY_MS = 150;
export let rerankTimer = null;
export function rerankSoon() {
  clearTimeout(rerankTimer);
  rerankTimer = setTimeout(() => {
    rerankTimer = null;
    saveSettings();
    if (state.lastPayload) rerank();
  }, RERANK_DELAY_MS);
}

/** Beim nächsten draw() die Treffer einblenden - gesetzt nach einer Suche. */
export let animateNextDraw = false;
export let enterTimer = null;

/** Liste und Karte zeichnen. Beide teilen sich die Auswahl. */
export function draw() {
  const ranked = state.ranked;
  const liste = $('#results-list');
  if (animateNextDraw && liste) {
    animateNextDraw = false;
    liste.classList.add('is-entering');
    clearTimeout(enterTimer);
    // Danach wieder weg: ein Neuzeichnen beim Sortieren soll nicht noch
    // einmal hereingleiten.
    enterTimer = setTimeout(() => liste.classList.remove('is-entering'), 900);
  }
  showSortBar(ranked.length > 0);
  // Bestenzeichen über ALLE Treffer bestimmen, nicht nur die sichtbaren:
  // sonst wandert das Label "günstigste" beim Ausklappen weiter.
  renderResults($('#results-list'), ranked, highlights(ranked), state, select, showMore, {
    // Die Verfolgung steht im Reisen-Tab (v2.0) - dorthin, sobald sie läuft.
    toggle: (journey) => { live.start(journey); if (live.isTracking(journey)) showTab('trips'); },
    isTracking: (journey) => live.isTracking(journey),
    trackable: (journey) => LiveTracker.trackableLegs(journey).length > 0,
    tracked: () => live.journey,
    takeAlternative,
    undoAlternative,
    loadPlatforms,
    loadOffers,
    loadSwissFare,
    loadBritishFare,
    loadWeather,
    loadPunctuality,
    loadSequence,
    loadLines,
    canRun,
    loadRun,
    returnTrip,
    isSaved: (journey) => trips.has(journey),
    toggleSave: saveTrip,
  }, showEarlier);
  // Die Karte zeigt genau die Routen, die auch in der Liste stehen. Die
  // Indizes bleiben dabei gültig, weil von vorne geschnitten wird.
  map.setData(ranked.slice(0, state.visible), state.selectedIndex, select);
  scheduleLiveTrains();
  ensureFallbacks();
  loadWalks(ranked[state.selectedIndex]?.journey);
  // Alle sichtbaren in einer Anfrage: auf der großen Karte waren sonst nur
  // die gewählten Routen genau, die anderen gerade Striche zwischen den Halten.
  loadLines(ranked.slice(0, state.visible).map((e) => e.journey)).catch(() => {});
  // Die Liste ist neu gebaut, die Vorschau hing an der alten Karte.
  if (previewJourney) {
    const i = ranked.findIndex((e) => e.journey === previewJourney);
    if (i >= 0 && i < state.visible) showRoutePreview(i);
    else hideRoutePreview();
  } else if (ranked.length && typeof matchMedia === 'function' && matchMedia('(min-width: 1180px)').matches) {
    // Desktop: die Kartenspalte rechts nicht leer lassen - gleich die
    // gewählte Verbindung zeigen.
    showRoutePreview(Math.min(state.selectedIndex, ranked.length - 1));
  }
  addRouteStubs();
  // Zuletzt, weil es die Sichtbarkeit von Liste und Sortierleiste
  // überschreibt - und weil es die aktuelle Auswahl braucht.
  drawTripTabs();
}

/** Schon geholte Fußwege, nach Start und Ziel - dieselben Wege kommen oft vor. */
export const walkCache = new Map();

/**
 * Fußwege der gewählten Verbindung auf der Straße nachladen.
 *
 * Die DB liefert für den Weg von der Haustür zur Haltestelle nur Dauer und
 * Länge, keine Linie; die Karte zeigt bis dahin die Luftlinie. Die Antwort
 * ersetzt auch geschätzte Länge und Gehzeit durch die des Weges.
 */
export async function loadWalks(journey) {
  if (!journey) return;
  const offen = (journey.legs || []).filter((l) => l.mode === 'walk' && l.changesPlace
    && !(l.geometry?.length > 1) && !l.walkTried
    && l.from?.lat != null && l.to?.lat != null);
  if (offen.length === 0) return;

  let geaendert = false;
  // Höchstens vier Wege je Verbindung - mehr hat keine sinnvolle Reise.
  await Promise.all(offen.slice(0, 4).map(async (leg) => {
    leg.walkTried = true;
    const luft = distanceM(leg.from, leg.to);
    // Unter 40 m ist die Luftlinie der Weg; über fünf Kilometer ist es
    // keiner, den der Router gern rechnet.
    if (luft < 40 || luft > 5000) return;
    const key = [leg.from.lat, leg.from.lon, leg.to.lat, leg.to.lon].map((v) => v.toFixed(5)).join(',');
    try {
      let w = walkCache.get(key);
      if (!w) {
        w = (await api.walkRoute(leg.from, leg.to)).walk;
        walkCache.set(key, w);
      }
      if (!(w?.geometry?.length > 1)) return;
      leg.geometry = w.geometry;
      if (leg.distance == null || leg.distanceEstimated) {
        leg.distance = w.distance;
        leg.distanceEstimated = false;
      }
      if (!(leg.durationMin > 0) || leg.durationEstimated) {
        leg.durationMin = w.durationMin;
      }
      geaendert = true;
    } catch {
      // Dann bleibt es bei der gestrichelten Luftlinie.
    }
  }));
  if (geaendert) map.render();
}

/**
 * Streckenverlauf für Zugabschnitte nachladen, die keinen mitbringen.
 *
 * Treffer, die nur die DB kennt, und Verbindungen aus einem geteilten Link
 * kommen ohne Linie; die Karte zog dann Geraden zwischen den Halten - bei
 * München-Augsburg im ICE ohne Halt dazwischen ein einziger Strich.
 *
 * EIN WEG, EINE ANFRAGE (v2.0): Alle Abschnitte mit Zugnummer zwischen zwei
 * Bahnhöfen gehen zusammen an action=lines; der Server sucht denselben Zug
 * bei der ÖBB, für alle gleichzeitig, und merkt sich das eine Woche. Nur was
 * so nicht zu finden ist und eine jid hat, holt danach noch seinen Zuglauf
 * (legGeometryFromRun). U-Bahn, Tram und Bus haben keine Nummer im Sinne der
 * ÖBB und bleiben bei den Geraden.
 *
 * @param {object|object[]} journeys eine Verbindung oder mehrere
 * @returns {Promise<boolean>} ob sich ein Verlauf geändert hat
 */
export async function loadLines(journeys) {
  const liste = (Array.isArray(journeys) ? journeys : [journeys]).filter(Boolean);
  const perNummer = (l) => /^\d{1,6}$/.test(l.trainNumber || '')
    && /^\d{7}$/.test(l.from?.id || '') && /^\d{7}$/.test(l.to?.id || '') && l.departure;
  const offen = liste.flatMap((j) => j.legs || []).filter((l) => l.mode === 'train'
    && (l.jid || perNummer(l)) && !(l.geometry?.length > 1) && !l.lineTried);
  if (offen.length === 0) return false;
  offen.forEach((l) => { l.lineTried = true; });

  // Derselbe Zug kommt in mehreren Treffern vor: einmal fragen, allen geben.
  const schluessel = (l) => `${l.from.id}|${l.to.id}|${l.trainNumber}|${l.departure}`;
  const gruppen = new Map();
  for (const l of offen.filter(perNummer)) {
    const k = schluessel(l);
    if (!gruppen.has(k)) gruppen.set(k, []);
    gruppen.get(k).push(l);
  }
  let geaendert = false;
  const keys = [...gruppen.keys()];
  for (let i = 0; i < keys.length; i += 24) {
    const teil = keys.slice(i, i + 24);
    try {
      const res = await api.lines(teil.map((k) => {
        const l = gruppen.get(k)[0];
        return { from: l.from.id, to: l.to.id, num: l.trainNumber, dep: l.departure };
      }));
      teil.forEach((k, n) => {
        const linie = res.lines?.[n];
        if (!(linie?.length > 1)) return;
        for (const l of gruppen.get(k)) l.geometry = linie;
        geaendert = true;
      });
    } catch {
      // Dann versucht es unten der Zuglauf, sonst bleiben die Geraden.
    }
  }

  // Übrig: ohne Treffer bei der ÖBB, aber mit jid - der Zuglauf bringt den
  // Verlauf vielleicht mit (geteilte Links, gemerkte Reisen).
  await Promise.all(offen.filter((l) => l.jid && !(l.geometry?.length > 1)).slice(0, 6).map(async (leg) => {
    try {
      const linie = legGeometryFromRun(leg, (await api.trainDetails(leg.jid)).train);
      if (linie) {
        leg.geometry = linie;
        geaendert = true;
      }
    } catch {
      // Dann bleibt es bei den Geraden zwischen den Halten.
    }
  }));

  if (geaendert) {
    map.render();
    routePreview?.render();
    // Mit dem Streckenverlauf stimmt auch die Kilometerzahl an der Karte.
    for (const journey of liste) {
      const index = state.ranked.findIndex((e) => e.journey === journey);
      const alt = $('#results-list')?.querySelector(`.journey[data-index="${index}"] .journey__km`);
      const neu = kmLabel(journey);
      if (alt && neu) alt.replaceWith(neu);
    }
  }
  return geaendert;
}

/** Luftlinie zwischen zwei Punkten in Metern. */
export function distanceM(a, b) {
  const r = 6371000;
  const p1 = (a.lat * Math.PI) / 180;
  const p2 = (b.lat * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((b.lon - a.lon) * Math.PI) / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Zeigt die nächsten Verbindungen.
 *
 * Zwei Stufen: was schon geladen ist, wird nur aufgeklappt. Ist alles
 * sichtbar, holt der nächste Klick die Folgeseite bei der ÖBB - spätere
 * Abfahrten gibt es nur über deren Blätter-Kontext.
 */
export async function showMore() {
  if (state.visible < state.ranked.length) {
    state.visible = Math.min(state.visible + PAGE_SIZE, state.ranked.length);
    draw();
    return;
  }
  if (!state.scrollCtx || state.loadingMore || !state.from || !state.to) return;

  state.loadingMore = true;
  draw();

  try {
    const payload = await api.journeys({
      from: state.from.id,
      to: state.to.id,
      date: state.date,
      time: state.time,
      arrival: state.arrival,
      travelClass: state.travelClass,
      results: PAGE_SIZE,
      minChange: state.minChange,
      discounts: state.discounts,
      products: state.products,
      via: viaIds(),
      ...endCoords(),
      scroll: state.scrollCtx,
    });

    // HAFAS liefert an der Seitengrenze gelegentlich Überschneidungen.
    const known = new Set(state.lastPayload.journeys.map((j) => j.id));
    const fresh = (payload.journeys || []).filter((j) => !known.has(j.id));

    state.lastPayload.journeys.push(...fresh);
    // Ohne neuen Kontext ist das Ende erreicht; der Button verschwindet dann.
    state.scrollCtx = fresh.length > 0 ? (payload.scroll || null) : null;
    state.visible += PAGE_SIZE;
    rerank();
  } catch (err) {
    if (err.name !== 'AbortError') {
      const status = $('#status');
      status.className = 'status status--error';
      status.textContent = 'Weitere Verbindungen konnten nicht geladen werden: ' + err.message;
    }
  } finally {
    state.loadingMore = false;
    draw();
  }
}

/** Verspätung am nächsten noch nicht erreichten Halt eines Zuglaufs, in Minuten. */
export function nextStopDelay(stops) {
  const jetzt = Date.now();
  for (const st of stops || []) {
    const plan = st.arrival || st.departure;
    const ist = st.arrivalReal || st.departureReal;
    if (!plan || !ist) continue;
    if (Date.parse(ist) < jetzt) continue;
    return Math.round((Date.parse(ist) - Date.parse(plan)) / 60000);
  }
  return null;
}

/**
 * Eine Seite früherer Abfahrten holen.
 *
 * Das Gegenstück zu showMore(). Die Uhrzeit im Formular ist ein Wunsch,
 * kein Fahrplan: wer 08:00 einträgt, nimmt oft gern den 07:41 - nur steht
 * der nirgends, weil HAFAS ab der genannten Zeit nach VORNE sucht. Statt
 * die Suche mit anderer Uhrzeit zu wiederholen (und dabei alles Gefundene
 * wegzuwerfen), blättert dieser Knopf mit demselben Kontextmechanismus
 * rückwärts und hängt die Treffer an denselben Datensatz.
 *
 * Die Anzahl sichtbarer Karten wächst um die neuen Treffer: sortiert wird
 * nach Abfahrt, die früheren stehen also VORNE. Bliebe `visible` stehen,
 * schöben sie genauso viele Verbindungen unter den Ausklapppunkt - man
 * hätte geladen und zugleich etwas verloren.
 */
export async function showEarlier() {
  if (!state.scrollBackCtx || state.loadingEarlier || !state.from || !state.to) return;

  state.loadingEarlier = true;
  draw();

  try {
    const payload = await api.journeys({
      from: state.from.id,
      to: state.to.id,
      date: state.date,
      time: state.time,
      arrival: state.arrival,
      travelClass: state.travelClass,
      results: PAGE_SIZE,
      minChange: state.minChange,
      discounts: state.discounts,
      products: state.products,
      via: viaIds(),
      ...endCoords(),
      scroll: state.scrollBackCtx,
    });

    const known = new Set(state.lastPayload.journeys.map((j) => j.id));
    const fresh = (payload.journeys || []).filter((j) => !known.has(j.id));

    state.lastPayload.journeys.unshift(...fresh);
    // Ohne neuen Kontext ist der Anfang erreicht; der Knopf verschwindet dann.
    state.scrollBackCtx = fresh.length > 0 ? (payload.scrollBack || null) : null;
    state.visible += fresh.length;
    rerank();
  } catch (err) {
    if (err.name !== 'AbortError') {
      const status = $('#status');
      status.className = 'status status--error';
      status.textContent = 'Frühere Verbindungen konnten nicht geladen werden: ' + err.message;
    }
  } finally {
    state.loadingEarlier = false;
    draw();
  }
}
