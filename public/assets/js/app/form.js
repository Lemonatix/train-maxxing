/**
 * Das Suchformular: Stationssuche, geteilte DB-Links, eigener Standort, Reisen merken, Abo-Katalog und Verkehrsmittel.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { api } from '../api.js';
import { setFxRates } from '../scoring.js';
import { geoErrorText } from '../map.js';
import { setupAutocomplete, renderFavoriteChips } from '../autocomplete.js';
import { places } from '../favorites.js';
import { trips, tripKey } from '../trips.js';
import { ladeUmstiegstage } from '../umstiegstage.js';
import { $, state } from './state.js';
import { applyStateToForm, draw, runSearch } from './search.js';
import { showTab } from './tabs.js';
import { prefsChanged, saveSettings } from './persistence.js';
import { setupLiveFilter } from './controls.js';

// ======================================================================
// Stationssuche mit Autocomplete
// ======================================================================

export function setupStationInputs() {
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
      if (sternOrt(field)) places.toggle(state[field]);
      else $(`#${field}`).focus(); // zeigt Favoriten und zuletzt benutzte Orte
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
    // Jeder Klick dreht den Pfeil einmal (v2.0) - auch am Handy und auch
    // beim zweiten Klick: jedes animate() beginnt von vorn.
    const pfeil = $('#swap svg');
    if (pfeil?.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      pfeil.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(180deg)' }],
        { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    }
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
export function dbLinkId(text) {
  const m = String(text || '').match(/(?:vbid=)?\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
  return m && (/vbid=/i.test(text) || /^\s*[0-9a-f-]{36}\s*$/i.test(text)) ? m[1].toLowerCase() : null;
}

/**
 * Eine in der DB-App geteilte Verbindung öffnen: Start, Ziel und Abfahrt
 * übernehmen und suchen - die Verbindung steht dann oben, mit allen
 * Preisen und der Pünktlichkeit hier. Wie in BetterBahn.
 */
