/**
 * Die reinen Funktionen prüfen — Gattungen, Beschriftung, Fahrzeuge.
 *
 *   node bin/test_units.mjs
 *
 * WOZU: Diese Funktionen entscheiden, was in der Trefferliste steht, und sie
 * hängen an Daten von fünf fremden Diensten, die ihre Formate ohne Ankündigung
 * ändern. Jeder Fall hier stand einmal falsch in der App:
 *
 *   "DPN RB37 · Unbekannte Gattung"   — Betreiberkürzel statt Gattung
 *   "Giruno" auf dem ECE Zürich–München — Regelreihenfolge verdreht
 *   "Gleis Gleis 24"                   — OSM schreibt das Wort mit hinein
 *   Gleis 10 in Pasing verschwunden    — Bussteignummer als Bahnhofsnummer
 *   ReferenceError beim Mitfahren      — sameTrain benutzt, nie importiert
 *
 * Der letzte ist der Grund, warum hier auch LiveTracker vorkommt, obwohl der
 * keine reine Funktion ist: ein fehlender Import fällt beim Laden des Moduls
 * NICHT auf, sondern erst beim Aufruf. Nur ein Aufruf fängt ihn.
 */

import { typeOf, modelOf, FLEET_RULES, TRAIN_MODELS } from '../public/assets/js/data/trains.js';
import { trainLabel, sameTrain, walkText, formatMeters, walksOf, geoErrorText, lineKey, nextOnLine, sameLine, sameDirection, trackedStops } from '../public/assets/js/map.js';

// LiveTracker legt im Konstruktor einen Listener an, und api.js baut beim
// Laden eine URL aus `document.baseURI`. Mehr Browser braucht es für diese
// Tests nicht.
globalThis.document ??= {
  baseURI: 'http://localhost/',
  addEventListener() {},
  createElement: () => ({ append() {}, classList: { add() {} }, setAttribute() {} }),
};
const { LiveTracker } = await import('../public/assets/js/live.js');
const { isStation } = await import('../public/assets/js/autocomplete.js');
const { affectsWindow, upcomingFrom } = await import('../public/assets/js/mvgTicker.js');

let fehlgeschlagen = 0;
let gesamt = 0;

function pruefe(name, ist, soll) {
  gesamt++;
  const ok = JSON.stringify(ist) === JSON.stringify(soll);
  if (ok) {
    console.log('  ok   ' + name);
  } else {
    fehlgeschlagen++;
    console.log('  FAIL ' + name);
    console.log('         erwartet: ' + JSON.stringify(soll));
    console.log('         bekommen: ' + JSON.stringify(ist));
  }
}

const zug = (o) => ({ mode: 'train', ...o });

// ---------------------------------------------------------------------
console.log('\ntypeOf — Gattung aus uneinheitlichen Kürzeln');

pruefe('ICE bleibt ICE', typeOf(zug({ category: 'ICE' })).label, 'ICE');
pruefe('DPN + Linie RB37 → RB', typeOf(zug({ category: 'DPN', line: 'RB37' })).label, 'RB');
pruefe('DRB + Linie RE99 → RE', typeOf(zug({ category: 'DRB', line: 'RE99' })).label, 'RE');
pruefe('DPN ohne Linie → RB (Betreiberkürzel)', typeOf(zug({ category: 'DPN' })).label, 'RB');
pruefe('DPF → Fernverkehr', typeOf(zug({ category: 'DPF' })).label, 'IC');
pruefe('Produktname "Nahreisezug" → RB',
  typeOf(zug({ category: '', categoryName: 'Nahreisezug' })).label, 'RB');
pruefe('S8 bleibt S-Bahn', typeOf(zug({ category: 'S', line: 'S8' })).label, 'S');
pruefe('STR → Tram', typeOf(zug({ category: 'STR' })).label, 'Tram');
pruefe('wirklich unbekannt bleibt unbekannt',
  typeOf(zug({ category: 'XYZ' })).long, 'Unbekannte Gattung');
pruefe('Fußweg ist kein Zug', typeOf({ mode: 'walk' }).label, '?');
pruefe('Deutschlandticket-Frage: RB ist Nahverkehr',
  typeOf(zug({ category: 'DPN', line: 'RB37' })).longDistance, false);

// ---------------------------------------------------------------------
console.log('\ntrainLabel — was am Bahnsteig steht');

pruefe('Nahverkehr zeigt die Linie',
  trainLabel({ category: 'DPN', line: 'RB37', trainNumber: '24628' }), 'RB37');
pruefe('Fernverkehr zeigt die Zugnummer',
  trainLabel({ category: 'ICE', line: '2374', trainNumber: '2374' }), 'ICE 2374');
pruefe('Gattung wird nicht doppelt davorgesetzt',
  trainLabel({ category: 'RE', line: 'RE3' }), 'RE3');
pruefe('ohne Gattung kein Fragezeichen',
  trainLabel({ category: '', line: '', trainNumber: '', name: 'Sonderzug' }), 'Sonderzug');
pruefe('gar nichts bekannt', trainLabel({}), 'Zug');

// ---------------------------------------------------------------------
console.log('\nsameTrain — dieselbe Fahrt wiedererkennen');

pruefe('gleiche Zugnummer, gleiche Gattung',
  sameTrain({ category: 'ICE', trainNumber: '599' }, { category: 'ICE', trainNumber: '599' }), true);
pruefe('gleiche Linie ist NICHT derselbe Zug',
  sameTrain({ category: 'S', line: 'S33', trainNumber: '20326' },
    { category: 'S', line: 'S33', trainNumber: '20344' }), false);
pruefe('verschiedene Gattung schließt aus',
  sameTrain({ category: 'ICE', trainNumber: '5' }, { category: 'RE', trainNumber: '5' }), false);

// ---------------------------------------------------------------------
console.log('\nmodelOf — welches Fahrzeug, und wie sicher');

const strecke = (kategorie, halte, extra = {}) => zug({
  category: kategorie,
  from: { name: halte[0] },
  to: { name: halte[halte.length - 1] },
  stops: halte.map((name) => ({ name })),
  ...extra,
});

pruefe('Baureihe aus der Wagenreihung schlägt alles',
  modelOf(zug({ category: 'ICE', series: '412' })).model.label, 'ICE 4');
pruefe('… und heißt "series"',
  modelOf(zug({ category: 'ICE', series: '412' })).certainty, 'series');
pruefe('gelernte Baureihe wird als solche gekennzeichnet',
  modelOf(zug({ category: 'ICE', series: '408', seriesLearned: 12 })).certainty, 'learned');
pruefe('IC 2 Twindexx und KISS sind zwei Fahrzeuge',
  [modelOf(zug({ category: 'IC', series: '2462' })).model.id,
    modelOf(zug({ category: 'IC', series: '4110' })).model.id], ['ic2', 'ic2kiss']);

pruefe('ECE Zürich–München ist der Astoro, nicht der Giruno',
  modelOf(strecke('ECE', ['Zürich HB', 'St. Gallen', 'München Hbf'])).model.id, 'astoro');
pruefe('… auch in der Gegenrichtung',
  modelOf(strecke('ECE', ['München Hbf', 'Memmingen', 'Zürich HB'])).model.id, 'astoro');
pruefe('… auch als EC',
  modelOf(strecke('EC', ['Zürich HB', 'München Hbf'])).model.id, 'astoro');
pruefe('… und auf dem Teilstück ab Memmingen',
  modelOf(strecke('ECE', ['Memmingen', 'München Hbf'], { direction: 'Zürich HB' })).model.id, 'astoro');
pruefe('… und auf einem Teilstück, das nur die Richtung nennt',
  modelOf(zug({
    category: 'EC', from: { name: 'Memmingen' }, to: { name: 'Lindau-Reutin' },
    direction: 'Zürich HB', stops: [{ name: 'Memmingen' }, { name: 'Lindau-Reutin' }],
  })).model.id, 'astoro');
pruefe('aber der EC München–Innsbruck wird NICHT mitgefangen',
  modelOf(zug({
    category: 'EC', from: { name: 'München Hbf' }, to: { name: 'Innsbruck Hbf' },
    direction: 'Bologna', stops: [{ name: 'München Hbf' }, { name: 'Kufstein' }],
  })).model, null);
pruefe('ECE sonst bleibt der Giruno',
  modelOf(strecke('ECE', ['Frankfurt(Main)Hbf', 'Basel SBB', 'Milano Centrale'])).model.id, 'giruno');
pruefe('Gäubahn Stuttgart–Zürich ist der IC 2',
  modelOf(strecke('IC', ['Stuttgart Hbf', 'Singen(Hohentwiel)', 'Zürich HB'])).model.id, 'ic2');
pruefe('… aber nicht jeder IC ab Stuttgart',
  modelOf(strecke('IC', ['Stuttgart Hbf', 'Nürnberg Hbf'])).model, null);
pruefe('RJX ist immer der railjet',
  modelOf(zug({ category: 'RJX' })).certainty, 'sole');
pruefe('wo nichts sicher ist, wird nicht geraten',
  modelOf(strecke('EC', ['Hamburg Hbf', 'Praha hl.n.'])).certainty, 'none');

pruefe('jede Regel zeigt auf ein Modell, das es gibt',
  FLEET_RULES.filter((r) => !TRAIN_MODELS.some((m) => m.id === r.model)).map((r) => r.model), []);
pruefe('pauschale Regeln stehen hinter den streckenscharfen',
  FLEET_RULES.findIndex((r) => !r.between) > FLEET_RULES.findLastIndex((r) => r.between), true);

// ---------------------------------------------------------------------
console.log('\nLiveTracker — Ausfälle und Anschlüsse');

function tracker(legs, extra = {}) {
  const t = new LiveTracker({ hidden: true, replaceChildren() {}, append() {} }, null);
  t.journey = { legs: legs.map((e) => e.leg), arrival: '2099-01-01T12:00:00Z' };
  t.legs = legs;
  Object.assign(t, extra);
  return t;
}

const fahrt = (o) => ({ leg: zug({ from: { name: 'A', id: '1' }, to: { name: 'B', id: '2' }, ...o }), data: null });

pruefe('planmäßige Fahrt löst keinen Alarm aus',
  tracker([fahrt({ departure: '2099-01-01T10:00:00Z', arrival: '2099-01-01T11:00:00Z' })]).findCancellation(),
  null);

pruefe('ausgefallener Abschnitt wird gemeldet',
  tracker([fahrt({ cancelled: true, trainNumber: '7', departure: '2099-01-01T10:00:00Z', arrival: '2099-01-01T11:00:00Z' })])
    .findCancellation()?.status,
  'cancelled');

pruefe('ausgelassener Einstiegshalt zählt auch als Ausfall',
  LiveTracker.isCancelled({
    leg: { from: { id: '9' } },
    data: { stops: [{ id: '9', cancelled: true }] },
  }), true);

pruefe('bereits gefahrene Abschnitte lösen nichts mehr aus',
  tracker([fahrt({ cancelled: true, departure: '2000-01-01T10:00:00Z', arrival: '2000-01-01T11:00:00Z' })])
    .findCancellation(),
  null);

pruefe('Ist-Zeit des Abschnitts wird benutzt, wenn kein Zuglauf da ist',
  LiveTracker.legTime(fahrt({ arrival: '2099-01-01T11:00:00Z', arrivalReal: '2099-01-01T11:07:00Z' }), 'arrival').live,
  true);

// DER FALL, DER DIE GANZE VERFOLGUNG GERISSEN HAT: trainPosition() benutzt
// sameTrain(). Fehlt der Import, wirft erst dieser Aufruf — nicht das Laden.
pruefe('trainPosition läuft durch (fängt fehlende Importe)', (() => {
  const jetzt = new Date();
  const vorhin = new Date(jetzt.getTime() - 600_000).toISOString();
  const gleich = new Date(jetzt.getTime() + 600_000).toISOString();
  const t = tracker([{
    leg: zug({
      trainNumber: '599', category: 'ICE',
      departure: vorhin, arrival: gleich,
      from: { name: 'A' }, to: { name: 'B' },
      stops: [
        { name: 'A', lat: 48.0, lon: 11.0, departure: vorhin },
        { name: 'B', lat: 48.5, lon: 11.5, arrival: gleich },
      ],
    }),
    data: null,
  }]);
  t.map = { liveTrains: [{ category: 'ICE', trainNumber: '599', lat: 48.2, lon: 11.2 }] };
  const p = t.trainPosition();
  return p !== null && p.estimated === false;
})(), true);

// … und derselbe Fall noch einmal für den ANDEREN Zweig. Genau daran ist
// der erste Test vorbeigelaufen: er fand eine gemeldete Position und kehrte
// zurück, bevor die Hochrechnung (und damit snapToLine) je drankam. Zwei
// Zweige, zwei Aufrufe.
pruefe('trainPosition rechnet auch ohne gemeldete Position hoch', (() => {
  const jetzt = Date.now();
  const vorhin = new Date(jetzt - 600_000).toISOString();
  const gleich = new Date(jetzt + 600_000).toISOString();
  const t = tracker([{
    leg: zug({
      trainNumber: '599', category: 'ICE',
      departure: vorhin, arrival: gleich,
      from: { name: 'A' }, to: { name: 'B' },
      geometry: [[48.0, 11.0], [48.25, 11.3], [48.5, 11.5]],
      stops: [
        { name: 'A', lat: 48.0, lon: 11.0, departure: vorhin },
        { name: 'B', lat: 48.5, lon: 11.5, arrival: gleich },
      ],
    }),
    data: null,
  }]);
  t.map = { liveTrains: [] };          // nichts gemeldet -> Hochrechnung
  const p = t.trainPosition();
  return p !== null && p.estimated === true && Number.isFinite(p.lat);
})(), true);

// ---------------------------------------------------------------------
console.log('\nDer Zug gleitet über die Karte');
{
  const { messen, ortBei, stelleAuf, soWeit } = await import('../public/assets/js/live/glide.js');
  const { metresBetween } = await import('../public/assets/js/map.js');
  const start = Date.now();
  const iso = (min) => new Date(start + min * 60_000).toISOString();
  // Mit Bogen: die Luftlinie A-B liegt weit neben der Strecke. Der Zuglauf
  // beginnt schon vor dem Einstieg.
  const linie = [[48, 11], [48.3, 11], [48.3, 11.5], [48, 11.5]];
  const halte = [
    { name: 'Vorher', lat: 47.5, lon: 10.5, departure: iso(-60) },
    { name: 'A', lat: 48, lon: 11, arrival: iso(-12), departure: iso(-10) },
    { name: 'M', lat: 48.3, lon: 11.25, arrival: iso(10), departure: iso(12) },
    { name: 'B', lat: 48, lon: 11.5, arrival: iso(30) },
  ];
  const neu = (karte = null) => tracker([{
    leg: zug({ trainNumber: '599', category: 'ICE', departure: iso(-10), arrival: iso(30),
      from: { name: 'A', lat: 48, lon: 11 }, to: { name: 'B', lat: 48, lon: 11.5 },
      geometry: linie, stops: halte.slice(1) }),
    data: { stops: halte },
  }], { map: karte });
  const mass = messen(linie);
  const fahre = (t, sekunden, je) => {
    const wege = [];
    for (let i = 0; i <= sekunden * 20; i++) {
      je?.(i / 20);
      const p = t.glidePosition(false, start + i * 50);
      wege.push(stelleAuf(mass, [p.lat, p.lon], { soll: wege.at(-1) ?? 0 }).s);
    }
    return wege.slice(1).map((s, i) => s - wege[i]);
  };

  pruefe('Hin und zurück: Meter und Stelle passen zusammen',
    [0, 1000, 40000, mass.laenge].map((s) => Math.round(stelleAuf(mass, ortBei(mass, s), { soll: s }).s) - Math.round(s)), [0, 0, 0, 0]);
  const w = neu();
  const weg = w.fahrwegVon(w.legs[0]);
  pruefe('Halt in der Mitte: der Zug steht bis zur Abfahrt',
    soWeit(weg, start + 10 * 60_000) === soWeit(weg, start + 12 * 60_000), true);
  // Der Punkt in der Halteliste: am Halt genau auf ihm, sonst dazwischen.
  const { zwischenHalten } = await import('../public/assets/js/live/glide.js');
  const inListe = (min) => { const { i, f } = zwischenHalten(weg.stellen, soWeit(weg, start + min * 60_000)); return [i, Math.round(f * 100)]; };
  pruefe('Halteliste: kurz nach der Abfahrt noch nah am letzten Halt', inListe(-9), [0, 5]);
  pruefe('… am Zwischenhalt auf dem Halt', [inListe(10), inListe(11)], [[1, 0], [1, 0]]);
  pruefe('… kurz nach dessen Abfahrt', inListe(13.8), [1, 10]);
  pruefe('… am Ziel auf dem letzten Halt', inListe(99), [2, 0]);
  const wl = neu();
  pruefe('Halteliste zeigt die Mitte des ersten Abschnitts', (({ i, f }) => [i, Math.round(f * 10)])(wl.zugInListe(wl.legs[0], halte.slice(1), start)), [0, 5]);
  pruefe('Ende der Fahrt = Ende der Linie', soWeit(weg, start + 99 * 60_000) === weg.mass.laenge, true);

  const s1 = fahre(neu(), 5);
  pruefe('In jedem Bild ein kleines, gleiches Stück', s1.every((d) => d > 0 && Math.abs(d - s1[0]) < 0.05), true);

  // Eine Meldung 4 km voraus darf den Punkt nicht springen lassen.
  const karte = { liveTrains: [], liveTrainsAt: start };
  const t2 = neu(karte);
  const s2 = fahre(t2, 30, (sek) => {
    if (sek !== 5) return;
    const hier = stelleAuf(mass, [t2.glidePosition(false, start + 4950).lat, 11], {}).s;
    const [lat, lon] = ortBei(mass, hier + 4000);
    karte.liveTrains = [{ category: 'ICE', trainNumber: '599', lat, lon }];
  });
  pruefe('Neue Meldung: kein Sprung, nie rückwärts', s2.every((d) => d >= -0.01 && d < 60), true);
  pruefe('… und nach einigen Sekunden aufgeholt', s2.reduce((a, b) => a + b, 0) > 2500, true);

  // Umleitung: weit neben der Strecke bleibt die gemeldete Stelle.
  const u = neu({ liveTrains: [{ category: 'ICE', trainNumber: '599', lat: 48.1, lon: 11.2 }], liveTrainsAt: start });
  pruefe('Umleitung bleibt neben der Strecke', u.glidePosition(true, start).lon, 11.2);
  const alt = neu({ liveTrains: [{ category: 'ICE', trainNumber: '599', lat: 48.1, lon: 11.2 }], liveTrainsAt: start - 600_000 });
  pruefe('Zehn Minuten alte Meldung zählt nicht mehr', alt.glidePosition(true, start).estimated, true);
  // Mitfahren: 40 m/s, jede Sekunde ein Fix, einmal mit und einmal ohne Tempo.
  for (const [wie, v] of [['mit', 40], ['ohne', null]]) {
    const g = neu();
    g.gps = true;
    let weit = 0;
    const s3 = [];
    for (let i = 0; i <= 200; i++) {
      const jetzt = Date.now() + i * 50;
      const wahr = 9000 + i * 2;
      if (i % 20 === 0) {
        const [lat, lon] = ortBei(mass, wahr);
        g.position = { lat, lon, acc: 8, at: jetzt, v };
        if (g.gleiter) g.gleiter.gelesen = 0;
      }
      const p = g.glidePosition(false, jetzt);
      const s = stelleAuf(mass, [p.lat, p.lon], { soll: wahr }).s;
      if (i > 120) weit = Math.max(weit, Math.abs(s - wahr));
      s3.push(s);
    }
    pruefe(`Mitfahren ${wie} gemeldetem Tempo: Zug und eigene Position höchstens 15 m auseinander`, weit < 15, true);
    pruefe('… und ohne Sprünge', s3.slice(1).every((s, i) => s - s3[i] < 6 && s - s3[i] > -1), true);
  }
  pruefe('metresBetween kommt aus map.js', Math.round(metresBetween([48, 11], [49, 11]) / 1000), 111);
}

// ---------------------------------------------------------------------
console.log('\nErsatz bei Ausfall — Brücke und Zusammenführung');
{
  const { bridgeOption, mergeAlternatives, spliceJourney } = await import('../public/assets/js/scoring.js');

  // Ostbahnhof --S-Bahn (fällt aus)--> Hbf --ICE--> Frankfurt
  const sbahn = {
    mode: 'train', category: 'S', line: '8', trainNumber: '8123', cancelled: true,
    from: { id: '8000262', name: 'München Ost', lat: 48.127, lon: 11.605 },
    to:   { id: '8000261', name: 'München Hbf', lat: 48.140, lon: 11.558 },
    departure: '2026-09-24T08:00:00+02:00', arrival: '2026-09-24T08:10:00+02:00',
  };
  const umstieg = { mode: 'walk', from: sbahn.to, to: sbahn.to,
    departure: '2026-09-24T08:10:00+02:00', arrival: '2026-09-24T08:15:00+02:00' };
  const ice = {
    mode: 'train', category: 'ICE', line: '', trainNumber: '592', cancelled: false,
    from: sbahn.to, to: { id: '8000105', name: 'Frankfurt Hbf' },
    departure: '2026-09-24T08:28:00+02:00', arrival: '2026-09-24T11:40:00+02:00',
  };
  const reise = { id: 'r1', departure: sbahn.departure, arrival: ice.arrival,
    legs: [sbahn, umstieg, ice] };

  const u5 = (ab, an) => ({
    id: 'mvg-1', departure: ab, arrival: an,
    legs: [{ mode: 'train', category: 'U', line: 'U5', trainNumber: '',
      from: sbahn.from, to: { name: 'Hauptbahnhof (U, Tram)' }, departure: ab, arrival: an }],
    trains: ['U5'],
  });

  const passt = bridgeOption(reise, 0, u5('2026-09-24T08:02:00+02:00', '2026-09-24T08:12:00+02:00'));
  pruefe('U-Bahn überbrückt den Ausfall, der ICE bleibt',
    passt && passt.legs.map((l) => l.line || l.trainNumber || l.mode), ['U5', 'walk', '592']);
  pruefe('überbrückte Reise kommt an wie geplant', passt?.arrival, ice.arrival);
  pruefe('Beschriftung nennt Linie und ICE', passt?.trains, ['U5', 'ICE 592']);

  const zuSpaet = bridgeOption(reise, 0, u5('2026-09-24T08:15:00+02:00', '2026-09-24T08:26:00+02:00'));
  pruefe('Brücke, die den ICE nicht mehr erreicht, wird verworfen', zuSpaet, null);

  const allein = { id: 'r2', departure: sbahn.departure, arrival: sbahn.arrival, legs: [sbahn] };
  const nurBruecke = bridgeOption(allein, 0, u5('2026-09-24T08:02:00+02:00', '2026-09-24T08:12:00+02:00'));
  pruefe('ist der Ausfall der letzte Abschnitt, genügt die Brücke', nurBruecke?.arrival,
    '2026-09-24T08:12:00+02:00');
  pruefe('„weiter wie geplant" nur, wenn danach noch etwas wie geplant fährt',
    [passt?.bridged, nurBruecke?.bridged], [true, false]);

  const zusammen = spliceJourney(reise, 0, passt);
  pruefe('übernommen: keine ausgefallene S-Bahn mehr in der Reise',
    zusammen.legs.some((l) => l.cancelled), false);

  const gemischt = mergeAlternatives([
    { departure: '2026-09-24T08:05:00', arrival: '2026-09-24T08:20:00', trains: ['S6'] },
    { departure: '2026-09-24T08:02:00', arrival: '2026-09-24T08:12:00', trains: ['U5'] },
    { departure: '2026-09-24T08:05:00', arrival: '2026-09-24T08:20:00', trains: ['S6'] },
  ], 4);
  pruefe('nach Ankunft sortiert, Doppeltes aus MVG und HAFAS einmal',
    gemischt.map((o) => o.trains[0]), ['U5', 'S6']);
}

