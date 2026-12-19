/**
 * Bedienelemente rund um die Liste: Modus, Sortierung, Hin- und Rückfahrt, Design, Lieblingsstrecken und Lieblingszüge.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { renderTripPair } from '../render.js';
import { setMapTheme } from '../map.js';
import { TRAIN_MODELS } from '../data/trains.js';
import { ROUTES, ratingsBySpeed } from '../data/routes.js';
import { LiveTracker } from '../live.js';
import { trips } from '../trips.js';
import { commutes } from '../commutes.js';
import { sync } from '../sync.js';
import { $, THEME_KEY, live, map, state } from './state.js';
import { draw, loadLines, rerank, rerankSoon } from './search.js';
import { routePreview } from './selection.js';
import { showTab } from './tabs.js';
import { prefsChanged, saveOutbound, saveSettings } from './persistence.js';
import { saveTrip } from './form.js';
import { canRun, loadBritishFare, loadOffers, loadPlatforms, loadPunctuality, loadRun, loadSequence, loadSwissFare, loadWeather } from './fallback.js';
import { scheduleLiveTrains, showLiveMap } from './livemap.js';

// ======================================================================
// Modus
// ======================================================================

/**
 * Die Karte rechnet in Pixeln ihres Containers. Ändert sich dessen Größe -
 * Fenster skaliert, Telefon gedreht - muss sie neu gezeichnet werden.
 */
export function setupResize() {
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

export function setupLiveToggle() {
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
export function setupLiveFilter(products) {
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

export function setupMode() {
  for (const btn of document.querySelectorAll('.mode-btn[data-mode]')) {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      applyMode();
      saveSettings();
      if (state.lastPayload) rerank();
    });
  }
}

export function applyMode() {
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

export function setupSort() {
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
export function applySort() {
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
export function setupNightValue() {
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

export function setupTripTabs() {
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
export function drawTripTabs() {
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
export function showSortBar(show) {
  const bar = $('#results-bar');
  if (bar) bar.hidden = !show;
  updateCommuteButton();
}

/**
 * "Pendelstrecke" zeigt, ob die gesuchte Strecke schon eine ist. Mit dem
 * eigenen Standort als Start ergibt sie keinen Sinn - der wandert mit.
 */
export function updateCommuteButton() {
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
export let nerdControlsBuilt = false;

export function buildNerdControls() {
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
export function setupTheme() {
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
export function applyTheme(theme, { persist }) {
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
// Lieblingsstrecken
// ======================================================================

/**
 * Ein Regler je Korridor, nach Land gruppiert.
 *
 * Bewusst dieselbe Bedienung wie bei den Lieblingszügen: -5 meiden bis +5
 * bevorzugen. Die Bewertung entscheidet, in welcher Reihenfolge die
 * Routenvarianten in der Ergebnisliste stehen.
 */
export function setupRoutes() {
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

export function setupModels() {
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
