/**
 * DER BEGLEITER: ein kleiner Knopf am rechten Rand, in jedem Tab da, solange
 * eine eigene Fahrt verfolgt wird. Er klappt seitlich groß aus und hat vier
 * Seiten: Jetzt (nächster Schritt, Anschluss-Radar), Fenster (was links und
 * rechts zu sehen ist), Tacho (Tempo, Höhe, Tunnel) und Gegenzug.
 *
 * Gerechnet wird in strecke.js und assistent.js, hier wird nur geladen und
 * gezeichnet. Geladen wird erst, wenn der Begleiter offen ist.
 *
 * Für eine GETEILTE Fahrt erscheint er nicht: wer nur zuschaut, muss nicht
 * umsteigen. Dafür gibt es den Abholmodus (abholen.js).
 */
import { api } from '../api.js';
import { trainLabel } from '../map.js';
import { missChance, transferWalkMin } from '../prefetch.js';
import { gleisWort } from '../render/platform.js';
import { hatReihung } from '../render/sequence.js';
import { holeTipp, tippFrage, tippGemerkt, tippSatz } from '../render/wagenTipp.js';
import { state } from '../app/state.js';
import { el } from '../render/util.js';
import { renderTransferPlan } from '../render/transfers.js';
import { loadPlatforms, loadSequence } from '../app/fallback.js';
import { live } from '../app/state.js';
import { LiveTracker } from '../live.js';
import { fahrweg, kursBei } from '../live/glide.js';
import { naechsterSchritt, spanne } from './assistent.js';
import { PFEIL, fensterSvg, schildOrt, schrittSvg, zugSvg } from './bilder.js';
import {
  ausschnitt, begegnungen, duenner, felder, gegenzugSeite, gleisHoehen, hoeheBei, kodiere, metresBetween, sehenswertes, soWeit, tempoLautPlan,
  tunnelAuf, tunnelImProfil, zeitBei,
} from './strecke.js';

const SEITEN = [['jetzt', 'Jetzt'], ['fenster', 'Fenster'], ['tacho', 'Tacho'], ['gegen', 'Gegenzug']];
/** So weit voraus wird Sehenswertes geladen. */
const VORAUS_M = 120_000;
/** So lange vor der Ankunft am Umstieg erscheint das Radar. */
const RADAR_AB_MS = 20 * 60_000;
/** So weit voraus werden Gegenzüge gesucht. */
const GEGEN_MS = 25 * 60_000;
const SEITE_KEY = 'train-maxxing:begleiter-seite';
const GESEHEN_KEY = 'train-maxxing:gegenzuege';
const WAGEN_KEY = 'train-maxxing:wagen';

const uhr = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const lies = (speicher, key, sonst) => { try { return JSON.parse(speicher.getItem(key)) ?? sonst; } catch { return sonst; } };
const merke = (speicher, key, wert) => { try { speicher.setItem(key, JSON.stringify(wert)); } catch { /* dann ohne */ } };
const bild = (cls, svg) => { const d = el('div', cls); d.innerHTML = svg; return d; };
/** Zahl mit Beschriftung, wie überall im Begleiter. */
const wert = (label, text, cls = '') => {
  const d = el('div', `begl__wert ${cls}`.trim());
  d.append(el('small', null, label), el('strong', null, text));
  return d;
};
const zeile = (...kinder) => { const d = el('div', 'begl__karte begl__zwei'); d.append(...kinder); return d; };

let seite = 'jetzt';
let offen = false;
/** Je Abschnitt: Fahrweg, Höhen, Tunnel, Sehenswertes, Gegenzüge. */
let daten = new Map();
let spitze = 0;
let gesehen = [];
/** Welche Reise zu `daten` und `spitze` gehört. */
let reise = null;
/** Wurde das GPS hier eingeschaltet? Dann steht hier auch, woran es scheitert. */
let gpsGefragt = false;

// --- Stand der Verfolgung ---------------------------------------------------

const zeitVon = (e, art) => LiveTracker.legTime(e, art)?.at ?? NaN;

/** Die Verfolgung, übersetzt für assistent.js. */
export function standVon(t) {
  const zuege = t.legs.map((e) => {
    const { leg } = e;
    return {
      label: trainLabel(leg), ab: zeitVon(e, 'departure'), an: zeitVon(e, 'arrival'),
      von: leg.from?.name || '', nach: leg.to?.name || '',
      gleisAb: leg.from?.platformReal || leg.from?.platform || null, gleisAbPlan: leg.from?.platform || null,
      gleisAn: leg.to?.platformReal || leg.to?.platform || null, gleisWort: gleisWort(leg, true),
      seite: leg.to?.exitSide || null, wegMin: typeof leg.transferWalkSec === 'number' ? transferWalkMin(leg) : null,
    };
  });
  const erster = t.journey.legs?.[0];
  const fussweg = erster?.mode === 'walk' && erster.durationMin > 0 ? { min: erster.durationMin } : null;
  let problem = null;
  const r = t.risk;
  if (r && (r.status === 'missed' || r.status === 'cancelled')) {
    const n = t.taktFor === r.key ? t.taktNext : null;
    const da = t.optionsFor === r.key;
    const o = da ? t.openOptions()[0] : null;
    const z = o?.legs?.find((l) => l.mode === 'train');
    problem = {
      status: r.status, index: r.legIndex,
      ersatz: n ? { label: r.train, ab: Date.parse(n.real || n.planned), gleis: n.platform }
        : z ? { label: trainLabel(z), ab: Date.parse(z.departureReal || z.departure), gleis: z.from?.platformReal || z.from?.platform } : null,
      suche: o || t.choice?.options?.length ? 'auswahl'
        : t.optionsFailed && !t.optionsLoading ? 'fehler'
          : !da || t.choice?.loading ? 'laeuft' : null,
    };
  }
  return { zuege: zuege.filter((z) => Number.isFinite(z.ab) && Number.isFinite(z.an)), fussweg, problem, beendet: t.arrivedAt() != null };
}

/**
 * Wo man gerade ist: der Abschnitt, sein Fahrweg, die Meter darauf und um
 * wie viel die Rechnung (GPS, Verspätung unterwegs) vom Fahrplan abweicht.
 */
function lage(now = Date.now()) {
  const faehrt = live.currentEntry();
  const entry = faehrt || live.legs.find((e) => zeitVon(e, 'departure') > now);
  if (!entry) return null;
  let d = daten.get(entry.leg);
  if (!d) daten.set(entry.leg, d = { orte: [], felder: new Set(), fehler: 0 });
  if (!d.weg || now - d.wegAm > 10_000 || d.linie !== entry.leg.geometry) {
    if (d.linie !== entry.leg.geometry) d.strecke = null;
    d.linie = entry.leg.geometry;
    d.weg = live.fahrwegVon(entry);
    d.wegAm = now;
    d.liste = null;
  }
  if (!d.weg || d.weg.marken.length < 2) return null;
  if (!faehrt) return { entry, d, weg: d.weg, s: 0, versatz: 0, faehrt: false };
  live.glidePosition();
  const plan = soWeit(d.weg, now);
  const s = live.gleiter?.gezeigt ?? plan;
  const da = Math.abs(s - plan) < 100 ? now : zeitBei(d.weg, s);
  const versatz = da == null || Math.abs(now - da) > 15 * 60_000 ? 0 : now - da;
  return { entry, d, weg: d.weg, s, versatz, faehrt: true };
}

