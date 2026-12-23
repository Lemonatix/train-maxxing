/**
 * ZEITRAFFER: der Fernverkehr eines ganzen Tages in anderthalb Minuten, als
 * Leuchtpunkte über der Live-Karte.
 *
 * Eine eigene Zeichenfläche über der Karte statt der Zugebene im SVG: rund
 * achthundert Punkte in jedem Bild neu, das schafft nur ein Canvas. Der Tag
 * kommt in Stunden; der Film läuft an, sobald die ersten da sind.
 */
import { api } from '../api.js';
import { $, live, map, todayISO } from '../app/state.js';
import { currentTab } from '../app/tabs.js';
import { scheduleLiveTrains, stopLiveRefresh, openLiveMap } from '../app/livemap.js';
import { el } from '../render/util.js';

/** Ein Tag in Sekunden Film. */
const FILM_S = 90;
const SPUR_MS = 9 * 60_000;

/**
 * Stunden zusammenlegen: derselbe Zug steht in jeder Stunde, in der er
 * fährt. Bahnhöfe bekommen gleich ihre Lage.
 */
export function fuegeEin(film, stunde) {
  const orte = stunde.stations || [];
  for (const z of stunde.trains || []) {
    const k = `${z.name}|${z.stops[0][2]}|${orte[z.stops[0][0]]?.[0]}`;
    if (film.has(k)) continue;
    film.set(k, { cat: String(z.category || '').toUpperCase(), delay: z.delay, h: z.stops.map(([i, an, ab]) => [orte[i][1], orte[i][2], an * 1000, ab * 1000]) });
  }
}

/** Wo ist der Zug zur Zeit t? null, wenn er nicht fährt. */
export function ortUm(zug, t) {
  const h = zug.h;
  if (t < h[0][3] || t > h[h.length - 1][2]) return null;
  for (let i = 1; i < h.length; i++) {
    const [a, b] = [h[i - 1], h[i]];
    if (t <= a[3]) return [a[0], a[1]];
    if (t < b[2]) { const f = (t - a[3]) / (b[2] - a[3]); return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; }
  }
  return [h[h.length - 1][0], h[h.length - 1][1]];
}

let laeuft = null;

export function setupZeitraffer() {
  const leiste = document.querySelector('.map-bar');
  if (!leiste) return;
  const b = el('button', 'btn btn--ghost film-knopf');
  b.type = 'button';
  b.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg><span>Zeitraffer</span>';
  b.title = 'Der Fernverkehr des ganzen Tages in anderthalb Minuten.';
  b.addEventListener('click', () => (laeuft ? laeuft.ende() : starte(b)));
  $('#live-note').before(b);
}

