/**
 * Die vier Ansichten (Verbindungen, Reisen, Live-Karte, Abfahrten) und der Wechsel zwischen ihnen.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { settings } from '../settings.js';
import { initBoard } from '../board.js';
import { trips, isPast } from '../trips.js';
import { initTrips } from '../tripsView.js';
import { $, live, map, state } from './state.js';
import { loadLines } from './search.js';
import { searchCommute, searchTrip } from './form.js';
import { canRun, loadBritishFare, loadNextOnLine, loadOffers, loadPlatforms, loadPunctuality, loadRun, loadSequence, loadSwissFare, loadWeather } from './fallback.js';
import { openLiveMap, stopLiveRefresh } from './livemap.js';

// ======================================================================
// Ansichten: Verbindungen und Abfahrtstafel
// ======================================================================

export let board = null;
export let tripsView = null;

/**
 * Vier Tabs, in dieser Reihenfolge: Verbindungen, gemerkte Reisen,
 * Live-Karte, Abfahrtstafel. Tafel und Reisen werden erst beim ersten Öffnen
 * aufgebaut - wer nur Verbindungen sucht, lädt sie nie.
 *
 * DIE KARTE HAT EINEN EIGENEN TAB. Sie stand früher über der Trefferliste
 * und wurde bei jeder Suche, Auswahl und Zugposition neu gezeichnet - auf
 * schwachen Geräten ruckelte dadurch die ganze Seite. Verborgen nimmt sie
 * nur noch Daten an (map.setActive), und Live-Züge werden nur geholt,
 * solange sie offen ist oder eine Fahrt verfolgt wird.
 *
 * Der Tab steht in der Adresse (#reisen, #karte, #abfahrten), damit er ein
 * Neuladen übersteht und sich als Lesezeichen speichern lässt.
 */
export const TAB_HASH = { search: '', trips: '#reisen', map: '#karte', board: '#abfahrten' };
export let showTab = () => {};
/** Der offene Tab - die Karte fragt danach, ob sie Züge holen soll. */
export let currentTab = 'search';
/** Wo das Live-Panel in der Suche hingehört - siehe setupTabs(). */
export let livePanelPlatz = null;

