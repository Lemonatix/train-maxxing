/**
 * WIE WEIT KOMME ICH? Alle Bahnhöfe, die man ab einem Bahnhof in ein, zwei,
 * drei … Stunden erreicht, als Flächen auf der Karte. Ein Tipp auf einen
 * Bahnhof setzt ihn als Ziel.
 *
 * Der Knopf steht im Suchformular, solange kein Ziel gewählt ist.
 */
import { api } from '../api.js';
import { isStation } from '../autocomplete.js';
import { RouteMap } from '../map.js';
import { NS, latToY, lonToX } from '../map/util.js';
import { $, state } from '../app/state.js';
import { saveSettings } from '../app/persistence.js';
import { renderStars } from '../app/form.js';
import { el } from '../render/util.js';
import { oeffneFenster } from './fenster.js';

/** Vom Bahnhof aus zählt die Umgebung mit, etwa so weit. */
const RADIUS_KM = 5;
const dauer = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;

/** Fläche einer Stunde als ein Pfad: überlappende Kreise ergeben eine Form. */
export function kreise(pts, r) {
  return pts.map(([x, y]) => `M${(x - r).toFixed(1)} ${y.toFixed(1)}a${r.toFixed(1)} ${r.toFixed(1)} 0 1 0 ${(2 * r).toFixed(1)} 0a${r.toFixed(1)} ${r.toFixed(1)} 0 1 0 ${(-2 * r).toFixed(1)} 0`).join('');
}

/**
 * "München Hbf Gl.5-10" ist kein eigenes Ziel: Gleisteile zählen zu ihrem
 * Bahnhof, mit der schnelleren der beiden Zeiten.
 */
export function aufgeraeumt(liste) {
  const out = new Map();
  for (const s of liste) {
    const name = s[1].replace(/\s+Gl\.?\s*[\d-].*$/, '').replace(/\s*\((Haupt|tief)-?\)(\s*Bahnhof)?$/, '');
    const da = out.get(name);
    if (!da) { out.set(name, [s[0], name, ...s.slice(2)]); continue; }
    const echt = s[1] === name ? s : da;
    out.set(name, [echt[0], name, echt[2], echt[3], Math.min(da[4], s[4]), Math.max(da[5], s[5])]);
  }
  return [...out.values()];
}

export function setupReichweite() {
  const chips = $('#fav-chips');
  if (!chips) return;
  const knopf = el('button', 'reich-knopf');
  knopf.type = 'button';
  knopf.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="10" stroke-opacity=".5"/></svg><span></span>';
  knopf.addEventListener('click', oeffne);
  chips.before(knopf);
  const pruefe = () => {
    const da = state.from && isStation(state.from) && $('#from').value.trim() && !$('#to').value.trim();
    knopf.hidden = !da;
    if (da) knopf.querySelector('span').textContent = `Wie weit komme ich ab ${state.from.name}?`;
  };
  // Die Felder werden an vielen Stellen gefüllt - nachsehen ist billiger als jede zu kennen.
  setInterval(() => { if (!document.hidden) pruefe(); }, 700);
  pruefe();
}