function starte(knopf) {
  const flaeche = $('#map');
  const film = new Map();
  const tag = todayISO();
  const null0 = new Date(`${tag}T00:00:00`).getTime();
  const [von, bis] = [null0 + 4 * 3600_000, null0 + 24 * 3600_000];
  const geladen = new Set();
  let t = von;
  let spielt = true;
  let zuletzt = 0;
  let raf = 0;
  let fertig = false;
  let fehler = 0;
  const abbruch = new AbortController();

  const canvas = el('canvas', 'film__bild');
  const tafel = el('div', 'film');
  const zeit = el('strong', 'film__zeit', '04:00');
  const zahl = el('small', null, 'lädt …');
  const play = el('button', 'film__play');
  play.type = 'button';
  const regler = el('input', 'reich__regler');
  regler.type = 'range'; regler.min = String(von); regler.max = String(bis); regler.step = '60000'; regler.value = String(t);
  regler.setAttribute('aria-label', 'Uhrzeit im Zeitraffer');
  const zu = el('button', 'film__zu', 'Fertig');
  zu.type = 'button';
  const kopf = el('div', 'film__kopf');
  const uhr = el('div');
  uhr.append(zeit, zahl);
  kopf.append(play, uhr, zu);
  tafel.append(kopf, regler);
  flaeche.querySelector('.map__viewport').append(canvas, tafel);
  // Ziehen am Regler soll nicht die Karte verschieben.
  for (const ev of ['pointerdown', 'wheel', 'touchstart', 'dblclick', 'keydown']) tafel.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
  flaeche.classList.add('is-film');
  knopf.classList.add('is-on');
  const note = $('#live-note');
  note.hidden = true;
  stopLiveRefresh();
  map.setLiveTrains([]);
  // Deutschland und die Nachbarn im Blick; wer schon hineingezoomt hat, bleibt dort.
  const vorher = { center: { ...map.center }, zoom: map.zoom };
  if (map.zoom > 6.6) { map.center = { lat: 50, lon: 10.6 }; map.zoom = flaeche.clientWidth < 600 ? 5 : 6; map.render(); }

  flaeche.scrollIntoView({ block: 'center', behavior: 'smooth' });

  const setPlay = (an) => {
    spielt = an;
    play.innerHTML = an ? '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>' : '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
    play.setAttribute('aria-label', an ? 'Anhalten' : 'Abspielen');
  };
  setPlay(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  play.addEventListener('click', () => { if (!spielt && t >= bis) t = von; setPlay(!spielt); });
  regler.addEventListener('input', () => { t = Number(regler.value); });

  // Vorne beginnen, drei zugleich. Eine Aufnahme zeigt auch die Züge, die
  // kurz davor und danach fahren.
  const offen = Array.from({ length: 20 }, (_, i) => i + 4);
  const arbeiter = async () => {
    while (offen.length && !abbruch.signal.aborted) {
      const h = offen.shift();
      try { fuegeEin(film, await api.film(tag, h, { signal: abbruch.signal })); } catch (e) { if (e.name === 'AbortError') return; fehler++; }
      geladen.add(h);
    }
  };
  Promise.all([arbeiter(), arbeiter(), arbeiter()]).then(() => { fertig = true; });
  /** Bis wohin ist alles da? */
  const bereit = () => { let h = 4; while (geladen.has(h)) h++; return fertig ? bis : null0 + h * 3600_000 - 30 * 60_000; };

  const css = getComputedStyle(document.documentElement);
  const farbe = (n) => css.getPropertyValue(n).trim();
  const farben = { fern: farbe('--accent'), nacht: farbe('--purple'), sonst: farbe('--amber') };
  const farbeVon = (z) => (/^(NJ|EN|D)$/.test(z.cat) ? farben.nacht : /^(ICE|TGV|RJX|ECE|RJ)$/.test(z.cat) ? farben.fern : farben.sonst);

  const bild = (jetzt) => {
    if (!laeuft) return;
    raf = requestAnimationFrame(bild);
    if (currentTab !== 'map') { zuletzt = 0; return; }
    const dt = zuletzt ? Math.min(100, jetzt - zuletzt) : 0;
    zuletzt = jetzt;
    const grenze = bereit();
    if (spielt) t = Math.min(grenze, t + (dt * (bis - von)) / (FILM_S * 1000));
    if (t >= bis && spielt) setPlay(false);
    const { w, h } = map.size();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const auf = map.projector();
    const r = Math.max(1.7, Math.min(5, map.zoom - 3.4));
    let n = 0;
    ctx.lineCap = 'round';
    for (const z of film.values()) {
      const p = ortUm(z, t);
      if (!p) continue;
      n++;
      const [x, y] = auf(p);
      if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
      const q = ortUm(z, t - SPUR_MS);
      const f = farbeVon(z);
      if (q) { const [a, b] = auf(q); ctx.globalAlpha = 0.35; ctx.strokeStyle = f; ctx.lineWidth = r * 0.9; ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(x, y); ctx.stroke(); }
      ctx.globalAlpha = 1;
      ctx.fillStyle = f;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    }
    zeit.textContent = new Date(Math.min(t, bis - 60_000)).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    zahl.textContent = !film.size ? (fertig ? 'Die Daten sind gerade nicht erreichbar.' : 'lädt …')
      : t >= grenze && !fertig ? 'lädt weiter …' : `${n} Fernzüge unterwegs${fertig && fehler ? ', Daten unvollständig' : ''}`;
    if (document.activeElement !== regler || spielt) regler.value = String(t);
    regler.style.setProperty('--voll', `${((t - von) / (bis - von)) * 100}%`);
  };

  const ende = () => {
    laeuft = null;
    abbruch.abort();
    cancelAnimationFrame(raf);
    canvas.remove();
    tafel.remove();
    flaeche.classList.remove('is-film');
    knopf.classList.remove('is-on');
    note.hidden = false;
    map.center = vorher.center;
    map.zoom = vorher.zoom;
    map.render();
    if (currentTab === 'map') openLiveMap(); else if (live?.journey) scheduleLiveTrains();
  };
  zu.addEventListener('click', ende);
  laeuft = { ende };
  raf = requestAnimationFrame(bild);
}

/** Während der Film läuft, holt die Karte keine Live-Züge. */
export const filmLaeuft = () => laeuft != null;
