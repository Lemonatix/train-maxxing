/**
 * Störungen im Stadtverkehr: die zweite Ansicht im Reiter Abfahrten.
 *
 * Angefangen hat das als Kasten "Störungen München" unter den Verbindungen
 * (daher der Dateiname). Jetzt für jede Stadt, deren Verkehrsverbund seine
 * Meldungen offen anbietet - welche das sind, sagt der Server, siehe
 * api/lib/Providers/CityAlerts.php.
 *
 * NACH VERKEHRSMITTEL, NICHT DIE ERSTEN SECHS. Ein Verbund meldet an einem
 * gewöhnlichen Tag bis zu zweihundert Einträge, und die meisten betreffen
 * Regionalbusse im Umland. "U1/U2 reduzierte Taktung" verschwand hinter
 * einer verlegten Haltestelle in Geretsried. Jetzt kommt zuerst, was die
 * meisten betrifft (U-Bahn, S-Bahn, Tram, Regionalzug), und die Busse
 * liegen hinter einem eigenen Filter. Ein Tipp zeigt den ganzen Text.
 *
 * DIE STADT FOLGT DEM BAHNHOF der Abfahrtstafel: Wer "Stuttgart Hbf"
 * gewählt hat, sieht Stuttgart. Eine von Hand gewählte Stadt bleibt, bis
 * ein anderer Bahnhof gewählt wird.
 *
 * GELADEN WIRD ERST BEIM ÖFFNEN, danach alle zwei Minuten, solange der
 * Reiter offen ist.
 */

import { api } from './api.js';
import { el } from './render/util.js';

const REFRESH_MS = 120_000;
const STADT_KEY = 'train-maxxing:stoerungen-stadt';
const LAENDER = { de: 'Deutschland', at: 'Österreich', ch: 'Schweiz' };

/**
 * Gruppen in der Reihenfolge ihres Gewichts. `wichtig`: ohne Filter zu sehen.
 */
const GROUPS = [
  { id: 'ubahn', label: 'U-Bahn', types: ['UBAHN'], wichtig: true },
  { id: 'sbahn', label: 'S-Bahn', types: ['SBAHN'], wichtig: true },
  { id: 'tram', label: 'Tram', types: ['TRAM'], wichtig: true },
  { id: 'bahn', label: 'Regionalzug', types: ['BAHN'], wichtig: true },
  { id: 'bus', label: 'Stadtbus', types: ['BUS'], wichtig: false },
  { id: 'regio', label: 'Regionalbus', types: ['REGIONAL_BUS'], wichtig: false },
  { id: 'faehre', label: 'Fähre', types: ['FAEHRE'], wichtig: false },
  { id: 'allgemein', label: 'Allgemein', types: [], wichtig: false },
];

/**
 * Baut die Ansicht in `mount`.
 *
 * @param {HTMLElement} mount
 * @returns {{zeige: (bahnhof?: string) => void, verberge: () => void}}
 */
