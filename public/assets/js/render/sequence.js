/**
 * Wagenreihung und Fahrtrichtung.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { trainLabel } from '../map.js';
import { el } from './util.js';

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
 * Deutschland: Fernverkehr über die DB. Schweiz: alle Züge, über den Train
 * Formation Service. Niederlande: alle Züge der NS (beide brauchen einen
 * Schlüssel auf dem Server). Belgien: iRail. Die Bahnhofsnummer sagt,
 * welches Netz - 80 ist Deutschland, 85 die Schweiz, 84 und 88 die anderen.
 */
const REIHUNG_IN = {
  80: /^(ICE|IC|EC|ECE)$/,
  84: /^(ICE|IC|ICD|EC|ECE|SPR|ST|RE|RS|S|EST|HSL|NJ)$/,
  85: /^(ICE|IC|ICN|EC|ECE|IR|IRE|RE|RB|R|S|SN|PE|TER)$/,
  88: /^(IC|EC|ICE|ICT|L|P|S)$/,
};
export function hatReihung(leg, eva) {
  const gattung = String(leg?.category || '').trim().toUpperCase();
  return /^\d{1,6}$/.test(String(leg?.trainNumber || '')) && Boolean(REIHUNG_IN[String(eva).slice(0, 2)]?.test(gattung));
}