function oeffne() {
  const von = state.from;
  let stunden = 3;
  let umstiege = 1;
  let alle = [];
  let gewaehlt = null;
  let abbruch = null;
  const { body, schliesse } = oeffneFenster('Wie weit komme ich?', { cls: 'extra--weit', zu: () => abbruch?.abort() });

  const flaeche = el('div', 'map reich__karte');
  const wahl = el('div', 'reich__wahl');
  wahl.hidden = true;
  const buehne = el('div', 'reich__buehne');
  buehne.append(flaeche, wahl);
  const kopf = el('div', 'begl__karte');
  const zeile = el('div', 'begl__zeile');
  const links = el('div', 'begl__wert');
  const std = el('strong');
  links.append(el('small', null, `Ab ${von.name} in`), std);
  const rechts = el('label', 'begl__wert is-rechts');
  const sel = el('select');
  for (const [v, t] of [[0, 'ohne'], [1, 'max. 1'], [2, 'max. 2'], [3, 'max. 3']]) { const o = el('option', null, t); o.value = String(v); o.selected = v === umstiege; sel.append(o); }
  rechts.append(el('small', null, 'Umstiege'), sel);
  zeile.append(links, rechts);
  const regler = el('input', 'reich__regler');
  regler.type = 'range'; regler.min = '1'; regler.max = '6'; regler.step = '1'; regler.value = String(stunden);
  regler.setAttribute('aria-label', 'Reisezeit in Stunden');
  kopf.append(zeile, regler);
  const chips = el('div', 'reich__chips');
  const meldung = el('p', 'begl__hin');
  meldung.setAttribute('role', 'status');
  body.append(buehne, kopf, chips, meldung);

  const map = new RouteMap(flaeche);
  const da = () => alle.filter((s) => s[4] <= stunden * 60);
  const urspr = map.renderOverlay;
  map.renderOverlay = function overlay(w, h, toPx) {
    urspr.call(this, w, h, toPx);
    const kmPx = Math.abs(latToY(von.lat, this.zoom) - latToY(von.lat + 1 / 111.2, this.zoom));
    const r = Math.max(5, RADIUS_KM * kmPx);
    const mk = (tag, a) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) n.setAttribute(k, v); this.svg.append(n); return n; };
    const im = da().map((s) => ({ s, p: toPx([s[2], s[3]]) })).filter(({ p }) => p[0] > -60 && p[1] > -60 && p[0] < w + 60 && p[1] < h + 60);
    for (let i = stunden; i >= 1; i--) mk('path', { d: kreise(im.filter(({ s }) => s[4] <= i * 60).map(({ p }) => p), r), class: 'reich__flaeche', style: `--stufe:${(1 - (i - 1) / Math.max(1, stunden)).toFixed(2)}` });
    const belegt = [];
    for (const { s, p } of im.filter(({ s: x }) => x[4] > 0).sort((a, b) => b.s[5] - a.s[5] || a.s[4] - b.s[4])) {
      if (this.zoom > 8.5) mk('circle', { cx: p[0], cy: p[1], r: 2.4, class: 'reich__punkt' });
      if (belegt.length >= 26 || (s[5] < 3 && this.zoom < 9)) continue;
      const name = `${s[1].replace(/\s*\(.*\)$/, '').replace(/ Hbf$| HB$/, '')} ${dauer(s[4])}`;
      const breit = name.length * 6.4;
      const f = [p[0] - breit / 2, p[1] - 22, breit, 16];
      if (belegt.some((b) => f[0] < b[0] + b[2] + 6 && b[0] < f[0] + f[2] + 6 && f[1] < b[1] + b[3] + 3 && b[1] < f[1] + f[3] + 3)) continue;
      belegt.push(f);
      mk('circle', { cx: p[0], cy: p[1], r: 3.6, class: 'reich__punkt is-gross' });
      mk('text', { x: p[0], y: p[1] - 9, 'text-anchor': 'middle', class: 'reich__name' }).textContent = name;
    }
    const m = toPx([von.lat, von.lon]);
    mk('circle', { cx: m[0], cy: m[1], r: 7, class: 'reich__start' });
    if (gewaehlt) { const g = toPx([gewaehlt[2], gewaehlt[3]]); mk('circle', { cx: g[0], cy: g[1], r: 9, class: 'reich__gewaehlt' }); }
  };
  if (Number.isFinite(von.lat)) map.center = { lat: von.lat, lon: von.lon };
  map.zoom = 6;
  map.setData([], 0, null);

  const passe = () => {
    const pts = da();
    if (!pts.length) return;
    const { w, h } = map.size();
    const [la, lo] = [pts.map((s) => s[2]), pts.map((s) => s[3])];
    const [s0, n0, w0, o0] = [Math.min(...la), Math.max(...la), Math.min(...lo), Math.max(...lo)];
    map.center = { lat: (s0 + n0) / 2, lon: (w0 + o0) / 2 };
    for (map.zoom = 11; map.zoom > 4; map.zoom -= 0.25) {
      if (lonToX(o0, map.zoom) - lonToX(w0, map.zoom) < w * 0.9 && latToY(s0, map.zoom) - latToY(n0, map.zoom) < h * 0.86) break;
    }
  };
  // "Ganze Route zeigen" heißt hier: alles Erreichbare.
  map.fit = passe;

  const nimm = (s) => {
    gewaehlt = s;
    const b = el('button', 'btn btn--primary', 'Als Ziel nehmen');
    b.type = 'button';
    b.addEventListener('click', () => {
      state.to = { id: s[0], name: s[1], kind: 'station', lat: s[2], lon: s[3] };
      $('#to').value = s[1];
      saveSettings();
      renderStars();
      schliesse();
      $('#to').focus({ preventScroll: true });
    });
    const t = el('div');
    t.append(el('strong', null, s[1]), el('small', null, `${dauer(s[4])} h ab ${von.name}`));
    wahl.replaceChildren(t, b);
    wahl.hidden = false;
    map.render();
  };
  // Ein Tipp, kein Ziehen: der nächste Bahnhof unter dem Finger.
  let unten = null;
  flaeche.addEventListener('pointerdown', (e) => { unten = [e.clientX, e.clientY]; }, true);
  flaeche.addEventListener('click', (e) => {
    if (!unten || Math.hypot(e.clientX - unten[0], e.clientY - unten[1]) > 7 || e.target.closest('button, a')) return;
    const r = map.viewport.getBoundingClientRect();
    const auf = map.projector();
    let best = [26, null];
    for (const s of da()) { const p = auf([s[2], s[3]]); const d = Math.hypot(p[0] - e.clientX + r.left, p[1] - e.clientY + r.top) - s[5] * 2; if (d < best[0]) best = [d, s]; }
    if (best[1]) nimm(best[1]);
  });

  const zeige = (neu = false) => {
    std.textContent = stunden === 1 ? '1 Stunde' : `${stunden} Stunden`;
    regler.style.setProperty('--voll', `${((stunden - 1) / 5) * 100}%`);
    if (neu) passe();
    map.render();
    const fern = da().filter((s) => s[5] === 3 && s[4] > 20).sort((a, b) => b[4] - a[4]);
    chips.replaceChildren(...fern.slice(0, 6).map((s) => {
      const c = el('button', null, `${s[1].replace(/ Hbf$/, '')} ${dauer(s[4])}`);
      c.type = 'button';
      c.addEventListener('click', () => nimm(s));
      return c;
    }));
  };
  /** Geladen wird je Umstiegszahl und in zwei Größen: bis 3 und bis 6 Stunden. */
  let geladen = '';
  const lade = async () => {
    const max = stunden <= 3 ? 180 : 360;
    if (geladen === `${umstiege}|360` || geladen === `${umstiege}|${max}`) { zeige(true); return; }
    abbruch?.abort();
    const meiner = abbruch = new AbortController();
    meldung.textContent = max > 180 ? 'Rechne … das dauert bis zu einer halben Minute.' : 'Rechne …';
    zeige();
    try {
      const r = await api.reach({ station: von.id, date: state.date, time: state.time, max, chg: umstiege }, { signal: meiner.signal });
      alle = aufgeraeumt(r.stations || []);
      geladen = `${umstiege}|${max}`;
      meldung.textContent = alle.length ? `${da().length.toLocaleString('de-DE')} Bahnhöfe, ab ${state.time} Uhr nach Fahrplan. Tipp einen an.` : 'Von hier ist in dieser Zeit nichts erreichbar.';
      zeige(true);
    } catch (err) {
      if (err.name !== 'AbortError') meldung.textContent = err.message;
    }
  };
  regler.addEventListener('input', () => { stunden = Number(regler.value); if (alle.length) meldung.textContent = `${da().length.toLocaleString('de-DE')} Bahnhöfe, ab ${state.time} Uhr nach Fahrplan. Tipp einen an.`; zeige(); });
  regler.addEventListener('change', lade);
  sel.addEventListener('change', () => { umstiege = Number(sel.value); wahl.hidden = true; gewaehlt = null; lade(); });
  requestAnimationFrame(() => map.render());
  lade();
}
