/**
 * Gleise: Bezeichnung, Ausstiegsseite, U- und S-Bahn in München.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { typeOf } from '../data/trains.js';
import { formatTime } from '../scoring.js';
import { el } from './util.js';

/**
 * EINSTIEG UND AUSSTIEG schon auf der zugeklappten Karte: "ab München Hbf
 * Gl. 12 → an Augsburg Hbf Gl. 4". Das Gleis war vorher erst nach dem
 * Aufklappen zu sehen - am Bahnsteig ist es aber die erste Frage. Beginnt
 * die Reise mit einem Fußweg, steht die Uhrzeit des Zuges dabei, denn die
 * Zeit oben ist dann die, zu der man zu Hause losgeht.
 */
/**
 * Gleis als Text. U-Bahn-Gleise bekommen ein "U": am München Hbf heißen
 * S-Bahn und U-Bahn beide "Gleis 1" - zwei Bahnsteige, eine Nummer.
 */
/**
 * Gleis-Pille. Kommt das Gleis aus dem Fahrplan der letzten Tage (DB-Archiv,
 * weil die Auskunft keines nannte), steht es gedämpft da und sagt das.
 */
/**
 * "Ausstieg rechts" am Ausstieg eines Zuges - in Fahrtrichtung, berechnet
 * aus der Lage von Gleis und Bahnsteig in OpenStreetMap (siehe
 * withExitSides() in api/index.php).
 */
export function exitSideBadge(ort) {
  const s = ort?.exitSide;
  if (!s) return null;
  const b = el('span', 'leg__exit', s === 'beidseitig' ? 'Ausstieg beidseitig' : `Ausstieg ${s}`);
  b.title = 'In Fahrtrichtung, aus der Lage von Gleis und Bahnsteig berechnet (OpenStreetMap) - vor Ort auf die Ansage achten.';
  return b;
}

/** Ein Bus? Er hält an einem Steig, nicht an einem Gleis. */
export function isBus(leg) {
  return Boolean(leg) && typeOf({ ...leg, mode: 'train' })?.label === 'Bus';
}

/**
 * "Gl." - oder "Steig" beim Bus: Der 181 kam in Studentenstadt "auf Gl. 5"
 * an, gemeint ist der Bussteig 5. Ausgeschrieben: "Gleis" / "Steig".
 */
export function gleisWort(leg, lang = false) {
  return isBus(leg) ? 'Steig' : lang ? 'Gleis' : 'Gl.';
}

/**
 * "Gl. 15" als Kästchen: "Gl." links, die Nummer rechts - mit gleicher
 * Mindestbreite (CSS) stehen so "Gl." UND die Endziffern untereinander,
 * die 2 von "Gl. 2" unter der 5 von "Gl. 15".
 */
export function platformLabel(className, nr, leg = null) {
  const n = el('span', className, `${gleisWort(leg)} `);
  n.append(el('span', 'gl__nr', gleisNr(nr)));
  return n;
}

export function platformPill(leg, ort) {
  // Gleiswechsel laut Echtzeit: das neue Gleis, hervorgehoben, das alte im Tooltip.
  const neu = ort.platformReal && String(ort.platformReal) !== String(ort.platform || '') ? ort.platformReal : null;
  const pill = platformLabel('leg__platform', platformText(leg, neu || ort.platform, ort), leg);
  if (neu) {
    pill.classList.add('is-changed');
    pill.title = ort.platform ? `${gleisWort(leg, true)}wechsel: jetzt ${gleisWort(leg, true)} ${neu} statt ${ort.platform}` : `${gleisWort(leg, true)} ${neu} laut Echtzeit`;
  } else if (ort.platformSource === 'archiv') {
    pill.classList.add('is-planned');
    pill.title = 'Gleis laut Fahrplan der letzten Tage - die Auskunft nennt gerade keines. Vor Ort prüfen.';
  } else if (ort.platformSource === 'delfi') {
    pill.classList.add('is-planned');
    pill.title = 'Gleis laut Jahresfahrplan (DELFI) - die Auskunft nennt gerade keines. Vor Ort prüfen.';
  }
  return pill;
}

