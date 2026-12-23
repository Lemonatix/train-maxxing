/**
 * ABHOLMODUS: Wer eine geteilte Fahrt öffnet, um jemanden abzuholen, sieht
 * groß, wann es Zeit zum Losfahren ist. Kommt der Zug später, verschiebt
 * sich die Zeit von selbst.
 *
 * Einzutragen ist nur, von wo man kommt. Der Ort bleibt auf diesem Gerät;
 * für die Fahrzeit geht seine Lage über den eigenen Server an den Router.
 */
import { api } from '../api.js';
import { setupAutocomplete } from '../autocomplete.js';
import { geoErrorText } from '../map.js';
import { currentPosition } from '../app/form.js';
import { live } from '../app/state.js';
import { currentTab } from '../app/tabs.js';
import { LiveTracker } from '../live.js';
import { ORT_ICON } from '../icons.js';
import { el } from '../render/util.js';
import { gleisWort } from '../render/platform.js';
import { spanne } from './assistent.js';

const KEY = 'train-maxxing:abholen-von';
/** Für Verkehr, den der Router nicht kennt, und den Weg vom Parkplatz. */
export const PUFFER_MIN = 5;

const uhr = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

/**
 * Wann losfahren?
 *
 * @param {number} ankunft  des Zuges, in ms
 * @param {number} fahrMin  Fahrzeit mit dem Auto
 * @returns {{los: number, lage: 'warten'|'jetzt'|'spaet'|'da', rest: number}}
 */
export function losfahren(ankunft, fahrMin, now = Date.now()) {
  const los = ankunft - (fahrMin + PUFFER_MIN) * 60_000;
  const rest = los - now;
  const lage = now >= ankunft ? 'da' : rest > 3 * 60_000 ? 'warten' : rest > -PUFFER_MIN * 60_000 ? 'jetzt' : 'spaet';
  return { los, lage, rest };
}

let an = false;
let von = null;
/** {fuer, distance, durationMin, geometry} oder {fuer, fehler} */
let fahrt = null;

