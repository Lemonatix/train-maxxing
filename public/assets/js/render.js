/**
 * Darstellung der Ergebnisliste.
 *
 * Bewusst ohne Framework und ohne innerHTML mit Fremddaten: Stationsnamen und
 * Zugbezeichnungen kommen von externen APIs, deshalb wird alles über
 * textContent gesetzt.
 */

import { typeOf } from './data/trains.js';
import { openInfo } from './info.js';
import { trainLabel, RouteMap, walkText, journeyKm, levelName, levelWords } from './map.js';
import { formatDuration, formatTime, formatPrice, priceOrigin, priceTitle, money, convertAmount, displayCurrency, comfortOf } from './scoring.js';
import { wantsInbound, inboundFor, inboundText } from './inbound.js';
import { missChance, reliabilityOf, RISK_SHOW, RISK_HIGH, setTransferPace, umstiegKnapp } from './prefetch.js';

/**
 * Höchste gemeldete Auslastung einer Verbindung, für die gewählte Klasse.
 * Stufen der DB: 1 gering, 2 mittel, 3 hoch, 4 ausgebucht.
 */
const OCCUPANCY_LABELS = {
  1: 'gering ausgelastet',
  2: 'mittel ausgelastet',
  3: 'stark ausgelastet',
  4: 'ausgebucht',
};

/** Kurzform neben dem Pegel; die lange steht im Tooltip. */
const OCCUPANCY_SHORT = { 1: 'wenig los', 2: 'mäßig voll', 3: 'sehr voll', 4: 'ausgebucht' };

/**
 * Stufe auf 1-4 bringen. Ist ein Zug voll ausgebucht, meldet die DB nicht 4,
 * sondern 99 - das stand dann als "Stufe 99" da. Alles über 4 ist ausgebucht.
 */
function occLevel(v) {
  return typeof v === 'number' && v > 0 ? Math.min(v, 4) : 0;
}