/** Tunnel des Abschnitts auf der eigenen Linie, sobald sie geladen sind. */
const tunnelVon = (l) => (l.d.strecke?.tunnels ? (l.d.tunnel ??= tunnelAuf(l.weg.mass, l.d.strecke.tunnels)) : []);

/**
 * Das Höhenprofil: das Gleis als Linie, gefahren in Rot. Im Tunnel ist sie
 * gestrichelt, und der Berg steht darüber.
 */
function profilSvg({ mass }, s, gelaende, gleis, tunnel) {
  const BREITE = 244;
  const N = 120;
  const L = mass.laenge;
  const hoch = (x) => hoeheBei(gleis, L, x);
  const tief = Math.min(...gleis);
  const spann = Math.max(60, Math.max(...gleis) - tief);
  const sicht = tunnelImProfil(tunnel, (L / BREITE) * 4);
  const drueber = (x) => (sicht.some((t) => x > t.von && x < t.bis) ? Math.max(0, hoeheBei(gelaende, L, x) - hoch(x)) : 0);
  const stellen = Array.from({ length: N + 1 }, (_, i) => (L * i) / N);
  // Hohe Berge über tiefen Tunneln (Gotthard) werden gestaucht, sonst bliebe vom Gleis nur ein Strich am Boden.
  const gipfel = Math.max(0, ...stellen.map((x) => hoch(x) + drueber(x) - tief - spann));
  const oben = Math.min(gipfel, spann * 0.8);
  const stauch = gipfel > oben ? oben / gipfel : 1;
  const y = (m) => 68 - (m / (spann + oben)) * 60;
  const punkt = (x, m) => `${((x / L) * BREITE).toFixed(1)} ${y(m).toFixed(1)}`;
  const linie = (von, bis) => { const n = Math.max(2, Math.ceil(((bis - von) / L) * N));
    return `M${Array.from({ length: n + 1 }, (_, i) => von + ((bis - von) * i) / n).map((x) => punkt(x, hoch(x) - tief)).join(' L')}`; };
  const berg = sicht.map((t) => { const n = Math.max(4, Math.ceil(((t.bis - t.von) / L) * N));
    const xs = Array.from({ length: n + 1 }, (_, i) => t.von + ((t.bis - t.von) * i) / n);
    return `<path d="M${xs.map((x) => punkt(x, hoch(x) - tief + drueber(x) * stauch)).join(' L')} L${xs.reverse().map((x) => punkt(x, hoch(x) - tief)).join(' L')}Z" fill="var(--text-muted)" fill-opacity="0.45"/>`; }).join('');
  // Offene Strecke und Tunnel im Wechsel, am Zug geteilt in gefahren und kommend.
  const grenzen = [0, ...sicht.flatMap((t) => [t.von, t.bis]), L];
  const teile = grenzen.slice(1).map((bis, i) => ({ von: grenzen[i], bis, drin: i % 2 === 1 })).filter((t) => t.bis > t.von);
  const strich = (von, bis, drin, da) => (bis - von < 1 ? '' : `<path d="${linie(von, bis)}" fill="none" stroke="var(${da ? '--accent' : '--text-muted'})" stroke-width="${da ? 3 : 2}" stroke-linejoin="round"${drin ? ' stroke-dasharray="2.4 2.4"' : ' stroke-linecap="round"'}/>`);
  const [px, py] = punkt(s, hoch(s) - tief).split(' ');
  return { sicht: sicht.length, svg: `<svg viewBox="0 0 ${BREITE} 84" aria-hidden="true"><path d="${linie(0, L)} V84 H0Z" fill="var(--surface-raise)"/>${berg}`
    + teile.map((t) => strich(Math.max(t.von, s), t.bis, t.drin, false) + strich(t.von, Math.min(t.bis, s), t.drin, true)).join('')
    + `<circle cx="${px}" cy="${py}" r="6" fill="var(--accent)" stroke="#fff" stroke-width="2.4"/></svg>` };
}

function ladeStrecke(l) {
  const { d } = l;
  if (!(d.linie?.length > 1) || d.streckeLaedt || Date.now() < (d.streckeAb || 0)) return;
  const linie = d.linie;
  // Zwei Quellen, zwei Aufrufe: die Tunnel dauern manchmal, die Höhen nie.
  const offen = ['heights', 'tunnels'].filter((k) => !d.strecke?.[k]);
  if (!offen.length) return;
  d.streckeLaedt = true;
  const l180 = kodiere(duenner(linie, 180));
  Promise.all(offen.map((k) => api.route(l180, k === 'heights' ? 'hoehen' : 'tunnel').then((r) => {
    if (d.linie !== linie || !r[k]) return;
    d.strecke = { ...d.strecke, [k]: r[k] };
    d.gleis = null;
    if (k === 'tunnels') { d.tunnel = null; d.liste = null; }
    zeichne();
  }).catch(() => {}))).finally(() => {
    d.streckeLaedt = false;
    d.streckeAb = Date.now() + 90_000;
    zeichne();
  });
}

function ladeOrte(l) {
  const { d, weg, s } = l;
  if (d.orteLaedt || Date.now() < (d.orteAb || 0)) return;
  const fehlt = felder(weg.mass, s, Math.min(weg.mass.laenge, s + VORAUS_M), 30).filter((f) => !d.felder.has(f)).slice(0, 8);
  if (!fehlt.length) return;
  d.orteLaedt = true;
  api.sights(fehlt).then((r) => {
    d.orte.push(...(r.sights || []));
    for (const f of fehlt) if (!(r.missing || []).includes(f)) d.felder.add(f);
    if (r.missing?.length) d.orteAb = Date.now() + 60_000;
    d.liste = null;
  }).catch(() => { d.orteAb = Date.now() + 60_000; })
    .finally(() => { d.orteLaedt = false; zeichne(); });
}

function ladeGegenzuege(l) {
  const { d, weg, s } = l;
  const now = Date.now();
  if (d.gegenLaedt || now < (d.gegenAb || 0)) return;
  d.gegenLaedt = true;
  // Wer einem in 25 Minuten begegnet, ist jetzt noch doppelt so weit weg.
  const bis = Math.min(weg.mass.laenge, soWeit(weg, now + 2 * GEGEN_MS));
  let [sued, west, nord, ost] = ausschnitt(weg.mass, s, bis, 0.3);
  if (nord - sued > 3.4) { const m = (nord + sued) / 2; sued = m - 1.7; nord = m + 1.7; }
  if (ost - west > 4.8) { const m = (ost + west) / 2; west = m - 2.4; ost = m + 2.4; }
  api.encounters([sued, west, nord, ost]).then((r) => { d.gegen = r; d.gegenAb = Date.now() + 90_000; d.gegenFehler = false; })
    .catch(() => { d.gegenAb = Date.now() + 60_000; d.gegenFehler = true; })
    .finally(() => { d.gegenLaedt = false; zeichne(); });
}

// --- Seite "Jetzt" ------------------------------------------------------------

