/**
 * Die Abschnitte einer Verbindung und Hinweise.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { typeOf } from '../data/trains.js';
import { openInfo } from '../info.js';
import { trainLabel, walkText } from '../map.js';
import { formatDuration, comfortOf } from '../scoring.js';
import { feederOf, missChance, umstiegKnapp } from '../prefetch.js';
import { ladeUmstiegstage, wartetAufTage } from '../umstiegstage.js';
import { OCCUPANCY_LABELS, el, occLevel } from './util.js';
import { exitSideBadge, platformPill } from './platform.js';
import { renderWeather } from './weather.js';
import { renderFallback, renderTransferPlan, renderTransferWarning, transferOk } from './transfers.js';
import { modeOf } from './walk.js';
import { appendLegTime, renderStops } from './stops.js';
import { modelSource, renderTrainInfo } from './trainInfo.js';
import { renderSimulator } from '../extras/simulator.js';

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
export function sameStopText(journey, walk) {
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

/**
 * Die Einschätzung vor einem Umstieg: Warnung, ruhige Zeile oder nichts.
 *
 * @param {boolean} laedt die Umstiegstage kommen noch - dann keine Zahl,
 *   die einen Moment später eine andere ist
 */
function umstiegKasten(journey, leg, mitSim, laedt = false) {
  const risiko = missChance(journey, leg);
  if (laedt && leg.transferMin != null) {
    const box = el('div', 'leg__transfer leg__transfer--maybe');
    box.append(el('span', 'leg__transfer-gap', `${leg.transferMinLive ?? leg.transferMin} min zum Umsteigen`),
      el('span', 'leg__transfer-next', 'Die letzten 14 Tage werden geladen …'));
    return box;
  }
  if (umstiegKnapp(journey, leg)) return renderTransferWarning(leg, risiko, mitSim);
  return risiko?.days && risiko.chance < 1 && !typeOf(leg).frequent ? transferOk(risiko, leg) : null;
}

export function renderLegs(journey, entry, state, actions) {
  const wrap = el('div', 'legs');
  /** Was sich ändert, sobald die Umstiegstage da sind. */
  const nachziehen = [];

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
      const textEl = el('span', 'leg__walk-text', text);
      // Für den Lageplan, der die Meter nachträgt (renderTransferPlan).
      Object.defineProperty(leg, '_walkTextEl', { value: textEl, configurable: true, writable: true, enumerable: false });
      row.append(textEl);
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
    // Verpasst laut Echtzeit oder dichter Takt: da ändern die Tage nichts.
    const warte = !typeOf(leg).frequent && missChance(journey, leg)?.rate != null
      && wartetAufTage(journey, feederOf(journey, leg));
    // "Was, wenn … später kommt?" trägt die nächsten Verbindungen. Wo es
    // den Regler nicht gibt (Anschluss laut Echtzeit schon weg), stehen sie
    // wie früher direkt unter der Warnung.
    const sim = leg.transferMin != null ? renderSimulator(journey, leg, actions) : null;
    const kasten = umstiegKasten(journey, leg, Boolean(sim), warte);
    if (kasten) umstieg.append(kasten);
    if (kasten && warte) nachziehen.push(() => kasten.replaceWith(...[umstiegKasten(journey, leg, Boolean(sim))].filter(Boolean)));
    if (umstiegKnapp(journey, leg)) {

      // Bei sehr knappen Umstiegen die Alternativen gleich mitliefern:
      // die Frage ist nicht nur, ob man es schafft, sondern auch, ob man
      // lieber gleich anders fährt. Fällt der Zug ohnehin aus, steht der
      // Ersatz schon oben — nicht zweimal.
      //
      // Bei Taktverkehr entfällt das: dort steht die nächste Fahrt derselben
      // Linie schon in der Warnung, und eine komplett andere Route zum Ziel
      // ist keine sinnvolle Antwort auf eine verpasste U-Bahn.
      const fb = leg.cancelled || sim ? null : renderFallback(journey, leg, actions);
      if (fb) umstieg.append(fb);
    }

    // Lageplan des Umsteigebahnhofs — an JEDEM Umstieg, nicht nur an den
    // knappen. Auch bei zwanzig Minuten will man wissen, ob man quer durch
    // den Bahnhof muss; und `transferMin` steht an jedem Abschnitt, vor dem
    // ein anderer Zug lag. Zugeklappt kostet er nichts: geladen wird erst
    // beim Aufklappen.
    if (leg.transferMin != null) {
      const plan = renderTransferPlan(journey, leg, actions);
      if (sim) umstieg.append(sim);
      if (plan) umstieg.append(plan);
    }

    if (umstieg.childElementCount) wrap.append(umstieg);

    const line1 = el('div', 'leg__line');
    // Zeiten in einer eigenen Spalte links der Linie (v2.0)
    const wann1 = el('span', 'leg__when');
    appendLegTime(wann1, leg.departure, leg.departureReal, journey.departure);
    line1.append(wann1);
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
    const wann2 = el('span', 'leg__when');
    appendLegTime(wann2, leg.arrival, leg.arrivalReal, journey.departure);
    line2.append(wann2);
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

  // Erst hier, beim Aufklappen, nicht mit der Suche - siehe umstiegstage.js.
  if (nachziehen.length) ladeUmstiegstage(journey).then(() => { for (const f of nachziehen) f(); });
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
    // „5 von 7 Verbindungen mit Echtpreis der DB“: an jeder Verbindung steht
    // ohnehin, ob ihr Preis echt oder geschätzt ist (v2.0).
    if (/Verbindungen mit Echtpreis/.test(text)) continue;
    container.append(el('div', 'notice', text));
  }
}