export function setupAbholen() {
  const platz = document.querySelector('#live-panel');
  if (!platz) return;
  // Beim Start gelesen: eine Suche schreibt die Adresse später neu.
  an = new URLSearchParams(location.search).get('abholen') === '1';
  try { von = JSON.parse(localStorage.getItem(KEY)); } catch { /* dann leer */ }

  const box = el('section', 'abholen');
  box.id = 'abholen';
  box.hidden = true;
  box.setAttribute('aria-label', 'Abholen');
  box.classList.toggle('is-elsewhere', currentTab !== 'trips');
  platz.before(box);

  const start = el('button', 'btn btn--ghost abholen__start', 'Ich hole ab');
  start.type = 'button';
  start.title = 'Zeigt, wann du losfahren musst, um pünktlich am Bahnhof zu sein.';
  start.addEventListener('click', () => { an = true; zeichne(); feld.focus(); });

  const titel = el('p', 'abholen__titel');
  const held = el('div', 'begl__held');
  const mehr = el('div', 'abholen__mehr');
  const form = el('div', 'abholen__von field');
  const label = el('label', null, 'Von wo fährst du los?');
  const feld = el('input');
  feld.type = 'text';
  feld.id = 'abholen-von';
  feld.autocomplete = 'off';
  feld.placeholder = 'Adresse oder Ort';
  feld.setAttribute('role', 'combobox');
  feld.setAttribute('aria-expanded', 'false');
  feld.setAttribute('aria-controls', 'abholen-list');
  label.htmlFor = feld.id;
  const liste = el('ul', 'ac');
  liste.id = 'abholen-list';
  liste.setAttribute('role', 'listbox');
  liste.hidden = true;
  const hier = el('button', 'btn btn--ghost abholen__hier');
  hier.type = 'button';
  hier.innerHTML = `${ORT_ICON}<span>Mein Standort</span>`;
  const meldung = el('p', 'begl__hin');
  meldung.setAttribute('role', 'status');
  const reihe = el('div', 'abholen__reihe');
  reihe.append(feld, hier);
  form.append(label, reihe, liste, meldung);
  const zu = el('button', 'info-link abholen__zu', 'Doch nicht abholen');
  zu.type = 'button';
  zu.addEventListener('click', () => { an = false; zeichne(); });
  box.append(start, titel, held, mehr, form, zu);

  const setze = (ort) => {
    von = ort;
    fahrt = null;
    meldung.textContent = '';
    try { localStorage.setItem(KEY, JSON.stringify(ort)); } catch { /* dann nur bis zum Neuladen */ }
    zeichne();
  };
  if (von?.name) feld.value = von.name;
  setupAutocomplete(feld, liste, (loc) => {
    if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) { meldung.textContent = 'Von diesem Ort ist die Lage nicht bekannt. Nimm einen in der Nähe.'; return; }
    setze({ name: loc.name, lat: loc.lat, lon: loc.lon });
  });
  hier.addEventListener('click', async () => {
    hier.disabled = true;
    meldung.textContent = 'Suche deinen Standort …';
    try {
      const p = await currentPosition();
      feld.value = 'Mein Standort';
      setze({ name: 'Mein Standort', lat: p.coords.latitude, lon: p.coords.longitude });
    } catch (err) {
      meldung.textContent = geoErrorText(err?.code ? err : { code: 2 });
    } finally { hier.disabled = false; }
  });

  /** Wohin: der Ausstieg des letzten Zuges. */
  const ziel = () => live.legs[live.legs.length - 1];

  function lade(ort) {
    const fuer = `${von.lat},${von.lon}>${ort.lat},${ort.lon}`;
    if (fahrt?.fuer === fuer && (!fahrt.fehler || Date.now() < fahrt.nochmal)) return;
    fahrt = { fuer, laedt: true, nochmal: Infinity, fehler: null };
    api.drive([von.lat, von.lon], [ort.lat, ort.lon])
      .then((r) => { if (fahrt?.fuer === fuer) fahrt = { fuer, ...r.drive }; })
      .catch((err) => { if (fahrt?.fuer === fuer) fahrt = { fuer, fehler: err.message, nochmal: Date.now() + 60_000 }; })
      .finally(zeichne);
  }

  function zeichne() {
    const e = ziel();
    box.hidden = !(live.journey?.shared && e);
    if (box.hidden) return;
    start.hidden = an;
    for (const x of [titel, held, mehr, form, zu]) x.hidden = !an;
    if (!an) return;
    const now = Date.now();
    const ort = e.leg.to || {};
    const t = LiveTracker.legTime(e, 'arrival');
    titel.textContent = `Abholen in ${ort.name || 'unbekannt'}`;
    if (!t) { held.hidden = true; return; }
    if (von && Number.isFinite(ort.lat) && Number.isFinite(ort.lon)) lade(ort);

    // Geplatzter Anschluss: dann stimmt die Ankunft des letzten Zuges nicht
    // mehr. Lieber keine Zeit als eine falsche.
    const r = live.risk;
    const geplatzt = r && (r.status === 'missed' || r.status === 'cancelled');
    const ersatz = geplatzt && live.optionsFor === r.key ? live.options?.map((o) => Date.parse(o.arrivalReal || o.arrival || '')).filter(Number.isFinite).sort((a, b) => a - b)[0] : null;
    const ankunft = geplatzt ? ersatz : t.at;
    const plan = Date.parse(e.leg.arrival || '');
    const setzeHeld = (ton, klein, gross, text, riesig = false) => {
      held.className = `begl__held is-${ton}${riesig ? ' is-riesig' : ''}`;
      held.replaceChildren(el('small', null, klein), el('b', null, gross), el('p', null, text));
    };
    mehr.replaceChildren();
    if (!ankunft) setzeHeld('schlecht', 'Noch nicht losfahren', 'Anschluss weg', `${r.train} in ${r.station?.name || 'unterwegs'} klappt nicht. Sobald eine neue Ankunft feststeht, steht sie hier.`);
    else if (now >= ankunft) setzeHeld('gut', 'Der Zug ist da', uhr(ankunft), `Angekommen in ${ort.name}`, true);
    else if (!von) setzeHeld('ruhig', 'Ankunft', uhr(ankunft), 'Trag unten ein, von wo du kommst. Dann steht hier, wann du losfahren musst.', true);
    else if (fahrt?.fehler) setzeHeld('achtung', 'Ankunft', uhr(ankunft), `Die Fahrzeit fehlt: ${fahrt.fehler}`, true);
    else if (!fahrt?.durationMin) setzeHeld('ruhig', 'Ankunft', uhr(ankunft), 'Fahrzeit wird berechnet …', true);
    else {
      const l = losfahren(ankunft, fahrt.durationMin, now);
      const weg = `${fahrt.durationMin} min Fahrt, ${(fahrt.distance / 1000).toLocaleString('de-DE', { maximumFractionDigits: fahrt.distance < 10_000 ? 1 : 0 })} km`;
      if (l.lage === 'warten') setzeHeld('gut', `Losfahren um`, uhr(l.los), `in ${spanne(l.rest)} · ${weg}`, true);
      else if (l.lage === 'jetzt') setzeHeld('jetzt', 'Jetzt losfahren', uhr(ankunft), `dann ist der Zug da · ${weg}`, true);
      else setzeHeld('achtung', 'Schnell los', uhr(ankunft), `Der Zug ist in ${spanne(ankunft - now)} da · ${weg}`, true);
    }
    if (ankunft) {
      const zwei = el('div', 'begl__karte begl__zwei');
      const w = (a, b) => { const d = el('div', 'begl__wert'); d.append(el('small', null, a), el('strong', null, b)); return d; };
      const spaet = !geplatzt && Number.isFinite(plan) ? Math.floor(ankunft / 60_000) - Math.floor(plan / 60_000) : 0;
      zwei.append(w('Ankunft', `${uhr(ankunft)}${spaet > 0 ? ` (+${spaet})` : ''}`));
      const gl = ort.platformReal || ort.platform;
      if (gl && !geplatzt) zwei.append(w(gleisWort(e.leg, true), gl));
      mehr.append(zwei);
    }
    if (fahrt?.geometry?.length > 1) mehr.append(karte(fahrt.geometry, ort.name || 'Bahnhof'));
    if (fahrt?.durationMin) mehr.append(el('p', 'begl__hin', `Mit ${PUFFER_MIN} min Reserve, weil Staus nicht bekannt sind. Kommt der Zug später, verschiebt sich deine Zeit von selbst.`));
  }

  setInterval(() => { if (!document.hidden) zeichne(); }, 2000);
  zeichne();
}

