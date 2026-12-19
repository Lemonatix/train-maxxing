/**
 * Die Trefferliste: Kopf, Karten, mehr und frühere Verbindungen, Hin und zurück.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { formatDuration, formatTime, formatPrice, convertAmount, displayCurrency, comfortOf } from '../scoring.js';
import { el } from './util.js';
import { renderCard } from './card.js';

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
export function renderPairSummary(hin, zurueck, state) {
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
export function renderMore(ranked, marks, visible, rest, state, onMore) {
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
export function renderEarlier(state, onEarlier) {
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
export function renderTrackedBar(journey, liveCtl) {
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
export function renderGroupHead(group) {
  const head = el('div', 'group-head');
  head.append(el('span', 'group-head__label', group.label));
  head.append(el('span', 'group-head__count',
    group.size === 1 ? '1 Verbindung' : `${group.size} Verbindungen`));
  return head;
}
