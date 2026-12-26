/**
 * Verkehrsmittel, Kilometer, Gehtempo und Laufweg-Schritte.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { typeOf } from '../data/trains.js';
import { trainLabel, RouteMap, journeyKm, levelName, levelWords } from '../map.js';
import { formatDuration } from '../scoring.js';
import { setTransferPace } from '../prefetch.js';
import { el } from './util.js';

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
export const LEVEL_CHANGE_S = { steps: 25, escalator: 20, elevator: 60, ramp: 25 };
export let walkPace = 'normal';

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
export function walkSteps(walk, teile, fromTrack, toTrack) {
  const ol = el('ol', 'xfer__steps');
  const NAMEN = { steps: 'Treppe', escalator: 'Rolltreppe', elevator: 'Aufzug', ramp: 'Rampe' };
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
export let schritteOffen = false;

export function transferPlanBody(res, fromTrack, toTrack, stationName, neuZeichnen = null) {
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
    const NAMEN = { steps: 'Treppe', escalator: 'Rolltreppe', elevator: 'Aufzug', ramp: 'Rampe' };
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
