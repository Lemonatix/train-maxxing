/**
 * Zeichnungen für Begleiter, Rückblick und Sammlung: Züge von der Seite,
 * der Pfeil der Karte, der Blick aus dem Fenster.
 *
 * Alles feste Zeichenketten aus diesem Modul. Fremder Text (Namen aus
 * Wikidata) kommt nie hier hinein, sondern über textContent dazu.
 */

/** Der Pfeil des verfolgten Zuges, wie auf der Karte (map/liveLayer.js). */
export const PFEIL = 'M-2.4 -9.2 Q0 -14.3 2.4 -9.2 L8.6 4.6 Q10.6 9.1 6 6.6 Q0 3.3 -6 6.6 Q-10.6 9.1 -8.6 4.6 Z';

const NASEN = {
  spitz: ['M2 4 H70 C92 4 106 14 112 21 Q114 26 108 26 H2 Z', 'M78 9 C88 10 95 14 99 18 H80 Z'],
  rund: ['M2 4 H84 C100 4 110 12 111 21 Q111 26 106 26 H2 Z', 'M90 8 C98 10 102 13 104 18 H90 Z'],
  kante: ['M2 4 H92 L106 15 Q110 26 104 26 H2 Z', 'M91 8 L101 16 H91 Z'],
  lok: ['M2 6 H50 V26 H2 Z M55 4 H96 Q106 5 110 17 Q111 26 106 26 H55 Z', 'M95 8 Q101 9 104 16 H95 Z'],
  doppel: ['M2 0 H88 Q101 1 107 14 Q111 26 105 26 H2 Z', 'M89 4 Q97 6 101 13 H89 Z'],
};

/** Aussehen je Modell aus data/trains.js: [Nase, Farbe, Streifen]. */
const MODELLE = {
  ice4: ['kante', '#eef1f5', '#ef4b5f'], ice3neo: ['spitz', '#eef1f5', '#ef4b5f'], ice3: ['spitz', '#eef1f5', '#ef4b5f'],
  icet: ['spitz', '#eef1f5', '#ef4b5f'], ice1: ['rund', '#eef1f5', '#ef4b5f'], ice2: ['rund', '#eef1f5', '#ef4b5f'],
  icel: ['lok', '#eef1f5', '#ef4b5f'], ic2: ['doppel', '#eef1f5', '#ef4b5f'], ic2kiss: ['doppel', '#eef1f5', '#ef4b5f'],
  ic1: ['lok', '#eef1f5', '#ef4b5f'], giruno: ['rund', '#f3f4f6', '#d8232a'], astoro: ['spitz', '#f3f4f6', '#d8232a'],
  fvdosto: ['doppel', '#f3f4f6', '#d8232a'], ic2000: ['doppel', '#f3f4f6', '#d8232a'], railjet: ['lok', '#a3263a', '#e6e9ee'],
  nightjet: ['lok', '#26375f', '#d8c37a'], westbahn: ['doppel', '#e9eef5', '#2f7fd0'], tgv: ['spitz', '#c9d2de', '#3c6fd1'],
  regio: ['kante', '#d23a50', '#f3f4f6'],
};

/** Ein Zug von der Seite, nach rechts fahrend. `grau` = noch nicht gesammelt. */
export function zugSvg(modell, { grau = false } = {}) {
  const [nase, farbe, streifen] = MODELLE[modell] || ['rund', '#eef1f5', '#ef4b5f'];
  const [koerper, scheibe] = NASEN[nase];
  const [k, s, f] = grau ? ['var(--surface-raise)', 'var(--surface-raise)', 'var(--surface-inset)'] : [farbe, streifen, '#1b2029'];
  // Ein Rand, damit weiße Züge im hellen Design nicht verschwinden.
  const fenster = nase === 'doppel'
    ? `<path d="M8 4 H82 V9 H8 Z M8 13 H82 V18 H8 Z" fill="${f}"/>`
    : nase === 'lok' ? `<path d="M8 9 H46 V15 H8 Z M60 9 H88 V15 H60 Z" fill="${f}"/>` : `<path d="M8 9 H66 V15 H8 Z" fill="${f}"/>`;
  return `<svg viewBox="0 -1 114 29" aria-hidden="true"><path d="${koerper}" fill="${k}" stroke="var(--border-strong)" stroke-width=".8"/>`
    + `${fenster}<path d="${scheibe}" fill="${f}"/><path d="M2 21.5 H109" stroke="${s}" stroke-width="2.4"/></svg>`;
}