/** Hat dieser Abschnitt eine Wagenreihung, die sich abfragen lässt? */
export function canSequence(leg, actions) {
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
export async function sequenceInto(body, leg, actions) {
  body.replaceChildren(el('p', 'wagen__source', 'Lade Wagenreihung …'));
  const res = await actions.loadSequence({
    eva: String(leg.from.id),
    cat: String(leg.category).trim().toUpperCase(),
    num: String(leg.trainNumber),
    time: leg.departure,
    ...(String(leg.from.id).startsWith('88') && leg.from.lat != null ? { lat: leg.from.lat, lon: leg.from.lon } : {}),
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
  // v2.0: Quelle und Erklärung stehen im Info-Dialog (ⓘ oben), nicht mehr
  // unter jeder Reihung. Die Quelle bleibt als Hinweis beim Darüberfahren.
  const zug = renderSequence(`Ab ${leg.from?.name || ''}`.trim() + ' ·', leg, seq, richtung);
  zug.title = sequenceSource(seq);
  wagen.append(zug);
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
  // Niederlande: der Dienst nennt die Spitze des Zuges.
  if (seq?.front) return seq.front === 'high' ? 'rechts' : 'links';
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
export function sequenceSource(...seqs) {
  const quellen = new Set(seqs.filter(Boolean).map((s) => s.source || 'db'));
  const mitTriebkopf = seqs.filter(Boolean).some((s) => (s.vehicles || []).some((v) => v.loco));
  const quelle = [
    quellen.has('db') ? 'DB (deutscher Fernverkehr)' : null,
    quellen.has('sbb') ? 'SBB (Train Formation Service; Wagen maßstäblich zueinander, nicht zum Bahnsteig)' : null,
    quellen.has('ns') ? 'NS (Niederlande; Wagennummern gibt es dort nicht)' : null,
    quellen.has('irail') ? 'iRail (Belgien; ohne Lage am Bahnsteig)' : null,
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

export function renderSequence(rolle, leg, seq, richtung = null) {
  const box = el('div', 'wagen__zug');
  box.append(el('p', 'wagen__head',
    `${rolle} ${trainLabel(leg)}${seq.platform ? ` · Gleis ${seq.platform}` : ''}`));
  // WELCHES FAHRZEUG (v2.0, wie bahn.expert): Baureihe und je Zugteil die
  // Triebzugnummer samt Taufnamen - "ICE 3 (BR 403) · Tz 331 „Westerland/Sylt“".
  const einheiten = [];
  for (const t of seq.trains || []) {
    // Lokbespannte Züge (Nachtzüge) tragen hier eine interne Kennung mit neun Ziffern.
    if (!/^\d{1,4}$/.test(String(t.unit || '')) || einheiten.some((x) => x.unit === t.unit)) continue;
    einheiten.push(t);
  }
  const zuege = einheiten.map((t) => `Tz ${Number(t.unit)}${t.unitName ? ` „${t.unitName}“` : ''}`);
  const wer = [seq.seriesName, zuege.join(' + ')].filter(Boolean).join(' · ');
  if (wer) {
    const p = el('p', 'wagen__unit', wer);
    p.title = 'Baureihe und Triebzug laut Wagenreihung der DB; Taufnamen aus der Wikipedia.';
    box.append(p);
  }
  if (richtung) {
    // Über der Reihung, über die ganze Breite: wohin der Zug abfährt.
    const sek = [...(seq.sectors || [])].sort((a, b) => a.start - b.start);
    const ziel = richtung === 'rechts' ? sek[sek.length - 1]?.name : sek[0]?.name;
    const pfeil = el('p', `wagen__dir is-${richtung}`,
      richtung === 'rechts' ? `Fahrtrichtung →${ziel ? ` Sektor ${ziel}` : ''}` : `← Fahrtrichtung${ziel ? ` Sektor ${ziel}` : ''}`);
    box.append(pfeil);
  }

  // MASSSTAB: der Zug füllt die Breite (v2.0). Vorher war der ganze
  // Bahnsteig die Breite - ein kurzer Zug an einem 400-m-Bahnsteig war ein
  // Strich in der Ecke. Die Sektoren gelten weiter in Metern am Bahnsteig
  // und werden auf das Stück zugeschnitten, an dem der Zug steht.
  const vonM = Math.min(...seq.vehicles.map((v) => v.start));
  const bisM = Math.max(...seq.vehicles.map((v) => v.end));
  const rand = Math.max(1, (bisM - vonM) * 0.015);
  const lo = vonM - rand;
  const hi = bisM + rand;
  const pos = (m) => Math.max(0, Math.min(100, ((m - lo) / (hi - lo)) * 100));
  const pct = (m) => `${pos(m).toFixed(2)}%`;
  const breite = (a, b) => `${(pos(b) - pos(a)).toFixed(2)}%`;
  const bar = el('div', 'wagen__bar');
  for (const s of seq.sectors || []) {
    // Sektoren ganz neben dem Zug fallen weg, angeschnittene bleiben.
    if (pos(s.end) - pos(s.start) < 2) continue;
    const d = el('span', 'wagen__sector', s.name);
    d.style.left = pct(s.start);
    d.style.width = breite(s.start, s.end);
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
    else if (v.bike) cls.push('is-bike');
    if (v.closed) cls.push('is-closed');

    // Ein Zug aus einem einzigen Fahrzeug ist an beiden Enden Ende.
    if (v.start === ersterMeter) cls.push(v.loco ? 'is-nose-l' : 'is-end-l');
    if (v.end === letzterMeter) cls.push(v.loco ? 'is-nose-r' : 'is-end-r');

    // Die Wagennummer steht unter dem Wagen (v2.0), nicht darin - im Wagen
    // ist Platz für Bistro- und Fahrradzeichen.
    const c = el('span', cls.join(' '), '');
    if (!v.loco && v.n) c.dataset.n = v.n;
    c.style.left = pct(v.start);
    c.style.width = breite(v.start, v.end);
    c.title = v.loco ? 'Triebkopf / Lok'
      : [v.n ? `Wagen ${v.n}` : 'Wagen', v.classUnknown ? null : v.first && v.second ? '1./2. Klasse' : v.first ? '1. Klasse' : '2. Klasse',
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
      if (r) return `${t.destination} Sektor ${r}`;
      // Niederlande ohne Bahnsteigbuchstaben: die Zugteile stehen von vorn nach hinten.
      const ort = seq.front ? (gi === 0 ? 'vorderer Teil' : gi === seq.trains.length - 1 ? 'hinterer Teil' : 'mittlerer Teil') : null;
      return ort && t.destination ? `${ort} nach ${t.destination}` : null;
    }).filter(Boolean);
    box.append(el('p', 'wagen__split', `Zug wird geteilt — ${je.join(', ')}. Im richtigen Teil einsteigen.`));
  }
  if (teile.length) box.append(el('p', 'wagen__note', teile.join(' · ')));
  return box;
}