export function initStoerungen(mount) {
  let staedte = [];
  let stadt = 'muenchen';
  /** Der Bahnhof der Tafel jetzt, und der, nach dem zuletzt gewählt wurde. */
  let bahnhof = '';
  let gefolgt = '';
  try {
    const v = JSON.parse(localStorage.getItem(STADT_KEY) || 'null');
    stadt = v?.stadt || stadt;
    gefolgt = v?.bahnhof || '';
  } catch { /* privat */ }
  const merke = () => {
    try { localStorage.setItem(STADT_KEY, JSON.stringify({ stadt, bahnhof: gefolgt })); } catch { /* privat */ }
  };
  let alle = null;
  /** Die gewählte Gruppe überlebt die Aktualisierung alle zwei Minuten. */
  let gruppe = null;
  let controller = null;
  let timer = null;

  const wahl = el('select', 'stoer__stadt');
  wahl.setAttribute('aria-label', 'Stadt');
  const feld = el('input', 'works__suche');
  feld.type = 'search';
  feld.placeholder = 'Linie oder Haltestelle suchen';
  feld.setAttribute('aria-label', 'Störungen nach Linie, Haltestelle oder Text durchsuchen');
  feld.autocomplete = 'off';
  const kopf = el('div', 'stoer__kopf');
  kopf.append(wahl, feld);
  const filter = el('div', 'mvg-ticker__filter');
  const stand = el('p', 'works__stand');
  stand.setAttribute('role', 'status');
  const liste = el('ul', 'mvg-ticker__list');
  const quelle = el('p', 'works__note');
  mount.replaceChildren(kopf, filter, stand, liste, quelle);

  const staedteFuellen = (neu) => {
    if (!neu?.length || staedte.length) return;
    staedte = neu;
    const laender = [...new Set(staedte.map((s) => s.land))];
    wahl.replaceChildren(...laender.map((land) => {
      const g = document.createElement('optgroup');
      g.label = LAENDER[land] || land;
      g.append(...staedte.filter((s) => s.land === land).map((s) => new Option(s.name, s.id)));
      return g;
    }));
    if (!staedte.some((s) => s.id === stadt)) stadt = staedte[0].id;
    wahl.value = stadt;
  };

  /** Alte Meldungen weg, bevor die der neuen Stadt da sind. */
  const leere = () => {
    alle = null;
    gruppe = null;
    feld.value = '';
    filter.replaceChildren();
    liste.replaceChildren();
  };

  /** Steht ein anderer Bahnhof auf der Tafel? Dann dessen Stadt. @returns {boolean} ob sie wechselt */
  const folgeBahnhof = () => {
    if (!staedte.length || !bahnhof || bahnhof === gefolgt) return false;
    gefolgt = bahnhof;
    const neu = stadtVon(bahnhof, staedte);
    const wechselt = Boolean(neu) && neu !== stadt;
    if (wechselt) {
      stadt = neu;
      wahl.value = neu;
      leere();
    }
    merke();
    return wechselt;
  };

  const zeichne = () => {
    if (!alle) return;
    const gueltig = relevantMessages(alle);
    const frage = feld.value.trim();
    const treffer = sucheStoerungen(gueltig, frage);
    const proGruppe = new Map(GROUPS.map((g) => [g.id, []]));
    for (const m of treffer) proGruppe.get(groupOf(m)).push(m);
    const wichtige = GROUPS.filter((g) => g.wichtig).flatMap((g) => proGruppe.get(g.id));

    // Filter: "Bahn & Tram" (Voreinstellung) und je Gruppe dahinter ein Knopf.
    const knoepfe = [{ id: null, label: 'Bahn & Tram', n: wichtige.length }]
      .concat(GROUPS.filter((g) => !g.wichtig).map((g) => ({ id: g.id, label: g.label, n: proGruppe.get(g.id).length })))
      .filter((k) => k.n > 0 || k.id === null);
    // Wer sucht, sieht alles, was passt - "Linie 55" ist meist ein Bus.
    filter.hidden = frage !== '' || gueltig.length === 0;
    const an = knoepfe.some((k) => k.id === gruppe) ? gruppe : null;
    filter.replaceChildren(...knoepfe.map((k) => {
      const b = el('button', 'mvg-ticker__chip' + (k.id === an ? ' is-on' : ''), `${k.label} ${k.n}`);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(k.id === an));
      b.addEventListener('click', () => { gruppe = k.id; zeichne(); });
      return b;
    }));

    const zeigen = frage ? treffer : an ? proGruppe.get(an) : wichtige;
    liste.replaceChildren(...zeigen.map(renderItem));
    if (frage) stand.textContent = treffer.length ? `${treffer.length} von ${gueltig.length} Meldungen` : `Keine Meldung zu „${frage}“.`;
    else if (!gueltig.length) stand.textContent = 'Gerade ist nichts gemeldet.';
    else stand.textContent = zeigen.length ? '' : 'Bei U-Bahn, S-Bahn, Tram und Regionalzug ist gerade nichts gemeldet.';
    stand.hidden = stand.textContent === '';
  };

  const lade = async () => {
    controller?.abort();
    const lauf = controller = new AbortController();
    if (!alle) {
      stand.hidden = false;
      stand.textContent = 'Störungen werden geladen …';
    }
    try {
      const data = await api.disruptions(stadt, { signal: lauf.signal });
      staedteFuellen(data.cities);
      // Beim ersten Mal kommt die Liste der Städte erst mit der Antwort.
      if (folgeBahnhof()) { lade(); return; }
      const hier = staedte.find((s) => s.id === stadt);
      quelle.textContent = `Quelle: ${hier?.quelle || 'MVG und MVV'}. Nicht dabei sind Städte ohne frei zugängliche Meldungen, darunter Berlin, Hamburg, Köln und Frankfurt.`;
      // "Nichts gemeldet" darf nur dastehen, wenn die Quelle geantwortet hat.
      if (data.error && !(data.disruptions || []).length) throw new Error(data.error);
      alle = data.disruptions || [];
      zeichne();
    } catch (err) {
      if (err.name === 'AbortError' || lauf.signal.aborted || alle) return;
      const nochmal = el('button', 'works__nochmal', 'Noch einmal versuchen');
      nochmal.type = 'button';
      nochmal.addEventListener('click', lade);
      stand.hidden = false;
      stand.replaceChildren('Die Störungen sind gerade nicht erreichbar. ', nochmal);
    }
  };

  wahl.addEventListener('change', () => {
    stadt = wahl.value;
    merke();
    leere();
    lade();
  });
  feld.addEventListener('input', zeichne);

  return {
    zeige(name = '') {
      mount.hidden = false;
      bahnhof = name || '';
      folgeBahnhof();
      lade();
      clearInterval(timer);
      timer = setInterval(() => { if (document.visibilityState === 'visible') lade(); }, REFRESH_MS);
    },
    verberge() {
      mount.hidden = true;
      clearInterval(timer);
      controller?.abort();
    },
  };
}