// ---------------------------------------------------------------------
console.log('\nBenachrichtigungen — was ist neu, was nur Rauschen?');

{
  const jetzt = Date.now();
  const iso = (min) => new Date(jetzt + min * 60000).toISOString();
  // Ein ICE, der in 20 Minuten in München Hbf abfährt, mit Zuglauf.
  const leg = zug({
    category: 'ICE', trainNumber: '724', line: '724',
    from: { id: '8000261', name: 'München Hbf', platform: '12' },
    to: { id: '8000105', name: 'Frankfurt(Main)Hbf' },
    departure: iso(20), arrival: iso(260),
  });
  const lauf = (verspaetung, gleis) => ({
    delay: verspaetung,
    stops: [
      { id: '8000261', name: 'München Hbf', departure: iso(20), departureReal: iso(20 + verspaetung), platform: gleis },
      { id: '8000105', name: 'Frankfurt(Main)Hbf', arrival: iso(260), arrivalReal: iso(260 + verspaetung) },
    ],
  });
  const tracker = (data) => Object.assign(Object.create(LiveTracker.prototype), {
    legs: [{ leg, jid: 'x', data }], risk: null,
    alerted: new Map(), alertBaseline: true, notify: true,
  });

  pruefe('Verspätung aus dem Zuglauf, nicht aus der alten Suche',
    LiveTracker.liveDelay({ leg: { ...leg, departureReal: iso(21) }, data: lauf(12, '12') }), 12);
  pruefe('Gleiswechsel erkannt',
    LiveTracker.platformChange({ leg, data: lauf(0, '14') }), { planned: '12', now: '14' });
  pruefe('gleiches Gleis ist kein Wechsel',
    LiveTracker.platformChange({ leg, data: lauf(0, '12') }), null);

  const t = tracker(lauf(3, '12'));
  pruefe('drei Minuten: nur als Änderung notiert', t.collectAlerts().map((x) => [x.key.split('|')[0], x.level, x.change]), [['delay', 3, true]]);
  t.legs[0].data = lauf(7, '14');
  const a = t.collectAlerts();
  pruefe('Verspätung als Änderung (7) und Gleiswechsel',
    a.map((x) => [x.key.split('|')[0], x.level]), [['delay', 7], ['gleis', 1]]);

  // Der erste Stand wird nur notiert; danach meldet, was neu ist oder eine
  // höhere Stufe erreicht - die Verspätung, sobald sie sich um 5 min ändert.
  const gemeldet = [];
  const orig = LiveTracker.showNotification;
  LiveTracker.showNotification = (title) => { gemeldet.push(title); };
  t.checkAlerts();
  pruefe('erster Stand: nichts gemeldet', gemeldet.length, 0);
  t.legs[0].data = lauf(9, '14');
  t.checkAlerts();
  pruefe('9 statt 7 min: keine neue Meldung', gemeldet.length, 0);
  t.legs[0].data = lauf(11, '14');
  t.checkAlerts();
  pruefe('11 statt 7 min: noch keine (4 min Änderung)', gemeldet.length, 0);
  t.legs[0].data = lauf(12, '14');
  t.checkAlerts();
  pruefe('12 statt 7 min: eine Meldung', gemeldet, ['ICE 724: +12 min']);
  t.legs[0].data = lauf(6, '14');
  t.checkAlerts();
  pruefe('aufgeholt, 6 statt 12 min: auch das wird gemeldet', gemeldet, ['ICE 724: +12 min', 'ICE 724: +6 min']);
  LiveTracker.showNotification = orig;
}

// ---------------------------------------------------------------------
console.log('\nLive-Verfolgung — auch U-Bahn und Tram');

pruefe('Zuglauf-Kennung von HAFAS zuerst',
  LiveTracker.sourceOf(zug({ jid: 'x', dbJourneyId: 'y' })), 'hafas');
pruefe('DB-Fahrplan: der Zuglauf der DB',
  LiveTracker.sourceOf(zug({ dbJourneyId: 'y', line: 'U1' })), 'db');
pruefe('MVG-Verbindung: die Abfahrtstafel der MVG',
  LiveTracker.sourceOf(zug({ line: 'U3', from: { id: 'mvg:de:09162:60' }, to: { id: 'mvg:de:09162:40' } })), 'mvg');
pruefe('ohne jede Kennung: nichts nachzuladen',
  LiveTracker.sourceOf(zug({ line: 'U3', from: { id: '625176' }, to: { id: '8000261' } })), null);
{
  const halte = [
    { name: 'Odeonsplatz', departure: '2026-09-24T09:00:00+02:00' },
    { name: 'Marienplatz', arrival: '2026-09-24T09:02:00+02:00', departure: '2026-09-24T09:02:00+02:00' },
    { name: 'Goetheplatz', arrival: '2026-09-24T09:05:00+02:00' },
  ];
  const lauf = { hasRealtime: true, delay: 2, stops: [
    { departureReal: '2026-09-24T09:02:00+02:00', platform: '2' },
    { arrivalReal: '2026-09-24T09:07:00+02:00' },
  ] };
  const m = LiveTracker.mergeStops(halte, lauf);
  pruefe('MVG: alle Halte bleiben, dazwischen um die Verspätung verschoben',
    [m.length, new Date(m[1].arrivalReal).getTime() - new Date(halte[1].arrival).getTime(), m[0].platform],
    [3, 2 * 60000, '2']);
}

// ---------------------------------------------------------------------
console.log('\nFahrgastrechte — ab wann, wie viel');

{
  const jetzt = Date.now();
  const iso = (min) => new Date(jetzt + min * 60000).toISOString();
  const mit = (verspaetung, laender, original) => {
    const leg = zug({ category: 'ICE', trainNumber: '724', from: { id: '8000261' }, to: { id: '8000105' },
      departure: iso(10), arrival: iso(240) });
    const journey = { arrival: iso(240), countries: laender, legs: [leg], ...(original ? { original } : {}) };
    return Object.assign(Object.create(LiveTracker.prototype), {
      journey, risk: null,
      legs: [{ leg, data: { stops: [{ id: '8000105', arrival: iso(240), arrivalReal: iso(240 + verspaetung) }] } }],
    });
  };
  pruefe('15 min national: noch nichts', mit(15, ['de']).rights(), null);
  pruefe('25 min national: Zugbindung aufgehoben, noch keine Entschädigung',
    [mit(25, ['de']).rights()?.trainChoice, mit(25, ['de']).rights()?.share], [true, 0]);
  pruefe('25 min international: noch nichts (erst ab 60)', mit(25, ['de', 'at']).rights(), null);
  pruefe('70 min: 25 %', mit(70, ['de', 'ch']).rights()?.share, 25);
  pruefe('130 min: 50 %', mit(130, ['ch']).rights()?.share, 50);
  pruefe('Schweiz allein: keine DB-Zugbindung', mit(130, ['ch']).rights()?.trainChoice, false);
  // Umdisponiert: gezählt wird gegen die gebuchte Ankunft der ersten Wahl.
  pruefe('nach Umdisponieren zählt die ursprünglich gebuchte Ankunft',
    mit(0, ['de'], { arrival: iso(170) }).destinationDelay(), 70);
}

{
  const lauf = { stops: [
    { id: '8503000', departure: '2026-09-24T09:02:00+02:00' },
    { id: '8503016', arrival: '2026-09-24T09:12:00+02:00', departure: '2026-09-24T09:13:00+02:00' },
    { id: '8500010', arrival: '2026-09-24T10:00:00+02:00' },
  ] };
  const leg = zug({ from: { id: '8503000' }, to: { id: '8500010' } });
  const mitPrognose = LiveTracker.withPrognosis(lauf, leg,
    { delay: 4, departureReal: '2026-09-24T09:06:00+02:00', platformFrom: '14' });
  pruefe('Schweizer Prognose: Einstieg, Zwischenhalt verschoben, Echtzeit an',
    [mitPrognose.stops[0].platform, new Date(mitPrognose.stops[1].arrivalReal).getTime()
      - new Date('2026-09-24T09:12:00+02:00').getTime(), mitPrognose.hasRealtime],
    ['14', 4 * 60000, true]);

  // Von OJP: jeder Halt dazwischen mit eigener Prognose - die gilt statt
  // der verschobenen Planzeit.
  const ojp = LiveTracker.withPrognosis(lauf, leg, {
    delay: 4, departureReal: '2026-09-24T09:06:00+02:00', source: 'ojp',
    stops: [{ id: '8503016', arrivalReal: '2026-09-24T09:14:30+02:00', platform: '7' }],
  });
  pruefe('OJP: Zwischenhalt mit eigener Ist-Zeit und Gleis',
    [ojp.stops[1].arrivalReal, ojp.stops[1].platform, ojp.realtimeSource],
    ['2026-09-24T09:14:30+02:00', '7', 'OJP (SBB)']);

  // Hat HAFAS schon eine Ist-Zeit und die SBB nichts Genaueres, bleibt sie.
  const mitHafas = { stops: lauf.stops.map((st, i) => (i === 1 ? { ...st, arrivalReal: '2026-09-24T09:20:00+02:00' } : st)) };
  pruefe('Ist-Zeit von HAFAS wird nicht durch Verschieben überschrieben',
    LiveTracker.withPrognosis(mitHafas, leg, { delay: 4 }).stops[1].arrivalReal, '2026-09-24T09:20:00+02:00');

  // Der ECE 199 hielt nach einem Personenunfall in Wil SG - im Fahrplan
  // steht der Halt nicht, nur die SBB kennt ihn.
  const ece = { stops: [
    { id: '8506302', name: 'St. Gallen', departure: '2026-09-24T09:00:00+02:00' },
    { id: '8506000', name: 'Winterthur', arrival: '2026-09-24T09:40:00+02:00', departure: '2026-09-24T09:42:00+02:00' },
    { id: '8503000', name: 'Zürich HB', arrival: '2026-09-24T10:00:00+02:00' },
  ], messages: [{ text: 'Meldung ab Winterthur', from: 1, to: 2 }] };
  const sg = zug({ from: { id: '8506302' }, to: { id: '8503000' } });
  const mitWil = LiveTracker.withPrognosis(ece, sg, {
    delay: 6, source: 'ojp',
    stops: [{ id: '8506109', name: 'Wil SG', arrival: '2026-09-24T09:21:00+02:00',
      arrivalReal: '2026-09-24T09:27:00+02:00', departureReal: '2026-09-24T09:29:00+02:00', extra: true }],
  });
  pruefe('Zusatzhalt der SBB erscheint an seiner Stelle',
    mitWil.stops.map((st) => `${st.name}${st.extra ? '*' : ''}`), ['St. Gallen', 'Wil SG*', 'Winterthur', 'Zürich HB']);
  pruefe('Meldungen rücken mit dem eingefügten Halt weiter', [mitWil.messages[0].from, mitWil.messages[0].to], [2, 3]);

  // ECE München-Zürich: Einstieg in Deutschland, der Schweizer Teil
  // beginnt erst in St. Margrethen.
  const muenchen = { stops: [
    { id: '8000261', name: 'München Hbf', departure: 'x' },
    { id: '8000230', name: 'Lindau-Reutin', arrival: 'x', departure: 'x' },
    { id: '8506121', name: 'St. Margrethen', arrival: 'x', departure: 'x' },
    { id: '8506302', name: 'St. Gallen', arrival: 'x', departure: 'x' },
    { id: '8503000', name: 'Zürich HB', arrival: 'x' },
  ] };
  const teil = LiveTracker.swissSection(zug({ from: { id: '8000261' }, to: { id: '8503000' } }), muenchen);
  pruefe('Schweizer Teil eines ECE ab München', [teil?.from.name, teil?.to.name], ['St. Margrethen', 'Zürich HB']);
  pruefe('rein deutscher Abschnitt: kein Schweizer Teil',
    LiveTracker.swissSection(zug({ from: { id: '8000261' }, to: { id: '8000230' } }), muenchen), null);

  // IC Bruxelles-Liège: HAFAS kennt nur den Fahrplan und andere Nummern
  // (8800004) als iRail (8814001) - zugeordnet wird über die Lage.
  const ic = { stops: [
    { id: '8800004', name: 'Bruxelles Midi', country: 'be', lat: 50.835375, lon: 4.335695, departure: '2026-12-05T17:13:00+01:00' },
    { id: '8800006', name: 'Leuven', country: 'be', lat: 50.88228, lon: 4.71628, arrival: '2026-12-05T17:38:00+01:00', departure: '2026-12-05T17:40:00+01:00' },
    { id: '8800012', name: 'Liège-Guillemins', country: 'be', lat: 50.624362, lon: 5.56648, arrival: '2026-12-05T18:33:00+01:00' },
  ] };
  const be = LiveTracker.belgianSection(zug({ from: { id: '8800004' }, to: { id: '8800012' } }), ic);
  pruefe('belgischer Teil über das Land', [be?.from.name, be?.to.name], ['Bruxelles Midi', 'Liège-Guillemins']);
  pruefe('belgischer Halt auch an der UIC-Nummer der DB', LiveTracker.isBelgian({ id: '8814001' }), true);
  const mitIrail = LiveTracker.withBelgianTimes(ic, be, {
    delay: 6, cancelled: false, stops: [
      { lat: 50.835707, lon: 4.336531, departureReal: '2026-12-05T17:19:00+01:00', delay: 6, platform: '9' },
      { lat: 50.62455, lon: 5.566695, arrivalReal: '2026-12-05T18:38:00+01:00', delay: 5 },
    ] });
  pruefe('iRail: Ist-Zeit und Gleis am Einstieg, Zwischenhalt verschoben, Quelle genannt',
    [mitIrail.stops[0].departureReal, mitIrail.stops[0].platform,
      Date.parse(mitIrail.stops[1].arrivalReal) - Date.parse('2026-12-05T17:38:00+01:00'),
      mitIrail.stops[2].arrivalReal, mitIrail.hasRealtime, mitIrail.realtimeSource],
    ['2026-12-05T17:19:00+01:00', '9', 6 * 60000, '2026-12-05T18:38:00+01:00', true, 'iRail (SNCB)']);
  pruefe('rein Schweizer Lauf: kein belgischer Teil', LiveTracker.belgianSection(zug({ from: { id: '8000261' }, to: { id: '8503000' } }), muenchen), null);

  // OUIGO Paris Est-Strasbourg: HAFAS nummeriert eigen (8700011), die
  // SNCF mit UIC (8711300) - zugeordnet über die Planzeit.
  const ogv = { stops: [
    { id: '8700011', name: 'Paris Est', country: 'fr', departure: '2026-12-05T16:16:00+01:00' },
    { id: '8700019', name: 'Metz Ville', country: 'fr', arrival: '2026-12-05T17:41:00+01:00', departure: '2026-12-05T18:08:00+01:00' },
    { id: '8700020', name: 'Saverne', country: 'fr', arrival: '2026-12-05T18:40:00+01:00', departure: '2026-12-05T18:42:00+01:00' },
    { id: '8700023', name: 'Strasbourg', country: 'fr', arrival: '2026-12-05T19:00:00+01:00' },
  ] };
  const fr = LiveTracker.frenchSection(zug({ from: { id: '8700011' }, to: { id: '8700023' } }), ogv);
  pruefe('französischer Teil über das Land', [fr?.from.name, fr?.to.name], ['Paris Est', 'Strasbourg']);
  const mitSncf = LiveTracker.withFrenchTimes(ogv, fr, { delay: 10, stops: [
    { id: '8711300', departure: '2026-12-05T16:16:00+01:00', departureReal: '2026-12-05T16:16:00+01:00', delay: 0 },
    { id: '8719203', arrival: '2026-12-05T17:41:00+01:00', arrivalReal: '2026-12-05T17:46:00+01:00',
      departure: '2026-12-05T18:08:00+01:00', departureReal: '2026-12-05T18:18:00+01:00', delay: 10 },
    { id: '8721202', arrival: '2026-12-05T19:00:00+01:00', arrivalReal: '2026-12-05T19:09:00+01:00', delay: 9 },
  ] });
  pruefe('SNCF: Ist-Zeiten über die Planzeit, Halt ohne Meldung verschoben, Quelle genannt',
    [mitSncf.stops[1].departureReal, Date.parse(mitSncf.stops[2].arrivalReal) - Date.parse('2026-12-05T18:40:00+01:00'),
      mitSncf.stops[3].arrivalReal, mitSncf.realtimeSource],
    ['2026-12-05T18:18:00+01:00', 10 * 60000, '2026-12-05T19:09:00+01:00', 'SNCF (transport.data.gouv.fr)']);
  pruefe('Lauf der DB: Zuordnung über die UIC-Nummer',
    LiveTracker.withFrenchTimes({ stops: [{ id: '8719203', arrival: 'x', departure: 'y' }, { id: '8721202', arrival: 'z' }] },
      { from: { id: '8719203' }, to: { id: '8721202' } },
      { stops: [{ id: '8721202', arrivalReal: '2026-12-05T19:09:00+01:00', delay: 9 }] }).stops[1].arrivalReal,
    '2026-12-05T19:09:00+01:00');

  // NS: gleiche UIC-Nummern wie HAFAS, Gleis und GPS-Position gehen mit.
  const nlLauf = { stops: [
    { id: '8400621', name: 'Utrecht Centraal', country: 'nl', departure: '2026-12-05T16:54:00+01:00' },
    { id: '8400058', name: 'Amsterdam Centraal', country: 'nl', arrival: '2026-12-05T17:20:00+01:00' },
  ] };
  const nlTeil = LiveTracker.countrySection(zug({ from: { id: '8400621' }, to: { id: '8400058' } }), nlLauf, LiveTracker.isDutch);
  const mitNs = LiveTracker.withCountryTimes(nlLauf, nlTeil, { delay: 1, gpsPosition: { lat: 52.1, lon: 5.0, time: 'x' }, stops: [
    { id: '8400621', departure: '2026-12-05T16:54:00+01:00', departureReal: '2026-12-05T16:54:51+01:00', delay: 1, platform: '7' },
    { id: '8400058', arrival: '2026-12-05T17:20:00+01:00', arrivalReal: '2026-12-05T17:21:00+01:00', delay: 1, platform: '5a' },
  ] }, LiveTracker.isDutch, 'NS');
  pruefe('NS: Ist-Zeit, Gleis, GPS-Position und Quelle',
    [mitNs.stops[0].departureReal, mitNs.stops[1].platform, mitNs.gpsPosition?.lat, mitNs.realtimeSource],
    ['2026-12-05T16:54:51+01:00', '5a', 52.1, 'NS']);

  // National Rail: Kennung (CRS) passt nie, zugeordnet wird über die Lage.
  const gbLauf = { stops: [
    { id: '7001370', name: 'London Kings Cross', country: 'gb', lat: 51.531273, lon: -0.123233, departure: '2026-12-09T16:54:00+00:00' },
    { id: '7001065', name: 'Hitchin', country: 'gb', lat: 51.953102, lon: -0.263087, arrival: '2026-12-09T17:22:00+00:00', departure: '2026-12-09T17:23:00+00:00' },
    { id: '7000431', name: 'Cambridge', country: 'gb', lat: 52.194076, lon: 0.137499, arrival: '2026-12-09T18:06:00+00:00' },
  ] };
  const gbTeil = LiveTracker.countrySection(zug({ from: { id: '7001370' }, to: { id: '7000431' } }), gbLauf, LiveTracker.isBritish);
  const mitGb = LiveTracker.withCountryTimes(gbLauf, gbTeil, { stops: [
    { id: 'KGX', lat: 51.530883, lon: -0.122926, departure: '2026-12-09T16:54:00+00:00', departureReal: '2026-12-09T16:54:00+00:00', delay: 0, platform: '9' },
    { id: 'HIT', lat: 51.95, lon: -0.2635, arrival: '2026-12-09T17:23:00+00:00', arrivalReal: '2026-12-09T17:30:00+00:00', departure: '2026-12-09T17:23:00+00:00', departureReal: '2026-12-09T17:30:00+00:00', delay: 7 },
    { id: 'CBG', lat: 52.194067, lon: 0.137457, arrival: '2026-12-09T18:06:00+00:00', arrivalReal: '2026-12-09T18:09:00+00:00', delay: 3 },
  ] }, LiveTracker.isBritish, 'National Rail');
  pruefe('National Rail: über die Lage zugeordnet, Gleis und Quelle',
    [LiveTracker.isBritish({ id: '7000431' }), mitGb.stops[0].platform, mitGb.stops[1].departureReal, mitGb.stops[2].arrivalReal, mitGb.realtimeSource],
    [true, '9', '2026-12-09T17:30:00+00:00', '2026-12-09T18:09:00+00:00', 'National Rail']);

  const gbAb = Date.parse('2026-12-09T16:54:00+00:00');
  pruefe('National Rail: Tafel am Einstieg, nach 100 Minuten am nächsten Halt im Fenster, danach keine',
    [LiveTracker.britishAnchor(gbLauf, gbTeil, gbAb + 90 * 60_000)?.name,
     LiveTracker.britishAnchor(gbLauf, gbTeil, gbAb + 110 * 60_000)?.name,
     LiveTracker.britishAnchor(gbLauf, gbTeil, gbAb + 140 * 60_000)?.name],
    ['London Kings Cross', 'Hitchin', undefined]);
  const mitGrund = LiveTracker.withCountryTimes({ ...gbLauf, messages: [{ text: 'alt' }] }, gbTeil,
    { stops: [], messages: [{ text: 'This service has been delayed by a speed restriction' }, { text: 'alt' }] }, LiveTracker.isBritish, 'National Rail');
  pruefe('National Rail: Grund kommt zu den Meldungen, ohne Doppelte',
    mitGrund.messages.map((m) => m.text), ['alt', 'This service has been delayed by a speed restriction']);

  // U6 ohne Prognose bei der DB, die MVG-Tafel meldet +2 am Einstieg.
  const u6 = {
    mode: 'train', category: 'U', line: 'U6', name: 'U6',
    from: { id: '624759', name: 'Kieferngarten', lat: 48.2039, lon: 11.6131 },
    to: { id: '638145', name: 'Odeonsplatz', lat: 48.1427, lon: 11.5779 },
    departure: '2026-11-10T12:17:00+01:00', arrival: '2026-11-10T12:30:00+01:00',
  };
  const ab = Date.parse(u6.departure);
  pruefe('MVG fragen: zehn Minuten vorher ja, zwei Stunden vorher nein, in Augsburg nie', [
    LiveTracker.wantsMvgFallback(u6, ab - 10 * 60_000),
    LiveTracker.wantsMvgFallback(u6, ab - 120 * 60_000),
    LiveTracker.wantsMvgFallback({ ...u6, to: { lat: 48.365, lon: 10.885 } }, ab - 10 * 60_000),
  ], [true, false, false]);
  pruefe('Linie für die MVG: "Bus 182" wird "182"',
    [LiveTracker.mvgLine(u6), LiveTracker.mvgLine({ name: 'Bus 182', line: '' })], ['U6', '182']);
  const dbLauf = { hasRealtime: false, stops: [
    { id: '700001', name: 'Garching', departure: '2026-11-10T12:06:00+01:00' },
    { id: '624759', name: 'Kieferngarten', arrival: '2026-11-10T12:17:00+01:00', departure: '2026-11-10T12:17:00+01:00' },
    { id: '638143', name: 'Freimann', arrival: '2026-11-10T12:19:00+01:00', departure: '2026-11-10T12:19:00+01:00' },
    { id: '638145', name: 'Odeonsplatz', arrival: '2026-11-10T12:30:00+01:00', departure: '2026-11-10T12:30:00+01:00' },
    { id: '700009', name: 'Goetheplatz', arrival: '2026-11-10T12:36:00+01:00' },
  ] };
  const mvgLauf = { hasRealtime: true, delay: 2, stops: [
    { departureReal: '2026-11-10T12:19:00+01:00', platform: '2' }, { arrivalReal: null },
  ] };
  const zusammen = LiveTracker.withMvgRealtime(dbLauf, u6, mvgLauf);
  const hm = (iso) => (iso ? new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }) : null);
  pruefe('MVG-Echtzeit im DB-Lauf: Einstieg gemeldet, dazwischen verschoben, davor und danach Fahrplan', [
    zusammen.hasRealtime, hm(zusammen.stops[1].departureReal), zusammen.stops[1].platform,
    hm(zusammen.stops[2].arrivalReal), hm(zusammen.stops[3].arrivalReal),
    zusammen.stops[0].departureReal ?? null, zusammen.stops[4].arrivalReal ?? null,
  ], [true, '12:19', '2', '12:21', '12:32', null, null]);
}

