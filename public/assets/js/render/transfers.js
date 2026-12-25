/**
 * Umstiege: Warnung, Rückfallebene, Umsteigeplan.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { typeOf } from '../data/trains.js';
import { trainLabel, walkText } from '../map.js';
import { formatDuration, formatTime } from '../scoring.js';
import { RISK_HIGH } from '../prefetch.js';
import { el } from './util.js';
import { isUBahn } from './platform.js';
import { transferPlanBody, walkMeters, walkMinutes } from './walk.js';
import { lateBy } from './stops.js';

/**
 * "nächste U6", aber "nächster Bus 181": der Bus ist das einzige Maskulinum
 * unter den Taktverkehrsmitteln. Mit Artikel: "die nächste U6", "der
 * nächste Bus 181".
 */
export function naechste(leg, mitArtikel = false) {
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
export function nurTaktGekappt(j) {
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
export function archivName(feeder) {
  return /^0*85/.test(String(feeder?.to?.id || '')) ? 'Ist-Daten von opentransportdata.swiss' : 'DB-Archiv';
}

/**
 * Entspannter Umstieg mit Tageswerten des Zubringers: eine ruhige Zeile
 * "Umstieg hätte an 13 von 14 Tagen gereicht" - die Schätzung steht dann
 * an jedem Umstieg, nicht nur an den knappen.
 */
/**
 * Die Einschätzung als Balken mit „x % klappt“ (v2.0) - vorher stand sie nur
 * im Tooltip, sichtbar war bloß der Satz mit den Tagen.
 */
function chanceGauge(risiko) {
  const klappt = Math.max(0, Math.min(1, 1 - (risiko.chance ?? 0)));
  const g = el('span', 'leg__transfer-gauge');
  const bar = el('span', 'leg__transfer-bar');
  bar.append(el('i'));
  bar.style.setProperty('--p', klappt.toFixed(3));
  g.append(bar, el('b', null, risiko.chance >= 1 ? 'klappt nicht' : `${Math.round(klappt * 100)} % klappt`));
  return g;
}

export function transferOk(risiko, leg = null) {
  const d = risiko.days;
  // Grün nur, wenn es fast immer gereicht hätte - "6 von 8" ist kein Grün.
  const box = el('div', 'leg__transfer leg__transfer--' + (risiko.chance < 0.12 ? 'ok' : 'maybe'));
  if (leg?.transferMin != null) box.append(el('span', 'leg__transfer-gap', `${leg.transferMinLive ?? leg.transferMin} min zum Umsteigen`));
  box.append(chanceGauge(risiko));
  box.append(el('span', 'leg__transfer-next',
    `${trainLabel(risiko.feeder)}: Umstieg hätte an ${d.ok} von ${d.n} Tagen gereicht`));
  box.title = (d.atStop
    ? `Aus der Ankunftsverspätung des Zuges an genau diesem Bahnhof in den letzten zwei Wochen (${archivName(risiko.feeder)})`
    : 'Aus der Verspätung des ankommenden Zuges an seinem Ziel in den letzten Tagen')
    + `, abzüglich des Fußwegs. Geschätzt: etwa ${Math.max(1, Math.round(risiko.chance * 100))} % Risiko.`;
  return box;
}

/** @param {boolean} mitSim der Regler darunter nennt die nächsten Fahrten - dann hier nur die Zeit */
export function renderTransferWarning(leg, risiko = null, mitSim = false) {
  const n = leg.nextOnLine;
  const stufe = risiko
    ? (risiko.chance >= RISK_HIGH ? 'risky' : 'tight')
    : leg.transferRisk;
  const minuten = `${stufe === 'risky' && leg.transferMin < 5 ? 'Nur ' : ''}${leg.transferMin} min zum Umsteigen`;
  // Im Takt zählt die echte Lücke: hat die Echtzeit den Umstieg gekappt,
  // steht das da - zusammen mit der Fahrt, die einen auffängt.
  const g = typeof leg.transferMinLive === 'number' ? leg.transferMinLive : leg.transferMin;
  const taktMinuten = g < 0 ? 'Umstieg laut Echtzeit verpasst' : `${g} min zum Umsteigen`;

  if (mitSim && taktAuffang(leg)) {
    const box = el('div', 'leg__transfer leg__transfer--frequent');
    box.append(el('span', 'leg__transfer-gap', taktMinuten));
    return box;
  }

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
    if (risiko.chance < 1) box.append(chanceGauge(risiko));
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
export function renderFallback(journey, leg, actions) {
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
export function renderTransferPlan(journey, leg, actions) {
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
          fussweg(res);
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

  // DIESELBEN METER WIE IM LAGEPLAN. Geht man vor dem Umstieg zwischen zwei
  // Haltestellen, stand in der Zeile „Zu Fuß“ die Länge aus der Auskunft
  // (300 m), im Lageplan der gezeichnete Weg samt Bahnsteig (610 m). Liegt
  // der gezeichnete Weg vor, gilt er auch für die Zeile.
  const vorher = legs[at - 1]?.mode === 'walk' ? legs[at - 1] : null;
  const fussweg = (res) => {
    if (!vorher || !res?.walk || res.samePlatform) return;
    const m = walkMeters(res.walk);
    if (!(m > 0)) return;
    vorher.distance = m;
    vorher.distanceEstimated = false;
    vorher.durationMin = walkMinutes(res.walk);
    vorher.durationEstimated = false;
    if (vorher._walkTextEl && vorher.from?.name && vorher.to?.name) {
      vorher._walkTextEl.textContent = `Zu Fuß: ${vorher.from.name} → ${vorher.to.name} · ${walkText(vorher)}`;
    }
  };

  // Offen bleibt offen, auch wenn die Liste neu gezeichnet wird.
  box.open = Boolean(leg._xferOpen);
  box.addEventListener('toggle', () => {
    leg._xferOpen = box.open;
    if (box.open) laden();
  });
  // Mit Fußweg davor gleich laden: dessen Meter sollen schon stimmen, bevor
  // jemand den Lageplan aufklappt.
  if (box.open || vorher) laden();

  return box;
}