function seiteJetzt(now) {
  const s = naechsterSchritt(standVon(live), now);
  if (!s) return [el('p', 'begl__hin', 'Diese Fahrt hat keine Züge.')];
  const out = [];
  const held = el('div', `begl__held is-${s.ton}`);
  held.append(bild('begl__zeichen', schrittSvg(s.art)), el('small', null, s.klein), el('b', null, s.gross), el('p', null, s.text));
  out.push(held);
  if (s.art === 'warnung') out.push(...auswahl());

  const entry = live.legs[s.index];
  if (s.art === 'gleis') {
    // Angekommen: ab hier zählt der Weg im Bahnhof.
    const umstieg = umstiegKarte(s.index);
    if (umstieg) out.push(umstieg);
    const plan = wagenKarte(entry);
    if (plan) out.push(plan);
    const tipp = tippKarte(entry, true);
    if (tipp) out.push(tipp);
    const felder2 = [wert('Abfahrt in', spanne(Math.max(0, s.bis - now)))];
    const vorher = live.legs[s.index - 1];
    if (vorher && entry.leg.transferWalkSec) felder2.push(wert('Weg dorthin', `${transferWalkMin(entry.leg)} min`));
    else felder2.push(wert('Abfahrt um', uhr(s.bis)));
    out.push(zeile(...felder2));
  }
  if (s.art === 'sitzen' || s.art === 'aussteigen') {
    const tipp = tippKarte(entry, false);
    if (tipp) out.push(tipp);
  }
  const radar = radarKarte(now);
  if (radar) out.push(radar);
  else if (s.art === 'sitzen' || s.art === 'aussteigen') {
    const n = live.legs[s.index + 1];
    const c = n && missChance(live.journey, n.leg);
    if (n) {
      const luft = Math.round((zeitVon(n, 'departure') - zeitVon(entry, 'arrival')) / 60_000);
      const karte = zeile(wert('Umsteigezeit', `${luft} min`, luft < transferWalkMin(n.leg) ? 'is-schlecht' : ''));
      if (c && c.rate != null) {
        const p = Math.round((1 - c.chance) * 100);
        karte.append(wert('Das schaffst du', `${p} %`, p >= 80 ? 'is-gut' : p >= 50 ? 'is-knapp' : 'is-schlecht'));
      } else karte.append(wert('Weiter mit', trainLabel(n.leg)));
      out.push(karte);
    }
  }
  if (s.danach.length) {
    const ul = el('ul', 'begl__liste');
    for (const d of s.danach.slice(0, 5)) { const li = el('li'); li.append(el('b', null, uhr(d.t)), el('span', null, d.text)); ul.append(li); }
    out.push(el('h4', null, 'Danach'), ul);
  }
  return out;
}

/** Die Alternativen aus dem Reisen-Tab, zum Übernehmen gleich hier. */
function auswahl() {
  const r = live.risk;
  const out = [];
  const dazu = (titel, liste) => {
    // Mit der neuen Route gilt sofort ein anderer nächster Schritt.
    liste.addEventListener('click', () => pruefe());
    out.push(el('h4', null, titel), liste);
  };
  const offene = live.optionsFor === r?.key ? live.openOptions() : [];
  if (offene.length) {
    const liste = el('div', 'live__options');
    for (const opt of offene) liste.append(live.renderOption(opt));
    dazu('Deine Möglichkeiten', liste);
  }
  if (live.rights()?.trainChoice && live.choice?.options?.length) dazu('Früher ans Ziel', live.renderChoice());
  return out;
}

/** Der Lageplan je Umstieg, damit Zoom und Ebene beim Zeichnen bleiben. */
let umstiegPlan = null;
/** Schon vor der Ankunft geholt: im Bahnhof ist das Netz oft schlecht. */
let planGeholt = '';

function planFuer(i) {
  const [a, b] = [live.legs[i - 1]?.leg, live.legs[i]?.leg];
  if (!a || !b) return null;
  const key = [i, b.from?.id, a.to?.platformReal || a.to?.platform, b.from?.platformReal || b.from?.platform].join('|');
  // Eine Kopie: aufgeklappt sein soll er hier, nicht auch im Reisen-Tab.
  const baue = () => { const leg = { ...b, _xferOpen: true }; return renderTransferPlan({ legs: [a, leg] }, leg, { loadPlatforms }); };
  return { key, baue };
}

/** Dieselbe Umstiegskarte wie im Streckenverlauf (render/transfers.js). */
function umstiegKarte(i) {
  const p = planFuer(i);
  if (!p) return null;
  const da = umstiegPlan;
  // Kam die Antwort, während eine andere Seite offen war, fehlt die Karte:
  // sie baut sich nur, wenn sie zu sehen ist.
  const leer = da?.box && !da.box.isConnected && da.box.querySelector('.xfer__map') && !da.box.querySelector('.map__viewport');
  if (da?.key !== p.key || da.reise !== live.journey || leer) umstiegPlan = { key: p.key, reise: live.journey, box: p.baue() };
  return umstiegPlan.box;
}

const ohneNull = (n) => String(n ?? '').trim().replace(/^0+/, '');

/** Die Wagenreihung am Einstieg. Fehlt sie noch, wird sie geholt, kurz vor der Abfahrt öfter. */
function reihungVon(entry) {
  const { leg } = entry;
  const now = Date.now();
  if (!entry.reihung && now > (entry.reihungAb || 0)) {
    entry.reihungAb = now + (zeitVon(entry, 'departure') - now > 3600_000 ? 900_000 : 120_000);
    loadSequence({ eva: String(leg.from.id), cat: String(leg.category).trim().toUpperCase(), num: String(leg.trainNumber), time: leg.departure })
      .then((r) => { entry.reihung = r?.sequence || null; zeichne(); }).catch(() => {});
  }
  return entry.reihung;
}

/** Je Zug ein eigener Wagen: im ICE 514 die 5, im Anschluss die 24. */
let meineWagen = {};
const zugVon = ({ leg }) => `${leg.category || ''}${leg.trainNumber || ''}|${String(leg.departure || '').slice(0, 10)}`;
const wagenIn = (entry) => meineWagen[zugVon(entry)] || '';

/** Die Wagen zum Auswählen, nach Nummer: [{ n, text }]. Ohne Loks und abgesperrte Wagen. */
export function wagenListe(seq) {
  const je = new Map();
  for (const v of seq?.vehicles || []) {
    const n = ohneNull(v.n);
    if (!n || v.loco || v.closed || je.has(n)) continue;
    const klasse = v.classUnknown ? '' : v.first && v.second ? '1./2. Klasse' : v.first ? '1. Klasse' : v.second ? '2. Klasse' : '';
    je.set(n, { n, text: [n, klasse, v.dining ? 'Bistro' : ''].filter(Boolean).join(' · ') });
  }
  return [...je.values()].sort((a, b) => a.n - b.n);
}

/**
 * "Dein Wagen" für den nächsten Zug, in den man steigt. Ist seine Reihung
 * bekannt, stehen nur seine Wagen zur Wahl, sonst ein Feld zum Eintippen.
 */