// ---------------------------------------------------------------------
console.log('\nStreckenverlauf aus dem Zuglauf');
{
  const { legGeometryFromRun } = await import('../public/assets/js/map.js');
  const run = { geometry: [[48.0, 11.6], [48.1, 11.5], [48.14, 11.56], [48.2, 11.3], [48.3, 11.0], [48.365, 10.886], [48.5, 10.5]] };
  const leg = zug({ stops: [{ lat: 48.14, lon: 11.558 }, { lat: 48.365, lon: 10.885 }] });
  pruefe('Teilstück München-Augsburg aus dem ganzen Lauf', legGeometryFromRun(leg, run),
    [[48.14, 11.56], [48.2, 11.3], [48.3, 11.0], [48.365, 10.886]]);
  pruefe('Halt weit neben der Linie: kein Schnitt',
    legGeometryFromRun(zug({ stops: [{ lat: 47.0, lon: 8.5 }, { lat: 48.365, lon: 10.885 }] }), run), null);
}

// ---------------------------------------------------------------------
console.log('\nGemerkte Reisen - wann ist eine vorbei?');
{
  const { isPast, arrivalOf } = await import('../public/assets/js/trips.js');
  const jetzt = Date.parse('2026-09-24T12:00:00+02:00');
  const reise = (arrival, arrivalReal) => ({ journey: { arrival, arrivalReal } });
  pruefe('vor einer Minute angekommen: noch nicht vorbei', isPast(reise('2026-09-24T11:59:00+02:00'), jetzt), false);
  pruefe('vor einer Stunde angekommen: vorbei', isPast(reise('2026-09-24T11:00:00+02:00'), jetzt), true);
  pruefe('nach Plan vorbei, mit einer Stunde Verspätung unterwegs: nicht vorbei',
    isPast(reise('2026-09-24T11:00:00+02:00', '2026-09-24T12:00:00+02:00'), jetzt), false);
  pruefe('früher angekommen zählt nicht als später',
    arrivalOf(reise('2026-09-24T11:00:00+02:00', '2026-09-24T10:55:00+02:00')), Date.parse('2026-09-24T11:00:00+02:00'));
  const da = (real) => ({ ...reise('2026-09-24T12:00:00+02:00', real), arrived: true });
  pruefe('gemeldet angekommen: nach fünf Minuten vergangen, auch früher als geplant',
    [isPast(da('2026-09-24T11:57:00+02:00'), jetzt), isPast(da('2026-09-24T11:54:00+02:00'), jetzt)], [false, true]);
}

// ---------------------------------------------------------------------
console.log('\nZugpfeil - Fahrtrichtung');
{
  const { kursBei, messen } = await import('../public/assets/js/live/glide.js');
  // Erst nach Norden, dann nach Osten.
  const ecke = messen([[47.0, 8.0], [47.1, 8.0], [47.1, 8.2]]);
  const grad = (s, m) => Math.round(kursBei(ecke, s, m));
  pruefe('nach Norden, an der Ecke schräg, nach Osten', [grad(2000), grad(ecke.bei[1], 100), grad(ecke.laenge - 500)], [0, 45, 90]);
  pruefe('am Anfang nach vorn, am Ende wie angekommen', [grad(0), grad(ecke.laenge)], [0, 90]);
  const kopf = messen([[47.0, 8.0], [47.1, 8.0], [47.0, 8.0]]);
  pruefe('Kopfbahnhof: dorthin, wo es weitergeht', Math.round(kursBei(kopf, kopf.bei[1], 100)), 180);
}

// ---------------------------------------------------------------------
console.log('\nWagenreihung — Sektoren kurz');

{
  const { sectorRange } = await import('../public/assets/js/render.js');
  const alle = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((name) => ({ name }));
  pruefe('zusammenhängend', sectorRange(['C', 'A', 'B', 'B'], alle), 'A–C');
  pruefe('mit Lücke', sectorRange(['A', 'D', 'E'], alle), 'A, D–E');
  pruefe('leer', sectorRange([], alle), '');
}

// ---------------------------------------------------------------------
console.log('\nBritische Preise — der britische Teil');

{
  const { britishPart } = await import('../public/assets/js/render.js');
  const halt = (id, name, lat, lon, country) => ({ id, name, lat, lon, country });
  // Eurostar Brüssel - London, dann Great Northern nach Cambridge.
  const reise = { legs: [
    { mode: 'train', departure: 'x', from: halt('8814001', 'Bruxelles-Midi', 50.83, 4.33, 'be'),
      stops: [{ ...halt('7000270', 'Ebbsfleet', 51.44, 0.32, 'gb'), departure: 'z' }], to: halt('7001424', 'London St Pancras', 51.5318, -0.1267, 'gb') },
    { mode: 'walk', from: {}, to: {} },
    { mode: 'train', departure: 'y', from: halt('7001370', 'London Kings Cross', 51.531273, -0.123233, 'gb'),
      stops: [], to: halt('7000431', 'Cambridge', 52.194076, 0.137499, 'gb') },
  ] };
  const teil = britishPart(reise);
  pruefe('vom ersten britischen Halt mit Abfahrt bis zum letzten, als Lage',
    [teil?.fromName, teil?.toName, teil?.to, teil?.whole], ['Ebbsfleet', 'Cambridge', '52.194076,0.137499', false]);
  pruefe('ohne zwei britische Halte: nichts',
    britishPart({ legs: [{ mode: 'train', departure: 'x', from: halt('8000105', 'Frankfurt', 50.1, 8.6, 'de'), stops: [], to: halt('7001424', 'London St Pancras', 51.53, -0.12, 'gb') }] }), null);
}

// ---------------------------------------------------------------------
console.log('\nAbfahrtstafel — Filtergruppen');

{
  const { groupOf } = await import('../public/assets/js/board.js');
  pruefe('ICE → Fernverkehr', groupOf({ category: 'ICE', trainNumber: '722' }), 'fern');
  pruefe('HAFAS-S-Bahn "DB" mit Linie S1 → S-Bahn', groupOf({ category: 'DB', line: 'S1' }), 'S');
  pruefe('MVG-U-Bahn → U-Bahn', groupOf({ category: 'U', line: 'U5' }), 'U');
  pruefe('RB16 → Regional', groupOf({ category: 'RB', line: 'RB16' }), 'regio');
  pruefe('Tram 19 → Tram', groupOf({ category: 'Tram', line: '19' }), 'Tram');
}

// ---------------------------------------------------------------------
console.log('\nAdressen und Fußwege');
{
  pruefe('Meter unter einem Kilometer, auf zehn gerundet', formatMeters(447), '450 m');
  pruefe('ab einem Kilometer mit Komma', formatMeters(1234), '1,2 km');
  pruefe('ohne Länge nichts', formatMeters(null), '');
  pruefe('Gehzeit und Länge, geschätztes mit "ca."',
    walkText({ durationMin: 6, distance: 420, distanceEstimated: true }), '6 Min · ca. 420 m');
  pruefe('geschätzte Gehzeit ebenso',
    walkText({ durationMin: 3, durationEstimated: true }), 'ca. 3 Min');

  const reise = { legs: [
    { mode: 'walk', changesPlace: true, from: { name: 'Leopoldstraße 50', lat: 48.158, lon: 11.5848 },
      to: { name: 'Giselastraße', lat: 48.1565, lon: 11.5845 }, durationMin: 4 },
    zug({ category: 'U', line: 'U6', stops: [{ name: 'Giselastraße', lat: 48.1565, lon: 11.5845 }, { name: 'Marienplatz', lat: 48.137, lon: 11.575 }] }),
    // Umstieg am selben Halt: keine Linie auf der Karte.
    { mode: 'walk', changesPlace: false, from: { name: 'Marienplatz', lat: 48.137, lon: 11.575 }, to: { name: 'Marienplatz', lat: 48.1372, lon: 11.5752 } },
    // Ohne Koordinaten am Ende: ebenfalls nicht zeichnen.
    { mode: 'walk', changesPlace: true, from: { name: 'Marienplatz', lat: 48.137, lon: 11.575 }, to: { name: 'Rathaus' } },
  ] };
  const wege = walksOf(reise);
  pruefe('nur Fußwege mit Ortswechsel und beiden Enden', wege.length, 1);
  pruefe('ohne Linie vom Fahrplan: die Luftlinie', wege[0].exact, false);
  reise.legs[0].geometry = [[48.158, 11.5848], [48.1572, 11.5847], [48.1565, 11.5845]];
  pruefe('mit Linie: der Weg auf der Straße', walksOf(reise)[0].points.length, 3);

  pruefe('Adresse ist kein Bahnhof', isStation({ id: 'A=2@O=X@X=1@Y=2@', name: 'X', kind: 'address' }), false);
  pruefe('aus einem Link nur die Kennung: trotzdem erkannt', isStation({ id: 'A=4@O=Arena@X=1@Y=2@', name: 'Arena' }), false);
  pruefe('EVA-Nummer ist ein Bahnhof', isStation({ id: '8000261', name: 'München Hbf' }), true);
  pruefe('MVG-Halt ist ein Bahnhof', isStation({ id: 'mvg:de:09162:2', name: 'Marienplatz' }), true);
}

console.log('\nLive-Karte — U-Bahn und Tram nach Fahrplan');
{
  const verfolgt = { category: 'U', line: 'U3', name: 'U3', trainNumber: '' };
  const plan = { category: 'U', line: 'U3', name: 'U3', trainNumber: '', source: 'mvg-plan', jid: 'mvgplan:1:20260926:3600' };
  pruefe('eine gerechnete U3 ist nie "der verfolgte Zug"', sameTrain(verfolgt, plan), false);
  pruefe('HAFAS-Züge weiter über den Namen', sameTrain({ category: 'S', name: 'S1' }, { category: 'S', name: 'S1' }), true);
  pruefe('ohne HTTPS: Hinweis auf https://', geoErrorText(null).includes('https://'), true);
  pruefe('abgelehnt: Weg zur Freigabe genannt', /erlauben|Ortungsdienste/i.test(geoErrorText({ code: 1 })), true);
}

console.log('\nMVG-Meldungen — gilt sie für diese Fahrt?');
{
  // Die Sperrung "Nacht 12./13.10.", veröffentlicht ab 28.09.
  const m = { validFrom: '2026-09-28T21:20:00+02:00', validTo: '2026-10-13T04:40:00+02:00',
    incidents: [{ from: '2026-10-12T21:20:00+02:00', to: '2026-10-13T04:40:00+02:00' }] };
  const t = (iso) => Date.parse(iso);
  pruefe('Fahrt heute: nicht betroffen', affectsWindow(m, t('2026-09-29T06:00:00+02:00'), t('2026-09-29T08:00:00+02:00')), false);
  pruefe('Fahrt in der Sperrnacht: betroffen', affectsWindow(m, t('2026-10-12T23:00:00+02:00'), t('2026-10-13T00:30:00+02:00')), true);
  pruefe('ohne Zeiträume: das Veröffentlichungsfenster', affectsWindow({ validFrom: m.validFrom, validTo: m.validTo },
    t('2026-09-29T06:00:00+02:00'), t('2026-09-29T08:00:00+02:00')), true);
  pruefe('Ticker: "ab 12.10. 21:20"', upcomingFrom(m, t('2026-09-29T06:00:00+02:00')), '12.10. 21:20');
  pruefe('Ticker: in der Sperrnacht ohne "ab"', upcomingFrom(m, t('2026-10-12T23:00:00+02:00')), null);
}

console.log('\nImporte — benutzt, aber nicht geholt?');

// ZWEIMAL ist genau dieser Fehler durchgerutscht: `sameTrain` und
// `snapToLine` wurden in live.js benutzt, ohne importiert zu sein. Beides
// fiel beim Laden nicht auf — ESM meckert nur bei einem kaputten Import,
// nicht bei einem fehlenden —, und `node --check` sieht es nie. Der Aufruf
// stand jeweils in einem Zweig, den man nur unterwegs im Zug erreicht.
//
// Statt darauf zu hoffen, dass jeder Zweig einen Test bekommt, prüft das
// hier die Regel selbst: Was ein Nachbarmodul exportiert und hier als
// nacktes Wort vorkommt, muss auch importiert sein.
{
  const { readFileSync, readdirSync } = await import('node:fs');
  const wurzel = new URL('../public/assets/js/', import.meta.url);
  const dateien = [
    ...readdirSync(wurzel).filter((f) => f.endsWith('.js')).map((f) => f),
    ...readdirSync(new URL('data/', wurzel)).filter((f) => f.endsWith('.js')).map((f) => 'data/' + f),
  ];

  const quelle = Object.fromEntries(dateien.map((f) =>
    [f, readFileSync(new URL(f, wurzel), 'utf8')]));

  // Was exportiert jedes Modul?
  const exporte = {};
  for (const [f, txt] of Object.entries(quelle)) {
    exporte[f] = [...txt.matchAll(/^export\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)/gm)]
      .map((m) => m[1]);
  }

  const fehlend = [];
  for (const [f, txt] of Object.entries(quelle)) {
    // Kommentare raus, sonst zählt Prosa als Benutzung.
    const code = txt.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?<!:)\/\/.*$/gm, '');
    const importiert = new Set(
      [...code.matchAll(/import\s*\{([^}]*)\}/g)]
        .flatMap((m) => m[1].split(',').map((x) => x.trim().split(/\s+as\s+/).pop()))
    );

    for (const [andere, namen] of Object.entries(exporte)) {
      if (andere === f) continue;
      for (const name of namen) {
        if (importiert.has(name)) continue;
        // Als nacktes Wort benutzt (nicht nach einem Punkt)?
        if (!new RegExp(`(?<![.\\w$])${name}\\s*\\(`).test(code)) continue;
        // Lokal selbst definiert? Dann ist es ein anderes Ding.
        if (new RegExp(`(?:function|const|let|var|class)\\s+${name}\\b`).test(code)) continue;
        fehlend.push(`${f}: ${name} (aus ${andere})`);
      }
    }
  }
  pruefe('jedes benutzte Modul-Export ist auch importiert', fehlend, []);
}

