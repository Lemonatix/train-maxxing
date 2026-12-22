/**
 * Eingabefelder (v2.0): Datum und Uhrzeit zum TIPPEN, lange Ortsnamen, die
 * sich einpassen.
 *
 * Vorher war der sichtbare Text zu Datum und Uhrzeit nur eine Anzeige, das
 * echte Feld lag unsichtbar darüber: Tippen ging am PC blind, am Handy gar
 * nicht. Jetzt ist der Text selbst das Feld. Das Browserfeld (type=date,
 * type=time) liegt nur noch über dem kleinen Symbol daneben und öffnet
 * Kalender bzw. Uhr - und bleibt die eine Stelle, an der der Wert steht.
 *
 * AM HANDY wird nur ausgewählt, ohne Tastatur: Dort liegt das Browserfeld
 * über dem ganzen Feld (v2.css, Abschnitt 38), der Text ist nur Anzeige.
 */

import { PC, auswahl } from './auswahl.js';

const zwei = (n) => String(n).padStart(2, '0');

/** Gibt es diesen Tag? -> "2026-12-21" oder null (31.2. gibt es nicht). */
function iso(y, m, d) {
  const t = new Date(y, m - 1, d, 12);
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d ? `${y}-${zwei(m)}-${zwei(d)}` : null;
}

/**
 * Getipptes Datum lesen: "21.12.26", "21.12.2026", "21.12.", "211226",
 * "2112", "21". Ohne Jahr das nächste Mal, dass der Tag kommt; ohne Monat
 * ebenso.
 *
 * @returns {?string} "2026-12-21" oder null
 */
export function parseDatum(text, heute = new Date()) {
  const s = String(text || '').replace(/^\D+/, '').trim();
  const z = s.replace(/\D/g, '');
  let teile = s.match(/^(\d{1,2})\D+(\d{1,2})(?:\D+(\d{4}|\d{2}))?\D*$/)?.slice(1);
  if (!teile && z === s) {
    if (z.length <= 2) teile = [z];
    else if (z.length === 4) teile = [z.slice(0, 2), z.slice(2)];
    else if (z.length === 6 || z.length === 8) teile = [z.slice(0, 2), z.slice(2, 4), z.slice(4)];
  }
  if (!teile && /^\d{1,2}\.?$/.test(s)) teile = [z];
  if (!teile?.[0]) return null;
  const [d, m, j] = teile.map((x) => (x == null ? null : Number(x)));
  const [hj, hm] = [heute.getFullYear(), heute.getMonth() + 1];
  if (m != null && j != null) return iso(j < 100 ? 2000 + j : j, m, d);
  const ab = `${hj}-${zwei(hm)}-${zwei(heute.getDate())}`;
  if (m != null) {
    const t = iso(hj, m, d);
    return t && t >= ab ? t : iso(hj + 1, m, d);
  }
  const t = iso(hj, hm, d);
  return t && t >= ab ? t : hm === 12 ? iso(hj + 1, 1, d) : iso(hj, hm + 1, d);
}

/**
 * Datum beim Tippen in Form bringen: nur Ziffern, erst Tag, dann Monat, dann
 * Jahr, die Punkte kommen von selbst ("2112" -> "21.12."). Was es nicht gibt
 * (Tag 35, Monat 13), wird gar nicht erst angenommen; eine 4 bis 9 als Tag und
 * eine 2 bis 9 als Monat kann nur einstellig sein und wird zu "04.". Das Jahr
 * hat zwei Stellen, mit "20" davor vier.
 *
 * Steht hinter der Schreibmarke noch etwas (nur der Tag wird geändert), bleiben
 * Monat und Jahr, wo sie sind.
 */