function wagenWahl(now) {
  const entry = seite === 'jetzt' ? live.legs.find((e) => zeitVon(e, 'departure') > now && hatReihung(e.leg, e.leg.from?.id)) : null;
  const seq = entry && reihungVon(entry);
  const liste = wagenListe(seq);
  // Reihung da, aber ohne Nummern (Niederlande): dann gibt es nichts zu wählen.
  wagenZeile.hidden = !entry || Boolean(seq && !liste.length);
  if (wagenZeile.hidden) return;
  const zug = zugVon(entry);
  const nr = wagenIn(entry);
  // Nur bei Änderungen neu bauen: sonst klappt die offene Auswahl jede Sekunde zu.
  const stand = [zug, liste.map((w) => w.text).join()].join();
  if (wagenZeile.dataset.stand === stand) return;
  wagenZeile.dataset.stand = stand;
  const setze = (wert) => { meineWagen = { ...meineWagen, [zug]: wert }; merke(sessionStorage, WAGEN_KEY, meineWagen); zeichne(); };
  let feld;
  if (liste.length) {
    feld = el('select');
    feld.append(new Option('wählen', ''));
    // Reserviert, aber der Zug fährt heute anders: nicht stillschweigend vergessen.
    if (nr && !liste.some((w) => w.n === ohneNull(nr))) feld.append(new Option(`${nr} (nicht im Zug)`, nr));
    for (const w of liste) feld.append(new Option(w.text, w.n));
    feld.value = liste.some((w) => w.n === ohneNull(nr)) ? ohneNull(nr) : nr;
    feld.addEventListener('change', () => setze(feld.value));
  } else {
    feld = el('input');
    Object.assign(feld, { type: 'text', inputMode: 'numeric', maxLength: 3, placeholder: 'z. B. 24', value: nr });
    feld.addEventListener('input', () => { feld.value = feld.value.replace(/\D/g, ''); setze(feld.value); });
  }
  wagenZeile.replaceChildren(el('span', null, `Dein Wagen im ${trainLabel(entry.leg)}`), feld);
}

/** Wo der eigene Wagen hält - oder, ohne Wagennummer, der ganze Zug. */
function wagenKarte(entry) {
  const { leg } = entry;
  if (!hatReihung(leg, leg.from?.id)) return null;
  const seq = reihungVon(entry);
  const wagen = (seq?.vehicles || []).filter((v) => !v.loco && v.sector);
  if (!wagen.length || !seq.sectors?.length) return null;
  const nr = wagenIn(entry);
  const meiner = nr ? wagen.find((v) => ohneNull(v.n) === ohneNull(nr)) : null;
  const an = new Set((meiner ? [meiner] : wagen).map((v) => v.sector));
  const box = el('div', 'begl__karte');
  const kopf = el('div', 'begl__zeile');
  kopf.append(el('small', null, meiner ? `Dein Wagen ${nr} hält bei` : nr ? `Wagen ${nr} gibt es in diesem Zug nicht` : 'Der Zug hält bei'),
    el('strong', null, meiner ? meiner.sector : ''));
  const reihe = el('div', 'begl__abs');
  for (const x of seq.sectors) reihe.append(el('span', an.has(x.name) ? 'is-an' : null, x.name));
  box.append(kopf, reihe);
  return box;
}

/**
 * WAGEN-TIPP: in welchem Wagen man am Ausstieg an der Treppe steht. Vor dem
 * Einsteigen steht dabei, wo dieser Wagen hier hält.
 */
function tippKarte(entry, einsteigen) {
  const p = tippFrage(live.journey, entry.leg, state?.travelClass === 1 ? 1 : 2);
  if (!p) return null;
  const tip = tippGemerkt(p);
  if (tip === undefined) holeTipp(p).then(() => zeichne());
  const s = tippSatz(tip, Boolean(p.to));
  if (!s) return null;
  const box = el('div', 'begl__karte begl__tipp');
  const nr = wagenIn(entry);
  const hier = einsteigen && s.wagen ? (entry.reihung?.vehicles || []).find((v) => v.n === s.wagen)?.sector : '';
  box.append(el('small', null, `Zum Aussteigen in ${entry.leg.to?.name || ''}`), el('strong', null, s.titel),
    el('p', null, nr && ohneNull(s.wagen) === ohneNull(nr) ? 'Du sitzt schon richtig.' : `${s.text}${hier ? `. Hier steht er in Abschnitt ${hier}` : ''}.`));
  return box;
}

/**
 * ANSCHLUSS-RADAR: der eigene Zug und der Anschluss laufen auf den
 * Umsteigebahnhof zu. Nur in den letzten 20 Minuten vor dem Umstieg - davor
 * wären beide irgendwo.
 */
function radarKarte(now) {
  const ein = live.currentEntry();
  const i = ein ? live.legs.indexOf(ein) : live.legs.findIndex((e) => zeitVon(e, 'departure') > now) - 1;
  const [a, b] = [live.legs[i], live.legs[i + 1]];
  if (!a || !b) return null;
  const [an, ab] = [zeitVon(a, 'arrival'), zeitVon(b, 'departure')];
  if (!(now > an - RADAR_AB_MS && now < ab)) return null;
  const ort = [b.leg.from?.lat, b.leg.from?.lon];
  if (!ort.every(Number.isFinite)) return null;
  const p = planFuer(i + 1);
  if (now < an && p && planGeholt !== p.key) { planGeholt = p.key; p.baue(); }
  // Nach der Ankunft zeigt der Lageplan den Weg, das Radar hat ausgedient.
  if (now >= an) {
    const box = el('div', 'begl__radar');
    box.append(...umstiegZeiten(a, b, an, ab, now));
    return box;
  }

  const ich = ein ? live.glidePosition() : { lat: ort[0], lon: ort[1] };
  const zug = anschlussZug(b, now);
  const weit = Math.max(4000, ...[ich && [ich.lat, ich.lon], zug?.ort].filter(Boolean).map((p) => metresBetween(p, ort)));
  const kx = Math.cos((ort[0] * Math.PI) / 180);
  const f = 104 / (weit / 111_195);
  const px = ([lat, lon]) => [138 + (lon - ort[1]) * kx * f, 122 - (lat - ort[0]) * f];
  const linie = (pts, farbe, extra = '') => {
    const d = (pts || []).map(px).filter(([x, y]) => x > -300 && x < 580 && y > -300 && y < 560);
    return d.length > 1 ? `<path d="M${d.map((p) => p.map((v) => v.toFixed(1)).join(' ')).join(' L')}" fill="none" stroke="${farbe}" stroke-width="4" stroke-linejoin="round" ${extra}/>` : '';
  };
  const pfeil = (p, kurs, farbe) => {
    const [x, y] = px(p);
    return `<path d="${PFEIL}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${Math.round(kurs || 0)}) scale(.85)" fill="${farbe}" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/>`;
  };
  // Die Richtung über gut sechs Bildpunkte: über ein paar hundert Meter
  // gemessen drehte jede Zacke der Linie den Pfeil, auch ganz herum.
  const strecke = Math.max(400, (weit / 104) * 6);
  const peil = (p, q) => (Math.atan2((q[1] - p[1]) * kx, q[0] - p[0]) * 180) / Math.PI;
  let svg = '<svg viewBox="0 0 276 244" aria-hidden="true">';
  for (const r of [34, 68, 104]) svg += `<circle cx="138" cy="122" r="${r}" fill="none" stroke="var(--text)" stroke-opacity=".1"/>`;
  svg += linie(b.leg.geometry, 'var(--text-muted)', 'stroke-opacity=".6"') + linie(zug?.linie, 'var(--purple)') + linie(a.leg.geometry, 'var(--accent)');
  svg += '<circle cx="138" cy="122" r="7" fill="var(--surface)" stroke="var(--text)" stroke-width="3"/>';
  if (zug?.ort && metresBetween(zug.ort, ort) > weit * 0.06) svg += pfeil(zug.ort, zug.kurs(strecke) ?? peil(zug.ort, ort), 'var(--purple)');
  if (ein && ich) svg += pfeil([ich.lat, ich.lon], typeof ich.kurs === 'function' ? ich.kurs(strecke) : peil([ich.lat, ich.lon], ort), 'var(--accent)');
  svg += ortsname(b.leg.from?.name || '', [a.leg.geometry, zug?.linie, b.leg.geometry].map((l) => (l || []).map(px)), [ein && ich && [ich.lat, ich.lon], zug?.ort].filter(Boolean).map(px));
  const box = el('div', 'begl__radar');
  const karte = bild('begl__karte begl__karte--bild', `${svg}</svg>`);
  const namen = el('p', 'begl__legende');
  namen.append(el('span', 'is-ich', `du, ${trainLabel(a.leg)}`), el('span', 'is-er', `Anschluss, ${trainLabel(b.leg)}${zug?.text ? ` ${zug.text}` : ''}`));
  karte.append(namen);
  box.append(el('h4', null, `Umstieg in ${b.leg.from?.name || ''}`), karte, ...umstiegZeiten(a, b, an, ab, now));
  return box;
}