// ---------------------------------------------------------------------
console.log('\nAnschluss im Taktverkehr - die naechste Fahrt derselben Linie');
{
  const { rank } = await import('../public/assets/js/scoring.js');

  pruefe('Linie aus `line`', lineKey({ line: 'U 6', name: 'irgendwas' }), 'u6');
  pruefe('ersatzweise aus dem Namen', lineKey({ line: '', name: 'S 3' }), 's3');
  pruefe('Gattung zaehlt NICHT als Linie', lineKey({ line: '', name: '', category: 'S' }), '');

  const tafel = [
    // Die Bahn, die man gerade erreicht - darf nicht ihre eigene Nachfolgerin sein.
    { line: 'U6', direction: 'Klinikum Grosshadern', planned: '2026-10-04T14:11:00+02:00', real: null, delay: null },
    // Gegenrichtung.
    { line: 'U6', direction: 'Garching-Forschungszentrum', planned: '2026-10-04T14:13:00+02:00', real: null, delay: null },
    // Fremde Linie.
    { line: '293', direction: 'Klinikum Grosshadern', planned: '2026-10-04T14:14:00+02:00', real: null, delay: null },
    // Die richtige, mit Leerzeichen geschrieben und selbst verspaetet.
    { line: 'U 6', direction: 'Klinikum Grosshadern', planned: '2026-10-04T14:16:00+02:00', real: '2026-10-04T14:17:00+02:00', delay: 1 },
    { line: 'U6', direction: 'Klinikum Grosshadern', planned: '2026-10-04T14:21:00+02:00', real: null, delay: null },
  ];
  const u6 = { line: 'U6', name: 'U6', direction: 'Klinikum Grosshadern', departure: '2026-10-04T14:11:00+02:00' };

  const naechste = nextOnLine(u6, tafel);
  pruefe('naechste U6: Ist-Zeit, Verspaetung und Abstand',
    [naechste.real, naechste.delay, naechste.laterMin],
    ['2026-10-04T14:17:00+02:00', 1, 6]);

  pruefe('leere Tafel: kein Treffer', nextOnLine(u6, []), null);
  pruefe('nur die eigene Fahrt: kein Treffer', nextOnLine(u6, [tafel[0]]), null);
  pruefe('nur Gegenrichtung und fremde Linie: kein Treffer',
    nextOnLine(u6, [tafel[1], tafel[2]]), null);
  pruefe('ohne Linienkennung: kein Treffer',
    nextOnLine({ ...u6, line: '', name: '' }, tafel), null);
  pruefe('ohne Abfahrtszeit: kein Treffer',
    nextOnLine({ ...u6, departure: '' }, tafel), null);

  // Nennt die Tafel keine Richtung, darf sie trotzdem zaehlen - sonst
  // faende man an Quellen ohne Richtungsangabe nie etwas.
  pruefe('Tafel ohne Richtungsangabe zaehlt mit',
    nextOnLine(u6, [{ line: 'U6', direction: '', planned: '2026-10-04T14:16:00+02:00' }])?.laterMin, 5);

  // DER GEMELDETE FALL: U6 -> Bus 181 an der Studentenstadt. Die DB schreibt
  // die Richtung mit "via …", die MVG-Tafel ohne - frueher fand sich kein
  // naechster Bus, und es stand "kein Anschluss" da, obwohl er alle sieben
  // Minuten faehrt.
  const bus181 = { category: 'Bus', line: '181', name: 'Bus 181',
    direction: 'Wallnerstraße via Bayerischer Rundunk', departure: '2026-10-19T16:53:00+02:00' };
  const tafel181 = [
    { line: '181', direction: 'Wallnerstraße', planned: '2026-10-19T16:53:00+02:00' },
    { line: '177', direction: 'Petuelring', planned: '2026-10-19T16:55:00+02:00' },
    { line: '181', direction: 'Wallnerstraße', planned: '2026-10-19T16:59:00+02:00' },
  ];
  pruefe('Richtung mit "via": naechster 181 in 6 min', nextOnLine(bus181, tafel181)?.laterMin, 6);
  pruefe('"Bus 181" und "181" sind dieselbe Linie',
    nextOnLine({ ...bus181, line: 'Bus 181' }, tafel181)?.laterMin, 6);
  pruefe('Schreibweisen der Richtung', [
    sameDirection('Garching, Forschungszentrum', 'Garching-Forschungszentrum'),
    sameDirection('Klinikum Großhadern', 'Klinikum Grosshadern'),
    sameDirection('Wallnerstraße, München', 'Wallnerstraße'),
    sameDirection('Klinikum Großhadern', 'Garching-Forschungszentrum'),
  ], [true, true, true, false]);
  pruefe('Verkehrsmittelwort nur vor Ziffern abgeschnitten', [
    sameLine({ line: 'STR 17' }, { line: '17' }),
    sameLine({ line: 'U6' }, { line: '6' }),
    sameLine({ line: 'X36' }, { line: '36' }),
  ], [true, false, false]);

  // ---- Sortierung der Trefferliste --------------------------------
  const fahrt = (id, abfahrt, dauer, umstiege, preis) => ({
    id, departure: `2026-10-04T${abfahrt}:00+02:00`, arrival: `2026-10-04T${abfahrt}:00+02:00`,
    durationMin: dauer, changes: umstiege,
    price: preis === null ? null : { amount: preis, currency: 'EUR' },
    legs: [{ mode: 'train', category: 'ICE', trainNumber: String(id), durationMin: dauer, stops: [] }],
  });
  const liste = [
    fahrt(1, '12:00', 300, 1, 99),
    fahrt(2, '08:15', 420, 3, 39),
    fahrt(3, '10:30', 280, 0, null),
    fahrt(4, '09:00', 310, 1, 39),
    fahrt(5, '14:45', 260, 0, 150),
  ];
  const ids = (sort, mode = 'normal') =>
    rank(liste, { sort, mode, modelPrefs: {}, routePrefs: {}, speedWeight: 0 }).map((e) => e.journey.id);

  pruefe('nach Abfahrt: chronologisch', ids('departure'), [2, 4, 3, 1, 5]);
  pruefe('nach Preis: guenstigste zuerst, ohne Preis ans Ende', ids('price'), [2, 4, 1, 5, 3]);
  pruefe('bei gleichem Preis entscheidet die fruehere Abfahrt',
    ids('price').slice(0, 2), [2, 4]);
  pruefe('ausdrueckliche Sortierung schlaegt den Nerd-Modus',
    ids('price', 'nerd'), ids('price'));
  pruefe('und sie gruppiert dann nicht nach Routenvarianten',
    rank(liste, { sort: 'price', mode: 'nerd', modelPrefs: {}, routePrefs: {}, speedWeight: 0 })
      .some((e) => e.group), false);
  pruefe('ohne ausdrueckliche Sortierung gruppiert der Nerd-Modus weiter',
    rank(liste, { sort: 'smart', mode: 'nerd', modelPrefs: {}, routePrefs: {}, speedWeight: 0 })
      .some((e) => e.group), true);
  pruefe('leere Liste bleibt leer',
    rank([], { sort: 'price', mode: 'normal', modelPrefs: {}, routePrefs: {}, speedWeight: 0 }), []);

  // Mindestspanne: sechs Minuten wiegen nicht mehr so schwer wie 30 €.
  // Ohne sie standen beide Verbindungen exakt gleich (je 0,4 Punkte).
  const normal = (l) =>
    rank(l, { sort: 'smart', mode: 'normal', modelPrefs: {}, routePrefs: {}, speedWeight: 0 }).map((e) => e.journey.id);
  pruefe('6 Minuten schneller schlaegt nicht 30 € billiger',
    normal([fahrt(1, '08:00', 240, 1, 69), fahrt(2, '08:10', 246, 1, 39)]), [2, 1]);
  // Ohne Preis zaehlt die Mitte der echten Preise, nicht pauschal 0,5 -
  // das waere mit Mindestspanne schlechter als beide echten Preise.
  pruefe('ohne Preis landet zwischen guenstig und teuer',
    normal([fahrt(1, '08:00', 240, 1, 55), fahrt(2, '08:00', 240, 1, null), fahrt(3, '08:00', 240, 1, 50)]),
    [3, 2, 1]);
}

// ---------------------------------------------------------------------
console.log('\nGeschaetzte Strecken - Tempo aus dem Streckenverlauf');
{
  const { autoRoutesOf } = await import('../public/assets/js/data/routes.js');
  const abschnitt = (geometry) => ({
    legs: [{
      mode: 'train', durationMin: 60, geometry,
      stops: [{ name: 'Nirgendwo Nord', lat: 47, lon: 10 }, { name: 'Nirgendwo Süd', lat: 47, lon: 11 }],
    }],
  });
  const ohne = autoRoutesOf(abschnitt(undefined))[0]?.route;
  const mit = autoRoutesOf(abschnitt([[47, 10], [47.5, 10.5], [47, 11]]))[0]?.route;

  pruefe('ohne Verlauf: Luftlinie zwischen den Halten', ohne?.note.includes('Luftlinie'), true);
  pruefe('mit Verlauf: Laenge entlang der Polylinie', mit?.note.includes('Streckenverlauf'), true);
  pruefe('der Umweg macht den Zug schneller, nicht langsamer', mit?.speed > ohne?.speed, true);
}

// ---------------------------------------------------------------------
console.log('\nNachladen - jede Abfrage genau einmal');
{
  const { pendingLoads } = await import('../public/assets/js/prefetch.js');

  const halt = (id) => ({ id, name: id, lat: 48, lon: 11 });
  const zug = (o) => ({
    mode: 'train', category: 'ICE', line: '', name: 'ICE 1', trainNumber: '1',
    from: halt('A'), to: halt('B'), departure: '2026-10-04T10:00:00+02:00', ...o,
  });
  const reise = (legs) => ({ journey: { legs } });

  // Ein knapper Umstieg auf einen ICE -> ganze Ersatzverbindung.
  const fern = zug({ transferMin: 2 });
  // Derselbe knappe Umstieg auf eine U-Bahn -> Abfahrtstafel.
  const takt = zug({ category: 'U', line: 'U6', name: 'U6', transferMin: 2 });
  // Ausfall zaehlt unabhaengig von der Umsteigezeit.
  const aus = zug({ cancelled: true, transferMin: 30 });
  // Reichlich Umsteigezeit -> gar nichts.
  const ruhig = zug({ transferMin: 20 });

  const liste = [reise([zug({}), fern]), reise([zug({}), takt]),
                 reise([zug({}), aus]), reise([zug({}), ruhig])];

  const arten = (sicht) => pendingLoads(liste, sicht).map((j) => j.kind);

  pruefe('je Umstiegsart der richtige Weg',
    arten(4), ['nextConnection', 'nextOnLine', 'replacements']);

  // DER FEHLER, DEN ES ZU FANGEN GILT: das Nachladen endet mit draw(), und
  // draw() ruft das Nachladen wieder auf. Wer einen Zustandsmerker vergisst,
  // baut damit eine Endlosschleife - gemessen 77 Abfragen fuer eine
  // Umsteigestation.
  for (const job of pendingLoads(liste, 4)) {
    job.leg[job.kind === 'nextOnLine' ? 'nextOnLineState' : 'fallbackState'] = 'loading';
  }
  pruefe('zweiter Durchlauf fragt nichts erneut', pendingLoads(liste, 4), []);

  // Auch 'done', 'error' und 'skipped' gelten als erledigt.
  for (const [zustand, leg] of [['done', fern], ['error', aus], ['skipped', takt]]) {
    leg.fallbackState = undefined;
    leg.nextOnLineState = undefined;
    leg[leg === takt ? 'nextOnLineState' : 'fallbackState'] = zustand;
  }
  pruefe('erledigte Zustaende sperren ebenfalls', pendingLoads(liste, 4), []);

  // Eingeklappte Treffer kosten nichts.
  for (const leg of [fern, takt, aus]) { leg.fallbackState = undefined; leg.nextOnLineState = undefined; }
  pruefe('nur die sichtbaren Treffer werden geladen', arten(1), ['nextConnection']);
  pruefe('nichts sichtbar, nichts geladen', arten(0), []);

  // Ein Abschnitt ohne Haltestellen-Kennung laesst sich nicht abfragen.
  const ohneId = zug({ transferMin: 2, from: { id: '', name: '?' } });
  pruefe('ohne Halt-Kennung kein Nachladen', pendingLoads([reise([zug({}), ohneId])], 1), []);

  // Im Takt wird auch bei null Minuten und bei gekappter Echtzeit-Luecke
  // nachgeschaut - genau dann will man wissen, wann der naechste Bus kommt.
  // Im Fernverkehr ist null Minuten ein Datenfehler und bleibt ohne Abfrage.
  const taktNull = zug({ category: 'Bus', line: '181', name: 'Bus 181', transferMin: 0 });
  const taktGekappt = zug({ category: 'Bus', line: '181', name: 'Bus 181', transferMin: 8, transferMinLive: -2 });
  const fernNull = zug({ transferMin: 0 });
  pruefe('Takt: auch bei 0 min und gekappter Luecke',
    pendingLoads([reise([zug({}), taktNull]), reise([zug({}), taktGekappt]), reise([zug({}), fernNull])], 3)
      .map((j) => j.kind), ['nextOnLine', 'nextOnLine']);

  // Ohne Ziel am letzten Abschnitt ist die Reise unbrauchbar.
  pruefe('ohne Ziel kein Nachladen',
    pendingLoads([reise([zug({ to: { id: '' } })])], 1), []);
}

// ---------------------------------------------------------------------
console.log('\nUmstieg - Risiko nach der Pünktlichkeit des Zubringers');
{
  const { missChance, pendingLoads, RISK_SHOW } = await import('../public/assets/js/prefetch.js');
  const ec = { mode: 'train', category: 'EC', trainNumber: '98', from: { id: 'M' }, to: { id: 'Z' } };
  const ir = (transferMin, o = {}) => ({ mode: 'train', category: 'IR', trainNumber: '1986', transferMin,
    from: { id: '8503000' }, to: { id: 'B' }, departure: '2026-10-22T20:36:00+02:00', ...o });
  const reise = (anschluss, rate) => ({ legs: [ec, { mode: 'walk' }, anschluss],
    history: { 'EC 98': { rate, avg: 9, source: 'baseline' } } });
  const p = (r, l) => Math.round(missChance(r, l).chance * 100);

  const unzuverlaessig = ir(8);
  pruefe('8 min nach einem EC mit 60 % Pünktlichkeit: rund 40 %, also wackelig',
    [p(reise(unzuverlaessig, 0.6), unzuverlaessig), missChance(reise(unzuverlaessig, 0.6), unzuverlaessig).chance >= RISK_SHOW],
    [40, true]);
  const lang = ir(20);
  pruefe('20 min nach einem verlässlichen Zug: kaum Risiko', p(reise(lang, 0.92), lang) < 5, true);
  const kurz = ir(3);
  pruefe('3 min sind auch nach einem verlässlichen Zug wackelig', p(reise(kurz, 0.92), kurz) > 50, true);
  const mitEchtzeit = ir(8, { transferMinLive: -2 });
  pruefe('laut Echtzeit schon weg: sicher weg', missChance(reise(mitEchtzeit, 0.9), mitEchtzeit).chance, 1);
  pruefe('ohne Statistik keine Schätzung', missChance({ legs: [ec, ir(8)] }, ir(8)), null);

  const { reliabilityOf } = await import('../public/assets/js/prefetch.js');
  const r1 = reliabilityOf(reise(unzuverlaessig, 0.6));
  pruefe('Klappt-Zahl: ein wackeliger Umstieg (40 % weg) gibt rund 60 %',
    [Math.round(r1.p * 100), r1.estimate, r1.parts.length], [60, false, 1]);
  pruefe('Klappt-Zahl: direkt und ohne Ausfalldaten gibt es keine', reliabilityOf({ legs: [ec] }), null);
  const ausfall = { legs: [ec], history: { 'EC 98': { rate: 0.9,
    days: [...Array(9)].map((_, i) => ({ d: `2026-11-0${i + 1}`, v: 0 })).concat([{ d: '2026-11-10', x: true }, { d: '2026-11-11', nf: true }]) } } };
  pruefe('Klappt-Zahl: 1 Ausfall an 10 Tagen (nf zählt nicht) gibt 90 %',
    Math.round(reliabilityOf(ausfall).p * 100), 91);
  pruefe('Klappt-Zahl: Taktumstiege zählen nicht',
    reliabilityOf(reise(unzuverlaessig, 0.6), () => true), null);
  pruefe('Klappt-Zahl: ohne Statistik geschätzt',
    reliabilityOf({ legs: [ec, ir(8)] }).estimate, true);

  // Am Ziel pünktlich, am Umstiegsbahnhof Z (EVA 8000013) oft 10 min zu spät.
  const tag = (d, v) => ({ d: `2026-11-${d}`, v });
  const zielGut = [tag(10, 0), tag(11, 0), tag(12, 1), tag(13, 0)];
  const haltSchlecht = [tag(10, 10), tag(11, 12), tag(12, 2), tag(13, 11)];
  const mitHalt = (stops) => ({ legs: [{ ...ec, to: { id: '08000013' } }, ir(8)],
    history: { 'EC 98': { rate: 0.9, days: zielGut, stops } } });
  const mc = (j) => missChance(j, j.legs[1]);
  pruefe('Tage am Umstiegsbahnhof zählen vor den Tagen am Ziel',
    [mc(mitHalt({ 8000013: haltSchlecht })).days, mc(mitHalt({})).days],
    [{ n: 4, ok: 1, atStop: true }, { n: 4, ok: 4, atStop: false }]);

  // Die Tage kommen erst beim Öffnen: gefragt wird je Zubringer mit Statistik, einmal.
  const { fehlendeUmstiegstage, ladeUmstiegstage } = await import('../public/assets/js/umstiegstage.js');
  const { api } = await import('../public/assets/js/api.js');
  pruefe('Umstiegstage: fehlen für deutsche Umstiege mit Statistik, sonst nicht',
    [mitHalt(undefined), mitHalt({ 8000013: haltSchlecht }), { ...mitHalt(undefined), history: {} }]
      .map((j) => fehlendeUmstiegstage(j).map((w) => `${w.zug} ${w.eva}`)),
    [['EC 98 8000013'], [], []]);
  let anfragen = 0;
  const echt = api.umstiegstage;
  api.umstiegstage = async () => { anfragen++; if (anfragen === 1) throw new Error('weg'); return { stops: { 'EC 98': { 8000013: haltSchlecht } } }; };
  const a = mitHalt(undefined);
  const b = mitHalt(undefined);
  const dazu = [await ladeUmstiegstage(a), await ladeUmstiegstage(a), await ladeUmstiegstage(b)];
  api.umstiegstage = echt;
  pruefe('Umstiegstage: nach einem Fehler noch einmal, danach aus dem Speicher',
    [dazu, anfragen, mc(b).days], [[false, true, true], 2, { n: 4, ok: 1, atStop: true }]);

  // Weg laut Wegenetz des Bahnhofs (DELFI) statt pauschal zwei Minuten.
  const { setTransferPace } = await import('../public/assets/js/prefetch.js');
  const weit = ir(8, { transferWalkSec: 375 }); // 5 min, wenn man eilt
  const nah = ir(8);
  pruefe('5 min Weg laut Wegenetz machen 8 min wackeliger als 2 min pauschal',
    [missChance(reise(weit, 0.8), weit).walkMin, missChance(reise(nah, 0.8), nah).walkMin,
      p(reise(weit, 0.8), weit) > p(reise(nah, 0.8), nah)], [5, 2, true]);
  setTransferPace(1.6);
  pruefe('langsames Gehtempo verlängert den Weg', missChance(reise(weit, 0.8), weit).walkMin, 8); // 375 × 1,6 × 0,8 s
  setTransferPace(1);

  const r = reise(ir(8), 0.6);
  pruefe('wackelige 8 Minuten laden die nächsten Möglichkeiten nach',
    pendingLoads([{ journey: r }], 1).map((j) => j.kind), ['nextConnection']);
  const r2 = reise(ir(8), 0.97);
  const { umstiegKnapp } = await import('../public/assets/js/prefetch.js');
  const takt = { mode: 'train', category: 'S', line: 'S36', trainNumber: '1', from: { id: '8500329' }, to: { id: 'z' },
    transferMin: 7, transferRisk: 'tight', departure: '2026-12-22T09:16:00+01:00' };
  const s36 = { legs: [{ mode: 'train', category: 'S', line: 'S27', trainNumber: '2', from: { id: 'a' }, to: { id: '8500329' } }, takt] };
  pruefe('S-Bahn mit 7 Minuten: wer "wird geprüft" zeigt, fragt auch',
    [umstiegKnapp(s36, takt), pendingLoads([{ journey: s36 }], 1).map((j) => j.kind)], [true, ['nextOnLine']]);
  pruefe('verlässliche 8 Minuten laden nichts', pendingLoads([{ journey: r2 }], 1), []);
}

// ---------------------------------------------------------------------
console.log('\nWetter je Zug: Ein-, Ausstieg und Halte');
{
  const { legWeatherPoints } = await import('../public/assets/js/render.js');
  const jetzt = Date.parse('2026-12-05T08:00:00+01:00');
  const h = (name, lat, an, ab) => ({ name, lat, lon: 10, arrival: an, departure: ab });
  const leg = { mode: 'train', departure: '2026-12-05T09:02:00+01:00', arrival: '2026-12-05T11:10:00+01:00',
    from: { name: 'A', lat: 48.0, lon: 10 }, to: { name: 'Z', lat: 49.0, lon: 10 },
    stops: [h('A', 48.0, null, '2026-12-05T09:02:00+01:00'),
      ...[1, 2, 3, 4, 5, 6, 7].map((k) => h(`H${k}`, 48 + k / 10, `2026-12-05T09:${10 + k * 5}:00+01:00`, `2026-12-05T09:${11 + k * 5}:00+01:00`)),
      h('Z', 49.0, '2026-12-05T11:10:00+01:00', null)] };
  const p = legWeatherPoints(leg, jetzt);
  pruefe('höchstens sechs, Ein- und Ausstieg dabei, Ausstieg zur Ankunft',
    [p.length, p[0].name, p[5].name, p[5].iso], [6, 'A', 'Z', '2026-12-05T11:10:00+01:00']);
  pruefe('in elf Tagen: keine Vorhersage', legWeatherPoints(leg, jetzt - 11 * 86400_000).length, 0);
}

console.log('\nWettersymbol');
{
  const { wxSymbol } = await import('../public/assets/js/render.js');
  pruefe('bewölkt mit 72 % Regen zeigt Regen, bei Frost Schnee, nachts Mond',
    [wxSymbol({ icon: 'cloudy', precipitationProbability: 72, temperature: 6 }),
      wxSymbol({ icon: 'cloudy', precipitationProbability: 72, temperature: -1 }),
      wxSymbol({ icon: 'cloudy', precipitationProbability: 20 }),
      wxSymbol({ icon: 'clear-night' }), wxSymbol({ icon: 'unbekannt' })],
    ['🌧️', '🌨️', '☁️', '🌙', '🌡️']);
}

