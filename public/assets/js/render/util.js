/**
 * Kleine Helfer der Darstellung: Auslastung, Symbole, el().
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */


/**
 * Höchste gemeldete Auslastung einer Verbindung, für die gewählte Klasse.
 * Stufen der DB: 1 gering, 2 mittel, 3 hoch, 4 ausgebucht.
 */
export const OCCUPANCY_LABELS = {
  1: 'gering ausgelastet',
  2: 'mittel ausgelastet',
  3: 'stark ausgelastet',
  4: 'ausgebucht',
};

/** Kurzform neben dem Pegel; die lange steht im Tooltip. */
export const OCCUPANCY_SHORT = { 1: 'wenig los', 2: 'mäßig voll', 3: 'sehr voll', 4: 'ausgebucht' };

/**
 * Stufe auf 1-4 bringen. Ist ein Zug voll ausgebucht, meldet die DB nicht 4,
 * sondern 99 - das stand dann als "Stufe 99" da. Alles über 4 ist ausgebucht.
 */
export function occLevel(v) {
  return typeof v === 'number' && v > 0 ? Math.min(v, 4) : 0;
}

export function occupancyOf(journey, travelClass) {
  let level = 0;
  for (const leg of journey.legs || []) {
    const o = leg.occupancy;
    if (!o) continue;
    const v = occLevel(travelClass === 1 ? o.first : o.second);
    if (v > level) level = v;
  }
  return level > 0 ? { level, label: OCCUPANCY_LABELS[level] } : null;
}

/**
 * MVV-Tarifzonen lesbar: 0 ist die Zone M, 1 bis 12 die Ringe darum.
 * [0] → "Zone M", [0, 1, 2] → "Zonen M–2".
 */
export function zonesLabel(zones) {
  const z = [...new Set((zones || []).map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
  if (z.length === 0) return 'Tarif der MVV';
  const name = (n) => (n === 0 ? 'M' : String(n));
  return z.length === 1 ? `Zone ${name(z[0])}` : `Zonen ${name(z[0])}–${name(z[z.length - 1])}`;
}

export const el = (tag, className, text) => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
};

/**
 * Kleine Strich-Icons für die Kennzeichen, 24er-Raster, Farbe aus
 * `currentColor`. Feste Zeichenketten aus diesem Modul - nie Fremddaten,
 * deshalb darf innerHTML hier ran.
 */
export const ICONS = {
  tag: '<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  seat: '<path d="M6 4v9a2 2 0 0 0 2 2h8"/><path d="M6 15l-1 5M16 15l2 5M9 11h7a2 2 0 0 1 2 2v2"/>',
  direct: '<path d="M4 12h16M14 6l6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  warn: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>',
  walk: '<circle cx="13" cy="4" r="2"/><path d="m9 21 2-7 3 3v5M7 12l2-4 4 1 3 3"/>',
  ticket: '<path d="M3 8a2 2 0 0 0 0 4v4h18v-4a2 2 0 0 1 0-4V4H3z"/>',
  swap: '<path d="M7 7h11l-3-3M17 17H6l3 3"/>',
};

export function icon(name) {
  const i = el('span', 'badge__icon');
  i.setAttribute('aria-hidden', 'true');
  i.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" '
    + `stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return i;
}