const glatt = (s) => String(s || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/**
 * Zu welcher Stadt gehört ein Bahnhof? "Freiburg(Breisgau) Hbf" zu Freiburg,
 * "Heidelberg Hbf" zu "Mannheim und Heidelberg". Der Name muss damit anfangen
 * und dort enden: "Ulmen" ist nicht Ulm, "Linz(Rhein)" nicht Linz.
 *
 * @returns {?string} Kennung der Stadt, oder null
 */
export function stadtVon(name, staedte) {
  const n = glatt(name);
  if (/^(linz\s*\(?rhein|freiburg\s*\(?elbe|essen\s*\(?oldenburg)/.test(n)) return null;
  const passt = (ort) => n.startsWith(ort) && !/^[a-z-]/.test(n.slice(ort.length));
  return staedte.find((s) => glatt(s.name).split(' und ').some(passt))?.id ?? null;
}

/**
 * Alle Wörter müssen vorkommen. Was wie eine Linie aussieht ("55", "U6"),
 * muss eine Linie der Meldung sein oder als eigenes Wort im Text stehen -
 * sonst findet "5" jedes Datum.
 */
export function sucheStoerungen(meldungen, frage) {
  const worte = glatt(frage).split(/\s+/).filter((w) => w && !['linie', 'bus', 'tram'].includes(w));
  if (!worte.length) return meldungen;
  return meldungen.filter((m) => {
    const linien = (m.lines || []).map((l) => glatt(l.label).replace(/\s+/g, ''));
    const text = glatt(`${m.title} ${m.description}`);
    return worte.every((w) => (/^[a-z]{0,3}\d+[a-z]?$/.test(w) ? linien.includes(w) : text.includes(w) || linien.includes(w)));
  });
}

/**
 * In welche Gruppe gehört eine Meldung? In die gewichtigste ihrer Linien:
 * Bauarbeiten, die S2 und drei Busse betreffen, sind eine S-Bahn-Meldung.
 */
export function groupOf(m) {
  if (!(m?.lines || []).length) return 'allgemein';
  const typen = new Set(m.lines.map((l) => l.transportType));
  return GROUPS.find((g) => g.types.some((t) => typen.has(t)))?.id ?? 'regio';
}

/**
 * Die gerade gültigen Meldungen, ohne Doppelte, nach Gewicht sortiert.
 * Doppelt heißt: derselbe Titel - die MVG meldet manche Sperrung je Linie
 * einzeln, mit identischem Text.
 */
export function relevantMessages(all, now = Date.now()) {
  const gesehen = new Set();
  const rang = (m) => GROUPS.findIndex((g) => g.id === groupOf(m));
  return (all || [])
    .filter((m) => isActiveNow(m, now))
    .filter((m) => {
      const k = (m.title || m.description || '').trim().toLowerCase();
      if (gesehen.has(k)) return false;
      gesehen.add(k);
      return true;
    })
    .sort((a, b) => rang(a) - rang(b));
}

/**
 * Eine Meldung: Kopfzeile mit Linien und Titel, aufklappbar zum ganzen Text.
 * Reine Textinhalte - Titel und Beschreibungen kommen von fremden Diensten.
 */
function renderItem(m) {
  const li = el('li', 'mvg-ticker__item');
  const box = el('details', 'mvg-ticker__entry');
  const kopf = el('summary', 'mvg-ticker__head');
  const inhalt = el('span', 'mvg-ticker__inhalt');

  const lines = uniqueLineLabels(m.lines);
  if (lines.length) {
    const badges = el('span', 'mvg-ticker__lines');
    // Bei vielen Buslinien nur die ersten - der Rest steht im Text.
    for (const l of lines.slice(0, 6)) {
      const b = el('span', 'mvg-ticker__line', l.label);
      b.dataset.transport = l.transportType || '';
      badges.append(b);
    }
    if (lines.length > 6) badges.append(el('span', 'mvg-ticker__line mvg-ticker__line--more', `+${lines.length - 6}`));
    inhalt.append(badges);
  }

  // Angekündigt, noch nicht in Kraft: mit Datum davor, sonst liest sich
  // "Zugausfälle zwischen Pasing und Ostbahnhof" wie eine Störung jetzt.
  const kommt = upcomingFrom(m);
  if (kommt) inhalt.append(el('span', 'mvg-ticker__when', `ab ${kommt}`));
  inhalt.append(el('span', 'mvg-ticker__title', m.title || m.description || '(ohne Titel)'));
  kopf.append(inhalt);
  box.append(kopf);

  const text = (m.description || '').trim();
  const hatText = text !== '' && text !== (m.title || '').trim();
  if (hatText) box.append(el('p', 'mvg-ticker__text', text));
  if (/^https?:\/\//.test(m.url || '')) {
    const a = el('a', 'mvg-ticker__link', 'Mehr beim Verkehrsbetrieb');
    a.href = m.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    box.append(a);
  } else if (!hatText) {
    // Nichts zum Aufklappen: kein Haken, und ein Tipp tut nichts.
    box.classList.add('is-short');
    kopf.addEventListener('click', (e) => e.preventDefault());
  }
  li.append(box);
  return li;
}

/**
 * Beginn des nächsten Zeitraums, wenn die Meldung gerade noch nicht gilt -
 * als "12.10. 21:20". Sonst null.
 */
export function upcomingFrom(m, now = Date.now()) {
  const zeiten = (m?.incidents || []).map((z) => ({
    von: z.from ? Date.parse(z.from) : -Infinity,
    bis: z.to ? Date.parse(z.to) : Infinity,
  }));
  if (zeiten.length === 0 || zeiten.some((z) => z.von <= now && now <= z.bis)) return null;
  const naechster = zeiten.filter((z) => z.von > now).sort((a, b) => a.von - b.von)[0];
  if (!naechster) return null;
  // Münchner Zeit, egal wo das Gerät steht.
  const teil = Object.fromEntries(new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(naechster.von)).map((p) => [p.type, p.value]));
  return `${teil.day}.${teil.month}. ${teil.hour}:${teil.minute}`;
}

/**
 * Gilt die Meldung irgendwann zwischen t0 und t1 (Millisekunden)?
 * Ohne Zeiträume zählt das Veröffentlichungsfenster.
 */
export function affectsWindow(m, t0, t1) {
  const zeiten = (m?.incidents || []).length
    ? m.incidents
    : [{ from: m?.validFrom, to: m?.validTo }];
  return zeiten.some((z) => {
    const von = z.from ? Date.parse(z.from) : -Infinity;
    const bis = z.to ? Date.parse(z.to) : Infinity;
    return von <= t1 && bis >= t0;
  });
}

/**
 * Gilt die Meldung jetzt? Nach ihren Zeitfenstern, wo sie welche hat - eine
 * Sperrung "nur nachts" steht tagsüber nicht als Störung da. Ohne Fenster
 * zählt der Veröffentlichungszeitraum. Angekündigtes für die nächsten zwei
 * Tage bleibt drin, mit "ab …" davor.
 */
function isActiveNow(m, now = Date.now()) {
  const from = m.validFrom ? Date.parse(m.validFrom) : 0;
  const to   = m.validTo   ? Date.parse(m.validTo)   : Number.POSITIVE_INFINITY;
  if (!(from <= now && to >= now)) return false;
  if (!(m.incidents || []).length) return true;
  return affectsWindow(m, now, now + 2 * 86_400_000);
}

/** Jede Linie einmal, die gewichtigen zuerst: hinter "+23" darf keine Tram verschwinden. */
function uniqueLineLabels(lines) {
  const seen = new Set();
  const out = [];
  for (const l of lines || []) {
    if (!l || !l.label || seen.has(l.label)) continue;
    seen.add(l.label);
    out.push(l);
  }
  const rang = (l) => { const i = GROUPS.findIndex((g) => g.types.includes(l.transportType)); return i < 0 ? GROUPS.length : i; };
  return out.sort((a, b) => rang(a) - rang(b));
}