/**
 * Münchner Bahnhöfe, an denen U-Bahn und S-Bahn beide halten - und beide
 * ihre Gleise ab 1 zählen. Nur dort braucht "Gleis 1" ein U oder S.
 */
export const U_UND_S = /\b(hbf|hauptbahnhof|marienplatz|karlsplatz|stachus|ost|ostbahnhof|harras|giesing|moosach|feldmoching|neuperlach s(ü|ue|u)d)\b/i;

/** Liegt der Halt in München? Nach Namen, sonst nach Lage (wie Mvg::inArea). */
export function inMuenchen(ort) {
  if (/m(ü|ue|u)nchen/i.test(String(ort?.name || ''))) return true;
  const { lat, lon } = ort || {};
  return lat != null && lon != null && lat >= 47.85 && lat <= 48.45 && lon >= 11.1 && lon <= 12.1;
}

/**
 * Nur die Nummer: Manche Auskünfte liefern das Gleis schon mit Wort
 * ("Gleis 2", "Gl. 2", "Bstg. 3") - vor dem "Gl." der Anzeige stand dann
 * "Gl. Gleis 2" (Garching, U6).
 */
export function gleisNr(gleis) {
  return String(gleis ?? '').replace(/^\s*(gleis|gl\.?|bahnsteig|bstg\.?|steig|platform|voie|binario)\s+/i, '').trim();
}

export function platformText(leg, gleis, ort = null) {
  gleis = gleisNr(gleis);
  if (!gleis) return '';
  // "1U" und "1S": am München Hbf und am Marienplatz hat die U-Bahn ein
  // Gleis 1 und die S-Bahn auch - zwei Bahnsteige, eine Nummer. NUR DORT:
  // Vorher bekam jede S-Bahn ein S, auch in Schaffhausen ("Gleis 4CDS").
  const art = isUBahn(leg) ? 'U' : isSBahn(leg) ? 'S' : '';
  const text = String(gleis);
  const name = String(ort?.name || '').replace(/[().,-]/g, ' ');
  if (!art || !/^\d{1,2}$/.test(text) || !inMuenchen(ort) || !U_UND_S.test(name)) return text;
  return `${text}${art}`;
}

export function isUBahn(leg) {
  return typeOf(leg)?.label === 'U' || /^U\s*\d/i.test(String(leg?.line || leg?.name || ''));
}

export function isSBahn(leg) {
  return typeOf(leg)?.label === 'S' || /^S\s*\d/i.test(String(leg?.line || leg?.name || ''));
}

export function stationsLine(j) {
  const zuege = (j.legs || []).filter((l) => l.mode === 'train');
  if (zuege.length === 0) return null;
  const a = zuege[0];
  const b = zuege[zuege.length - 1];
  const zeile = el('div', 'journey__stations');
  const halt = (richtung, ort, gleis, zeit, zeigeZeit, leg) => {
    const s = el('span', 'journey__station');
    s.append(el('span', 'journey__station-dir', richtung));
    s.append(document.createTextNode(` ${ort?.name || '?'}`));
    if (zeigeZeit && zeit) s.append(el('span', 'journey__station-time', ` ${formatTime(zeit)}`));
    if (gleis) s.append(el('span', 'journey__platform', `${gleisWort(leg)} ${platformText(leg, gleis, ort)}`));
    return s;
  };
  const anders = (x, y) => Boolean(x && y) && formatTime(x) !== formatTime(y);
  zeile.append(
    halt('ab', a.from, a.from?.platformReal || a.from?.platform, a.departureReal || a.departure,
      anders(a.departureReal || a.departure, j.departureReal || j.departure), a),
    el('span', 'journey__arrow', '→'),
    halt('an', b.to, b.to?.platformReal || b.to?.platform, b.arrivalReal || b.arrival,
      anders(b.arrivalReal || b.arrival, j.arrivalReal || j.arrival), b),
  );
  return zeile;
}