/**
 * Der Name am Umsteigebahnhof, auf der Seite, auf der am wenigsten Linie
 * und kein Zug liegt.
 */
export function ortsname(name, linien, zuege) {
  if (!name) return '';
  const breit = name.length * 7.6;
  const punkte = [];
  for (const l of linien) for (let i = 1; i < l.length; i++) {
    const [p, q] = [l[i - 1], l[i]];
    const n = Math.min(200, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 4));
    for (let k = 0; k <= n; k++) punkte.push([p[0] + ((q[0] - p[0]) * k) / (n || 1), p[1] + ((q[1] - p[1]) * k) / (n || 1)]);
  }
  let best = [Infinity, null];
  for (const [x, y, anker] of [[151, 127, 'start'], [125, 127, 'end'], [150, 108, 'start'], [150, 146, 'start'], [126, 108, 'end'], [126, 146, 'end']]) {
    const [x0, x1] = anker === 'start' ? [x, x + breit] : [x - breit, x];
    const drin = ([a, b], r) => a > x0 - r && a < x1 + r && b > y - 13 - r && b < y + 4 + r;
    const stoert = punkte.filter((p) => drin(p, 2)).length + zuege.filter((p) => drin(p, 11)).length * 100;
    if (stoert < best[0]) best = [stoert, [x, y, anker]];
  }
  const [x, y, anker] = best[1];
  return `<text x="${x}" y="${y}" text-anchor="${anker}" class="begl__ort">${name.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)}</text>`;
}

/** An, ab und wie viel Luft dazwischen ist. */
function umstiegZeiten(a, b, an, ab, now) {
  const luft = Math.floor((ab - Math.max(an, now)) / 60_000);
  const weg = transferWalkMin(b.leg);
  const ton = luft < 0 ? 'schlecht' : luft < weg ? 'schlecht' : luft < weg + 3 ? 'knapp' : 'gut';
  const zeiten = el('div', 'begl__karte');
  const oben = el('div', 'begl__zeile');
  oben.append(wert(now < an ? 'Du bist da' : 'Du bist da seit', uhr(an)), wert('Er fährt ab', uhr(ab), 'is-rechts'));
  const puffer = el('div', `begl__puffer is-${ton}`);
  puffer.style.setProperty('--luft', `${Math.max(4, Math.min(100, (luft / 15) * 100))}%`);
  puffer.append(el('span', null, luft < 0 ? `${-luft} min zu spät` : `${luft} min Luft`));
  zeiten.append(oben, puffer);
  const echt = LiveTracker.legTime(a, 'arrival')?.live && LiveTracker.legTime(b, 'departure')?.live;
  const satz = { gut: 'Das klappt.', knapp: 'Das wird knapp.', schlecht: luft < 0 ? 'Der Anschluss ist so nicht zu schaffen.' : 'Sehr eng, beeil dich.' }[ton];
  return [zeiten, el('p', `begl__satz is-${ton}`, `${satz}${echt ? '' : ' Gerechnet mit dem Fahrplan, Echtzeit fehlt.'}`)];
}

/** Der Anschlusszug vor seiner Ankunft am Umstieg, aus seinem Zuglauf gerechnet. */
function anschlussZug(b, now) {
  const run = b.data;
  if (!run?.stops?.length) return null;
  if (b.zulauf?.run !== run) {
    const halte = run.stops.filter((s) => s.lat != null && s.lon != null);
    const k = halte.findIndex((s) => String(s.id || '') === String(b.leg.from?.id || ' ') || s.name === b.leg.from?.name);
    const vor = halte.slice(0, k + 1);
    let weg = null;
    if (vor.length > 1) {
      const zeit = (s, art) => Date.parse(s[`${art}Real`] || s[art] || '');
      let linie = vor.map((s) => [s.lat, s.lon]);
      if (run.geometry?.length > 1) {
        const ziel = linie[linie.length - 1];
        let best = [Infinity, 0];
        run.geometry.forEach((p, i) => { const m = metresBetween(p, ziel); if (m < best[0]) best = [m, i]; });
        if (best[0] < 1500 && best[1] > 0) linie = run.geometry.slice(0, best[1] + 1);
      }
      weg = fahrweg(linie, vor.map((s, i) => ({ lat: s.lat, lon: s.lon, an: i ? zeit(s, 'arrival') : NaN, ab: zeit(s, 'departure') })));
    }
    b.zulauf = { run, k, weg };
  }
  const { k, weg } = b.zulauf;
  if (k === 0) return { text: 'beginnt hier' };
  if (!weg?.marken.length) return null;
  const s = soWeit(weg, now);
  const wo = (x) => { const { line, bei } = weg.mass; let j = 1; while (j < line.length - 1 && bei[j] < x) j++;
    const f = bei[j] > bei[j - 1] ? Math.max(0, Math.min(1, (x - bei[j - 1]) / (bei[j] - bei[j - 1]))) : 0;
    return [line[j - 1][0] + (line[j][0] - line[j - 1][0]) * f, line[j - 1][1] + (line[j][1] - line[j - 1][1]) * f]; };
  const rest = weg.mass.laenge - s;
  return { linie: weg.mass.line, ort: wo(s), kurs: (m) => kursBei(weg.mass, s, m),
    text: rest < 200 ? 'steht schon da' : `noch ${Math.max(1, Math.round(rest / 1000))} km weg` };
}

// --- Seite "Fenster" -------------------------------------------------------------