// ---------------------------------------------------------------------
console.log('\nDatum und Uhrzeit tippen, Steig beim Bus, angezeigte Minuten');
{
  const { parseDatum, parseZeit, datumMaske } = await import('../public/assets/js/app/felder.js');
  const { gleisWort } = await import('../public/assets/js/render/platform.js');
  const { minutenSpaet } = await import('../public/assets/js/live/util.js');
  const heute = new Date(2026, 11, 21, 11);
  pruefe('Datum: mit und ohne Punkte, ohne Jahr das nächste Mal, Unsinn abgelehnt',
    ['21.12.26', '21.12.2026', '221226', '2212', '20.12.', '5', '31.2.26', 'abc', ''].map((x) => parseDatum(x, heute)),
    ['2026-12-21', '2026-12-21', '2026-12-22', '2026-12-22', '2027-12-20', '2027-01-05', null, null, null]);
  pruefe('Datum: der angezeigte Text mit Wochentag lässt sich wieder lesen', parseDatum('Di., 22.12.26', heute), '2026-12-22');
  pruefe('Datum tippen: Punkte von selbst, Unmögliches und Buchstaben fallen weg',
    ['2', '21', '21.1', '21.12', '21.12.26', '211226', '21122026', '5', '5.', '21.3', '35', '21.13', '00', 'ab', '21x', '21.1x2', '21.12.267', 'Di., 22.12.26'].map(datumMaske),
    ['2', '21.', '21.1', '21.12.', '21.12.26', '21.12.26', '21.12.2026', '05.', '05.', '21.03.', '3', '21.1', '0', '', '21.', '21.12.', '21.12.26', '22.12.26']);
  pruefe('Datum tippen: nur den Tag ändern lässt Monat und Jahr stehen',
    ['3.12.26', '4.12.26', '215.12.26'].map(datumMaske), ['3.12.26', '4.12.26', '21.12.26']);
  pruefe('Uhrzeit: 8, 830, 0830, 8.30; 24:10 und 8:75 abgelehnt',
    ['8', '830', '0830', '8.30', '24:10', '8:75'].map(parseZeit), ['08:00', '08:30', '08:30', '08:30', null, null]);
  const { splitAtTrain } = await import('../public/assets/js/map.js');
  const hin = [[48, 9], [48, 9.1], [48, 9.2]];
  const weiter = [[48, 9.2], [48, 9.1], [48.1, 9.1]];
  const lang = (l) => l.map((p) => p.map(([a, b]) => `${a},${b.toFixed(2)}`).join(' '));
  let g = splitAtTrain([hin, weiter], { teil: 0, anteil: 0.7 }, [48, 9.15]);
  pruefe('verfolgte Strecke: am Zug geteilt', [lang(g.gefahren), lang(g.offen)],
    [['48,9.00 48,9.10 48,9.15'], ['48,9.15 48,9.20', '48,9.20 48,9.10 48.1,9.10']]);
  g = splitAtTrain([hin, weiter], { teil: 1, anteil: 0.2 }, [48, 9.15]);
  pruefe('Kopfbahnhof: gleiche Stelle, zweiter Zug', [lang(g.gefahren), lang(g.offen)],
    [['48,9.00 48,9.10 48,9.20', '48,9.20 48,9.15'], ['48,9.15 48,9.10 48.1,9.10']]);
  const kehre = [[48, 9], [48, 9.2], [48, 9]];
  pruefe('Kehrt der Zug mitten im Abschnitt um, zählt die Zeit',
    [0.2, 0.8].map((anteil) => splitAtTrain([kehre], { teil: 0, anteil }, [48, 9.1]).gefahren[0].length), [2, 3]);
  pruefe('vor der Fahrt, beim Umstieg, nach der Ankunft: gefahrene Abschnitte',
    [splitAtTrain([hin, weiter], { teil: 0 }, null), splitAtTrain([hin, weiter], { teil: 1 }, null),
      splitAtTrain([hin, weiter], { teil: 2 }, [48, 9])].map((x) => [x.gefahren.length, x.offen.length]),
    [[0, 2], [1, 1], [2, 0]]);
  const { hinweisKey } = await import('../public/assets/js/live/util.js');
  pruefe('Hinweis bleibt derselbe, wenn sich nur die Minuten ändern',
    [hinweisKey('Verspätungen bis zu 10 Min') === hinweisKey('Verspätungen bis zu 15 Min'),
      hinweisKey('U6: Umleitung') === hinweisKey('U6: Sperrung')], [true, false]);
  const { RouteMap } = await import('../public/assets/js/map.js');
  const karte = (tracked, zug) => RouteMap.prototype.aufStrecke.call({ tracked }, zug);
  const strecke = { geometry: [hin, weiter], fahrt: { teil: 0 }, position: {} };
  pruefe('verfolgter Zug steht auf der Linie, auf einer Umleitung und wartend nicht',
    [karte(strecke, { lat: 48.005, lon: 9.05 }).lat, karte(strecke, { lat: 48.05, lon: 9.05 }).lat,
      karte({ ...strecke, position: { waiting: true } }, { lat: 48.005, lon: 9.05 }).lat], [48, 48.05, 48.005]);
  const { monatsblatt } = await import('../public/assets/js/app/auswahl.js');
  const dez = monatsblatt(2026, 11);
  const feb = monatsblatt(2027, 1);
  pruefe('Kalenderblatt: ganze Wochen ab Montag (Dezember 2026, Februar 2027 mit genau vier)',
    [dez[0], dez.at(-1), dez.length, feb[0], feb.length], ['2026-11-30', '2027-01-03', 35, '2027-02-01', 28]);
  pruefe('Bus hält am Steig, Zug am Gleis',
    [gleisWort({ mode: 'train', category: 'Bus', line: '181' }), gleisWort({ mode: 'train', category: 'ICE', line: 'ICE 618' }), gleisWort(null, true)],
    ['Steig', 'Gl.', 'Gleis']);
  const t = (x) => Date.parse(`2026-12-21T${x}+01:00`);
  pruefe('7:59:00 geplant, 7:59:40 erwartet: 0 min, nicht +1',
    [minutenSpaet(t('07:59:00'), t('07:59:40')), minutenSpaet(t('07:59:50'), t('08:00:10'))], [0, 1]);
}

// ---------------------------------------------------------------------
console.log('\nGleis von U-Bahn und S-Bahn');
{
  const { platformText } = await import('../public/assets/js/render.js');
  const zug = (category, line) => ({ mode: 'train', category, line, name: line });
  const hbf = { name: 'München Hbf', lat: 48.14, lon: 11.56 };
  const marien = { name: 'Marienplatz', lat: 48.137, lon: 11.575 };
  pruefe('München Hbf und Marienplatz: U-Bahn 1U, S-Bahn 1S, ICE ohne Zusatz, kein doppeltes U',
    [platformText(zug('U', 'U5'), '1', hbf), platformText(zug('S', 'S3'), '1', marien), platformText(zug('ICE', 'ICE 618'), '14', hbf),
      platformText(zug('', 'U6'), '2', marien), platformText(zug('U', 'U5'), '1U', hbf)],
    ['1U', '1S', '14', '2U', '1U']);
  pruefe('Schaffhausen: S-Bahn ohne Zusatz (vorher "4CDS")',
    [platformText(zug('S', 'S64'), '4CD', { name: 'Schaffhausen', lat: 47.698, lon: 8.633 }),
      platformText(zug('S', 'S64'), '3', { name: 'Schaffhausen', lat: 47.698, lon: 8.633 })], ['4CD', '3']);
  pruefe('nur an Bahnhöfen mit U- und S-Bahn: Pasing und Stuttgart Hbf ohne',
    [platformText(zug('S', 'S3'), '8', { name: 'München-Pasing', lat: 48.15, lon: 11.46 }),
      platformText(zug('S', 'S1'), '101', { name: 'Stuttgart Hbf (tief)', lat: 48.78, lon: 9.18 }),
      platformText(zug('S', 'S1'), '1', { name: 'Stuttgart Hbf', lat: 48.78, lon: 9.18 })], ['8', '101', '1']);
  pruefe('München Ost und Neuperlach Süd: mit Zusatz',
    [platformText(zug('U', 'U5'), '2', { name: 'Ostbahnhof', lat: 48.127, lon: 11.605 }),
      platformText(zug('S', 'S7'), '1', { name: 'Neuperlach Süd', lat: 48.089, lon: 11.645 })], ['2U', '1S']);
}

// ---------------------------------------------------------------------
console.log('\nSchweizer Teil einer Verbindung');
{
  const { swissPart } = await import('../public/assets/js/render.js');
  const ec = { mode: 'train', from: { id: '8000261', name: 'München Hbf', country: 'de' }, departure: '2026-12-07T10:48:00+01:00',
    to: { id: '8503000', name: 'Zürich HB', country: 'ch' },
    stops: [{ id: '8000177', name: 'Lindau-Reutin', country: 'de', departure: '2026-12-07T12:50:00+01:00' },
      { id: '8506121', name: 'St. Margrethen SG', country: 'ch', departure: '2026-12-07T13:10:00+01:00' },
      { id: '8503000', name: 'Zürich HB', country: 'ch', departure: null }] };
  pruefe('EC München-Zürich: ab dem ersten Schweizer Halt',
    swissPart({ legs: [ec] }), { from: '8506121', to: '8503000', dep: '2026-12-07T13:10:00+01:00',
      fromName: 'St. Margrethen SG', toName: 'Zürich HB', whole: false });
  const ic = { mode: 'train', from: { id: '8503000', name: 'Zürich HB' }, to: { id: '8507000', name: 'Bern' }, departure: '2026-12-07T09:02:00+01:00', stops: [] };
  pruefe('ganz in der Schweiz: ganze Fahrt', swissPart({ legs: [ic] })?.whole, true);
  const { sbbBeiTarifen, mitSbb } = await import('../public/assets/js/render.js');
  const fragen = { loadOffers() {}, loadSwissFare() {} };
  pruefe('SBB-Preis bei den Tarifen: nur ganz in der Schweiz und mit Tarifen der DB',
    [[ic], [ec]].map((legs) => Boolean(sbbBeiTarifen({ dbRecon: 'x', legs }, fragen))).concat(Boolean(sbbBeiTarifen({ legs: [ic] }, fragen))), [true, false, false]);
  const db = [{ class: 2, name: 'Z-Pass', amount: 27.4, currency: 'EUR' }, { class: 1, name: 'Z-Pass', amount: 46.6, currency: 'EUR' }];
  const s = (klasse, name, amount, card = null) => ({ class: klasse, name, amount, currency: 'CHF', card });
  pruefe('dasselbe Billett steht einmal da, Halbtax und Sparbillett extra',
    mitSbb(db, [s(2, 'Z-Pass', 25.8), s(1, 'Z-Pass', 44), s(2, 'Z-Pass', 13, 'HTA'), s(2, 'Sparbillett', 19)])
      .map((f) => [f.class, f.name, f.amount, f.sbb?.amount ?? null, Boolean(f.nurSbb)]),
    [[2, 'Z-Pass', 27.4, 25.8, false], [1, 'Z-Pass', 46.6, 44, false], [2, 'Z-Pass', 13, 13, true], [2, 'Sparbillett', 19, 19, true]]);
  pruefe('ohne Preis der SBB bleiben die Tarife der DB unverändert', mitSbb(db, []), db);
  pruefe('ohne Schweiz: nichts', swissPart({ legs: [{ ...ec, to: { id: '8000105' }, stops: [] }] }), null);
}

// ---------------------------------------------------------------------
console.log('\nWetter - Ziel und Umstiege');
{
  const { weatherPoints } = await import('../public/assets/js/render.js');
  const jetzt = Date.parse('2026-12-04T12:00:00+01:00');
  const reise = (ankunft) => ({ legs: [
    { mode: 'train', to: { name: 'Augsburg Hbf', lat: 48.365, lon: 10.886 }, arrival: '2026-12-05T10:30:00+01:00' },
    { mode: 'walk', to: { name: 'x', lat: 1, lon: 1 }, arrival: '2026-12-05T10:35:00+01:00' },
    { mode: 'train', to: { name: 'Ulm Hbf', lat: 48.399, lon: 9.983 }, arrival: ankunft },
  ] });
  pruefe('Umstieg und Ziel, Fußweg nicht',
    weatherPoints(reise('2026-12-05T11:20:00+01:00'), jetzt).map((p) => [p.name, p.ziel]), [['Augsburg Hbf', false], ['Ulm Hbf', true]]);
  pruefe('mehr als zehn Tage voraus: nur, was in Reichweite ist',
    weatherPoints(reise('2026-12-20T11:20:00+01:00'), jetzt).map((p) => p.name), ['Augsburg Hbf']);
}

// ---------------------------------------------------------------------
console.log('\nReisen merken - dieselbe Fahrt wiedererkennen');
{
  const { tripKey } = await import('../public/assets/js/trips.js');
  const fahrt = (abfahrt, zuege, fuss = false) => ({
    departure: abfahrt,
    legs: [
      ...(fuss ? [{ mode: 'walk' }] : []),
      ...zuege.map(([category, trainNumber]) => ({ mode: 'train', category, trainNumber })),
    ],
  });
  const a = fahrt('2026-10-24T09:05:00+02:00', [['ICE', '724'], ['RE', '4057']]);
  pruefe('gleiche Abfahrt und Züge: dieselbe Reise, auch aus einer neuen Suche',
    tripKey(a) === tripKey(structuredClone(a)), true);
  pruefe('Fußweg am Anfang ändert nichts - er kommt je nach Quelle mal mit, mal nicht',
    tripKey(a) === tripKey(fahrt('2026-10-24T09:05:00+02:00', [['ICE', '724'], ['RE', '4057']], true)), true);
  pruefe('anderer Anschluss: andere Reise',
    tripKey(a) === tripKey(fahrt('2026-10-24T09:05:00+02:00', [['ICE', '724'], ['RE', '4059']])), false);
  pruefe('gleiche Züge an einem anderen Tag: andere Reise',
    tripKey(a) === tripKey(fahrt('2026-10-25T09:05:00+02:00', [['ICE', '724'], ['RE', '4057']])), false);
}

// ---------------------------------------------------------------------
console.log('\nZubringer - der Satz zum einfahrenden Zug');
{
  const { inboundText, wantsInbound } = await import('../public/assets/js/inbound.js');
  const iso = (minuten) => new Date(Date.now() + minuten * 60_000).toISOString();
  const link = (an, ist, erwartet, delay) => ({
    inbound: { category: 'RE', line: 'RE9', trainNumber: '57033', from: 'Ulm Hbf', planned: iso(an), real: ist == null ? null : iso(ist), delay },
    expectedDeparture: erwartet == null ? null : iso(erwartet), confidence: 'platform',
  });
  pruefe('kommt noch, ohne Echtzeit: Fahrplanzeit, so gekennzeichnet',
    /Kommt vermutlich als RE9 aus Ulm Hbf um \d\d:\d\d nach Fahrplan$/.test(inboundText(link(10)).text), true);
  const spaet = inboundText(link(10, 20, 25, 10));
  pruefe('verspätet: Verspätung und spätere Abfahrt, als Warnung',
    [/\(\+10\)/.test(spaet.text), /Abfahrt wohl erst gegen/.test(spaet.text), spaet.late], [true, true, true]);
  const bald = { ...link(10, 12, null, 2), departure: { planned: iso(20) } };
  pruefe('kurz vor der Abfahrt da: ab wann man einsteigen kann',
    /^Einsteigen vermutlich ab ca\. \d\d:\d\d · kommt als RE9 aus Ulm Hbf um \d\d:\d\d \(\+2\)$/.test(inboundText(bald).board), true);
  const frueh = { ...link(10, 10, null, 0), departure: { planned: iso(70) } };
  pruefe('eine Stunde vorher da: keine Einsteige-Zeit versprechen, nur "am Gleis"',
    /^Zug vermutlich ab ca\. \d\d:\d\d am Gleis/.test(inboundText(frueh).board), true);
  pruefe('schon eingefahren: steht vermutlich schon da',
    /^Steht vermutlich schon da/.test(inboundText(link(-8, -6)).text), true);
  const leg = { mode: 'train', from: { id: '8000261', name: 'München Hbf' }, departure: iso(30) };
  pruefe('gefragt wird nur ohne Ist-Zeit am Einstieg', [
    wantsInbound(leg),
    wantsInbound({ ...leg, departureReal: iso(32) }),
    wantsInbound(leg, { stops: [{ id: '8000261', departureReal: iso(31) }] }),
    wantsInbound({ ...leg, departure: iso(-10) }),
    wantsInbound({ ...leg, from: { id: 'mvg:de:09162:6', name: 'Hbf' } }),
  ], [true, false, false, false, false]);
  pruefe('Ist-Zeit gleich Plan-Zeit sagt nichts: HAFAS setzt sie bei Zügen, die hier beginnen', [
    wantsInbound({ ...leg, departureReal: leg.departure }),
    wantsInbound(leg, { stops: [{ id: '8000261', departure: leg.departure, departureReal: leg.departure }] }),
  ], [true, true]);
}

// ---------------------------------------------------------------------
console.log('\nReisen abgleichen - zusammenführen und verschlüsseln');
{
  const { mergeTrips, tripsSignature } = await import('../public/assets/js/trips.js');
  const { normalizeCode, formatCode, newCode, keysOf, encryptState, decryptState } = await import('../public/assets/js/sync.js');
  const tag = (d) => new Date(Date.now() + d * 86400_000).toISOString();
  const reise = (key, gemerkt, ankunftTage = 3) => ({
    key, savedAt: tag(gemerkt), journey: { departure: tag(ankunftTage), arrival: tag(ankunftTage), legs: [{ mode: 'train' }] },
  });
  const keys = (st) => st.trips.map((t) => t.key).sort();

  pruefe('beide Seiten zusammen: nichts geht verloren',
    keys(mergeTrips({ trips: [reise('a', -2)], removed: {} }, { trips: [reise('b', -1)], removed: {} })), ['a', 'b']);
  pruefe('auf dem anderen Gerät gelöscht: auch hier weg',
    keys(mergeTrips({ trips: [reise('a', -2), reise('b', -1)], removed: {} }, { trips: [reise('b', -1)], removed: { a: tag(-1) } })), ['b']);
  pruefe('gelöscht und danach wieder gemerkt: bleibt',
    keys(mergeTrips({ trips: [reise('a', 0)], removed: {} }, { trips: [], removed: { a: tag(-1) } })), ['a']);
  pruefe('längst vergangene Reise kommt nicht zurück (sonst Pingpong mit dem Aufräumen)',
    keys(mergeTrips({ trips: [], removed: {} }, { trips: [reise('alt', -20, -10)], removed: {} })), []);
  const x = { trips: [reise('a', -2), reise('b', -1)], removed: { c: tag(-1) } };
  pruefe('zusammengeführt mit sich selbst: gleicher Fingerabdruck',
    tripsSignature(mergeTrips(x, x)) === tripsSignature(x), true);

  pruefe('Code: abgetippt mit Kleinbuchstaben, Leerzeichen und O statt 0',
    normalizeCode('k7qm 2xpa-9dte-r4hb-6wno'), 'K7QM2XPA9DTER4HB6WN0');
  pruefe('Code: zu kurz ist keiner', normalizeCode('K7QM-2XPA'), null);
  const code = newCode();
  pruefe('neuer Code: 20 Zeichen, in Viererblöcken lesbar',
    [code.length, formatCode(code).split('-').length, normalizeCode(formatCode(code)) === code], [20, 5, true]);

  const k1 = await keysOf(code);
  const k2 = await keysOf(newCode());
  const block = await encryptState(k1.key, x);
  const zurueck = await decryptState(k1.key, block);
  pruefe('verschlüsselt und zurück: derselbe Stand', tripsSignature(zurueck) === tripsSignature(x), true);
  pruefe('Kennung: 64 Hex-Zeichen, je Code verschieden', [/^[0-9a-f]{64}$/.test(k1.id), k1.id !== k2.id], [true, true]);
  pruefe('im Block steht nichts Lesbares', /savedAt|journey/.test(atob(block.replace(/-/g, '+').replace(/_/g, '/'))), false);
  let fremd = 'gelesen';
  try { await decryptState(k2.key, block); } catch { fremd = 'abgelehnt'; }
  pruefe('mit einem anderen Code nicht zu öffnen', fremd, 'abgelehnt');

  // ---- Lieblingsorte, Abos und Lieblingszüge im selben Block --------
  const { mergeFavorites, favoritesSignature } = await import('../public/assets/js/favorites.js');
  const { mergePrefs, mergeAll, signatureAll } = await import('../public/assets/js/sync.js');
  const ort = (id, gemerkt) => ({ id, name: id, savedAt: tag(gemerkt) });
  const ids = (st) => st.items.map((f) => f.id).sort();

  pruefe('Favoriten: beide Seiten zusammen',
    ids(mergeFavorites({ items: [ort('A', -2)], removed: {} }, { items: [ort('B', -1)], removed: {} })), ['A', 'B']);
  pruefe('Favorit auf dem anderen Gerät abgewählt: auch hier weg',
    ids(mergeFavorites({ items: [ort('A', -2), ort('B', -2)], removed: {} }, { items: [ort('B', -2)], removed: { A: tag(-1) } })), ['B']);
  pruefe('abgewählt und danach wieder gewählt: bleibt',
    ids(mergeFavorites({ items: [ort('A', 0)], removed: {} }, { items: [], removed: { A: tag(-1) } })), ['A']);
  pruefe('Favorit von vor dem Abgleich (ohne Zeitstempel) zählt mit',
    ids(mergeFavorites({ items: [{ id: 'alt', name: 'alt' }], removed: {} }, { items: [], removed: {} })), ['alt']);
  const fa = { items: [ort('A', -2)], removed: { C: tag(-1) } };
  const fb = { items: [ort('B', -1)], removed: {} };
  pruefe('Favoriten: beide Richtungen, dasselbe Ergebnis',
    favoritesSignature(mergeFavorites(fa, fb)) === favoritesSignature(mergeFavorites(fb, fa)), true);

  const abo = (discounts, modelPrefs, at) => ({ discounts, modelPrefs, at: at == null ? null : tag(at) });
  pruefe('Einstellungen: die zuletzt geänderte gewinnt, als Ganzes',
    mergePrefs(abo(['bc50', 'halbtax'], {}, -2), abo(['bc25'], { ice4: 3 }, -1)).discounts, ['bc25']);
  pruefe('frisches Gerät (leer, nie geändert) überschreibt die Abos des anderen nicht',
    mergePrefs(abo([], {}, null), abo(['bc50'], {}, null)).discounts, ['bc50']);
  const pa = abo(['ga'], {}, null);
  const pb = abo(['bc50'], { ice4: 2 }, null);
  pruefe('Einstellungen: beide Richtungen, dieselbe Fassung (kein Hin und Her)',
    JSON.stringify(mergePrefs(pa, pb)) === JSON.stringify(mergePrefs(pb, pa)), true);
  pruefe('ohne Einstellungen auf einer Seite: die andere bleibt',
    [mergePrefs(null, pa)?.discounts, mergePrefs(pa, null)?.discounts], [['ga'], ['ga']]);
  const mit = (mehr) => ({ discounts: [], modelPrefs: {}, at: null, mehr });
  const handy = mit({ mode: { v: 'nerd', at: '2026-12-25T10:00:00Z' }, currency: { v: 'EUR', at: '2026-12-20T10:00:00Z' } });
  const laptop = mit({ mode: { v: 'normal', at: '2026-12-24T10:00:00Z' }, currency: { v: 'CHF', at: '2026-12-25T09:00:00Z' }, travelClass: { v: 1, at: '' } });
  const werte = (p) => Object.fromEntries(Object.entries(p.mehr).map(([k, e]) => [k, e.v]).sort());
  pruefe('Einstellungen: jede für sich, die neuere gilt', [werte(mergePrefs(handy, laptop)), werte(mergePrefs(laptop, handy))],
    [{ currency: 'CHF', mode: 'nerd', travelClass: 1 }, { currency: 'CHF', mode: 'nerd', travelClass: 1 }]);
  pruefe('Einstellungen: ein altes Gerät ohne sie löscht nichts', werte(mergePrefs(handy, { discounts: ['ga'], modelPrefs: {}, at: '2026-12-26T10:00:00Z' })), { currency: 'EUR', mode: 'nerd' });

  // ---- Pendelstrecken: Liste mit Löschungen wie die Favoriten --------
  const { mergeCommutes, commutesSignature } = await import('../public/assets/js/commutes.js');
  const strecke = (id, geaendert, time = '07:30') => ({
    id, from: { id: '8000261', name: 'München Hbf' }, to: { id: '8000013', name: 'Augsburg Hbf' },
    time, days: [1, 2, 3, 4, 5], savedAt: tag(geaendert),
  });
  pruefe('Pendelstrecken: beide Seiten zusammen',
    ids(mergeCommutes({ items: [strecke('a', -2)], removed: {} }, { items: [strecke('b', -1)], removed: {} })), ['a', 'b']);
  pruefe('auf dem anderen Gerät gelöscht: auch hier weg',
    ids(mergeCommutes({ items: [strecke('a', -2)], removed: {} }, { items: [], removed: { a: tag(-1) } })), []);
  pruefe('Uhrzeit auf dem anderen Gerät geändert: die neuere Fassung gilt',
    mergeCommutes({ items: [strecke('a', -2)], removed: {} }, { items: [strecke('a', -1, '08:10')], removed: {} }).items[0].time,
    '08:10');
  const ca = { items: [strecke('a', -1, '07:30')], removed: { z: tag(-1) } };
  const cb = { items: [strecke('a', -1, '08:10'), strecke('b', -3)], removed: {} };
  pruefe('Pendelstrecken: beide Richtungen, dasselbe Ergebnis',
    JSON.stringify(mergeCommutes(ca, cb)) === JSON.stringify(mergeCommutes(cb, ca)), true);

  // ---- Die verfolgte Fahrt: eine, die zuletzt gestartete ------------
  const { mergeTracked, trackedSignature } = await import('../public/assets/js/tracked.js');
  const N = Date.parse('2026-12-23T12:00:00Z');
  const vor = (min) => new Date(N - min * 60_000).toISOString();
  const fahrt = (k, gestartet, anIn = 60, stand = gestartet) => ({ k, at: vor(gestartet), stand: vor(stand), an: N + anIn * 60_000, journey: { legs: [{}] } });
  const mt = (a, b) => mergeTracked(a, b, N).active?.k ?? null;
  pruefe('Verfolgung: am anderen Gerät gestartet, hier übernommen', mt({ active: null, stopped: {} }, { active: fahrt('A', 5), stopped: {} }), 'A');
  pruefe('Verfolgung: die zuletzt gestartete gilt, in beiden Richtungen',
    [mt({ active: fahrt('A', 5) }, { active: fahrt('B', 2) }), mt({ active: fahrt('B', 2) }, { active: fahrt('A', 5) })], ['B', 'B']);
  pruefe('Verfolgung: dort beendet, hier auch', mt({ active: fahrt('A', 5) }, { active: null, stopped: { A: vor(1) } }), null);
  pruefe('Verfolgung: beendet und danach neu gestartet', mt({ active: fahrt('A', 1) }, { active: null, stopped: { A: vor(5) } }), 'A');
  pruefe('Verfolgung: alte Fahrt beendet, die neue am anderen Gerät bleibt', mt({ active: null, stopped: { A: vor(0) } }, { active: fahrt('B', 30) }), 'B');
  pruefe('Verfolgung: die frischere Ankunft gilt', mergeTracked({ active: fahrt('A', 60, -30) }, { active: fahrt('A', 60, 20, 3) }, N).active?.an, N + 20 * 60_000);
  pruefe('Verfolgung: längst angekommen, nicht mehr', mt({ active: fahrt('A', 300, -30) }, {}), null);
  pruefe('Verfolgung: älterer Block ohne sie beendet nichts', mt({ active: fahrt('A', 5) }, undefined), 'A');

  const voll = { ...x, favorites: fa, commutes: cb, prefs: pb, tracked: { active: { ...fahrt('A', 0), an: Date.now() + 9e6 }, stopped: {} } };
  const blockNeu = await encryptState(k1.key, voll);
  const zurueckNeu = await decryptState(k1.key, blockNeu);
  pruefe('verschlüsselt und zurück: Reisen, Favoriten, Pendelstrecken und Einstellungen',
    [signatureAll(zurueckNeu) === signatureAll(voll), commutesSignature(zurueckNeu.commutes) === commutesSignature(cb)],
    [true, true]);
  pruefe('alter Block ohne Favoriten und Einstellungen: lesbar, Reisen da',
    [tripsSignature(zurueck) === tripsSignature(x), zurueck.favorites.items.length, zurueck.commutes.items.length, zurueck.prefs],
    [true, 0, 0, null]);
  pruefe('alles zusammengeführt mit sich selbst: gleicher Fingerabdruck',
    signatureAll(mergeAll(voll, voll)) === signatureAll(voll), true);
  pruefe('verschlüsselt und zurück: die verfolgte Fahrt', trackedSignature(zurueckNeu.tracked) === trackedSignature(voll.tracked), true);
}

