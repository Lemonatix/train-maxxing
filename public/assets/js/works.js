/**
 * Baustellen: der zweite Reiter der Live-Karte - Karte, Suche und Liste.
 *
 * Beantwortet zwei Fragen, die der Störungsticker nicht beantwortet: **wo**
 * wird gebaut und **wie lange noch**. Jede Meldung nennt einen Abschnitt
 * (von Bahnhof A bis Bahnhof B) und einen Zeitraum.
 *
 * EIGENE KARTE, nicht die mit den Zügen. Baustellen und Züge beantworten
 * verschiedene Fragen und stehen sich gegenseitig im Weg: hundert Abschnitte
 * unter hundert Punkten, und der Ausschnitt kann nicht beiden gerecht werden.
 *
 * GELADEN WIRD ERST, WENN JEMAND "BAUSTELLEN" ANTIPPT. Die Abfrage ist die
 * langsamste der ganzen App (das Verzeichnis der DB InfraGO umfasst mehrere
 * Megabyte, kalt gemessen 28 Sekunden).
 *
 * DREI QUELLEN: DB InfraGO hinter strecken.info für Deutschland, der HAFAS
 * Information Manager der ÖBB für Österreich, SIRI-SX für die Schweiz.
 */

import { api } from './api.js';
import { RouteMap } from './map.js';
import { el } from './render/util.js';

const REFRESH_MS = 3_600_000;
const LAENDER = { de: 'Deutschland', at: 'Österreich', ch: 'Schweiz' };

/**
 * Baut die Ansicht in `mount`.
 *
 * @param {HTMLElement} mount
 * @returns {{zeige: () => void, verberge: () => void}}
 */
export function initWorks(mount) {
  let map = null;
  let alle = [];
  let geladen = 0;
  let laedt = false;
  let gebaut = false;

  const flaeche = el('div', 'map works__map');
  const seite = el('div', 'works__seite');
  const feld = el('input', 'works__suche');
  feld.type = 'search';
  feld.placeholder = 'Baustelle suchen: Ort, Strecke oder Linie';
  feld.setAttribute('aria-label', 'Baustelle nach Ort, Streckennummer oder Linie suchen');
  feld.autocomplete = 'off';
  const stand = el('p', 'works__stand');
  stand.setAttribute('role', 'status');
  const liste = el('div', 'works__liste');
  const quelle = el('p', 'works__note', 'Totalsperrungen: in Deutschland und Österreich ab einer Woche Dauer, in der Schweiz '
    + 'alle geplanten Unterbrüche. Quellen: DB InfraGO (strecken.info), ÖBB und opentransportdata.swiss.');
  seite.append(feld, stand, liste, quelle);

  const zeichne = () => {
    const treffer = sucheWorks(alle, feld.value);
    const gesucht = feld.value.trim() !== '';
    liste.replaceChildren(...nachLand(treffer).map(([land, bau], i) => landGruppe(land, bau, gesucht || (i === 0 && breit()), zeigeAufKarte)));
    if (alle.length) {
      stand.textContent = gesucht
        ? (treffer.length ? `${treffer.length} von ${alle.length} Baustellen` : `Keine Baustelle zu „${feld.value.trim()}“ gemeldet.`)
        : `${alle.length} Baustellen, ${alle.filter((w) => !beginntErst(w)).length} davon laufen gerade`;
    }
    return treffer;
  };

  const zeigeAufKarte = (w, opts) => map?.focusWork(w, opts);

  async function lade() {
    if (laedt || (geladen && Date.now() - geladen < REFRESH_MS)) return;
    laedt = true;
    if (!alle.length) stand.textContent = 'Baustellen werden geladen … Das kann beim ersten Mal eine halbe Minute dauern.';
    try {
      const data = await api.works();
      alle = data.works || [];
      geladen = Date.now();
      if (!alle.length) stand.textContent = 'Zurzeit sind keine größeren Baustellen gemeldet.';
      map?.setWorks(zeichne());
    } catch {
      if (!alle.length) {
        const nochmal = el('button', 'works__nochmal', 'Noch einmal versuchen');
        nochmal.type = 'button';
        nochmal.addEventListener('click', lade);
        stand.replaceChildren('Die Baustellen sind gerade nicht erreichbar. ', nochmal);
      }
    } finally {
      laedt = false;
    }
  }

  let timer = null;
  feld.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const treffer = zeichne();
      // Ohne Treffer bleibt die Karte, wie sie war.
      if (!map || !treffer.length) return;
      map.hideRoutePopup();
      map.setWorks(treffer);
      map.fit();
      map.render();
    }, 220);
  });

  return {
    zeige() {
      mount.hidden = false;
      if (!gebaut) {
        gebaut = true;
        mount.replaceChildren(flaeche, seite);
        // Erst jetzt: eine Karte lädt Kacheln, und die braucht nur, wer hierher kommt.
        map = new RouteMap(flaeche, { mode: 'works' });
        map.build();
        map.toggleWorks(true);
        map.fit();
        map.render();
        // Die Karte rechnet in Pixeln: nach dem Drehen oder Ziehen am Fenster neu zeichnen.
        if (window.ResizeObserver) new ResizeObserver(() => { if (!mount.hidden) requestAnimationFrame(() => map.render()); }).observe(flaeche);
      }
      map.setActive(true);
      lade();
    },
    verberge() {
      mount.hidden = true;
      map?.setActive(false);
    },
  };
}