/** Symbole für den nächsten Schritt, weiß auf farbiger Karte. */
const SCHRITT = {
  gleis: '<path d="M18 42 V27 Q18 20 25 20 H40 M33 12 L42 20 L33 28"/>',
  aussteigen: '<path d="M30 14 H17 V46 H30 M26 30 H44 M36 21 L45 30 L36 39"/>',
  sitzen: '<path d="M20 14 V33 Q20 37 24 37 H37 V46 M20 37 V46 M26 27 H36"/>',
  warten: '<circle cx="30" cy="30" r="15"/><path d="M30 21 V30 L36 34"/>',
  gehen: '<circle cx="33" cy="13" r="3.4"/><path d="M23 47 L28 34 L25 28 L32 21 L36 28 L42 30 M28 34 L36 38 L37 47 M25 28 L19 32"/>',
  warnung: '<path d="M30 14 L47 44 H13 Z M30 25 V33 M30 38.5 V39"/>',
  ziel: '<path d="M17 31 L26 40 L44 20"/>',
};
export const schrittSvg = (art) => `<svg viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="29" fill="#fff" fill-opacity=".16"/>`
  + `<g fill="none" stroke="#fff" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round">${SCHRITT[art] || SCHRITT.gleis}</g></svg>`;

/** Umrisse am Horizont, Grundlinie bei y = 0, etwa 90 breit. */
const UMRISS = {
  berg: '<path d="M-95 0 Q-52 -34 -30 -44 Q-8 -66 12 -50 Q46 -32 95 0Z"/>',
  burg: '<path d="M-60 0 Q-30 -24 -20 -28 V-50 H-14 V-46 H-9 V-50 H-3 V-38 H8 V-60 H13 V-56 H18 V-60 H24 V-27 Q40 -20 62 0Z"/>',
  schloss: '<path d="M-44 0 V-24 H-34 L-28 -34 L-22 -24 H-9 V-32 L0 -44 L9 -32 V-24 H22 L28 -34 L34 -24 H44 V0Z"/>',
  kirche: '<path d="M-30 0 V-20 L-8 -30 V-44 L0 -76 L8 -44 V0Z M8 -20 H26 V0 H8Z"/>',
  kloster: '<path d="M-40 0 V-18 H-16 V-32 Q-10 -46 -4 -32 V-18 H8 V-32 Q14 -46 20 -32 V-18 H42 V0Z"/>',
  turm: '<path d="M-3 0 L-2 -44 H-8 L-6 -53 H6 L8 -44 H2 L3 0Z M-1 -53 V-80 H1 V-53Z"/>',
  see: '<path d="M-80 -3 Q0 -15 80 -3 Q0 5 -80 -3Z" fill="#9cc7dd"/>',
  stadion: '<path d="M-52 0 Q-58 -24 -40 -27 Q0 -35 40 -27 Q58 -24 52 0Z"/>',
  staumauer: '<path d="M-60 0 L-46 -34 H46 L60 0Z"/>',
  kraftwerk: '<path d="M-34 0 Q-24 -26 -30 -48 H-6 Q-12 -26 -2 0Z M6 0 Q16 -26 10 -48 H34 Q28 -26 38 0Z"/>',
  bruecke: '<path d="M-64 -20 H64 V-14 H46 V0 H40 V-14 Q20 -2 3 -14 V0 H-3 V-14 Q-20 -2 -40 -14 V0 H-46 V-14 H-64Z"/>',
  wasserfall: '<path d="M-84 0 V-34 Q-60 -44 -30 -38 H34 Q62 -46 84 -32 V0Z"/><path d="M-32 -38 H36 L42 0 H-40Z" fill="#cfe6f1"/>'
    + '<path d="M-20 -36 L-25 -3 M-4 -36 V-3 M12 -36 L14 -3 M27 -36 L32 -3" stroke="#8fbdd3" stroke-width="2.4" fill="none"/><path d="M-9 -38 L-7 -54 L1 -58 L7 -50 L8 -38Z M-56 0 Q-44 -10 -30 -4 Q-14 -11 2 -4 Q20 -11 34 -4 Q48 -10 60 0Z" fill-opacity=".9"/>',
  denkmal: '<path d="M-34 0 V-8 H-24 V-20 H-17 V-46 Q-15 -62 0 -66 Q15 -62 17 -46 V-20 H24 V-8 H34 V0Z M-2 -66 V-74 H2 V-66Z"/>',
  insel: '<path d="M-80 -3 Q0 -15 80 -3 Q0 5 -80 -3Z" fill="#9cc7dd"/><path d="M-44 -5 Q-30 -17 -16 -18 Q-12 -27 -5 -22 Q2 -32 10 -22 Q18 -26 21 -17 Q36 -14 46 -5Z"/>',
  industrie: '<path d="M-52 0 V-20 L-38 -30 V-20 L-24 -30 V-20 L-10 -30 V0Z M-6 0 L-3 -62 H4 L7 0Z M12 0 L15 -50 H22 L25 0Z M28 0 V-24 H54 V0Z"/>',
  ort: '<path d="M-40 0 V-14 L-30 -22 L-20 -14 V-20 L-8 -30 L4 -20 V-12 L14 -20 L24 -12 V0Z"/>',
};