export function datumMaske(text) {
  const s = String(text || '').replace(/[^\d.,:/\- ]/g, '').replace(/^\D+/, '');
  const teile = [''];
  const passt = (i, t) => {
    if (i === 2) return t.length <= 2 || (t.length <= 4 && t.startsWith('20'));
    const max = i ? 12 : 31;
    return t.length === 1 ? Number(t) * 10 <= max || Number(t) > 0 : t.length === 2 && Number(t) >= 1 && Number(t) <= max;
  };
  for (let k = 0; k < s.length; k += 1) {
    let i = teile.length - 1;
    const amEnde = !/\D/.test(s.slice(k));
    if (/\D/.test(s[k])) {
      if (i < 2 && Number(teile[i]) > 0) {
        if (k === s.length - 1) teile[i] = zwei(teile[i]);
        teile.push('');
      }
      continue;
    }
    if (i < 2 && teile[i].length === 2 && amEnde) { teile.push(''); i += 1; }
    if (!passt(i, teile[i] + s[k])) continue;
    teile[i] += s[k];
    if (i < 2 && amEnde && teile[i].length === 1 && Number(teile[i]) > (i ? 1 : 3)) teile[i] = zwei(teile[i]);
  }
  const i = teile.length - 1;
  if (i < 2 && teile[i].length === 2) teile.push('');
  return teile.join('.');
}

/** Getippte Uhrzeit lesen: "8:30", "8.30", "830", "0830", "8" -> "08:30". */
export function parseZeit(text) {
  const s = String(text || '').replace(/uhr/i, '').trim();
  let m = s.match(/^(\d{1,2})\D+(\d{1,2})$/);
  if (!m && /^\d{1,2}\D?$/.test(s)) m = [s, s.replace(/\D/g, ''), '0'];
  if (!m && /^\d{3,4}$/.test(s)) m = [s, s.slice(0, -2), s.slice(-2)];
  if (!m) return null;
  const [h, min] = [Number(m[1]), Number(m[2])];
  return h < 24 && min < 60 ? `${zwei(h)}:${zwei(min)}` : null;
}

const datumLang = (v) => new Date(`${v}T12:00:00`)
  .toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: '2-digit' });
const datumKurz = (v) => `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(2, 4)}`;

/** Jede Änderung des Werts mitbekommen - auch die, die der Code setzt. */
function beiWert(feld, tun) {
  const wert = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  Object.defineProperty(feld, 'value', {
    configurable: true,
    get() { return wert.get.call(this); },
    set(v) { wert.set.call(this, v); tun(); },
  });
  feld.addEventListener('input', tun);
  feld.addEventListener('change', tun);
}

/**
 * Misst die Breite des längsten von mehreren Texten in der Schrift des Feldes,
 * in Pixeln. `neu` läuft, sobald sich die Breite ändert - auch wenn die Schrift
 * erst später geladen ist: Je nach Zeitpunkt fehlte dem Datum sonst die letzte
 * Stelle. Mit einem echten Element, nicht mit einer Leinwand: Die kennt
 * die gleich breiten Ziffern (tabular-nums) nicht.
 */
function breitenmesser(feld, neu) {
  const messer = document.createElement('span');
  messer.setAttribute('aria-hidden', 'true');
  messer.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;white-space:pre;pointer-events:none;';
  document.body.append(messer);
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => neu()).observe(messer);
  return (...texte) => {
    const cs = getComputedStyle(feld);
    for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'fontVariantNumeric', 'letterSpacing']) messer.style[k] = cs[k];
    messer.textContent = texte.join('\n');
    return messer.getBoundingClientRect().width;
  };
}

/**
 * Textfeld und Browserfeld verbinden.
 *
 * @param {'date'|'time'} art
 */