export async function openDbLink(vbid) {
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
export function setupDbLinkPaste() {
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
export function hereLocation(lat, lon, name = 'Mein Standort') {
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
export function currentPosition() {
  const frage = (genau) => new Promise((ok, fehler) => navigator.geolocation.getCurrentPosition(ok, fehler, {
    enableHighAccuracy: genau, timeout: genau ? 8000 : 15000, maximumAge: genau ? 30_000 : 300_000,
  }));
  return frage(true).catch((err) => (err?.code === 1 ? Promise.reject(err) : frage(false)));
}

export async function useMyLocation({ suchen = true, leise = false } = {}) {
  const btn = $('#from-here');
  const status = $('#status');
  const melde = (text, cls = 'status') => { status.className = cls; status.textContent = text; };
  if (!('geolocation' in navigator) || !window.isSecureContext) {
    melde('Der Standort geht nur über HTTPS und in einem Browser mit Standortfreigabe.', 'status status--error');
    return;
  }
  const label = [...btn.childNodes];
  btn.disabled = true;
  btn.replaceChildren(label[0], ' suche …');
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
    btn.replaceChildren(...label);
  }
}

/**
 * "Von" beim Start mit dem Standort füllen - aber nur, wenn das Feld leer ist
 * UND die Erlaubnis schon besteht. Dann fragt der Browser nicht, und niemand
 * bekommt beim Öffnen der Seite ungefragt eine Standortabfrage vorgesetzt.
 * Gesucht wird nicht: das Ziel von gestern steht womöglich noch im Feld.
 */
export async function prefillLocation() {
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
export function saveTrip(journey) {
  // "Mein Standort" sagt in einer Woche nichts mehr. Benannt wird er nach der
  // ersten Haltestelle; die Koordinaten bleiben, damit "Neu suchen" wieder
  // von dort aus rechnet.
  const benennen = (loc, leg) => (loc?.here
    ? { ...loc, here: false, name: `Standort bei ${leg?.from?.name || leg?.to?.name || '?'}` } : loc);
  const zuege = (journey.legs || []).filter((l) => l.mode !== 'walk');
  const gemerkt = trips.toggle(journey, {
    from: benennen(state.from, zuege[0]),
    to: benennen(state.to, zuege[zuege.length - 1] && { from: zuege[zuege.length - 1].to }),
    travelClass: state.travelClass,
    discounts: state.discounts,
  });
  // Damit "hätte an 13 von 14 Tagen gereicht" auch unterwegs ohne Netz dasteht.
  if (gemerkt) ladeUmstiegstage(journey).then(() => trips.noteHistory(tripKey(journey), journey));
  return gemerkt;
}

/** Was zuletzt am Live-Fenster abgewählt wurde: ein zweiter Tipp holt es unverändert zurück. */
let abgewaehlt = null;

/**
 * Stern im Live-Fenster. Start und Ziel kommen aus der Fahrt selbst: im
 * Suchformular steht inzwischen vielleicht etwas anderes.
 */
export function saveTrackedTrip(journey) {
  const key = tripKey(journey);
  const da = trips.all().find((t) => t.key === key);
  if (da) abgewaehlt = da;
  const alt = !da && abgewaehlt?.key === key ? abgewaehlt : null;
  const zuege = (journey.legs || []).filter((l) => l.mode !== 'walk');
  return trips.toggle(journey, {
    from: alt?.from || zuege[0]?.from,
    to: alt?.to || zuege[zuege.length - 1]?.to,
    travelClass: alt?.travelClass || state.travelClass,
    discounts: alt?.discounts || state.discounts,
  });
}

/** Lokales Datum und Uhrzeit eines Zeitpunkts, wie das Formular sie will. */
export function localDateTime(ms) {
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
export function searchTrip(t) {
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
export function searchCommute(c, date) {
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

/** Der Ort, den der Stern am Feld merken würde - oder null. */
function sternOrt(field) {
  const loc = state[field];
  const glatt = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  return loc?.id && !loc.here && glatt($(`#${field}`).value) === glatt(loc.name) ? loc : null;
}

/**
 * Die Sterne an "Von" und "Nach". IMMER DA (v2.0): Ohne gewählten Ort waren
 * sie versteckt, und bei "Nach" sah es aus, als gäbe es keinen. Blass heißt:
 * noch nichts zu merken - ein Tipp öffnet dann die Liste mit den Favoriten.
 */
export function renderStars() {
  for (const field of ['from', 'to']) {
    const btn = $(`#${field}-star`);
    if (!btn) continue;
    const loc = sternOrt(field);
    btn.classList.toggle('is-empty', !loc);
    if (!loc) {
      btn.textContent = '☆';
      btn.classList.remove('is-on');
      btn.title = 'Favoriten zeigen';
      btn.setAttribute('aria-label', field === 'from' ? 'Favoriten für den Start zeigen' : 'Favoriten für das Ziel zeigen');
      btn.removeAttribute('aria-pressed');
      continue;
    }
    const fav = places.isFavorite(loc);
    btn.textContent = fav ? '★' : '☆';
    btn.classList.toggle('is-on', fav);
    btn.title = fav ? `${loc.name} aus den Favoriten entfernen` : `${loc.name} als Favorit merken`;
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', String(fav));
  }
}

export function renderVia() {
  const box = $('#via-current');
  const ueber = viaStops().map((v) => v.name);
  box.textContent = ueber.length
    ? `Route wird über ${ueber.join(' und dann ')} geführt.`
    : 'Kein Zwischenhalt gesetzt.';
}

/** Die gesetzten Zwischenhalte in ihrer Reihenfolge. */
export function viaStops() {
  return [state.via, state.via2].filter((v) => v?.id);
}

/** Die Zwischenhalte für die Suche - nur im Nerd-Modus, wo die Felder stehen. */
export function viaIds() {
  return state.mode === 'nerd' ? viaStops().map((v) => v.id) : [];
}

// ======================================================================
// Abo-Katalog
// ======================================================================

export async function loadCatalogue() {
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
  formSummary();
}

/**
 * Wechselkurse einmal je Sitzung holen.
 *
 * Beiwerk: schlägt es fehl, stehen Preise in der Währung des Anbieters. Deshalb
 * ohne Fehlermeldung und ohne die Suche aufzuhalten.
 */
export async function loadFxRates() {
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

export function renderProducts(products) {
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

/**
 * Was in „Reiseprofil“ und „Optionen“ eingestellt ist, als kurze Zeile
 * neben der zugeklappten Überschrift (v2.0). So sieht man, womit gesucht
 * wird, ohne die selten geänderten Felder dauernd im Blick zu haben.
 */
export function formSummary() {
  const chips = (box, teile) => {
    if (!box) return;
    box.replaceChildren(...teile.filter(Boolean).map((t) => Object.assign(document.createElement('span'), { className: 'opt-chip', textContent: t })));
  };
  const abos = [...document.querySelectorAll('#abos input:checked')]
    .map((i) => i.parentElement?.querySelector('span')?.textContent?.trim()).filter(Boolean);
  const alter = { jugend: '15–26 J.', senior: 'ab 65' }[state.ageGroup] || '';
  const tempo = { langsam: 'gemütlich', zuegig: 'zügig' }[state.walkPace] || '';
  chips($('#profile-sum'), [
    `${state.travelClass || 2}. Kl.`,
    ...abos.slice(0, 3),
    abos.length > 3 ? `+${abos.length - 3}` : '',
    abos.length === 0 ? 'ohne Abo' : '',
    alter,
    tempo,
  ]);
  const via = [state.via?.name, state.via2?.name].filter(Boolean);
  chips($('#options-sum'), [
    state.minChange > 1 ? `Umstieg ab ${state.minChange} min` : 'kürzester Umstieg',
    state.products?.length ? `${state.products.length} Verkehrsmittel` : 'alle Verkehrsmittel',
    via.length ? `über ${via.join(', ')}` : '',
    state.nightValue > 0 ? `Hotelnacht ${state.nightValue} €` : '',
  ]);
}