export function setupTabs() {
  const namen = Object.keys(TAB_HASH);
  const tabs = Object.fromEntries(namen.map((n) => [n, $(`#tab-${n}`)]));
  const views = Object.fromEntries(namen.map((n) => [n, $(`#view-${n}`)]));
  if (namen.some((n) => !tabs[n] || !views[n])) return;

  // v2.0: DIE LIVE-VERFOLGUNG WOHNT IM REISEN-TAB - nur dort. Vor der
  // Liste, nicht darin: die zeichnet tripsView bei jeder Änderung neu.
  const panel = $('#live-panel');
  if (panel) {
    livePanelPlatz = document.createComment('live-panel');
    views.trips.before(livePanelPlatz);
    livePanelPlatz.after(panel);
    // Gleich beim Start: Ohne Tab in der Adresse ruft niemand show(), und
    // eine wiederhergestellte Verfolgung stand nach dem Neuladen unter den
    // Verbindungen.
    panel.classList.add('is-elsewhere');
  }

  // Die gleitende Linie unter dem aktiven Tab - siehe .tabs__indicator.
  const leiste = tabs[namen[0]].parentElement;
  const linie = document.createElement('span');
  linie.className = 'tabs__indicator is-instant';
  linie.setAttribute('aria-hidden', 'true');
  leiste.append(linie);
  let aktiv = null;
  const linieSetzen = (name, { sofort = false } = {}) => {
    const tab = tabs[name];
    if (!tab || tab.offsetWidth === 0) return;
    const vorher = aktiv ? namen.indexOf(aktiv) : -1;
    const nachher = namen.indexOf(name);
    linie.classList.toggle('is-instant', sofort || vorher < 0);
    linie.classList.toggle('to-right', nachher > vorher);
    linie.classList.toggle('to-left', nachher < vorher);
    linie.style.setProperty('--tab-l', `${tab.offsetLeft}px`);
    linie.style.setProperty('--tab-r', `${leiste.clientWidth - tab.offsetLeft - tab.offsetWidth}px`);
    aktiv = name;
  };
  // Breiten ändern sich mit dem Fenster und sobald die Schrift geladen ist.
  const nachmessen = () => { if (aktiv) linieSetzen(aktiv, { sofort: true }); };
  window.addEventListener('resize', nachmessen);
  document.fonts?.ready.then(nachmessen);

  const show = (name, { focus = false, remember = true } = {}) => {
    linieSetzen(name);
    // Auf dem Telefon lässt sich die Leiste wischen - der gewählte Tab soll
    // nicht halb abgeschnitten am Rand stehen.
    tabs[name]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    // Richtung für das Einschieben (v2.0): weiter rechts in der Leiste kommt
    // von rechts, weiter links von links.
    const alt = namen.indexOf(currentTab);
    const neu = namen.indexOf(name);
    if (alt >= 0 && neu >= 0 && alt !== neu) document.body.dataset.nav = neu > alt ? 'rechts' : 'links';
    for (const [k, tab] of Object.entries(tabs)) {
      const on = k === name;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      views[k].hidden = !on;
    }
    if (name === 'board') {
      board ??= initBoard(views.board);
      board.activate();
    } else {
      board?.deactivate();
    }
    // DIE VERFOLGUNG WANDERT MIT IN DEN REISEN-TAB. Das Panel steht in der
    // Suche - auf dem Handy liegt man während der Fahrt aber meist bei den
    // gemerkten Reisen, und dort war von der Verfolgung nichts zu sehen.
    // Umgehängt statt doppelt gezeichnet: es bleibt ein und dasselbe Panel,
    // mit offenen Abschnitten und GPS. Vor die Liste, nicht hinein - die
    // zeichnet tripsView bei jeder Änderung komplett neu.
    // Sichtbar nur im Reisen-Tab (v2.0); "Live verfolgen" führt dorthin.
    for (const p of document.querySelectorAll('#live-panel, #live-hint, #abholen')) p.classList.toggle('is-elsewhere', name !== 'trips');
    if (name === 'trips') {
      tripsView ??= initTrips(views.trips, {
        track: (journey) => live.start(journey),
        isTracking: (journey) => live.isTracking(journey),
        liveJourney: () => (live.journey ? { journey: live.journey, runs: live.legs.map((e) => e.data) } : null),
        search: searchTrip,
        searchCommute,
        state,
        loadPlatforms,
        loadOffers,
        loadSwissFare,
        loadBritishFare,
    loadBritishFare,
        loadWeather,
        loadPunctuality,
        loadSequence,
        loadLines,
        canRun,
        loadRun,
        loadNextOnLine,
      });
      tripsView.activate();
    } else {
      tripsView?.deactivate();
    }
    currentTab = name;
    if (name === 'map') {
      // Erst sichtbar machen, dann messen: im nächsten Frame hat die Karte
      // ihre echte Größe, und ein aufgeschobener Ausschnitt passt.
      requestAnimationFrame(() => {
        map?.setActive(true);
        openLiveMap();
      });
    } else {
      map?.setActive(false);
      stopLiveRefresh();
    }
    if (remember) {
      history.replaceState(null, '', location.pathname + location.search + TAB_HASH[name]);
    }
    if (focus) tabs[name].focus();
  };
  showTab = show;

  for (const n of namen) tabs[n].addEventListener('click', () => show(n));
  // Pfeiltasten wechseln den Tab, wie bei einer Tab-Leiste üblich.
  for (const [i, n] of namen.entries()) {
    tabs[n].addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const weiter = (i + (e.key === 'ArrowRight' ? 1 : namen.length - 1)) % namen.length;
      show(namen[weiter], { focus: true });
    });
  }
  const ausAdresse = () => namen.find((n) => TAB_HASH[n] && TAB_HASH[n] === location.hash) || 'search';
  // Ein Link mit Sync-Code (#sync=…, siehe sync.js): Reisen-Tab öffnen und
  // das Verbinden ANBIETEN, nicht still ausführen. Der Code verschwindet
  // sofort aus der Adresse, damit er nicht im Verlauf oder in Lesezeichen landet.
  const syncAusAdresse = () => {
    const m = location.hash.match(/^#sync=([0-9A-Za-z-]+)$/);
    if (!m) return false;
    history.replaceState(null, '', location.pathname + location.search + TAB_HASH.trips);
    show('trips', { remember: false });
    settings.offerSync(m[1]);
    return true;
  };
  // #datenschutz: der Bereich unten auf jeder Ansicht, aufgeklappt.
  const datenschutzAusAdresse = () => {
    if (location.hash !== '#datenschutz') return false;
    const bereich = $('#datenschutz');
    bereich.open = true;
    requestAnimationFrame(() => bereich.scrollIntoView({ block: 'start' }));
    return true;
  };
  window.addEventListener('hashchange', () => {
    if (!syncAusAdresse() && !datenschutzAusAdresse()) show(ausAdresse(), { remember: false });
  });
  if (!syncAusAdresse() && !datenschutzAusAdresse() && ausAdresse() !== 'search') show(ausAdresse(), { remember: false });
  // Ohne Tab in der Adresse ruft niemand show() - die Linie steht trotzdem.
  if (!aktiv) linieSetzen('search', { sofort: true });

  // Zahl der kommenden Reisen am Tab.
  const zaehler = $('#trips-count');
  const zaehle = () => {
    const n = trips.all().filter((t) => !isPast(t)).length;
    zaehler.textContent = String(n);
    zaehler.hidden = n === 0;
  };
  trips.onChange(zaehle);
  zaehle();
  // Eine beendete Reise zählt nach ein paar Minuten von selbst nicht mehr.
  setInterval(zaehle, 60_000);
}