function seiteFenster(now, l) {
  if (!l) return [el('p', 'begl__hin', 'Sobald ein Zug mit bekannter Strecke kommt, steht hier, was unterwegs zu sehen ist.')];
  ladeStrecke(l);
  ladeOrte(l);
  const tunnel = tunnelVon(l);
  l.d.liste ??= sehenswertes(l.weg, l.d.orte, tunnel);
  const wann = (t) => t + l.versatz - now;
  const vor = l.d.liste.filter((o) => wann(o.t) > -60_000);
  const out = [];
  const naechster = vor[0];
  if (!naechster) {
    out.push(bild('begl__bild', fensterSvg(null, 'rechts')), el('p', 'begl__hin', l.d.orteLaedt ? 'Sehe nach, was an deiner Strecke liegt …'
      : l.d.orteAb > now && !l.d.felder.size ? 'Die Quelle antwortet gerade nicht. Neuer Versuch in einer Minute.'
        : 'Auf den nächsten Kilometern ist nichts Bekanntes verzeichnet.'));
    return out;
  }
  const rest = wann(naechster.t);
  const jetztDa = rest < 45_000;
  const wo = naechster.seite === 'mitte' ? 'auf deiner Strecke' : naechster.seite;
  const blick = bild('begl__bild', fensterSvg(naechster.kind, naechster.seite));
  const schild = el('span', 'begl__schild', naechster.name);
  const [sx, sy] = schildOrt(naechster.kind, naechster.seite);
  schild.style.left = `${sx.toFixed(1)}%`;
  schild.style.bottom = `${(100 - sy).toFixed(1)}%`;
  blick.append(schild);
  out.push(blick);
  const gross = el('div', 'begl__gross');
  gross.append(el('small', null, !l.faehrt ? `${spanne(naechster.t - zeitVon(l.entry, 'departure'))} nach der Abfahrt, ${wo}`
    : jetztDa ? `Jetzt ${wo}` : `In ${spanne(rest)} ${wo}`),
  el('b', null, naechster.name), el('p', null, [naechster.text, naechster.ab > 1500 ? `${Math.round(naechster.ab / 1000)} km entfernt` : null].filter(Boolean).join(' · ')));
  out.push(gross);

  const seiten = el('div', 'begl__seiten');
  seiten.append(el('span', 'l', 'links'), el('span', 'r', 'rechts'));
  const punkte = [...vor.slice(0, 9).map((o) => ({ ...o, orte: true })),
    ...tunnel.filter((t) => t.bis > l.s && t.bis - t.von > 800).map((t) => ({ s: t.von, t: zeitBei(l.weg, t.von), tunnel: t }))]
    .filter((p) => p.t != null).sort((x, y) => x.t - y.t).slice(0, 10);
  for (const p of punkte) {
    const min = !l.faehrt ? uhr(p.t) : wann(p.t) < 45_000 ? 'jetzt' : spanne(wann(p.t));
    if (p.tunnel) {
      seiten.append(el('div', 'm', `${p.tunnel.name || 'Tunnel'}, ${((p.tunnel.bis - p.tunnel.von) / 1000).toFixed(1).replace('.', ',')} km`));
      continue;
    }
    if (p.seite === 'mitte') { seiten.append(el('div', 'm is-bruecke', `${p.name}, ${min}`)); continue; }
    const d = el('div', p.seite === 'links' ? 'l' : 'r');
    d.append(el('b', null, p.name), el('small', null, min));
    seiten.append(d);
  }
  out.push(seiten, el('p', 'begl__quelle', 'Ob gerade ein Haus oder Wald davorsteht, weiß die App nicht. Daten: Wikidata, OpenStreetMap.'));
  return out;
}

// --- Seite "Tacho" ----------------------------------------------------------------

const TACHO_MAX = 320;
function tachoSvg(kmh) {
  const an = Math.max(0, Math.min(1, (kmh ?? 0) / TACHO_MAX));
  const bogen = 'M53.1 171 A98 98 0 1 1 222.9 171';
  let marken = '';
  for (let v = 0; v <= TACHO_MAX; v += 80) {
    const w = ((150 + (240 * v) / TACHO_MAX) * Math.PI) / 180;
    marken += `<text x="${(138 + 76 * Math.cos(w)).toFixed(1)}" y="${(126 + 76 * Math.sin(w)).toFixed(1)}" text-anchor="middle" class="begl__skala">${v}</text>`;
  }
  return `<svg viewBox="0 0 276 190" aria-hidden="true"><path d="${bogen}" pathLength="100" fill="none" stroke="var(--surface-raise)" stroke-width="15" stroke-linecap="round"/>`
    + (kmh != null ? `<path d="${bogen}" pathLength="100" fill="none" stroke="var(--accent)" stroke-width="15" stroke-linecap="round" stroke-dasharray="${(an * 100).toFixed(1)} 200"/>` : '')
    + `${marken}<text x="138" y="134" text-anchor="middle" class="begl__tempo">${kmh == null ? '–' : Math.round(kmh)}</text>`
    + '<text x="138" y="158" text-anchor="middle" class="begl__einheit">km/h</text></svg>';
}

/** Tempo aus dem GPS, nur frisch - sonst null. */
function tempo(now) {
  const p = live.gps ? live.position : null;
  return p && Number.isFinite(p.v) && now - (p.at || 0) < 20_000 ? p.v * 3.6 : null;
}

function seiteTacho(now, l) {
  const kmh = tempo(now);
  const out = [bild('begl__tacho', tachoSvg(kmh))];
  if (kmh == null) {
    const plan = l?.faehrt ? tempoLautPlan(l.weg, now) * 3.6 : 0;
    out.push(el('p', 'begl__hin', live.gps ? 'Warte auf das Tempo vom GPS. Im Zug geht es am Fenster am schnellsten.'
      : gpsGefragt && live.error ? live.error : `Das Tempo misst das GPS deines Geräts.${plan > 20 ? ` Laut Fahrplan sind es hier im Mittel ${Math.round(plan / 5) * 5} km/h.` : ''}`));
  }
  if (!l) return out;
  ladeStrecke(l);
  const { mass } = l.weg;
  const tunnel = tunnelVon(l);
  const h = l.d.strecke?.heights;
  if (h?.length) {
    const gleis = (l.d.gleis ??= gleisHoehen(h, mass.laenge, tunnel));
    const karte = el('div', 'begl__karte');
    const kopf = el('div', 'begl__zeile');
    kopf.append(el('small', null, 'Höhe über dem Meer'), el('small', null, `jetzt ${Math.round(hoeheBei(gleis, mass.laenge, l.s))} m`));
    const p = profilSvg(l.weg, l.s, h, gleis, tunnel);
    karte.append(kopf, bild('begl__hoehe', p.svg));
    const enden = el('div', 'begl__zeile');
    enden.append(el('small', null, l.entry.leg.from?.name || ''), el('small', null, l.entry.leg.to?.name || ''));
    karte.append(enden);
    if (tunnel.length) {
      const km = tunnel.reduce((n, t) => n + t.bis - t.von, 0) / 1000;
      karte.append(el('small', `begl__tunnel${p.sicht ? ' is-strich' : ''}`,
        `${tunnel.length === 1 ? 'Ein Tunnel' : `${tunnel.length} Tunnel`}, ${tunnel.length === 1 ? '' : 'zusammen '}${km.toFixed(km < 10 ? 1 : 0).replace('.', ',')} km`));
    } else if (!l.d.strecke.tunnels) {
      karte.append(el('small', 'begl__tunnel', l.d.streckeLaedt ? 'Tunnel werden geladen …' : 'Tunnel sind gerade nicht abrufbar.'));
    }
    out.push(karte);
  } else if (l.d.streckeLaedt) out.push(el('p', 'begl__hin', 'Höhenprofil wird geladen …'));

  const drin = tunnel.find((t) => l.s >= t.von && l.s <= t.bis);
  const dann = tunnel.find((t) => t.von > l.s && t.bis - t.von > 300);
  const laenge = (t) => `${((t.bis - t.von) / 1000).toFixed(1).replace('.', ',')} km`;
  if (drin) out.push(zeile(wert('Im Tunnel', drin.name || 'Tunnel'), wert('Noch', spanne((zeitBei(l.weg, drin.bis) ?? now) + l.versatz - now))));
  else if (dann) {
    const t = zeitBei(l.weg, dann.von);
    out.push(zeile(wert('Nächster Tunnel', dann.name || laenge(dann)), wert(l.faehrt ? 'in' : 'um', l.faehrt ? spanne(t + l.versatz - now) : uhr(t))));
  }

  if (l.faehrt) {
    let vorher = 0;
    for (const e of live.legs) { if (e === l.entry) break; vorher += daten.get(e.leg)?.weg?.mass.laenge ?? live.fahrwegVon(e)?.mass.laenge ?? 0; }
    const seitAb = (now - zeitVon(l.entry, 'departure')) / 1000;
    const drei = el('div', 'begl__drei');
    const kachel = (b, s) => { const d = el('div'); d.append(el('b', null, b), el('small', null, s)); return d; };
    drei.append(kachel(spitze > 0 ? String(Math.round(spitze)) : '–', 'Spitze km/h'),
      kachel(seitAb > 120 ? String(Math.round((l.s / seitAb) * 3.6)) : '–', 'Schnitt km/h'), kachel(String(Math.round((vorher + l.s) / 1000)), 'km gefahren'));
    out.push(drei);
  }
  out.push(el('p', 'begl__quelle', 'Höhen: Open-Meteo, Copernicus. Tunnel: OpenStreetMap.'));
  return out;
}

