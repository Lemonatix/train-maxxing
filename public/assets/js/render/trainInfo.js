/**
 * Zug-Infos: Fahrzeug, Karte, Zuglauf.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { trainLabel, RouteMap } from '../map.js';
import { formatTime } from '../scoring.js';
import { wantsInbound, inboundFor, inboundText, inboundAt, onwardAt, onwardText, cameAsText } from '../inbound.js';
import { betrifftAbschnitt } from '../live/util.js';
import { el } from './util.js';
import { legWeatherPoints, weatherInto } from './weather.js';
import { canSequence, sequenceInto } from './sequence.js';
import { halteKey, lateBy, stopRow } from './stops.js';
import { accessInto, accessNotes, historyOf, punctualityInto, trainFacts } from './punctuality.js';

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
export const offeneInfo = new Map(); // halteKey -> Reiter
export const laeufe = new Map();     // halteKey -> {at, promise}
export const LAUF_TTL_MS = 60_000;
/** halteKey -> wie weit die Reiterleiste nach rechts geschoben ist. */
const leistenLage = new Map();

/**
 * Den aktiven Reiter ganz ins Bild holen, nur waagrecht. scrollIntoView
 * würde auch die Seite verschieben.
 */
function reiterZeigen(leiste, t) {
  if (!t) return;
  const l = leiste.getBoundingClientRect();
  const r = t.getBoundingClientRect();
  if (r.left < l.left) leiste.scrollLeft -= l.left - r.left + 8;
  else if (r.right > l.right) leiste.scrollLeft += r.right - l.right + 8;
}

export function loadRunCached(leg, actions) {
  const key = halteKey(leg);
  const alt = laeufe.get(key);
  if (alt && Date.now() - alt.at < LAUF_TTL_MS) return alt.promise;
  const promise = actions.loadRun(leg);
  laeufe.set(key, { at: Date.now(), promise });
  promise.catch(() => laeufe.delete(key));
  return promise;
}

/** Woher die Fahrzeugangabe stammt - je Gewissheit ein Satz. */
export function modelSource(leg, comfortEntry) {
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
export function renderTrainInfo(journey, leg, comfortEntry, state, actions) {
  const reiter = [];
  if (canSequence(leg, actions)) reiter.push(['reihung', 'Wagenreihung']);
  // „Zug“ und „Zuglauf“ sind EIN Reiter (v2.0): erst das Fahrzeug und der
  // Zubringer, darunter der ganze Lauf vom Start- bis zum Endbahnhof.
  const mitLauf = Boolean(actions?.loadRun && actions.canRun?.(leg));
  reiter.push(['zug', 'Zug']);
  if (accessNotes(leg).length) reiter.push(['zugang', 'Zugang']);
  if (historyOf(journey, leg)) reiter.push(['puenktlich', 'Pünktlichkeit']);
  if (actions?.loadWeather && legWeatherPoints(leg).length) reiter.push(['wetter', 'Wetter']);
  if (legHasMap(leg)) reiter.push(['karte', 'Karte']);

  const key = halteKey(leg);
  const panel = el('div', 'fahrt');
  const button = el('button', 'leg__info-btn');
  button.type = 'button';
  button.setAttribute('aria-expanded', 'false');

  // DIE LEISTE BLEIBT STEHEN, getauscht wird nur der Inhalt. Vorher baute
  // jeder Tipp sie neu; auf dem Handy sprang sie dabei ganz nach links und
  // der gerade gewählte Reiter (Wetter, Karte) war aus dem Bild.
  const leiste = el('div', 'fahrt__tabs');
  leiste.setAttribute('role', 'tablist');
  const knoepfe = new Map();
  for (const [id, label] of reiter) {
    const t = el('button', 'fahrt__tab', label);
    t.type = 'button';
    t.setAttribute('role', 'tab');
    t.addEventListener('click', (e) => {
      e.stopPropagation();
      offeneInfo.set(key, id);
      zeichne();
    });
    knoepfe.set(id, t);
    leiste.append(t);
  }
  leiste.addEventListener('scroll', () => {
    if (leiste.isConnected) leistenLage.set(key, leiste.scrollLeft);
  }, { passive: true });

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
    for (const [id, t] of knoepfe) {
      t.classList.toggle('is-active', id === aktiv);
      t.setAttribute('aria-selected', String(id === aktiv));
    }
    const body = el('div', 'fahrt__body');
    body.setAttribute('role', 'tabpanel');
    if (leiste.parentNode === panel) {
      // Nicht herausnehmen und wieder einsetzen: auch das setzt sie zurück.
      panel.lastChild.replaceWith(body);
      reiterZeigen(leiste, knoepfe.get(aktiv));
    } else {
      panel.replaceChildren(leiste, body);
      // Die ganze Karte wurde neu gezeichnet: Lage von vorher. Erst im
      // Dokument, vorher hat die Leiste keine Breite.
      queueMicrotask(() => {
        if (!leiste.isConnected) return;
        leiste.scrollLeft = leistenLage.get(key) || 0;
        reiterZeigen(leiste, knoepfe.get(aktiv));
      });
    }
    if (aktiv === 'reihung') sequenceInto(body, leg, actions);
    else if (aktiv === 'puenktlich') punctualityInto(body, journey, leg, actions);
    else if (aktiv === 'wetter') weatherInto(body, leg, actions);
    else if (aktiv === 'karte') legMapInto(body, journey, leg, actions);
    else if (aktiv === 'zugang') body.append(...accessInto(leg));
    else {
      body.append(...trainFacts(journey, leg, comfortEntry, state));
      if (mitLauf) {
        const lauf = el('div', 'fahrt__lauf');
        body.append(lauf);
        runInto(lauf, leg, state, actions);
      }
    }
  };

  button.addEventListener('click', (e) => {
    // Die Karte reagiert sonst auf den Klick und wählt die Verbindung neu.
    e.stopPropagation();
    if (offeneInfo.has(key)) {
      offeneInfo.delete(key);
      leistenLage.delete(key);
    }
    else offeneInfo.set(key, reiter[0][0]);
    zeichne();
  });
  panel.addEventListener('click', (e) => e.stopPropagation());
  zeichne();
  return { button, panel };
}