/** Die Spitze jedes Umrisses, dort sitzt der Punkt des Namensschilds. */
const SPITZE = {
  berg: [0, -57], burg: [15, -60], schloss: [0, -44], kirche: [0, -76], kloster: [-10, -42], turm: [0, -80], see: [0, -6],
  wasserfall: [0, -58], denkmal: [0, -74], insel: [4, -28], industrie: [0, -62],
  stadion: [0, -31], staumauer: [0, -34], kraftwerk: [-18, -48], bruecke: [0, -20], ort: [-8, -30],
};
const mitteVon = (seite) => (seite === 'links' ? 100 : 180);
/** Wo das Namensschild im Bild sitzt, in Prozent von links und oben. */
export function schildOrt(kind, seite) {
  const [x, y] = SPITZE[kind] || [0, -6];
  return [((mitteVon(seite) + x) / 276) * 100, ((140 + y) / 190) * 100];
}

const HIMMEL = {
  nacht: ['#0b1226', '#1b2745', '#2f3c5e', '#141b2b', '#0e141f'],
  daemmerung: ['#2b4a78', '#d98a72', '#f4c98d', '#4d4a62', '#2a3a35'],
  tag: ['#4f8fcf', '#9cc7ea', '#dcecf5', '#5f7f86', '#3f6650'],
};
export function tageszeit(t = Date.now()) {
  const d = new Date(t);
  const h = d.getHours() + d.getMinutes() / 60;
  // Grob nach Jahreszeit: im Dezember 8 bis 16:30, im Juni 5:15 bis 21:30.
  const sommer = (1 - Math.cos(((d.getMonth() + 0.5 + d.getDate() / 31) / 12) * 2 * Math.PI)) / 2;
  const [auf, unter] = [8 - 2.75 * sommer, 16.5 + 5 * sommer];
  if (h < auf - 0.7 || h > unter + 0.7) return 'nacht';
  return h < auf + 0.7 || h > unter - 0.7 ? 'daemmerung' : 'tag';
}

/** Der Blick aus dem Fenster: Himmel nach Tageszeit, am Horizont der Umriss. */
export function fensterSvg(kind, seite, zeit = tageszeit()) {
  const [oben, mitte, unten, hinten, vorn] = HIMMEL[zeit];
  const x = mitteVon(seite);
  const felder = [];
  for (let i = 0; i < 20; i++) felder.push(`M${-140 + i * 28} 190 L${20 + i * 12} 158`);
  const licht = zeit === 'nacht'
    ? '<circle cx="54" cy="44" r="10" fill="#eef1f5" fill-opacity=".85"/><path d="M96 30h.1M140 52h.1M206 26h.1M246 60h.1M28 84h.1" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity=".7"/>'
    : `<circle cx="54" cy="${zeit === 'tag' ? 42 : 96}" r="15" fill="#ffe9b8"/>`;
  return `<svg viewBox="0 0 276 190" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="begl-himmel" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0" stop-color="${oben}"/><stop offset=".55" stop-color="${mitte}"/><stop offset="1" stop-color="${unten}"/></linearGradient></defs>`
    + `<rect width="276" height="190" fill="url(#begl-himmel)"/>${licht}`
    + `<path d="M0 124 Q40 106 84 116 T170 108 T276 118 V190 H0Z" fill="${hinten}" opacity=".45"/>`
    + `<g transform="translate(${x} 140)" fill="${hinten}">${UMRISS[kind] || ''}</g>`
    + `<path d="M0 142 Q70 130 140 139 T276 136 V190 H0Z" fill="${vorn}"/>`
    + `<path d="M0 162 Q90 150 276 158 V190 H0Z" fill="#000" opacity=".22"/><path d="${felder.join(' ')}" stroke="#fff" stroke-opacity=".07" stroke-width="3"/></svg>`;
}