// ---------------------------------------------------------------------
console.log('\nOrtssuche - Sofort-Vorschläge vor der Antwort des Servers');
{
  const { instantScore } = await import('../public/assets/js/autocomplete.js');
  pruefe('Name beginnt so: am besten', instantScore('München Hbf', 'Mün'), 2);
  pruefe('ohne Umlaut getippt', instantScore('München Hbf', 'mun'), 2);
  pruefe('ein späteres Wort beginnt so: "Pasing" findet "München-Pasing"', instantScore('München-Pasing', 'pasing'), 1);
  pruefe('mehrere Wörter: "zur hb" findet "Zürich HB"', instantScore('Zürich HB', 'zur hb'), 1);
  pruefe('mehrere Wörter, eins passt nicht: kein Treffer', instantScore('München Hbf', 'zur hb'), 0);
  pruefe('mitten im Wort zählt nicht', instantScore('Augsburg Hbf', 'burg'), 0);
  const { STATIONS } = await import('../public/assets/js/data/stations.js');
  pruefe('Bahnhofsliste: nur UIC-Nummern, keine doppelten',
    [STATIONS.every((st) => /^[5-8]\d{6}$/.test(st.id)), new Set(STATIONS.map((st) => st.id)).size === STATIONS.length],
    [true, true]);
}

// ---------------------------------------------------------------------
console.log('\nStörungen im Stadtverkehr - nach Verkehrsmittel');
{
  const { groupOf, relevantMessages, sucheStoerungen } = await import('../public/assets/js/mvgTicker.js');
  const jetzt = Date.parse('2026-11-13T12:00:00Z');
  const meldung = (title, ...typen) => ({
    title, validFrom: '2026-11-01T00:00:00Z', validTo: '2026-12-01T00:00:00Z', incidents: [],
    lines: typen.map((t, i) => ({ label: `${t}${i}`, transportType: t })),
  });
  pruefe('S-Bahn mit drei Bussen ist eine S-Bahn-Meldung', groupOf(meldung('x', 'REGIONAL_BUS', 'SBAHN', 'BUS')), 'sbahn');
  const liste = relevantMessages([
    meldung('Volkstrauertag in Grafing', 'REGIONAL_BUS'),
    meldung('Haltestellenausfall', 'REGIONAL_BUS'),
    meldung('Haltestellenausfall', 'REGIONAL_BUS'),
    meldung('Reduzierte Taktung', 'UBAHN'),
    { ...meldung('Nur nächste Woche', 'SBAHN'), incidents: [{ from: '2026-11-20T00:00:00Z', to: '2026-11-21T00:00:00Z' }] },
    { ...meldung('Morgen früh', 'TRAM'), incidents: [{ from: '2026-11-14T04:00:00Z', to: '2026-11-14T08:00:00Z' }] },
  ], jetzt);
  pruefe('U-Bahn zuerst, Doppelte weg, nächste Woche noch nicht, morgen schon',
    liste.map((m) => m.title), ['Reduzierte Taktung', 'Morgen früh', 'Volkstrauertag in Grafing', 'Haltestellenausfall']);
  pruefe('Ohne Linien: Allgemein, nicht Regionalbus', groupOf(meldung('Fahrplanwechsel')), 'allgemein');
  const { stadtVon } = await import('../public/assets/js/mvgTicker.js');
  const orte = [{ id: 'ulm', name: 'Ulm' }, { id: 'freiburg', name: 'Freiburg' }, { id: 'linz', name: 'Linz' },
    { id: 'mannheim', name: 'Mannheim und Heidelberg' }, { id: 'muenchen', name: 'München' }];
  pruefe('Die Stadt zum Bahnhof der Tafel',
    ['München Hbf', 'München, Marienplatz', 'Freiburg(Breisgau) Hbf', 'Heidelberg Hbf', 'Ulmen', 'Linz(Rhein)', 'Berlin Hbf'].map((n) => stadtVon(n, orte)),
    ['muenchen', 'muenchen', 'freiburg', 'mannheim', null, null, null]);
  const suchbar = [
    { title: 'Haltestelle Nastplatz verlegt', description: 'bis 5. März', lines: [{ label: '56' }] },
    { title: 'Umleitung', description: 'Grund: Straßenbau', lines: [{ label: 'U6' }, { label: '5' }] },
  ];
  const finde = (q) => sucheStoerungen(suchbar, q).map((m) => m.title);
  pruefe('Suche: "Linie 5" ist die Linie, nicht das Datum und nicht die 56', finde('Linie 5'), ['Umleitung']);
  pruefe('Suche: Haltestelle und Text, ohne Umlaute und ß', [finde('nastplatz'), finde('strassenbau'), finde('u6')],
    [['Haltestelle Nastplatz verlegt'], ['Umleitung'], ['Umleitung']]);
}

// ---------------------------------------------------------------------
console.log('\nKilometer einer Verbindung');
{
  const { journeyKm } = await import('../public/assets/js/map.js');
  // 0,1 Grad Breite sind 11,1 km.
  const mitVerlauf = { legs: [
    { mode: 'walk', from: { lat: 48, lon: 11 }, to: { lat: 48.01, lon: 11 } },
    { mode: 'train', geometry: [[48.0, 11.0], [48.1, 11.0], [48.2, 11.0]] },
  ] };
  const k = journeyKm(mitVerlauf);
  pruefe('aus dem Streckenverlauf, Fußweg zählt nicht', [Math.round(k.km * 10) / 10, k.exact], [22.2, true]);
  const nurHalte = { legs: [{ mode: 'train', stops: [{ lat: 48.0, lon: 11.0 }, { lat: 48.1, lon: 11.0 }] }] };
  pruefe('nur Halte: Luftlinie, als ungenau markiert',
    [Math.round(journeyKm(nurHalte).km * 10) / 10, journeyKm(nurHalte).exact], [11.1, false]);
  pruefe('ohne Zug oder ohne Koordinaten: nichts',
    [journeyKm({ legs: [{ mode: 'walk' }] }), journeyKm({ legs: [{ mode: 'train', stops: [] }] })], [null, null]);
}

// ---------------------------------------------------------------------
console.log('\nPendelstrecken - nächster Pendeltag und Lage der Verbindung');
{
  const { nextCommuteDate, daysLabel } = await import('../public/assets/js/commutes.js');
  const { commuteStatus } = await import('../public/assets/js/commuteView.js');
  const werktags = { time: '07:30', days: [1, 2, 3, 4, 5] };
  // Mittwoch, 12. November 2026
  pruefe('vor der Pendelzeit: heute', nextCommuteDate(werktags, new Date(2026, 10, 12, 6, 0)), '2026-11-12');
  pruefe('kurz danach: noch heute (der Zug kann ja verspätet sein)',
    nextCommuteDate(werktags, new Date(2026, 10, 12, 8, 15)), '2026-11-12');
  pruefe('abends: morgen', nextCommuteDate(werktags, new Date(2026, 10, 12, 19, 0)), '2026-11-13');
  pruefe('Freitagabend: Montag', nextCommuteDate(werktags, new Date(2026, 10, 13, 19, 0)), '2026-11-16');
  pruefe('ohne Tage: Werktage', nextCommuteDate({ time: '07:30', days: [] }, new Date(2026, 10, 14, 9, 0)), '2026-11-16');
  pruefe('Tage als Text', [daysLabel([1, 2, 3, 4, 5]), daysLabel([0, 6]), daysLabel([5, 1, 3]), daysLabel([0, 1, 2, 3, 4, 5, 6])],
    ['Mo–Fr', 'am Wochenende', 'Mo, Mi, Fr', 'täglich']);

  const zug = (extra) => ({
    mode: 'train', category: 'RE', trainNumber: '4012', name: 'RE 4012', hasRealtime: true,
    departure: '2026-11-12T07:32:00+01:00', departureReal: '2026-11-12T07:32:00+01:00', ...extra,
  });
  const fahrt = (legs, an = {}) => ({ arrival: '2026-11-12T08:15:00+01:00', arrivalReal: '2026-11-12T08:15:00+01:00', legs, ...an });
  pruefe('pünktlich', commuteStatus(fahrt([zug()])).cls, 'is-good');
  pruefe('Abfahrt +7: rot', commuteStatus(fahrt([zug({ departureReal: '2026-11-12T07:39:00+01:00' })])), { text: '+7 min', cls: 'is-bad' });
  pruefe('Ausfall vor Verspätung', commuteStatus(fahrt([zug({ departureReal: '2026-11-12T07:39:00+01:00' }), zug({ cancelled: true })])).text.endsWith('fällt aus'), true);
  pruefe('ohne Echtzeit: Fahrplan', commuteStatus(fahrt([zug({ hasRealtime: false, departureReal: null })])).text, 'Fahrplan');
  pruefe('pünktlich ab, später an', commuteStatus(fahrt([zug()], { arrivalReal: '2026-11-12T08:18:00+01:00' })).cls, 'is-warn');
}

// ---------------------------------------------------------------------
{
  console.log('\nGehtempo beim Umsteigen');
  const { walkMinutes } = await import('../public/assets/js/render.js');
  const weg = { meters: 350, changes: [{ kind: 'escalator' }, { kind: 'steps' }] };
  pruefe('normal: 350 m und zwei Ebenenwechsel', walkMinutes(weg, 'normal'), 7);
  pruefe('gemütlich dauert länger', walkMinutes(weg, 'langsam') > walkMinutes(weg, 'normal'), true);
  pruefe('zügig geht schneller', walkMinutes(weg, 'zuegig') < walkMinutes(weg, 'normal'), true);
  pruefe('nie unter einer Minute', walkMinutes({ meters: 10, changes: [] }, 'zuegig'), 1);
}

// ---------------------------------------------------------------------
console.log('\nLive — Ankunftszeile bei geplatztem Anschluss');
{
  // Ein Element, das seinen Text behält - für renderEta().
  const echt = document.createElement;
  document.createElement = (tag) => {
    const n = { tag, kids: [], textContent: '', className: '', title: '',
      classList: { add(c) { n.className += ' ' + c; } }, setAttribute() {} };
    n.append = (...k) => n.kids.push(...k);
    return n;
  };
  const text = (n) => (n ? [n.textContent, ...n.kids.map(text)].join(' ').replace(/\s+/g, ' ').trim() : null);
  const h = (min) => new Date(Date.UTC(2099, 0, 1, 18, min)).toISOString();
  // IC 2381 kommt 19:10 statt 18:50 an, der Anschluss fährt 19:00.
  const zubringer = { leg: zug({ category: 'IC', trainNumber: '2381', from: { name: 'A' }, to: { name: 'Ulm Hbf', id: '8000170' },
    departure: h(0), arrival: h(50), arrivalReal: h(70) }), data: null };
  const anschluss = { leg: zug({ category: 'RE', trainNumber: '5', from: { name: 'Ulm Hbf', id: '8000170' }, to: { name: 'Ziel', id: '9' },
    departure: h(60), departureReal: h(60), arrival: h(133), arrivalReal: h(133) }), data: null };
  const t = tracker([zubringer, anschluss]);
  t.risk = t.assessRisk();
  pruefe('verpasster Anschluss wird erkannt', t.risk?.status, 'missed');
  const ohne = text(t.renderEta());
  pruefe('ohne Alternative kein "pünktlich"', /pünktlich/.test(ohne), false);
  pruefe('ohne Alternative: Anschluss weg', /Anschluss .*weg/.test(ohne), true);
  t.options = [{ departure: h(90), arrival: h(173) }, { departure: h(80), arrival: h(163) }];
  t.optionsFor = t.risk.key;
  const mitBox = t.renderEta();
  const mit = text(mitBox);
  pruefe('mit Alternative: früheste Ankunft und Verspätung', /nächsten Verbindung .*\+30 min/.test(mit), true);
  pruefe('mit Alternative: Plan durchgestrichen vor der neuen Zeit',
    mitBox.kids.slice(1, 3).map((k) => k.tag).join(' '), 's strong');
  const ok = tracker([anschluss]);
  ok.risk = null;
  pruefe('ohne Störung: Echtzeit des letzten Zuges', /voraussichtlich .*pünktlich/.test(text(ok.renderEta())), true);
  document.createElement = echt;
}

// ---------------------------------------------------------------------
console.log('\nGleiswechsel am Ausstieg, Live-Zeiten in der Verbindung');
{
  const iso = (min) => new Date(Date.now() + min * 60000).toISOString();
  const leg = {
    mode: 'train', category: 'RJ', trainNumber: '1297',
    from: { id: '8100002', name: 'Linz Hbf', platform: '2' },
    to: { id: '8100003', name: 'Salzburg Hbf', platform: '7' },
    departure: iso(10), arrival: iso(80),
    stops: [{ id: '8100002', name: 'Linz Hbf', departure: iso(10) }, { id: '8100003', name: 'Salzburg Hbf', arrival: iso(80) }],
  };
  const data = {
    stops: [
      { id: '8100002', name: 'Linz Hbf', departure: iso(10), departureReal: iso(14), platform: '2 A-C' },
      { id: '8100003', name: 'Salzburg Hbf', arrival: iso(80), arrivalReal: iso(84), platform: '5' },
    ],
  };
  pruefe('Sektoren sind kein Gleiswechsel', LiveTracker.samePlatform('2', '2 A-C'), true);
  pruefe('2 und 12 sind verschieden', LiveTracker.samePlatform('2', '12'), false);
  pruefe('Ankunftsgleis gewechselt',
    LiveTracker.platformChanges({ leg, data }).map((g) => [g.where, g.planned, g.now]), [['an', '7', '5']]);
  const journey = { legs: [leg], departure: leg.departure, arrival: leg.arrival };
  const t = Object.assign(Object.create(LiveTracker.prototype), { journey, legs: [{ leg, data }] });
  pruefe('Live in die Verbindung: geändert', t.applyLiveToJourney(), true);
  pruefe('Live in die Verbindung: Zeiten, Gleis, Halte',
    [journey.departureReal === data.stops[0].departureReal, journey.arrivalReal === data.stops[1].arrivalReal,
      leg.to.platformReal, leg.stops[1].arrivalReal === data.stops[1].arrivalReal], [true, true, '5', true]);
  pruefe('zweites Mal: nichts mehr zu ändern', t.applyLiveToJourney(), false);
}

console.log('\nWährung');
{
  const sc = await import('../public/assets/js/scoring.js');
  sc.setFxRates({ base: 'EUR', rates: { CHF: 0.95, GBP: 0.85 }, date: '2026-12-14' });
  sc.setDisplayCurrency('EUR');
  pruefe('Euro bleibt Euro', sc.formatPrice({ amount: 49, currency: 'EUR' }), '49,00 €');
  pruefe('Franken in Euro: mit ≈', sc.formatPrice({ amount: 95, currency: 'CHF' }), '≈ 100,00 €');
  sc.setDisplayCurrency('CHF');
  pruefe('Euro in Franken', sc.formatPrice({ amount: 100, currency: 'EUR' }), '≈ 95,00 CHF');
  pruefe('Spanne umgerechnet', sc.formatPrice({ amount: 20, amountMax: 40, currency: 'EUR' }), 'ca. 19,00–38,00 CHF');
  sc.setDisplayCurrency('GBP');
  pruefe('Franken in Pfund', sc.money(95, 'CHF'), '≈ 85,00 £');
  pruefe('Original im Tooltip', /Original: 10,00 €/.test(sc.priceTitle({ amount: 10, currency: 'EUR' })), true);
  sc.setFxRates({ base: 'EUR', rates: {}, date: null });
  pruefe('ohne Kurs: Währung des Anbieters', sc.formatPrice({ amount: 12, currency: 'CHF' }), '12,00 CHF');
  pruefe('im Abo bleibt im Abo', sc.formatPrice({ amount: 0, covered: true }), 'im Abo');
  sc.setDisplayCurrency('EUR');
}

// ---------------------------------------------------------------------
// Updater: welche Oberfläche ist neuer?
{
  const { isNewer } = await import('../public/assets/js/update.js');
  pruefe('2.0.1 neuer als 2.0', isNewer('2.0.1', '2.0'), true);
  pruefe('2.0.10 neuer als 2.0.9', isNewer('2.0.10', '2.0.9'), true);
  pruefe('gleiche Version nicht neuer', isNewer('2.0', '2.0.0'), false);
  pruefe('ältere nicht neuer', isNewer('1.9.4', '2.0'), false);
  pruefe('ohne Angabe nicht neuer', isNewer('', '1.7.3'), false);
}

// ---------------------------------------------------------------------
// Gemerkte Reisen: genaue Kilometer ohne Streckenverlauf
{
  const { journeyKm } = await import('../public/assets/js/map.js');
  const { lineMeters } = await import('../public/assets/js/trips.js');
  const linie = [[48.14, 11.56], [48.37, 10.89], [48.40, 9.98]];
  const mit = { legs: [{ mode: 'train', geometry: linie, stops: [] }] };
  const gemerkt = { legs: [{ mode: 'train', railMeters: Math.round(lineMeters(linie)),
    stops: [{ lat: 48.14, lon: 11.56 }, { lat: 48.40, lon: 9.98 }] }] };
  pruefe('gemerkte Reise: dieselben km wie mit Verlauf', Math.round(journeyKm(gemerkt).km), Math.round(journeyKm(mit).km));
  pruefe('gemerkte Reise: genau, nicht „ca.“', journeyKm(gemerkt).exact, true);
  const ohne = { legs: [{ mode: 'train', stops: [{ lat: 48.14, lon: 11.56 }, { lat: 48.40, lon: 9.98 }] }] };
  pruefe('ohne Verlauf und Länge: geschätzt', journeyKm(ohne).exact, false);
}