/** Lässt sich der Abschnitt auf einer Karte zeigen (zwei Orte mit Lage)? */
export function legHasMap(leg) {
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
export function legMapInto(body, journey, leg, actions) {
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
    // Fragt nur, wenn der Verlauf fehlt oder grob ist (search.js).
    if (actions?.loadLines) {
      const neu = await actions.loadLines({ legs: [leg] }).catch(() => false);
      if (neu && box.isConnected) karte.render();
    }
  });
}

/** Reiter "Zuglauf": der ganze Lauf, der eigene Abschnitt hervorgehoben. */
export async function runInto(body, leg, state, actions) {
  body.replaceChildren(el('p', 'fahrt__muted', 'Lade Zuglauf …'));
  let run;
  try {
    run = (await loadRunCached(leg, actions))?.train;
  } catch {
    run = null;
  }
  const stops = run?.stops || [];
  if (stops.length < 2) {
    body.replaceChildren(el('p', 'fahrt__muted', 'Den Zuglauf liefert die Quelle für diesen Zug gerade nicht.'));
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

  out.push(el('p', 'fahrt__head',
    `${trainLabel(leg)} · ${stops[0].name} → ${stops[stops.length - 1].name}`));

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
    // Wie der Zug an seinem Startbahnhof ankam (v2.0, wie bahn.expert):
    // nur, wenn es sich zuordnen lässt - sonst bleibt die Zeile weg.
    const start = stops[0];
    const p = el('p', 'fahrt__inbound fahrt__muted');
    inboundAt(start.id, start.departure, leg.trainNumber, leg.line).then((link) => {
      if (!link) return;
      const z = cameAsText(link, start.name);
      p.textContent = z.text;
      p.title = z.title;
      p.classList.toggle('fahrt__muted', link.confidence !== 'units');
    });
    out.push(p);
  }

  // WENDET AUF: als welcher Zug es am Ziel des Zuges weitergeht.
  const ende = stops[stops.length - 1];
  if (ende?.id && (ende.arrival || ende.arrivalReal)) {
    const p = el('p', 'fahrt__inbound fahrt__onward');
    onwardAt(ende.id, ende.arrival, leg.trainNumber).then((link) => {
      if (!link) return;
      const z = onwardText(link, ende.name);
      p.textContent = z.text;
      p.title = z.title;
      p.classList.toggle('fahrt__muted', link.confidence !== 'units');
    });
    out.push(p);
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

  const meldungen = [...new Set((run.messages || []).filter((m) => betrifftAbschnitt(m, stops, ein, aus)).map((m) => m.text).filter(Boolean))].slice(0, 3);
  for (const m of meldungen) out.push(el('p', 'leg__remark', m));
  body.replaceChildren(...out);
}
