/**
 * Auswahl einer Verbindung und die kleine Routenkarte darin.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { RouteMap } from '../map.js';
import { formatTime } from '../scoring.js';
import { gleisWort } from '../render/platform.js';
import { $, PAGE_SIZE, map, state } from './state.js';
import { draw, loadLines, loadWalks } from './search.js';
import { drawTripTabs } from './controls.js';
import { showLiveMap } from './livemap.js';

/** Die kleine Karte in der gewählten Verbindung, siehe showRoutePreview(). */
export let routePreview = null;
/** Für welche Verbindung sie gerade steht - überlebt das Neuzeichnen der Liste. */
export let previewJourney = null;

/** Auswahl wechseln - egal ob per Klick auf Karte oder Liste. */
export function select(index) {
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
export function showRoutePreview(index) {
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
    gross.addEventListener('click', () => {
      // Auf der großen Karte oben links dasselbe kleine Fenster wie neben
      // der Desktop-Liste: Zeiten, Züge, Halte, Knöpfe (v2.0).
      const i = state.ranked.findIndex((e) => e.journey === previewJourney);
      const k = $('#results-list')?.querySelector(`.journey[data-index="${i}"]`);
      const gk = document.getElementById('map');
      if (i >= 0 && k && gk) sidePanel(gk, state.ranked[i], k, { gross: true });
      showLiveMap();
    });
    huelle.append(box, gross);

    routePreview = new RouteMap(box);
    routePreview.huelle = huelle;
    // Ändert sich die Größe (Fenster, Spalte daneben, Aufklappen), neu
    // zeichnen - sonst blieb ein Streifen ohne Kacheln schwarz.
    if (typeof ResizeObserver === 'function') {
      let w = 0;
      let h = 0;
      new ResizeObserver(([e]) => {
        const { width, height } = e.contentRect;
        if (Math.abs(width - w) < 1 && Math.abs(height - h) < 1) return;
        w = width;
        h = height;
        if (width > 0 && height > 0) routePreview.render();
      }).observe(box);
    }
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
  // DESKTOP (v2.0): Liste links, Karte rechts. Die eine Routenkarte wandert
  // dann nicht in die gewählte Verbindung, sondern in die Spalte daneben.
  const seite = sideMapSlot();
  const ziel = seite || card;
  const neu = previewJourney !== entry.journey || huelle.parentElement !== (seite || card);
  if (seite) {
    if (huelle.parentElement !== seite) seite.append(huelle);
    huelle.open = true;
  } else if (!card.contains(huelle)) {
    const vor = card.querySelector(':scope > .card-actions, :scope > .journey__details');
    card.insertBefore(huelle, vor);
  }
  previewJourney = entry.journey;
  routePreview.nurGewaehlte = Boolean(seite);
  // Erst im Dokument messen - außerhalb ist die Karte null Pixel groß.
  if (seite) {
    // Desktop: alle sichtbaren Treffer blass, die gewählte kräftig - und ein
    // Tipp auf eine andere Linie wählt sie (wie auf der großen Karte).
    routePreview.setData(state.ranked.slice(0, state.visible), index, select);
    sidePanel(seite, entry, card);
  } else {
    routePreview.setData([entry], 0, null);
    // Vorher am breiten Fenster: Reisefenster und Legende gehören nur zur
    // Karte neben der Liste - sonst lägen sie jetzt über dem Suchformular.
    document.querySelector('#side-map > .side-map__panel')?.remove();
    huelle.querySelector('.side-map__legend')?.remove();
  }
  // Steht das Fenster schon auf der großen Karte, zeigt es die neue Wahl.
  const gk = document.getElementById('map');
  if (gk?.querySelector(':scope > .side-map__panel')) sidePanel(gk, entry, card, { gross: true });
  if (neu && huelle.open && ziel.isConnected) {
    routePreview.fit();
    routePreview.render();
  }
  addRouteStubs();
}

/**
 * Über der Desktop-Karte: die gewählte Verbindung kurz (Zeiten, Preis, Züge,
 * Halte mit Umstiegen) und eine Legende. Zuklappbar; der Zustand bleibt.
 */
let sideOffen = true;
function sidePanel(seite, entry, card, { gross = false } = {}) {
  seite.querySelector(':scope > .side-map__panel')?.remove();
  seite.querySelector('.side-map__legend')?.remove();
  const j = entry.journey;
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text != null ? { textContent: text } : {});
  const box = el('details', 'side-map__panel');
  box.open = sideOffen;
  box.addEventListener('toggle', () => { sideOffen = box.open; });
  const sum = el('summary', 'side-map__head');
  const zeit = (plan, real) => {
    const s = el('span', 'side-map__time');
    if (real && formatTime(real) !== formatTime(plan)) {
      // Wie in der Verbindung: oben, was gilt, darunter klein der Fahrplan.
      s.append(el('b', Date.parse(real) < Date.parse(plan) ? 'is-early' : 'is-late', formatTime(real)), el('s', null, formatTime(plan)));
    } else s.append(el('b', null, formatTime(plan)));
    return s;
  };
  sum.append(zeit(j.departure, j.departureReal), el('span', 'side-map__arrow', '→'), zeit(j.arrival, j.arrivalReal));
  sum.append(el('span', 'side-map__price', card.querySelector('.journey__price')?.textContent || ''));
  box.append(sum);
  const chain = card.querySelector('.chain')?.cloneNode(true);
  if (chain) box.append(chain);
  const halte = el('ol', 'side-map__stops');
  const zuege = (j.legs || []).filter((l) => l.mode === 'train');
  zuege.forEach((l, i) => {
    const ab = el('li', 'side-map__stop' + (i === 0 ? ' is-first' : ''));
    ab.append(zeit(l.departure, l.departureReal), el('span', 'side-map__name', l.from?.name || ''));
    if (l.from?.platform) ab.append(el('span', 'side-map__gl', `${gleisWort(l)} ${l.from.platformReal || l.from.platform}`));
    // Zwischen zwei Zügen eine Zeile Umstieg statt zweier gleicher Halte
    if (i > 0 && l.transferMin != null) {
      ab.append(el('span', 'side-map__xfer', `${l.transferMin} min Umstieg`));
    }
    halte.append(ab);
    if (i === zuege.length - 1) {
      const an = el('li', 'side-map__stop is-last');
      an.append(zeit(l.arrival, l.arrivalReal), el('span', 'side-map__name', l.to?.name || ''));
      if (l.to?.platform) an.append(el('span', 'side-map__gl', `${gleisWort(l)} ${l.to.platformReal || l.to.platform}`));
      halte.append(an);
    }
  });
  box.append(halte);
  const knoepfe = el('div', 'side-map__actions');
  const live = el('button', 'btn btn--primary', 'Live verfolgen');
  live.type = 'button';
  live.addEventListener('click', () => [...card.querySelectorAll('.card-actions button')].find((b) => /verfolg/i.test(b.textContent))?.click());
  const details = el('button', 'live-btn', 'Details');
  details.type = 'button';
  details.addEventListener('click', () => {
    // Von der großen Karte erst zurück zu den Verbindungen.
    if (gross) document.getElementById('tab-search')?.click();
    const d = [...card.querySelectorAll('details.journey__details')].find((x) => !x.classList.contains('journey__route'));
    if (d && !d.open) d.querySelector('summary')?.click();
    card.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
  const stern = el('button', 'live-btn side-map__star', '☆');
  stern.type = 'button';
  // Der Stern zeigt, was der Merken-Knopf der Verbindung zeigt, und folgt
  // ihm - egal, wo gemerkt wird (vorher blieb er leer).
  const merk = card.querySelector('.save-btn');
  const spiegeln = () => {
    const an = merk?.getAttribute('aria-pressed') === 'true';
    stern.textContent = an ? '★' : '☆';
    stern.classList.toggle('is-on', an);
    stern.setAttribute('aria-pressed', String(an));
    stern.title = an ? 'Gemerkt – aus „Reisen“ entfernen' : 'Unter „Reisen“ merken';
  };
  spiegeln();
  if (merk) new MutationObserver(spiegeln).observe(merk, { attributes: true, attributeFilter: ['aria-pressed'] });
  stern.addEventListener('click', () => { merk?.click(); spiegeln(); });
  knoepfe.append(live, details, stern);
  box.append(knoepfe);
  if (gross) {
    // Auf der großen Karte lässt es sich ganz wegklicken.
    const zu = el('button', 'live-btn side-map__close', '×');
    zu.type = 'button';
    zu.title = 'Fenster schließen';
    zu.setAttribute('aria-label', 'Fenster schließen');
    zu.addEventListener('click', () => box.remove());
    knoepfe.append(zu);
    box.classList.add('side-map__panel--gross');
    box.open = true;
    seite.append(box);
    return;
  }
  const legende = el('div', 'side-map__legend');
  legende.append(el('span', 'is-mine', 'gewählte Verbindung'), el('span', 'is-other', 'weitere Treffer'));
  // Die Legende gehört IN die Karte, nicht an den Rand der Spalte - dort
  // ragte sie über die Karte hinaus (unter ihr steht noch der Knopf).
  seite.append(box);
  (seite.querySelector('.journey__map') || seite).append(legende);
}

/** Die Kartenspalte neben der Liste, wenn das Fenster breit genug ist. */
const BREIT = typeof matchMedia === 'function' ? matchMedia('(min-width: 1180px)') : null;
function sideMapSlot() {
  return BREIT?.matches ? document.getElementById('side-map') : null;
}
// Wird das Fenster schmaler oder breiter, wandert die Karte mit.
BREIT?.addEventListener?.('change', () => {
  const i = state.ranked.findIndex((e) => e.journey === previewJourney);
  if (i >= 0) showRoutePreview(i);
  // Erst breit gezogen, nachdem die Liste schon stand - oder die Liste wurde
  // nach den Preisen neu gebaut und die gezeigte Verbindung ist darin ein
  // neues Objekt: dann gilt die gewählte.
  else if ((BREIT.matches || previewJourney) && state.ranked.length) showRoutePreview(Math.min(state.selectedIndex, state.ranked.length - 1));
});

export function hideRoutePreview() {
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
export function addRouteStubs() {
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
      // Erst zu, dann im nächsten Bild auf: so gleitet die Karte auf wie
      // jeder andere Ausklapper, statt sofort dazustehen.
      const h = routePreview?.huelle;
      if (h) h.open = false;
      select(Number(card.dataset.index));
      if (h) requestAnimationFrame(() => requestAnimationFrame(() => {
        h.classList.add('is-opening');
        h.open = true;
        setTimeout(() => h.classList.remove('is-opening'), 900);
      }));
    });
    const vor = card.querySelector(':scope > .card-actions, :scope > .journey__details');
    card.insertBefore(d, vor);
  }
}

export const PREVIEW_OPEN_KEY = 'train-maxxing:route-preview';

/** Ist die Routenkarte aufgeklappt? Ohne gespeicherte Wahl: ja. */
export function readPreviewOpen() {
  try { return localStorage.getItem(PREVIEW_OPEN_KEY) !== 'closed'; } catch { return true; }
}

export function writePreviewOpen(open) {
  try { localStorage.setItem(PREVIEW_OPEN_KEY, open ? 'open' : 'closed'); } catch { /* dann nur bis zum Neuladen */ }
}
