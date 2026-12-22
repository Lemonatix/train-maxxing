/**
 * Hauptlogik: Formular, Zustand, Modusumschaltung, Ergebnisse.
 *
 * Einstellungen (Abos, Modus, Gewichtungen, eigene Zugregeln) liegen im
 * localStorage. Es werden keine Daten an Dritte gesendet - alle Abfragen
 * laufen über dein eigenes PHP-Backend.
 */

import { api } from './api.js';
import { rank, highlights, setFxRates, spliceJourney, bridgeOption, mergeAlternatives, money, convertAmount, displayCurrency } from './scoring.js';
import { renderResults, renderNotices, renderTripPair, kmLabel, setWalkPace, delayChart, punctualitySwitch, gleisNr } from './render.js';
import { RouteMap, setMapTheme, trainLabel, lineKey, nextOnLine, geoErrorText, legGeometryFromRun, TRACKED_JID } from './map.js';
import { TRAIN_MODELS } from './data/trains.js';
import { pendingLoads } from './prefetch.js';
import { ROUTES, ratingsBySpeed } from './data/routes.js';
import { initMvgTicker } from './mvgTicker.js';
import { checkForUpdate } from './update.js';
import { initWorks } from './works.js';
import { LiveTracker } from './live.js';
import { setupAutocomplete, renderFavoriteChips, isStation } from './autocomplete.js';
import { places } from './favorites.js';
import { setupInfoButton } from './info.js';
import { settings } from './settings.js';
import { initBoard } from './board.js';
import { trips, isPast, tripKey } from './trips.js';
import { initTrips } from './tripsView.js';
import { commutes } from './commutes.js';
import { sync } from './sync.js';
import { IN_APP, siteUrl } from './site.js';

// v2: Zugnummern-Regeln wurden durch Modellbewertungen ersetzt.
const STORAGE_KEY = 'train-maxxing:v2';
const THEME_KEY = 'train-maxxing:theme';
/**
 * Die verfolgte Verbindung liegt getrennt von den Einstellungen.
 *
 * Sie ist kurzlebig und groß - sie gehört nicht in denselben Eintrag wie
 * Abos und Reglerstellungen, die bei jeder Änderung neu geschrieben werden.
 */
const TRACK_KEY = 'train-maxxing:tracked';

/**
 * Die gewählte Hinfahrt, getrennt von den Einstellungen abgelegt.
 *
 * Wie die verfolgte Fahrt: gross und kurzlebig, gehört nicht in denselben
 * Eintrag wie Abos und Reglerstellungen. Überlebt ein Neuladen, damit der
 * Reiter „Hin & zurück" nach einem Versehen nicht leer dasteht.
 */
const OUTBOUND_KEY = 'train-maxxing:outbound';

/**
 * Seitengröße der Ergebnisliste.
 *
 * HAFAS deckelt eine Suchanfrage bei rund sechs Treffern - "einfach mehr
 * anfragen" gibt es nicht. Spätere Abfahrten kommen über den Blätter-
 * Kontext der vorigen Antwort. Deshalb: sechs zeigen, und wer mehr will,
 * löst damit die nächste Seite aus.
 */
const PAGE_SIZE = 6;

const state = {
  mode: 'normal',
  from: null,
  to: null,
  via: null,
  via2: null,
  date: todayISO(),
  time: nowHHMM(),
  arrival: false,
  travelClass: 2,
  // Altersgruppe für die DB-Preise; '' = erwachsen (27-64).
  ageGroup: '',
  // Kürzestmöglicher Umstieg als Standard. Unter einer Minute gibt es keinen
  // Umstieg, deshalb ist 1 die Untergrenze.
  minChange: 1,
  walkPace: 'normal',
  discounts: [],
  products: [],        // leer = alle erlaubt
  // Nerd-Parameter
  modelPrefs: {},      // Modell-ID  -> Bonus (-5 … +5)
  routePrefs: {},      // Strecken-ID -> Bonus (-5 … +5)
  speedWeight: 0,      // Gewicht für unbenannte Strecken (0 … 5)
  // Was die durch einen Nachtzug gesparte Hotelnacht wert ist, in Euro.
  // 0 = zählt nicht. Wirkt nur auf die Reihenfolge, nie auf den Preis, der
  // angezeigt wird.
  nightValue: 0,
  liveTrains: true,    // Zugpositionen auf der Karte
  // Welche Verkehrsmittel auf der Karte erscheinen. Leer = alle. Bewusst
  // getrennt von state.products: auf der Karte will man oft nur den
  // Fernverkehr sehen, ohne die Verbindungssuche einzuschränken.
  liveProducts: [],
  // Sortierung der Trefferliste. Chronologisch nach Abfahrt ist die
  // Voreinstellung, weil das die Reihenfolge ist, in der die Züge fahren -
  // man sucht sich die Abfahrt aus, die zeitlich passt, und vergleicht erst
  // dann. Die Empfehlung mischt Preis und Dauer zu einer Punktzahl; als
  // Voreinstellung verbirgt sie, wonach eigentlich sortiert wurde.
  sort: 'departure',
  // Die gewählte Hinfahrt, sobald jemand „Rückfahrt" angetippt hat. Sie
  // überlebt die neue Suche in der Gegenrichtung - sonst wäre sie aus dem
  // Blick, genau wenn man beide vergleichen will.
  outbound: null,
  // Welcher Reiter über der Trefferliste offen ist: 'return' = die Liste
  // der Rückfahrten, 'both' = Hin- und Rückfahrt zusammen.
  tripTab: 'return',
  // Laufzeit
  lastPayload: null,
  ranked: [],
  visible: PAGE_SIZE,  // wie viele Karten die Liste gerade zeigt
  scrollCtx: null,       // Blätter-Kontext für spätere Abfahrten
  scrollBackCtx: null,   // derselbe rückwärts, für frühere Abfahrten
  loadingMore: false,
  loadingEarlier: false,
  selectedIndex: 0,
  productCatalogue: [], // vom Backend geladen: [{id, label, hint}]
  // Welcher Zuglauf gerade unter der Karte offen ist. Steht in der
  // Teilen-URL, damit sich nicht nur eine Suche, sondern auch ein
  // einzelner Zug verschicken lässt.
  trainJid: null,
  // Kommt die Suche aus "Reisen → Neu suchen": diese Verbindung danach wählen.
  pendingTrip: null,
};

const $ = (sel) => document.querySelector(sel);
let searchAbort = null;
let map = null;
let live = null;
/** Die kleine Karte in der gewählten Verbindung, siehe showRoutePreview(). */
let routePreview = null;
/** Für welche Verbindung sie gerade steht - überlebt das Neuzeichnen der Liste. */
let previewJourney = null;

// ======================================================================
// Start
// ======================================================================

/**
 * Aufklappen weich einblenden - aber nur, wenn der Nutzer es tut.
 *
 * Die Trefferliste wird bei jeder Auswahl und jedem Regler neu gebaut, und
 * ein offener Bereich entsteht dabei schon offen. Hinge die Einblendung an
 * [open] allein, blinkte er jedes Mal neu auf.
 *
 * BEIM KLICK, NICHT BEI `toggle`. Früher setzte der `toggle`-Handler die
 * Klasse - aber `toggle` kommt erst einen Frame NACH dem Aufgehen (gemessen:
 * offen nach 13 ms, Klasse nach 29 ms). Dazwischen stand der Inhalt einmal
 * voll da, sprang dann auf unsichtbar und blendete ein: es flackerte. Der
 * Klick auf die Überschrift kommt VOR dem Aufgehen; die Capture-Phase davor
 * auch vor dem Handler, der den Inhalt erst baut (renderCard). Enter und
 * Leertaste auf der Überschrift lösen ebenfalls einen Klick aus.
 */
document.addEventListener('click', (e) => {
  const summary = e.target.closest?.('summary');
  const d = summary?.parentElement;
  if (!(d instanceof HTMLDetailsElement) || d.open || summary !== d.querySelector(':scope > summary')) return;
  d.classList.add('is-opening');
  // Länger als die längste Einblendung (600 ms beim Streckenverlauf, siehe
  // --open-ms in style.css) - sonst bräche sie ab.
  setTimeout(() => d.classList.remove('is-opening'), 900);
}, true);

/**
 * Höhe gleiten lassen, wo CSS es nicht kann.
 *
 * style.css animiert die Höhe über ::details-content und interpolate-size -
 * das gibt es nur in Chrome ab 131 und Safari ab 18.4. In Firefox und
 * älteren WebViews sprangen die Zwischenhalte auf und zu. Dort übernimmt das
 * hier dieselbe Bewegung mit der Web Animations API: gleiche Dauer, gleiche
 * Kurve, gleiche Bereiche wie die CSS-Regel.
 */
const HOEHE_PER_CSS = typeof CSS !== 'undefined' && CSS.supports?.('interpolate-size', 'allow-keywords');
const GLEITEND = '.journey__details, .fares, .xfer, .leg__stops, .xfer__outages, details.section, .live__msgs';
if (!HOEHE_PER_CSS) {
  const ms = (d, name, fallback) => parseFloat(getComputedStyle(d).getPropertyValue(name)) || fallback;
  const gleite = (d, von, bis, dauer, fertig) => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { fertig?.(); return; }
    d._gleit?.cancel();
    d.style.overflow = 'hidden';
    const a = d.animate({ height: [`${von}px`, `${bis}px`] }, { duration: dauer, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
    d._gleit = a;
    a.onfinish = () => { d.style.overflow = ''; d._gleit = null; fertig?.(); };
    a.oncancel = () => { d.style.overflow = ''; };
  };
  document.addEventListener('click', (e) => {
    const summary = e.target.closest?.('summary');
    const d = summary?.parentElement;
    if (!(d instanceof HTMLDetailsElement) || !d.matches(GLEITEND) || summary !== d.querySelector(':scope > summary')) return;
    // DIE HÖHE IM ZUGEKLAPPTEN ZUSTAND, nicht die der Überschrift: die
    // Zwischenhalte sind zu 25,6 px hoch, die Überschrift aber nur 19 px
    // (Zeilenhöhe um die inline-block-Zeile). Mit 19 px schrumpfte der
    // Bereich in Firefox beim Aufklappen erst und sprang beim Zuklappen am
    // Ende - das Zucken. Vor dem Öffnen lässt sie sich direkt messen; beim
    // Schließen gilt die gemerkte, sonst die eines zugeklappten Abbilds.
    const zuHoehe = () => {
      if (d._zuHoehe) return d._zuHoehe;
      const abbild = d.cloneNode(false);
      abbild.open = false;
      abbild.append(summary.cloneNode(true));
      abbild.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;width:${d.getBoundingClientRect().width}px`;
      d.after(abbild);
      const h = abbild.getBoundingClientRect().height;
      abbild.remove();
      return h;
    };
    if (d.open) {
      // Zuklappen: erst gleiten, dann wirklich schließen.
      e.preventDefault();
      // [open] bleibt bis zum Ende der Animation stehen - das Dreieck
      // drehte sich deshalb erst, wenn schon zu war. is-closing dreht es
      // gleich mit zurück (style.css).
      d.classList.add('is-closing');
      gleite(d, d.getBoundingClientRect().height, zuHoehe(), ms(d, '--close-ms', 340), () => {
        d.classList.remove('is-closing');
        d.open = false;
      });
    } else {
      d.classList.remove('is-closing');
      const zu = d.getBoundingClientRect().height;
      d._zuHoehe = zu;
      // Aufklappen: der Inhalt entsteht teils erst im toggle-Handler -
      // die Zielhöhe deshalb einen Frame später messen. Bis dahin bleibt
      // der Bereich auf Höhe der Überschrift, sonst blitzte er einmal auf.
      d.style.height = `${zu}px`;
      d.style.overflow = 'hidden';
      requestAnimationFrame(() => {
        // Ganze Höhe des Inhalts; getBoundingClientRect kennt die
        // Nachkommastellen, scrollHeight nicht (sonst ein letzter Mini-Sprung).
        d.style.height = 'auto';
        const ziel = d.getBoundingClientRect().height;
        d.style.height = '';
        if (d.open) gleite(d, zu, ziel, ms(d, '--open-ms', 480));
        else d.style.overflow = '';
      });
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  loadSettings();
  loadOutbound();
  // Theme so früh wie möglich anwenden, damit die Karte gleich die
  // passende Kachel-Quelle wählt und kein Flash entsteht.
  setupTheme();
  setupInfoButton();
  settings.setup();
  // Eine geteilte Suche aus der URL hat Vorrang vor gespeicherten Werten.
  const shared = applyShareUrl();
  map = new RouteMap($('#map'));
  // Die Karte liegt im Tab "Live-Karte" und zeichnet erst, wenn er offen
  // ist - siehe setActive() in map.js und setupTabs().
  map.setActive(false);
  // Nach Verschieben oder Zoomen die Züge im neuen Ausschnitt nachladen.
  map.onViewChange = scheduleLiveTrains;
  map.onTrainClick = showTrainDetails;
  // Aus dem Fenster einer angetippten Route zur Karte in der Liste.
  // Die Karte liegt im Reiter Live-Karte, die Liste unter Verbindungen.
  map.onShowJourney = (index) => {
    showTab('search');
    requestAnimationFrame(() => {
      const card = $('#results-list')?.querySelector(`.journey[data-index="${index}"]`);
      card?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  };
  // Karte sofort aufbauen, damit sie nicht erst nach der ersten Suche erscheint.
  map.setData([], 0, select);

  live = new LiveTracker($('#live-panel'), map);
  // Der Knopf auf der Karte muss mitbekommen, ob gerade verfolgt wird.
  // Auch die Reisen: "Wichtig für deine Reisen" zeigt die verfolgte Fahrt.
  live.onChange = () => {
    draw();
    if (currentTab === 'trips') tripsView?.render();
  };
  // Klasse, Abos und Verkehrsmittel gelten auch für Ersatzverbindungen.
  live.context = () => ({
    travelClass: state.travelClass,
    discounts: state.discounts,
    products: state.products,
  });
  live.onJourneyChange = (journey) => {
    saveTracked(journey);
    // Verfolgung beendet: nichts mehr nachzutragen.
    if (!journey) return;
    // Ist die verfolgte Fahrt gemerkt, gilt ihre erwartete Ankunft auch dort.
    if (journey?.arrivalReal) trips.noteArrival(tripKey(journey), journey.arrivalReal);
    // Und die übrigen Live-Zeiten und Gleise, damit die gemerkte Reise
    // dasselbe sagt wie das Live-Fenster.
    trips.noteLive(tripKey(journey), journey);
  };
  live.onShowMap = () => showLiveMap();
  // Ab dem Start der Verfolgung (und nach jedem Umstieg) steht das Fenster
  // des Zuges offen, das sonst erst ein Tipp auf den Punkt öffnet.
  // Ohne jid (U-Bahn, Bus, DB-Abschnitte) holt es den Lauf über den Abschnitt.
  live.onTrainChange = (t) => showTrainDetails({ ...t, jid: t.jid || TRACKED_JID });

  setupTabs();
  setupMode();
  setupSort();
  setupTrainSearch();
  setupTripTabs();
  setupNightValue();
  setupLiveToggle();
  setupStationInputs();
  setupDbLinkPaste();
  setupForm();
  setupResize();
  setupShare();
  loadCatalogue();
  loadFxRates();
  applyStateToForm();
  // MVG-Störungsticker München einblenden, wenn der Endpoint Meldungen hat.
  initMvgTicker(document.getElementById('mvg-ticker'));
  // In der App: gibt es eine neuere Version? Hinweis oben auf der Seite.
  checkForUpdate(document.querySelector('.wrap'));
  // Bauarbeiten im Netz: Liste plus eigene Karte, ganz unten in der Suche.
  // Die Baustellen gehören nicht auf die Routenkarte, siehe works.js.
  initWorks(document.getElementById('works'));

  // Eine geteilte Fahrt (?live=…) hat Vorrang; sonst überlebt die eigene
  // Verfolgung Neuladen und neue Suchen.
  if (!openSharedFahrt()) restoreTracked();
  setupOffline();
  // Gemerkte Reisen, Lieblingsorte, Abos und Lieblingszüge mit den anderen
  // Geräten abgleichen, falls verbunden.
  sync.usePrefs({ snapshot: prefsSnapshot, adopt: adoptPrefs, onChange: (fn) => prefsListeners.add(fn) });
  sync.start();

  // Geteilte Suche direkt ausführen, damit der Empfänger nichts tun muss.
  // Ein DB-Link (?vbid=…) wird erst aufgelöst - siehe openDbLink().
  const vbid = dbLinkId(new URLSearchParams(location.search).get('vbid'));
  if (vbid) openDbLink(vbid);
  else if (shared) runSearch();
  else prefillLocation();

  // Ein mitgeteilter Zuglauf hängt nicht an der Trefferliste - er braucht
  // nur seine jid und darf deshalb sofort aufgehen, parallel zur Suche.
  if (state.trainJid) showTrainDetails({ jid: state.trainJid });
});

// ======================================================================
// Offline
// ======================================================================

/**
 * Service Worker anmelden und den Offline-Hinweis schalten.
 *
 * Der Service Worker liegt neben index.html, damit sein Bereich die ganze
 * App umfasst - auch wenn sie in einem Unterordner der Website liegt. Nur
 * über HTTPS (oder localhost); sonst läuft die App wie bisher ohne.
 */
function setupOffline() {
  // In der App liegen die Dateien ohnehin im Gerät - und die Antworten der
  // API kommen von einer anderen Adresse, die der Service Worker gar nicht
  // abfängt. Er brächte dort nichts.
  if (!IN_APP && 'serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(() => {
      // Ohne Service Worker geht alles außer dem Offline-Betrieb.
    });
  }
  const banner = $('#offline');
  let ausCache = false;
  const update = () => { if (banner) banner.hidden = navigator.onLine && !ausCache; };
  window.addEventListener('train-maxxing:net', (e) => {
    ausCache = Boolean(e.detail?.fromCache);
    update();
  });
  window.addEventListener('online', () => {
    update();
    // Zurück im Netz: die Verfolgung sofort auffrischen, nicht erst in 30 s.
    if (live?.journey) live.refresh();
  });
  window.addEventListener('offline', update);
  update();
}

// ======================================================================
// Ansichten: Verbindungen und Abfahrtstafel
// ======================================================================

let board = null;
let tripsView = null;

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
const TAB_HASH = { search: '', trips: '#reisen', map: '#karte', board: '#abfahrten' };
let showTab = () => {};
/** Der offene Tab - die Karte fragt danach, ob sie Züge holen soll. */
let currentTab = 'search';
/** Wo das Live-Panel in der Suche hingehört - siehe setupTabs(). */
let livePanelPlatz = null;

function setupTabs() {
  const namen = Object.keys(TAB_HASH);
  const tabs = Object.fromEntries(namen.map((n) => [n, $(`#tab-${n}`)]));
  const views = Object.fromEntries(namen.map((n) => [n, $(`#view-${n}`)]));
  if (namen.some((n) => !tabs[n] || !views[n])) return;

  // Der angestammte Platz des Live-Panels in der Suche, als Marke im DOM.
  const panel = $('#live-panel');
  if (panel) {
    livePanelPlatz = document.createComment('live-panel');
    panel.before(livePanelPlatz);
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
    const panel = $('#live-panel');
    if (livePanelPlatz && panel) {
      if (name === 'trips') views.trips.before(panel);
      else if (livePanelPlatz.nextSibling !== panel) livePanelPlatz.after(panel);
    }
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
  window.addEventListener('hashchange', () => {
    if (!syncAusAdresse()) show(ausAdresse(), { remember: false });
  });
  if (!syncAusAdresse() && ausAdresse() !== 'search') show(ausAdresse(), { remember: false });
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
}

// ======================================================================
// Persistenz
// ======================================================================

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    // 'time' und 'date' bewusst nicht wiederherstellen: beim Aufruf soll immer
    // der aktuelle Zeitpunkt stehen, nicht der von letzter Woche.
    for (const key of [
      'mode', 'from', 'to', 'via', 'via2', 'arrival', 'travelClass', 'ageGroup',
      'minChange', 'walkPace', 'discounts', 'products',
      'modelPrefs', 'routePrefs', 'speedWeight', 'liveTrains', 'liveProducts',
      'sort', 'nightValue',
    ]) {
      if (saved[key] !== undefined) state[key] = saved[key];
    }
    // Ein Standort von gestern ist nicht der von heute. Statt still von dort
    // zu suchen, bleibt das Feld leer - ein Tipp auf "◎ Standort" holt ihn neu.
    if (state.from?.here) state.from = null;
    if (state.to?.here) state.to = null;

    // Früher war die Voreinstellung 5 Minuten bzw. "egal" (null). Beides
    // einmalig auf den kürzestmöglichen Umstieg ziehen - wer bewusst
    // umgestellt hat, behält seinen Wert.
    if (!saved.minChangeMigrated) {
      if (state.minChange == null || state.minChange === 5) state.minChange = 1;
    }
  } catch {
    // Defekter oder gesperrter Storage darf das Tool nicht blockieren.
  }
}

// ======================================================================
// Abos und Lieblingszüge im Abgleich (sync.js)
// ======================================================================

/**
 * Wann Abos oder Lieblingszüge zuletzt von Hand geändert wurden. Beim
 * Abgleich gewinnt die neuere Fassung (mergePrefs in sync.js) - deshalb
 * zählt nur eine echte Änderung, nicht das Übernehmen vom anderen Gerät
 * und nicht ein geteilter Link mit ?abos=…, der nur für diese Suche gilt.
 */
const PREFS_AT_KEY = 'train-maxxing:prefs-at';
const prefsListeners = new Set();
let prefsAdopting = false;

function prefsChanged() {
  if (prefsAdopting) return;
  try { localStorage.setItem(PREFS_AT_KEY, new Date().toISOString()); } catch { /* dann ohne Zeit */ }
  for (const fn of prefsListeners) fn();
}

function prefsSnapshot() {
  let at = null;
  try { at = localStorage.getItem(PREFS_AT_KEY); } catch { /* bleibt null */ }
  return { discounts: [...state.discounts], modelPrefs: { ...state.modelPrefs }, at };
}

/** Die Fassung vom anderen Gerät übernehmen - samt Häkchen und Reglern. */
function adoptPrefs(p) {
  prefsAdopting = true;
  try {
    state.discounts = Array.isArray(p.discounts) ? [...p.discounts] : [];
    state.modelPrefs = p.modelPrefs && typeof p.modelPrefs === 'object' ? { ...p.modelPrefs } : {};
    try {
      if (p.at) localStorage.setItem(PREFS_AT_KEY, p.at);
    } catch { /* dann ohne Zeit */ }
    for (const cb of document.querySelectorAll('#abos input[type="checkbox"]')) {
      cb.checked = state.discounts.includes(cb.value);
    }
    // Die Regler gibt es erst, wenn der Nerd-Modus einmal offen war. Über
    // `input`, damit die Zahl daneben mitzieht; die Neubewertung bündelt
    // rerankSoon().
    for (const m of TRAIN_MODELS) {
      const regler = document.querySelector('#model-' + m.id);
      if (!regler) continue;
      regler.value = String(state.modelPrefs[m.id] ?? 0);
      regler.dispatchEvent(new Event('input', { bubbles: true }));
    }
    saveSettings();
    if (state.lastPayload) rerankSoon();
  } finally {
    prefsAdopting = false;
  }
}

function saveSettings() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        // 'date' und 'time' fehlen mit Absicht: loadSettings() stellt sie
        // nicht wieder her, beim Aufruf soll immer der aktuelle Zeitpunkt
        // stehen. Sie zu schreiben legte nur eine tote Uhrzeit im Storage ab.
        mode: state.mode, from: state.from, to: state.to, via: state.via, via2: state.via2,
        arrival: state.arrival, travelClass: state.travelClass, ageGroup: state.ageGroup,
        minChange: state.minChange, minChangeMigrated: true, walkPace: state.walkPace,
        discounts: state.discounts, products: state.products,
        modelPrefs: state.modelPrefs, routePrefs: state.routePrefs,
        speedWeight: state.speedWeight, liveTrains: state.liveTrains,
        liveProducts: state.liveProducts,
        sort: state.sort, nightValue: state.nightValue,
      })
    );
  } catch {
    // Privater Modus o.ae. - kein Grund abzubrechen.
  }
}