// --- Seite "Gegenzug" ----------------------------------------------------------------

function seiteGegen(now, l) {
  const out = [];
  if (!l?.faehrt) out.push(el('p', 'begl__hin', 'Während der Fahrt steht hier, welcher Zug dir als Nächstes entgegenkommt.'));
  else {
    ladeGegenzuege(l);
    const weg = l.versatz ? { ...l.weg, marken: l.weg.marken.map((m) => ({ ...m, t: m.t + l.versatz })) } : l.weg;
    // Der eigene Zug und seine Zwillinge stehen auch in der Liste - er kommt einem aber nie entgegen.
    const treffen = l.d.gegen ? begegnungen(weg, l.d.gegen, now - 5000, now + GEGEN_MS) : [];
    const b = treffen[0];
    if (b) {
      const rest = b.t - now;
      const seite2 = gegenzugSeite(naechsterHalt(l, now));
      const lang = Math.max(1, Math.round(200 / Math.max(20, b.tempo)));
      out.push(bild('begl__karte begl__karte--bild begl__treffen', '<svg viewBox="0 0 276 130" aria-hidden="true">'
        + '<path d="M0 52 H276 M0 112 H276" stroke="var(--border-strong)" stroke-width="3"/></svg>'));
      const buehne = out[0];
      const ihrer = bild('begl__zug begl__zug--er', zugSvg(modellVon(b.zug)));
      const meiner = bild('begl__zug begl__zug--ich', zugSvg(modellVon(l.entry.leg)));
      // Die letzten zwei Minuten fahren die Züge aufeinander zu.
      ihrer.style.setProperty('--x', `${Math.max(0, Math.min(1, rest / 120_000)) * 46}%`);
      buehne.append(ihrer, meiner);
      out.push(zeile(wert(rest < 60_000 ? `Schau ${seite2 ? `nach ${seite2}` : 'aus dem Fenster'}` : 'Der nächste kommt', rest < 4000 ? 'jetzt' : `in ${spanne(rest)}`, rest < 60_000 ? 'is-akzent' : ''),
        wert(`Bei ${Math.round((b.tempo * 3.6) / 10) * 10} km/h vorbei in`, `${lang} s`)));
      const ul = el('ul', 'begl__liste');
      for (const x of treffen.slice(0, 5)) ul.append(zugZeile(x.t, x.zug));
      out.push(el('h4', null, 'Kommt dir entgegen'), ul);
    } else {
      out.push(el('p', 'begl__hin', !l.d.gegen && l.d.gegenLaedt ? 'Suche Züge auf deiner Strecke …'
        : l.d.gegenFehler ? 'Die Zugpositionen sind gerade nicht erreichbar.' : 'In den nächsten Minuten kommt dir auf dieser Strecke kein Zug entgegen.'));
    }
    // Wer vorbei ist, kommt in die Liste - auch wenn man nicht hingeschaut hat.
    for (const x of treffen) {
      if (x.t > now) continue;
      const k = `${x.zug.name}|${x.zug.direction}`;
      if (gesehen.some((g) => g.k === k)) continue;
      const { name, category, line, trainNumber, direction } = x.zug;
      gesehen.unshift({ k, t: x.t, name, category, line, trainNumber, direction });
      merke(sessionStorage, GESEHEN_KEY, { reise: live.journey?.id ?? null, tag: new Date().toDateString(), liste: gesehen = gesehen.slice(0, 40) });
    }
  }
  if (gesehen.length) {
    const ul = el('ul', 'begl__liste');
    for (const g of gesehen.slice(0, 8)) ul.append(zugZeile(g.t, g));
    out.push(el('h4', null, 'Heute schon gesehen'), ul);
  }
  if (l?.faehrt) out.push(el('p', 'begl__quelle', 'Aus den Fahrplänen gerechnet, auf eine halbe Minute genau. Mit GPS genauer. Güterzüge kennt niemand.'));
  return out;
}

function zugZeile(t, zug) {
  const li = el('li');
  // trainLabel: "RB26" statt "RB RB26", "S1" statt "DBS S1".
  li.append(el('b', null, uhr(t)), el('span', null, `${trainLabel(zug)}${zug.direction ? ` nach ${zug.direction}` : ''}`));
  return li;
}

/** Grob, welcher Zug gezeichnet wird: nach Gattung, die Baureihe ist unbekannt. */
function modellVon(z) {
  const c = String(z.category || '').toUpperCase();
  return { ICE: 'ice3', IC: 'ic1', EC: 'ic1', ECE: 'astoro', RJ: 'railjet', RJX: 'railjet', NJ: 'nightjet', EN: 'nightjet', TGV: 'tgv', WB: 'westbahn' }[c] || 'regio';
}

function naechsterHalt(l, now) {
  const stops = l.entry.data?.stops || l.entry.leg.stops || [];
  return stops.find((s) => Date.parse(s.arrivalReal || s.arrival || '') > now) || l.entry.leg.to;
}

// --- Knopf und Fenster --------------------------------------------------------------

