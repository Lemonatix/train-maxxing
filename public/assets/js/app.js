/**
 * Hauptlogik: Formular, Zustand, Modusumschaltung, Ergebnisse.
 *
 * Einstellungen (Abos, Modus, Gewichtungen, eigene Zugregeln) liegen im
 * localStorage. Es werden keine Daten an Dritte gesendet - alle Abfragen
 * laufen über dein eigenes PHP-Backend.
 */

import { RouteMap, TRACKED_JID } from './map.js';
import { initMvgTicker } from './mvgTicker.js';
import { checkForUpdate, confirmStart } from './update.js';
import { initWorks } from './works.js';
import { LiveTracker } from './live.js';
import { setupInfoButton } from './info.js';
import { settings } from './settings.js';
import { trips, tripKey } from './trips.js';
import { sync } from './sync.js';
import { IN_APP } from './site.js';
import { $, live, map, setLive, setMap, state } from './app/state.js';
import { applyStateToForm, draw, runSearch, setupForm } from './app/search.js';
import { select } from './app/selection.js';
import { currentTab, setupTabs, showTab, tripsView } from './app/tabs.js';
import { adoptPrefs, loadOutbound, loadSettings, openSharedFahrt, prefsListeners, prefsSnapshot, restoreTracked, saveTracked } from './app/persistence.js';
import { setupLiveToggle, setupMode, setupNightValue, setupResize, setupSort, setupTheme, setupTripTabs } from './app/controls.js';
import { dbLinkId, formSummary, loadCatalogue, loadFxRates, openDbLink, prefillLocation, saveTrackedTrip, setupDbLinkPaste, setupStationInputs } from './app/form.js';
import { scheduleLiveTrains, showLiveMap } from './app/livemap.js';
import { setupTrainSearch, showTrainDetails } from './app/trainpanel.js';
import { applyShareUrl, setupShare } from './app/share.js';
import { setupBegleiter } from './extras/begleiter.js';
import { setupAbholen } from './extras/abholen.js';
import { setupReichweite } from './extras/reichweite.js';
import { setupZeitraffer } from './extras/zeitraffer.js';
import { logbuch } from './extras/logbuch.js';
import { geldZurueck } from './extras/geldzurueck.js';
import { tracked } from './tracked.js';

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
  setMap(new RouteMap($('#map')));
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

  setLive(new LiveTracker($('#live-panel'), map));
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
  // Der Stern im Live-Fenster. Er folgt auch, wenn die Reise in der Liste
  // darunter entfernt wird.
  live.saver = { has: (journey) => trips.has(journey), toggle: saveTrackedTrip };
  trips.onChange(() => live.zeigeStern?.());
  let fremd = false;
  live.onJourneyChange = (journey, opts) => {
    // Eine geteilte Fahrt zu schließen beendet nicht die eigene.
    if (journey || !fremd) saveTracked(journey, opts);
    fremd = Boolean(journey?.shared);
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
  // Zusammenfassung neben „Reiseprofil“ und „Optionen“ aktuell halten.
  $('#search-form')?.addEventListener('change', () => setTimeout(formSummary, 0));
  formSummary();
  setupResize();
  setupShare();
  // v2.0: Begleiter am Rand, Abholmodus, "Wie weit komme ich?", Zeitraffer.
  setupBegleiter();
  setupAbholen();
  setupReichweite();
  setupZeitraffer();
  // Für den Rückblick: gemerkte Reisen von früher und jede angekommene Fahrt.
  logbuch.sammle();
  geldZurueck.sammle();
  setInterval(() => { if (live.journey && live.arrivedAt() != null) { logbuch.note(live.journey); geldZurueck.noteLive(live); } }, 20_000);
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
  // Die verfolgte Fahrt vom anderen Gerät. Wer gerade eine geteilte Fahrt
  // ansieht, behält sie; die eigene ist gespeichert und kommt danach.
  const zuschauen = () => live.journey?.shared || (!live.journey && new URLSearchParams(location.search).has('live'));
  tracked.useTracker({
    start: (j) => { if (!zuschauen() && !(live.journey && tripKey(live.journey) === tripKey(j))) live.start(j, { still: true }); },
    stop: () => { if (live.journey && !live.journey.shared) live.stop(); },
  });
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

  // Bis hierher ohne Fehler: die Oberfläche läuft. Erst jetzt dem Updater
  // Bescheid geben - wirft der Start vorher, nimmt er die vorige Oberfläche.
  confirmStart();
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