/** Hinfahrt merken bzw. vergessen. */
function saveOutbound(entry) {
  try {
    if (!entry) localStorage.removeItem(OUTBOUND_KEY);
    else localStorage.setItem(OUTBOUND_KEY, JSON.stringify(entry));
  } catch {
    // Voller oder gesperrter Storage ist kein Grund abzubrechen.
  }
}

/** Gemerkte Hinfahrt beim Start zurückholen. */
function loadOutbound() {
  try {
    const roh = localStorage.getItem(OUTBOUND_KEY);
    if (!roh) return;
    const e = JSON.parse(roh);
    if (e?.journey?.legs) state.outbound = e;
  } catch {
    // Defekter Eintrag: dann eben ohne.
  }
}

/** Sichert die verfolgte Verbindung, damit sie ein Neuladen übersteht. */
function saveTracked(journey) {
  // Eine fremde, geteilte Fahrt überschreibt nicht die eigene. Sie kommt
  // beim Neuladen ohnehin wieder - über den Link in der Adresszeile.
  if (journey?.shared) return;
  try {
    if (!journey) localStorage.removeItem(TRACK_KEY);
    else localStorage.setItem(TRACK_KEY, JSON.stringify(journey));
  } catch {
    // Voller oder gesperrter Storage darf die Verfolgung nicht abbrechen.
  }
}

/**
 * Eine geteilte Fahrt öffnen, wenn die Adresse eine trägt.
 *
 * Der Link aus "Teilen" in der Live-Verfolgung sieht so aus: `?live=<id>`.
 * Die Verbindung liegt auf dem eigenen Server; die Echtzeit holt sich die
 * Verfolgung danach wie bei einer eigenen Fahrt.
 *
 * @returns {boolean} ob eine geteilte Fahrt angefragt war
 */
function openSharedFahrt() {
  const id = new URLSearchParams(location.search).get('live');
  if (!id) return false;
  api.shared(id)
    .then((res) => {
      const journey = { ...res.journey, shared: true };
      // Längst angekommen: die Verfolgung würde sich sofort selbst beenden,
      // und man sähe gar nichts. Dann lieber sagen, was los ist.
      const an = Date.parse(journey.arrivalReal || journey.arrival || '');
      if (Number.isFinite(an) && Date.now() > an + 15 * 60_000) {
        const status = $('#status');
        status.className = 'status';
        status.textContent = 'Die geteilte Fahrt ist schon angekommen — Ankunft '
          + new Date(an).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' }) + '.';
        restoreTracked();
        return;
      }
      live.start(journey);
    })
    .catch((err) => {
      const status = $('#status');
      status.className = 'status status--error';
      status.textContent = `Die geteilte Fahrt lässt sich nicht öffnen: ${err.message}`;
      restoreTracked();
    });
  return true;
}

/**
 * Stellt eine laufende Verfolgung wieder her.
 *
 * Nur, solange die Fahrt noch läuft - eine gestern verfolgte Verbindung
 * wieder aufzumachen wäre Unsinn. Die Echtzeitlage wird ohnehin sofort
 * neu geladen, gespeichert ist nur das Gerüst der Verbindung.
 */
function restoreTracked() {
  let journey = null;
  try {
    const raw = localStorage.getItem(TRACK_KEY);
    if (raw) journey = JSON.parse(raw);
  } catch {
    return;
  }
  if (!journey?.legs?.length) return;

  // Die späteste bekannte Ankunft - die Verfolgung schreibt die erwartete
  // mit, siehe refresh() in live.js.
  const arrived = Math.max(Date.parse(journey.arrival || '') || 0, Date.parse(journey.arrivalReal || '') || 0);
  if (arrived > 0 && Date.now() > arrived + 15 * 60_000) {
    saveTracked(null);
    return;
  }
  live.start(journey);
}

// ======================================================================
// Modus
// ======================================================================

/**
 * Die Karte rechnet in Pixeln ihres Containers. Ändert sich dessen Größe -
 * Fenster skaliert, Telefon gedreht - muss sie neu gezeichnet werden.
 */
function setupResize() {
  let timer = null;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      // Ohne Bedingung: die Karte steht von Anfang an da, auch ohne
      // Treffer. Vorher blieb sie beim Skalieren des Fensters auf ihrer
      // alten Pixelgröße stehen, bis die erste Suche lief. render()
      // prüft selbst, ob überhaupt schon aufgebaut wurde.
      map.render();
    }, 180);
  });
}

function setupLiveToggle() {
  const cb = $('#live-trains');
  if (!cb) return;
  cb.checked = state.liveTrains;
  cb.addEventListener('change', (e) => {
    state.liveTrains = e.target.checked;
    saveSettings();
    $('#live-filter')?.toggleAttribute('hidden', !state.liveTrains);
    if (state.liveTrains) scheduleLiveTrains();
    else {
      map.setLiveTrains([]);
      $('#live-note').textContent = '';
    }
  });
  $('#live-filter')?.toggleAttribute('hidden', !state.liveTrains);
}

/**
 * Filtermenü für die Live-Züge auf der Karte.
 *
 * Baut auf demselben Verkehrsmittel-Katalog auf wie der Suchfilter, wirkt
 * aber nur auf die Karte. Wird erst gerufen, wenn der Katalog geladen ist.
 */
function setupLiveFilter(products) {
  const list = $('#live-filter-list');
  const box = $('#live-filter');
  if (!list || !box || products.length === 0) return;

  const PRESETS = {
    fern: ['highspeed', 'longdistance', 'night'],
    ice:  ['highspeed'],
    stadt: ['suburban', 'subway', 'tram'],
    alle: [],
  };

  const label = () => {
    const n = state.liveProducts.length;
    if (n === 0) return 'alle Verkehrsmittel';
    if (n === 1) {
      const p = products.find((x) => x.id === state.liveProducts[0]);
      return 'nur ' + (p ? p.label : state.liveProducts[0]);
    }
    return `${n} Verkehrsmittel`;
  };

  const boxes = new Map();
  const sync = () => {
    for (const [id, cb] of boxes) {
      cb.checked = state.liveProducts.length === 0 || state.liveProducts.includes(id);
    }
    $('#live-filter-label').textContent = label();
  };

  list.replaceChildren();
  for (const p of products) {
    const lab = document.createElement('label');
    lab.className = 'live-filter__item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = p.id;
    cb.addEventListener('change', () => {
      const checked = [...boxes].filter(([, c]) => c.checked).map(([id]) => id);
      // Alles angehakt heißt "keine Einschränkung" - das spart den Parameter.
      state.liveProducts = checked.length === products.length ? [] : checked;
      sync();
      saveSettings();
      scheduleLiveTrains();
    });
    boxes.set(p.id, cb);
    lab.append(cb, document.createTextNode(p.label));
    list.append(lab);
  }

  for (const btn of box.querySelectorAll('.live-filter__preset')) {
    btn.addEventListener('click', () => {
      state.liveProducts = [...(PRESETS[btn.dataset.preset] || [])];
      sync();
      saveSettings();
      scheduleLiveTrains();
    });
  }

  sync();
}

function setupMode() {
  for (const btn of document.querySelectorAll('.mode-btn[data-mode]')) {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      applyMode();
      saveSettings();
      if (state.lastPayload) rerank();
    });
  }
}

function applyMode() {
  for (const btn of document.querySelectorAll('.mode-btn[data-mode]')) {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  document.body.dataset.mode = state.mode;
  if (state.mode === 'nerd') buildNerdControls();
  applySort();
}

// ======================================================================
// Sortierung der Trefferliste
// ======================================================================

function setupSort() {
  // Die Routen der Trefferliste auf der Live-Karte, mit der gewählten im Bild.
  $('#show-map')?.addEventListener('click', () => {
    map.focusJourney(state.selectedIndex);
    showLiveMap();
  });
  commutes.onChange(updateCommuteButton);
  $('#save-commute')?.addEventListener('click', () => {
    if (!state.from || !state.to || state.from.here || state.to.here) return;
    if (!commutes.has(state.from, state.to, state.time)) {
      commutes.add({ from: state.from, to: state.to, time: state.time });
    }
    showTab('trips');
  });
  const sel = $('#sort');
  if (!sel) return;
  sel.value = state.sort;
  sel.addEventListener('change', () => {
    state.sort = sel.value;
    applySort();
    saveSettings();

    // Zurück an den Listenanfang. Ohne das bleibt die Auswahl an der alten
    // Verbindung hängen - und weil die Karte über der Liste genau diese
    // Auswahl zeigt, ändert sich im halben Bild nichts, obwohl die Liste
    // längst neu sortiert ist. Es sah dann aus, als greife die Sortierung
    // erst bei der nächsten Suche.
    if (state.lastPayload) rerank({ keepSelection: false });
  });
  applySort();
}

/**
 * Beschriftung und Hinweistext der Sortierung nachziehen.
 *
 * Die Voreinstellung heißt je nach Modus etwas anderes, weil sie etwas
 * anderes TUT: im Normal-Modus eine Punktzahl aus Preis, Dauer und
 * Umstiegen, im Nerd-Modus die Gruppierung nach Streckenvarianten. Ein
 * gemeinsames "Empfehlung" wäre in einem der beiden Fälle gelogen.
 */
function applySort() {
  const sel = $('#sort');
  if (!sel) return;

  const smart = sel.querySelector('option[value="smart"]');
  if (smart) {
    smart.textContent = state.mode === 'nerd'
      ? 'Strecke & Komfort'
      : 'Empfehlung — Preis & Zeit';
  }
  sel.value = state.sort;

  const note = $('#sort-note');
  if (note) {
    note.textContent = {
      price: 'Ohne Preisangabe stehen unten.',
      departure: 'Ab der gesuchten Zeit, nach unten wird es später.',
    }[state.sort] || '';
  }
}

/**
 * Der Regler fuer die gesparte Hotelnacht.
 *
 * Bewusst ein Betrag und keine Punktzahl: "mir ist eine Nacht 80 Euro wert"
 * ist eine Frage, die man beantworten kann; "Nachtzug-Bonus 3" nicht.
 */
function setupNightValue() {
  const regler = $('#night-value');
  const anzeige = $('#night-value-out');
  if (!regler) return;

  const zeigen = () => {
    if (anzeige) {
      anzeige.textContent = state.nightValue > 0
        ? `${state.nightValue} € weniger im Vergleich`
        : 'zählt nicht';
    }
  };

  regler.value = String(state.nightValue);
  zeigen();

  regler.addEventListener('input', (e) => {
    state.nightValue = Number(e.target.value) || 0;
    zeigen();
    rerankSoon();
  });
}

// ======================================================================
// Hin- und Rückfahrt
// ======================================================================

function setupTripTabs() {
  for (const btn of document.querySelectorAll('.trip-tab[data-trip]')) {
    btn.addEventListener('click', () => {
      state.tripTab = btn.dataset.trip;
      draw();
    });
  }
  const weg = $('#trip-clear');
  if (weg) {
    weg.addEventListener('click', () => {
      state.outbound = null;
      state.tripTab = 'return';
      saveOutbound(null);
      draw();
    });
  }
}

/**
 * Reiter und kombinierte Ansicht nachziehen.
 *
 * Ohne gewählte Hinfahrt gibt es nichts zu vergleichen - dann bleibt alles
 * verborgen und die Liste verhält sich wie immer.
 */
function drawTripTabs() {
  const tabs = $('#trip-tabs');
  const pair = $('#trip-pair');
  const liste = $('#results-list');
  const hin = state.outbound;

  if (tabs) tabs.hidden = !hin;
  if (!hin) {
    if (pair) { pair.hidden = true; pair.replaceChildren(); }
    if (liste) liste.hidden = false;
    return;
  }

  const beide = state.tripTab === 'both';
  for (const btn of document.querySelectorAll('.trip-tab[data-trip]')) {
    const aktiv = (btn.dataset.trip === 'both') === beide;
    btn.classList.toggle('is-active', aktiv);
    btn.setAttribute('aria-selected', String(aktiv));
  }

  // Im Reiter „Hin & zurück" tritt die Liste zurück: sonst stünde dieselbe
  // Rückfahrt zweimal auf dem Schirm.
  if (liste) liste.hidden = beide;
  showSortBar(!beide && state.ranked.length > 0);

  if (!pair) return;
  pair.hidden = !beide;
  if (!beide) {
    pair.replaceChildren();
    return;
  }

  renderTripPair(pair, hin, state.ranked[state.selectedIndex] || null, state, {
    toggle: (journey) => live.start(journey),
    isTracking: (journey) => live.isTracking(journey),
    trackable: (journey) => LiveTracker.trackableLegs(journey).length > 0,
    tracked: () => live.journey,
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
    isSaved: (journey) => trips.has(journey),
    toggleSave: saveTrip,
  });
}

/** Die Sortierleiste erscheint erst, wenn es etwas zu sortieren gibt. */
function showSortBar(show) {
  const bar = $('#results-bar');
  if (bar) bar.hidden = !show;
  updateCommuteButton();
}

/**
 * "Pendelstrecke" zeigt, ob die gesuchte Strecke schon eine ist. Mit dem
 * eigenen Standort als Start ergibt sie keinen Sinn - der wandert mit.
 */
function updateCommuteButton() {
  const b = $('#save-commute');
  if (!b) return;
  const fester = state.from && state.to && !state.from.here && !state.to.here && !state.arrival;
  b.hidden = !fester;
  const schon = fester && commutes.has(state.from, state.to, state.time);
  b.textContent = schon ? 'Pendelstrecke ✓' : 'Pendelstrecke';
  b.classList.toggle('is-on', Boolean(schon));
}

/**
 * Strecken- und Zugregler erst bauen, wenn der Nerd-Modus zum ersten Mal
 * geöffnet wird.
 *
 * Zusammen sind das über fünfzig Schieberegler samt Beschriftungen und
 * Notizen. Vorher entstanden sie bei jedem Seitenaufruf, auch im
 * Normal-Modus, wo sie hinter `display: none` liegen — auf schwacher
 * Hardware spürbar beim Start. Die Bewertung selbst hängt an state,
 * nicht an den Reglern, die Sortierung funktioniert also auch ungebaut.
 */
let nerdControlsBuilt = false;

function buildNerdControls() {
  if (nerdControlsBuilt) return;
  nerdControlsBuilt = true;
  setupRoutes();
  setupModels();
}

// ======================================================================
// Theme (hell / dunkel)
// ======================================================================

/**
 * Bindet den Umschalter und wendet die gespeicherte oder System-Präferenz an.
 * Ohne gespeicherte Wahl folgt das Design dem Betriebssystem und wechselt
 * live mit, wenn der Benutzer dort umstellt.
 */
function setupTheme() {
  const stored = localStorage.getItem(THEME_KEY);  // 'light' | 'dark' | null
  const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)');
  const initial = stored || (systemDark?.matches ? 'dark' : 'light');
  applyTheme(initial, { persist: false });

  const btn = $('#theme-toggle');
  if (btn) {
    btn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next, { persist: true });
    });
  }

  // Solange keine explizite Wahl gespeichert ist, dem System folgen.
  systemDark?.addEventListener?.('change', (e) => {
    if (localStorage.getItem(THEME_KEY)) return;
    applyTheme(e.matches ? 'dark' : 'light', { persist: false });
  });
}