/** Karte und Liste nebeneinander? Dann darf das erste Land offen sein. */
const breit = () => window.matchMedia?.('(min-width: 900px)').matches ?? true;

/** Hat noch nicht angefangen (die Schweiz meldet Wochen im Voraus). */
export function beginntErst(w, now = Date.now()) {
  const t = Date.parse(w?.start || '');
  return Number.isFinite(t) && t > now;
}

const glatt = (s) => String(s || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Alle Wörter müssen vorkommen - in Ort, Thema, Text, Streckennummer oder Land. */
export function sucheWorks(works, frage) {
  const worte = glatt(frage).split(/\s+/).filter(Boolean);
  if (!worte.length) return works;
  return works.filter((w) => {
    const heu = glatt([w.from?.name, w.to?.name, w.title, w.text, ...(w.lines || []), LAENDER[w.country]].join(' '));
    // "S20" findet auch "S 20".
    const eng = heu.replace(/\s+/g, '');
    return worte.every((x) => heu.includes(x) || (/\d/.test(x) && eng.includes(x)));
  });
}

/** Reihenfolge der Länder wie sie kommen - der Server sortiert Deutschland nach vorn. */
function nachLand(works) {
  const m = new Map();
  for (const w of works) {
    const land = String(w.country || '').toLowerCase() || 'xx';
    if (!m.has(land)) m.set(land, []);
    m.get(land).push(w);
  }
  return [...m];
}

/** Ein Land als aufklappbarer Block mit ALLEN seinen Baustellen. */
function landGruppe(land, bau, offen, zeige) {
  const box = el('details', 'works__land');
  box.open = offen;
  const sum = el('summary');
  sum.append(el('span', null, LAENDER[land] || 'Übrige'), el('span', 'works__zahl', String(bau.length)));
  const ul = el('ul', 'works__zeilen');
  ul.append(...bau.map((w) => zeile(w, zeige)));
  box.append(sum, ul);
  return box;
}

/**
 * Eine Baustelle: zugeklappt Abschnitt, Thema und wie lange noch.
 * Aufgeklappt der Meldungstext - und die Karte springt auf den Abschnitt.
 */
function zeile(w, zeige) {
  const li = el('li');
  const box = el('details', 'works__bau' + (beginntErst(w) ? ' is-geplant' : ''));
  const sum = el('summary');
  const wo = el('span', 'works__wo');
  wo.append(el('b', null, `${ortsname(w.from?.name)} – ${ortsname(w.to?.name)}`), el('span', null, thema(w.title)));
  sum.append(wo, el('span', 'works__dauer', dauer(w)));
  const body = el('div', 'works__body');
  body.append(el('p', null, w.text || w.title || 'Bauarbeiten auf diesem Abschnitt.'),
    el('p', 'works__meta', zeitraum(w.start, w.end) + (w.lines?.length ? ` · Strecke ${w.lines.slice(0, 4).join(', ')}` : '')));
  // Am Handy liegt die Karte über der Liste: hinscrollen nur auf Wunsch.
  const hin = el('button', 'works__hin', 'Auf der Karte zeigen');
  hin.type = 'button';
  hin.addEventListener('click', () => zeige(w, { scroll: true }));
  body.append(hin);
  box.append(sum, body);
  box.addEventListener('toggle', () => { if (box.open) zeige(w); });
  li.append(box);
  return li;
}

const tag = (iso, mitJahr = true) => {
  const t = Date.parse(iso || '');
  return Number.isFinite(t)
    ? new Date(t).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', ...(mitJahr ? { year: 'numeric' } : {}) })
    : null;
};

/** "5. Sep. 2026 bis 30. Nov. 2026", so weit die Daten reichen. */
function zeitraum(start, end) {
  const a = tag(start);
  const b = tag(end);
  if (a && b) return a === b ? `am ${a}` : `${a} bis ${b}`;
  if (b) return `bis ${b}`;
  if (a) return `seit ${a}`;
  return 'Zeitraum unbekannt';
}

/** Rechts in der Zeile: wann es losgeht, sonst wie lange es noch dauert. */
export function dauer(w, now = Date.now()) {
  if (beginntErst(w, now)) return `ab ${tag(w.start, false)}`;
  const t = Date.parse(w.end || '');
  if (!Number.isFinite(t)) return 'ohne Enddatum';
  const days = Math.round((t - now) / 86400000);
  if (days <= 0) return 'endet heute';
  if (days === 1) return 'noch 1 Tag';
  if (days < 60) return `noch ${days} Tage`;
  return `bis ${new Date(t).toLocaleDateString('de-DE', { month: 'short', year: 'numeric' })}`;
}

/**
 * Aus dem Meldungskopf das Thema. Die ÖBB hängt die Auswirkung je Zug an
 * ("Bauarbeiten - Schienenersatzverkehr/geänderte Fahrzeiten"), die Schweiz
 * wiederholt den Abschnitt, der schon darüber steht.
 */
export function thema(title) {
  return String(title || '').split('/')[0].replace(/ zwischen .*?(?= in Fahrtrichtung |$)/, '').trim();
}

/** "Wien Hbf (Bahnsteige 3-12)" -> "Wien Hbf"; die DB füllt Namen mit Leerzeichen auf. */
export function ortsname(name) {
  return String(name || '?').replace(/\s+/g, ' ')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s+(Bahnhof|Bahnhst|Haltestelle)$/i, '');
}