function occupancyOf(journey, travelClass) {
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
function zonesLabel(zones) {
  const z = [...new Set((zones || []).map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
  if (z.length === 0) return 'Tarif der MVV';
  const name = (n) => (n === 0 ? 'M' : String(n));
  return z.length === 1 ? `Zone ${name(z[0])}` : `Zonen ${name(z[0])}–${name(z[z.length - 1])}`;
}

const el = (tag, className, text) => {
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
const ICONS = {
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

function icon(name) {
  const i = el('span', 'badge__icon');
  i.setAttribute('aria-hidden', 'true');
  i.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" '
    + `stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return i;
}

/**
 * Hin- und Rückfahrt zusammen.
 *
 * WOZU: Wer eine Rückfahrt sucht, hat sich für eine Hinfahrt schon
 * entschieden - und will dann sehen, was beides zusammen kostet und wie
 * viel Zeit am Ziel bleibt. Die Hinfahrt verschwand bisher aus dem Blick,
 * sobald die Suche auf die Gegenrichtung umgestellt hatte.
 *
 * Die Hinfahrt steht fest (die ausgewählte), die Rückfahrt ist die gerade
 * in der Liste markierte - ein Klick in der Liste wechselt sie, und die
 * Summe rechnet sich neu.
 *
 * @param {object} hin    Eintrag der Hinfahrt, wie ihn rank() liefert
 * @param {?object} zurueck Eintrag der gewählten Rückfahrt, oder null
 */
export function renderTripPair(container, hin, zurueck, state, actions) {
  container.replaceChildren();

  const zeile = (titel, eintrag, hinweis) => {
    const kopf = el('div', 'pair__head');
    kopf.append(el('span', 'pair__label', titel));
    if (hinweis) kopf.append(el('span', 'pair__hint', hinweis));
    container.append(kopf);
    if (eintrag) {
      container.append(renderCard(eintrag, -1, {}, state, null, actions));
    } else {
      container.append(el('p', 'pair__empty', 'Noch keine Rückfahrt gewählt — '
        + 'oben im Reiter „Rückfahrten" eine aussuchen.'));
    }
  };

  zeile('Hinfahrt', hin, hin ? `${formatTime(hin.journey.departure)} → ${formatTime(hin.journey.arrival)}` : '');
  zeile('Rückfahrt', zurueck, zurueck
    ? `${formatTime(zurueck.journey.departure)} → ${formatTime(zurueck.journey.arrival)}`
    : '');

  container.append(renderPairSummary(hin, zurueck, state));
}

/**
 * Die Summe unter beiden Fahrten.
 *
 * Drei Zahlen, und jede nur, wenn sie wirklich bekannt ist: Gesamtpreis
 * (beide Preise müssen da sein - eine Summe aus einem Preis und einer
 * Lücke wäre eine Falschaussage), reine Fahrzeit und die Zeit, die
 * zwischen Ankunft und Rückfahrt am Ziel bleibt.
 */
function renderPairSummary(hin, zurueck, state) {
  const box = el('div', 'pair__sum');
  if (!hin || !zurueck) {
    box.append(el('span', 'pair__sum-note', 'Sobald eine Rückfahrt gewählt ist, steht hier die Summe.'));
    return box;
  }

  const a = hin.journey;
  const b = zurueck.journey;

  const paar = (label, wert) => {
    const t = el('span', 'pair__sum-item');
    t.append(el('span', 'pair__sum-label', label));
    t.append(el('span', 'pair__sum-value', wert));
    box.append(t);
  };

  // PREIS nur, wenn beide einen haben. Sonst steht da eine Summe, die
  // weniger ist als die Reise kostet - schlimmer als keine Angabe.
  const pa = hin.price;
  const pb = zurueck.price;
  if (typeof pa === 'number' && typeof pb === 'number') {
    // formatPrice() will das Preis-Objekt, nicht den blossen Betrag - und
    // kuemmert sich selbst um Waehrung und das "ca." bei Schaetzungen.
    // Ist auch nur eine Richtung geschaetzt, ist es die Summe ebenso.
    // Verschiedene Waehrungen (Hin in Euro, Rueck in Franken) erst in die
    // Anzeigewaehrung umrechnen; ohne Kurs bleibt es bei der alten Summe.
    const ca = a.price?.currency || 'EUR';
    const cb = b.price?.currency || 'EUR';
    const va = convertAmount(pa, ca, displayCurrency());
    const vb = convertAmount(pb, cb, displayCurrency());
    const gleich = va != null && vb != null;
    const umgerechnet = gleich && (ca !== displayCurrency() || cb !== displayCurrency());
    paar('Zusammen', formatPrice({
      amount: gleich ? va + vb : pa + pb,
      currency: gleich ? displayCurrency() : (ca === cb ? ca : 'EUR'),
      estimated: Boolean(a.price?.estimated || b.price?.estimated || umgerechnet),
      basedOnReal: Boolean(a.price?.estimated || b.price?.estimated || umgerechnet),
    }) || '—');
  } else {
    paar('Zusammen', 'Preis nur für eine Richtung bekannt');
  }

  paar('Fahrzeit', formatDuration((a.durationMin || 0) + (b.durationMin || 0)));

  // ZEIT AM ZIEL: zwischen Ankunft der Hinfahrt und Abfahrt der Rückfahrt.
  // Negativ heisst, die Rückfahrt liegt vor der Ankunft - das kommt vor,
  // wenn jemand die Uhrzeit von Hand zurückgedreht hat, und gehört gesagt.
  const an = Date.parse(a.arrivalReal || a.arrival || '');
  const ab = Date.parse(b.departureReal || b.departure || '');
  if (Number.isFinite(an) && Number.isFinite(ab)) {
    const min = Math.round((ab - an) / 60000);
    if (min < 0) {
      const warn = el('span', 'pair__sum-item pair__sum-item--warn');
      warn.append(el('span', 'pair__sum-label', 'Achtung'));
      warn.append(el('span', 'pair__sum-value', 'Die Rückfahrt fährt vor der Ankunft der Hinfahrt.'));
      box.append(warn);
    } else {
      paar('Am Ziel', formatDuration(min));
    }
  }

  return box;
}

/**
 * Eine gemerkte Reise als dieselbe Karte wie in der Trefferliste: Zeiten,
 * Abzeichen, Zugkette, Streckenverlauf mit Wetter. Die Bewertung fehlt der
 * gespeicherten Verbindung - der Komfort wird hier neu bestimmt.
 */
export function renderJourneyCard(journey, state, actions) {
  const c = comfortOf(journey, state.modelPrefs);
  const entry = { journey, comfort: c.score, comfortHits: c.hits, comfortPerLeg: c.perLeg };
  return renderCard(entry, -1, {}, state, null, actions);
}

export function renderResults(container, ranked, marks, state, onSelect, onMore, liveCtl, onEarlier) {
  container.replaceChildren();

  // Eine laufende Verfolgung, die in dieser Liste nicht vorkommt, bekommt
  // eine eigene Zeile oben. Sonst verschwindet sie nach einer neuen Suche
  // oder nach dem Umdisponieren aus dem Blickfeld, obwohl sie weiterläuft.
  const tracked = liveCtl?.tracked?.();
  if (tracked && !ranked.some((e) => liveCtl.isTracking(e.journey))) {
    container.append(renderTrackedBar(tracked, liveCtl));
  }

  if (ranked.length === 0) {
    // Nur nach einer Suche - beim Öffnen einer geteilten Fahrt hat noch
    // niemand gesucht, und "keine Verbindungen" wäre dort falsch.
    if (state.lastPayload) container.append(el('p', 'empty', 'Keine Verbindungen gefunden.'));
    return;
  }

  // Frühere Abfahrten — oben, wo sie hingehören: eine Verbindung eine halbe
  // Stunde vor der gesuchten steht in der Liste vor ihr, nicht dahinter.
  // Die Uhrzeit im Suchformular ist ja nur der Wunsch; ob eine Viertelstunde
  // früher besser passt, sieht man erst an den Treffern.
  if (state.scrollBackCtx || state.loadingEarlier) {
    container.append(renderEarlier(state, onEarlier));
  }

  const visible = Math.min(state.visible ?? ranked.length, ranked.length);
  for (let index = 0; index < visible; index++) {
    const entry = ranked[index];
    // Im Nerd-Mode stehen die Verbindungen nach Routenvarianten sortiert.
    // Der Kopf trennt sie sichtbar - sonst wirkt die Liste wie eine
    // Rangfolge, obwohl sie eine Auswahl zwischen Wegen ist.
    if (state.mode === 'nerd' && entry.group?.first) {
      container.append(renderGroupHead(entry.group));
    }
    container.append(renderCard(entry, index, marks, state, onSelect, liveCtl));
  }

  const rest = ranked.length - visible;
  if (rest > 0 || state.scrollCtx || state.loadingMore) {
    container.append(renderMore(ranked, marks, visible, rest, state, onMore));
  }
}

/**
 * Der Knopf am Fuß der Liste.
 *
 * Er tut zwei verschiedene Dinge, und das steht auch dran: solange noch
 * geladene Verbindungen verborgen sind, klappt er nur auf. Danach holt er
 * die nächste Seite bei der ÖBB.
 *
 * Beim Aufklappen nennt er zusätzlich, ob unter den verborgenen Treffern
 * eine ausgezeichnete steckt - sonst müsste man blind klicken, um zu
 * wissen, ob es sich lohnt.
 */
function renderMore(ranked, marks, visible, rest, state, onMore) {
  const btn = el('button', 'more');
  btn.type = 'button';

  if (state.loadingMore) {
    btn.disabled = true;
    btn.append(el('span', 'more__label', 'Lade spätere Verbindungen …'));
    return btn;
  }

  if (rest > 0) {
    btn.append(el('span', 'more__label',
      rest === 1 ? 'Eine weitere Verbindung anzeigen' : `${rest} weitere Verbindungen anzeigen`));

    const hidden = ranked.slice(visible);
    const teasers = [];
    if (marks.cheapest && hidden.includes(marks.cheapest)) teasers.push('die günstigste');
    if (marks.fastest && hidden.includes(marks.fastest)) teasers.push('die schnellste');
    if (marks.comfiest && hidden.includes(marks.comfiest)) teasers.push('die bequemste');
    if (teasers.length > 0) {
      btn.append(el('span', 'more__hint', `darunter ${teasers.join(' und ')}`));
    }
  } else {
    btn.append(el('span', 'more__label', 'Spätere Verbindungen laden'));
    btn.append(el('span', 'more__hint', 'sucht ab der letzten Abfahrt weiter'));
  }

  btn.addEventListener('click', () => onMore && onMore());
  return btn;
}

/** Der Knopf am Kopf der Liste: eine Seite früherer Abfahrten nachladen. */
function renderEarlier(state, onEarlier) {
  const btn = el('button', 'more');
  btn.type = 'button';

  if (state.loadingEarlier) {
    btn.disabled = true;
    btn.append(el('span', 'more__label', 'Lade frühere Verbindungen …'));
    return btn;
  }

  btn.append(el('span', 'more__label', 'Frühere Verbindungen laden'));
  btn.append(el('span', 'more__hint', 'sucht vor der ersten Abfahrt weiter'));
  btn.addEventListener('click', () => onEarlier && onEarlier());
  return btn;
}

/** Hinweiszeile auf eine verfolgte Verbindung, die nicht in der Liste steht. */
function renderTrackedBar(journey, liveCtl) {
  const bar = el('div', 'tracked-bar');
  bar.append(el('span', 'tracked-bar__label', journey.shared ? 'Geteilte Fahrt' : 'Du verfolgst'));

  const trains = (journey.legs || []).filter((l) => l.mode === 'train');
  const to = trains[trains.length - 1]?.to?.name;
  bar.append(el('span', 'tracked-bar__text',
    `${formatTime(journey.departure)} → ${formatTime(journey.arrival)}`
    + (to ? ` · ${to}` : '')));

  if (journey.rerouted) bar.append(el('span', 'tracked-bar__tag', 'umdisponiert'));

  const stop = el('button', 'tracked-bar__stop', 'beenden');
  stop.type = 'button';
  stop.addEventListener('click', () => liveCtl.toggle(journey));
  bar.append(stop);
  return bar;
}

/** Trennzeile vor der ersten Verbindung einer Routenvariante. */
function renderGroupHead(group) {
  const head = el('div', 'group-head');
  head.append(el('span', 'group-head__label', group.label));
  head.append(el('span', 'group-head__count',
    group.size === 1 ? '1 Verbindung' : `${group.size} Verbindungen`));
  return head;
}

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

/**
 * "Gl. 15" als Kästchen: "Gl." links, die Nummer rechts - mit gleicher
 * Mindestbreite (CSS) stehen so "Gl." UND die Endziffern untereinander,
 * die 2 von "Gl. 2" unter der 5 von "Gl. 15".
 */
export function platformLabel(className, nr) {
  const n = el('span', className, 'Gl. ');
  n.append(el('span', 'gl__nr', gleisNr(nr)));
  return n;
}

function platformPill(leg, ort) {
  // Gleiswechsel laut Echtzeit: das neue Gleis, hervorgehoben, das alte im Tooltip.
  const neu = ort.platformReal && String(ort.platformReal) !== String(ort.platform || '') ? ort.platformReal : null;
  const pill = platformLabel('leg__platform', platformText(leg, neu || ort.platform, ort));
  if (neu) {
    pill.classList.add('is-changed');
    pill.title = ort.platform ? `Gleiswechsel: jetzt Gleis ${neu} statt ${ort.platform}` : `Gleis ${neu} laut Echtzeit`;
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
const U_UND_S = /\b(hbf|hauptbahnhof|marienplatz|karlsplatz|stachus|ost|ostbahnhof|harras|giesing|moosach|feldmoching|neuperlach s(ü|ue|u)d)\b/i;

/** Liegt der Halt in München? Nach Namen, sonst nach Lage (wie Mvg::inArea). */
function inMuenchen(ort) {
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

function isSBahn(leg) {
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
    if (gleis) s.append(el('span', 'journey__platform', `Gl. ${platformText(leg, gleis, ort)}`));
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

function renderCard(entry, index, marks, state, onSelect, liveCtl) {
  const j = entry.journey;
  const card = el('article', 'journey');
  // Die Position in der Rangliste: select() in app.js schaltet daran die
  // Auswahl um, ohne die Liste neu zu bauen. Die Kinder der Liste taugen
  // dafür nicht - im Nerd-Modus stehen Gruppenköpfe dazwischen.
  card.dataset.index = String(index);
  // Staffelung beim Hereingleiten nach einer Suche - nach acht Karten ist
  // man ohnehin unter dem Bildschirmrand.
  card.style.setProperty('--i', String(Math.min(index, 8)));
  if (index === 0) card.classList.add('journey--best');
  if (index === state.selectedIndex) card.classList.add('is-selected');

  // Auswahl steuert, welche Route auf der Karte hervorgehoben wird.
  card.addEventListener('click', (e) => {
    // Klicks auf Links und das Aufklappen der Details nicht abfangen.
    if (e.target.closest('a, summary')) return;
    if (onSelect) onSelect(index);
  });

  // --- Kopf: Zeiten, Dauer, Preis ---
  const head = el('header', 'journey__head');

  // Zeiten. Liegt eine Ist-Zeit vor und weicht sie ab, steht der Fahrplanwert
  // durchgestrichen daneben - sonst müsste man raten, was gilt.
  const times = el('div', 'journey__times');
  const timePair = (plan, real) => {
    const p = formatTime(plan);
    const r = real ? formatTime(real) : null;
    if (!r || r === p) {
      times.append(el('span', 'journey__time', p));
      return;
    }
    times.append(el('span', 'journey__time journey__time--planned', p));
    // Früher als geplant ist keine Verspätung: grün statt rot.
    const frueh = Date.parse(real) < Date.parse(plan);
    times.append(el('span', 'journey__time journey__time--real' + (frueh ? ' is-early' : ''), r));
  };
  timePair(j.departure, j.departureReal);
  times.append(el('span', 'journey__arrow', '→'));
  timePair(j.arrival, j.arrivalReal);
  appendDayShift(times, j.departure, j.arrivalReal || j.arrival, 'journey__day');

  const meta = el('div', 'journey__meta');
  meta.append(el('span', 'journey__duration', formatDuration(j.durationMin)));
  meta.append(
    el(
      'span',
      'journey__changes',
      j.changes === 0 ? 'direkt' : `${j.changes} Umstieg${j.changes > 1 ? 'e' : ''}`
    )
  );

  const km = kmLabel(j);
  if (km) meta.append(km);

  const left = el('div', 'journey__main');
  left.append(times);
  const strecke = stationsLine(j);
  if (strecke) left.append(strecke);
  left.append(meta);
  const leiste = journeyBar(j);
  if (leiste) left.append(leiste);

  const right = el('div', 'journey__price-box');
  const priceText = formatPrice(j.price);
  if (priceText) {
    const p = el('div', 'journey__price', priceText);
    if (j.price.estimated) p.classList.add('journey__price--est');
    if (j.price.covered) p.classList.add('journey__price--covered');
    // Umgerechnet (Anzeigewährung in den Einstellungen): Original als Tooltip.
    const orig = priceTitle(j.price);
    if (orig) p.title = orig;
    right.append(p);

    right.append(el('div', 'journey__price-label', priceOrigin(j.price)));

    // Zubringer in München: für das Stück in der Stadt braucht es ein
    // eigenes Ticket - außer man hat den Flexpreis mit City-Ticket.
    if (j.feeder) {
      const fp = j.feeder.price;
      const betrag = fp && !fp.covered && typeof fp.amount === 'number' ? `${formatPrice(fp)} ` : '';
      const z = el('div', 'journey__price-alt', `+ ${betrag}MVV ${zonesLabel(j.feeder.tariffZones)}`);
      z.title = 'Für die Fahrt in der Stadt. Im Flexpreis der DB ist das City-Ticket enthalten, '
        + 'mit Deutschlandticket fährt man ohnehin.';
      right.append(z);
    }
  } else if (j.source === 'mvg') {
    // Stadtfahrt: die MVG nennt die Tarifzonen, keinen Preis.
    right.append(el('div', 'journey__price journey__price--none', 'MVV'));
    right.append(el('div', 'journey__price-label', zonesLabel(j.tariffZones)));
  } else {
    right.append(el('div', 'journey__price journey__price--none', '–'));
    right.append(el('div', 'journey__price-label', 'kein Preis'));
  }

  // KOMPAKT (gemerkte Reise unter "Reisen"): ohne Preis. Gebucht ist meist
  // schon, und der Preis von damals stimmt heute ohnehin nicht mehr - wer
  // neu kaufen will, hat "Neu suchen".
  if (liveCtl?.compact) head.append(left);
  else head.append(left, right);
  card.append(head);

  // --- Badges ---
  const badges = el('div', 'badges');
  // Gibt das Abzeichen zurück, damit der Aufrufer noch einen Titel
  // dranhängen kann. Die meisten brauchen ihn nicht.
  //
  // DREI ARTEN, drei Gewichte: Auszeichnungen ("schnellste") farbig mit
  // Icon, Warnungen farbig mit Rand, Kennzahlen (Pünktlichkeit, Auslastung)
  // ruhig umrandet - dort ist nur der Wert eingefärbt. Früher sahen alle
  // gleich aus, und der Blick fand die Warnung nicht zwischen den Fakten.
  const add = (text, cls, ico) => {
    const n = el('span', `badge ${cls}`);
    if (ico) n.append(icon(ico));
    n.append(text);
    badges.append(n);
    return n;
  };
  const fact = (ico, value, text, tone) => {
    const n = el('span', 'badge badge--fact');
    n.dataset.tone = tone;
    if (ico) n.append(icon(ico));
    n.append(el('span', 'badge__value', value));
    if (text) n.append(text);
    badges.append(n);
    return n;
  };

  // Selbst zusammengestellt, nicht so im Fahrplan: das gehört kenntlich
  // gemacht, sonst sucht man diese Verbindung im Ticketshop vergeblich.
  // Anklickbar, weil eine Entscheidung unter Zeitdruck zurücknehmbar sein muss.
  if (j.rerouted) {
    if (j.original && liveCtl?.undoAlternative) {
      const undo = el('button', 'badge badge--rerouted badge--undo', 'umdisponiert');
      undo.type = 'button';
      undo.append(el('span', 'badge__undo-hint', 'zurück'));
      undo.title = 'Zurück zur ursprünglichen Verbindung';
      undo.addEventListener('click', (e) => {
        e.stopPropagation();
        liveCtl.undoAlternative(j);
      });
      badges.append(undo);
    } else {
      add('umdisponiert', 'badge--rerouted', 'swap');
    }
  }

  if (marks.cheapest === entry) add('günstigste', 'badge--price', 'tag');
  if (marks.fastest === entry) add('schnellste', 'badge--fast', 'bolt');
  if (marks.comfiest === entry) add('bequemste', 'badge--comfort', 'seat');
  if (marks.fewestChanges === entry && j.changes === 0) add('umstiegsfrei', 'badge--direct', 'direct');

  if (state.mode === 'nerd') {
    add(`Komfort ${entry.comfort.toFixed(1)}`, 'badge--score');
    // Innerhalb einer Routenvariante ist die interessante Frage nicht der
    // Rang, sondern der Abstand zur schnellsten Option desselben Weges.
    const g = entry.group;
    if (g) {
      if (g.first) add('beste dieser Route', 'badge--variant');
      else if (g.slowerThanBest > 0) add(`+${formatDuration(g.slowerThanBest)}`, 'badge--variant');
    }
  }
  for (const hit of entry.comfortHits) add(hit, 'badge--rule');

  // Fußwege zwischen verschiedenen Halten — oft der Grund, warum eine
  // Verbindung schneller ist als erwartet.
  const walks = (j.legs || []).filter((l) => l.mode === 'walk' && l.changesPlace);
  if (walks.length > 0) {
    add(walks.length === 1 ? 'mit Fußweg' : `${walks.length} Fußwege`, 'badge--walk', 'walk');
  }

  // AUSFALL ZUERST. Ein ausgefallener Zug stand in der Liste bisher gar
  // nicht drin — die Verbindung sah aus wie jede andere, und man erfuhr es
  // erst am Bahnsteig. Er gehört an die erste Stelle der Zeile, noch vor
  // Verspätung und knappem Umstieg: die sind dann ohnehin gegenstandslos.
  const ausfaelle = (j.legs || []).filter((l) => l.mode === 'train' && l.cancelled);
  if (ausfaelle.length > 0) {
    add(
      ausfaelle.length === 1 ? `${trainLabel(ausfaelle[0])} fällt aus` : `${ausfaelle.length} Züge fallen aus`,
      'badge--cancelled', 'warn'
    );
  } else if (j.reachable === false && !nurTaktGekappt(j)) {
    // HAFAS rechnet jede Verbindung gegen die Echtzeitlage nach. Passt sie
    // nicht mehr - meist, weil eine Verspätung den Anschluss gekappt hat -,
    // steht das hier, bevor man sie bucht.
    const b = add('laut Echtzeit nicht erreichbar', 'badge--cancelled', 'warn');
    b.title = 'Nach der aktuellen Verspätungslage ist mindestens ein Anschluss dieser Verbindung nicht zu schaffen.';
  }

  // Verspätung, sofern die DB Echtzeitdaten geliefert hat.
  if (typeof j.delay === 'number' && j.delay > 0) {
    add(`+${j.delay} min`, j.delay >= 5 ? 'badge--risky' : 'badge--tight', 'clock');
  } else if (j.delay === 0) {
    add('pünktlich', 'badge--ontime', 'clock');
  }

  // Knappe Umstiege sind der häufigste Grund, warum eine Verbindung platzt.
  // Mit Echtzeit zählt die tatsächliche Lücke, nicht die im Fahrplan.
  //
  // Gewarnt wird nur, wenn es wirklich knapp ist - dieselben Schwellen wie
  // `transferRisk` im Backend (unter 5 riskant, unter 10 knapp). Früher
  // reichte jede Abweichung vom Fahrplan: nachts stand dann „nur noch
  // 120 min Umstieg" an einer Verbindung, an der zwei Minuten Verspätung
  // nichts ändern. Und wird der Umstieg durch die Echtzeit länger, ist das
  // keine Warnung, sondern Entwarnung.
  //
  // Wo die Pünktlichkeit des Zubringers bekannt ist, entscheidet SIE (siehe
  // missChance in prefetch.js): acht Minuten nach einem EC mit 60 %
  // Pünktlichkeit sind wackeliger als vier nach einer S-Bahn, die fast immer
  // pünktlich ist - und zwanzig nach einem verlässlichen ICE gar nichts.
  //
  // TAKTVERKEHR FÄNGT AUF. Ein verpasster Umstieg auf den Bus 181 kostet
  // sieben Minuten, nicht die Verbindung. Solche Umstiege zählen deshalb
  // nicht als Warnung, sondern bekommen ein ruhiges Kennzeichen mit der
  // nächsten Fahrt - siehe taktAuffang(). Gewarnt wird nur noch für die
  // übrigen Umstiege, also wie bisher für Fern- und Regionalverkehr und für
  // eine Linie, die laut Tafel in der nächsten Stunde nicht mehr fährt.
  const luecke = (l) => (typeof l.transferMinLive === 'number' ? l.transferMinLive : l.transferMin);
  const umstiege = j.legs.filter((l) => l.mode === 'train' && typeof l.transferMin === 'number');
  const sonst = umstiege.filter((l) => !taktAuffang(l));
  const engster = sonst.reduce((a, b) => (a === null || luecke(b) < luecke(a) ? b : a), null);
  const plan = engster ? engster.transferMin : null;
  const live = typeof engster?.transferMinLive === 'number' ? engster.transferMinLive : null;
  const gap = engster ? luecke(engster) : null;
  const risiken = sonst.map((l) => missChance(j, l)).filter(Boolean);
  const schlimmstes = risiken.sort((a, b) => b.chance - a.chance)[0] || null;
  let umstiegGewarnt = true;
  if (typeof gap === 'number' && gap < 0) {
    add(`Anschluss weg (${gap} min)`, 'badge--risky', 'warn');
  } else if (schlimmstes && schlimmstes.chance >= RISK_SHOW) {
    const b = add(`${schlimmstes.gap} min Umstieg · wackelig`,
      schlimmstes.chance >= RISK_HIGH ? 'badge--risky' : 'badge--tight', 'warn');
    b.title = `Nach ${trainLabel(schlimmstes.feeder)} (zu ${Math.round(schlimmstes.rate * 100)} % pünktlich) `
      + `ist der Anschluss in etwa ${Math.max(1, Math.round(schlimmstes.chance * 10))} von 10 Fällen weg.`;
  } else if (!schlimmstes && typeof gap === 'number' && gap < 10) {
    const knapper = live !== null && typeof plan === 'number' && live < plan;
    add(
      knapper ? `nur noch ${gap} min Umstieg` : gap < 5 ? `nur ${gap} min Umstieg` : `${gap} min Umstieg`,
      gap < 5 ? 'badge--risky' : 'badge--tight', 'warn'
    );
  } else {
    umstiegGewarnt = false;
  }

  // Der knappste Umstieg im Takt, ruhig angeschrieben - aber nur, wenn
  // nicht schon eine echte Warnung dasteht, und nur, wo prefetch.js die
  // Tafel gefragt hat (knapp oder wackelig). Sieben Minuten auf einen Bus im
  // Sieben-Minuten-Takt sind keine Zeile wert.
  const taktEng = umstiege
    .filter((l) => taktAuffang(l) && l.nextOnLineState)
    .sort((a, b) => luecke(a) - luecke(b))[0];
  if (taktEng && !umstiegGewarnt) {
    const g = luecke(taktEng);
    const n = taktEng.nextOnLine;
    const b = add(
      `${g < 0 ? 'Umstieg verpasst' : `${g} min Umstieg`} · ${n ? `${naechste(taktEng)} +${n.laterMin} min` : 'Takt'}`,
      'badge--takt', 'swap'
    );
    b.title = n
      ? `Klappt der Umstieg nicht, fährt ${naechste(taktEng, true)} um ${formatTime(n.real || n.planned)}.`
      : `${trainLabel(taktEng)} fährt im Takt — die nächste Fahrt wird auf der Abfahrtstafel nachgeschaut.`;
  }

  // KLAPPT DIE REISE? Eine Zahl für alle Anschlüsse und Ausfälle zusammen
  // (reliabilityOf in prefetch.js). Ein Tipp klappt auf, woraus sie besteht.
  const sicher = reliabilityOf(j, taktAuffang);
  if (sicher && !j.legs.some((l) => l.cancelled)) {
    const pz = Math.max(0, Math.min(99, Math.floor(sicher.p * 100)));
    const b = el('button', 'badge badge--fact badge--reliab');
    b.type = 'button';
    b.dataset.tone = pz >= 90 ? 'good' : pz >= 75 ? 'warn' : 'bad';
    b.append(icon('swap'), el('span', 'badge__value', `${pz} %`), 'klappt');
    if (sicher.estimate) b.classList.add('is-estimate');
    b.title = 'Wie sicher klappt die Reise: alle Anschlüsse halten, kein Zug fällt aus. Tippen für Details.';
    b.setAttribute('aria-expanded', 'false');
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const offen = card.querySelector('.reliab__detail');
      if (offen) { offen.remove(); b.setAttribute('aria-expanded', 'false'); return; }
      const p = el('p', 'reliab__detail');
      p.textContent = sicher.parts.map((x) => `${x.label} ${Math.floor(x.p * 100)} %${x.estimate ? ' (geschätzt)' : ''}`).join(' · ')
        + (sicher.estimate ? ' — geschätzt, wo es noch keine Statistik zum Zubringer gibt.' : '');
      badges.after(p);
      b.setAttribute('aria-expanded', 'true');
    });
    badges.append(b);
  }

  // PÜNKTLICHKEIT AUF DIE KARTE. Die Statistik sammelt sich mit jeder
  // Nutzung und stand bisher nur im aufgeklappten Detailbereich — also genau
  // dort, wo man sie beim Vergleich zweier Verbindungen nicht sieht.
  //
  // Gezeigt wird der SCHWÄCHSTE Abschnitt, nicht der Durchschnitt: eine
  // Verbindung ist so pünktlich wie ihr unpünktlichster Zug, und bei einem
  // Umstieg entscheidet ohnehin er.
  const hist = Object.values(j.history || {});
  if (hist.length > 0) {
    const schwächster = hist.reduce((a, b) => (a.rate ?? 1) <= (b.rate ?? 1) ? a : b);
    const quote = Math.round((schwächster.rate ?? 0) * 100);
    const eigen = hist.some((h) => h.source !== 'baseline');
    const b = fact('clock', `${quote} %`, 'pünktlich', quote >= 80 ? 'good' : quote >= 60 ? 'warn' : 'bad');
    b.title = eigen
      ? `Aus eigenen Messungen: im Schnitt +${(schwächster.avg ?? 0).toFixed(1).replace('.', ',')} min.`
      : 'Näherung aus der Jahresstatistik des Betreibers — noch keine eigenen Messungen.';
    // Gestrichelt: geschätzt, nicht gemessen.
    if (!eigen) b.classList.add('is-estimate');
  }

  // Auslastung: die höchste gemeldete Stufe über alle Abschnitte.
  // Als Pegel aus vier Balken, wie man es von der DB kennt - das liest man
  // schneller als "mittel ausgelastet".
  const occ = occupancyOf(j, state.travelClass);
  if (occ) {
    const n = el('span', 'badge badge--fact badge--occ');
    n.dataset.tone = occ.level <= 1 ? 'good' : occ.level === 2 ? 'warn' : 'bad';
    const pegel = el('span', 'occ-meter');
    pegel.setAttribute('aria-hidden', 'true');
    for (let i = 1; i <= 4; i++) pegel.append(el('i', i <= occ.level ? 'is-on' : null));
    n.append(pegel, OCCUPANCY_SHORT[occ.level] || occ.label);
    n.title = `${state.travelClass === 1 ? '1.' : '2.'} Klasse: ${occ.label} (Prognose der DB)`;
    badges.append(n);
  }

  // Die DB markiert selbst, wo das Deutschlandticket gilt.
  const dTicketLegs = (j.legs || []).filter((l) => l.dTicket).length;
  if (dTicketLegs > 0) {
    add(
      dTicketLegs === 1 ? 'D-Ticket auf 1 Abschnitt' : `D-Ticket auf ${dTicketLegs} Abschnitten`,
      'badge--dticket', 'ticket'
    );
  }

  if (badges.childElementCount > 0) card.append(badges);

  // --- Zugkette ---
  const chain = el('div', 'chain');
  for (const leg of j.legs.filter((l) => l.mode === 'train')) {
    const type = typeOf(leg);
    const chip = el('span', 'chip');
    chip.classList.add(type.longDistance ? 'chip--fern' : 'chip--nah');
    if (type.night) chip.classList.add('chip--night');

    // Beschriftung aus einer Hand: im Nahverkehr die Linie, im Fernverkehr
    // die Zugnummer - siehe trainLabel(). Die Gattung normalisiert es selbst.
    chip.textContent = trainLabel(leg);

    // Fahrzeugmodell direkt am Chip, wenn wir es kennen.
    const ce = entry.comfortPerLeg.find((c) => c.leg === leg);
    if (ce?.model) {
      chip.append(el('span', 'chip__series', ce.model.label));
    } else if (leg.series) {
      chip.append(el('span', 'chip__series', leg.series));
    }

    chip.title = [
      type.long,
      ce?.model ? `Fahrzeug: ${ce.model.label}` : null,
      leg.series ? `Baureihe ${leg.series}` : null,
      ce?.model?.note || type.note,
      leg.dTicket || null,
    ].filter(Boolean).join(' — ');
    chain.append(chip);
  }
  card.append(chain);

  // Beginnt der erste Zug am Einstieg, sagt die Echtzeit vor der Abfahrt
  // nichts - der einfahrende Zug schon: ab wann man einsteigen kann.
  const ersterZug = j.legs.find((l) => l.mode === 'train');
  const bereit = ersterZug ? readyLine(ersterZug, 'journey__ready') : null;
  if (bereit) card.append(bereit);

  // --- Live verfolgen, Rückfahrt ---
  // Stehen vor den Details, weil sie die häufigsten Handlungen sind.
  const aktionen = el('div', 'card-actions');
  if (liveCtl?.trackable(j)) {
    const tracking = liveCtl.isTracking(j);
    const btn = el('button', 'live-btn', tracking ? 'Verfolgung beenden' : 'Live verfolgen');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(tracking));
    if (tracking) btn.classList.add('is-on');
    btn.title = 'Verspätungen, Gleise und Meldungen dieser Verbindung — mit GPS-Mitfahrt.';
    btn.addEventListener('click', (e) => {
      e.stopPropagation(); // nicht zugleich die Karte umschalten
      liveCtl.toggle(j);
    });
    aktionen.append(btn);
  }
  // Mit einem Tipp zurück: Start und Ziel getauscht, ab der Ankunft dieser
  // Verbindung. Vorher hieß das: tauschen, Datum prüfen, Uhrzeit ausrechnen.
  if (liveCtl?.returnTrip) {
    const back = el('button', 'live-btn return-btn', 'Rückfahrt');
    back.type = 'button';
    back.title = 'Rückfahrt suchen — ab einer Stunde nach der Ankunft dieser Verbindung.';
    back.addEventListener('click', (e) => {
      e.stopPropagation();
      // Den ganzen Eintrag, nicht nur die Verbindung: der Reiter
      // „Hin & zurück“ zeichnet die Hinfahrt später als Karte neu und
      // braucht dazu Komfort- und Preisangaben aus der Bewertung.
      liveCtl.returnTrip(entry);
    });
    aktionen.append(back);
  }
  // Merken: die Verbindung unter "Reisen" ablegen - für die Fahrt am
  // Freitag, die man am Dienstag aussucht. Siehe trips.js. Unter "Reisen"
  // selbst ein schlichtes ✕ statt "★ Gemerkt": dort ist alles gemerkt.
  if (liveCtl?.compact && liveCtl?.toggleSave) {
    const weg = el('button', 'live-btn trip__remove', '✕');
    weg.type = 'button';
    weg.title = 'Aus „Reisen" entfernen';
    weg.setAttribute('aria-label', 'Aus „Reisen" entfernen');
    weg.addEventListener('click', (e) => {
      e.stopPropagation();
      liveCtl.toggleSave(j);
    });
    aktionen.append(weg);
  } else if (liveCtl?.toggleSave) {
    const gemerkt = liveCtl.isSaved(j);
    const merk = el('button', 'live-btn save-btn' + (gemerkt ? ' is-on' : ''), gemerkt ? '★ Gemerkt' : '☆ Merken');
    merk.type = 'button';
    merk.setAttribute('aria-pressed', String(gemerkt));
    merk.title = gemerkt ? 'Aus „Reisen" entfernen' : 'Unter „Reisen" merken — mit Zügen und Gleisen, am Reisetag direkt verfolgen.';
    merk.addEventListener('click', (e) => {
      e.stopPropagation();
      const jetzt = liveCtl.toggleSave(j);
      merk.textContent = jetzt ? '★ Gemerkt' : '☆ Merken';
      merk.classList.toggle('is-on', jetzt);
      merk.setAttribute('aria-pressed', String(jetzt));
    });
    aktionen.append(merk);
  }
  if (aktionen.childElementCount > 0) card.append(aktionen);

  // --- Detailbereich ---
  //
  // Der Zustand "aufgeklappt" hängt an der Verbindung, nicht am Element: die
  // Liste wird neu gezeichnet, sobald Ersatzverbindungen oder Tarife
  // nachgeladen sind, und klappte dabei alles wieder zu - mitten im Lesen.
  //
  // ERST BEIM AUFKLAPPEN GEBAUT. Jeder Klick in der Liste zeichnet sie neu,
  // und der Streckenverlauf ist der größte Teil davon: Halte, Umstiegspläne,
  // Wagenreihung - gemessen 1300 Elemente für sechs Verbindungen, fast alle
  // in zugeklappten Bereichen, die niemand ansah. Auf schwächeren Telefonen
  // hing so jeder Regler und jede Auswahl spürbar nach.
  const details = el('details', 'journey__details');
  const summary = el('summary', null, 'Streckenverlauf und Details');
  details.append(summary);
  let gebaut = false;
  const bauen = () => {
    if (gebaut) return;
    gebaut = true;
    details.append(renderLegs(j, entry, state, liveCtl));
  };
  details.open = Boolean(j._detailsOpen);
  if (details.open) bauen();
  // Schon beim Klick bauen, VOR dem Aufklappen: `toggle` kommt erst danach,
  // und die weiche Höhe (::details-content) liefe sonst auf den leeren
  // Bereich zu und spränge dann. Enter auf der Überschrift löst auch einen
  // Klick aus; `toggle` bleibt als Rückfallebene.
  summary.addEventListener('click', bauen);
  details.addEventListener('toggle', () => {
    j._detailsOpen = details.open;
    if (details.open) bauen();
  });
  card.append(details);

  // --- Alle Tarife der DB ---
  // Kompakt (Reisen): keine Tarife, kein Buchen - siehe oben beim Preis.
  const fares = liveCtl?.compact ? null : renderFares(j, state, liveCtl);
  if (fares) card.append(fares);

  // --- Schweizer Teil: Preis der SBB-Preisauskunft ---
  const chFares = liveCtl?.compact ? null : renderSwissFare(j, state, liveCtl);
  if (chFares) card.append(chFares);

  // --- Britischer Teil: Tarife von National Rail ---
  const gbFares = liveCtl?.compact ? null : renderBritishFare(j, state, liveCtl);
  if (gbFares) card.append(gbFares);

  // --- Buchen: Shops der berührten Länder, Startland zuerst ---
  // Nicht bei reinen Stadtfahrten (U-Bahn, S-Bahn, Tram, Bus): dafür gilt
  // ein Verbundticket oder das Deutschlandticket, "Buchen bei DB" hilft da
  // nicht weiter.
  const stadt = (j.legs || []).filter((l) => l.mode === 'train')
    .every((l) => ['U', 'S', 'Tram', 'Bus'].includes(typeOf(l)?.label));
  const shops = stadt || liveCtl?.compact ? [] : j.shops || [];
  if (shops.length > 0) {
    const box = el('div', 'shops');
    box.append(el('span', 'shops__label', 'Buchen bei'));

    for (const shop of shops) {
      const a = el('a', 'shops__link', shop.label);
      a.href = shop.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer nofollow';
      if (!shop.prefilled) {
        a.classList.add('shops__link--manual');
        a.title = 'Öffnet die Suche — Orte und Datum müssen dort ggf. selbst eingetragen werden.';
        a.append(el('span', 'shops__hint', '*'));
      }
      box.append(a);
    }

    if (shops.some((s) => !s.prefilled)) {
      box.append(el('span', 'shops__note', '* nicht garantiert vorausgefüllt'));
    }
    card.append(box);
  }

  return card;
}

/**
 * Alle Tarife einer Verbindung, zum Aufklappen.
 *
 * Die Liste zeigt den günstigsten Preis - meist einen Super Sparpreis mit
 * Zugbindung, ohne dass das dasteht. Hier stehen die übrigen daneben, mit
 * ihren Bedingungen und dem Preis einer Sitzplatzreservierung. Geladen wird
 * erst beim Aufklappen: die DB-Antwort ist groß, und die meisten schauen es
 * sich für die meisten Verbindungen nie an.
 */
/**
 * Das Wetter als Emoji, wie früher - farbig, Regen und Nacht auf einen
 * Blick. Bright Sky meldet bei 72 % Regen oft nur "bewölkt": ab 50 %
 * Regenwahrscheinlichkeit zeigt das Symbol darum Regen, bei Frost Schnee.
 * (Von Dezember 2026 bis 1.8 waren es Strichzeichnungen, weil der Mond auf
 * einem Gerät als Kästchen ankam - Emojis hängen an den Schriften des Geräts.)
 * Nebel heißt hier 🌁, gezeichnet wird er aber selbst (NEBEL_SVG): 🌫 kam
 * auf Android als Kästchen an, und 🌁 ist eigentlich eine Brücke.
 * Dazu nennt .wx__icon die Emoji-Schriften ausdrücklich (style.css).
 */
const WX_EMOJI = {
  'clear-day': '☀️', 'clear-night': '🌙', 'partly-cloudy-day': '⛅', 'partly-cloudy-night': '☁️',
  cloudy: '☁️', fog: '🌁', wind: '💨', rain: '🌧️', sleet: '🌨️', snow: '❄️', hail: '🌨️', thunderstorm: '⛈️',
};
/** Das Symbol zu einem Vorhersagewert: icon von Bright Sky, korrigiert über die Regenwahrscheinlichkeit. */
export function wxSymbol(w) {
  const name = w?.icon;
  const nass = ['clear-day', 'clear-night', 'partly-cloudy-day', 'partly-cloudy-night', 'cloudy', 'wind'].includes(name)
    && (w?.precipitationProbability ?? 0) >= 50;
  if (nass) return (w?.temperature ?? 5) <= 0 ? '🌨️' : '🌧️';
  return WX_EMOJI[name] || '🌡️';
}
/**
 * NEBEL GEZEICHNET: 🌁 ist eine Brücke im Nebel - auf dem Handy las man
 * darin eher eine Stadt bei Nacht. 🌫️ wäre richtig, kam auf Android aber
 * als Kästchen an. Deshalb eine eigene kleine Zeichnung in Emoji-Farben:
 * eine graue Wolke, davor drei Nebelstreifen. Unabhängig von den Schriften
 * des Geräts, im hellen wie im dunklen Design gleich.
 */
const NEBEL_SVG = '<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">'
  + '<path d="M6.5 13.5a4 4 0 0 1 .6-7.95A5.5 5.5 0 0 1 17.6 7a3.5 3.5 0 0 1 .4 6.5z" fill="#c9d1da"/>'
  + '<g stroke-linecap="round" stroke-width="2.2" fill="none">'
  + '<path d="M3 14.5h13" stroke="#8d99a6"/>'
  + '<path d="M6 18h15" stroke="#a7b2bd"/>'
  + '<path d="M3 21.5h11" stroke="#8d99a6"/>'
  + '</g></svg>';

/** Das Wettersymbol als Span. */
function wxIcon(w) {
  const zeichen = wxSymbol(w);
  const i = el('span', 'wx__icon', zeichen === '🌁' ? '' : zeichen);
  if (zeichen === '🌁') {
    i.classList.add('wx__icon--svg');
    i.innerHTML = NEBEL_SVG;
  }
  i.setAttribute('aria-hidden', 'true');
  return i;
}
const WX_TEXT = {
  'clear-day': 'klar', 'clear-night': 'klar', 'partly-cloudy-day': 'teils bewölkt', 'partly-cloudy-night': 'teils bewölkt',
  cloudy: 'bewölkt', fog: 'Nebel', wind: 'windig', rain: 'Regen', sleet: 'Schneeregen', snow: 'Schnee',
  hail: 'Hagel', thunderstorm: 'Gewitter',
};

/**
 * Die Orte für das Wetter: das Ziel bei Ankunft und die Umstiege. Nur bis
 * zehn Tage voraus (weiter reicht die Vorhersage nicht) und nicht für
 * Reisen, die schon vorbei sind.
 *
 * @returns {Array<{name: string, lat: number, lon: number, time: number, ziel: boolean}>}
 */
export function weatherPoints(journey, jetzt = Date.now()) {
  const out = [];
  const legs = (journey?.legs || []).filter((l) => l.mode !== 'walk');
  legs.forEach((l, i) => {
    const o = l.to;
    const t = Date.parse(l.arrivalReal || l.arrival || '');
    if (typeof o?.lat !== 'number' || typeof o?.lon !== 'number' || !Number.isFinite(t)) return;
    if (t < jetzt - 3600_000 || t > jetzt + 10 * 86400_000) return;
    out.push({ name: o.name || '', lat: o.lat, lon: o.lon, time: Math.floor(t / 1000), ziel: i === legs.length - 1 });
  });
  return out.slice(-6);
}

/**
 * Die Orte für den Reiter "Wetter" eines Zuges: Einstieg, Halte unterwegs
 * und Ausstieg, je zu der Zeit, zu der der Zug dort ist. Höchstens sechs
 * (so viele fragt der Server auf einmal) - bei langen Läufen gleichmäßig
 * verteilt, Ein- und Ausstieg immer dabei.
 *
 * @returns {Array<{name: string, lat: number, lon: number, time: number, iso: string}>}
 */
export function legWeatherPoints(leg, jetzt = Date.now()) {
  const halte = [
    { ...leg?.from, departure: leg?.departure, departureReal: leg?.departureReal },
    ...(leg?.stops || []),
    { ...leg?.to, arrival: leg?.arrival, arrivalReal: leg?.arrivalReal },
  ];
  const punkte = [];
  halte.forEach((s, i) => {
    const iso = i === halte.length - 1
      ? s.arrivalReal || s.arrival
      : s.departureReal || s.departure || s.arrivalReal || s.arrival;
    const t = Date.parse(iso || '');
    if (typeof s?.lat !== 'number' || typeof s?.lon !== 'number' || !Number.isFinite(t)) return;
    if (t < jetzt - 3600_000 || t > jetzt + 10 * 86400_000) return;
    // Doppelte (der Lauf enthält Ein- und Ausstieg oft selbst) und Halte im
    // selben Ort nur einmal.
    const letzter = punkte[punkte.length - 1];
    if (letzter && Math.abs(letzter.lat - s.lat) < 0.02 && Math.abs(letzter.lon - s.lon) < 0.02) {
      if (i === halte.length - 1) punkte[punkte.length - 1] = { name: s.name || '', lat: s.lat, lon: s.lon, time: Math.floor(t / 1000), iso };
      return;
    }
    punkte.push({ name: s.name || '', lat: s.lat, lon: s.lon, time: Math.floor(t / 1000), iso });
  });
  if (punkte.length <= 6) return punkte;
  const out = [];
  for (let k = 0; k < 6; k++) out.push(punkte[Math.round((k * (punkte.length - 1)) / 5)]);
  return out;
}

/** Reiter "Wetter": wie es unterwegs aussieht, Halt für Halt. */
function weatherInto(body, leg, actions) {
  const punkte = legWeatherPoints(leg);
  body.replaceChildren(el('p', 'fahrt__muted', 'Lade Wetter …'));
  actions.loadWeather(punkte).then((res) => {
    const werte = res?.points || [];
    const zeilen = [];
    punkte.forEach((p, i) => {
      const w = werte[i];
      if (!w || typeof w.temperature !== 'number') return;
      const zeile = el('div', 'wx__row');
      const regen = (w.precipitationProbability ?? 0) >= 30 ? `Regen\u00a0${w.precipitationProbability}\u00a0%` : null;
      const boeen = (w.gust ?? 0) >= 50 ? `Böen\u00a0${Math.round(w.gust)}\u00a0km/h` : null;
      zeile.append(
        el('span', 'wx__time', formatTime(p.iso)),
        wxIcon(w),
        el('span', 'wx__temp', `${Math.round(w.temperature)}\u00a0°C`),
        el('span', 'wx__place', p.name),
        el('span', 'wx__what', [WX_TEXT[w.icon], regen, boeen].filter(Boolean).join(' · ')),
      );
      zeile.title = `Vorhersage des DWD${w.station ? ` (Station ${w.station})` : ''}, über Bright Sky.`;
      zeilen.push(zeile);
      for (const a of (w.alerts || []).filter((x) => x.rail)) {
        zeilen.push(el('p', 'wx__alert' + (a.severity === 'severe' || a.severity === 'extreme' ? ' is-severe' : ''),
          `⚠ ${a.headline || a.event} – kann den Bahnverkehr stören`));
      }
    });
    if (!zeilen.length) {
      body.replaceChildren(el('p', 'fahrt__muted', 'Für diese Fahrt gibt es gerade keine Vorhersage.'));
      return;
    }
    const liste = el('div', 'wx wx--tab');
    liste.append(...zeilen);
    // Die Quelle zugeklappt unter "ⓘ Infos", wie beim Bahnhofsplan -
    // vorher ein Absatz unter der Liste.
    const info = el('details', 'xfer__info');
    const kopf = el('summary', null, 'ⓘ Infos');
    kopf.addEventListener('click', (e) => e.stopPropagation());
    info.append(kopf, ...[
      'Vorhersage des Deutschen Wetterdienstes (MOSMIX, über Bright Sky) zur Uhrzeit, zu der der Zug dort ist.',
      'Jeder Halt bekommt die Werte der nächsten Wetterstation. Zwischen einer Station in der Stadt und einer '
        + 'am Stadtrand liegen im Winter oft ein paar Grad, auch wenn die Halte nah beieinander sind.',
      'Warnungen gibt es nur für Deutschland.',
    ].map((t) => el('p', 'xfer__source', t)));
    body.replaceChildren(liste, info);
  }).catch(() => {
    body.replaceChildren(el('p', 'fahrt__muted', 'Das Wetter ist gerade nicht abrufbar.'));
  });
}

/**
 * "Wetter in Bern bei Ankunft: 3 °C, Regen (70 %)" und amtliche Warnungen,
 * die den Bahnverkehr stören können (Sturm, Schnee, Glätte, Gewitter) - am
 * Ziel und an den Umstiegen. Geladen, wenn die Details aufgehen.
 */
function renderWeather(journey, actions) {
  if (!actions?.loadWeather) return null;
  const punkte = weatherPoints(journey);
  if (!punkte.some((p) => p.ziel)) return null;
  const box = el('div', 'wx');
  box.hidden = true;
  actions.loadWeather(punkte).then((res) => {
    const werte = res?.points || [];
    const teile = [];
    punkte.forEach((p, i) => {
      const w = werte[i];
      if (!w) return;
      if (p.ziel && typeof w.temperature === 'number') {
        const zeile = el('p', 'wx__line');
        const regen = (w.precipitationProbability ?? 0) >= 30 ? ` · Regen\u00a0${w.precipitationProbability}\u00a0%` : '';
        const boeen = (w.gust ?? 0) >= 60 ? ` · Böen\u00a0${Math.round(w.gust)}\u00a0km/h` : '';
        zeile.append(
          wxIcon(w),
          el('span', null, `${p.name} bei Ankunft: ${Math.round(w.temperature)}\u00a0°C, ${WX_TEXT[w.icon] || '–'}${regen}${boeen}`),
        );
        zeile.title = `Vorhersage des DWD${w.station ? ` (Station ${w.station})` : ''}, über Bright Sky.`;
        teile.push(zeile);
      }
      for (const a of (w.alerts || []).filter((x) => x.rail)) {
        const warn = el('p', 'wx__alert' + (a.severity === 'severe' || a.severity === 'extreme' ? ' is-severe' : ''),
          `⚠ ${a.headline || a.event} in ${p.name} – kann den Bahnverkehr stören`);
        warn.title = 'Amtliche Warnung des Deutschen Wetterdienstes';
        teile.push(warn);
      }
    });
    if (teile.length) {
      box.replaceChildren(...teile);
      box.hidden = false;
    }
  }).catch(() => { /* Wetter ist Beiwerk */ });
  return box;
}

/**
 * Der Schweizer Teil einer Verbindung: vom ersten bis zum letzten Halt in
 * der Schweiz, auch mitten in einem Zug (EC München-Zürich: ab
 * St. Margrethen). Null, wenn die Verbindung die Schweiz nicht berührt
 * oder nur einen Halt dort hat.
 *
 * @returns {?{from: string, to: string, dep: string, fromName: string, toName: string, whole: boolean}}
 */
export function swissPart(journey) {
  const punkte = [];
  const ch = (o) => o?.country === 'ch' || String(o?.id || '').startsWith('85');
  for (const leg of journey?.legs || []) {
    if (leg.mode !== 'train') continue;
    punkte.push({ ...leg.from, departure: leg.departure });
    for (const st of leg.stops || []) punkte.push(st);
    punkte.push({ ...leg.to, departure: null });
  }
  const erster = punkte.findIndex((p) => ch(p) && p.departure);
  let letzter = -1;
  for (let i = punkte.length - 1; i > erster; i--) if (ch(punkte[i])) { letzter = i; break; }
  if (erster < 0 || letzter < 0) return null;
  const a = punkte[erster];
  const b = punkte[letzter];
  if (!a.id || !b.id || String(a.id) === String(b.id)) return null;
  return {
    from: String(a.id), to: String(b.id), dep: a.departure,
    fromName: a.name || '', toName: b.name || '',
    whole: erster === 0 && letzter === punkte.length - 1,
  };
}

/**
 * "Preis in der Schweiz": was die Schweizer Preisauskunft (NOVA, über
 * OJP Fare) für den Schweizer Teil verlangt. Erst beim Aufklappen gefragt.
 * Mit GA ist der Teil frei - dann wird gar nicht gefragt.
 */
function renderSwissFare(journey, state, actions) {
  if (!actions?.loadSwissFare) return null;
  const teil = swissPart(journey);
  if (!teil) return null;

  const box = el('details', 'fares fares--ch');
  const sum = el('summary', 'fares__summary');
  sum.append(el('span', 'fares__title', teil.whole ? 'Preis der SBB' : 'Preis für den Schweizer Teil'));
  sum.append(el('span', 'fares__hint', teil.whole ? 'Schweizer Preisauskunft' : `${teil.fromName} – ${teil.toName}`));
  box.append(sum);
  const body = el('div', 'fares__body', 'Lade Schweizer Preis …');
  box.append(body);

  const geld = (v, cur) => money(v, cur || 'CHF');
  let geladen = false;
  const laden = async () => {
    if (geladen) return;
    geladen = true;
    if ((state.discounts || []).includes('ga')) {
      body.replaceChildren(el('p', 'fares__note', 'Mit dem GA ist dieser Teil frei.'));
      return;
    }
    try {
      const res = await actions.loadSwissFare(teil);
      const fares = res?.fares || [];
      if (!fares.length) {
        geladen = false;
        body.replaceChildren(el('p', 'fares__note', res?.error
          ? `Die Schweizer Preisauskunft nennt hierfür keinen Preis (${res.error}).`
          : 'Die Schweizer Preisauskunft nennt hierfür gerade keinen Preis.'));
        return;
      }
      const out = [];
      const list = el('ul', 'fares__list');
      for (const f of fares.sort((x, y) => (x.class === state.travelClass ? -1 : 0) - (y.class === state.travelClass ? -1 : 0))) {
        const li = el('li', 'fares__row');
        li.append(el('span', 'fares__name', `${f.name}, ${f.class}. Klasse`));
        li.append(el('span', 'fares__price', geld(f.amount, f.currency)));
        if (f.card === 'HTA') li.append(el('span', 'fares__disc', 'mit Halbtax'));
        list.append(li);
      }
      out.push(list);
      out.push(el('p', 'fares__source',
        `Günstigstes Angebot der Schweizer Preisauskunft (NOVA, über opentransportdata.swiss, Beta)`
        + (teil.whole ? '' : ` für ${teil.fromName} – ${teil.toName}`)
        + '. Sparbillette gelten nur für den gewählten Zug. Verbindlich ist der Preis bei der SBB.'));
      body.replaceChildren(...out);
    } catch (err) {
      geladen = false;
      body.replaceChildren(el('p', 'fares__note',
        `Der Schweizer Preis ist gerade nicht abrufbar (${err.message}). Zuklappen und wieder aufklappen versucht es erneut.`));
    }
  };

  box.open = Boolean(journey._chFaresOpen);
  box.addEventListener('toggle', () => {
    journey._chFaresOpen = box.open;
    if (box.open) laden();
  });
  if (box.open) laden();
  return box;
}

/**
 * Der britische Teil einer Verbindung: vom ersten bis zum letzten Halt in
 * Großbritannien. Als Lage, weil die Tarife nach CRS-Codes gehen (der
 * Server sucht den Bahnhof). Null ohne zwei britische Halte.
 *
 * @returns {?{from: string, to: string, fromName: string, toName: string, whole: boolean}}
 */
export function britishPart(journey) {
  const punkte = [];
  const gb = (o) => o?.country === 'gb' || /^70\d{5}$/.test(String(o?.id || ''));
  for (const leg of journey?.legs || []) {
    if (leg.mode !== 'train') continue;
    punkte.push({ ...leg.from, departure: leg.departure });
    for (const st of leg.stops || []) punkte.push(st);
    punkte.push({ ...leg.to, departure: null });
  }
  const erster = punkte.findIndex((p) => gb(p) && p.departure && p.lat != null);
  let letzter = -1;
  for (let i = punkte.length - 1; i > erster; i--) if (gb(punkte[i]) && punkte[i].lat != null) { letzter = i; break; }
  if (erster < 0 || letzter < 0) return null;
  const a = punkte[erster];
  const b = punkte[letzter];
  if (a.lat === b.lat && a.lon === b.lon) return null;
  return {
    from: `${a.lat},${a.lon}`, to: `${b.lat},${b.lon}`,
    fromName: a.name || '', toName: b.name || '',
    whole: erster === 0 && letzter === punkte.length - 1,
  };
}

/**
 * "Preis in Großbritannien": die Fahrkarten vom Automaten (Anytime,
 * Off-Peak, Super Off-Peak) aus den Tarifdaten der Rail Delivery Group.
 * Je Fahrkarte der Preis über beliebige Route ("Any Permitted"); ist eine
 * an einen Betreiber oder Weg gebundene günstiger, steht sie daneben.
 */
function renderBritishFare(journey, state, actions) {
  if (!actions?.loadBritishFare) return null;
  const teil = britishPart(journey);
  if (!teil) return null;

  const box = el('details', 'fares fares--gb');
  const sum = el('summary', 'fares__summary');
  sum.append(el('span', 'fares__title', teil.whole ? 'Preise von National Rail' : 'Preis für den britischen Teil'));
  sum.append(el('span', 'fares__hint', teil.whole ? 'Anytime, Off-Peak, Super Off-Peak' : `${teil.fromName} – ${teil.toName}`));
  box.append(sum);
  const body = el('div', 'fares__body', 'Lade britische Preise …');
  box.append(body);

  const geld = (v) => money(v, 'GBP');
  let geladen = false;
  const laden = async () => {
    if (geladen) return;
    geladen = true;
    try {
      const res = await actions.loadBritishFare(teil);
      body.replaceChildren(...britishFareBody(res, state, teil, geld));
      if (!(res?.fares?.length)) geladen = false;
    } catch (err) {
      geladen = false;
      body.replaceChildren(el('p', 'fares__note',
        `Die britischen Preise sind gerade nicht abrufbar (${err.message}). Zuklappen und wieder aufklappen versucht es erneut.`));
    }
  };

  box.open = Boolean(journey._gbFaresOpen);
  box.addEventListener('toggle', () => {
    journey._gbFaresOpen = box.open;
    if (box.open) laden();
  });
  if (box.open) laden();
  return box;
}

export function britishFareBody(res, state, teil, geld) {
  const fares = res?.fares || [];
  if (!fares.length) {
    return [el('p', 'fares__note', res?.note || 'Für diese Strecke steht in den britischen Tarifdaten kein Preis.')];
  }
  const out = [];
  const erste = state.travelClass === 1 ? 1 : 2;
  // Reihenfolge wie am Automaten: Super Off-Peak, Off-Peak, Anytime.
  const rang = (n) => (n.startsWith('Super') ? 0 : n.startsWith('Off') ? 1 : 2) + (n.includes(' Day ') ? 0.5 : 0);
  for (const hin of [false, true]) {
    const rows = fares.filter((f) => f.class === erste && f.return === hin)
      .sort((x, y) => rang(x.name) - rang(y.name));
    if (!rows.length) continue;
    out.push(el('p', 'fares__class', `${hin ? 'Hin und zurück' : 'Einfach'}, ${erste}. Klasse`));
    const list = el('ul', 'fares__list');
    for (const f of rows) {
      const li = el('li', 'fares__row');
      li.append(el('span', 'fares__name', f.name));
      // Hauptpreis: beliebige Route. Nur gebundene gibt es? Dann die, mit Hinweis.
      const frei = f.route ? f.anyPermitted : f.amount;
      li.append(el('span', 'fares__price', geld(frei ?? f.amount)));
      // Routen heißen in den Daten "Greater Ang Only", "Via Tottenhm Hle" ...
      const weg = f.route ? (/\sOnly$/i.test(f.route) ? `nur ${f.route.replace(/\sOnly$/i, '')}` : f.route) : '';
      if (f.route && frei != null) li.append(el('span', 'fares__cond', `ab ${geld(f.amount)} (${weg})`));
      else if (f.route) li.append(el('span', 'fares__cond', weg));
      list.append(li);
    }
    out.push(list);
  }
  const stand = res.generated ? new Date(res.generated).toLocaleDateString('de-DE') : '';
  out.push(el('p', 'fares__source',
    `Tarifdaten der Rail Delivery Group (Rail Data Marketplace${stand ? `, Stand ${stand}` : ''})`
    + (teil.whole ? '' : ` für ${res.from || teil.fromName} – ${res.to || teil.toName}`)
    + '. Off-Peak und Super Off-Peak gelten nicht zu allen Zeiten; ob dein Zug passt, sagt der Automat oder '
    + 'nationalrail.co.uk. Advance-Tickets (zuggebunden, oft günstiger) und Railcards sind nicht eingerechnet.'));
  return out;
}

function renderFares(journey, state, actions) {
  if (!journey.dbRecon || !actions?.loadOffers) return null;

  const box = el('details', 'fares');
  const sum = el('summary', 'fares__summary');
  sum.append(el('span', 'fares__title', 'Tarife und Bedingungen'));
  sum.append(el('span', 'fares__hint', 'Spar-, Flexpreis, Reservierung'));
  box.append(sum);
  const body = el('div', 'fares__body', 'Lade Tarife …');
  box.append(body);

  let geladen = false;
  const laden = async () => {
    if (geladen) return;
    geladen = true;
    try {
      const res = await actions.loadOffers(journey);
      body.replaceChildren(...faresBody(res, state, journey));
      // Leer: beim nächsten Aufklappen neu fragen.
      if (!(res?.fares?.length)) geladen = false;
    } catch (err) {
      geladen = false; // beim nächsten Aufklappen neu versuchen
      body.replaceChildren(el('p', 'fares__note',
        `Die DB liefert die Tarife gerade nicht (${err.message}). Zuklappen und wieder aufklappen versucht es erneut.`));
    }
  };

  box.open = Boolean(journey._faresOpen);
  box.addEventListener('toggle', () => {
    journey._faresOpen = box.open;
    if (box.open) laden();
  });
  if (box.open) laden();
  return box;
}

function faresBody(res, state, journey) {
  const out = [];
  const geld = (v, cur) => money(v, cur || 'EUR');
  const fares = res?.fares || [];

  if (fares.length === 0) {
    out.push(el('p', 'fares__note', 'Die DB nennt für diese Verbindung gerade keine Tarife. '
      + 'Oft ist das nur eine leere Antwort – zuklappen und wieder aufklappen fragt neu. '
      + 'Bleibt es leer, verkauft die DB diese Verbindung wohl nicht selbst.'));
    return out;
  }

  // Die gewählte Klasse zuerst, die andere als Vergleich darunter.
  const erste = state.travelClass === 1 ? 1 : 2;
  for (const klasse of [erste, erste === 1 ? 2 : 1]) {
    const rows = fares.filter((f) => f.class === klasse);
    if (rows.length === 0) continue;
    out.push(el('p', 'fares__class', `${klasse}. Klasse`));
    const list = el('ul', 'fares__list');
    for (const f of rows) {
      const li = el('li', 'fares__row');
      li.append(el('span', 'fares__name', f.name));
      li.append(el('span', 'fares__price', geld(f.amount, f.currency)));
      const bed = (f.conditions || []).map((c) => c.text).filter(Boolean);
      if (bed.length) li.append(el('span', 'fares__cond', bed.join(' · ')));
      if (f.discountNote) li.append(el('span', 'fares__disc', f.discountNote));
      list.append(li);
    }
    out.push(list);
  }

  const seat = res.seat;
  if (seat) {
    const text = seat.included ? 'Sitzplatzreservierung ist inklusive.'
      : !seat.available ? 'Sitzplatzreservierung: ausgebucht oder nicht möglich.'
      : `Sitzplatz reservieren: ${geld(seat.amount, seat.currency)}`
        + (seat.required ? ' — Reservierungspflicht.' : '.');
    out.push(el('p', 'fares__seat', text));
  }

  // Was eine BahnCard hier brächte - die DB rechnet es selbst vor.
  const mitBc = (res.withBahnCard || []).filter((f) => f.class === erste);
  if (mitBc.length > 0) {
    const ab = Math.min(...mitBc.map((f) => f.amount));
    const probe = (res.bahncard || []).map((b) => `${b.name} ${geld(b.amount, b.currency)}`);
    out.push(el('p', 'fares__bc',
      `Mit BahnCard ab ${geld(ab, mitBc[0].currency)}`
      + (probe.length ? ` (zum Ausprobieren: ${probe.join(', ')})` : '') + '.'));
  }

  // Eigene Abos, die die DB nicht kennt, stecken in diesen Preisen nicht.
  const fremd = journey.price?.source === 'db+abo';
  out.push(el('p', 'fares__source',
    'Preise der DB für die ganze Verbindung, Stand jetzt. Spar- und Super Sparpreise sind '
    + 'kontingentiert und können beim Buchen schon weg sein.'
    + (fremd ? ' Halbtax, GA, Vorteilscard und KlimaTicket sind hier nicht eingerechnet.' : '')));
  return out;
}

/**
 * "nächste U6", aber "nächster Bus 181": der Bus ist das einzige Maskulinum
 * unter den Taktverkehrsmitteln. Mit Artikel: "die nächste U6", "der
 * nächste Bus 181".
 */
function naechste(leg, mitArtikel = false) {
  const bus = typeOf(leg) === typeOf({ mode: 'train', category: 'Bus' });
  const wort = mitArtikel ? (bus ? 'der nächste' : 'die nächste') : (bus ? 'nächster' : 'nächste');
  return `${wort} ${trainLabel(leg)}`;
}

/**
 * Fängt der Takt einen verpassten Umstieg auf?
 *
 * 'next'    - die nächste Fahrt derselben Linie steht fest (Abfahrtstafel)
 * 'pending' - Taktverkehrsmittel, die Tafel wird noch gefragt
 * null      - kein Taktverkehr, oder die Tafel kennt in der nächsten Stunde
 *             keine weitere Fahrt (abends, auf dem Land): dann ist ein
 *             verpasster Umstieg wirklich ein Problem.
 *
 * `frequent` heisst nur "nachschauen lohnt sich" (siehe trains.js); erst die
 * Tafel sagt, ob wirklich etwas fährt. Solange sie noch lädt, wird nicht
 * gewarnt - sonst blitzte der Fehlalarm auf, um den es hier geht.
 */
export function taktAuffang(leg) {
  if (!typeOf(leg).frequent) return null;
  if (leg.nextOnLine) return 'next';
  if (leg.nextOnLineState === 'none' || leg.nextOnLineState === 'error') return null;
  return 'pending';
}

/**
 * Hat die Echtzeit nur Umstiege gekappt, die der Takt auffängt?
 *
 * HAFAS markiert eine Verbindung als "nicht erreichbar", sobald irgendein
 * Anschluss platzt - auch der auf einen Bus, der sieben Minuten später
 * wieder fährt. Ist kein gekappter Umstieg bekannt, bleibt es bei der
 * Warnung: dann wissen wir nicht, woran es liegt.
 */
function nurTaktGekappt(j) {
  const gekappt = (j.legs || []).filter((l) => l.mode === 'train'
    && typeof (l.transferMinLive ?? l.transferMin) === 'number'
    && (l.transferMinLive ?? l.transferMin) < 0);
  return gekappt.length > 0 && gekappt.every((l) => taktAuffang(l));
}

/**
 * Hinweis auf eine knappe Umsteigezeit.
 *
 * Die Zahl allein sagt wenig — entscheidend ist, was ein verpasster
 * Anschluss KOSTET. Bei einem Fernzug ist das die nächste Fahrtmöglichkeit
 * in Stunden, bei einer U-Bahn eine Taktlücke. Vorher stand an beiden
 * dasselbe „bei Verspätung weg"; für eine U6 war das schlicht falsch.
 *
 * Steht die nächste Fahrt derselben Linie zur Verfügung (app.js holt sie
 * bei Taktverkehr von der Abfahrtstafel), nennt der Hinweis sie — und der
 * Alarmton fällt weg, weil es keiner ist. Solange sie noch geladen wird
 * oder keine gefunden wurde, bleibt es bei der vorsichtigen Formulierung:
 * ohne Gegenbeweis kann es die letzte Bahn des Tages gewesen sein.
 */
/** Woher die Werte am Umstiegsbahnhof kommen: Schweizer Halte (UIC 85…) aus den Ist-Daten. */
function archivName(feeder) {
  return /^0*85/.test(String(feeder?.to?.id || '')) ? 'Ist-Daten von opentransportdata.swiss' : 'DB-Archiv';
}

/**
 * Entspannter Umstieg mit Tageswerten des Zubringers: eine ruhige Zeile
 * "Umstieg hätte an 13 von 14 Tagen gereicht" - die Schätzung steht dann
 * an jedem Umstieg, nicht nur an den knappen.
 */
function transferOk(risiko) {
  const d = risiko.days;
  // Grün nur, wenn es fast immer gereicht hätte - "6 von 8" ist kein Grün.
  const box = el('div', 'leg__transfer leg__transfer--' + (risiko.chance < 0.12 ? 'ok' : 'maybe'));
  box.append(el('span', 'leg__transfer-next',
    `${trainLabel(risiko.feeder)}: Umstieg hätte an ${d.ok} von ${d.n} Tagen gereicht`));
  box.title = (d.atStop
    ? `Aus der Ankunftsverspätung des Zuges an genau diesem Bahnhof in den letzten zwei Wochen (${archivName(risiko.feeder)})`
    : 'Aus der Verspätung des ankommenden Zuges an seinem Ziel in den letzten Tagen')
    + `, abzüglich des Fußwegs. Geschätzt: etwa ${Math.max(1, Math.round(risiko.chance * 100))} % Risiko.`;
  return box;
}

function renderTransferWarning(leg, risiko = null) {
  const n = leg.nextOnLine;
  const stufe = risiko
    ? (risiko.chance >= RISK_HIGH ? 'risky' : 'tight')
    : leg.transferRisk;
  const minuten = `${stufe === 'risky' && leg.transferMin < 5 ? 'Nur ' : ''}${leg.transferMin} min zum Umsteigen`;
  // Im Takt zählt die echte Lücke: hat die Echtzeit den Umstieg gekappt,
  // steht das da - zusammen mit der Fahrt, die einen auffängt.
  const g = typeof leg.transferMinLive === 'number' ? leg.transferMinLive : leg.transferMin;
  const taktMinuten = g < 0 ? 'Umstieg laut Echtzeit verpasst' : `${g} min zum Umsteigen`;

  // Die nächste Fahrt steht fest: das ist die ganze Antwort, und sie ist
  // keine Warnung.
  if (n) {
    const box = el('div', 'leg__transfer leg__transfer--frequent');
    box.append(el('span', 'leg__transfer-gap', taktMinuten));
    box.append(el('span', 'leg__transfer-next',
      `${naechste(leg)} um ${formatTime(n.real || n.planned)} — ${n.laterMin} min später`));

    // Ist die Ersatzbahn selbst verspätet, steht oben schon ihre Ist-Zeit.
    // Der Zuschlag sagt, dass 14:17 ein verspätetes 14:16 ist - sonst sieht
    // es wie ein regulärer Takt aus und man wundert sich später.
    if (typeof n.delay === 'number' && n.delay > 0) {
      const d = el('span', 'leg__transfer-delay', `+${n.delay}`);
      d.title = `Auch diese Fahrt ist ${n.delay} min verspätet.`;
      box.append(d);
    }
    return box;
  }

  // Noch keine Auskunft, aber ein Taktverkehrsmittel: dann wird hier NICHT
  // "bei Verspätung weg" behauptet. Die Karte wird einmal gezeichnet, bevor
  // die Tafelabfrage überhaupt läuft - stünde dort der Alarmsatz, blitzte
  // genau der Fehlalarm auf, um den es hier geht, und würde eine Sekunde
  // später ersetzt. Erst wenn die Tafel wirklich nichts gefunden hat
  // ('none'), ist der Satz berechtigt: dann kann es die letzte Fahrt des
  // Tages gewesen sein.
  const offen = typeOf(leg).frequent
    // Ohne Kennung des Halts fragt niemand - dann auch nichts versprechen.
    && Boolean(leg.from?.id)
    && leg.nextOnLineState !== 'none'
    && leg.nextOnLineState !== 'error';

  if (offen) {
    const box = el('div', 'leg__transfer leg__transfer--frequent');
    box.append(el('span', 'leg__transfer-gap', taktMinuten));
    box.append(el('span', 'leg__transfer-next', 'nächste Fahrt dieser Linie wird geprüft …'));
    return box;
  }

  const box = el('div', `leg__transfer leg__transfer--${stufe}`);
  box.append(el('span', 'leg__transfer-gap', minuten));
  if (risiko) {
    // Das Risiko in Worten, die Rechnung im Tooltip.
    const zubringer = trainLabel(risiko.feeder);
    const prozent = Math.round(risiko.chance * 10) * 10;
    const t = el('span', 'leg__transfer-next', risiko.chance >= 1
      ? 'Anschluss laut Echtzeit weg'
      : risiko.days
        ? `${zubringer}: Umstieg hätte an ${risiko.days.ok} von ${risiko.days.n} Tagen gereicht`
        : `${zubringer}: ${Math.round(risiko.rate * 100)} % pünktlich — `
          + `Anschluss in etwa ${prozent >= 100 ? 'fast allen' : `${Math.max(10, prozent) / 10} von 10`} Fällen weg`);
    t.title = (risiko.days
      ? (risiko.days.atStop
        ? `Aus der Ankunftsverspätung des Zuges an genau diesem Bahnhof in den letzten zwei Wochen (${archivName(risiko.feeder)}). `
        : 'Aus der Verspätung des ankommenden Zuges an seinem Ziel in den letzten Tagen. ')
      : '')
      + 'Geschätzt aus der Pünktlichkeit des ankommenden Zuges'
      + (risiko.avg != null ? ` (Ø +${String(risiko.avg).replace('.', ',')} min)` : '')
      + (risiko.source === 'baseline' ? ', Näherung aus der Jahresstatistik des Betreibers' : ', aus eigenen Messungen')
      + '. Darunter die nächsten Möglichkeiten — übernehmbar, falls es so kommt.';
    box.append(t);
  } else {
    box.append(el('span', 'leg__transfer-next',
      leg.transferRisk === 'risky' ? 'bei Verspätung weg' : 'knapp'));
  }
  return box;
}

/**
 * "Wenn du den Anschluss nicht kriegst": die nächsten Verbindungen ab dem
 * Umsteigebahnhof, jede davon übernehmbar.
 *
 * Wird von app.js nachgeladen, deshalb hier drei Zustände. Anklickbar sind
 * die Vorschläge, weil ein knapper Umstieg zwei Fragen aufwirft: was
 * passiert, wenn ich ihn verpasse — und will ich das Risiko überhaupt
 * eingehen. Die zweite beantwortet man nur, wenn man die Alternative auch
 * nehmen kann, ohne neu zu suchen.
 */
function renderFallback(journey, leg, actions) {
  if (!leg.fallbackState) return null;
  // Gar nicht erst gefragt (keine brauchbare Abfahrtszeit): dann auch nichts
  // behaupten - "kein Anschluss gefunden" wäre eine Aussage, die wir nicht
  // geprüft haben.
  if (leg.fallbackState === 'skipped') return null;

  // Beim Ausfall ist der Ersatz die Hauptsache, nicht die Absicherung —
  // deshalb andere Worte und eine eigene, deutlichere Kennzeichnung.
  const ausfall = Boolean(leg.cancelled);

  if (leg.fallbackState === 'loading') {
    return el('div', 'leg__fallback leg__fallback--pending',
      ausfall ? 'Suche Ersatz …' : 'Suche spätere Anschlüsse …');
  }

  const options = leg.fallbacks || [];
  if (options.length === 0) {
    return el('div', 'leg__fallback leg__fallback--none', ausfall
      ? 'Kein Ersatz gefunden. Neu suchen mit späterer Abfahrt hilft vielleicht weiter.'
      : 'Kein späterer Anschluss gefunden — diese Verbindung hängt am Umstieg.');
  }

  const box = el('div', 'leg__fallback' + (ausfall ? ' leg__fallback--ersatz' : ''));
  box.append(el('span', 'leg__fallback-label', ausfall ? 'Ersatz' : 'Falls verpasst'));

  const list = el('div', 'leg__fallback-list');
  for (const f of options) {
    const parts = [];
    // Aus den Abschnitten beschriften, mit derselben Regel wie überall sonst
    // (trainLabel). Die Beschriftung des Servers kennt die Gattungsauflösung
    // nicht und schrieb "DB S5" für die Münchner S-Bahn.
    const zuege = (f.legs || []).filter((l) => l.mode === 'train').map(trainLabel);
    const namen = zuege.length ? zuege : (f.trains || []);
    if (namen.length) parts.push(namen.join(' · '));
    if (typeof f.changes === 'number') {
      parts.push(f.changes === 0 ? 'direkt' : `${f.changes} Umstieg${f.changes > 1 ? 'e' : ''}`);
    }

    // In den gemerkten Reisen gibt es nichts zu übernehmen: dort nur Auskunft.
    const waehlbar = Boolean(actions?.takeAlternative);
    const btn = el(waehlbar ? 'button' : 'div', 'leg__alt' + (waehlbar ? '' : ' leg__alt--info'));
    if (waehlbar) btn.type = 'button';
    btn.append(el('span', 'leg__alt-times',
      `${formatTime(f.departure)} → ${formatTime(f.arrival)}`));
    btn.append(el('span', 'leg__alt-meta', parts.join(' · ')));
    // Überbrückt nur das ausgefallene Stück, der Rest der Reise bleibt —
    // das ist die gute Nachricht und gehört dazugesagt.
    if (f.bridged) btn.append(el('span', 'leg__alt-note', 'weiter wie geplant'));

    // Wie viel später man ankommt, ist die eigentlich interessante Zahl.
    const lost = lateBy(leg.journeyArrival, f.arrival);
    if (lost != null && lost > 0) {
      btn.append(el('span', 'leg__alt-lost', `+${formatDuration(lost)}`));
    }
    if (waehlbar) {
      btn.append(el('span', 'leg__alt-take', 'übernehmen'));
      btn.addEventListener('click', (e) => {
        e.stopPropagation();  // nicht zugleich die Karte auswählen
        actions.takeAlternative(journey, leg, f);
      });
    }
    list.append(btn);
  }

  box.append(list);
  return box;
}

// ---------------------------------------------------------------------
// Umstiegsplan
// ---------------------------------------------------------------------

/**
 * "Wo liegt das Anschlussgleis?"
 *
 * Bei einem knappen Umstieg ist das die eigentliche Frage — die Gleisnummer
 * allein sagt nichts darüber, ob man zwanzig Meter weiter oder ans andere
 * Ende der Halle muss.
 *
 * AN JEDEM UMSTIEG, nicht nur an den knappen, und AUCH OHNE GLEISNUMMERN.
 * Vorher galten beide Bedingungen zugleich, und damit fiel der Plan bei den
 * allermeisten Umstiegen aus: knapp ist nur eine Minderheit, und ob der
 * Fahrplan Gleise mitliefert, hängt am Bahnhof und am Betreiber. Sind die
 * Nummern bekannt, sind die beiden Bahnsteige hervorgehoben; sind sie es
 * nicht, zeigt der Plan den Bahnhof mit allen erfassten Gleisen — auch das
 * beantwortet "ein Bahnsteig oder eine halbe Halle".
 *
 * Die Bahnsteiglage kommt aus OpenStreetMap und wird erst geladen, wenn
 * jemand aufklappt.
 */
function renderTransferPlan(journey, leg, actions) {
  const legs = journey.legs || [];
  const at = legs.indexOf(leg);
  const prev = [...legs.slice(0, at)].reverse().find((l) => l.mode === 'train');
  if (!prev) return null;

  // KEIN GLEISPLAN FÜR EINEN BUSBAHNHOF. Der Plan zeigt Bahnsteige aus
  // OpenStreetMap — an einer Bushaltestelle gibt es die nicht, und was der
  // Umkreis stattdessen einfängt, ist der nächstgelegene Bahnhof. Für den
  // Fernbus am „München ZOB (Hackerbrücke)" kamen so die Gleise 5–36 des
  // Hauptbahnhofs heraus, 600 m weiter: ein Plan, der eine ganz andere
  // Station zeigt und nichts davon sagt.
  if ([prev, leg].some((l) => typeOf(l).label === 'Bus')) return null;

  const lat = leg.from?.lat;
  const lon = leg.from?.lon;
  if (lat == null || lon == null || !actions?.loadPlatforms) return null;
  // U-BAHN OHNE GLEIS: der Server sucht den Bahnsteig aus Linie und
  // Richtung (StationWalks::trackFor). Die Richtung ist der nächste Halt der
  // Fahrt - beim Ankommen der vorige, und der Server nimmt dann den
  // Bahnsteig in die Gegenrichtung (dorthin fährt die U-Bahn weiter).
  const ubahn = isUBahn;
  // Das Gleis einer U-Bahn ist kein DB-Gleis: "1" hieße am Hbf das
  // oberirdische Gleis 1. Den Bahnsteig sucht der Server über Linie und
  // Richtung (StationWalks::trackFor).
  // Bei einem Gleiswechsel zählt das neue Gleis.
  const from = ubahn(prev) ? '' : prev.to?.platformReal || prev.to?.platform || '';
  const to = ubahn(leg) ? '' : leg.from?.platformReal || leg.from?.platform || '';
  const punkt = (s) => (s && s.lat != null && s.lon != null ? `${Number(s.lat).toFixed(5)},${Number(s.lon).toFixed(5)}` : '');
  const linie = (l) => String(l.line || l.name || '').replace(/\s+/g, '').toUpperCase();
  const extra = {};
  if (!from && ubahn(prev)) {
    const st = prev.stops || [];
    extra.fromLine = linie(prev);
    extra.fromToward = punkt(st.length >= 2 ? st[st.length - 2] : prev.from);
  }
  if (!to && ubahn(leg)) {
    const st = leg.stops || [];
    extra.toLine = linie(leg);
    extra.toToward = punkt(st.length >= 2 ? st[1] : leg.to);
  }
  // Woher der ankommende Zug kommt und wohin der abfahrende fährt - daraus
  // rechnet der Server, ob der Weg vorne oder hinten im Zug anfängt.
  {
    const st = prev.stops || [];
    const vor = st.length >= 2 ? st[st.length - 2] : prev.from;
    const nach = (leg.stops || []).length >= 2 ? leg.stops[1] : leg.to;
    if (punkt(vor)) extra.fromPrev = punkt(vor);
    if (punkt(nach)) extra.toNext = punkt(nach);
  }
  // Das Wegenetz hängt an der DB-Nummer des Bahnhofs. Die U-Bahn-Haltestelle
  // hat eine andere (624637 in München) - dann gilt die des Zuges davor.
  const eva = [leg.from?.id, prev.to?.id].map(String).find((x) => /^\d{7}$/.test(x)) || leg.from?.id;

  const box = el('details', 'xfer');
  const sum = el('summary', 'xfer__summary');
  sum.append(el('span', 'xfer__tracks',
    from && to ? `Gleis ${from} → Gleis ${to}` : leg.from?.name || 'Umsteigebahnhof'));
  sum.append(el('span', 'xfer__hint', 'Lageplan'));
  box.append(sum);

  const body = el('div', 'xfer__body', 'Lade Bahnsteige …');
  box.append(body);

  // WIEDERHOLEN, statt den Fehler stehen zu lassen.
  //
  // Overpass ist ein Gemeinschaftsdienst und stellt Anfragen bei Last in eine
  // Warteschlange; eine einzelne Abfrage geht dabei regelmäßig verloren.
  // Vorher wurde `geladen` gesetzt, BEVOR die Antwort da war — schlug sie
  // fehl, tat erneutes Aufklappen nichts mehr, und der Rat „später noch
  // einmal aufklappen" ging ins Leere. Jetzt gilt ein Versuch erst als
  // erledigt, wenn er etwas geliefert hat, und zwei Wiederholungen mit
  // wachsendem Abstand laufen von selbst.
  const VERSUCHE = 3;
  let geladen = false;
  let inArbeit = false;

  const laden = async () => {
    if (geladen || inArbeit) return;
    inArbeit = true;
    try {
      for (let versuch = 1; versuch <= VERSUCHE; versuch++) {
        const res = await actions.loadPlatforms(lat, lon, String(from), String(to), eva, extra);
        // "Gleis 20 → U1/U2/U7/U8 Richtung Norden", "Gleis 21 → S-Bahn
        // Gleis 1": die Namen der Enden aus dem Wegenetz.
        if (res?.walkNames) {
          const n = res.walkNames;
          const name = (x) => (/^\d+[a-z]?$/i.test(x) ? `Gleis ${x}` : x);
          sum.querySelector('.xfer__tracks').textContent = `${name(n.from)} → ${name(n.to)}`;
        }

        // Wiederholt wird nur, wenn der DIENST gepatzt hat. Eine gültige
        // Antwort ohne Bahnsteige heißt "dieser Bahnhof ist in OSM nicht
        // erfasst" — die wird beim zweiten Fragen nicht anders, und Overpass
        // ist ein Gemeinschaftsdienst.
        const nochmal = !!res?.error;
        if (!nochmal || versuch === VERSUCHE) {
          geladen = !nochmal;
          const zeichnen = (ohne) => {
            res._ohneTreppen = ohne;
            body.replaceChildren(...transferPlanBody(res, from, to, leg.from?.name, zeichnen));
          };
          zeichnen(Boolean(res?._ohneTreppen));
          return;
        }

        // Zwischenstand, damit nicht minutenlang „Lade Bahnsteige …" steht,
        // ohne dass sich etwas rührt.
        body.replaceChildren(el('p', 'xfer__note',
          `Der OpenStreetMap-Dienst antwortet gerade nicht — Versuch ${versuch + 1} von ${VERSUCHE} …`));
        await new Promise((r) => setTimeout(r, versuch * 4000));

        // Zwischendurch zugeklappt: dann nicht weiter im Hintergrund fragen.
        if (!box.open) return;
      }
    } finally {
      inArbeit = false;
    }
  };

  // Offen bleibt offen, auch wenn die Liste neu gezeichnet wird.
  box.open = Boolean(leg._xferOpen);
  box.addEventListener('toggle', () => {
    leg._xferOpen = box.open;
    if (box.open) laden();
  });
  if (box.open) laden();

  return box;
}

/**
 * Sektoren als kurze Angabe: ["A","B","C","E"] → "A–C, E".
 *
 * @param {string[]} liste  Sektoren, in beliebiger Reihenfolge, mit Doppelten
 * @param {object[]} alle   die Sektoren des Bahnsteigs, in Lage-Reihenfolge
 */
export function sectorRange(liste, alle) {
  const reihe = (alle || []).map((s) => s.name);
  const idx = [...new Set(liste.filter(Boolean))]
    .map((n) => reihe.indexOf(n)).filter((i) => i >= 0).sort((a, b) => a - b);
  if (idx.length === 0) return '';
  const teile = [];
  let von = idx[0];
  let bis = idx[0];
  for (const i of [...idx.slice(1), Infinity]) {
    if (i === bis + 1) { bis = i; continue; }
    teile.push(von === bis ? reihe[von] : `${reihe[von]}–${reihe[bis]}`);
    von = i;
    bis = i;
  }
  return teile.join(', ');
}

/**
 * Ein Zug am Bahnsteig: Sektoren oben, Wagen darunter, maßstäblich.
 *
 * Darunter in Worten, was man beim Umsteigen wissen will: wo die 1. Klasse
 * hält, wo das Bordrestaurant, wo Fahrräder mitdürfen - und ob der Zug
 * GETEILT wird. Ein Flügelzug mit zwei Zielen ist die Falle, in die man
 * sonst tappt: vorn nach Wien, hinten nach Innsbruck.
 */
/**
 * Gilt für diesen Abschnitt überhaupt eine Wagenreihung?
 *
 * Deutschland: Fernverkehr über die DB. Schweiz: auch IR und RE, über den
 * Train Formation Service (braucht einen Schlüssel auf dem Server). Die
 * Bahnhofsnummer sagt, welches Netz - 80 ist Deutschland, 85 die Schweiz.
 */
function hatReihung(leg, eva) {
  const gattung = String(leg?.category || '').trim().toUpperCase();
  return Boolean(leg?.trainNumber) && (
    (String(eva).startsWith('80') && /^(ICE|IC|EC|ECE)$/.test(gattung))
    || (String(eva).startsWith('85') && /^(ICE|IC|ICN|EC|ECE|IR|IRE|RE)$/.test(gattung)));
}

/** Hat dieser Abschnitt eine Wagenreihung, die sich abfragen lässt? */
function canSequence(leg, actions) {
  const eva = leg?.from?.id;
  return Boolean(actions?.loadSequence && eva && leg.departure && hatReihung(leg, eva));
}

/**
 * Die Wagenreihung EINES Zuges, im Reiter der Fahrtinfo.
 *
 * Gefragt wird am EINSTIEG des Abschnitts: dort steht man auf dem
 * Bahnsteig, und dort gilt die Sektorangabe. Geladen wird erst, wenn der
 * Reiter aufgeht - jede Abfrage geht an die DB bzw. die SBB.
 */
async function sequenceInto(body, leg, actions) {
  body.replaceChildren(el('p', 'wagen__source', 'Lade Wagenreihung …'));
  const res = await actions.loadSequence({
    eva: String(leg.from.id),
    cat: String(leg.category).trim().toUpperCase(),
    num: String(leg.trainNumber),
    time: leg.departure,
  }).catch(() => null);

  const seq = res?.sequence;
  if (!seq?.vehicles?.length && (!res || res.failed)) {
    // Ein Ausfall ist nicht "noch keine da": das sagen und neu versuchen lassen.
    const p = el('p', 'wagen__source', 'Die Wagenreihung ist gerade nicht erreichbar. ');
    const nochmal = el('button', 'info-link', 'Erneut versuchen');
    nochmal.type = 'button';
    nochmal.addEventListener('click', (e) => { e.stopPropagation(); sequenceInto(body, leg, actions); });
    p.append(nochmal);
    body.replaceChildren(p);
    return;
  }
  if (!seq?.vehicles?.length) {
    // Nicht als Fehler verkaufen: die Reihung gibt es nur am Reisetag und
    // meist erst wenige Stunden vor Abfahrt.
    body.replaceChildren(el('p', 'wagen__source',
      'Für diesen Zug liegt noch keine Wagenreihung vor — sie erscheint meist '
      + 'erst am Reisetag, wenige Stunden vor der Abfahrt.'));
    return;
  }
  const wagen = el('div', 'wagen');
  // Der Streckenverlauf für die Fahrtrichtung - wie im Reiter "Karte".
  if (!seq.awayFromZero && seq.sectorGeo && !(leg.geometry?.length > 1) && actions?.loadLines) {
    await actions.loadLines({ legs: [leg] }).catch(() => {});
  }
  const richtung = travelDirection(leg, seq);
  const woher = seq.awayFromZero
    ? ' Kopfbahnhof: Der Zug fährt vom Prellbock weg.'
    : ' Fahrtrichtung aus der Lage der Sektorschilder (OpenStreetMap) und dem Streckenverlauf.';
  wagen.append(renderSequence(`Ab ${leg.from?.name || ''}`.trim() + ' ·', leg, seq, richtung),
    el('p', 'wagen__source', sequenceSource(seq) + (richtung ? woher : '')));
  body.replaceChildren(wagen);
}

/**
 * FAHRTRICHTUNG: fährt der Zug Richtung Sektor A (links) oder Richtung des
 * letzten Sektors (rechts)?
 *
 * Die Reihung der DB sagt es nicht. sectorGeo nennt, wo Sektor A und der
 * letzte Sektor auf der Karte liegen (Schilder in OSM, nur an manchen
 * Bahnhöfen). Die Richtung kommt aus dem STRECKENVERLAUF (leg.geometry):
 * wohin führt das Gleis rund einen Kilometer hinter dem Bahnhof? Der
 * nächste Halt taugt dafür nicht - nach Ulm fährt der ICE aus Stuttgart Hbf
 * erst nach Nordosten, Ulm liegt im Südosten. Ohne Verlauf keine Angabe.
 *
 * @returns {?'links'|'rechts'}
 */
export function travelDirection(leg, seq) {
  // Kopfbahnhof: Meter 0 (links) ist der Prellbock, der Zug fährt nach rechts.
  if (seq?.awayFromZero) return 'rechts';
  const g = seq?.sectorGeo;
  if (!g?.first || !g?.last || !leg?.from) return null;
  const kx = Math.cos((g.first[0] * Math.PI) / 180);
  const xy = (p) => [(p[1] - g.first[1]) * 111320 * kx, (p[0] - g.first[0]) * 111320];
  const ab = (p) => (Number.isFinite(p?.lat) && Number.isFinite(p?.lon) ? [p.lat, p.lon] : null);
  const start = ab(leg.from);
  if (!start) return null;
  const weit = (p) => { const a = xy(p), b = xy(start); return Math.hypot(a[0] - b[0], a[1] - b[1]) >= 1000; };
  const linie = (leg.geometry || []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (linie.length < 2) return null;
  const naechster = linie.find(weit);
  if (!naechster) return null;
  const achse = xy(g.last);
  const mitte = [achse[0] / 2, achse[1] / 2];
  const hin = xy(naechster);
  const dot = (hin[0] - mitte[0]) * achse[0] + (hin[1] - mitte[1]) * achse[1];
  return dot > 0 ? 'rechts' : 'links';
}

/** Herkunftszeile unter einer Reihung - eine Quelle oder beide. */
function sequenceSource(...seqs) {
  const quellen = new Set(seqs.filter(Boolean).map((s) => (s.source === 'sbb' ? 'sbb' : 'db')));
  const mitTriebkopf = seqs.filter(Boolean).some((s) => (s.vehicles || []).some((v) => v.loco));
  const quelle = [
    quellen.has('db') ? 'DB (deutscher Fernverkehr)' : null,
    quellen.has('sbb') ? 'SBB (Train Formation Service; Wagen maßstäblich zueinander, nicht zum Bahnsteig)' : null,
  ].filter(Boolean).join(' und ');
  // Die Nase nur erklären, wenn überhaupt eine zu sehen ist. Die Reihung
  // ist am Bahnsteig ausgerichtet: links steht Meter 0. Das ist meist
  // Sektor A, aber nicht immer - in Stuttgart Hbf ist es G. Die
  // Fahrtrichtung steht nicht in den Daten; wo sie sich bestimmen lässt,
  // zeigt sie travelDirection() eigens an.
  const form = mitTriebkopf ? ' Die dunkle Nase markiert den Triebkopf.' : '';
  const links = [...(seqs.find((x) => x?.sectors?.length)?.sectors || [])].sort((a, b) => a.start - b.start)[0]?.name;
  return `Von ${quelle}, nur am Reisetag.${links ? ` Sektor ${links} ist links.` : ''}${form}`;
}

function renderSequence(rolle, leg, seq, richtung = null) {
  const box = el('div', 'wagen__zug');
  box.append(el('p', 'wagen__head',
    `${rolle} ${trainLabel(leg)}${seq.platform ? ` · Gleis ${seq.platform}` : ''}`));
  if (richtung) {
    // Über der Reihung, über die ganze Breite: wohin der Zug abfährt.
    const sek = [...(seq.sectors || [])].sort((a, b) => a.start - b.start);
    const ziel = richtung === 'rechts' ? sek[sek.length - 1]?.name : sek[0]?.name;
    const pfeil = el('p', `wagen__dir is-${richtung}`,
      richtung === 'rechts' ? `Fahrtrichtung → Sektor ${ziel}` : `← Fahrtrichtung Sektor ${ziel}`);
    box.append(pfeil);
  }

  const len = seq.length || Math.max(...seq.vehicles.map((v) => v.end));
  const pct = (m) => `${Math.max(0, Math.min(100, (m / len) * 100)).toFixed(2)}%`;
  const bar = el('div', 'wagen__bar');
  for (const s of seq.sectors || []) {
    const d = el('span', 'wagen__sector', s.name);
    d.style.left = pct(s.start);
    d.style.width = pct(s.end - s.start);
    bar.append(d);
  }

  // DIE BEIDEN ENDEN DES ZUGES.
  //
  // Vorher war die Reihung eine Reihe gleich geformter Kästchen - man sah
  // nicht, wo der Zug aufhört und in welche Richtung er steht. Jetzt
  // bekommen die äußersten Fahrzeuge eine Zugform: ein Triebkopf wird zur
  // Nase, ein gewöhnlicher Wagen zum abgerundeten Schluss.
  //
  // Welches Ende VORNE im Sinne der Fahrtrichtung ist, sagen die Daten
  // nicht - die Reihung ist am Bahnsteig ausgerichtet, nicht am Lauf. Hier
  // wird deshalb gezeigt, was wirklich bekannt ist: wo der Zug endet und wo
  // die Triebköpfe stehen.
  const ersterMeter = Math.min(...seq.vehicles.map((v) => v.start));
  const letzterMeter = Math.max(...seq.vehicles.map((v) => v.end));

  for (const v of seq.vehicles) {
    const cls = ['wagen__car'];
    if (v.loco) cls.push('is-loco');
    else if (v.first && !v.second) cls.push('is-first');
    else if (v.first) cls.push('is-mixed');
    if (v.dining) cls.push('is-dining');
    if (v.closed) cls.push('is-closed');

    // Ein Zug aus einem einzigen Fahrzeug ist an beiden Enden Ende.
    if (v.start === ersterMeter) cls.push(v.loco ? 'is-nose-l' : 'is-end-l');
    if (v.end === letzterMeter) cls.push(v.loco ? 'is-nose-r' : 'is-end-r');

    const c = el('span', cls.join(' '), v.loco ? '' : v.n);
    c.style.left = pct(v.start);
    c.style.width = pct(v.end - v.start);
    c.title = v.loco ? 'Triebkopf / Lok'
      : [`Wagen ${v.n}`, v.first && v.second ? '1./2. Klasse' : v.first ? '1. Klasse' : '2. Klasse',
        v.dining ? 'Bordrestaurant' : null, v.bike ? 'Fahrradstellplätze' : null,
        v.wheelchair ? 'Rollstuhlplatz' : null, v.closed ? 'geschlossen' : null,
        v.sector ? `Sektor ${(v.sectors?.length ? v.sectors : [v.sector]).join('/')}` : null].filter(Boolean).join(' · ');
    bar.append(c);
  }
  box.append(bar);

  // Ein Wagen kann über zwei Sektoren reichen (SBB: "C,B") - dann zählen beide.
  const sek = (pred) => sectorRange(seq.vehicles.filter(pred).flatMap((v) => v.sectors || [v.sector]), seq.sectors);
  const teile = [];
  // Reine 1.-Klasse-Wagen zuerst: ein gemischter Wagen, der über zwei
  // Sektoren reicht, machte sonst aus "A und C" ein "A–C".
  const erste = sek((v) => v.first && !v.second) || sek((v) => v.first);
  if (erste) teile.push(`1. Klasse: Sektor ${erste}`);
  const bistro = sek((v) => v.dining);
  if (bistro) teile.push(`Bordrestaurant: ${bistro}`);
  const rad = sek((v) => v.bike);
  if (rad) teile.push(`Fahrräder: ${rad}`);

  // Zugteilung: verschiedene Ziele in einem Zug.
  const ziele = [...new Set((seq.trains || []).map((t) => t.destination).filter(Boolean))];
  if (ziele.length > 1) {
    const je = seq.trains.map((t, gi) => {
      const r = sek((v) => v.group === gi);
      return r ? `${t.destination} Sektor ${r}` : null;
    }).filter(Boolean);
    box.append(el('p', 'wagen__split', `Zug wird geteilt — ${je.join(', ')}. Im richtigen Teil einsteigen.`));
  }
  if (teile.length) box.append(el('p', 'wagen__note', teile.join(' · ')));
  return box;
}

/**
 * Welche Farbe ein Abschnitt trägt: in München die der MVG (U-Bahn blau,
 * S-Bahn grün, Tram rot, Bus dunkelblau), Fernverkehr kräftig, Regional
 * grau, Fußwege lila. Dieselben Farben in der Reiseleiste, an den Linien-
 * symbolen und an der Linie links im Streckenverlauf.
 */
export function modeOf(leg) {
  if (!leg || leg.mode === 'walk') return 'walk';
  const t = typeOf(leg);
  if (t.label === 'U') return 'ubahn';
  if (t.label === 'S') return 'sbahn';
  if (t.label === 'Tram') return 'tram';
  if (t.label === 'Bus') return 'bus';
  return t.longDistance ? 'fern' : 'regio';
}

/**
 * Die Reise als Leiste: jeder Abschnitt so breit, wie er dauert, in der
 * Farbe seines Verkehrsmittels; Wartezeit beim Umstieg als Lücke. Zeigt
 * ohne Aufklappen, ob es ein langer Zug mit kurzem Bus ist oder drei
 * Umstiege mit Warten dazwischen.
 */
export function journeyBar(j) {
  const ab = Date.parse(j.departure || '');
  const an = Date.parse(j.arrival || '');
  const gesamt = an - ab;
  if (!Number.isFinite(gesamt) || gesamt <= 0) return null;
  const bar = el('div', 'journey__bar');
  bar.setAttribute('aria-hidden', 'true');
  let bis = ab;
  for (const leg of j.legs || []) {
    const von = Date.parse(leg.departure || '');
    const zu = Date.parse(leg.arrival || '');
    if (!Number.isFinite(von) || !Number.isFinite(zu)) continue;
    if (von > bis) {
      const warten = el('span', 'journey__bar-seg is-wait');
      warten.style.flexGrow = String(von - bis);
      bar.append(warten);
    }
    const dauer = Math.max(zu - von, 0);
    if (dauer > 0) {
      const seg = el('span', 'journey__bar-seg');
      seg.dataset.mode = modeOf(leg);
      seg.style.flexGrow = String(dauer);
      seg.title = `${leg.mode === 'walk' ? 'Fußweg' : trainLabel(leg)} · ${formatDuration(Math.round(dauer / 60000))}`;
      bar.append(seg);
    }
    bis = Math.max(bis, zu);
  }
  return bar.childElementCount > 0 ? bar : null;
}

/**
 * "62 km" an der Verbindung - wie weit die Züge fahren. Solange ein Zug
 * seinen Streckenverlauf noch nicht hat (der kommt erst beim Antippen),
 * steht "ca." davor: die Geraden zwischen den Halten sind kürzer als die
 * Schiene. app.js tauscht das Etikett aus, sobald der Verlauf da ist.
 */
export function kmLabel(journey) {
  const k = journeyKm(journey);
  if (!k) return null;
  const zahl = k.km >= 100 ? Math.round(k.km) : Math.round(k.km * 10) / 10;
  const span = el('span', 'journey__km', `${k.exact ? '' : 'ca. '}${String(zahl).replace('.', ',')} km`);
  span.title = k.exact
    ? 'Strecke auf der Schiene, aus dem Streckenverlauf der Züge.'
    : 'Geschätzt aus den Geraden zwischen den Halten - die Schiene ist etwas länger. '
      + 'Genauer, sobald die Verbindung angetippt ist.';
  return span;
}

/** Inhalt des Umstiegsplans: der Bahnhof aus OpenStreetMap, oder eine Erklärung. */
/**
 * GEHTEMPO für die Umstiegswege - eine Einstellung, nicht eine Anzeige je
 * Weg: wer mit Kinderwagen oder großem Koffer reist, tut das die ganze
 * Reise. Der Server rechnet mit 1,1 m/s (StationWalks::SPEED); hier wird
 * die Zeit aus Metern und Ebenenwechseln für das eigene Tempo neu gerechnet.
 */
export const WALK_PACES = {
  langsam: { mps: 0.8, factor: 1.6, label: 'gemütlichem Tempo' },
  normal: { mps: 1.1, factor: 1, label: 'normalem Tempo' },
  zuegig: { mps: 1.4, factor: 0.8, label: 'zügigem Tempo' },
};
/** Zuschlag je Ebenenwechsel in Sekunden, wie StationWalks::LEVEL_CHANGE_S. */
const LEVEL_CHANGE_S = { steps: 25, escalator: 20, elevator: 60 };
let walkPace = 'normal';

export function setWalkPace(p) {
  walkPace = WALK_PACES[p] ? p : 'normal';
  setTransferPace(WALK_PACES[walkPace].factor);
}

/**
 * Meter eines gezeichneten Wegs MIT dem Stück auf den Bahnsteigen (von der
 * Zugmitte bis zur Treppe, StationWalks: platformMeters). Ohne es stand in
 * Erfurt 2 -> 10 "100 m", gelaufen sind es eher 180.
 */
export function walkMeters(walk) {
  return (walk?.meters || 0) + (walk?.platformMeters || 0);
}

/** Minuten für einen gezeichneten Weg beim eingestellten Tempo. */
export function walkMinutes(walk, pace = walkPace) {
  const t = WALK_PACES[pace] || WALK_PACES.normal;
  const wechsel = (walk.changes || []).reduce((s, c) => s + (LEVEL_CHANGE_S[c.kind] ?? 25), 0) * t.factor;
  return Math.max(1, Math.ceil((walkMeters(walk) / t.mps + wechsel) / 60));
}

/**
 * DER WEG IN WORTEN, wie bei der SBB über der Karte: kurze Schritte statt
 * eines Satzes. "Aussteigen eher vorne → am Bahnsteig zur Treppe → Treppe
 * runter → 85 m durch die Unterführung → Treppe hoch zu Gleis 10".
 *
 * @param {{steps?: object[]}} walk  StationWalks::route()
 * @param {?{from?: string, to?: string}} teile  vorne/mitte/hinten
 */
function walkSteps(walk, teile, fromTrack, toTrack) {
  const ol = el('ol', 'xfer__steps');
  const NAMEN = { steps: 'Treppe', escalator: 'Rolltreppe', elevator: 'Aufzug' };
  const ebene = (lv) => (lv < 0 ? 'durch die Unterführung' : lv > 0 ? 'über die Passage' : 'auf Gleisebene');
  const TEIL = { vorne: 'im vorderen Zugteil', mitte: 'in der Zugmitte', hinten: 'im hinteren Zugteil' };
  const zeilen = [];
  if (teile?.from && TEIL[teile.from]) zeilen.push(`Aussteigen am besten ${TEIL[teile.from]} – dort ist der Abgang`);
  const st = walk.steps || [];
  st.forEach((x, i) => {
    if (x.kind === 'walk') {
      // Das erste und letzte Stück liegt am Bahnsteig; wie lang es ist,
      // hängt am Wagen - darum ohne Meter.
      if (i === 0 || i === st.length - 1) return;
      if (x.m >= 10) zeilen.push(`ca. ${x.m} m ${ebene(x.level)}${x.level != null && x.level !== 0 ? ` (Ebene ${levelName(Number(x.level))})` : ''}`);
      return;
    }
    const wohin = x.to > x.from ? 'hoch' : 'runter';
    const letzter = !st.slice(i + 1).some((y) => y.kind !== 'walk');
    const ziel = x.to != null && Number.isFinite(Number(x.to)) ? ` auf Ebene ${levelName(Number(x.to))}` : '';
    zeilen.push(`${NAMEN[x.kind] || 'Treppe'} ${wohin}${ziel}${letzter && toTrack ? ` zu Gleis ${toTrack}` : ''}`);
  });
  if (teile?.to && TEIL[teile.to]) zeilen.push(`Der Aufgang liegt ${TEIL[teile.to]} des Anschlusszugs`);
  const wrap = el('div', 'xfer__route');
  for (const z of zeilen) ol.append(el('li', null, z));
  // Zum Aufklappen: die Karte zeigt den Weg schon, die Schritte sind zum
  // Nachlesen. Offen bleibt offen, auch beim Umschalten "Ohne Treppen".
  if (zeilen.length) {
    const mehr = el('details', 'xfer__steps-box');
    mehr.open = schritteOffen;
    mehr.addEventListener('toggle', () => { schritteOffen = mehr.open; });
    mehr.append(el('summary', 'xfer__steps-title', `Weg in Schritten (${zeilen.length})`), ol);
    wrap.append(mehr);
  }
  return wrap;
}

/** Ist "Weg in Schritten" aufgeklappt? Gilt für alle Lagepläne der Sitzung. */
let schritteOffen = false;

function transferPlanBody(res, fromTrack, toTrack, stationName, neuZeichnen = null) {
  // "Ohne Treppen" gewählt: derselbe Plan mit dem Weg über die Aufzüge.
  if (res?._ohneTreppen && res.walkStepFree) res = { ...res, walk: res.walkStepFree, trainParts: res.trainPartsStepFree };
  const platforms = res?.platforms || [];
  // Der Server nimmt Sektoren weg ("7AB" -> "7"), wo es das Gleis nur ohne
  // gibt - sonst fände sich hier kein Bahnsteig und nichts würde markiert.
  if (res?.fromTrack) fromTrack = res.fromTrack;
  if (res?.toTrack) toTrack = res.toTrack;

  const find = (track) => (track
    ? platforms.find((p) => (p.tracks || []).some((t) => String(t) === String(track)))
    : null) || null;

  const a = find(fromTrack);
  const b = find(toTrack);

  // Ganz ohne Bahnsteige gibt es nichts zu zeigen. Die drei Gründe dafür
  // verlangen Verschiedenes vom Leser: der Dienst war überlastet — gleich
  // nochmal aufklappen; der Bahnhof ist nicht kartiert — nichts zu machen.
  if (platforms.length === 0) {
    const p = el('p', 'xfer__note');
    p.textContent = res?.error
      ? 'Der Bahnhofsplan lässt sich gerade nicht laden — der OpenStreetMap-Dienst '
        + 'ist überlastet. Zuklappen und wieder aufklappen versucht es erneut.'
      : `Für ${stationName || 'diesen Bahnhof'} sind in OpenStreetMap keine `
        + 'nummerierten Bahnsteige erfasst — die Lage lässt sich daher nicht bestimmen.';
    return [p];
  }

  const out = [];
  const line = el('p', 'xfer__note');

  // WAS DIE ZEILE SAGT, hängt davon ab, wie viel wir wissen. Sie sagt
  // ausdrücklich NICHT, wie weit es ist: der genaue Laufweg wurde aus den
  // OSM-Fußwegen gerechnet und setzte einen innen vollständig kartierten
  // Bahnhof voraus — den gibt es fast nirgends, und die Meter- und
  // Minutenangaben waren dadurch genauer, als sie sein konnten. Wie weit die
  // beiden Bahnsteige auseinanderliegen, zeigt die Karte darunter.
  if (a && fromTrack && String(fromTrack) === String(toTrack)) {
    // Derselbe Bahnsteig im Sinne des Servers ist auch dasselbe Gleis -
    // "die Seite wechseln" schickte einen dann vom richtigen Gleis weg.
    line.textContent = 'Abfahrt am selben Gleis, an dem der Zug ankommt — am Bahnsteig bleiben.';
  } else if (res?.samePlatform) {
    // Auch hier die Karte: „gegenüber" ist eine gute Nachricht, aber man
    // will trotzdem sehen, wo im Bahnhof man steht — und an einem
    // Bahnsteig mit vier Abschnitten ist „gegenüber" auch nicht überall
    // dasselbe. Früher entfiel die Karte in genau diesem Fall.
    line.textContent = 'Gleis gegenüber am selben Bahnsteig — nur die Seite wechseln.';
  } else if (a && b) {
    line.textContent = 'Ankunftsgleis blau, Abfahrtsgleis grün — die Karte zeigt, '
      + 'wo beide liegen.';
  } else if (a || b) {
    // Eines von beiden ist da. Warum das andere fehlt, macht einen
    // Unterschied: nennt der Fahrplan keine Nummer, ist nichts zu machen;
    // kennt OpenStreetMap sie nicht, weiß man wenigstens, woran es liegt.
    const bekannt = a ? `Ankunftsgleis ${fromTrack}` : `Abfahrtsgleis ${toTrack}`;
    const fehlt = a ? toTrack : fromTrack;
    line.textContent = fehlt
      ? `Hervorgehoben ist nur das ${bekannt} — Gleis ${fehlt} kennt OpenStreetMap hier nicht.`
      : `Hervorgehoben ist nur das ${bekannt} — das andere nennt der Fahrplan nicht.`;
  } else if (!fromTrack || !toTrack) {
    line.textContent = 'Der Fahrplan nennt für diesen Umstieg keine Gleisnummern. '
      + `Gezeigt sind die Bahnsteige, die OpenStreetMap für ${stationName || 'den Bahnhof'} kennt.`;
  } else {
    line.textContent = `In OpenStreetMap fehlen für ${stationName || 'diesen Bahnhof'} die Nummern `
      + `von Gleis ${fromTrack} bzw. ${toTrack}. Bekannt sind nur: `
      + platforms.map((x) => x.tracks.join('/')).slice(0, 8).join(', ') + '.';
  }

  // DER LAUFWEG, wo es ihn gibt - nur an Bahnhöfen mit gezeichnetem und
  // abgenommenem Wegenetz (StationWalks.php). Sonst bleibt es bei der Lage
  // der beiden Bahnsteige, siehe oben.
  const walk = res?.walk;
  let schritte = null;
  if (walk && !res?.samePlatform) {
    const NAMEN = { steps: 'Treppe', escalator: 'Rolltreppe', elevator: 'Aufzug' };
    const wechsel = (walk.changes || []).map((c) => `${NAMEN[c.kind] || 'Treppe'} ${c.to > c.from ? 'hoch' : 'runter'}`);
    line.textContent = `Etwa ${walkMeters(walk)} m zu Fuß, gut ${walkMinutes(walk)} min bei ${WALK_PACES[walkPace].label}`
      + (wechsel.length ? ` · ${wechsel.join(', ')}` : '');
    schritte = walkSteps(walk, res.trainParts, fromTrack, toTrack);
    // OHNE TREPPEN umschalten - wie bei der SBB als Variante, nicht als
    // eigene Suche. Nur, wenn es den Weg über Aufzüge auch gibt.
    if (res.walkStepFree && neuZeichnen) {
      const btn = el('button', 'xfer__stepfree' + (res._ohneTreppen ? ' is-active' : ''),
        res._ohneTreppen ? 'Ohne Treppen · zurück zum kürzesten Weg' : `Ohne Treppen: ${walkMeters(res.walkStepFree)} m über Aufzüge`);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(Boolean(res._ohneTreppen)));
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        neuZeichnen(!res._ohneTreppen);
      });
      schritte.append(btn);
    }
    if (!walk.reviewed) {
      line.append(el('span', 'xfer__level', ' Prüfmodus: dieser Weg ist noch nicht abgenommen.'));
    } else if (walk.trial) {
      line.append(el('span', 'xfer__level', ' Neu und noch in Erprobung - vor Ort kann es anders aussehen.'));
    }
  } else if (res?.delfiWalk && !res?.samePlatform) {
    // Kein gezeichneter Weg, aber das offizielle Wegenetz des Bahnhofs
    // (DELFI) kennt die Gehzeit: nur die Minuten, kein Strich auf der Karte.
    const min = Math.max(1, Math.ceil(res.delfiWalk.seconds * (WALK_PACES[walkPace]?.factor || 1) / 60));
    line.append(el('span', 'xfer__level',
      ` Laut Wegenetz des Bahnhofs ca. ${min} min von Gleis ${fromTrack} zu Gleis ${toTrack} bei ${WALK_PACES[walkPace].label}.`));
  }

  // Geschätzte Lage kenntlich machen — sie stammt aus den Nachbargleisen,
  // nicht aus OpenStreetMap selbst.
  const unsichereLage = [a, b].filter((p) => p?.estimated).map((p) => p.tracks.join('/'));
  if (unsichereLage.length) {
    line.append(el('span', 'xfer__level',
      ` Die Lage von Gleis ${unsichereLage.join(' und ')} ist aus den Nachbargleisen geschätzt.`));
  }

  // Ein Ebenenwechsel kostet mehr Zeit, als die Entfernung vermuten lässt.
  // Welche Ebenen - "−4 nach E" sagt allein wenig, also ausgeschrieben.
  if (a?.level != null && b?.level != null && a.level !== b.level) {
    const n = Math.abs(a.level - b.level);
    line.append(el('span', 'xfer__level',
      ` Gleis ${fromTrack} liegt auf ${levelWords(a.level)}, Gleis ${toTrack} auf ${levelWords(b.level)}`
      + ` – ${n} Ebene${n === 1 ? '' : 'n'} ${b.level > a.level ? 'hoch' : 'runter'}.`));
  }
  out.push(line);

  // EINE KARTE, keine Skizze.
  //
  // Vorher war das ein SVG mit ein paar Balken darauf: maßstäblich zwar,
  // aber ohne Bezug zu irgendetwas, nicht zoombar, und ein Umstieg über
  // mehrere Ebenen lag darin als ein Strich übereinander. Jetzt dieselbe
  // Karte wie überall sonst — Kacheln als Untergrund, ziehen und zoomen,
  // und ein Umschalter für die Ebene.
  const mapEl = el('div', 'map xfer__map');
  out.push(mapEl);
  // Der Weg in Schritten unter der Karte: erst das Bild, dann zum Nachlesen.
  if (schritte) out.push(schritte);

  // Erst anhängen, dann bauen: die Karte misst ihren Kasten aus, und der ist
  // außerhalb des Dokuments null Pixel groß.
  queueMicrotask(() => {
    if (!mapEl.isConnected) return;
    const map = new RouteMap(mapEl, { mode: 'station' });
    map.build();
    map.setStation({
      platforms,
      from: a,
      to: b,
      // Die Gleisnummern gehen mit: die Markierung soll auf dem GLEIS sitzen,
      // nicht in der Mitte des Bahnsteigs. Bei einem Bahnsteig zwischen zwei
      // Gleisen läge sie sonst für beide an derselben Stelle.
      fromTrack: String(fromTrack || ''),
      toTrack: String(toTrack || ''),
      trackPoints: res?.trackPoints || {},
      connectors: res?.connectors || [],
      walk: res?.walk || null,
      levelPlan: res?.levelPlan || null,
      samePlatform: !!res?.samePlatform,
    });
  });

  // Was gerade nicht geht, laut DB - als eigene Zeile, weil es die
  // Wegwahl ändert. Auch Anlagen, die OpenStreetMap nicht kennt.
  const kaputt = res?.outages || [];
  if (kaputt.length > 0) {
    // ZUGEKLAPPT: am Münchner Hbf sind es oft zehn und mehr, und die Liste
    // schob Plan und Weg aus dem Bild. Die Zeile sagt, wie viele es sind -
    // wer einen Aufzug braucht, klappt auf.
    const box = el('details', 'xfer__outages');
    const aufzuege = kaputt.filter((o) => o.type === 'elevator').length;
    const sum = el('summary', 'xfer__outages-title',
      `${kaputt.length === 1 ? 'Eine Anlage außer Betrieb' : `${kaputt.length} Anlagen außer Betrieb`}`
      + (aufzuege ? ` · ${aufzuege === 1 ? 'ein Aufzug' : `${aufzuege} Aufzüge`}` : ''));
    sum.append(el('span', 'xfer__outages-src', ' (laut DB, gerade eben)'));
    box.append(sum);
    const ul = el('ul', 'xfer__outages-list');
    for (const o of kaputt) {
      const was = o.type === 'elevator' ? 'Aufzug' : 'Rolltreppe';
      ul.append(el('li', '', `${was}${o.description ? ' ' + o.description : ''}`
        + (o.explanation && o.explanation !== 'außer Betrieb' ? ` — ${o.explanation}` : '')));
    }
    box.append(ul);
    out.push(box);
  }

  // Legende, sobald Treppen & Co. im Plan stehen.
  if ((res?.connectors || []).length > 0) {
    const leg = el('p', 'xfer__legend');
    const item = (cls, zeichen, text) => {
      const s = el('span', `xfer__legend-item ${cls}`);
      s.append(el('span', 'xfer__legend-sym', zeichen), document.createTextNode(text));
      return s;
    };
    leg.append(
      item('is-steps', '┅', 'Treppe'),
      item('is-escalator', '➔', 'Rolltreppe, Pfeil = Fahrtrichtung'),
      item('is-elevator', '⇅', 'Aufzug'),
      ...(res?.facilitySource === 'db' ? [item('is-broken', '✕', 'außer Betrieb (DB)')] : []),
    );
    out.push(leg);
  }

  // Woher der Plan kommt, zugeklappt unter "ⓘ Infos" - vorher ein Absatz
  // unter jeder Karte.
  const info = el('details', 'xfer__info');
  const kopf = el('summary', null, 'ⓘ Infos');
  kopf.addEventListener('click', (e) => e.stopPropagation());
  const zeilen = [];
  if ((res?.connectors || []).length > 0) zeilen.push('Die Zahl neben Treppe, Rolltreppe und Aufzug: die Ebene, zu der sie führt.');
  if (res?.walk?.points?.length >= 2) {
    zeilen.push('Der gelbe Weg kommt aus einem von Hand gezeichneten und geprüften Wegenetz des Bahnhofs (auf Basis von OpenStreetMap). '
      + 'Das blasse Stück am Bahnsteig hängt davon ab, wo dein Wagen hält. Treppen und Rolltreppen verlaufen farblich zur anderen Ebene.');
  }
  zeilen.push((res?.connectors || []).length > 0
    ? 'Bahnhofsplan aus OpenStreetMap: Bahnsteige, Treppen, Rolltreppen und Aufzüge. '
      + (res?.facilitySource === 'db' ? 'Ob Aufzüge und Rolltreppen gehen, meldet die DB (FaSta).' : '')
    : 'Bahnhofsplan aus OpenStreetMap. Gezeigt ist die Lage der Bahnsteige, nicht der Weg dorthin.');
  info.append(kopf, ...zeilen.map((t) => el('p', 'xfer__source', t)));
  out.push(info);
  return out;
}

/** Differenz zweier ISO-Zeitpunkte in Minuten, null wenn unbekannt. */
function lateBy(plannedIso, actualIso) {
  const a = Date.parse(plannedIso || '');
  const b = Date.parse(actualIso || '');
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 60000);
}

/**
 * Uhrzeit eines Abschnitts, bei Abweichung Plan durchgestrichen plus Ist.
 * `base` ist die Abfahrt der ganzen Verbindung: liegt der Abschnitt an
 * einem späteren Tag, steht „+1" dahinter.
 */
function appendLegTime(line, plan, real, base) {
  const p = formatTime(plan);
  const r = real ? formatTime(real) : null;
  if (!r || r === p) {
    line.append(el('span', 'leg__time', p));
  } else {
    line.append(el('span', 'leg__time leg__time--planned', p));
    const frueh = Date.parse(real) < Date.parse(plan);
    line.append(el('span', 'leg__time leg__time--real' + (frueh ? ' is-early' : ''), r));
  }
  appendDayShift(line, base, real || plan, 'leg__day');
}

/**
 * Kalendertage zwischen zwei Zeitpunkten, in Ortszeit wie formatTime().
 *
 * MEHRTÄGIGE REISEN. München–Sofia fährt 08:12 ab und kommt am nächsten Tag
 * 18:40 an. Ohne Tagesangabe las sich das als zehn Stunden - zusammen mit
 * der früher abgeschnittenen Dauer sah die Verbindung aus wie ein Wunder.
 */
export function dayShift(base, iso) {
  const a = new Date(base);
  const b = new Date(iso);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  const tag = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((tag(b) - tag(a)) / 86400000);
}

/** Hängt „+1", „+2" … an, wenn `iso` an einem späteren Tag liegt als `base`. */
function appendDayShift(parent, base, iso, cls) {
  const n = base && iso ? dayShift(base, iso) : 0;
  if (n <= 0) return;
  const d = el('span', cls, `+${n}`);
  d.title = n === 1 ? 'am nächsten Tag' : `${n} Tage später`;
  parent.append(d);
}

/**
 * Welche Haltlisten aufgeklappt sind. Am Abschnitt selbst lässt sich das
 * nicht merken: die Reisen-Ansicht liest ihre Verbindungen bei jedem Zeichnen
 * frisch aus dem Speicher, und die Live-Aktualisierung zeichnet neu.
 */
const offeneHalte = new Set();
const halteKey = (leg) => `${leg.category || ''}${leg.trainNumber || leg.line || ''}|${leg.departure || ''}`;

/**
 * Ab so vielen Minuten ist ein Halt unterwegs auffällig. Meist steht er so
 * im Fahrplan, weil gebaut wird: der EC 98 fährt im Oktober 2026 schon um
 * 16:31 statt 16:52 in München ab und wartet dafür 20 Minuten in Buchloe.
 * Einen Grund liefern weder HAFAS noch die DB mit.
 */
const LONG_DWELL_MIN = 10;
const LONG_DWELL_HINT = 'Laut Fahrplan ungewöhnlich lang — meist wegen Bauarbeiten oder weil der Zug auf '
  + 'eingleisiger Strecke einen Gegenzug abwartet. Aussteigen ist dort meist möglich, der Zug fährt aber '
  + 'nicht früher.';

/**
 * Ein Halt als Zeile der senkrechten Liste: Uhrzeit (mit Verspätung, wo
 * bekannt) und Name; im Nerd-Mode Haltezeit und Gleis. `land.last` trägt das
 * Land des vorigen Halts, damit der Grenzübertritt markiert werden kann.
 */
function stopRow(s, nerd, land) {
  const li = el('li', 'stop');
  if (s.cancelled) li.classList.add('is-cancelled');

  // Ankunft zählt: dann ist man dort. Am Startpunkt eines Flügelzugs
  // gibt es nur die Abfahrt.
  const plan = s.arrival || s.departure;
  const real = s.arrival ? s.arrivalReal : s.departureReal;
  const zeit = el('span', 'stop__time');
  zeit.append(el('span', 'stop__plan', formatTime(plan)));
  const spaet = lateBy(plan, real);
  if (spaet != null && spaet !== 0) {
    // Plan UND erwartete Zeit: "+7" allein hieß Kopfrechnen am Bahnsteig.
    zeit.classList.add('is-shifted');
    li.classList.add('is-shifted');
    const ist = el('span', 'stop__real' + (spaet >= 5 ? ' is-bad' : spaet > 0 ? ' is-warn' : ''), formatTime(real));
    ist.title = spaet > 0 ? `${spaet} min später als geplant` : `${-spaet} min früher als geplant`;
    zeit.append(ist);
  } else if (spaet === 0) {
    zeit.classList.add('is-live');
    zeit.title = 'pünktlich laut Echtzeit';
  }
  li.append(zeit);
  const name = el('span', 'stop__name', s.name || '?');
  // Grenzübertritt sichtbar machen: daran hängen Tarife und Abos.
  if (s.country && land.last && s.country !== land.last) {
    const b = el('span', 'stop__border', s.country.toUpperCase());
    b.title = `Ab hier ${s.country.toUpperCase()}`;
    name.append(b);
  }
  if (s.country) land.last = s.country;
  // Gleis direkt hinter den Namen, wie bei Ein- und Ausstieg - nicht in
  // die Zeile darunter, wo es bei Verspätung neben der Echtzeit landete.
  if (nerd && s.platform) name.append(platformLabel('stop__platform', s.platform));
  li.append(name);

  const halt = s.arrival && s.departure ? lateBy(s.arrival, s.departure) : null;
  if (halt != null && halt >= LONG_DWELL_MIN) {
    // In beiden Modi: wer 20 Minuten in Buchloe steht, will das vorher wissen.
    const lang = el('span', 'stop__meta stop__meta--long', `${halt} min Aufenthalt`);
    lang.title = LONG_DWELL_HINT;
    li.append(lang);
  }
  if (nerd) {
    const meta = [];
    if (halt != null && halt >= 2 && halt < LONG_DWELL_MIN) meta.push(`${halt} min Halt`);
    if (meta.length) li.append(el('span', 'stop__meta', meta.join(' · ')));
  }
  if (s.cancelled) li.append(el('span', 'stop__meta stop__meta--bad', 'Halt entfällt'));
  return li;
}

/**
 * Zwischenhalte eines Abschnitts, zugeklappt als "12 Zwischenhalte",
 * aufgeklappt untereinander zwischen Ein- und Ausstieg - mit Uhrzeit und,
 * wo bekannt, Verspätung.
 *
 * Im Nerd-Mode zusätzlich Gleis, Haltezeit und der Grenzübertritt. Die
 * Zeiten stehen nicht zur Zierde: zeitlich begrenzte Abos wie das GA Night
 * gelten je Teilstück, ein ECE ab München 17:03 ist in der Schweiz also
 * trotzdem im Fenster.
 */
function renderStops(leg, state) {
  const stops = leg.stops || [];
  if (stops.length <= 2) return null;
  const mid = stops.slice(1, -1);
  const nerd = state.mode === 'nerd';

  const box = el('details', 'leg__stops');
  const key = halteKey(leg);
  box.open = offeneHalte.has(key);
  box.addEventListener('toggle', () => {
    if (box.open) offeneHalte.add(key);
    else offeneHalte.delete(key);
  });
  const sum = el('summary', 'leg__stops-sum', `${mid.length} Zwischenhalt${mid.length === 1 ? '' : 'e'}`);
  // Ein langer Aufenthalt gehört schon in die zugeklappte Zeile.
  const lang = mid.map((st) => ({ st, h: st.arrival && st.departure ? lateBy(st.arrival, st.departure) : 0 }))
    .filter((x) => x.h >= LONG_DWELL_MIN)
    .sort((a, b) => b.h - a.h)[0];
  if (lang) {
    const hinweis = el('span', 'leg__stops-long', ` · ${lang.h} min Aufenthalt in ${lang.st.name}`);
    hinweis.title = LONG_DWELL_HINT;
    sum.append(hinweis);
  }
  box.append(sum);

  const list = el('ol', 'stops');
  const land = { last: stops[0]?.country || leg.from?.country || '' };
  for (const s of mid) list.append(stopRow(s, nerd, land));
  // IN EINEM RAHMEN MIT INNENABSTAND, nicht mit Außenabstand an der Liste:
  // der rutschte durch den aufklappenden Bereich nach außen - beim Öffnen
  // war er sofort da, beim Schließen erst am Ende weg. Das war der Sprung.
  const rahmen = el('div', 'leg__stops-body');
  rahmen.append(list);
  box.append(rahmen);
  return box;
}

/**
 * BEREITSTELLUNG: Ab wann steht der Zug, der am Einstieg beginnt?
 *
 * Gerade im Regionalverkehr ist das die Frage am Bahnsteig: der RE nach
 * Augsburg beginnt in München, hat vor der Abfahrt keine Echtzeit, und
 * "pünktlich" hieße dort nur "keine Information". Der einfahrende Zug
 * dagegen ist unterwegs und hat eine - geschätzt aus der Gleisbelegung,
 * siehe inbound.js.
 *
 * Nur für Abfahrten der nächsten Stunden: weiter vorn gibt es keine
 * Echtzeit, und der Satz wäre nur ein zweiter Fahrplan. Die Antwort wird
 * eine Minute gemerkt, damit das Neuzeichnen der Liste nicht flackert.
 */
const READY_WINDOW_MS = 4 * 3600_000;
/** So lange gilt eine Antwort; danach wird beim nächsten Zeichnen neu gefragt. */
const READY_TTL_MS = 60_000;
const bereitstellung = new Map(); // halteKey -> {at, link, laden}

function readyLine(leg, cls) {
  const ab = Date.parse(leg.departure || '');
  if (!wantsInbound(leg) || !(ab - Date.now() < READY_WINDOW_MS)) return null;
  const key = halteKey(leg);
  const p = el('p', cls);
  p.hidden = true;
  p.dataset.ready = key;
  const fuellen = () => {
    const link = bereitstellung.get(key)?.link;
    if (!link) return;
    const z = inboundText(link);
    p.textContent = z.board;
    p.title = z.title;
    p.classList.toggle('is-late', z.late);
    p.hidden = false;
  };
  p.addEventListener('ready', fuellen);

  // Was schon da ist, gleich zeigen - auch wenn es gleich neu geholt wird.
  const da = bereitstellung.get(key);
  fuellen();
  if (!da || (!da.laden && Date.now() - da.at > READY_TTL_MS)) {
    bereitstellung.set(key, { at: Date.now(), link: da?.link ?? null, laden: true });
    inboundFor(leg).then((link) => {
      bereitstellung.set(key, { at: Date.now(), link, laden: false });
      // Dieselbe Karte kann inzwischen neu gezeichnet sein: alle Platzhalter
      // dieses Abschnitts füllen.
      for (const n of document.querySelectorAll(`[data-ready="${CSS.escape(key)}"]`)) n.dispatchEvent(new Event('ready'));
    });
  }
  return p;
}

/**
 * FAHRTINFO: was zu EINEM Zug gehört, aber nicht in jeden Streckenverlauf.
 *
 * Die Wagenreihung stand früher als Kasten mitten im Abschnitt, zwischen
 * Einstieg und Zwischenhalten. Jetzt liegt sie hinter einem Knopf am Zug,
 * zusammen mit dem, was man sonst noch über ihn wissen will - in Reitern:
 *
 *   Wagenreihung - wo steht mein Wagen (nur wo es eine gibt)
 *   Zuglauf      - woher kommt der Zug, wo ist er gerade, wohin fährt er
 *                  weiter; beginnt er hier, mit welchem Zug er vermutlich
 *                  ankommt (inbound.js)
 *   Zug          - Fahrzeug und woher wir es wissen, Auslastung je Klasse,
 *                  Ausstattung, Pünktlichkeit dieses Zuges. Den Betreiber
 *                  nicht: HAFAS liefert ihn nur als internen Code
 *                  ("80____", "GYRE__"), nie als Namen.
 *
 * Geladen wird erst beim Öffnen eines Reiters. Welcher Kasten mit welchem
 * Reiter offen ist, überlebt das Neuzeichnen - wie bei den Zwischenhalten.
 */
const offeneInfo = new Map(); // halteKey -> Reiter
const laeufe = new Map();     // halteKey -> {at, promise}
const LAUF_TTL_MS = 60_000;

function loadRunCached(leg, actions) {
  const key = halteKey(leg);
  const alt = laeufe.get(key);
  if (alt && Date.now() - alt.at < LAUF_TTL_MS) return alt.promise;
  const promise = actions.loadRun(leg);
  laeufe.set(key, { at: Date.now(), promise });
  promise.catch(() => laeufe.delete(key));
  return promise;
}

/** Woher die Fahrzeugangabe stammt - je Gewissheit ein Satz. */
function modelSource(leg, comfortEntry) {
  return {
    series: `Aus der Wagenreihung ermittelt (${leg.seriesName || 'BR ' + leg.series}).`,
    learned: `Dieser Zug fuhr zuletzt als ${leg.seriesName || 'BR ' + leg.series}`
      + (leg.seriesLearned ? ` (vor ${leg.seriesLearned} Tag${leg.seriesLearned == 1 ? '' : 'en'} beobachtet).` : '.')
      + ' Umläufe ändern sich gelegentlich.',
    route: comfortEntry?.note || 'Auf dieser Strecke verkehrt nur dieses Fahrzeug.',
    sole: 'Diese Gattung verkehrt nur mit diesem Fahrzeug.',
  }[comfortEntry?.certainty] || '';
}

/**
 * Knopf und Kasten der Fahrtinfo zu einem Abschnitt.
 *
 * @returns {{button: HTMLElement, panel: HTMLElement} | null}
 */
function renderTrainInfo(journey, leg, comfortEntry, state, actions) {
  const reiter = [];
  if (canSequence(leg, actions)) reiter.push(['reihung', 'Wagenreihung']);
  // Zug und Zuglauf in einem: Fahrzeug, Auslastung und Komfort stehen oben
  // im Zuglauf. Einen eigenen Reiter "Zug" gibt es nur noch, wenn die
  // Quelle keinen Lauf kennt.
  const mitLauf = Boolean(actions?.loadRun && actions.canRun?.(leg));
  reiter.push(mitLauf ? ['lauf', 'Zuglauf'] : ['zug', 'Zug']);
  if (accessNotes(leg).length) reiter.push(['zugang', 'Zugang']);
  if (historyOf(journey, leg)) reiter.push(['puenktlich', 'Pünktlichkeit']);
  if (actions?.loadWeather && legWeatherPoints(leg).length) reiter.push(['wetter', 'Wetter']);
  if (legHasMap(leg)) reiter.push(['karte', 'Karte']);

  const key = halteKey(leg);
  const panel = el('div', 'fahrt');
  const button = el('button', 'leg__info-btn');
  button.type = 'button';
  button.setAttribute('aria-expanded', 'false');

  const zeichne = () => {
    const offen = offeneInfo.get(key);
    button.textContent = offen ? 'Infos ▴' : 'Infos ▾';
    button.setAttribute('aria-expanded', String(Boolean(offen)));
    panel.hidden = !offen;
    if (!offen) {
      panel.replaceChildren();
      return;
    }
    const aktiv = reiter.some(([id]) => id === offen) ? offen : reiter[0][0];
    const leiste = el('div', 'fahrt__tabs');
    leiste.setAttribute('role', 'tablist');
    for (const [id, label] of reiter) {
      const t = el('button', 'fahrt__tab' + (id === aktiv ? ' is-active' : ''), label);
      t.type = 'button';
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(id === aktiv));
      t.addEventListener('click', (e) => {
        e.stopPropagation();
        offeneInfo.set(key, id);
        zeichne();
      });
      leiste.append(t);
    }
    const body = el('div', 'fahrt__body');
    body.setAttribute('role', 'tabpanel');
    panel.replaceChildren(leiste, body);
    if (aktiv === 'reihung') sequenceInto(body, leg, actions);
    else if (aktiv === 'lauf') runInto(body, leg, state, actions, trainFacts(journey, leg, comfortEntry, state, true));
    else if (aktiv === 'puenktlich') punctualityInto(body, journey, leg, actions);
    else if (aktiv === 'wetter') weatherInto(body, leg, actions);
    else if (aktiv === 'karte') legMapInto(body, journey, leg, actions);
    else if (aktiv === 'zugang') body.append(...accessInto(leg));
    else body.append(...trainFacts(journey, leg, comfortEntry, state));
  };

  button.addEventListener('click', (e) => {
    // Die Karte reagiert sonst auf den Klick und wählt die Verbindung neu.
    e.stopPropagation();
    if (offeneInfo.has(key)) offeneInfo.delete(key);
    else offeneInfo.set(key, reiter[0][0]);
    zeichne();
  });
  panel.addEventListener('click', (e) => e.stopPropagation());
  zeichne();
  return { button, panel };
}

/** Lässt sich der Abschnitt auf einer Karte zeigen (zwei Orte mit Lage)? */
function legHasMap(leg) {
  const ok = (p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon);
  return ok(leg?.from) && ok(leg?.to);
}

/**
 * Reiter "Karte": nur die Strecke DIESES Zuges, von Einstieg bis Ausstieg.
 *
 * Die Karte der Verbindung zeigt die ganze Reise - wer wissen will, wo
 * genau ein einzelner Zug entlangfährt, zoomte bisher selbst hinein. Der
 * Verlauf der Schienen kommt wie dort nach (actions.loadLines); bis dahin
 * stehen Geraden zwischen den Halten.
 */
function legMapInto(body, journey, leg, actions) {
  const box = el('div', 'map journey__map fahrt__map');
  body.replaceChildren(box);
  const eintrag = { journey: { ...journey, legs: [leg] } };
  // Erst im Dokument bauen: außerhalb ist die Karte null Pixel groß.
  queueMicrotask(async () => {
    if (!box.isConnected) return;
    const karte = new RouteMap(box);
    karte.setData([eintrag], 0, null);
    karte.fit();
    karte.render();
    if (actions?.loadLines && !(leg.geometry?.length > 1)) {
      await actions.loadLines({ legs: [leg] }).catch(() => {});
      if (box.isConnected && leg.geometry?.length > 1) karte.render();
    }
  });
}

/**
 * Reiter "Zuglauf": oben der Zug (Fahrzeug, Auslastung, Komfort - siehe
 * trainFacts), darunter der ganze Lauf, der eigene Abschnitt hervorgehoben.
 * Die Angaben zum Zug stehen sofort da; nur der Lauf muss nachladen.
 */
async function runInto(body, leg, state, actions, facts = []) {
  const typ = typeOf(leg);
  const kopf = (rest) => el('p', 'fahrt__head',
    [trainLabel(leg), typ.long, rest].filter(Boolean).join(' · '));
  const zug = facts.length ? el('div', 'fahrt__facts') : null;
  if (zug) zug.append(...facts);
  const vorab = (text) => [kopf(leg.direction ? `Richtung ${leg.direction}` : null), zug, el('p', 'fahrt__muted', text)].filter(Boolean);

  body.replaceChildren(...vorab('Lade Zuglauf …'));
  let run;
  try {
    run = (await loadRunCached(leg, actions))?.train;
  } catch {
    run = null;
  }
  const stops = run?.stops || [];
  if (stops.length < 2) {
    body.replaceChildren(...vorab('Den Zuglauf liefert die Quelle für diesen Zug gerade nicht.'));
    return;
  }

  const out = [];
  // Über Kennung, Namen - oder die Lage: die MVV schreibt "Freimann", die DB
  // "Freimann, München". Ohne den dritten Weg fiel der Einstieg auf den
  // ersten Halt, und der Zug "begann hier".
  const nah = (s, ort) => s.lat != null && ort?.lat != null
    && Math.hypot((s.lat - ort.lat) * 111320, (s.lon - ort.lon) * 111320 * Math.cos(ort.lat * Math.PI / 180)) < 250;
  const gleich = (s, ort) => (ort?.id && String(s.id) === String(ort.id)) || s.name === ort?.name || nah(s, ort);
  let ein = stops.findIndex((s) => gleich(s, leg.from));
  let aus = stops.findIndex((s, i) => i > ein && gleich(s, leg.to));
  if (ein < 0) ein = 0;
  if (aus < 0) aus = stops.length - 1;

  out.push(kopf(`${stops[0].name} → ${stops[stops.length - 1].name}`));
  if (zug) out.push(zug);

  // Wo ist der Zug gerade? Der letzte Halt mit Ist-Zeit in der Vergangenheit.
  const jetzt = Date.now();
  if (run.cancelled) {
    out.push(el('p', 'fahrt__status is-bad', 'Dieser Zug fällt aus.'));
  } else if (run.hasRealtime) {
    let zuletzt = -1;
    stops.forEach((s, i) => {
      const t = Date.parse(s.departureReal || s.arrivalReal || '');
      if (Number.isFinite(t) && t <= jetzt) zuletzt = i;
    });
    const s = stops[zuletzt];
    const delay = s ? lateBy(s.departure || s.arrival, s.departureReal || s.arrivalReal) : null;
    const v = delay > 0 ? `+${delay} min` : 'pünktlich';
    if (zuletzt < 0) {
      const ab = stops[0];
      const d = lateBy(ab.departure, ab.departureReal);
      out.push(el('p', 'fahrt__status', `Noch nicht unterwegs · Abfahrt in ${ab.name} ${formatTime(ab.departureReal || ab.departure)}`
        + (d > 0 ? ` (+${d})` : '')));
    } else if (zuletzt >= stops.length - 1) {
      out.push(el('p', 'fahrt__status', `Angekommen in ${s.name}${delay > 0 ? `, +${delay} min` : ''}`));
    } else {
      out.push(el('p', 'fahrt__status' + (delay >= 5 ? ' is-bad' : delay > 0 ? ' is-warn' : ' is-good'),
        `Zuletzt in ${s.name} · ${v}`));
    }
  } else {
    out.push(el('p', 'fahrt__muted', 'Keine Echtzeit für diesen Zug — Zeiten nach Fahrplan.'));
  }

  // Beginnt der Zug hier und schweigt, sagt der einfahrende Zug etwas.
  if (ein === 0 && wantsInbound(leg, run)) {
    const p = el('p', 'fahrt__inbound', 'Suche den einfahrenden Zug …');
    out.push(p);
    inboundFor(leg).then((link) => {
      if (!link) {
        p.textContent = 'Der Zug beginnt hier; welcher Zug vorher einfährt, ließ sich nicht zuordnen.';
        p.classList.add('fahrt__muted');
        return;
      }
      const z = inboundText(link);
      p.textContent = z.text;
      p.title = z.title;
      if (z.late) p.classList.add('is-late');
    });
  } else if (ein > 0) {
    out.push(el('p', 'fahrt__muted', `Kommt aus ${stops[0].name} — ${ein} Halt${ein === 1 ? '' : 'e'} vor deinem Einstieg.`));
  }

  const nerd = state.mode === 'nerd';
  const list = el('ol', 'stops stops--run');
  const land = { last: stops[0].country || '' };
  stops.forEach((s, i) => {
    const li = stopRow(s, nerd, land);
    if (i < ein || i > aus) li.classList.add('is-outside');
    if (i === ein || i === aus) li.classList.add('is-mine');
    if (i === ein) li.append(el('span', 'stop__meta', 'Einstieg'));
    if (i === aus) li.append(el('span', 'stop__meta', 'Ausstieg'));
    list.append(li);
  });
  out.push(list);

  const meldungen = [...new Set((run.messages || []).map((m) => m.text).filter(Boolean))].slice(0, 3);
  for (const m of meldungen) out.push(el('p', 'leg__remark', m));
  body.replaceChildren(...out);
}

/** "2026-12-06" für einen Tag, $i Tage vor heute. */
function isoTag(heute, i) {
  const t = new Date(heute);
  t.setDate(t.getDate() - i);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

/** Median einer Zahlenliste, ganzzahlig gerundet. */
function median(zahlen) {
  const s = [...zahlen].sort((a, b) => a - b);
  if (!s.length) return null;
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
}

/**
 * Kennzahlen der gezeigten Tage: Anteil pünktlich (unter 6 min, wie die
 * DB zählt), Median, Ausfälle, Tage mit Wert.
 */
export function delayStats(days, n = 7, heute = new Date()) {
  const tage = new Set(Array.from({ length: n }, (_, i) => isoTag(heute, i)));
  const im = (days || []).filter((x) => tage.has(x.d));
  const werte = im.filter((x) => typeof x.v === 'number').map((x) => x.v);
  const ausfall = im.filter((x) => x.x).length;
  const frei = im.filter((x) => x.nf).length;
  return {
    n,
    // Tage, an denen der Zug laut Fahrplan fuhr - "fuhr nicht" zählt nicht mit.
    fahrtage: n - frei,
    gemessen: werte.length,
    ausfall,
    median: median(werte),
    puenktlich: werte.length ? werte.filter((v) => v < 6).length / werte.length : null,
    schlimmster: werte.length ? Math.max(...werte) : null,
  };
}

/** "83 % pünktlich · Median +2 min · 1 Ausfall · 24 von 30 Tagen" */
function statsLine(st) {
  const teile = [];
  if (st.puenktlich != null) teile.push(`${Math.round(st.puenktlich * 100)} % pünktlich`);
  if (st.median != null) teile.push(`Median ${st.median > 0 ? '+' : ''}${st.median} min`);
  if (st.ausfall) teile.push(st.ausfall === 1 ? '1 Ausfall' : `${st.ausfall} Ausfälle`);
  const ohne = st.fahrtage - st.gemessen - st.ausfall;
  if (ohne > 0) teile.push(`${ohne} ${ohne === 1 ? 'Tag' : 'Tage'} ohne Daten`);
  return teile.join(' · ');
}

/**
 * Woher die Werte kommen - aufklappbar statt als Absatz unter jedem
 * Diagramm: das DB-Archiv (jeder Tag, src "db") oder eigene Messungen.
 */
function delaySource(days) {
  const db = (days || []).some((x) => x.src === 'db');
  const ch = (days || []).some((x) => x.src === 'ch');
  const at = (days || []).some((x) => x.src === 'at');
  const archiv = db || ch || at;
  // opentransportdata.swiss verlangt die Nennung als Bezugsort.
  const herkunft = [
    db ? 'Deutsche Bahn (CC BY 4.0) über das Archiv piebro/deutsche-bahn-data' : null,
    ch ? 'Ist-Daten von opentransportdata.swiss' : null,
    // Lizenz CC BY 3.0 AT verlangt genau diese Nennung.
    at ? 'Datenquelle: ÖBB-Infrastruktur AG (Zuglaufdaten, etwa zwei Wochen alt)' : null,
  ].filter(Boolean).join(' und ');
  const box = el('details', 'delay-chart__src');
  const kopf = el('summary', null, 'ⓘ Quelle');
  kopf.addEventListener('click', (e) => e.stopPropagation());
  box.append(kopf, el('p', null, archiv
    ? `${herkunft}, ergänzt um eigene Messungen. `
      + (ch || at ? 'Gemessen wird die Ankunft am Ziel des Zuges, bei Zielen im Ausland am letzten Halt mit Ist-Zeit. '
        : 'Gemessen wird die Ankunft am Ziel des Zuges; späte Ankünfte sind die letzte Prognose davor. ')
      + 'Pünktlich heißt: weniger als 6 Minuten zu spät, wie bei der DB. '
      + '✕ = ausgefallen, – = fuhr laut Fahrplan nicht, ? = keine Daten (das Archiv hat an dem Tag Lücken).'
    : 'Gemessen, wenn jemand den Zug in train-maxxing angesehen hat; Tage ohne Balken fehlen dort. '
      + 'Pünktlich heißt: weniger als 6 Minuten zu spät.'));
  return box;
}

/**
 * VERSPÄTUNG JE TAG, wie bei delaybahn: ein Balken je Tag, über der Null
 * nach oben, zu früh nach unten. Farbe nach Höhe (grün unter 5, gelb unter
 * 10, rot ab 10 Minuten). Bei 7 Tagen steht der Wert über jedem Balken,
 * bei 30 nur beim Tippen/Überfahren - sonst wird es unlesbar. Ausgefallene
 * Tage tragen ein rotes ✕, Tage ohne Wert ein –.
 *
 * Darunter eine Zeile mit den Kennzahlen und die Quelle zum Aufklappen.
 *
 * @param {{d:string,v?:number,r?:string,x?:number,src?:string}[]} days
 */
export function delayChart(days, heute = new Date(), n = 7) {
  const tage = Array.from({ length: n }, (_, i) => isoTag(heute, n - 1 - i));
  const nachTag = new Map((days || []).map((x) => [x.d, x]));
  const da = tage.map((d) => nachTag.get(d)).filter(Boolean);
  if (da.length === 0) return null;
  const werte = da.filter((x) => typeof x.v === 'number');
  const lang = n > 10;

  const box = el('div', 'delay-chart' + (lang ? ' delay-chart--long' : ''));
  box.append(el('p', 'delay-chart__title', `Ankunftsverspätung – letzte ${n} Tage`));
  const NS = 'http://www.w3.org/2000/svg';
  const W = 320, H = lang ? 124 : 138, oben = lang ? 8 : 18, unten = 30, links = lang ? 22 : 4;
  const max = Math.max(10, ...werte.map((x) => x.v));
  const min = Math.min(0, ...werte.map((x) => x.v));
  const y = (v) => oben + ((max - v) / (max - min)) * (H - oben - unten);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'delay-chart__svg');
  svg.setAttribute('role', 'img');
  const null0 = document.createElementNS(NS, 'line');
  null0.setAttribute('x1', String(links)); null0.setAttribute('x2', String(W));
  null0.setAttribute('y1', y(0).toFixed(1)); null0.setAttribute('y2', y(0).toFixed(1));
  null0.setAttribute('class', 'delay-chart__zero');
  svg.append(null0);
  // Bei 30 Tagen stehen keine Werte über den Balken - dafür eine
  // Minutenskala links mit Hilfslinien (5, 10, 15, 30 oder 60 min).
  if (lang) {
    const schritt = [5, 10, 15, 30, 60].find((st) => (max - min) / st <= 4) || 120;
    for (let v = Math.ceil(min / schritt) * schritt; v <= max; v += schritt) {
      const yy = y(v);
      if (v !== 0) {
        const l = document.createElementNS(NS, 'line');
        l.setAttribute('x1', String(links)); l.setAttribute('x2', String(W));
        l.setAttribute('y1', yy.toFixed(1)); l.setAttribute('y2', yy.toFixed(1));
        l.setAttribute('class', 'delay-chart__grid');
        svg.append(l);
      }
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', String(links - 3)); t.setAttribute('y', (yy + 3).toFixed(1));
      t.setAttribute('text-anchor', 'end'); t.setAttribute('class', 'delay-chart__axis');
      t.textContent = v > 0 ? `+${v}` : String(v);
      svg.append(t);
    }
  }
  const spalte = (W - links) / n;
  const text = (x, yy, t, cls) => {
    const k = document.createElementNS(NS, 'text');
    k.setAttribute('x', x.toFixed(1)); k.setAttribute('y', yy.toFixed(1));
    k.setAttribute('text-anchor', 'middle'); k.setAttribute('class', cls);
    k.textContent = t;
    return k;
  };
  const titel = (g, t) => {
    const k = document.createElementNS(NS, 'title');
    k.textContent = t;
    g.append(k);
  };
  tage.forEach((d, i) => {
    const mx = links + spalte * i + spalte / 2;
    const [, mo, ta] = d.split('-');
    const datum = `${Number(ta)}.${Number(mo)}.`;
    // Bei 30 Tagen nur jedes siebte Datum, vom heutigen aus gezählt.
    if (!lang || (n - 1 - i) % 7 === 0) {
      const t = text(mx, H - 6, datum, 'delay-chart__day');
      // Der heutige Tag steht ganz rechts - sonst ragt "11.12." hinaus.
      if (lang && i === n - 1) { t.setAttribute('x', String(W - 1)); t.setAttribute('text-anchor', 'end'); }
      svg.append(t);
    }
    const x = nachTag.get(d);
    const g = document.createElementNS(NS, 'g');
    // Kein Wert: "fuhr nicht" (–) oder Lücke im Archiv (?), siehe
    // DbDelayArchive::daysWithCancellations.
    if (!x || x.nf) {
      const leer = document.createElementNS(NS, 'g');
      leer.append(text(mx, y(0) - 4, x ? '–' : '?', 'delay-chart__none' + (x ? '' : ' is-unknown')));
      titel(leer, `${datum} ${x ? 'fuhr laut Fahrplan nicht' : 'keine Daten'}`);
      svg.append(leer);
      return;
    }
    if (x.x) {
      g.setAttribute('class', 'delay-chart__cancel');
      g.append(text(mx, y(0) - 3, '✕', 'delay-chart__x'));
      titel(g, `${datum} fiel aus`);
      svg.append(g);
      return;
    }
    const v = x.v;
    g.setAttribute('class', 'delay-chart__bar ' + (v >= 10 ? 'is-late' : v >= 5 ? 'is-slow' : 'is-ok'));
    const r = document.createElementNS(NS, 'rect');
    const top = Math.min(y(v), y(0));
    const hoehe = Math.max(2, Math.abs(y(v) - y(0)));
    const breite = spalte * (lang ? 0.7 : 0.56);
    r.setAttribute('x', (mx - breite / 2).toFixed(1));
    r.setAttribute('width', breite.toFixed(1));
    r.setAttribute('y', top.toFixed(1));
    r.setAttribute('height', hoehe.toFixed(1));
    r.setAttribute('rx', lang ? '1' : '2');
    g.append(r);
    if (!lang) g.append(text(mx, (v >= 0 ? top - 4 : top + hoehe + 11), `${v > 0 ? '+' : ''}${v}`, 'delay-chart__val'));
    titel(g, `${datum} ${v > 0 ? '+' : ''}${v} min${x.r ? ` – ${x.r}` : ''}`);
    svg.append(g);
  });
  box.append(svg);
  box.append(el('p', 'delay-chart__note', statsLine(delayStats(days, n, heute))));
  box.append(delaySource(days));
  return box;
}

/** Reiter "Zug": was über das Fahrzeug und diese Zugnummer bekannt ist. */
function trainFacts(journey, leg, comfortEntry, state, imLauf = false) {
  const out = [];
  const zeile = (label, text, title) => {
    const p = el('p', 'fahrt__fact');
    p.append(el('span', 'fahrt__label', label), el('span', null, text));
    if (title) p.title = title;
    out.push(p);
  };

  // Im Zuglauf steht der Zug schon in der Kopfzeile darüber.
  const typ = typeOf(leg);
  if (!imLauf) zeile('Zug', [trainLabel(leg), typ.long, leg.direction ? `Richtung ${leg.direction}` : null].filter(Boolean).join(' · '));
  if (comfortEntry?.model) {
    zeile('Fahrzeug', comfortEntry.model.label);
    out.push(el('p', 'fahrt__muted', modelSource(leg, comfortEntry)));
  } else if (leg.seriesName || leg.series) {
    zeile('Fahrzeug', leg.seriesName || `Baureihe ${leg.series}`);
  }
  if (leg.occupancy) {
    const k = (v) => (occLevel(v) ? OCCUPANCY_LABELS[occLevel(v)] : '—');
    zeile('Auslastung', `1. Kl. ${k(leg.occupancy.first)} · 2. Kl. ${k(leg.occupancy.second)}`);
  }
  if (comfortEntry && state.mode === 'nerd') zeile('Komfort', String(comfortEntry.comfort));

  const amen = leg.amenities || [];
  if (amen.length) {
    const box = el('div', 'leg__amenities');
    for (const a of amen) box.append(el('span', 'leg__amenity' + (a.important ? ' leg__amenity--warn' : ''), a.label));
    out.push(box);
  }

  if (!imLauf && out.length === 1) out.push(el('p', 'fahrt__muted', 'Mehr ist über diesen Zug gerade nicht bekannt.'));
  return out;
}

/**
 * Meldungen zum Zugang am Ein- und Ausstieg (Aufzug, Rolltreppe außer
 * Betrieb). Standen früher als eigene Zeile im Abschnitt - jetzt im Reiter
 * "Zugang" der Infos, damit der Verlauf ruhig bleibt.
 */
function accessNotes(leg) {
  return (leg.stationNotes || []).filter((n) => n.text && (n.at === 'from' || n.at === 'to'));
}

/** Reiter "Zugang": je Halt die Meldungen. */
function accessInto(leg) {
  const out = [];
  for (const at of ['from', 'to']) {
    const texte = [...new Set(accessNotes(leg).filter((n) => n.at === at).map((n) => n.text))];
    if (!texte.length) continue;
    const halt = (at === 'from' ? leg.from : leg.to)?.name || '';
    out.push(el('p', 'fahrt__label fahrt__label--block', `${at === 'from' ? 'Einstieg' : 'Ausstieg'}${halt ? ` ${halt}` : ''}`));
    for (const t of texte) out.push(el('p', 'fahrt__access', t));
  }
  return out;
}

/** Die Pünktlichkeitsstatistik eines Abschnitts, falls es eine gibt. */
function historyOf(journey, leg) {
  // Ohne Nummer (MVG) gilt die Linie - wie auf dem Server (Punctuality::forJourney).
  const nummer = String(leg.trainNumber || '').trim() || String(leg.line || leg.name || '').trim();
  return journey.history?.[`${String(leg.category || '').trim()} ${nummer}`] || null;
}

/** Welcher Zeitraum im Reiter "Pünktlichkeit" offen ist - gilt für alle Züge. */
let punctRange = 7;

/**
 * Reiter "Pünktlichkeit": die Woche wie bisher, umschaltbar auf 30 Tage.
 * Der Monat wird erst beim Umschalten geladen (eigene Abfrage, siehe
 * handlePunctuality) - die Suche selbst bringt nur die Woche mit.
 *
 * Ohne Tageswerte bleibt die Näherung aus der Jahresstatistik.
 */
function punctualityInto(body, journey, leg, actions) {
  const h = historyOf(journey, leg);
  const cat = String(leg.category || '').trim();
  const num = String(leg.trainNumber || '').trim();
  const kannMonat = Boolean(actions?.loadPunctuality && cat && num);
  const woche = h ? delayChart(h.days) : null;
  if (!woche && !kannMonat) {
    body.replaceChildren(h ? baselineLine(h) : el('p', 'fahrt__muted', 'Für diesen Zug gibt es noch keine Statistik.'));
    return;
  }
  body.replaceChildren(punctualitySwitch(woche, h ? baselineLine(h) : null, cat, num,
    kannMonat ? actions.loadPunctuality : null));
}

/**
 * Pünktlichkeit mit Umschalter "7 Tage | 30 Tage" - im Reiter
 * "Pünktlichkeit" der Verbindung und im Zug auf der Live-Karte. Die Woche
 * ist schon da ($woche, sonst $ersatz), der Monat wird erst beim Umschalten
 * geladen ($load(cat, num, 30), siehe handlePunctuality). Ohne $load nur die
 * Woche.
 *
 * @returns {HTMLElement|null}
 */
export function punctualitySwitch(woche, ersatz, cat, num, load) {
  if (!load || !cat || !num) return woche || ersatz || null;
  const box = el('div', 'punct');
  const leiste = el('div', 'punct__range');
  leiste.setAttribute('role', 'group');
  leiste.setAttribute('aria-label', 'Zeitraum');
  const inhalt = el('div', 'punct__body');
  const zeige = (n) => {
    punctRange = n;
    for (const b of leiste.children) {
      const an = Number(b.dataset.n) === n;
      b.classList.toggle('is-active', an);
      b.setAttribute('aria-pressed', String(an));
    }
    if (n === 7 && woche) {
      // Sofort die Woche, die schon da ist - und dann die frischen Tage:
      // Bei einer gemerkten Reise oder älteren Suche fehlten sonst die
      // letzten Tage, die unter "30 Tage" längst standen.
      inhalt.replaceChildren(woche);
      load(cat, num, 30).then((res) => {
        if (punctRange !== 7) return;
        const frisch = delayChart(res?.days, new Date(), 7);
        const luecken = (bild) => bild.querySelectorAll('.is-unknown').length;
        if (frisch && luecken(frisch) <= luecken(woche)) inhalt.replaceChildren(frisch);
      }).catch(() => { /* dann bleibt die Woche aus der Suche */ });
      return;
    }
    // Ohne Woche aus der Suche (nur die Näherung aus der Jahresstatistik)
    // kommen auch die 7 Tage aus der Abfrage für den Monat - dieselbe,
    // zwischengespeichert. Vorher standen bei "7 Tage" keine Balken, bei
    // "30 Tage" schon.
    inhalt.replaceChildren(el('p', 'fahrt__muted', `Lade ${n} Tage …`));
    load(cat, num, 30).then((res) => {
      if (punctRange !== n || !inhalt.isConnected) return;
      const bild = delayChart(res?.days, new Date(), n);
      inhalt.replaceChildren(bild || (n === 7 && ersatz)
        || el('p', 'fahrt__muted', `Für die letzten ${n} Tage gibt es keine Werte.`));
    }).catch(() => {
      if (punctRange === n) inhalt.replaceChildren((n === 7 && ersatz) || el('p', 'fahrt__muted', `${n} Tage gerade nicht abrufbar.`));
    });
  };
  for (const n of [7, 30]) {
    const b = el('button', 'punct__btn', `${n} Tage`);
    b.type = 'button';
    b.dataset.n = String(n);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      zeige(n);
    });
    leiste.append(b);
  }
  box.append(leiste, inhalt);
  zeige(punctRange);
  return box;
}

/** Ohne Tageswerte: die Näherung aus Jahresstatistik bzw. eigenen Messungen. */
function baselineLine(h) {
  const num = (v) => (typeof v === 'number' ? v.toFixed(1).replace('.', ',') : '?');
  const p = el('p', 'fahrt__fact');
  p.append(el('span', 'fahrt__label', 'Pünktlich'), el('span', null, `${Math.round((h.rate ?? 0) * 100)} % · Ø +${num(h.avg)} min`));
  p.title = h.source === 'baseline' ? 'Näherung aus der Jahresstatistik des Betreibers.' : 'Aus eigenen Messungen.';
  return p;
}

/**
 * Streckenverlauf einer Verbindung außerhalb der Trefferliste, etwa in der
 * Reisen-Ansicht. Ohne Rangliste fehlt der Komfort je Abschnitt - der ist
 * schnell neu gerechnet.
 */
export function renderJourneyLegs(journey, state, actions) {
  return renderLegs(journey, { comfortPerLeg: comfortOf(journey, state.modelPrefs).perLeg }, state, actions);
}

/**
 * "Umstieg am selben Halt · 8 min Zeit, ca. 2 min Fußweg".
 *
 * Vorher stand hier nur die Gehzeit, die die DB für den Umstieg rechnet -
 * in Garching "2 min" zwischen Bus (an 23:28) und U6 (ab 23:36). Das las
 * sich wie zwei Minuten Umsteigezeit, dabei waren es acht. Jetzt steht die
 * Zeit zwischen den beiden Zügen vorn und die Gehzeit dahinter.
 */
function sameStopText(journey, walk) {
  const legs = journey.legs || [];
  const i = legs.indexOf(walk);
  const vorher = [...legs.slice(0, i)].reverse().find((l) => l.mode === 'train');
  const nachher = legs.slice(i + 1).find((l) => l.mode === 'train');
  const an = Date.parse(vorher?.arrivalReal || vorher?.arrival || '');
  const ab = Date.parse(nachher?.departureReal || nachher?.departure || '');
  const zeit = Number.isFinite(an) && Number.isFinite(ab) ? Math.round((ab - an) / 60000) : null;
  const gehen = (walk.durationMin || 0) >= 1 ? `ca. ${formatDuration(walk.durationMin)} Fußweg` : null;
  if (zeit == null || zeit < 0) return `Umstieg am selben Halt${gehen ? ` · ${gehen}` : ''}`;
  return `Umstieg am selben Halt · ${formatDuration(zeit)} Zeit${gehen ? `, ${gehen}` : ''}`;
}

function renderLegs(journey, entry, state, actions) {
  const wrap = el('div', 'legs');

  for (const leg of journey.legs) {
    // Für den Vergleich "wie viel später komme ich an" in renderFallback.
    leg.journeyArrival = journey.arrival;
    if (leg.mode === 'walk') {
      // Wechselt der Halt, läuft man wirklich ein Stück — das gehört
      // sichtbar gemacht, samt Start und Ziel des Fußwegs.
      // Gemerkte Reisen aus Version 1.3 kennen changesPlace nicht: dann
      // zählt, ob die Halte verschieden heißen.
      const wechselt = leg.changesPlace ?? (leg.from?.name !== leg.to?.name);
      const walksBetween = wechselt && leg.from?.name && leg.to?.name;
      if (!walksBetween && (leg.durationMin || 0) < 1) continue;

      // Gehzeit und Länge - "ca.", wo sie geschätzt sind (Walks.php).
      const text = walksBetween
        ? `Zu Fuß: ${leg.from.name} → ${leg.to.name} · ${walkText(leg) || formatDuration(leg.durationMin)}`
        : sameStopText(journey, leg);

      const row = el('div', 'leg leg--walk');
      if (walksBetween) row.classList.add('leg--walk-between');
      row.append(el('span', 'leg__walk-text', text));
      wrap.append(row);
      continue;
    }

    const type = typeOf(leg);
    const row = el('div', 'leg');
    if (leg.cancelled) {
      row.classList.add('leg--cancelled');
      row.append(el('div', 'leg__cancelled', 'Dieser Zug fällt aus.'));
      // Gleich darunter, was man stattdessen nimmt — übernehmbar.
      const ersatz = renderFallback(journey, leg, actions);
      if (ersatz) row.append(ersatz);
    }

    // DER UMSTIEG VOR DIESEM ZUG - Warnung, Alternativen, Schätzung,
    // Lageplan - in einem eigenen Block vor dem Abschnitt. Stand er darin,
    // lief der farbige Balken des Zuges bis zum Lageplan hoch; er gehört
    // aber erst ab der Abfahrt hin.
    const umstieg = el('div', 'leg leg--transfer');
    // Umsteigezeit vor diesem Zug, wenn sie knapp ist - nach der
    // Pünktlichkeit des Zubringers, wo bekannt, sonst nach Minuten.
    const risiko = missChance(journey, leg);
    if (umstiegKnapp(journey, leg)) {
      umstieg.append(renderTransferWarning(leg, risiko));

      // Bei sehr knappen Umstiegen die Alternativen gleich mitliefern:
      // die Frage ist nicht nur, ob man es schafft, sondern auch, ob man
      // lieber gleich anders fährt. Fällt der Zug ohnehin aus, steht der
      // Ersatz schon oben — nicht zweimal.
      //
      // Bei Taktverkehr entfällt das: dort steht die nächste Fahrt derselben
      // Linie schon in der Warnung, und eine komplett andere Route zum Ziel
      // ist keine sinnvolle Antwort auf eine verpasste U-Bahn.
      const fb = leg.cancelled ? null : renderFallback(journey, leg, actions);
      if (fb) umstieg.append(fb);
    } else if (risiko?.days && risiko.chance < 1 && !typeOf(leg).frequent) {
      umstieg.append(transferOk(risiko));
    }

    // Lageplan des Umsteigebahnhofs — an JEDEM Umstieg, nicht nur an den
    // knappen. Auch bei zwanzig Minuten will man wissen, ob man quer durch
    // den Bahnhof muss; und `transferMin` steht an jedem Abschnitt, vor dem
    // ein anderer Zug lag. Zugeklappt kostet er nichts: geladen wird erst
    // beim Aufklappen.
    if (leg.transferMin != null) {
      const plan = renderTransferPlan(journey, leg, actions);
      if (plan) umstieg.append(plan);
    }

    if (umstieg.childElementCount) wrap.append(umstieg);

    const line1 = el('div', 'leg__line');
    appendLegTime(line1, leg.departure, leg.departureReal, journey.departure);
    line1.append(el('span', 'leg__station', leg.from?.name || '?'));
    if (leg.from?.platform || leg.from?.platformReal) line1.append(platformPill(leg, leg.from));
    row.append(line1);

    // Farbe des Verkehrsmittels: am Liniensymbol und an der Linie links.
    row.dataset.mode = modeOf(leg);
    const info = el('div', 'leg__train');
    info.append(el('span', 'leg__cat', trainLabel(leg)));
    info.append(el('span', 'leg__long', type.long));
    info.append(el('span', 'leg__dur', formatDuration(leg.durationMin)));

    const comfortEntry = entry.comfortPerLeg.find((c) => c.leg === leg);

    // Fahrzeugmodell, wenn bekannt — mit Angabe, woher wir es wissen.
    // Vier Wege dorthin, und sie sind verschieden sicher: nachgesehen,
    // aus früheren Fahrten erinnert, aus der Strecke geschlossen, aus der
    // Gattung geschlossen. Das gehört dazugesagt.
    if (comfortEntry?.model) {
      const m = el('span', 'leg__model', comfortEntry.model.label);
      m.title = modelSource(leg, comfortEntry);
      if (comfortEntry.certainty !== 'series') m.classList.add('leg__model--inferred');
      info.append(m);
    } else if (leg.seriesName || leg.series) {
      info.append(el('span', 'leg__series', leg.seriesName || `Baureihe ${leg.series}`));
    }

    // Auslastung dieses Abschnitts.
    if (leg.occupancy) {
      const v = occLevel(state.travelClass === 1 ? leg.occupancy.first : leg.occupancy.second);
      if (v) {
        const o = el('span', `leg__occ leg__occ--${v}`, OCCUPANCY_LABELS[v]);
        info.append(o);
      }
    }

    // Der Komfort je Zug steht in der Fahrtinfo (trainFacts), der der
    // ganzen Verbindung als Abzeichen oben - in der Zeile mit Gattung und
    // Fahrzeit war er doppelt.

    // Fahrtinfo: Wagenreihung, Zuglauf, Fahrzeug - hinter einem Knopf, damit
    // unter dem Einstieg gleich die Halte folgen (siehe renderTrainInfo).
    const fahrtinfo = renderTrainInfo(journey, leg, comfortEntry, state, actions);
    // Die Angaben zum Zug als ein Block, der in sich umbricht - der Knopf
    // steht daneben fest rechts oben. Vorher rutschte er auf schmalen
    // Bildschirmen mal mit in die Zeile, mal darunter, je nachdem, wie lang
    // die Angaben davor waren ("Bus X660 Bus 8 min Komfort 1").
    const fakten = el('div', 'leg__facts');
    fakten.append(...info.childNodes);
    info.append(fakten, fahrtinfo.button);
    row.append(info, fahrtinfo.panel);

    // Was die Fahrt verhindern kann (Reservierungspflicht, DB-Fahrscheine
    // gelten nicht), steht direkt am Zug und farbig. Die übrige Ausstattung
    // steht in der Fahrtinfo. Das Fahrrad auch: "Fahrrad nur mit
    // Reservierung" betrifft nur, wer eins dabeihat, und stand sonst an
    // fast jedem IC in der Verbindung.
    const amen = (leg.amenities || []).filter((a) => a.important && a.key !== 'bike');
    if (amen.length > 0) {
      const box = el('div', 'leg__amenities');
      for (const a of amen) {
        box.append(el('span', 'leg__amenity' + (a.important ? ' leg__amenity--warn' : ''), a.label));
      }
      row.append(box);
    }

    if (leg.dTicket) {
      row.append(el('div', 'leg__stops-count', leg.dTicket));
    }

    // Warum der Zug spät ist, sagt die DB oft dazu.
    for (const note of leg.remarks || []) {
      row.append(el('div', 'leg__remark', note));
    }

    const halte = renderStops(leg, state);
    if (halte) row.append(halte);

    const line2 = el('div', 'leg__line');
    appendLegTime(line2, leg.arrival, leg.arrivalReal, journey.departure);
    line2.append(el('span', 'leg__station', leg.to?.name || '?'));
    // Ausstiegsseite vor dem Gleis: das Gleis bleibt ganz rechts, in einer
    // Flucht mit dem Gleis am Einstieg.
    const seite = exitSideBadge(leg.to);
    if (seite) line2.append(seite);
    if (leg.to?.platform || leg.to?.platformReal) line2.append(platformPill(leg, leg.to));
    row.append(line2);

    wrap.append(row);
  }

  // Wetter am Ziel, Warnungen an Ziel und Umstiegen.
  const wetter = renderWeather(journey, actions);
  if (wetter) wrap.append(wetter);

  // ERKLÄRUNGEN IM INFO-FENSTER statt als Absatz in jeder Karte: hier nur
  // ein Link, das Fenster zeigt die Zahlen dieser Verbindung obenauf.
  const notizen = [];
  // Preisherleitung transparent machen - vor allem bei Schätzungen wichtig.
  const price = journey.price;
  if (price && price.estimated && price.perCountry) {
    const parts = Object.entries(price.perCountry)
      .map(([c, km]) => `${c.toUpperCase()} ${km} km`)
      .join(' · ');
    const abos = price.appliedAbos?.length
      ? `Angewendete Abos: ${price.appliedAbos.join(', ')}.`
      : 'Ohne Abo.';

    const text = price.basedOnReal
      ? `Echtpreis der DB: ${price.amountBase?.toFixed(2).replace('.', ',')} €. ` +
        `Darauf ist der Abo-Rabatt hochgerechnet, weil die DB nur BahnCards kennt. ` +
        `Grundlage: ${price.distanceKm} km (${parts}). ${abos} ` +
        `Verbindlich ist der Preis im Ticketshop.`
      : `Schätzung auf Basis von ${price.distanceKm} km (${parts}). ${abos} ` +
        `Kein Echtpreis verfügbar — verbindlich ist der Ticketshop.`;

    notizen.push(text);
  }

  // Pünktlichkeitshistorie: eigene Messungen und/oder Betreiber-Baseline.
  // Die Quelle wird immer klar mit angegeben, damit ein Baseline-Wert
  // nicht mit eigenen Messungen verwechselt wird.
  const hist = journey.history;
  if (hist && Object.keys(hist).length > 0) {
    const num = (v) => (typeof v === 'number' ? v.toFixed(1).replace('.', ',') : '?');
    const parts = Object.entries(hist).map(([train, h]) => {
      const percent = Math.round((h.rate ?? 0) * 100);
      const recent = h.samples7d > 0
        ? ` · letzte 7 Tage Ø +${num(h.avg7d)} min (${h.samples7d})`
        : '';
      const own = h.samples > 0 ? ` · ${h.samples} eigene` : '';
      return `${train}: ${percent} % pünktlich, Ø +${num(h.avg)} min${own}${recent}`;
    });

    const sources = new Set(Object.values(hist).map((h) => h.source));
    let label;
    if (sources.size === 1 && sources.has('own')) {
      label = 'Pünktlichkeit aus eigenen Messungen';
    } else if (sources.size === 1 && sources.has('baseline')) {
      label = 'Pünktlichkeit — Näherung aus Betreiber-Jahresstatistik (noch keine eigenen Messungen)';
    } else {
      label = 'Pünktlichkeit — eigene Messungen ergänzt um Betreiber-Statistik';
    }
    notizen.push(label + ' — ' + parts.join(' · '));
  }
  if (notizen.length) {
    const link = el('button', 'info-link', 'ⓘ So ist das gerechnet');
    link.type = 'button';
    link.addEventListener('click', (e) => { e.stopPropagation(); openInfo('preise', notizen); });
    wrap.append(link);
  }

  // Welche Strecken diese Verbindung befährt — die Grundlage der
  // Gruppierung, deshalb gehört sie sichtbar an die Verbindung.
  if (state.mode === 'nerd' && entry.routes?.length > 0) {
    const box = el('div', 'route-hits');
    box.append(el('span', 'route-hits__label', 'Strecken'));
    for (const hit of entry.routes) {
      const tag = el('span', 'route-hits__item', hit.route.label);
      // Geschätzte Strecken sind als solche gekennzeichnet: "ø" steht für
      // Reisegeschwindigkeit inklusive Halten, nicht für die zulässige
      // Höchstgeschwindigkeit der gepflegten Einträge.
      if (hit.route.auto) tag.classList.add('route-hits__item--auto');
      tag.append(el('span', 'route-hits__speed',
        hit.route.auto ? `ø ${hit.route.speed} km/h` : `${hit.route.speed} km/h`));
      tag.title = [
        hit.route.note,
        `Rund ${Math.round(hit.share * 100)} % der Fahrzeit.`,
      ].filter(Boolean).join(' ');
      box.append(tag);
    }
    wrap.append(box);
  }

  return wrap;
}

/** Statusmeldung oben in der Ergebnisliste. */
export function renderNotices(container, notices, priceSource) {
  container.replaceChildren();
  if (!notices || notices.length === 0) {
    if (priceSource !== 'estimate') return;
  }

  if (priceSource === 'estimate') {
    const n = el(
      'div',
      'notice notice--warn',
      'Keine Echtpreise verfügbar — alle Preise sind Schätzungen mit Spanne. ' +
        'Fahrplan, Züge und Umstiege sind davon nicht betroffen.'
    );
    container.append(n);
  }

  for (const text of notices || []) {
    if (!text) continue;
    container.append(el('div', 'notice', text));
  }
}