/**
 * Setzt das Theme überall dort, wo es sich auswirken muss:
 * - data-theme auf <html> (CSS-Variablen)
 * - Karten-Kachel-Quelle (Voyager ↔ dark_all) plus Neurender
 * - meta[name=theme-color] für die mobile Statusleiste
 * - aria-Attribute + Titel des Toggle-Buttons
 */
function applyTheme(theme, { persist }) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = t === 'dark' ? '#0a0e17' : '#f5f7fb';
  const scheme = document.querySelector('meta[name="color-scheme"]');
  if (scheme) scheme.content = t;

  const btn = $('#theme-toggle');
  if (btn) {
    const nextLabel = t === 'dark' ? 'Zu hellem Design wechseln' : 'Zu dunklem Design wechseln';
    btn.setAttribute('aria-label', nextLabel);
    btn.title = nextLabel;
    btn.setAttribute('aria-pressed', String(t === 'dark'));
  }

  // In der Android-App: Symbole der Statusleiste passend zum Design - hell
  // auf dunklem Grund, dunkel auf hellem. "DARK" heißt bei Capacitor
  // "dunkler Hintergrund". Im Browser gibt es window.Capacitor nicht.
  window.Capacitor?.Plugins?.SystemBars?.setStyle?.({ style: t === 'dark' ? 'DARK' : 'LIGHT' })
    ?.catch?.(() => {});

  setMapTheme(t);
  if (map) map.applyTheme();
  routePreview?.applyTheme();

  if (persist) localStorage.setItem(THEME_KEY, t);
}

// ======================================================================
// Stationssuche mit Autocomplete
// ======================================================================

function setupStationInputs() {
  setupAutocomplete($('#from'), $('#from-list'), (loc) => {
    state.from = loc;
    saveSettings();
    renderStars();
  }, { here: useMyLocation });
  setupAutocomplete($('#to'), $('#to-list'), (loc) => {
    state.to = loc;
    saveSettings();
    renderStars();
  });

  // Welches Feld zuletzt angefasst wurde - dorthin setzt ein Favoriten-Knopf
  // seinen Ort. Siehe renderFavoriteChips().
  let zuletzt = null;
  $('#from').addEventListener('focus', () => { zuletzt = 'from'; });
  $('#to').addEventListener('focus', () => { zuletzt = 'to'; });

  renderFavoriteChips($('#fav-chips'), {
    target: () => zuletzt || (state.from && $('#from').value.trim() ? 'to' : 'from'),
    fill: (field, loc) => {
      state[field] = loc;
      $(`#${field}`).value = loc.name;
      places.remember(loc);
      // Nach "Von" ist "Nach" dran: zwei Tipps ergeben eine Strecke.
      zuletzt = field === 'from' ? 'to' : 'from';
      saveSettings();
      renderStars();
    },
  });

  $('#from-here')?.addEventListener('click', useMyLocation);

  // Stern am Feld: den gewählten Bahnhof als Favorit merken.
  for (const field of ['from', 'to']) {
    $(`#${field}-star`).addEventListener('click', () => {
      if (state[field]) places.toggle(state[field]);
    });
  }
  places.onChange(renderStars);
  // Wer den Namen umtippt, hat den gemerkten Bahnhof nicht mehr gewählt.
  $('#from').addEventListener('input', renderStars);
  $('#to').addEventListener('input', renderStars);
  renderStars();

  // Umsteigen kann man nur an einem Bahnhof, nicht an einer Hausnummer.
  setupAutocomplete($('#via'), $('#via-list'), (loc) => {
    state.via = loc;
    renderVia();
    saveSettings();
  }, { stationsOnly: true });

  $('#via-clear').addEventListener('click', () => {
    state.via = null;
    $('#via').value = '';
    renderVia();
    saveSettings();
  });

  // Ein zweiter Zwischenhalt: HAFAS nimmt mehrere (viaLocL), in dieser
  // Reihenfolge - etwa München → Karlsruhe über Ulm und Freiburg.
  setupAutocomplete($('#via2'), $('#via2-list'), (loc) => {
    state.via2 = loc;
    renderVia();
    saveSettings();
  }, { stationsOnly: true });

  $('#via2-clear').addEventListener('click', () => {
    state.via2 = null;
    $('#via2').value = '';
    renderVia();
    saveSettings();
  });

  $('#swap').addEventListener('click', () => {
    const a = state.from;
    state.from = state.to;
    state.to = a;
    $('#from').value = state.from?.name || '';
    $('#to').value = state.to?.name || '';
    saveSettings();
    renderStars();
  });
}

// ======================================================================
// Geteilte DB-Verbindung
// ======================================================================

/**
 * Die vbid aus einem DB-Link oder dem Text, den die DB-App beim Teilen
 * mitschickt ("… https://www.bahn.de/buchung/start?vbid=…"). null: keiner.
 */