const knopf = el('button', 'begl-knopf');
const fenster = el('aside', 'begl');
const vorhang = el('div', 'begl-vorhang');
const inhalt = el('div', 'begl__inhalt');
const reiter = el('div', 'begl__reiter');
const gpsKnopf = el('button', 'btn begl__gps', 'GPS einschalten');
const wagenZeile = el('label', 'begl__wagen');

function zeichne() {
  if (!live?.journey) return;
  const now = Date.now();
  knopfText(now);
  ladeVor(now);
  if (!offen) return;
  const l = seite === 'jetzt' ? null : lage(now);
  const teile = { jetzt: () => seiteJetzt(now), fenster: () => seiteFenster(now, l), tacho: () => seiteTacho(now, l), gegen: () => seiteGegen(now, l) }[seite]();
  // Nur tauschen, was sich geändert hat: sonst blinkt jede Sekunde alles neu.
  teile.forEach((neu, i) => {
    const alt = inhalt.children[i];
    if (!alt) inhalt.append(neu);
    else if (alt !== neu && alt.outerHTML !== neu.outerHTML) alt.replaceWith(neu);
  });
  while (inhalt.children.length > teile.length) inhalt.lastElementChild.remove();
  gpsKnopf.hidden = !['tacho', 'gegen'].includes(seite) || live.gps;
  wagenWahl(now);
}

/** Auf dem Knopf steht das Wichtigste schon im zugeklappten Zustand. */
function knopfText(now) {
  const s = naechsterSchritt(standVon(live), now);
  const [oben, unten] = !s ? ['', ''] : {
    gleis: [live.legs[s.index]?.leg.from?.platformReal || live.legs[s.index]?.leg.from?.platform
      ? `Gl. ${live.legs[s.index].leg.from.platformReal || live.legs[s.index].leg.from.platform}` : 'Los', s.bis && spanne(Math.max(0, s.bis - now))],
    aussteigen: ['Raus', s.bis && spanne(Math.max(0, s.bis - now))],
    sitzen: ['noch', s.gross], warten: ['in', s.gross], gehen: ['Los in', s.gross], warnung: ['Achtung', 'Umstieg'], ziel: ['Da', ''],
  }[s.art];
  const schmal = knopf.classList.contains('is-schmal') ? ' is-schmal' : '';
  knopf.className = `begl-knopf is-${s?.ton || 'ruhig'}${schmal}`;
  const text = `${oben}|${unten}|${s?.art}`;
  if (knopf.dataset.text === text) return;
  knopf.dataset.text = text;
  knopf.replaceChildren(bild('begl-knopf__bild', schrittSvg(s?.art || 'warten')), el('b', null, oben), el('span', null, unten || ''));
  knopf.setAttribute('aria-label', `Reisebegleiter öffnen. ${s ? `${s.klein}: ${s.gross}` : ''}`);
}

/** Strecke und Sehenswertes schon laden, solange noch Netz da ist. */
let vorgeladen = 0;
function ladeVor(now) {
  if (now - vorgeladen < 15_000) return;
  vorgeladen = now;
  const l = lage(now);
  if (l?.weg) { ladeStrecke(l); ladeOrte(l); }
}

function setzeOffen(an, { fokus = true } = {}) {
  offen = an;
  fenster.classList.toggle('is-offen', an);
  fenster.inert = !an;
  vorhang.classList.toggle('is-offen', an);
  knopf.setAttribute('aria-expanded', String(an));
  if (an) zeichne();
  if (fokus) (an ? fenster.querySelector('.begl__zu') : knopf).focus({ preventScroll: true });
}

function setzeSeite(neu) {
  seite = SEITEN.some(([k]) => k === neu) ? neu : 'jetzt';
  merke(localStorage, SEITE_KEY, seite);
  for (const b of reiter.children) {
    const an = b.dataset.seite === seite;
    b.classList.toggle('is-active', an);
    b.setAttribute('aria-selected', String(an));
    b.tabIndex = an ? 0 : -1;
  }
  inhalt.replaceChildren();
  inhalt.scrollTop = 0;
  zeichne();
}

/** Erscheint und verschwindet mit der Verfolgung. */
function pruefe() {
  const da = Boolean(live.journey) && !live.journey.shared && live.legs.length > 0;
  if (live.journey !== reise) {
    // Dieselbe Fahrt umdisponiert behält, was zu ihren Zügen geladen ist.
    const legs = new Set(live.legs.map((e) => e.leg));
    daten = new Map([...daten].filter(([leg]) => legs.has(leg)));
    if (!da) spitze = 0;
    reise = live.journey;
  }
  if (knopf.hidden === da) {
    knopf.hidden = !da;
    if (!da && offen) setzeOffen(false, { fokus: false });
  }
  if (da) zeichne();
}

export function setupBegleiter() {
  const alt = lies(sessionStorage, GESEHEN_KEY, null);
  if (alt?.tag === new Date().toDateString()) gesehen = alt.liste || [];
  knopf.type = 'button';
  knopf.hidden = true;
  knopf.setAttribute('aria-expanded', 'false');
  knopf.setAttribute('aria-controls', 'begleiter');
  knopf.addEventListener('click', () => setzeOffen(true));
  fenster.id = 'begleiter';
  fenster.inert = true;
  fenster.setAttribute('aria-label', 'Reisebegleiter');

  const kopf = el('div', 'begl__kopf');
  const zu = el('button', 'begl__zu');
  zu.type = 'button';
  zu.setAttribute('aria-label', 'Reisebegleiter schließen');
  zu.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
  zu.addEventListener('click', () => setzeOffen(false));
  reiter.setAttribute('role', 'tablist');
  for (const [k, name] of SEITEN) {
    const b = el('button', null, name);
    b.type = 'button';
    b.dataset.seite = k;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => setzeSeite(k));
    reiter.append(b);
  }
  reiter.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const i = SEITEN.findIndex(([k]) => k === seite);
    setzeSeite(SEITEN[(i + (e.key === 'ArrowRight' ? 1 : SEITEN.length - 1)) % SEITEN.length][0]);
    reiter.querySelector('.is-active').focus();
  });
  kopf.append(reiter, zu);
  gpsKnopf.type = 'button';
  gpsKnopf.addEventListener('click', () => { gpsGefragt = true; live.startGps(); live.render(); zeichne(); });
  // Der Wagen gehört zur Reservierung dieses Tages.
  const w = lies(sessionStorage, WAGEN_KEY, {});
  meineWagen = w && typeof w === 'object' && !Array.isArray(w) ? w : {};
  fenster.append(kopf, inhalt, gpsKnopf, wagenZeile);
  vorhang.addEventListener('click', () => setzeOffen(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && offen) setzeOffen(false); });
  document.body.append(knopf, vorhang, fenster);
  // Beim Lesen weiter unten nur noch das Zeichen: sonst verdeckt er Text.
  window.addEventListener('scroll', () => knopf.classList.toggle('is-schmal', window.scrollY > 90), { passive: true });
  setzeSeite(lies(localStorage, SEITE_KEY, 'jetzt'));

  setInterval(() => {
    if (document.hidden) return;
    // Die Spitze zählt mit, auch wenn gerade eine andere Seite offen ist.
    const v = live.journey ? tempo(Date.now()) : null;
    if (v != null && v < 380 && (live.position.acc ?? 999) < 60) spitze = Math.max(spitze, v);
    pruefe();
  }, 1000);
}