/** Der Weg als Skizze: du unten links, der Bahnhof als Ring. */
function karte(pts, name) {
  const kx = Math.cos((pts[0][0] * Math.PI) / 180);
  const xs = pts.map((p) => p[1] * kx);
  const ys = pts.map((p) => -p[0]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const f = Math.min(420 / Math.max(1e-6, x1 - x0), 84 / Math.max(1e-6, y1 - y0));
  const px = pts.map((_, i) => [260 + (xs[i] - (x0 + x1) / 2) * f, 76 + (ys[i] - (y0 + y1) / 2) * f]);
  const [a, b] = [px[0], px[px.length - 1]];
  const d = el('div', 'begl__karte begl__karte--bild');
  d.innerHTML = `<svg viewBox="0 0 520 152" aria-hidden="true"><path d="M${px.map((p) => p.map((v) => v.toFixed(1)).join(' ')).join(' L')}" fill="none" stroke="var(--green)" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>`
    + `<circle cx="${a[0].toFixed(1)}" cy="${a[1].toFixed(1)}" r="8" fill="var(--green)" stroke="#fff" stroke-width="2.4"/>`
    + `<circle cx="${b[0].toFixed(1)}" cy="${b[1].toFixed(1)}" r="7" fill="var(--surface)" stroke="var(--text)" stroke-width="3"/></svg>`;
  const svg = d.firstChild;
  const text = (p, t) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    n.setAttribute('x', Math.max(50, Math.min(470, p[0])).toFixed(1));
    n.setAttribute('y', (p[1] < 40 ? p[1] + 26 : p[1] - 15).toFixed(1));
    n.setAttribute('text-anchor', 'middle');
    n.setAttribute('class', 'begl__ort');
    n.textContent = t;
    svg.append(n);
  };
  text(a, 'du');
  text(b, name);
  return d;
}