function dbLinkId(text) {
  const m = String(text || '').match(/(?:vbid=)?\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
  return m && (/vbid=/i.test(text) || /^\s*[0-9a-f-]{36}\s*$/i.test(text)) ? m[1].toLowerCase() : null;
}

/**
 * Eine in der DB-App geteilte Verbindung öffnen: Start, Ziel und Abfahrt
 * übernehmen und suchen - die Verbindung steht dann oben, mit allen
 * Preisen und der Pünktlichkeit hier. Wie in BetterBahn.
 */
async function openDbLink(vbid) {
  const status = $('#status');
  status.className = 'status status--busy';
  status.textContent = 'Lese die geteilte DB-Verbindung …';
  try {
    const v = await api.dbLink(vbid);
    state.from = { id: v.from.id, name: v.from.name };
    state.to = { id: v.to.id, name: v.to.name };
    state.via = null;
    state.via2 = null;
    state.date = v.date;
    if (v.time) state.time = v.time;
    state.arrival = false;
    applyStateToForm();
    renderVia();
    renderStars();
    saveSettings();
    showTab('search');
    runSearch();
  } catch (err) {
    status.className = 'status status--error';
    status.textContent = `DB-Link: ${err.message}`;
  }
}

/** Einen DB-Link in "Von" oder "Nach" einfügen öffnet die Verbindung. */
function setupDbLinkPaste() {
  for (const sel of ['#from', '#to']) {
    $(sel)?.addEventListener('paste', (e) => {
      const vbid = dbLinkId(e.clipboardData?.getData('text'));
      if (!vbid) return;
      e.preventDefault();
      openDbLink(vbid);
    });
  }
}

/** Der Stern neben "Von"/"Nach": nur da, wo ein Bahnhof gewählt ist. */
// ======================================================================
// Vom eigenen Standort aus
// ======================================================================

/**
 * Der eigene Standort als Ort der Suche.
 *
 * KEIN EIGENER DIENST NÖTIG: Adressen sind in dieser App Kennungen mit
 * Koordinaten ("A=2@O=…@X=…@Y=…@", siehe api/lib/Walks.php), und beide
 * Fahrpläne nehmen sie als Start. Der Fußweg zur nächsten Haltestelle -
 * oder zu der, von der es am schnellsten weitergeht - rechnet der Fahrplan
 * selbst. Nachgeprüft: am Marienplatz 85 m zur S-Bahn, am Zürcher
 * Paradeplatz Tram 3 oder 1 km zu Fuß zum HB.
 */
function hereLocation(lat, lon, name = 'Mein Standort') {
  return {
    id: `A=2@O=${name}@X=${Math.round(lon * 1e6)}@Y=${Math.round(lat * 1e6)}@`,
    // here: der Standort von JETZT - verfällt beim Neuladen.
    // private: Koordinaten einer Person - in der Adresszeile nur gerundet.
    // Eine gemerkte Reise behält private, verliert aber here: ihr Startpunkt
    // ist ein fester Ort, kein "wo ich gerade bin".
    name, kind: 'address', country: '', products: [], lat, lon, here: true, private: true,
  };
}

/** Position holen: erst genau, und wenn das dauert, was das Telefon gerade weiß. */
function currentPosition() {
  const frage = (genau) => new Promise((ok, fehler) => navigator.geolocation.getCurrentPosition(ok, fehler, {
    enableHighAccuracy: genau, timeout: genau ? 8000 : 15000, maximumAge: genau ? 30_000 : 300_000,
  }));
  return frage(true).catch((err) => (err?.code === 1 ? Promise.reject(err) : frage(false)));
}

async function useMyLocation({ suchen = true, leise = false } = {}) {
  const btn = $('#from-here');
  const status = $('#status');
  const melde = (text, cls = 'status') => { status.className = cls; status.textContent = text; };
  if (!('geolocation' in navigator) || !window.isSecureContext) {
    melde('Der Standort geht nur über HTTPS und in einem Browser mit Standortfreigabe.', 'status status--error');
    return;
  }
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = '◎ suche …';
  try {
    const pos = await currentPosition();
    const { latitude: lat, longitude: lon, accuracy } = pos.coords;
    state.from = hereLocation(lat, lon);
    $('#from').value = state.from.name;
    saveSettings();
    renderStars();
    // Ab gut einem halben Kilometer ist es eher die Funkzelle als der Ort -
    // der Fußweg zur Haltestelle stimmt dann nicht. Sagen, nicht schweigen.
    if (accuracy > 500) {
      melde(`Standort nur ungefähr bekannt (± ${Math.round(accuracy / 100) / 10} km) — `
        + 'genauer wird es mit eingeschaltetem GPS oder der Haltestelle als Start.');
    } else {
      melde('');
    }
    // Ziel schon da? Dann gleich suchen - dafür hat man getippt.
    if (!suchen) return;
    if (state.to) runSearch();
    else $('#to').focus();
  } catch (err) {
    if (leise) return;
    melde(geoErrorText(err?.code ? err : { code: 2 }), 'status status--error');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

/**
 * "Von" beim Start mit dem Standort füllen - aber nur, wenn das Feld leer ist
 * UND die Erlaubnis schon besteht. Dann fragt der Browser nicht, und niemand
 * bekommt beim Öffnen der Seite ungefragt eine Standortabfrage vorgesetzt.
 * Gesucht wird nicht: das Ziel von gestern steht womöglich noch im Feld.
 */
async function prefillLocation() {
  if (state.from || $('#from').value.trim()) return;
  try {
    const p = await navigator.permissions?.query({ name: 'geolocation' });
    if (p?.state === 'granted') await useMyLocation({ suchen: false, leise: true });
  } catch { /* Browser kennt die Abfrage nicht - dann eben per Tipp */ }
}

// ======================================================================
// Reisen merken
// ======================================================================

/** Stern an einer Verbindung - siehe trips.js. Gibt zurück, ob sie jetzt gemerkt ist. */
function saveTrip(journey) {
  // "Mein Standort" sagt in einer Woche nichts mehr. Benannt wird er nach der
  // ersten Haltestelle; die Koordinaten bleiben, damit "Neu suchen" wieder
  // von dort aus rechnet.
  const benennen = (loc, leg) => (loc?.here
    ? { ...loc, here: false, name: `Standort bei ${leg?.from?.name || leg?.to?.name || '?'}` } : loc);
  const zuege = (journey.legs || []).filter((l) => l.mode !== 'walk');
  return trips.toggle(journey, {
    from: benennen(state.from, zuege[0]),
    to: benennen(state.to, zuege[zuege.length - 1] && { from: zuege[zuege.length - 1].to }),
    travelClass: state.travelClass,
    discounts: state.discounts,
  });
}

/** Lokales Datum und Uhrzeit eines Zeitpunkts, wie das Formular sie will. */
function localDateTime(ms) {
  const d = new Date(ms);
  const zwei = (n) => String(n).padStart(2, '0');
  return {
    date: `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`,
    time: `${zwei(d.getHours())}:${zwei(d.getMinutes())}`,
  };
}

/**
 * "Neu suchen" an einer gemerkten Reise: dieselbe Strecke zur selben Zeit,
 * mit aktuellen Preisen und Alternativen. Die gemerkte Verbindung ist danach
 * gewählt. Bei einer vergangenen Reise: dieselbe Strecke ab jetzt.
 */
function searchTrip(t) {
  const j = t.journey;
  const zuege = (j.legs || []).filter((l) => l.mode !== 'walk');
  state.from = t.from || zuege[0]?.from || null;
  state.to = t.to || zuege[zuege.length - 1]?.to || null;
  const ab = Date.parse(j.departure);
  const zukunft = Number.isFinite(ab) && ab > Date.now();
  // Zwei Minuten früher, damit die gemerkte Verbindung sicher mit in der
  // ersten Seite steht.
  const wann = localDateTime(zukunft ? ab - 2 * 60_000 : Date.now());
  state.date = wann.date;
  state.time = wann.time;
  state.arrival = false;
  state.travelClass = t.travelClass || state.travelClass;
  state.pendingTrip = zukunft ? t.key : null;
  applyStateToForm();
  saveSettings();
  showTab('search');
  runSearch();
}

/**
 * "Alle Verbindungen" an einer Pendelstrecke: die Strecke in der Suche, am
 * nächsten Pendeltag, kurz vor der Pendelzeit.
 */
function searchCommute(c, date) {
  state.from = c.from;
  state.to = c.to;
  const heute = localDateTime(Date.now());
  state.date = date || heute.date;
  const [h, m] = c.time.split(':').map(Number);
  state.time = localDateTime(new Date(2000, 0, 1, h, m - 10).getTime()).time;
  state.arrival = false;
  state.pendingTrip = null;
  applyStateToForm();
  saveSettings();
  showTab('search');
  runSearch();
}

function renderStars() {
  for (const field of ['from', 'to']) {
    const btn = $(`#${field}-star`);
    if (!btn) continue;
    const loc = state[field];
    const passt = loc && !loc.here && $(`#${field}`).value.trim() === loc.name;
    btn.hidden = !passt;
    if (!passt) continue;
    const fav = places.isFavorite(loc);
    btn.textContent = fav ? '★' : '☆';
    btn.classList.toggle('is-on', fav);
    btn.title = fav ? `${loc.name} aus den Favoriten entfernen` : `${loc.name} als Favorit merken`;
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', String(fav));
  }
}

function renderVia() {
  const box = $('#via-current');
  const ueber = viaStops().map((v) => v.name);
  box.textContent = ueber.length
    ? `Route wird über ${ueber.join(' und dann ')} geführt.`
    : 'Kein Zwischenhalt gesetzt.';
}

/** Die gesetzten Zwischenhalte in ihrer Reihenfolge. */
function viaStops() {
  return [state.via, state.via2].filter((v) => v?.id);
}

/** Die Zwischenhalte für die Suche - nur im Nerd-Modus, wo die Felder stehen. */
function viaIds() {
  return state.mode === 'nerd' ? viaStops().map((v) => v.id) : [];
}

// ======================================================================
// Abo-Katalog
// ======================================================================

async function loadCatalogue() {
  const box = $('#abos');
  try {
    const res = await api.catalogue();
    renderProducts(res.products || []);
    setupLiveFilter(res.products || []);
    box.replaceChildren();

    const byCountry = { ch: [], de: [], at: [] };
    for (const abo of res.abos || []) {
      (byCountry[abo.country] ||= []).push(abo);
    }

    const names = { ch: 'Schweiz', de: 'Deutschland', at: 'Österreich' };
    for (const [country, abos] of Object.entries(byCountry)) {
      if (abos.length === 0) continue;

      const group = document.createElement('fieldset');
      group.className = 'abo-group';
      const legend = document.createElement('legend');
      legend.textContent = names[country] || country.toUpperCase();
      group.append(legend);

      for (const abo of abos) {
        const label = document.createElement('label');
        label.className = 'abo';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = abo.id;
        cb.checked = state.discounts.includes(abo.id);
        cb.addEventListener('change', () => {
          state.discounts = [...document.querySelectorAll('#abos input:checked')].map((i) => i.value);
          saveSettings();
          prefsChanged();
        });

        const span = document.createElement('span');
        span.textContent = abo.label;
        label.append(cb, span);

        // Kurzzeichen: was das Abo kann und wie verlässlich der Preis wird.
        const tag = (text, kind) => {
          const t = document.createElement('span');
          t.className = `abo__tag abo__tag--${kind}`;
          t.textContent = text;
          label.append(t);
        };

        if (abo.realPricing) tag('Echtpreis', 'real');
        else if (abo.free) tag('Strecke frei', 'free');
        if (abo.timeLimited) tag('nur abends', 'limited');
        else if (abo.localOnly) tag('nur Nahverkehr', 'limited');

        if (abo.note) {
          const note = document.createElement('span');
          note.className = 'abo__note';
          note.textContent = abo.note;
          label.append(note);
        }

        group.append(label);
      }
      box.append(group);
    }
  } catch (err) {
    box.replaceChildren();
    const p = document.createElement('p');
    p.className = 'notice notice--warn';
    p.textContent = 'Abo-Liste konnte nicht geladen werden: ' + err.message;
    box.append(p);
  }
}

/**
 * Wechselkurse einmal je Sitzung holen.
 *
 * Beiwerk: schlägt es fehl, stehen Preise in der Währung des Anbieters. Deshalb
 * ohne Fehlermeldung und ohne die Suche aufzuhalten.
 */
async function loadFxRates() {
  try {
    const res = await api.fxRate();
    setFxRates(res);
    if (state.ranked.length > 0) draw();
  } catch {
    // Kein Kurs, kein Gegenwert - sonst ändert sich nichts.
  }
}

// Anzeigewährung in den Einstellungen geändert: Preise neu zeichnen.
document.addEventListener('train-maxxing:currency', () => {
  if (state.ranked.length > 0) draw();
});

// ======================================================================
// Verkehrsmittel
// ======================================================================

function renderProducts(products) {
  const box = $('#products');
  box.replaceChildren();
  state.productCatalogue = products;
  if (products.length === 0) return;

  // Leerer Zustand bedeutet "alles erlaubt" - beim ersten Rendern also alles an.
  const active = state.products.length === 0
    ? products.map((p) => p.id)
    : state.products;

  for (const p of products) {
    const label = document.createElement('label');
    label.className = 'product';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = p.id;
    cb.checked = active.includes(p.id);
    cb.addEventListener('change', () => {
      const checked = [...document.querySelectorAll('#products input:checked')].map((i) => i.value);
      // Alles angehakt = keine Einschränkung, das sparen wir uns im Request.
      state.products = checked.length === products.length ? [] : checked;
      saveSettings();
    });

    const span = document.createElement('span');
    span.textContent = p.label;
    label.append(cb, span);

    if (p.hint) {
      const hint = document.createElement('span');
      hint.className = 'product__hint';
      hint.textContent = p.hint;
      label.append(hint);
    }
    box.append(label);
  }

  $('#products-reset').addEventListener('click', () => {
    state.products = [];
    for (const cb of document.querySelectorAll('#products input')) cb.checked = true;
    saveSettings();
  });
}

// ======================================================================
// Formular / Suche
// ======================================================================

function setupForm() {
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

function applyStateToForm() {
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
function endCoords() {
  return {
    fromLat: state.from?.lat, fromLon: state.from?.lon,
    toLat: state.to?.lat, toLon: state.to?.lon,
  };
}

/** Weicht der Feldinhalt von der gespeicherten Auswahl ab? */
function needsLookup(sel, aktuell) {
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
async function resolveTyped(sel, aktuell, stationsOnly = false) {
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

async function runSearch() {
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
function skeletonCards(n) {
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
function rerank(opts) {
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
const RERANK_DELAY_MS = 150;
let rerankTimer = null;
function rerankSoon() {
  clearTimeout(rerankTimer);
  rerankTimer = setTimeout(() => {
    rerankTimer = null;
    saveSettings();
    if (state.lastPayload) rerank();
  }, RERANK_DELAY_MS);
}

/** Beim nächsten draw() die Treffer einblenden - gesetzt nach einer Suche. */
let animateNextDraw = false;
let enterTimer = null;

/** Liste und Karte zeichnen. Beide teilen sich die Auswahl. */
function draw() {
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
    toggle: (journey) => live.start(journey),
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
  // Erst die gewählte, dann die übrigen sichtbaren der Reihe nach: auf der
  // großen Karte waren sonst nur die gewählten Routen genau, die anderen
  // gerade Striche zwischen den Halten. Nacheinander, nicht alle auf
  // einmal - der Server fragt dafür die ÖBB (und merkt es sich eine Woche).
  const sichtbar = ranked.slice(0, state.visible).map((e) => e.journey);
  (async () => {
    await loadLines(ranked[state.selectedIndex]?.journey);
    for (const j of sichtbar) {
      if (state.ranked !== ranked) return;   // inzwischen neu gesucht
      await loadLines(j);
    }
  })().catch(() => {});
  // Die Liste ist neu gebaut, die Vorschau hing an der alten Karte.
  if (previewJourney) {
    const i = ranked.findIndex((e) => e.journey === previewJourney);
    if (i >= 0 && i < state.visible) showRoutePreview(i);
    else hideRoutePreview();
  }
  addRouteStubs();
  // Zuletzt, weil es die Sichtbarkeit von Liste und Sortierleiste
  // überschreibt - und weil es die aktuelle Auswahl braucht.
  drawTripTabs();
}

/** Schon geholte Fußwege, nach Start und Ziel - dieselben Wege kommen oft vor. */
const walkCache = new Map();

/**
 * Fußwege der gewählten Verbindung auf der Straße nachladen.
 *
 * Die DB liefert für den Weg von der Haustür zur Haltestelle nur Dauer und
 * Länge, keine Linie; die Karte zeigt bis dahin die Luftlinie. Die Antwort
 * ersetzt auch geschätzte Länge und Gehzeit durch die des Weges.
 */
async function loadWalks(journey) {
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
 * München-Augsburg im ICE ohne Halt dazwischen ein einziger Strich. Der
 * Zuglauf von HAFAS bringt den Verlauf mit, siehe legGeometryFromRun().
 */
async function loadLines(journey) {
  if (!journey) return false;
  // OHNE JID: Verbindungen ab einer Adresse in München kommen von der DB,
  // und die liefert keine Linie. Für Züge zwischen zwei Bahnhöfen mit
  // Zugnummer sucht der Server denselben Zug bei der ÖBB (trainline).
  // U-Bahn, Tram und Bus haben keine Nummer im Sinne der ÖBB.
  const perNummer = (l) => !l.jid && /^\d{1,6}$/.test(l.trainNumber || '')
    && /^\d{7}$/.test(l.from?.id || '') && /^\d{7}$/.test(l.to?.id || '') && l.departure;
  const offen = (journey.legs || []).filter((l) => l.mode === 'train' && (l.jid || perNummer(l))
    && !(l.geometry?.length > 1) && !l.lineTried);
  if (offen.length === 0) return false;

  let geaendert = false;
  await Promise.all(offen.slice(0, 6).map(async (leg) => {
    leg.lineTried = true;
    try {
      const perZugnummer = async () => {
        const res = await api.trainLine({ from: leg.from.id, to: leg.to.id, num: leg.trainNumber, dep: leg.departure });
        if (!(res.geometry?.length > 1)) return;
        leg.geometry = res.geometry;
        geaendert = true;
      };
      if (!leg.jid) {
        await perZugnummer();
        return;
      }
      const res = await api.trainDetails(leg.jid);
      const linie = legGeometryFromRun(leg, res.train);
      if (linie) {
        leg.geometry = linie;
        geaendert = true;
        return;
      }
      // DER ZUGLAUF DER DB HAT KEINEN VERLAUF: Treffer von der DB (auch die
      // Schweizer Abschnitte darin) blieben deshalb gerade Striche zwischen
      // den Halten. Dann denselben Zug per Nummer bei der ÖBB suchen.
      if (perNummer({ ...leg, jid: '' })) await perZugnummer();
    } catch {
      // Dann bleibt es bei den Geraden zwischen den Halten.
    }
  }));
  if (geaendert) {
    map.render();
    routePreview?.render();
    // Mit dem Streckenverlauf stimmt auch die Kilometerzahl an der Karte.
    const index = state.ranked.findIndex((e) => e.journey === journey);
    const alt = $('#results-list')?.querySelector(`.journey[data-index="${index}"] .journey__km`);
    const neu = kmLabel(journey);
    if (alt && neu) alt.replaceWith(neu);
  }
  return geaendert;
}

/** Luftlinie zwischen zwei Punkten in Metern. */
function distanceM(a, b) {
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
async function showMore() {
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
function nextStopDelay(stops) {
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
async function showEarlier() {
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

// ======================================================================
// Rückfallebene bei knappen Umstiegen
// ======================================================================

/**
 * Zu jedem knappen Umstieg (1-4 Minuten) den nächstspäteren Anschluss holen.
 *
 * Passiert nachträglich und nur für die sichtbaren Karten - jede Abfrage
 * kostet eine HAFAS-Anfrage, und für eingeklappte Verbindungen wäre sie
 * verschenkt. Das Ergebnis hängt am Abschnitt selbst, damit Neuzeichnen
 * (Auswahl, Moduswechsel, Ausklappen) nichts erneut anfragt.
 */
async function ensureFallbacks() {
  // Welche Abschnitte noch etwas brauchen, entscheidet prefetch.js - dort
  // als reine Funktion und von den Tests abgedeckt. Hier wird nur geladen.
  // Jede Antwort gleich zeigen, statt auf die langsamste zu warten - was
  // kurz nacheinander kommt, in einem Zug. Das Neuzeichnen findet nur noch
  // 'loading'/'done'/'error' und startet nichts Neues.
  let timer = null;
  const zeigen = () => {
    timer ??= setTimeout(() => { timer = null; draw(); }, 150);
  };
  const jobs = pendingLoads(state.ranked, state.visible).map(({ kind, journey, leg, dest }) => {
    if (kind === 'replacements') return loadReplacements(journey, leg, dest);
    if (kind === 'nextOnLine') return loadNextOnLine(leg, dest, zeigen);
    return loadNextConnection(leg, dest);
  });

  if (jobs.length === 0) return;
  await Promise.all(jobs.map((j) => j.then(zeigen)));
}

/**
 * Die nächste ganze Verbindung zum Ziel, für einen knappen Umstieg auf einen
 * Zug ohne dichten Takt.
 *
 * Gesucht wird ab einer Minute NACH der geplanten Abfahrt: gefragt ist der
 * Zug danach, nicht der, den man gerade verpasst. Drei zur Auswahl, weil man
 * bei vier Minuten Umsteigezeit nicht nur wissen will, was sonst passiert,
 * sondern auch gleich umsteigen können, ohne neu zu suchen.
 */
/** So viel später muss eine Alternative fahren, damit sie nach einem verpassten Anschluss hilft. */
const FALLBACK_GAP_MIN = 5;

function loadNextConnection(leg, dest) {
  const at = shiftIso(leg.departure, 1);
  if (!at) {
    // Ohne brauchbare Abfahrtszeit lässt sich nichts suchen. 'skipped' heisst
    // "nicht gefragt" und zeigt nichts an - im Gegensatz zu einer leeren
    // Antwort, die "es gibt nichts" behaupten würde. Der Merker verhindert
    // zugleich, dass jedes Neuzeichnen es erneut versucht.
    leg.fallbackState = 'skipped';
    return Promise.resolve();
  }
  leg.fallbackState = 'loading';

  return api.nextConnection({
    from: leg.from.id,
    to: dest,
    date: at.date,
    time: at.time,
    travelClass: state.travelClass,
    exclude: leg.trainNumber || '',
    discounts: state.discounts,
    products: state.products,
    limit: 4,
  })
    .then((res) => {
      // Wer den Anschluss verpasst, kommt zu spät für ihn - und damit auch
      // für den Zug eine Minute danach. In Zürich stand sonst der 20:37 als
      // Ausweg für den verpassten 20:36. Nur wenn es nichts anderes gibt,
      // bleibt er stehen.
      const alle = res.connections || [];
      const ab = Date.parse(leg.departure || '');
      const spaeter = alle.filter((c) => !(Date.parse(c.departure) < ab + FALLBACK_GAP_MIN * 60_000));
      leg.fallbacks = (spaeter.length ? spaeter : alle).slice(0, 3);
      leg.fallbackState = 'done';
    })
    .catch(() => {
      leg.fallbacks = [];
      leg.fallbackState = 'error';
    });
}

/**
 * Holt die Abfahrtstafel der Umsteigestation und merkt sich die nächste
 * Fahrt derselben Linie am Abschnitt.
 *
 * Nachgeschaut statt geschätzt: eine Tabelle mit Taktzeiten wäre abends und
 * auf dem Land falsch. Die Tafel weiss es wirklich - sie liefert für
 * München auch die MVG-Halte, die die Fahrplanquelle der ÖBB nicht kennt.
 *
 * Das Auswerten der Tafel steckt in nextOnLine() in map.js: dort ist es
 * eine reine Funktion und wird von bin/test_units.mjs geprüft. Hier bleibt
 * nur das Laden samt Zustand, damit ensureFallbacks() nicht zweimal fragt.
 *
 * Ohne Treffer in der nächsten Stunde ist es kein Takt, der einen auffängt:
 * die S 27 Baden-Koblenz fährt stündlich. Dann wird die nächste ganze
 * Verbindung zum Ziel gesucht, wie bei jedem anderen Zug - vorher stand dort
 * nur "bei Verspätung weg", ohne Ausweg.
 */
function loadNextOnLine(leg, dest, zwischen = null) {
  const at = shiftIso(leg.departure, 0);
  if (!at || lineKey(leg) === '' || !Number.isFinite(Date.parse(leg.departure || ''))) {
    // Ohne Zeit oder Linienkennung laesst sich auf der Tafel nichts zuordnen.
    leg.nextOnLineState = 'none';
    return Promise.resolve();
  }

  leg.nextOnLineState = 'loading';
  // Die Tafel hilft nicht weiter: dann die ganze Verbindung. `zwischen` zeigt
  // das gleich an - sonst stand "wird geprüft" noch die zweite Suche lang da.
  const danach = () => {
    if (!dest) return undefined;
    const suche = loadNextConnection(leg, dest);
    zwischen?.();
    return suche;
  };

  return api.departures({
    station: leg.from.id,
    lat: leg.from.lat, lon: leg.from.lon,
    date: at.date, time: at.time,
    type: 'dep',
    // Eine Stunde reicht: was danach kommt, ist keine Taktluecke mehr.
    duration: 60,
  })
    .then((res) => {
      const treffer = nextOnLine(leg, res.departures || []);
      if (!treffer) {
        leg.nextOnLineState = 'none';
        return danach();
      }
      leg.nextOnLine = treffer;
      leg.nextOnLineState = 'done';
      return undefined;
    })
    .catch(() => {
      leg.nextOnLineState = 'error';
      return danach();
    });
}

/**
 * Ersatz für einen ausgefallenen Zug.
 *
 * Vorher wurde an einem Ausfall nur „Dieser Zug fällt aus" angeschrieben —
 * und dann nichts. Nachgeladen wurde ausschliesslich bei knappen Umstiegen,
 * und ein ausgefallener Zug ist nicht knapp, er ist weg. Im Betrieb hiess
 * das: S-Bahn-Stammstrecke in München gesperrt, die App wusste es, und man
 * stand ohne Vorschlag da.
 *
 * Zwei Quellen, zusammengeführt:
 *
 *   ÜBERBRÜCKUNG über die MVG — vom Einstieg des ausgefallenen Zuges zu
 *   seinem Ausstieg, mit U-Bahn, Tram oder Bus, und dahinter die Reise wie
 *   geplant. Das ist in München der eigentliche Ersatz: die Fahrplanquelle
 *   der ÖBB kennt die Münchner U-Bahn nicht und kann ihn gar nicht anbieten.
 *
 *   NEUE VERBINDUNG über HAFAS — vom Einstieg bis zum Ziel. Greift überall,
 *   und auch dort, wo die Brücke den nächsten Zug nicht mehr erreicht.
 *
 * Gesucht wird ab der geplanten Abfahrt des ausgefallenen Zuges, nicht eine
 * Minute danach wie beim knappen Umstieg: der Zug fährt ja nicht, also ist
 * alles ab seiner Abfahrtszeit eine Möglichkeit.
 */
function loadReplacements(journey, leg, dest) {
  const at = shiftIso(leg.departure, 0);
  if (!at || !leg.from?.id) {
    leg.fallbacks = [];
    leg.fallbackState = 'done';
    return Promise.resolve();
  }
  leg.fallbackState = 'loading';

  const cut = (journey.legs || []).indexOf(leg);

  const neu = api.nextConnection({
    from: leg.from.id,
    to: dest,
    date: at.date,
    time: at.time,
    travelClass: state.travelClass,
    exclude: leg.trainNumber || '',
    discounts: state.discounts,
    products: state.products,
    limit: 3,
  }).then((res) => res.connections || []).catch(() => []);

  const hatKoordinaten = leg.from?.lat != null && leg.to?.lat != null;
  const bruecke = hatKoordinaten
    ? api.localRoute({
        fromLat: leg.from.lat, fromLon: leg.from.lon,
        toLat: leg.to.lat, toLon: leg.to.lon,
        date: at.date, time: at.time,
      })
        .then((res) => (res.connections || [])
          .map((b) => bridgeOption(journey, cut, b))
          .filter(Boolean))
        .catch(() => [])
    : Promise.resolve([]);

  return Promise.all([bruecke, neu]).then(([b, n]) => {
    // Höchstens zwei Brücken: sie unterscheiden sich oft nur in der Abfahrt
    // um zwei Minuten und kommen alle zur selben Zeit an — vier davon
    // verdrängten die neuen Verbindungen bis zum Ziel aus der Liste.
    leg.fallbacks = mergeAlternatives([...b.slice(0, 2), ...n], 4);
    leg.fallbackState = 'done';
  });
}

/**
 * Eine übernommene Alternative wieder zurücknehmen.
 *
 * Umdisponieren ist eine Entscheidung unter Zeitdruck — sie muss ohne
 * Neusuche rückgängig zu machen sein. `spliceJourney()` hängt die
 * ursprüngliche Verbindung an die neue, hier wird sie zurückgetauscht.
 */
function undoAlternative(journey) {
  const back = journey?.original;
  if (!back || !state.lastPayload) return;

  const list = state.lastPayload.journeys;
  const at = list.indexOf(journey);
  if (at >= 0) list[at] = back;
  else list.push(back);

  rerank();

  const idx = state.ranked.findIndex((e) => e.journey === back);
  if (idx >= 0) {
    state.selectedIndex = idx;
    if (idx >= state.visible) {
      state.visible = Math.min(
        Math.ceil((idx + 1) / PAGE_SIZE) * PAGE_SIZE,
        state.ranked.length
      );
    }
  }
  draw();
}

/**
 * Bahnsteige eines Bahnhofs holen, für den Umstiegsplan.
 *
 * BEWUSST ERST AUF ANFORDERUNG: die Daten kommen von Overpass, einem
 * kostenlos betriebenen Gemeinschaftsdienst. Für jeden sichtbaren Umstieg
 * ungefragt eine Abfrage abzusetzen wäre unfair — deshalb passiert das erst,
 * wenn jemand den Umstiegsplan aufklappt. Ergebnisse werden je Sitzung
 * gemerkt und serverseitig eine Woche gecacht.
 */
/**
 * Wie lange nach der Ankunft die Rückfahrt frühestens losgeht. Eine Stunde
 * ist ein Kompromiss: wer nur umsteigt, will früher, wer einen Tag bleibt,
 * später - beides ist mit der Uhrzeit im Formular ein Tipp entfernt, und
 * der Hinweis unter der Suche sagt, womit gerechnet wurde.
 */
const RETURN_AFTER_MIN = 60;

/**
 * Rückfahrt zu einer Verbindung suchen.
 *
 * Getauscht werden die Orte der SUCHE, nicht Start und Ziel der
 * Verbindung: die Suche kann über einen MVG-Halt, einen Zwischenhalt oder
 * eine andere Kennung laufen als der erste Zug der Verbindung - die
 * Verbindung selbst endet vielleicht in "München Hbf (tief)".
 */
function returnTrip(entry) {
  // Angenommen wird der Eintrag; aufgerufen wurde früher mit der blossen
  // Verbindung, deshalb beides zulassen.
  const hin = entry?.journey ? entry : { journey: entry };
  const journey = hin.journey;
  const an = new Date(journey?.arrivalReal || journey?.arrival || '');
  if (Number.isNaN(an.getTime()) || !state.from || !state.to) return;

  // Die Hinfahrt merken, bevor die Suche auf die Gegenrichtung umstellt.
  state.outbound = hin;
  state.tripTab = 'return';
  saveOutbound(hin);

  // Auf volle fünf Minuten aufrunden - 13:07 als Suchzeit liest sich schlecht.
  const ab = new Date(an.getTime() + RETURN_AFTER_MIN * 60000);
  ab.setMinutes(Math.ceil(ab.getMinutes() / 5) * 5, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');

  [state.from, state.to] = [state.to, state.from];
  state.date = `${ab.getFullYear()}-${pad(ab.getMonth() + 1)}-${pad(ab.getDate())}`;
  state.time = `${pad(ab.getHours())}:${pad(ab.getMinutes())}`;
  state.arrival = false;
  applyStateToForm();
  saveSettings();

  $('#search-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  runSearch().then(() => {
    const status = $('#status');
    if (status && !status.classList.contains('status--error')) {
      status.textContent += ` · Rückfahrt ab ${state.time}, eine Stunde nach der Ankunft — Uhrzeit oben anpassbar`;
    }
  });
}

/**
 * Tarife je Verbindung, einmal geladen. Der Schlüssel enthält Klasse und
 * Abos: dieselbe Verbindung kostet mit BahnCard etwas anderes. Ein Fehler
 * wird nicht gemerkt - beim nächsten Aufklappen soll es erneut versucht
 * werden.
 */
const offersCache = new Map();

/** Wetter je Ortsliste, auf die Stunde - eine Abfrage je Verbindung. */
const weatherCache = new Map();

function loadWeather(punkte) {
  const key = punkte.map((p) => `${p.lat.toFixed(2)},${p.lon.toFixed(2)},${Math.floor(p.time / 3600)}`).join(';');
  if (!weatherCache.has(key)) {
    weatherCache.set(key, api.weather(punkte).catch((err) => {
      weatherCache.delete(key);
      throw err;
    }));
  }
  return weatherCache.get(key);
}

/**
 * Pünktlichkeit eines Zuges über bis zu 31 Tage (Monatsblick im Reiter
 * "Pünktlichkeit"). Je Zug und Tag einmal - die Werte ändern sich erst
 * mit dem nächsten Archivtag.
 */
const punctualityCache = new Map();

function loadPunctuality(cat, num, days = 30) {
  const key = `${cat} ${num}:${days}:${new Date().toDateString()}`;
  if (!punctualityCache.has(key)) {
    punctualityCache.set(key, api.punctuality(cat, num, days).catch((err) => {
      punctualityCache.delete(key);
      throw err;
    }));
  }
  return punctualityCache.get(key);
}

/** Schweizer Echtpreise je Abschnitt und Halbtax - eine Abfrage je Aufklappen. */
const swissFareCache = new Map();

function loadSwissFare(teil) {
  const halbtax = state.discounts.includes('halbtax');
  const key = [teil.from, teil.to, teil.dep, halbtax].join('|');
  if (!swissFareCache.has(key)) {
    swissFareCache.set(key, api.swissFare({ ...teil, halbtax }).then((res) => {
      if (!(res?.fares?.length)) swissFareCache.delete(key);
      return res;
    }).catch((err) => {
      swissFareCache.delete(key);
      throw err;
    }));
  }
  return swissFareCache.get(key);
}

/** Britische Preise je Abschnitt - aus Dateien auf dem Server, eine Abfrage je Aufklappen. */
const britishFareCache = new Map();

function loadBritishFare(teil) {
  const key = [teil.from, teil.to].join('|');
  if (!britishFareCache.has(key)) {
    britishFareCache.set(key, api.britishFare(teil).then((res) => {
      if (!(res?.fares?.length)) britishFareCache.delete(key);
      return res;
    }).catch((err) => {
      britishFareCache.delete(key);
      throw err;
    }));
  }
  return britishFareCache.get(key);
}

function loadOffers(journey) {
  const key = [journey.dbRecon, state.travelClass, state.discounts.join('+')].join('|');
  if (!offersCache.has(key)) {
    offersCache.set(key, api.offers({
      ctx: journey.dbRecon,
      travelClass: state.travelClass,
      discounts: state.discounts,
    }).then((res) => {
      // Leere Antwort nicht merken - beim nächsten Aufklappen neu fragen.
      if (!(res?.fares?.length)) offersCache.delete(key);
      return res;
    }).catch((err) => {
      offersCache.delete(key);
      throw err;
    }));
  }
  return offersCache.get(key);
}

/** Wagenreihungen je Zug und Bahnhof - eine Abfrage je Umstiegsplan. */
const sequenceCache = new Map();

/**
 * Zuglauf eines Abschnitts für die Fahrtinfo - dieselbe Abfrage wie die
 * Live-Verfolgung, mit denselben Rückfallquellen (DB, SBB).
 */
function canRun(leg) {
  return Boolean(LiveTracker.sourceOf(leg));
}

function loadRun(leg) {
  return LiveTracker.fetchRun({ leg, jid: leg.jid, src: LiveTracker.sourceOf(leg) });
}

function loadSequence(p) {
  const key = [p.eva, p.cat, p.num, String(p.time).slice(0, 16)].join('|');
  if (!sequenceCache.has(key)) {
    sequenceCache.set(key, api.sequence(p).then((res) => {
      // Ohne Reihung nicht merken: sie kommt oft erst Stunden vor der
      // Abfahrt, und die App bleibt auf dem Handy tagelang offen.
      if (!res?.sequence) sequenceCache.delete(key);
      return res;
    }).catch((err) => {
      sequenceCache.delete(key);
      throw err;
    }));
  }
  return sequenceCache.get(key);
}

const platformCache = new Map();

async function loadPlatforms(lat, lon, from, to, eva, extra = {}) {
  // Die Bahnsteige hängen nur am Bahnhof, die Hervorhebung am Gleispaar -
  // deshalb steht beides im Schlüssel. `extra`: Linie und Richtung einer
  // U-Bahn ohne Gleisnummer.
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}|${from}|${to}|${eva || ''}|${JSON.stringify(extra)}`;
  if (platformCache.has(key)) return platformCache.get(key);

  // Ein leeres Ergebnis kommt gar nicht erst in den Zwischenspeicher: Overpass
  // antwortet unter Last mit Zeitüberschreitungen, und ein einmaliger
  // Aussetzer soll den Plan nicht bis zum Neuladen der Seite blockieren.
  //
  // Aufgeräumt wird VOR dem Zurückgeben, nicht in einem angehängten `then` —
  // sonst hängt es vom Zeitpunkt ab, ob der nächste Versuch die verworfene
  // Antwort noch einmal bekommt.
  const promise = (async () => {
    let res;
    try {
      res = await api.platforms(lat, lon, from, to, eva, undefined, extra);
    } catch {
      // Den Grund mitgeben: die Anzeige unterscheidet "Dienst gerade nicht
      // erreichbar" von "Bahnhof nicht kartiert" - zweierlei für den Leser.
      res = { platforms: [], error: 'Netzwerkfehler' };
    }
    if (!res?.platforms?.length) platformCache.delete(key);
    return res;
  })();

  platformCache.set(key, promise);
  return promise;
}

/**
 * Eine angebotene Alternative in der Trefferliste übernehmen.
 *
 * Die Verbindung wird an Ort und Stelle durch die umdisponierte Variante
 * ersetzt und ausgewählt — nicht zusätzlich eingefügt. Sonst stünden zwei
 * Karten mit demselben ersten Zugabschnitt nebeneinander, und man müsste
 * raten, welche die eigene ist.
 */
function takeAlternative(journey, leg, option) {
  const legs = journey.legs || [];
  const cut = legs.indexOf(leg);
  if (cut < 0 || !state.lastPayload) return;

  const merged = spliceJourney(journey, cut, option);

  const list = state.lastPayload.journeys;
  const at = list.indexOf(journey);
  if (at >= 0) list[at] = merged;
  else list.push(merged);

  rerank();

  // Auf die neue Variante springen, damit die Karte sie zeigt.
  const idx = state.ranked.findIndex((e) => e.journey === merged);
  if (idx >= 0) {
    state.selectedIndex = idx;
    if (idx >= state.visible) {
      state.visible = Math.min(
        Math.ceil((idx + 1) / PAGE_SIZE) * PAGE_SIZE,
        state.ranked.length
      );
    }
    draw();
  }
}

/**
 * Datum und Uhrzeit eines ISO-Stempels, um Minuten verschoben.
 *
 * Gerechnet wird auf der Wanduhr des Stempels selbst (deshalb UTC-Arithmetik
 * auf den abgelesenen Feldern): der Zonenoffset der Quelle bleibt so außen
 * vor, und der Tageswechsel um Mitternacht stimmt trotzdem.
 */
function shiftIso(iso, minutes = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso || '');
  if (!m) return null;
  const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) + minutes * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return {
    date: `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`,
    time: `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`,
  };
}

// ======================================================================
// Live-Züge
// ======================================================================

let liveTimer = null;
let liveAbort = null;

/**
 * Holt die Züge im aktuellen Kartenausschnitt. Gedrosselt, damit Ziehen und
 * Zoomen nicht bei jedem Frame eine Anfrage auslöst.
 */
function scheduleLiveTrains() {
  if (!state.liveTrains) {
    map.setLiveTrains([]);
    return;
  }
  clearTimeout(liveTimer);
  liveTimer = setTimeout(fetchLiveTrains, 600);
}

/** Die Züge alle 30 s neu holen, solange die Live-Karte offen ist - so lange hält auch der Server sie. */
const LIVE_REFRESH_MS = 30_000;
let liveRefresh = null;

/**
 * Die Live-Karte wurde geöffnet.
 *
 * Die Züge laden SOFORT, ohne vorher zu suchen. Früher erschienen sie erst
 * nach der ersten Suche - die Karte hing unter der Suchmaske, und ohne
 * Route gab es keinen Grund, Positionen zu holen. Im eigenen Tab ist das
 * anders: wer ihn öffnet, will sehen, was fährt.
 *
 * Der Überblick beim ersten Öffnen ist dafür zu groß (der Server liefert
 * höchstens 6 × 10 Grad, siehe handleLiveTrains). Ohne Route wird deshalb
 * so weit hineingezoomt, dass er passt.
 */
function openLiveMap() {
  if (state.ranked.length === 0 && !live?.journey) {
    for (let i = 0; i < 6; i++) {
      const [s, w, n, e] = map.bounds();
      if (n - s <= 6 && e - w <= 10) break;
      map.zoom += 0.5;
    }
    map.render();
  }
  fetchLiveTrains();
  stopLiveRefresh();
  liveRefresh = setInterval(() => {
    if (document.visibilityState === 'visible') fetchLiveTrains();
  }, LIVE_REFRESH_MS);
}

/**
 * Zur Live-Karte springen, von einem Knopf weiter unten auf der Seite aus.
 * Ohne Hochscrollen stünde man mitten in der Karte oder darunter.
 */
function showLiveMap() {
  showTab('map');
  $('.tabs')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function stopLiveRefresh() {
  clearInterval(liveRefresh);
  liveRefresh = null;
}

// ======================================================================
// Bestpreise über den Tag
// ======================================================================

/**
 * Zeigt, wann am Reisetag die günstigsten Abfahrten liegen. Läuft nach der
 * Suche nebenher; schlägt es fehl, bleibt der Bereich einfach leer.
 */
async function loadBestPrices() {
  const box = $('#bestprices');
  if (!box || !state.from || !state.to) return;
  box.replaceChildren();
  box.hidden = true;

  try {
    const res = await api.bestPrices({
      from: state.from.id, to: state.to.id, date: state.date,
      travelClass: state.travelClass, discounts: state.discounts, products: state.products,
    });
    const iv = (res.intervals || []).filter((x) => typeof x.amount === 'number');
    if (iv.length < 2) {
      // Heute fast vorbei oder nichts zu holen: Andere Tage gehen trotzdem.
      if (res.ok === false) return;
      box.append(flexibleDays(iv.length ? Math.min(...iv.map((x) => x.amount)) : null));
      box.hidden = false;
      return;
    }

    const min = Math.min(...iv.map((x) => x.amount));
    const max = Math.max(...iv.map((x) => x.amount));

    const head = document.createElement('div');
    head.className = 'bp__head';
    const tagName = new Date(`${state.date}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
    head.textContent = min < max
      ? `Günstigste Abfahrtszeit am ${tagName}: ab ${money(min, 'EUR')}`
      : `Preis über den Tag konstant: ${money(min, 'EUR')}`;
    box.append(head);

    const bars = document.createElement('div');
    bars.className = 'bp__bars';
    for (const x of iv) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'bp__bar';
      if (x.amount === min) b.classList.add('is-best');
      // Balkenhöhe relativ zwischen günstigstem und teuerstem Fenster.
      const rel = max > min ? (x.amount - min) / (max - min) : 0;
      b.style.setProperty('--fill', String(0.35 + 0.65 * (1 - rel)));
      b.title = `${x.from}–${x.to} Uhr ab ${x.amount.toFixed(2).replace('.', ',')} € — anklicken, um diese Zeit zu suchen`;

      const t = document.createElement('span');
      t.className = 'bp__time';
      t.textContent = x.from;
      const p = document.createElement('span');
      p.className = 'bp__price';
      p.textContent = x.amount.toFixed(0) + ' €';
      b.append(p, t);

      // Klick übernimmt die Uhrzeit und sucht neu.
      b.addEventListener('click', () => {
        state.time = x.from;
        $('#time').value = x.from;
        runSearch();
      });
      bars.append(b);
    }
    box.append(bars);
    box.append(flexibleDays(min, max));
    box.hidden = false;
  } catch {
    // Bestpreise sind Beiwerk.
  }
}

/**
 * ANDERE TAGE: der günstigste Preis an den Tagen um den Reisetag, dazu eine
 * Empfehlung, welcher Tag und wann buchen.
 *
 * Vorher stand hier nur ein Knopf "Flexibel? Andere Tage vergleichen" unter
 * den Preisen des Tages - was er tut, sah man erst danach, und eine Aussage
 * gab es nicht. Jetzt lädt die Leiste von selbst, sobald sie ins Bild
 * kommt (sieben Tage sind sieben Anfragen bei der DB, die soll niemand
 * zahlen, der nicht hinsieht). Der Reisetag selbst kommt aus den Preisen
 * darüber, ohne eigene Anfrage. Ein Tipp auf einen Tag sucht dort neu.
 *
 * @param {?number} minHeute günstigster Preis am Reisetag (oben schon geladen)
 * @param {?number} maxHeute teuerster Preis am Reisetag
 */
function flexibleDays(minHeute = null, maxHeute = null) {
  const wrap = document.createElement('div');
  wrap.className = 'bp__days';
  const titel = document.createElement('div');
  titel.className = 'bp__head bp__days-head';
  titel.textContent = 'Günstiger an einem anderen Tag?';
  const status = document.createElement('p');
  status.className = 'bp__days-status';
  status.textContent = 'Lade die Preise der Tage um den Reisetag …';
  wrap.append(titel, status);

  let geladen = false;
  const lade = async () => {
    if (geladen) return;
    geladen = true;
    const reisetag = state.date;
    const heute = localDateTime(Date.now()).date;
    const tage = [-3, -2, -1, 0, 1, 2, 3]
      .map((d) => { const t = new Date(`${reisetag}T12:00:00`); t.setDate(t.getDate() + d); return localDateTime(t.getTime()).date; })
      .filter((t) => t >= heute);
    const ergebnis = new Map();
    if (minHeute != null) ergebnis.set(reisetag, minHeute);
    const frage = async (tag) => {
      try {
        const res = await api.bestPrices({
          from: state.from.id, to: state.to.id, date: tag,
          travelClass: state.travelClass, discounts: state.discounts, products: state.products,
        });
        const p = (res.intervals || []).map((x) => x.amount).filter((v) => typeof v === 'number');
        ergebnis.set(tag, p.length ? Math.min(...p) : null);
      } catch { ergebnis.set(tag, null); }
    };
    const offen = tage.filter((t) => !ergebnis.has(t));
    for (let i = 0; i < offen.length; i += 3) await Promise.all(offen.slice(i, i + 3).map(frage));
    // Inzwischen anders gesucht: diese Leiste gehört zu einer alten Suche.
    if (!wrap.isConnected || state.date !== reisetag) return;

    const preise = [...ergebnis.values()].filter((v) => v != null);
    if (!preise.length) { status.textContent = 'Für diese Tage nennt die DB keine Preise.'; return; }
    const min = Math.min(...preise);
    const leiste = document.createElement('div');
    leiste.className = 'bp__dayrow';
    for (const tag of tage) {
      const v = ergebnis.get(tag);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'bp__day' + (tag === reisetag ? ' is-current' : '') + (v === min ? ' is-best' : '');
      const d = new Date(`${tag}T12:00:00`);
      const kopf = document.createElement('span');
      kopf.className = 'bp__day-name';
      kopf.textContent = d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
      const preis = document.createElement('span');
      preis.className = 'bp__day-price';
      preis.textContent = v == null ? '–' : kurzPreis(v);
      b.append(kopf, preis);
      b.disabled = v == null;
      b.title = v == null ? 'Kein Preis' : `ab ${money(v, 'EUR')} — antippen, um an diesem Tag zu suchen`;
      b.addEventListener('click', () => {
        state.date = tag;
        $('#date').value = tag;
        runSearch();
      });
      leiste.append(b);
    }
    const rat = document.createElement('div');
    rat.className = 'bp__advice';
    for (const satz of bookingAdvice(tage, ergebnis, reisetag, heute, maxHeute)) {
      const p = document.createElement('p');
      const fett = document.createElement('strong');
      fett.textContent = satz.kurz;
      p.append(fett, ' ' + satz.warum);
      rat.append(p);
    }
    status.replaceWith(leiste, rat);
  };

  // Erst laden, wenn die Leiste ins Bild kommt.
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((eintraege) => {
      if (eintraege.some((e) => e.isIntersecting)) { io.disconnect(); lade(); }
    }, { rootMargin: '200px' });
    queueMicrotask(() => io.observe(wrap));
  } else {
    queueMicrotask(lade);
  }
  return wrap;
}

/** Kurz und gerundet, in der Anzeigewährung (DB-Preise sind Euro). */
function kurzPreis(v) {
  const kurz = convertAmount(v, 'EUR');
  return kurz == null ? `${v.toFixed(0)} €`
    : `${kurz.toFixed(0)} ${{ EUR: '€', CHF: 'CHF', GBP: '£' }[displayCurrency()]}`;
}

/**
 * Bundesweite Feiertage (und Heiligabend, Silvester) eines Jahres als
 * 'YYYY-MM-DD' -> Name. Ostern nach der Gaußschen Osterformel.
 */
function feiertage(jahr) {
  const a = jahr % 19, b = Math.floor(jahr / 100), c = jahr % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const monat = Math.floor((h + l - 7 * m + 114) / 31), tag = ((h + l - 7 * m + 114) % 31) + 1;
  const ostern = Date.UTC(jahr, monat - 1, tag);
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const plus = (n) => iso(ostern + n * 86_400_000);
  return new Map([
    [`${jahr}-01-01`, 'Neujahr'], [plus(-2), 'Karfreitag'], [plus(0), 'Ostern'], [plus(1), 'Ostermontag'],
    [`${jahr}-05-01`, '1. Mai'], [plus(39), 'Christi Himmelfahrt'], [plus(49), 'Pfingsten'], [plus(50), 'Pfingstmontag'],
    [`${jahr}-10-03`, 'Tag der Deutschen Einheit'], [`${jahr}-12-24`, 'Heiligabend'],
    [`${jahr}-12-25`, 'Weihnachten'], [`${jahr}-12-26`, 'Weihnachten'], [`${jahr}-12-31`, 'Silvester'],
  ]);
}

/** Der Feiertag am Tag selbst bzw. bis zu zwei Tage davor oder danach - oder null. */
function feiertagAm(t, spanne = 0) {
  const ms = Date.parse(`${t}T12:00:00Z`);
  for (let n = 0; n <= spanne; n++) {
    for (const v of n === 0 ? [0] : [-n, n]) {
      const tag = new Date(ms + v * 86_400_000).toISOString().slice(0, 10);
      const name = feiertage(Number(tag.slice(0, 4))).get(tag);
      if (name) return name;
    }
  }
  return null;
}

/**
 * EMPFEHLUNG: welcher Tag und wann buchen - je ein Satz mit Begründung.
 *
 * Grundlage sind die Preise oben und die Regeln der DB-Sparpreise: Es sind
 * Kontingente je Zug. Sind die günstigen verkauft, gilt die nächste Stufe;
 * dass ein Preis später wieder fällt, ist die Ausnahme. Gibt es an keinem
 * Tag einen Unterschied, ist es der Flexpreis (oder der Vorverkauf der
 * Sparpreise ist noch nicht offen).
 *
 * @returns {{kurz: string, warum: string}[]}
 */
function bookingAdvice(tage, ergebnis, reisetag, heute, maxHeute = null) {
  const out = [];
  const mitPreis = tage.filter((t) => ergebnis.get(t) != null);
  if (!mitPreis.length) return out;
  const preis = (t) => ergebnis.get(t);
  const min = Math.min(...mitPreis.map(preis));
  const max = Math.max(...mitPreis.map(preis));
  const besterTag = mitPreis.find((t) => preis(t) === min);
  const name = (t) => new Date(`${t}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'numeric' });
  const wd = (t) => new Date(`${t}T12:00:00`).getDay();
  const eigen = preis(reisetag);

  // 1. WELCHER TAG
  if (eigen != null && besterTag !== reisetag && eigen - min >= 2) {
    const ruhig = [2, 3, 4, 6].includes(wd(besterTag));
    // FEIERTAGE: Davor und danach (Brückentage, Heimfahrten) sind viele
    // unterwegs, am Feiertag selbst wenige.
    const amFeiertag = feiertagAm(besterTag);
    const umFeiertag = feiertagAm(reisetag, 2);
    // "ab 44 € – 23 € günstiger" las sich wie eine Rechnung (gemeldet):
    // jetzt in Worten.
    out.push({
      kurz: `Am ${name(besterTag)} ab ${kurzPreis(min)}, ${kurzPreis(eigen - min)} weniger als an deinem Reisetag.`,
      warum: amFeiertag && !feiertagAm(reisetag)
        ? `Am Feiertag selbst (${amFeiertag}) fahren wenige Leute, deshalb sind dort länger Sparpreise übrig.`
        : umFeiertag
          ? `Rund um ${/^(1\.|Tag)/.test(umFeiertag) ? 'den ' : ''}${umFeiertag} sind viele unterwegs, an deinem Reisetag sind die günstigen Kontingente deshalb schneller weg.`
          : ruhig
            ? 'Dienstag bis Donnerstag und samstags fahren weniger Pendler und Wochenendreisende, deshalb sind dort länger Sparpreise übrig.'
            : 'An diesem Tag sind auf der Strecke noch mehr günstige Kontingente frei.',
    });
  } else if (eigen != null && max - min >= 2) {
    out.push({
      kurz: 'Dein Reisetag ist schon der günstigste.',
      warum: `Die Tage drumherum kosten bis zu ${kurzPreis(max - min)} mehr.`,
    });
  }

  // 2. WANN BUCHEN
  const tageBis = Math.round((new Date(`${reisetag}T12:00:00`) - new Date(`${heute}T12:00:00`)) / 86_400_000);
  const flach = max - min < 1 && (maxHeute == null || maxHeute - min < 1);
  if (flach && tageBis > 120) {
    out.push({
      kurz: 'In ein paar Wochen noch einmal schauen.',
      warum: 'Überall derselbe Preis – vermutlich sind die Sparpreise für diesen Zeitraum noch nicht im Verkauf.',
    });
  } else if (flach) {
    out.push({
      kurz: 'Warten bringt nichts.',
      warum: 'An allen Tagen und zu allen Zeiten gilt derselbe Preis, meist der Flexpreis – günstigere Kontingente gibt es hier nicht.',
    });
  } else if (tageBis <= 7) {
    out.push({
      kurz: 'Bald buchen.',
      warum: 'In der letzten Woche vor der Fahrt sind die günstigen Kontingente oft schon verkauft; billiger wird es dann selten.',
    });
  } else {
    out.push({
      kurz: 'Am besten jetzt buchen.',
      warum: 'Sparpreise sind Kontingente je Zug: Sind die günstigen weg, gilt die nächste Preisstufe. Dass ein Preis später fällt, ist die Ausnahme. Sparpreise binden an den Zug.',
    });
  }
  return out;
}

// ======================================================================
// Details eines Live-Zuges
// ======================================================================

let trainAbort = null;

/** Lädt den Lauf eines angetippten Zuges und zeigt ihn unter der Karte. */
/**
 * Aus einem Zuglauf eine "Verbindung" für die Live-Verfolgung: ein einziger
 * Abschnitt vom ersten bis zum letzten Halt. So lässt sich auch ein Zug
 * verfolgen, den man nicht über die Verbindungssuche gefunden hat - über
 * die Zugsuche oder einen Tipp auf die Karte.
 */
function journeyFromRun(t, jid) {
  const stops = t.stops || [];
  const a = stops[0];
  const b = stops[stops.length - 1];
  const ort = (s) => ({ id: s.id || '', name: s.name, country: s.country || '', lat: s.lat ?? null, lon: s.lon ?? null, platform: s.platform ?? null });
  const ab = a.departure || a.arrival;
  const an = b.arrival || b.departure;
  // Die Ist-Zeiten gehören dazu: ohne sie hielt die Verfolgung den ICE 1214
  // mit 31 Minuten Verspätung für längst angekommen (Plan 15:56) und
  // beendete sich sofort wieder - es erschien gar kein Fenster.
  const abReal = a.departureReal || a.arrivalReal || undefined;
  const anReal = b.arrivalReal || b.departureReal || undefined;
  return {
    // Ohne jid (Münchner Linie aus der MVV-Auskunft): Linie und Abfahrt.
    id: jid ? `zug-${jid}` : `zug-${t.line || t.name}-${ab}`,
    source: 'train',
    departure: ab,
    arrival: an,
    departureReal: abReal,
    arrivalReal: anReal,
    durationMin: Math.max(0, Math.round((Date.parse(an) - Date.parse(ab)) / 60000)),
    changes: 0,
    countries: [],
    price: null,
    legs: [{
      // Ohne jid holt die Verfolgung den Lauf über die MVG-Kennungen der
      // Halte (LiveTracker.sourceOf -> 'mvg').
      mode: 'train', jid: jid || undefined,
      category: t.category || '', categoryName: t.categoryName || '', line: t.line || '',
      trainNumber: t.trainNumber || '', name: t.name || '', direction: t.direction || '', operator: t.operator || '',
      from: ort(a), to: ort(b), departure: ab, arrival: an,
      departureReal: abReal, arrivalReal: anReal,
      stops, geometry: Array.isArray(t.geometry) && t.geometry.length > 1 ? t.geometry : undefined,
    }],
  };
}

/**
 * Die Zugsuche über der Live-Karte: "RJ 80" eingeben, Treffer antippen, das
 * Zugfenster geht auf - von dort lässt sich der Zug verfolgen.
 */
function setupTrainSearch() {
  const form = $('#train-search');
  const feld = $('#train-search-input');
  const tag = $('#train-search-date');
  const liste = $('#train-search-results');
  if (!form || !feld || !liste) return;
  // Heute vorbelegt - die Suche gilt immer für einen Betriebstag.
  if (tag && !tag.value) tag.value = localDateTime(Date.now()).date;
  const zeit = (iso) => (iso ? new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '');
  const melde = (text) => {
    const li = document.createElement('li');
    li.className = 'train-search__note';
    li.textContent = text;
    liste.replaceChildren(li);
    liste.hidden = false;
  };
  /** Eine Zeile der Liste; ein Tipp öffnet den Zug und zeigt ihn auf der Karte. */
  const trefferZeile = (t, { badge = '', vorbei = false, weg = '' } = {}) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'train-search__hit' + (vorbei ? ' is-past' : '');
    const name = document.createElement('strong');
    name.textContent = trainLabel(t);
    b.append(name);
    if (badge) {
      const mark = document.createElement('span');
      mark.className = 'train-search__live';
      mark.textContent = badge;
      b.append(mark);
    }
    const w = document.createElement('span');
    w.textContent = weg;
    b.append(w);
    b.addEventListener('click', () => {
      liste.hidden = true;
      showTrainDetails(t, { focus: true });
      $('#train-panel')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    li.append(b);
    return li;
  };

  // VORSCHLÄGE BEIM TIPPEN: die Züge, die gerade auf der Karte fahren
  // (Ausschnitt und Filter wie dort). Die volle Suche über den ganzen Tag
  // bleibt beim Abschicken.
  const norm = (v) => String(v || '').toUpperCase().replace(/\s+/g, '');
  feld.addEventListener('input', () => {
    const q = norm(feld.value);
    if (q.length < 2) { if (q === '') liste.hidden = true; return; }
    const heute = !tag?.value || tag.value === localDateTime(Date.now()).date;
    if (!heute) return;
    const gesehen = new Set();
    const treffer = (map?.liveTrains || []).filter((t) => {
      const namen = [trainLabel(t), t.name, t.line, `${t.category || ''}${t.trainNumber || ''}`, t.trainNumber].map(norm);
      if (!namen.some((n) => n && n.startsWith(q))) return false;
      const k = t.jid || trainLabel(t) + t.direction;
      if (gesehen.has(k)) return false;
      gesehen.add(k);
      return t.jid && t.lat != null;
    }).slice(0, 8);
    lauf++;
    if (treffer.length === 0) { liste.hidden = true; return; }
    const kopf = document.createElement('li');
    kopf.className = 'train-search__note';
    kopf.textContent = 'Gerade unterwegs im Kartenausschnitt - Enter sucht den ganzen Tag';
    liste.replaceChildren(kopf, ...treffer.map((t) => trefferZeile(t, {
      badge: t.delay > 0 ? `+${t.delay} min` : 'fährt gerade',
      weg: t.direction ? `→ ${t.direction}` : '',
    })));
    liste.hidden = false;
  });

  let lauf = 0;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = feld.value.trim();
    if (q === '') { liste.hidden = true; return; }
    const meiner = ++lauf;
    melde('Suche …');
    try {
      const datum = tag?.value || '';
      // Wo die Karte gerade steht: in München kommen die Münchner Linien
      // zuerst ("Bus 181" ist dann der an der Studentenstadt).
      const c = map?.center;
      const near = c ? `${c.lat.toFixed(3)},${c.lon.toFixed(3)}` : '';
      const res = await api.trainSearch(q, datum, near);
      if (meiner !== lauf) return;
      const zuege = res.trains || [];
      if (zuege.length === 0) {
        const wann = !datum || datum === localDateTime(Date.now()).date ? 'Heute'
          : `Am ${new Date(`${datum}T12:00`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' })}`;
        melde(res.note || (res.error ? 'Die Zugsuche ist gerade nicht erreichbar.' : `${wann} fährt kein Zug „${q}“.`));
        return;
      }
      // Was gerade fährt, steht oben - bei einer Linie wie "RB 65" kommen
      // sonst erst zwanzig Läufe von heute früh. Vorbei ist blass.
      const jetzt = Date.now();
      const phase = (t) => {
        const ab = Date.parse(t.departure), an = Date.parse(t.arrival);
        if (ab <= jetzt && jetzt <= an) return 0;
        return an < jetzt ? 2 : 1;
      };
      const sortiert = zuege.map((t) => ({ t, p: phase(t) })).sort((a, b) => a.p - b.p);
      liste.replaceChildren(...sortiert.map(({ t, p }) => trefferZeile(t, {
        badge: p === 0 ? 'fährt gerade' : '',
        vorbei: p === 2,
        weg: `${t.from} ${zeit(t.departure)} → ${t.to} ${zeit(t.arrival)}`,
      })));
      liste.hidden = false;
    } catch (err) {
      if (meiner === lauf) melde('Die Zugsuche ist gerade nicht erreichbar: ' + err.message);
    }
  });
}

/**
 * Wo ein Zug JETZT ist, aus seinem Lauf geschätzt: zwischen dem letzten und
 * dem nächsten Halt nach Zeitanteil, mit Ist-Zeiten, wo bekannt. null, wenn
 * er nicht unterwegs ist. Für den Punkt nach der Zugsuche - steht der Zug
 * in den gemeldeten Positionen, nimmt die Karte die (map.trainsOnMap).
 */
function runPosition(stops, now = Date.now()) {
  const st = (stops || []).filter((s) => s.lat != null && s.lon != null);
  const wann = (s, art) => Date.parse((art === 'dep' ? s.departureReal || s.departure : s.arrivalReal || s.arrival) || s.departure || s.arrival || '');
  for (let i = 0; i < st.length - 1; i++) {
    const t0 = wann(st[i], 'dep');
    const t1 = wann(st[i + 1], 'arr');
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || now < t0 || now > t1) continue;
    const f = t1 > t0 ? (now - t0) / (t1 - t0) : 0;
    return { lat: st[i].lat + (st[i + 1].lat - st[i].lat) * f, lon: st[i].lon + (st[i + 1].lon - st[i].lon) * f };
  }
  // Am Halt: zwischen Ankunft und Abfahrt.
  for (const s of st) {
    const an = wann(s, 'arr'), ab = wann(s, 'dep');
    if (Number.isFinite(an) && Number.isFinite(ab) && an <= now && now <= ab) return { lat: s.lat, lon: s.lon };
  }
  return null;
}

async function showTrainDetails(train, { focus = false } = {}) {
  const panel = $('#train-panel');
  // Der verfolgte Punkt ohne jid (U-Bahn, Bus): Lauf über den Abschnitt.
  const ueberAbschnitt = train.jid === TRACKED_JID && train.leg;
  // Ein Tipp auf einen anderen Zug nimmt die Hervorhebung der Suche weg.
  if (!focus || map?.focus?.jid !== train.jid) map?.focusTrain(null);
  // Aus den Vorschlägen kommt der Zug mit Position: sofort hinfahren.
  if (focus && train.lat != null && train.lon != null) map?.focusTrain(train);
  panel.hidden = false;
  panel.replaceChildren();

  // Der offene Zug gehört in die Adresszeile - siehe updateShareUrl().
  state.trainJid = ueberAbschnitt ? null : train.jid || null;
  updateShareUrl();

  const head = document.createElement('div');
  head.className = 'train-panel__head';

  // "ICE 516 → Hamburg Hbf". Die Nummer kommt aus dem Live-Zug, ist dort
  // aber nicht immer getrennt geliefert - trainLabel() fällt in dem Fall
  // auf den Produktnamen zurück. Sobald der Zuglauf geladen ist, wird der
  // Titel mit den vollständigeren Daten von dort überschrieben.
  const title = document.createElement('strong');
  title.className = 'train-panel__train';
  title.textContent = trainLabel(train);
  head.append(title);

  const dir = document.createElement('span');
  dir.className = 'train-panel__dir';
  dir.textContent = train.direction ? '→ ' + train.direction : '';
  dir.hidden = !train.direction;
  head.append(dir);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'train-panel__close';
  close.textContent = '×';
  close.setAttribute('aria-label', 'Schließen');
  close.addEventListener('click', () => {
    panel.hidden = true;
    map?.focusTrain(null);
    state.trainJid = null;
    updateShareUrl();
  });
  head.append(close);
  panel.append(head);

  const status = document.createElement('p');
  status.className = 'train-panel__status';
  status.textContent = 'Lade Zuglauf …';
  panel.append(status);

  if (trainAbort) trainAbort.abort();
  trainAbort = new AbortController();

  try {
    let res;
    if (train.train?.stops?.length) {
      // Aus der Zugsuche mit ganzem Lauf (Münchner Linie): nichts zu holen.
      res = { train: train.train };
    } else if (ueberAbschnitt) {
      const src = LiveTracker.sourceOf(train.leg);
      if (!src) throw new Error('für diesen Abschnitt gibt es keinen abrufbaren Lauf');
      res = await LiveTracker.fetchRun({ leg: train.leg, jid: train.leg.jid || null, src });
      if (trainAbort.signal.aborted) return;
    } else {
      res = await api.trainDetails(train.jid, { signal: trainAbort.signal });
      // Belgien, Frankreich, Niederlande: HAFAS kennt dort nur den Fahrplan,
      // die Landesquellen (SNCB, SNCF, NS) tragen Ist-Zeiten nach - wie in
      // der Live-Verfolgung. Der Punkt auf der Karte hat nur die Zugnummer.
      await LiveTracker.addNeighbours({ trainNumber: train.trainNumber }, res);
      if (trainAbort.signal.aborted) return;
    }
    renderTrainPanel(panel, head, res.train);
    // Der Zuglauf ist genauer als die Positionsmeldung: seine Verspätung am
    // nächsten Halt gilt jetzt auch für den Punkt auf der Karte.
    // Nur mit Echtzeit: sonst steht "Ist" gleich "Plan" da und der Punkt
    // würde grün, obwohl niemand etwas gemeldet hat.
    const naechste = res.train?.hasRealtime ? nextStopDelay(res.train.stops) : null;
    if (naechste != null && train.jid) map?.setTrainDelay(train.jid, naechste);
    // Aus der Zugsuche und gerade unterwegs: den Punkt auf der Karte zeigen.
    if (focus && train.lat == null) {
      const pos = runPosition(res.train?.stops);
      if (pos) {
        const t = res.train;
        map?.focusTrain({
          jid: train.jid, category: t.category || train.category, line: t.line || train.line,
          trainNumber: t.trainNumber || train.trainNumber, name: t.name || train.name,
          direction: t.direction || train.direction, delay: t.hasRealtime ? t.delay : null,
          lat: pos.lat, lon: pos.lon, estimated: true,
        });
        $('#map')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    status.textContent = 'Zuglauf nicht verfügbar: ' + err.message;
  }
}

/**
 * Geltungsbereich einer Meldung, oder null.
 *
 * null heißt "gilt für den ganzen Lauf" - entweder weil HAFAS keinen
 * Bereich mitliefert, oder weil er von der ersten bis zur letzten Station
 * reicht. Dann wäre der Zusatz nur Rauschen.
 *
 * @returns {?{label: string, von: number, bis: number}}
 */
function messageScope(m, stops) {
  if (!m || typeof m !== 'object') return null;
  if (!Number.isInteger(m.from) || !Number.isInteger(m.to)) return null;

  const von = Math.min(m.from, m.to);
  const bis = Math.max(m.from, m.to);
  if (von <= 0 && bis >= stops.length - 1) return null;

  const a = stops[von]?.name;
  const b = stops[bis]?.name;
  if (!a || !b) return null;
  return { label: a === b ? a : `${a} – ${b}`, von, bis };
}

let flagTimer = null;

/**
 * Hebt die Halte eines Abschnitts hervor und scrollt sie ins Bild.
 *
 * Die Markierung verschwindet nach ein paar Sekunden von selbst: sie
 * beantwortet ein "wo ist das?" und soll nicht als dauerhafter Zustand
 * stehen bleiben - sonst sieht der Zuglauf nach dem dritten Klick aus wie
 * ein Textmarker-Unfall.
 */
function flagStops(panel, von, bis) {
  clearTimeout(flagTimer);
  const zuruecksetzen = () => {
    for (const el of panel.querySelectorAll('.train-panel__stop.is-flagged')) {
      el.classList.remove('is-flagged');
    }
  };
  zuruecksetzen();

  let erster = null;
  for (let i = von; i <= bis; i++) {
    const li = panel.querySelector(`.train-panel__stop[data-index="${i}"]`);
    if (!li) continue;
    li.classList.add('is-flagged');
    erster ??= li;
  }
  // block:'nearest' scrollt nur die Halteliste, nicht die ganze Seite.
  erster?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  flagTimer = setTimeout(zuruecksetzen, 4000);
}

/**
 * Eine Zeile Pünktlichkeit, oder null wenn nichts bekannt ist.
 *
 * Die Quelle steht immer dabei: eine Näherung aus der Jahresstatistik des
 * Betreibers ist etwas anderes als zwanzig eigene Messungen, und wer das
 * verwechselt, hält eine Schätzung für eine Beobachtung.
 */
function renderTrainHistory(h) {
  if (!h || typeof h !== 'object') return null;

  const num = (v) => (typeof v === 'number' ? v.toFixed(1).replace('.', ',') : '?');
  const quote = Math.round((h.rate ?? 0) * 100);

  const p = document.createElement('p');
  p.className = 'train-panel__history';
  // Dieselben drei Stufen wie beim Verspätungsabzeichen darüber.
  p.dataset.state = quote >= 80 ? 'good' : quote >= 60 ? 'warn' : 'bad';

  const zahl = document.createElement('strong');
  zahl.textContent = `${quote} % pünktlich`;
  p.append(zahl);

  const teile = [`Ø +${num(h.avg)} min`];
  if (h.samples7d > 0) teile.push(`letzte 7 Tage Ø +${num(h.avg7d)} min`);
  const eigene = `${h.samples} eigene ${h.samples === 1 ? 'Messung' : 'Messungen'}`;
  teile.push(
    h.source === 'own' ? eigene
      : h.source === 'blend' ? `${eigene}, ergänzt um die Betreiber-Statistik`
      : 'Näherung aus der Jahresstatistik des Betreibers'
  );

  p.append(document.createTextNode(' · ' + teile.join(' · ')));
  return p;
}

function renderTrainPanel(panel, head, t) {
  panel.replaceChildren(head);

  // Der Zuglauf kennt Gattung, Nummer und Ziel zuverlässiger als die
  // Positionsmeldung, aus der der Kopf gebaut wurde - jetzt nachziehen.
  const title = head.querySelector('.train-panel__train');
  if (title) title.textContent = trainLabel(t);

  const dir = head.querySelector('.train-panel__dir');
  if (dir && t.direction) {
    dir.textContent = '→ ' + t.direction;
    dir.hidden = false;
  }

  // Verspätung prominent, weil das die eigentliche Frage ist.
  const badge = document.createElement('span');
  badge.className = 'train-panel__delay';
  if (t.cancelled) {
    badge.textContent = 'Fällt aus';
    badge.dataset.state = 'bad';
  } else if (!t.hasRealtime) {
    badge.textContent = 'keine Echtzeitdaten';
    badge.dataset.state = 'unknown';
  } else if (t.delay > 0) {
    badge.textContent = `+${t.delay} min`;
    badge.dataset.state = t.delay >= 5 ? 'bad' : 'warn';
  } else {
    badge.textContent = 'pünktlich';
    badge.dataset.state = 'good';
  }
  // Vor dem Schließen-Knopf: dahinter rutschte es auf dem Handy in eine
  // eigene Zeile.
  head.querySelector('.train-panel__delay')?.remove();
  head.insertBefore(badge, head.querySelector('.train-panel__close'));

  // Diesen Zug verfolgen - den ganzen Lauf, vom ersten bis zum letzten Halt.
  const jid = state.trainJid;
  // Längst angekommen (Ist-Ankunft plus eine Viertelstunde): kein Knopf -
  // die Verfolgung endete sonst, kaum begonnen, ohne ein Wort.
  const zuEnde = (j) => Date.now() > Math.max(Date.parse(j.arrival) || 0, Date.parse(j.arrivalReal || '') || 0) + 15 * 60_000;
  const lauf = (jid || t.source === 'mvv') && (t.stops || []).length >= 2 ? journeyFromRun(t, jid) : null;
  if (lauf && (!zuEnde(lauf) || live.isTracking(lauf))) {
    const journey = lauf;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'live-btn train-panel__track' + (live.isTracking(journey) ? ' is-on' : '');
    b.textContent = live.isTracking(journey) ? 'Verfolgung beenden' : 'Verfolgen';
    b.addEventListener('click', () => {
      const lief = live.isTracking(journey);
      live.start(journey);
      b.classList.toggle('is-on', !lief);
      b.textContent = lief ? 'Verfolgen' : 'Verfolgung beenden';
      // Das Live-Panel steht bei den Verbindungen.
      if (!lief) showTab('search');
    });
    panel.append(b);
  }

  // Meldungen kommen als { text, from, to } - `from`/`to` sind Haltindizes
  // des Zuglaufs. Hier stand vorher das Objekt selbst im textContent, und
  // im gelben Feld las man "[object Object]".
  //
  // Anders als in der Live-Ansicht wird hier nichts weggefiltert: das Panel
  // zeigt den ganzen Lauf, also gehören auch dessen Meldungen dazu. Wo eine
  // nur einen Abschnitt betrifft, steht der dabei - sonst sucht man den
  // defekten Aufzug am falschen Bahnhof.
  const gesehen = new Set();
  for (const m of t.messages || []) {
    const text = typeof m === 'string' ? m : m?.text;
    if (!text || gesehen.has(text)) continue;
    gesehen.add(text);

    const p = document.createElement('p');
    p.className = 'train-panel__msg';
    p.textContent = text;

    const bereich = messageScope(m, t.stops || []);
    if (bereich) {
      // Anklickbar: der Abschnitt steht über einer Halteliste, die
      // gescrollt werden muss. Ein Klick bringt den betroffenen Teil ins
      // Bild und hebt ihn kurz hervor - sonst zählt man Bahnhofsnamen ab.
      const wo = document.createElement('button');
      wo.type = 'button';
      wo.className = 'train-panel__msg-scope';
      wo.textContent = bereich.label;
      wo.title = 'Im Zuglauf zeigen';
      wo.addEventListener('click', () => flagStops(panel, bereich.von, bereich.bis));
      p.append(wo);
    }
    panel.append(p);
  }

  // PÜNKTLICHKEIT. Das Backend führt die Statistik ohnehin mit - jeder
  // Aufruf dieses Panels trägt selbst einen Messwert bei. Sie nur zu
  // sammeln und nie zu zeigen wäre schade, und hier steht sie am richtigen
  // Ort: man hat den Zug angetippt, um zu erfahren, woran man mit ihm ist.
  const hist = renderTrainHistory(t.history);
  if (hist) panel.append(hist);
  // Die letzten sieben Tage als Balken, wie bei delaybahn - umschaltbar
  // auf 30 Tage wie im Reiter "Pünktlichkeit" der Verbindung.
  // Ohne Woche nur bei Zügen, die das Archiv kennen kann - nicht bei
  // Bus und Tram.
  const woche = delayChart(t.history?.days);
  const bahn = /^(ICE|ICD|IC|EC|ECE|RJ|RJX|NJ|EN|TGV|FLX|WB|IRE|IR|RE|RB|S|D|EST)$/i.test(String(t.category || '').trim());
  const diagramm = punctualitySwitch(woche, null,
    String(t.category || '').trim(), String(t.trainNumber || '').trim(), woche || bahn ? loadPunctuality : null);
  if (diagramm) panel.append(diagramm);

  const list = document.createElement('ol');
  list.className = 'train-panel__stops';

  const fmt = (iso) => {
    if (!iso) return null;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null
      : d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
  };

  (t.stops || []).forEach((s, i) => {
    const li = document.createElement('li');
    li.className = 'train-panel__stop';
    // Der Index ist der, auf den sich from/to einer Meldung beziehen.
    li.dataset.index = String(i);
    if (s.cancelled) li.classList.add('is-cancelled');

    const time = document.createElement('span');
    time.className = 'train-panel__time';
    const plan = fmt(s.departure || s.arrival);
    const real = fmt(s.departureReal || s.arrivalReal);
    time.textContent = plan || '--:--';

    // Weicht die Ist-Zeit ab, beide zeigen: Plan durchgestrichen, Ist daneben.
    if (real && real !== plan) {
      time.classList.add('is-shifted');
      const rt = document.createElement('span');
      rt.className = 'train-panel__real';
      rt.textContent = real;
      li.append(time, rt);
    } else {
      li.append(time);
    }

    const name = document.createElement('span');
    name.className = 'train-panel__name';
    name.textContent = s.name;
    li.append(name);

    if (s.platform) {
      const pl = document.createElement('span');
      pl.className = 'train-panel__platform';
      pl.textContent = 'Gl. ' + gleisNr(s.platform);
      li.append(pl);
    }
    if (typeof s.delay === 'number' && s.delay > 0) {
      const d = document.createElement('span');
      d.className = 'train-panel__stop-delay';
      d.textContent = `+${s.delay}`;
      li.append(d);
    }
    list.append(li);
  });

  panel.append(list);
}

async function fetchLiveTrains() {
  // Bei offener Live-Karte immer, auch ohne Suche. Bei verborgener Karte nur
  // noch, wenn eine Fahrt verfolgt wird: dann braucht die Live-Verfolgung
  // die gemeldete Position des eigenen Zuges. Sonst würde für eine Karte
  // geladen, die niemand sieht.
  if (!state.liveTrains) return;
  if (currentTab !== 'map' && !live?.journey) return;

  if (liveAbort) liveAbort.abort();
  liveAbort = new AbortController();

  try {
    const res = await api.liveTrains(map.bounds(), state.liveProducts, { signal: liveAbort.signal });
    map.setLiveTrains(res.trains || []);
    const box = $('#live-note');
    if (box) box.textContent = liveNote(res);
    britishDelays(res.trains || [], liveAbort.signal);
  } catch (err) {
    if (err.name !== 'AbortError') map.setLiveTrains([]);
  }
}

/**
 * BRITISCHE ZÜGE FARBIG, OHNE ANTIPPEN. Die Positionen kommen von HAFAS,
 * das in Großbritannien keine Echtzeit hat - die Punkte standen grau da und
 * wurden erst grün, wenn man einen antippte (dann fragt der Zuglauf
 * National Rail). Jetzt fragt die Karte für die Züge im Ausschnitt selbst
 * nach, höchstens BRIT_MAX auf einmal und jeden Zug höchstens alle fünf
 * Minuten; die Verspätung am nächsten Halt färbt den Punkt (setTrainDelay).
 */
const BRIT_MAX = 12;
const britGefragt = new Map();
async function britishDelays(trains, signal) {
  const jetzt = Date.now();
  const inGb = (t) => t.lat > 49.8 && t.lat < 61 && t.lon > -8.7 && t.lon < 1.9;
  const offen = trains.filter((t) => t.jid && t.delay == null && inGb(t)
    && !(jetzt - (britGefragt.get(t.jid) || 0) < 300_000)).slice(0, BRIT_MAX);
  for (const t of offen) britGefragt.set(t.jid, jetzt);
  // Zu dritt nebeneinander - die Karte soll nicht auf zwölf Antworten warten.
  const reihe = [...offen];
  const arbeiter = async () => {
    while (reihe.length && !signal.aborted) {
      const t = reihe.shift();
      try {
        const res = await api.trainDetails(t.jid, { signal });
        // Wie beim Antippen (showTrainDetails): National Rail trägt die
        // Ist-Zeiten nach - HAFAS hat dort nur den Fahrplan.
        if (res?.train && !res.train.hasRealtime) await LiveTracker.addGreatBritain({}, res);
        if (!res?.train?.hasRealtime) continue;
        const d = nextStopDelay(res.train.stops);
        if (d != null) map?.setTrainDelay(t.jid, d);
      } catch { /* bleibt grau */ }
    }
  };
  await Promise.all([arbeiter(), arbeiter(), arbeiter()]);
}

/**
 * Die Zeile unter der Karte: was gerade im Ausschnitt fährt.
 *
 * Gezählt wird nur, was im Ausschnitt LIEGT - siehe handleLiveTrains. Mit
 * Filter heißt es "dieser Auswahl", damit "0 Züge" im Allgäu mit "nur ICE"
 * nicht nach einer Störung aussieht.
 */
function liveNote(res) {
  if (res.note) return res.note;
  const live = res.counts?.live ?? (res.trains || []).length;
  const plan = res.counts?.plan ?? 0;
  const auswahl = state.liveProducts.length > 0 ? ' dieser Auswahl' : '';
  const teile = [];
  if (live > 0) teile.push(`${live} ${live === 1 ? 'Zug' : 'Züge'}${auswahl} gerade im Ausschnitt`);
  if (plan > 0) teile.push(`${plan} U-Bahnen/Trams nach Fahrplan`);
  if (teile.length === 0) teile.push(`Gerade kein Zug${auswahl} im Ausschnitt`);
  if (res.planNote) teile.push(res.planNote);
  return teile.join(' · ');
}

/** Auswahl wechseln - egal ob per Klick auf Karte oder Liste. */
function select(index) {
  // Dieselbe noch einmal: nichts umzuschalten, aber der Ausschnitt soll
  // trotzdem zu ihr zurückfinden - man hat inzwischen vielleicht
  // weggeschoben.
  if (index === state.selectedIndex) {
    map.focusJourney(index);
    showRoutePreview(index);
    return;
  }
  state.selectedIndex = index;
  // Auswahl per Karte oder geteiltem Link kann hinter dem Ausklapppunkt
  // liegen - dann klappen wir so weit auf, dass die Karte sichtbar wird.
  if (index >= state.visible) {
    state.visible = Math.min(
      Math.ceil((index + 1) / PAGE_SIZE) * PAGE_SIZE,
      state.ranked.length
    );
    draw();
  } else {
    // NUR DIE AUSWAHL UMSCHALTEN. An der Karte einer Verbindung hängt von
    // der Auswahl nur die Hervorhebung - die ganze Liste dafür neu zu bauen,
    // kostete auf schwächeren Telefonen bei jedem Antippen spürbar Zeit.
    for (const c of $('#results-list').querySelectorAll('.journey[data-index]')) {
      c.classList.toggle('is-selected', Number(c.dataset.index) === index);
    }
    map.setData(state.ranked.slice(0, state.visible), state.selectedIndex, select);
    loadWalks(state.ranked[index]?.journey);
    loadLines(state.ranked[index]?.journey);
    drawTripTabs();
  }

  // Auf die gewählte Route zoomen. Der Ausschnitt über allen Treffern zeigt
  // sie als eine Linie unter vielen; gewählt hat man sie, um sie anzusehen.
  map.focusJourney(index);
  showRoutePreview(index);

  const card = $('#results-list').querySelector(`.journey[data-index="${index}"]`);
  if (card) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/**
 * Die Route der gewählten Verbindung gleich in ihrer Karte zeigen.
 *
 * Seit die große Karte im eigenen Tab liegt, schaltete ein Tipp auf eine
 * Verbindung nur die Hervorhebung dort um - zu sehen war davon nichts, bis
 * man den Tab wechselte. Jetzt klappt in der Verbindung eine kleine Karte
 * mit genau dieser Route auf. Es gibt nur eine: sie wandert mit der Auswahl.
 */
function showRoutePreview(index) {
  const entry = state.ranked[index];
  const card = $('#results-list')?.querySelector(`.journey[data-index="${index}"]`);
  if (!entry || !card) return;

  if (!routePreview) {
    // AUSKLAPPBAR, wie der Streckenverlauf darunter. Wer sie zuklappt, will
    // sie auch bei der nächsten Verbindung nicht offen sehen - der Zustand
    // gilt für alle und übersteht ein Neuladen.
    const huelle = document.createElement('details');
    huelle.className = 'journey__details journey__route';
    huelle.open = readPreviewOpen();
    huelle.append(Object.assign(document.createElement('summary'), { textContent: 'Route auf der Karte' }));
    // Ziehen und Tippen auf der Karte soll nicht die Verbindung neu wählen.
    huelle.addEventListener('click', (e) => e.stopPropagation());

    const box = document.createElement('div');
    box.className = 'map journey__map';
    const gross = document.createElement('button');
    gross.type = 'button';
    gross.className = 'journey__map-open';
    gross.textContent = 'Auf der großen Karte zeigen ›';
    gross.addEventListener('click', () => showLiveMap());
    huelle.append(box, gross);

    routePreview = new RouteMap(box);
    routePreview.huelle = huelle;
    huelle.addEventListener('toggle', () => {
      writePreviewOpen(huelle.open);
      // Zugeklappt ist die Karte null Pixel breit - erst offen passt der
      // Ausschnitt.
      if (huelle.open && previewJourney) {
        routePreview.fit();
        routePreview.render();
      }
    });
  }

  const huelle = routePreview.huelle;
  const neu = previewJourney !== entry.journey || !card.contains(huelle);
  if (!card.contains(huelle)) {
    const vor = card.querySelector(':scope > .card-actions, :scope > .journey__details');
    card.insertBefore(huelle, vor);
  }
  previewJourney = entry.journey;
  // Erst im Dokument messen - außerhalb ist die Karte null Pixel groß.
  routePreview.setData([entry], 0, null);
  if (neu && huelle.open) {
    routePreview.fit();
    routePreview.render();
  }
  addRouteStubs();
}

function hideRoutePreview() {
  previewJourney = null;
  routePreview?.huelle.remove();
  addRouteStubs();
}

/**
 * "ROUTE AUF DER KARTE" AN JEDER VERBINDUNG, nicht erst an der gewählten.
 *
 * Die Karte selbst gibt es nur einmal (sie wandert mit der Auswahl). Die
 * übrigen Verbindungen bekamen deshalb gar keinen Eintrag - dass es die
 * Karte gibt, sah man erst nach dem Antippen einer Verbindung. Jetzt steht
 * an jeder ein zugeklappter Eintrag; ein Tipp wählt die Verbindung und
 * klappt ihre Karte auf.
 */
function addRouteStubs() {
  const liste = $('#results-list');
  if (!liste) return;
  for (const card of liste.querySelectorAll('.journey[data-index]')) {
    const echt = routePreview?.huelle && card.contains(routePreview.huelle);
    const stub = card.querySelector(':scope > .journey__route--stub');
    if (echt) {
      stub?.remove();
      continue;
    }
    if (stub) continue;
    const d = document.createElement('details');
    d.className = 'journey__details journey__route journey__route--stub';
    d.append(Object.assign(document.createElement('summary'), { textContent: 'Route auf der Karte' }));
    d.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      writePreviewOpen(true);
      if (routePreview?.huelle) routePreview.huelle.open = true;
      select(Number(card.dataset.index));
    });
    const vor = card.querySelector(':scope > .card-actions, :scope > .journey__details');
    card.insertBefore(d, vor);
  }
}

const PREVIEW_OPEN_KEY = 'train-maxxing:route-preview';

/** Ist die Routenkarte aufgeklappt? Ohne gespeicherte Wahl: ja. */
function readPreviewOpen() {
  try { return localStorage.getItem(PREVIEW_OPEN_KEY) !== 'closed'; } catch { return true; }
}

function writePreviewOpen(open) {
  try { localStorage.setItem(PREVIEW_OPEN_KEY, open ? 'open' : 'closed'); } catch { /* dann nur bis zum Neuladen */ }
}

// ======================================================================
// Lieblingsstrecken
// ======================================================================

/**
 * Ein Regler je Korridor, nach Land gruppiert.
 *
 * Bewusst dieselbe Bedienung wie bei den Lieblingszügen: -5 meiden bis +5
 * bevorzugen. Die Bewertung entscheidet, in welcher Reihenfolge die
 * Routenvarianten in der Ergebnisliste stehen.
 */
function setupRoutes() {
  const box = $('#routes');
  if (!box) return;

  const names = { de: 'Deutschland', ch: 'Schweiz', at: 'Österreich' };
  const byCountry = new Map();
  for (const r of ROUTES) {
    if (!byCountry.has(r.country)) byCountry.set(r.country, []);
    byCountry.get(r.country).push(r);
  }

  const sliders = new Map();
  box.replaceChildren();

  for (const [country, routes] of byCountry) {
    const group = document.createElement('fieldset');
    group.className = 'model-group';
    const legend = document.createElement('legend');
    legend.textContent = names[country] || country.toUpperCase();
    group.append(legend);

    for (const r of routes) {
      const row = document.createElement('div');
      row.className = 'model';

      const head = document.createElement('div');
      head.className = 'model__head';

      const name = document.createElement('span');
      name.className = 'model__name';
      name.textContent = r.label;
      head.append(name);

      const speed = document.createElement('span');
      speed.className = 'model__series';
      speed.textContent = `${r.speed} km/h`;
      head.append(speed);
      row.append(head);

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '-5';
      slider.max = '5';
      slider.step = '1';
      slider.value = String(state.routePrefs[r.id] ?? 0);
      slider.id = 'route-' + r.id;
      slider.setAttribute('aria-label', `Bewertung ${r.label}`);

      const out = document.createElement('output');
      out.className = 'model__value';
      const show = (v) => {
        const n = Number(v);
        out.textContent = n === 0 ? 'neutral' : (n > 0 ? `+${n} bevorzugen` : `${n} meiden`);
        out.dataset.sign = n === 0 ? 'zero' : (n > 0 ? 'plus' : 'minus');
      };
      show(slider.value);

      slider.addEventListener('input', (e) => {
        const v = Number(e.target.value);
        show(v);
        if (v === 0) delete state.routePrefs[r.id];
        else state.routePrefs[r.id] = v;
        rerankSoon();
      });

      sliders.set(r.id, { slider, show });

      const ctl = document.createElement('div');
      ctl.className = 'model__ctl';
      ctl.append(slider, out);
      row.append(ctl);

      if (r.note) {
        const note = document.createElement('p');
        note.className = 'model__note';
        note.textContent = r.note;
        row.append(note);
      }
      group.append(row);
    }
    box.append(group);
  }

  // Alle Regler auf einmal setzen, ohne für jeden ein rerank auszulösen.
  const applyAll = (prefs) => {
    state.routePrefs = { ...prefs };
    for (const [id, { slider, show }] of sliders) {
      const v = prefs[id] ?? 0;
      slider.value = String(v);
      show(v);
    }
    saveSettings();
    if (state.lastPayload) rerank();
  };

  $('#routes-speed')?.addEventListener('click', () => applyAll(ratingsBySpeed()));
  $('#routes-reset')?.addEventListener('click', () => applyAll({}));

  const weight = $('#speed-weight');
  const weightOut = $('#speed-weight-out');
  const showWeight = (v) => {
    weightOut.textContent = Number(v) === 0 ? 'aus' : `Gewicht ${v} von 5`;
  };
  if (weight) {
    weight.value = String(state.speedWeight ?? 0);
    showWeight(weight.value);
    weight.addEventListener('input', (e) => {
      state.speedWeight = Number(e.target.value);
      showWeight(state.speedWeight);
      rerankSoon();
    });
  }
}

// ======================================================================
// Lieblingszüge (Fahrzeugmodelle)
// ======================================================================

function setupModels() {
  const box = $('#models');
  box.replaceChildren();

  // Nach Gattung gruppieren, damit die Liste lesbar bleibt.
  const groups = new Map();
  for (const m of TRAIN_MODELS) {
    const key = m.categories[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }

  for (const [category, models] of groups) {
    const group = document.createElement('fieldset');
    group.className = 'model-group';
    const legend = document.createElement('legend');
    legend.textContent = category;
    group.append(legend);

    for (const m of models) {
      const row = document.createElement('div');
      row.className = 'model';

      const head = document.createElement('div');
      head.className = 'model__head';

      const name = document.createElement('span');
      name.className = 'model__name';
      name.textContent = m.label;
      head.append(name);

      if (m.series.length) {
        const br = document.createElement('span');
        br.className = 'model__series';
        br.textContent = 'BR ' + m.series.join('/');
        head.append(br);
      }
      if (m.sole) {
        const tag = document.createElement('span');
        tag.className = 'model__tag';
        tag.textContent = 'immer erkennbar';
        head.append(tag);
      }
      row.append(head);

      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '-5';
      slider.max = '5';
      slider.step = '1';
      slider.value = String(state.modelPrefs[m.id] ?? 0);
      slider.id = 'model-' + m.id;
      slider.setAttribute('aria-label', `Bewertung ${m.label}`);

      const out = document.createElement('output');
      out.className = 'model__value';
      const show = (v) => {
        const n = Number(v);
        out.textContent = n === 0 ? 'neutral' : (n > 0 ? `+${n} bevorzugen` : `${n} meiden`);
        out.dataset.sign = n === 0 ? 'zero' : (n > 0 ? 'plus' : 'minus');
      };
      show(slider.value);

      slider.addEventListener('input', (e) => {
        const v = Number(e.target.value);
        show(v);
        if (v === 0) delete state.modelPrefs[m.id];
        else state.modelPrefs[m.id] = v;
        rerankSoon();
        prefsChanged();
      });

      const ctl = document.createElement('div');
      ctl.className = 'model__ctl';
      ctl.append(slider, out);
      row.append(ctl);

      if (m.note) {
        const note = document.createElement('p');
        note.className = 'model__note';
        note.textContent = m.note;
        row.append(note);
      }

      group.append(row);
    }
    box.append(group);
  }

  $('#models-reset').addEventListener('click', () => {
    state.modelPrefs = {};
    for (const m of TRAIN_MODELS) {
      const s = document.querySelector('#model-' + m.id);
      if (s) {
        s.value = '0';
        s.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    saveSettings();
  });
}

// ======================================================================
// Hilfsfunktionen
// ======================================================================

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ======================================================================
// Teilen: Suche in der Adresszeile ablegen und wieder einlesen
// ======================================================================

/**
 * Schreibt die aktuelle Suche in die URL. Damit lässt sich eine Verbindung
 * verschicken oder als Lesezeichen ablegen — ohne Server und ohne Konto.
 */
function updateShareUrl() {
  if (!state.from || !state.to) return;

  // DER EIGENE STANDORT NUR GROB: die Adresse wandert in Verlauf, Lesezeichen
  // und geteilte Links. Auf drei Nachkommastellen (gut 100 m) findet der
  // Fahrplan dieselbe Haltestelle, die Hausnummer verrät es nicht mehr.
  // Und unter anderem Namen: wer den Link öffnet, steht nicht am selben Ort.
  const fuerAdresse = (l) => (l.private
    ? { ...hereLocation(+l.lat.toFixed(3), +l.lon.toFixed(3), 'Startpunkt (ungefähr)'), here: false } : l);
  const von = fuerAdresse(state.from);
  const nach = fuerAdresse(state.to);

  const p = new URLSearchParams();
  p.set('von', von.id);
  p.set('vonName', von.name);
  p.set('nach', nach.id);
  p.set('nachName', nach.name);
  p.set('datum', state.date);
  p.set('zeit', state.time);
  if (state.arrival) p.set('an', '1');
  if (state.travelClass === 1) p.set('klasse', '1');
  if (state.discounts.length) p.set('abos', state.discounts.join(','));
  if (state.products.length) p.set('vm', state.products.join(','));
  if (state.mode === 'nerd') p.set('modus', 'nerd');
  if (state.via) { p.set('via', state.via.id); p.set('viaName', state.via.name); }
  if (state.via2) { p.set('via2', state.via2.id); p.set('via2Name', state.via2.name); }
  // Der offene Zuglauf. HAFAS baut die jid pro Antwort neu auf, sie taugt
  // also nicht als dauerhafte Kennung eines Zuges - für den Reisetag hält
  // sie aber, und länger will man so einen Link ohnehin nicht verschicken.
  if (state.trainJid) p.set('zug', state.trainJid);
  // Koordinaten, damit auch eine geteilte Stadtfahrt als solche erkannt wird.
  const koord = (l) => (Number.isFinite(l?.lat) && Number.isFinite(l?.lon)
    ? `${l.lat.toFixed(5)},${l.lon.toFixed(5)}` : null);
  if (koord(von)) p.set('vonKoord', koord(von));
  if (koord(nach)) p.set('nachKoord', koord(nach));

  history.replaceState(null, '', '?' + p.toString() + location.hash);
}

/**
 * Liest eine geteilte Suche aus der URL. Gibt true zurück, wenn Start und
 * Ziel gesetzt wurden — dann kann direkt gesucht werden.
 */
function applyShareUrl() {
  const p = new URLSearchParams(location.search);
  if (!p.get('von') || !p.get('nach')) return false;

  const koord = (v) => {
    const [lat, lon] = String(v || '').split(',').map(Number);
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : {};
  };
  state.from = { id: p.get('von'), name: p.get('vonName') || p.get('von'), ...koord(p.get('vonKoord')) };
  state.to   = { id: p.get('nach'), name: p.get('nachName') || p.get('nach'), ...koord(p.get('nachKoord')) };
  if (p.get('via')) state.via = { id: p.get('via'), name: p.get('viaName') || p.get('via') };
  if (p.get('via2')) state.via2 = { id: p.get('via2'), name: p.get('via2Name') || p.get('via2') };

  if (p.get('datum')) state.date = p.get('datum');
  if (p.get('zeit')) state.time = p.get('zeit');
  state.arrival = p.get('an') === '1';
  state.travelClass = p.get('klasse') === '1' ? 1 : 2;
  if (p.get('abos')) state.discounts = p.get('abos').split(',').filter(Boolean);
  if (p.get('vm')) state.products = p.get('vm').split(',').filter(Boolean);
  if (p.get('modus') === 'nerd') state.mode = 'nerd';
  if (p.get('zug')) state.trainJid = p.get('zug');

  return true;
}

function setupShare() {
  const btn = $('#share');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    updateShareUrl();
    // In der App zeigt der Link auf die Website, nicht auf "localhost".
    const url = IN_APP ? siteUrl(location.search + location.hash) : location.href;
    const label = btn.textContent;
    try {
      // Auf dem Telefon das native Teilen-Menü, sonst Zwischenablage.
      if (navigator.share) {
        await navigator.share({ title: 'Zugverbindung', url });
        return;
      }
      await navigator.clipboard.writeText(url);
      btn.textContent = 'Link kopiert';
    } catch {
      // Zwischenablage kann gesperrt sein — dann bleibt die URL sichtbar.
      btn.textContent = 'Link steht in der Adresszeile';
    }
    setTimeout(() => { btn.textContent = label; }, 2500);
  });
}

/** Aktuelle Uhrzeit als HH:MM. */
function nowHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