// ---------------------------------------------------------------------
console.log('\nKalender - eine Reise als .ics');
{
  const { journeyToIcs, icsTime, icsEscape, icsFold, icsFileName } = await import('../public/assets/js/ics.js');

  const reise = {
    departure: '2026-12-18T08:00:00+01:00',
    arrival: '2026-12-18T15:30:00+01:00',
    legs: [
      { mode: 'train', category: 'ICE', trainNumber: '618', name: 'ICE 618', direction: 'Hamburg-Altona',
        from: { name: 'München Hbf', platform: '14' }, to: { name: 'Würzburg Hbf', platform: '5' },
        departure: '2026-12-18T08:00:00+01:00', arrival: '2026-12-18T10:00:00+01:00' },
      { mode: 'walk', changesPlace: false, from: { name: 'Würzburg Hbf' }, to: { name: 'Würzburg Hbf' }, durationMin: 3 },
      { mode: 'train', category: 'IC', trainNumber: '2082', name: 'IC 2082', direction: 'Berlin',
        from: { name: 'Würzburg Hbf', platform: '7' }, to: { name: 'Erfurt Hbf, Gleis; Süd', platform: '3' },
        departure: '2026-12-18T10:12:00+01:00', arrival: '2026-12-18T15:30:00+01:00' },
    ],
  };
  const ics = journeyToIcs(reise, {
    uid: '2026-12-18T08:00|ICE618+IC2082@train-maxxing',
    label: trainLabel,
    now: new Date('2026-12-17T12:00:00Z'),
  });

  // UTC, weil eine Reise mehrere Zonen haben kann - 08:00 MEZ ist 07:00 Z.
  pruefe('Beginn in UTC', /\r\nDTSTART:20261218T070000Z\r\n/.test(ics), true);
  pruefe('Ende in UTC', /\r\nDTEND:20261218T143000Z\r\n/.test(ics), true);
  pruefe('Zeilenenden sind CRLF', ics.split('\n').every((z, i, a) => i === a.length - 1 || z.endsWith('\r')), true);
  pruefe('ein Termin', (ics.match(/BEGIN:VEVENT/g) || []).length, 1);
  pruefe('Betreff Start nach Ziel', /SUMMARY:München Hbf → Erfurt Hbf\\, Gleis\\; Süd/.test(ics), true);
  pruefe('Ort mit Gleis', /LOCATION:München Hbf\\, Gleis 14/.test(ics), true);

  // Die Beschreibung wird gefaltet - zum Prüfen wieder zusammensetzen.
  const entfaltet = ics.replace(/\r\n /g, '');
  pruefe('jeder Zug in der Beschreibung',
    ['ICE 618 Richtung Hamburg-Altona', 'IC 2082 Richtung Berlin'].every((s) => entfaltet.includes(s)), true);
  pruefe('Gleise in der Beschreibung', entfaltet.includes('(Gl. 14)') && entfaltet.includes('(Gl. 7)'), true);
  pruefe('Umstieg am selben Halt: kein Fußweg erwähnt', entfaltet.includes('Fußweg'), false);

  pruefe('Maskierung: Backslash zuerst', icsEscape('a\\b,c;d\ne'), 'a\\\\b\\,c\\;d\\ne');
  pruefe('ungültige Zeit', icsTime('kein Datum'), null);
  pruefe('ohne Abfahrt kein Termin', journeyToIcs({ legs: [] }, { uid: 'x', label: trainLabel }), null);

  // Falten nach BYTES: keine Zeile über 75 Bytes, und Umlaute bleiben ganz.
  const lang = 'DESCRIPTION:' + 'Zürich Hauptbahnhof – '.repeat(10);
  const gefaltet = icsFold(lang);
  const enc = new TextEncoder();
  pruefe('keine Zeile über 75 Bytes', gefaltet.split('\r\n').every((z) => enc.encode(z).length <= 75), true);
  pruefe('Falten verliert nichts', gefaltet.replace(/\r\n /g, ''), lang);
  pruefe('alle Zeilen der Datei gefaltet', ics.split('\r\n').every((z) => enc.encode(z).length <= 75), true);

  pruefe('Dateiname ohne Umlaute und Sonderzeichen', icsFileName(reise), '2026-12-18_Munchen-Hbf-Erfurt-Hbf-Gleis-Sud.ics');
}

// ---------------------------------------------------------------------
console.log('\nGemerkte Reisen: Baureihen auffrischen');
{
  const speicher = new Map();
  globalThis.localStorage ??= {
    getItem: (k) => (speicher.has(k) ? speicher.get(k) : null),
    setItem: (k, v) => speicher.set(k, String(v)),
    removeItem: (k) => speicher.delete(k),
  };
  const { trips } = await import('../public/assets/js/trips.js');
  const leg = (nr, extra) => ({ mode: 'train', category: 'ICE', trainNumber: nr, departure: '2099-12-22T15:02:00+01:00',
    arrival: '2099-12-22T17:00:00+01:00', from: { name: 'A' }, to: { name: 'B' }, ...extra });
  const reise = { departure: '2099-12-22T15:02:00+01:00', arrival: '2099-12-22T19:00:00+01:00', legs: [
    leg('562', { series: '412', seriesName: 'ICE 4 (BR 412)', seriesLearned: 52 }),
    leg('1064', {}),
    leg('600', { series: '408', seriesName: 'ICE 3neo (BR 408)' }),
  ] };
  if (!trips.has(reise)) trips.toggle(reise);
  trips.refreshSeries(['ICE562', 'ICE1064', 'ICE600'], {
    ICE562: { series: '403', seriesName: 'ICE 3 (BR 403)', age: 7, sameDay: false },
    ICE1064: { series: '403', seriesName: 'ICE 3 (BR 403)', age: 7, sameDay: false },
    ICE600: { series: '412', seriesName: 'ICE 4 (BR 412)', age: 1, sameDay: false },
  });
  const legs = trips.all().find((t) => t.journey.legs[0].trainNumber === '562').journey.legs;
  pruefe('veraltete gelernte Baureihe wird ersetzt', [legs[0].series, legs[0].seriesLearned], ['403', 7]);
  pruefe('fehlende Baureihe wird ergänzt', legs[1].series, '403');
  pruefe('gemessene Baureihe (Wagenreihung) bleibt', legs[2].series, '408');
  trips.refreshSeries(['ICE562'], {});
  const l2 = trips.all().find((t) => t.journey.legs[0].trainNumber === '562').journey.legs;
  pruefe('weiß der Server nichts mehr: gelernte Angabe fällt weg', l2[0].series, undefined);
}

// ---------------------------------------------------------------------
console.log('\nHalte der verfolgten Fahrt auf der Karte');
{
  const h = (name, lat, lon, extra) => ({ name, lat, lon, ...extra });
  const namen = (legs, zoom) => trackedStops({ legs }, zoom).map((s) => s.name);
  const sbahn = { mode: 'train', category: 'S', line: '8', stops: [
    h('Ismaning', 48.226, 11.672), h('Unterföhring', 48.192, 11.644), h('Ostbahnhof', 48.127, 11.605),
    h('Marienplatz', 48.137, 11.575), h('München Hbf (tief)', 48.1405, 11.5585),
  ] };
  const ice = { mode: 'train', category: 'ICE', trainNumber: '1064', stops: [
    h('München Hbf', 48.1402, 11.5601), h('Augsburg Hbf', 48.365, 10.886),
    h('Ulm Hbf', 48.399, 9.983, { cancelled: true }), h('Stuttgart Hbf', 48.784, 9.182), h('Mannheim Hbf', 49.479, 8.469),
  ] };
  pruefe('mit ICE: S-Bahn nur Anfang und Ende, ICE alle Halte',
    namen([sbahn, ice], 7), ['Ismaning', 'Mannheim Hbf', 'München Hbf', 'Augsburg Hbf', 'Stuttgart Hbf']);
  pruefe('hineingezoomt kommen die S-Bahn-Halte dazu', namen([sbahn, ice], 12).includes('Marienplatz'), true);
  pruefe('nur S-Bahn, Karte nah dran: alle Halte', namen([sbahn], 11).length, 5);
  pruefe('nur S-Bahn, weit draußen: Anfang und Ende', namen([sbahn], 7), ['Ismaning', 'München Hbf (tief)']);
  pruefe('ohne Koordinaten: nichts', namen([{ mode: 'train', category: 'S', stops: [{ name: 'A' }] }], 11), []);
}