export function tippbar(art, feld, text) {
  if (!feld || !text) return;
  const datum = art === 'date';
  const lang = (v) => (v ? (datum ? datumLang(v) : v) : '');
  const kurz = (v) => (v ? (datum ? datumKurz(v) : v) : '');
  const lesen = datum ? parseDatum : parseZeit;
  let tippt = false;

  // Das Feld genau so breit wie sein Text - am PC war das Datum sonst
  // abgeschnitten, oder vor dem Symbol klaffte eine Lücke.
  const miss = breitenmesser(text, () => messen());
  const messen = () => {
    const w = miss(lang(feld.value) || (datum ? 'Mo., 00.00.00' : '00:00'), kurz(feld.value));
    if (w > 0) text.style.width = `${Math.ceil(w) + 3}px`;
  };
  const zeige = () => { if (!tippt) text.value = lang(feld.value); messen(); };
  const setze = (v) => {
    if (!v || v === feld.value) return;
    feld.value = v;
    feld.dispatchEvent(new Event('change', { bubbles: true }));
  };

  // Am PC: Kalender bzw. Uhr unter dem Feld, siehe auswahl.js.
  const bedienung = () => {
    const finger = PC != null && !PC.matches;
    text.readOnly = finger;
    text.tabIndex = finger ? -1 : 0;
    feld.tabIndex = finger ? 0 : -1;
  };
  bedienung();
  PC?.addEventListener?.('change', bedienung); // Tablet mit Maus dran

  const fenster = auswahl(art, text, {
    wert: () => feld.value,
    waehle: (v) => {
      setze(v);
      if (tippt) { text.value = kurz(feld.value); text.select(); }
    },
  });
  beiWert(feld, () => { zeige(); fenster.zeige(); });
  text.addEventListener('focus', () => {
    tippt = true;
    text.value = kurz(feld.value);
    requestAnimationFrame(() => { if (tippt) text.select(); });
  });
  text.addEventListener('blur', () => {
    setze(lesen(text.value));
    tippt = false;
    zeige();
  });
  // Nur Ziffern. Ein Trennzeichen zählt nur direkt nach einer Ziffer ("5." wird
  // "05."), sonst passiert nichts - auch der markierte Text bleibt stehen.
  text.addEventListener('beforeinput', (e) => {
    if (e.data == null || /\d/.test(e.data)) return;
    const [von, bis] = [text.selectionStart, text.selectionEnd];
    const trenner = /^[.,:/\- ]$/.test(e.data);
    if (trenner && von === bis && /\d/.test(text.value[von - 1] || '') && /^\d?$/.test(text.value[von] || '')) return;
    e.preventDefault();
    if (trenner && von === bis && /\D/.test(text.value[von] || '')) text.setSelectionRange(von + 1, von + 1);
  });
  text.addEventListener('input', (e) => {
    // Beim Löschen nicht eingreifen: Der Punkt käme sonst sofort zurück.
    if (e.inputType?.startsWith('delete')) return;
    const alt = text.value;
    const neu = datum ? datumMaske(alt) : alt.replace(/[^\d.,:/\- ]/g, '');
    if (neu === alt) return;
    const marke = text.selectionStart;
    text.value = neu;
    const ziel = marke >= alt.length ? neu.length : Math.max(0, marke - (alt.length - neu.length));
    text.setSelectionRange(ziel, ziel);
  });
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') setze(lesen(text.value)); // danach schickt das Formular ab
    if (e.key === 'Escape') { text.value = kurz(feld.value); text.blur(); }
    // Pfeil hoch/runter: ein Tag bzw. fünf Minuten weiter.
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const v = lesen(text.value) || feld.value;
      if (!v) return;
      e.preventDefault();
      const n = e.key === 'ArrowUp' ? 1 : -1;
      const t = new Date(datum ? `${v}T12:00:00` : `2000-01-01T${v}:00`);
      if (datum) t.setDate(t.getDate() + n); else t.setMinutes(t.getMinutes() + 5 * n);
      setze(datum ? `${t.getFullYear()}-${zwei(t.getMonth() + 1)}-${zwei(t.getDate())}` : `${zwei(t.getHours())}:${zwei(t.getMinutes())}`);
      text.value = kurz(feld.value);
      text.select();
    }
  });
  zeige();
}

/**
 * LANGE ORTSNAMEN: Passt der Name nicht ins Feld, wird die Schrift kleiner
 * statt den Rest zu verschlucken. Beim Tippen wieder normal groß - unter
 * 16 px zoomt iOS beim Antippen ins Feld hinein.
 */
export function passeNamenEin(feld) {
  if (!feld) return;
  const miss = breitenmesser(feld, () => tun());
  const tun = () => {
    const voll = feld.value.trim() !== '';
    feld.closest('.field')?.classList.toggle('is-filled', voll);
    feld.style.fontSize = '';
    if (!voll || document.activeElement === feld || feld.clientWidth === 0) return;
    const cs = getComputedStyle(feld);
    const platz = feld.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
    const px = parseFloat(cs.fontSize);
    const w = miss(feld.value);
    if (w > platz && platz > 0) feld.style.fontSize = `${Math.max(11, Math.floor((px * platz / w) * 10) / 10)}px`;
  };
  beiWert(feld, tun);
  feld.addEventListener('focus', tun);
  feld.addEventListener('blur', tun);
  if (typeof ResizeObserver === 'function') new ResizeObserver(tun).observe(feld);
  tun();
}
