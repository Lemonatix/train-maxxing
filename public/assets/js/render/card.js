/**
 * Eine Verbindungskarte (renderCard).
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { typeOf } from '../data/trains.js';
import { trainLabel } from '../map.js';
import { formatDuration, formatTime, formatPrice, priceOrigin, priceTitle } from '../scoring.js';
import { missChance, reliabilityOf, RISK_SHOW, RISK_HIGH } from '../prefetch.js';
import { OCCUPANCY_SHORT, el, icon, occupancyOf, zonesLabel } from './util.js';
import { stationsLine } from './platform.js';
import { renderBritishFare, renderFares, renderSwissFare } from './fares.js';
import { naechste, nurTaktGekappt, taktAuffang } from './transfers.js';
import { journeyBar, kmLabel, modeOf } from './walk.js';
import { appendDayShift, readyLine } from './stops.js';
import { renderLegs } from './legs.js';
import { bekannteUmstiegstage, ladeUmstiegstage, wartetAufTage } from '../umstiegstage.js';

export function renderCard(entry, index, marks, state, onSelect, liveCtl) {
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
    // v2.0 wie im Entwurf: die gültige Zeit groß vorne, der Fahrplanwert
    // klein und durchgestrichen dahinter - so bleibt die Zeile schmal.
    // Früher als geplant ist keine Verspätung: grün statt rot.
    const frueh = Date.parse(real) < Date.parse(plan);
    const paar = el('span', 'journey__tp');
    paar.append(
      el('span', 'journey__time journey__time--real' + (frueh ? ' is-early' : ''), r),
      el('span', 'journey__time journey__time--planned', p),
    );
    times.append(paar);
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
    // "ca." klein davor; eine Spanne darf nach dem Strich umbrechen, statt
    // über die Zeiten zu laufen.
    const p = el('div', 'journey__price');
    const [, ca, betrag] = priceText.match(/^(ca\.\s*)?(.*)$/s);
    if (ca) p.append(el('span', 'journey__price-ca', 'ca. '));
    betrag.split('–').forEach((teil, i) => {
      if (i) p.append('–', document.createElement('wbr'));
      // Betrag und Währung bleiben zusammen ("172,77 €").
      p.append(teil.replace(/ (?=\S+$)/, '\u00a0'));
    });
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
  bekannteUmstiegstage(j);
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
  let klappt = null;
  const klapptZeigen = () => {
    const sicher = reliabilityOf(j, taktAuffang);
    if (!sicher || j.legs.some((l) => l.cancelled)) return;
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
    if (klappt) klappt.replaceWith(b); else badges.append(b);
    klappt = b;
    card.querySelector('.reliab__detail')?.remove();
  };
  klapptZeigen();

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
    // Farbe des Verkehrsmittels wie im Streckenverlauf (v2.0)
    chip.dataset.mode = modeOf(leg);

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
    const kommt = wartetAufTage(j);
    details.append(renderLegs(j, entry, state, liveCtl));
    // Oben und unten dieselbe Zahl: "x % klappt" zieht mit den Tagen nach.
    if (kommt) ladeUmstiegstage(j).then(() => klapptZeigen());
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