// ---------------------------------------------------------------------
console.log('\nBegleiter - Rechnen entlang der Strecke');
{
  const st = await import('../public/assets/js/extras/strecke.js');
  const { fahrweg } = await import('../public/assets/js/live/glide.js');
  pruefe('Linie kodiert wie bei Google', st.kodiere([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]), '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  const zickzack = Array.from({ length: 500 }, (_, i) => [48 + i / 1000, 9 + (i % 2) / 1e5]);
  pruefe('ausgedünnt, Enden bleiben', [st.duenner(zickzack, 50).length <= 50, st.duenner(zickzack, 50)[0], st.duenner(zickzack, 50).at(-1)], [true, zickzack[0], zickzack[499]]);

  // Eine gerade Strecke nach Norden: 48 bis 49 Grad, 60 Minuten.
  const t0 = Date.parse('2026-12-23T12:00:00+01:00');
  const min = (n) => t0 + n * 60_000;
  const linie = Array.from({ length: 101 }, (_, i) => [48 + i / 100, 9]);
  const weg = fahrweg(linie, [
    { lat: 48, lon: 9, an: NaN, ab: min(0) },
    { lat: 49, lon: 9, an: min(60), ab: NaN },
  ]);
  pruefe('Fahrweg steht', Boolean(weg?.marken?.length), true);
  const mitte = weg.mass.laenge / 2;
  pruefe('zeitBei ist das Gegenstück zu soWeit', Math.abs(st.soWeit(weg, st.zeitBei(weg, mitte)) - mitte) < 5, true);
  pruefe('Westen ist links, Osten rechts', [st.seiteVon(weg.mass, mitte, [48.5, 8.95]), st.seiteVon(weg.mass, mitte, [48.5, 9.05])], ['links', 'rechts']);

  const orte = [
    { id: 'a', name: 'Burg', kind: 'burg', reach: 7, rank: 20, lat: 48.4, lon: 8.95, text: '' },
    { id: 'b', name: 'Ferne Kirche', kind: 'kirche', reach: 3, rank: 90, lat: 48.5, lon: 9.2, text: '' },
    { id: 'c', name: 'Schloss', kind: 'schloss', reach: 4, rank: 20, lat: 48.7, lon: 9.03, text: '' },
  ];
  pruefe('Sehenswertes der Reihe nach, zu Fernes fehlt', st.sehenswertes(weg, orte).map((o) => [o.name, o.seite]), [['Burg', 'links'], ['Schloss', 'rechts']]);
  const bruecke = { id: 'd', name: 'Talbrücke', kind: 'bruecke', reach: 0.15, over: 0.15, rank: 2, lat: 48.5, lon: 9.0004, text: '' };
  pruefe('Brücke auf der Strecke: in der Mitte, auch zwischen Tunneln', st.sehenswertes(weg, [bruecke], [{ von: 0, bis: weg.mass.laenge }]).map((o) => [o.name, o.seite]), [['Talbrücke', 'mitte']]);
  pruefe('gleichnamige Brücke daneben: nur einmal', st.sehenswertes(weg, [bruecke, { ...bruecke, id: 'e', lat: 48.501 }]).length, 1);
  pruefe('Straßenbrücke neben der Strecke: links oder rechts', st.sehenswertes(weg, [{ ...bruecke, over: 0, reach: 2, lon: 9.0015 }]).map((o) => o.seite), ['rechts']);
  pruefe('kleine Brücke neben der Strecke fehlt', st.sehenswertes(weg, [{ ...bruecke, lon: 9.01 }]), []);
  pruefe('im Tunnel sieht man nichts', st.sehenswertes(weg, orte, [{ von: weg.mass.laenge * 0.35, bis: weg.mass.laenge * 0.45 }]).map((o) => o.name), ['Schloss']);

  const tunnel = st.tunnelAuf(weg.mass, [
    { name: 'Langer Tunnel', a: [48.2, 9], b: [48.22, 9], len: 2224 },
    { name: '', a: [48.22, 9.0002], b: [48.23, 9.0002], len: 1112 },
    { name: 'Querende S-Bahn', a: [48.5, 8.98], b: [48.5, 9.02], len: 2950 },
    { name: 'Kurzes Stück', a: [48.8, 9], b: [48.8005, 9], len: 56 },
  ]);
  pruefe('Tunnelstücke werden eins, Fremdes fällt weg', tunnel.map((t) => [t.name, Math.round((t.bis - t.von) / 100)]), [['Langer Tunnel', 33]]);
  pruefe('kurze S-Bahn-Röhre neben dem Bahnhof fällt weg, der eigene Tunnel bleibt', st.tunnelAuf(weg.mass, [
    { name: '', a: [48.9, 9.0008], b: [48.904, 9.0013], len: 445 },
    { name: 'Eigener', a: [48.6, 9.0003], b: [48.604, 9.0002], len: 445 },
  ]).map((t) => t.name), ['Eigener']);
  pruefe('Höhe zwischen zwei Werten', st.hoeheBei([100, 200, 900], 4000, 1000), 150);
  pruefe('Gleis im Tunnel: gerade von einer Seite zur anderen', st.gleisHoehen([100, 100, 100, 900, 800, 200, 200, 200], 7000, [{ von: 2500, bis: 4500 }]).map(Math.round), [100, 100, 108, 133, 167, 192, 200, 200]);
  pruefe('Gleis: ein einzelner Ausreißer ist kein Berg', st.gleisHoehen([100, 100, 900, 100, 100], 40_000), [100, 100, 100, 100, 100]);
  pruefe('Gleis: ohne Werte außerhalb bleibt das Gelände', st.gleisHoehen([100, 300, 100], 2000, [{ von: 0, bis: 2000 }]), [100, 300, 100]);
  pruefe('Profil: kurze Tunnel fehlen, nahe werden eins', st.tunnelImProfil([{ von: 0, bis: 300 }, { von: 10_000, bis: 14_000 }, { von: 14_400, bis: 23_000 }], 3000), [{ von: 10_000, bis: 23_000 }]);
  pruefe('Felder von einem Grad', st.felder(weg.mass, 40_000, 60_000), ['48,9', '48,8']);

  const sek = (n) => min(n) / 1000;
  const gegen = { stations: [['Nord', 49, 9], ['Süd', 48, 9], ['Weit weg', 48.5, 10]], trains: [
    { name: 'Entgegen', stops: [[0, sek(0), sek(0)], [1, sek(60), sek(60)]] },
    { name: 'Gleiche Richtung', stops: [[1, sek(5), sek(5)], [0, sek(50), sek(50)]] },
    { name: 'Andere Strecke', stops: [[0, sek(0), sek(0)], [2, sek(40), sek(40)]] },
    { name: 'Unmöglich schnell', stops: [[0, sek(28), sek(28)], [1, sek(33), sek(33)]] },
  ] };
  const treffen = st.begegnungen(weg, gegen, min(1), min(60));
  pruefe('nur der Gegenzug, in der Mitte', treffen.map((b) => [b.zug.name, Math.round((b.t - t0) / 60_000)]), [['Entgegen', 30]]);
  const s3 = (name, ab) => ({ name, line: 'S3', direction: 'Karlsruhe Hbf', stops: [[0, sek(ab), sek(ab)], [1, sek(60 + ab), sek(60 + ab)]] });
  pruefe('derselbe Zug in drei Teilen steht einmal da, der nächste eigens',
    st.begegnungen(weg, { ...gegen, trains: [s3('S 3 (1)', 0), s3('S 3 (2)', 0), s3('S 3 (3)', 0), s3('S 3 (4)', 20)] }, min(1), min(80)).map((b) => b.zug.name),
    ['S 3 (1)', 'S 3 (4)']);
  pruefe('vorbei ist vorbei', st.begegnungen(weg, gegen, min(40), min(60)), []);
  pruefe('Gegenzug: Deutschland links, Schweiz rechts, sonst offen',
    ['8000096', '8500010', '5400014'].map((id) => st.gegenzugSeite({ id })), ['links', 'rechts', null]);
}

console.log('\nGrobe Streckenlinien');
{
  const { istGrob, loecher, feineLinien } = await import('../public/assets/js/feinlinie.js');
  const { api } = await import('../public/assets/js/api.js');
  const gerade = (n, km) => Array.from({ length: n }, (_, i) => [48 + (i * km) / 111.2 / (n - 1), 9]);
  pruefe('18 Punkte auf 102 km sind grob, einer je Kilometer nicht, kurze Stücke auch nicht',
    [istGrob(gerade(18, 102)), istGrob(gerade(100, 100)), istGrob(gerade(2, 4)), istGrob(null)], [true, false, false, false]);
  let fragen = 0;
  const echt = api.gleisweg;
  api.gleisweg = async () => { fragen++; return { line: gerade(300, 102), found: 17, open: 0 }; };
  const grob = () => ({ mode: 'train', geometry: gerade(18, 102) });
  const [a, b, fein] = [grob(), grob(), { mode: 'train', geometry: gerade(100, 100) }];
  const neu = [await feineLinien([a, b, fein]), await feineLinien([a])];
  api.gleisweg = async () => ({ line: gerade(18, 50), found: 0, open: 17 });
  const c = { mode: 'train', geometry: gerade(18, 50) };
  const ohne = await feineLinien([c]);
  api.gleisweg = echt;
  pruefe('nur die groben, dieselbe Strecke einmal gefragt; ohne Antwort bleibt sie',
    [neu, fragen, a.geometry.length, b.geometry.length, fein.geometry.length, ohne, c.geometry.length], [[true, false], 1, 300, 300, 100, false, 18]);

  // Ein Loch von Halt zu Halt in einer sonst genauen Linie (RE 8 Heilbronn - Bietigheim).
  const halt = ([lat, lon]) => ({ lat, lon });
  const vorn = gerade(60, 60);
  const hinten = gerade(60, 60).map(([a, b]) => [a + 0.72, b]);
  const lochZug = (mehr = {}) => ({ mode: 'train', geometry: [...vorn, ...hinten], from: halt(vorn[0]),
    stops: [halt(vorn.at(-1)), halt(hinten[0])], to: halt(hinten.at(-1)), ...mehr });
  pruefe('Loch nur von Halt zu Halt, nicht auf einer Schnellfahrstrecke',
    [loecher(lochZug()), loecher(lochZug({ stops: [] })), loecher(null)], [[60], [], []]);
  let gefragt = '';
  api.gleisweg = async (p) => { gefragt = p; const [x, y] = p.split(';').map((t) => t.split(',').map(Number)); return { line: [x, [48.6, 9.05], y], found: 1, open: 0 }; };
  const d = lochZug();
  await feineLinien([d]);
  api.gleisweg = echt;
  pruefe('nur das Loch wird gefragt und gefüllt', [gefragt.split(';').length, d.geometry.length, d.geometry[60], d.geometry[61]],
    [2, 121, [48.6, 9.05], hinten[0]]);
}

console.log('\nBegleiter - der nächste Schritt');
{
  const { naechsterSchritt } = await import('../public/assets/js/extras/assistent.js');
  const t0 = Date.parse('2026-12-23T12:00:00+01:00');
  const min = (n) => t0 + n * 60_000;
  const zuege = [
    { label: 'ICE 1', ab: min(0), an: min(60), von: 'A', nach: 'B', gleisAb: '7', gleisAbPlan: '7', gleisAn: '3', seite: 'rechts' },
    { label: 'RE 2', ab: min(70), an: min(90), von: 'B', nach: 'C', gleisAb: '12', gleisAbPlan: '11', wegMin: 4 },
  ];
  const bei = (m, mehr = {}) => { const r = naechsterSchritt({ zuege, ...mehr }, min(m)); return [r.art, r.klein, r.gross]; };
  pruefe('zwei Stunden vorher: Reise beginnt', bei(-125), ['warten', 'Deine Reise beginnt in', '2:05 h']);
  pruefe('mit Fußweg: erst losgehen', bei(-30, { fussweg: { min: 10 } }), ['gehen', 'Losgehen in', '17 min']);
  pruefe('kurz vorher: ans Gleis', bei(-5), ['gleis', 'Einsteigen', 'Zu Gleis 7']);
  pruefe('im Zug: sitzen bleiben', bei(20), ['sitzen', 'Sitzen bleiben', '40 min']);
  pruefe('kurz vor der Ankunft', bei(56), ['aussteigen', 'Gleich aussteigen', 'B']);
  pruefe('beim Umstieg mit Gleiswechsel', bei(62), ['gleis', 'Gleis geändert, nicht mehr 11', 'Zu Gleis 12']);
  pruefe('Anschluss weg: der Ersatz', bei(62, { problem: { status: 'missed', index: 1, ersatz: { label: 'RE 4', ab: min(100), gleis: '5' } } }), ['warnung', 'RE 2 ist weg', 'Nimm RE 4']);
  pruefe('auch nach der Abfahrt des verpassten Zuges', bei(75, { problem: { status: 'missed', index: 1, ersatz: null } })[0], 'warnung');
  const weg = (suche) => naechsterSchritt({ zuege, problem: { status: 'missed', index: 1, ersatz: null, suche } }, min(62));
  pruefe('Anschluss weg ohne Ersatz: Suche läuft, Auswahl, gescheitert, nichts',
    ['laeuft', 'auswahl', 'fehler', null].map((x) => [weg(x).gross, weg(x).text.split(' ').slice(0, 3).join(' ')]),
    [['Suche Ersatz', 'Einen Moment …'], ['Neu planen', 'Such dir unten'], ['Neu planen', 'Die Alternativen sind'], ['Neu planen', 'Keine spätere Verbindung']]);
  pruefe('ein Problem viel später stört noch nicht', bei(20, { problem: { status: 'missed', index: 5, ersatz: null } })[0], 'sitzen');
  pruefe('angekommen', bei(95), ['ziel', 'Geschafft', 'Du bist da']);
  pruefe('ohne Züge nichts', naechsterSchritt({ zuege: [] }), null);
}

console.log('\nLogbuch, Rückblick, Abholen, Simulator, Reichweite, Baustellen');
{
  const lb = await import('../public/assets/js/extras/logbuch.js');
  const { kodiere } = await import('../public/assets/js/extras/strecke.js');
  const linie = [[48.14, 11.56], [48.4, 9.98], [48.78, 9.18]];
  pruefe('Linie: hin und zurück kodiert', lb.dekodiere(kodiere(linie)), linie);
  pruefe('Land aus der Bahnhofsnummer', ['8000261', '8503000', 'de:08111:6115', 'A=1@O=Wien Hbf@L=008100003@', '999', null].map((id) => lb.landVon({ id })),
    ['Deutschland', 'Schweiz', 'Deutschland', 'Österreich', null, null]);
  const e = (k, ab, an, q = 'v') => ({ k, q, ab: `2026-12-23T${ab}:00Z`, an: `2026-12-23T${an}:00Z`, at: '2026-12-23T20:00:00Z', km: 100, min: 60, spaet: 0, l: ['Deutschland'], z: [{ n: 'ICE 1', m: 'ice4' }] });
  const [a, b, c] = [e('a', '08:00', '10:00', 'g'), e('b', '09:00', '11:00'), e('c', '12:00', '13:00')];
  const k = (x) => x && x.map((y) => y.k + y.q);
  pruefe('verfolgt schlägt gemerkt zur selben Zeit', k(lb.einsortiert([a], b)), ['bv']);
  pruefe('gemerkt verdrängt keine verfolgte', lb.einsortiert([b], a), null);
  pruefe('nacheinander: beide, nach Zeit', k(lb.einsortiert([c], b)), ['bv', 'cv']);
  pruefe('dieselbe Fahrt zählt nur einmal', lb.einsortiert([b], b), null);
  const m1 = lb.mergeLogbuch({ items: [a], removed: {} }, { items: [b, c], removed: { c: 'x' } });
  const m2 = lb.mergeLogbuch({ items: [b, c], removed: { c: 'x' } }, { items: [a], removed: {} });
  pruefe('Abgleich: entfernt bleibt entfernt, Reihenfolge egal', [k(m1.items), lb.logbuchSignature(m1) === lb.logbuchSignature(m2)], [['bv'], true]);
  const reise = { legs: [{ mode: 'train', category: 'ICE', trainNumber: '1', from: { id: '8000261', name: 'München Hbf' }, to: { id: '8000096', name: 'Stuttgart Hbf' },
    departure: '2026-12-23T08:00:00Z', arrival: '2026-12-23T10:00:00Z', arrivalReal: '2026-12-23T10:07:30Z', geometry: linie }] };
  const x = lb.eintragVon(reise);
  pruefe('Eintrag: Orte, Dauer, Verspätung in ganzen Minuten', [x.von, x.nach, x.min, x.spaet, x.l], ['München Hbf', 'Stuttgart Hbf', 128, 7, ['Deutschland']]);
  pruefe('ausgefallene Fahrt zählt nicht', lb.eintragVon({ legs: [{ ...reise.legs[0], cancelled: true }] }), null);

  const { bilanz, vergleich } = await import('../public/assets/js/extras/rueckblick.js');
  const sum = bilanz([b, { ...c, spaet: 12 }]);
  pruefe('Bilanz', [sum.km, sum.fahrten, sum.spaet, sum.puenktlich, sum.modelle.get('ice4')], [200, 2, 12, 1, 2]);
  pruefe('Vergleich', [vergleich(20_000), vergleich(40_075), vergleich(900)], ['50 % einmal um die Erde', 'einmal um die Erde', 'weiter als von Hamburg nach München']);

  const { losfahren } = await import('../public/assets/js/extras/abholen.js');
  const [t0, min] = [Date.parse('2026-12-23T12:00:00Z'), 60_000];
  pruefe('Losfahren: Ankunft minus Fahrt und Reserve', losfahren(t0 + 60 * min, 20, t0), { los: t0 + 35 * min, lage: 'warten', rest: 35 * min });
  pruefe('Losfahren: jetzt, zu spät, da', [34, 45, 60].map((m) => losfahren(t0 + 60 * min, 20, t0 + m * min).lage), ['jetzt', 'spaet', 'da']);

  const { schwellen, naechsteDrei } = await import('../public/assets/js/extras/simulator.js');
  pruefe('Umstieg 11 min, Weg 4: ab +5 knapp, nach +7 weg', schwellen(11, 4), { knapp: 4, weg: 7 });
  pruefe('Zeit kürzer als der Weg: weg erst, wenn der Zug fort ist', schwellen(4, 6), { knapp: 0, weg: 4 });
  const ang = [{ label: 'früh', ab: 10, an: 90 }, { label: 'spät', ab: 30, an: 95 }, { label: 'langsam', ab: 25, an: 200 }, { label: 'Bus', ab: 26, an: NaN }];
  pruefe('Nächste drei: früheste Ankunft zuerst, nur was man noch erreicht', [5, 20, 40].map((b) => naechsteDrei(ang, b).map((a) => a.label)),
    [['früh', 'spät', 'langsam'], ['spät', 'langsam', 'Bus'], []]);
  pruefe('Nächste drei: dieselbe Fahrt von Tafel und Suche steht einmal da, mit der ganzen Verbindung',
    naechsteDrei([{ label: 'S6', ab: 0, an: 5 }, { label: 'S6', ab: 1000, an: 5, conn: {} }], 0).map((a) => Boolean(a.conn)), [true]);

  const { aufgeraeumt } = await import('../public/assets/js/extras/reichweite.js');
  pruefe('Gleisteile zählen zum Bahnhof', aufgeraeumt([['1', 'München Hbf Gl.5-10', 48, 11, 164, 3], ['2', 'München Hbf', 48.1, 11.1, 170, 3]]), [['2', 'München Hbf', 48.1, 11.1, 164, 3]]);

  const { sucheWorks, dauer, thema, ortsname } = await import('../public/assets/js/works.js');
  const bau = [{ from: { name: 'Dresden-Pieschen' }, to: { name: 'Dresden-Neustadt' }, title: 'Gleiserneuerung', lines: ['6246'], country: 'de' },
    { from: { name: 'Hägendorf' }, to: { name: 'Oensingen' }, title: 'Einschränkung', text: 'Betrifft: Linie S 20', country: 'ch' }];
  pruefe('Baustellensuche: Ort ohne Umlaut, Streckennummer, Linie ohne Leerzeichen, Land',
    ['hagendorf', '6246', 'S20', 'schweiz', 'dresden neustadt', 'xyz', ' '].map((q) => sucheWorks(bau, q).length), [1, 1, 1, 1, 1, 0, 2]);
  const heute = Date.parse('2026-12-25T12:00:00Z');
  pruefe('Baustelle: noch nicht begonnen heißt "ab", sonst die Restdauer',
    [dauer({ start: '2027-01-11', end: '2027-01-11' }, heute), dauer({ start: '2026-12-01', end: '2027-01-04' }, heute)], ['ab 11. Jan.', 'noch 10 Tage']);
  pruefe('Baustelle: Kopf und Ort ohne Beiwerk',
    [thema('Unterbruch zwischen Bern und Zollikofen'), thema('Bauarbeiten - Ersatzverkehr/geänderte Zeiten'), ortsname('Dresden-Pieschen      (Abzw)')], ['Unterbruch', 'Bauarbeiten - Ersatzverkehr', 'Dresden-Pieschen']);
}

// ---------------------------------------------------------------------
console.log('\nMeldungen - nur was den eigenen Abschnitt betrifft');
{
  const { betrifftAbschnitt, istGrund } = await import('../public/assets/js/live/util.js');
  const { tripAlerts } = await import('../public/assets/js/live/alerts.js');
  const lauf = ['Hamburg-Harburg', 'Hamburg Hbf', 'Uelzen', 'Hagen Hbf', 'Frankfurt(Main)Hbf', 'Stuttgart Hbf', 'München-Pasing', 'München Hbf Gl.5-10', 'München Ost', 'Innsbruck Hbf']
    .map((name, i) => ({ name, id: String(i) }));
  const da = (text, von = 5, bis = 7) => betrifftAbschnitt({ text, from: null, to: null }, lauf, von, bis);
  const hagen = 'Hagen Hbf: Der Aufzug in Hagen Hbf zu den Gleisen 7-10 wird bis vsl. Mitte Februar modernisiert.';
  pruefe('Aufzug an fremden Halten: weg', [hagen,
    'Aufzug in Uelzen Gl. 102 / 103 aufgrund von Umbauarbeiten vsl. bis Ende März 2027 außer Betrieb.',
    'Technische Störung des Personenlift in Innsbruck Hbf - Bahnsteig 4/5',
    'Uelzen: Sehr geehrte Reisende, bitte achten Sie beim Aussteigen auf den Abstand zwischen Zug und Bahnsteig.',
    'München Ost: Aufzug außer Betrieb.'].map((t) => da(t)), [false, false, false, false, false]);
  pruefe('Aufzug am eigenen Halt oder ohne bekannten Ort: bleibt', ['Stuttgart Hbf: Aufzug außer Betrieb.',
    'München Hauptbahnhof: Rolltreppe defekt.', 'Aufzug in München außer Betrieb', 'Aufzug in Köln Hbf defekt', 'Hublift im Zug defekt'].map((t) => da(t)),
    [true, true, true, true, true]);
  pruefe('Störung an einem früheren Halt bleibt stehen', ['Polizeieinsatz in Hagen Hbf', 'Notarzteinsatz am Bahnsteig in Uelzen'].map((t) => da(t)), [true, true]);
  pruefe('Aufzug unterwegs: man bleibt sitzen, die Tafel zeigt ihn', [false, true].map((alle) =>
    betrifftAbschnitt('Aufzug in Uelzen außer Betrieb', lauf, 1, 4, alle)), [false, true]);
  pruefe('Namen: Harburg ist nicht Hamburg, Klammern sind egal',
    [da('Hamburg-Harburg: Aufzug defekt', 1, 4), da('Aufzug in Frankfurt (Main) Hbf defekt', 1, 4), da('Hamburg Hbf: Aufzug defekt', 1, 4)], [false, true, true]);
  pruefe('Geltungsbereich und unbekannter Abschnitt', [betrifftAbschnitt({ text: 'x', from: 0, to: 2 }, lauf, 5, 7), betrifftAbschnitt({ text: 'x', from: 4, to: 6 }, lauf, 5, 7), da(hagen, -1, -1)], [false, true, true]);
  pruefe('Aufzug ist kein Verspätungsgrund', ['Aufzug in Uelzen aufgrund von Umbauarbeiten außer Betrieb', 'Bauarbeiten'].map(istGrund), [false, true]);
  // Alle Gründe, die der Server kennt. Der Ersatzbus ist keiner, er bleibt eine eigene Meldung.
  const gruende = [...(await import('node:fs')).readFileSync(new URL('../public/api/lib/Providers/DbApi.php', import.meta.url), 'utf8').matchAll(/\b\d+ => '([^']+)'/g)].map((m) => m[1]);
  pruefe('Jeder Grund der DB wird erkannt, auch die behördliche Maßnahme', [gruende.length > 40, ['Behördliche Maßnahme', ...gruende].filter((t) => !istGrund(t))],
    [true, ['Ersatzverkehr mit Bus ist eingerichtet']]);
  const spaeter = new Date(Date.now() + 7_200_000).toISOString();
  const abschnitt = { mode: 'train', category: 'ICE', line: '1077', name: 'ICE 1077', jid: 'x', from: { id: '5', name: 'Stuttgart Hbf' }, to: { id: '7', name: 'München Hbf' }, departure: spaeter, arrival: spaeter };
  pruefe('Wichtig für deine Reise: ohne den Aufzug in Hagen',
    tripAlerts({ legs: [abschnitt] }, [{ stops: lauf, messages: [{ text: 'Vorfahrt eines anderen Zuges', from: null, to: null }, { text: hagen, from: null, to: null }] }]).map((h) => h.text),
    ['ICE 1077: Vorfahrt eines anderen Zuges']);
  const spaeterZug = { hasRealtime: true, delay: 14, stops: lauf.map((h) => ({ ...h, departure: spaeter, arrival: spaeter, delay: 14,
    departureReal: new Date(Date.parse(spaeter) + 14 * 60_000).toISOString(), arrivalReal: new Date(Date.parse(spaeter) + 14 * 60_000).toISOString() })),
  messages: [{ text: 'Behördliche Maßnahme', from: null, to: null }, { text: 'Aufzug in Uelzen Gl. 102 / 103 aufgrund von Umbauarbeiten vsl. bis Ende März 2027 außer Betrieb.', from: null, to: null }] };
  pruefe('Verspätung und Grund stehen in einer Zeile, der Aufzug in Uelzen fehlt',
    tripAlerts({ legs: [abschnitt] }, [spaeterZug]).map((h) => [h.level, h.text]), [[2, 'ICE 1077: +14 min – Behördliche Maßnahme']]);
}

// ---------------------------------------------------------------------
console.log('\nWagen-Tipp, Geld zurück, Preisalarm');
{
  const { tippFrage, tippSatz } = await import('../public/assets/js/render/wagenTipp.js');
  const { hatReihung } = await import('../public/assets/js/render/sequence.js');
  const jetzt = Date.parse('2026-12-23T12:00:00+01:00');
  const ort = (id, name, platform) => ({ id, name, platform });
  const fahrt = (o = {}) => ({ mode: 'train', category: 'ICE', trainNumber: '599', from: ort('8000191', 'Karlsruhe Hbf', '3'), to: ort('8000096', 'Stuttgart Hbf', '9'),
    departure: '2026-12-23T13:00:00+01:00', arrival: '2026-12-23T14:00:00+01:00', stops: [], ...o });
  const a = fahrt();
  const b = fahrt({ trainNumber: '2063', category: 'IC', from: ort('8000096', 'Stuttgart Hbf', '5'), to: ort('8000261', 'München Hbf', '18'),
    departure: '2026-12-23T14:20:00+01:00', arrival: '2026-12-23T16:30:00+01:00',
    stops: [{ id: '8000096' }, { id: '8000170', departure: '2026-12-23T15:10:00+01:00' }, { id: '8000261' }] });
  const j = { legs: [a, { mode: 'walk' }, b] };
  pruefe('Frage beim Umstieg: Gleis des Anschlusses, Halt davor ist der Einstieg',
    [tippFrage(j, a, 2, jetzt).to, tippFrage(j, a, 2, jetzt).track, tippFrage(j, a, 2, jetzt).prevEva], ['5', '9', '8000191']);
  const ziel = tippFrage(j, b, 1, jetzt);
  pruefe('… am Ziel: kein Anschluss, Halt davor aus dem Laufweg', [ziel.to ?? null, ziel.prevEva, ziel.klasse], [null, '8000170', 1]);
  pruefe('Keine Frage: vorbei, übermorgen, Ausfall, S-Bahn in Deutschland', [
    tippFrage(j, a, 2, jetzt + 3 * 3600_000), tippFrage(j, a, 2, jetzt - 48 * 3600_000), tippFrage(j, fahrt({ cancelled: true }), 2, jetzt),
    tippFrage(j, fahrt({ category: 'S' }), 2, jetzt)], [null, null, null, null]);
  pruefe('Reihung je Land', [['ICE', '8000191'], ['RE', '8000191'], ['RE', '8503000'], ['SPR', '8400621'], ['L', '8814001'], ['BUS', '8503000']]
    .map(([category, id]) => hatReihung({ category, trainNumber: '12' }, id)), [true, false, true, true, true, false]);

  const wagen = (n, o = {}) => ({ n, sector: 'B', m: 4, group: 0, place: 3, of: 12, ...o });
  pruefe('Umstieg: ein Wagen, direkt an der Rolltreppe', tippSatz({ exact: true, target: { ...wagen('24'), kind: 'escalator' }, exits: [] }, true),
    { titel: 'Wagen 24', text: 'hält für den Umstieg direkt an der Rolltreppe', wagen: '24' });
  pruefe('Ungefähr und weiter weg', [tippSatz({ exact: false, target: { ...wagen('24', { m: 33 }), kind: 'steps' }, exits: [] }, true)].map((s) => `${s.titel} ${s.text}`),
    ['Etwa Wagen 24 hält dem Umstieg am nächsten, 35 m vor der Treppe']);
  pruefe('Alle Abgänge', tippSatz({ exact: true, target: null, exits: [{ ...wagen('22'), kinds: ['steps', 'elevator'] }, { ...wagen('27'), kinds: ['end'] }] }).titel,
    'Wagen 22 (Treppe, Aufzug) · 27 (Ausgang am Bahnsteigende)');
  pruefe('Ohne Nummern: gezählt von vorn', tippSatz({ exact: true, fromFront: true, target: null, exits: [{ ...wagen(''), kinds: ['steps'] }] }).titel, 'Wagen von vorn 3. (Treppe)');
  pruefe('Weder Nummer noch Richtung: kein Satz', [tippSatz({ exact: true, fromFront: false, target: null, exits: [{ ...wagen(''), kinds: ['steps'] }] }), tippSatz(null)], [null, null]);

  const { anspruch, antragText, fallVon, frist, geldSignature, mergeGeld } = await import('../public/assets/js/extras/geldzurueck.js');
  const reise = { departure: a.departure, arrival: b.arrival, legs: [a, { mode: 'walk' }, b], price: { amount: 59.9, currency: 'EUR', estimated: false } };
  const an = (min) => Date.parse(b.arrival) + min * 60_000;
  pruefe('Entschädigung: 59, 60, 119, 120 min', [59, 60, 119, 120].map((m) => anspruch(fallVon(reise, an(m)))).map((x) => [x.share, x.betrag]), [[0, null], [25, 14.98], [25, 14.98], [50, 29.95]]);
  pruefe('Unter 4 € wird nichts ausgezahlt', anspruch({ ...fallVon(reise, an(70)), preis: 12 }).zuWenig, true);
  pruefe('Geschätzter Preis und Abo-Fahrt: kein Betrag', [{ amount: 50, estimated: true }, { amount: 0, covered: true }].map((price) => fallVon({ ...reise, price }, an(70)).preis), [null, null]);
  pruefe('Frist: zwölf Monate', new Date(frist(an(0))).getFullYear(), 2027);
  pruefe('Angaben für den Antrag', ['Von: Karlsruhe Hbf', 'Verspätung am Ziel: 70 Minuten', 'Züge: ICE 599, IC 2063', 'Umstieg in: Stuttgart Hbf', 'Fahrpreis: 59,90 €']
    .map((z) => antragText(fallVon(reise, an(70))).split('\n').includes(z)), [true, true, true, true, true]);
  const zwei = mergeGeld({ items: [{ k: 'x', plan: 1, an: 2, stand: 'offen', at: 5 }] }, { items: [{ k: 'x', plan: 1, an: 2, stand: 'beantragt', at: 9 }, { k: 'y', plan: 0, an: 2, stand: 'offen', at: 1 }] });
  pruefe('Abgleich: die letzte Änderung gilt', [zwei.items.map((x) => x.k + x.stand), geldSignature(zwei) === geldSignature({ items: [...zwei.items].reverse() })], [['yoffen', 'xbeantragt'], true]);

  const { alarmReise, vorschlag } = await import('../public/assets/js/extras/preisalarm.js');
  const gemerkt = { key: 'k', journey: reise, travelClass: 2, discounts: ['bahncard25_2'] };
  const frueh = jetzt - 5 * 86400_000;
  pruefe('Preisalarm: von der ersten Abfahrt zur letzten Ankunft', [alarmReise(gemerkt, frueh)].map((x) => [x.from, x.to, x.dep, x.arr, x.class]),
    [['8000191', '8000261', a.departure, b.arrival, 2]]);
  pruefe('Kein Alarm: geschätzter Preis, kurz vor der Abfahrt', [alarmReise({ ...gemerkt, journey: { ...reise, price: { amount: 50, estimated: true } } }, frueh), alarmReise(gemerkt, jetzt)], [null, null]);
  pruefe('Vorschlag liegt unter dem Preis', [59.9, 17.9, 1].map(vorschlag), [52, 15, 1]);

  const { wagenListe } = await import('../public/assets/js/extras/begleiter.js');
  pruefe('Dein Wagen: nur Wagen des Zuges, ohne Lok und abgesperrte, nach Nummer', wagenListe({ vehicles: [
    { n: '14', first: true }, { n: '10', second: true, dining: true }, { n: '9', first: true, second: true }, { n: '01', second: true }, { n: '99', loco: true }, { n: '3', second: true, closed: true }, { n: '', second: true, classUnknown: true }] })
    .map((w) => w.text), ['1 · 2. Klasse', '9 · 1./2. Klasse', '10 · 2. Klasse · Bistro', '14 · 1. Klasse']);
  pruefe('Dein Wagen: ohne Reihung keine Liste', wagenListe(null), []);

  // Eine Datei, die im Service Worker fehlt, fehlt offline - und reißt die ganze App mit.
  const { readFileSync, readdirSync } = await import('node:fs');
  const wurzel = new URL('../public/', import.meta.url);
  const sw = readFileSync(new URL('sw.js', wurzel), 'utf8');
  const fehlt = readdirSync(new URL('assets/js/', wurzel), { recursive: true }).map((f) => `assets/js/${String(f).replaceAll('\\', '/')}`)
    .filter((f) => f.endsWith('.js') && !sw.includes(`'${f}'`));
  pruefe('Service Worker kennt jedes Skript', fehlt, []);

  // Was der Browser von fremden Servern lädt, steht in der Datenschutzerklärung (index.html).
  const quellen = readdirSync(new URL('assets/', wurzel), { recursive: true }).map((f) => `assets/${String(f).replaceAll('\\', '/')}`)
    .filter((f) => /\.(js|css)$/.test(f)).concat('index.html');
  const fremd = quellen.filter((f) => /fonts\.(googleapis|gstatic)\.com|ipapi\.co/.test(readFileSync(new URL(f, wurzel), 'utf8')));
  pruefe('Keine Schrift von Google, keine Ortung über die IP', fremd, []);
}

// ---------------------------------------------------------------------
console.log(`\n${gesamt - fehlgeschlagen} von ${gesamt} bestanden.`);
process.exit(fehlgeschlagen === 0 ? 0 : 1);
