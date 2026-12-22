/**
 * Pünktlichkeit: Statistik, Diagramm, Zugangs-Hinweise.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { typeOf } from '../data/trains.js';
import { trainLabel } from '../map.js';
import { OCCUPANCY_LABELS, el, occLevel } from './util.js';
import { modelSource } from './trainInfo.js';

/** "2026-12-06" für einen Tag, $i Tage vor heute. */
export function isoTag(heute, i) {
  const t = new Date(heute);
  t.setDate(t.getDate() - i);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

/** Median einer Zahlenliste, ganzzahlig gerundet. */
export function median(zahlen) {
  const s = [...zahlen].sort((a, b) => a - b);
  if (!s.length) return null;
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
}

/**
 * Kennzahlen der gezeigten Tage: Anteil pünktlich (unter 6 min, wie die
 * DB zählt), Median, Ausfälle, Tage mit Wert.
 */
export function delayStats(days, n = 7, heute = new Date()) {
  const tage = new Set(Array.from({ length: n }, (_, i) => isoTag(heute, i)));
  const im = (days || []).filter((x) => tage.has(x.d));
  const werte = im.filter((x) => typeof x.v === 'number').map((x) => x.v);
  const ausfall = im.filter((x) => x.x).length;
  const frei = im.filter((x) => x.nf).length;
  return {
    n,
    // Tage, an denen der Zug laut Fahrplan fuhr - "fuhr nicht" zählt nicht mit.
    fahrtage: n - frei,
    gemessen: werte.length,
    ausfall,
    median: median(werte),
    puenktlich: werte.length ? werte.filter((v) => v < 6).length / werte.length : null,
    schlimmster: werte.length ? Math.max(...werte) : null,
  };
}

/** "83 % pünktlich · Median +2 min · 1 Ausfall · 24 von 30 Tagen" */
export function statsLine(st) {
  const teile = [];
  if (st.puenktlich != null) teile.push(`${Math.round(st.puenktlich * 100)} % pünktlich`);
  if (st.median != null) teile.push(`Median ${st.median > 0 ? '+' : ''}${st.median} min`);
  if (st.ausfall) teile.push(st.ausfall === 1 ? '1 Ausfall' : `${st.ausfall} Ausfälle`);
  const ohne = st.fahrtage - st.gemessen - st.ausfall;
  if (ohne > 0) teile.push(`${ohne} ${ohne === 1 ? 'Tag' : 'Tage'} ohne Daten`);
  return teile.join(' · ');
}

/**
 * Woher die Werte kommen - aufklappbar statt als Absatz unter jedem
 * Diagramm: das DB-Archiv (jeder Tag, src "db") oder eigene Messungen.
 */
export function delaySource(days) {
  const db = (days || []).some((x) => x.src === 'db');
  const ch = (days || []).some((x) => x.src === 'ch');
  const at = (days || []).some((x) => x.src === 'at');
  const archiv = db || ch || at;
  // opentransportdata.swiss verlangt die Nennung als Bezugsort.
  const herkunft = [
    db ? 'Deutsche Bahn (CC BY 4.0) über das Archiv piebro/deutsche-bahn-data' : null,
    ch ? 'Ist-Daten von opentransportdata.swiss' : null,
    // Lizenz CC BY 3.0 AT verlangt genau diese Nennung.
    at ? 'Datenquelle: ÖBB-Infrastruktur AG (Zuglaufdaten, etwa zwei Wochen alt)' : null,
  ].filter(Boolean).join(' und ');
  const box = el('details', 'delay-chart__src');
  const kopf = el('summary', null, 'ⓘ Quelle');
  kopf.addEventListener('click', (e) => e.stopPropagation());
  box.append(kopf, el('p', null, archiv
    ? `${herkunft}, ergänzt um eigene Messungen. `
      + (ch || at ? 'Gemessen wird die Ankunft am Ziel des Zuges, bei Zielen im Ausland am letzten Halt mit Ist-Zeit. '
        : 'Gemessen wird die Ankunft am Ziel des Zuges; späte Ankünfte sind die letzte Prognose davor. ')
      + 'Pünktlich heißt: weniger als 6 Minuten zu spät, wie bei der DB. '
      + '✕ = ausgefallen, – = fuhr laut Fahrplan nicht, ? = keine Daten (das Archiv hat an dem Tag Lücken).'
    : 'Gemessen, wenn jemand den Zug in train-maxxing angesehen hat; Tage ohne Balken fehlen dort. '
      + 'Pünktlich heißt: weniger als 6 Minuten zu spät.'));
  return box;
}

/**
 * VERSPÄTUNG JE TAG, wie bei delaybahn: ein Balken je Tag, über der Null
 * nach oben, zu früh nach unten. Farbe nach Höhe (grün unter 5, gelb unter
 * 10, rot ab 10 Minuten). Bei 7 Tagen steht der Wert über jedem Balken,
 * bei 30 nur beim Tippen/Überfahren - sonst wird es unlesbar. Ausgefallene
 * Tage tragen ein rotes ✕, Tage ohne Wert ein –.
 *
 * Darunter eine Zeile mit den Kennzahlen und die Quelle zum Aufklappen.
 *
 * @param {{d:string,v?:number,r?:string,x?:number,src?:string}[]} days
 */
export function delayChart(days, heute = new Date(), n = 7) {
  const tage = Array.from({ length: n }, (_, i) => isoTag(heute, n - 1 - i));
  const nachTag = new Map((days || []).map((x) => [x.d, x]));
  const da = tage.map((d) => nachTag.get(d)).filter(Boolean);
  if (da.length === 0) return null;
  const werte = da.filter((x) => typeof x.v === 'number');
  const lang = n > 10;

  const box = el('div', 'delay-chart' + (lang ? ' delay-chart--long' : ''));
  box.append(el('p', 'delay-chart__title', `Ankunftsverspätung – letzte ${n} Tage`));
  const NS = 'http://www.w3.org/2000/svg';
  const W = 320, H = lang ? 124 : 150, oben = lang ? 8 : 18, unten = lang ? 30 : 40, links = 24;
  const max = Math.max(10, ...werte.map((x) => x.v));
  const min = Math.min(0, ...werte.map((x) => x.v));
  const y = (v) => oben + ((max - v) / (max - min)) * (H - oben - unten);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'delay-chart__svg');
  svg.setAttribute('role', 'img');
  const null0 = document.createElementNS(NS, 'line');
  null0.setAttribute('x1', String(links)); null0.setAttribute('x2', String(W));
  null0.setAttribute('y1', y(0).toFixed(1)); null0.setAttribute('y2', y(0).toFixed(1));
  null0.setAttribute('class', 'delay-chart__zero');
  svg.append(null0);
  // Minutenskala links mit Hilfslinien (5, 10, 15, 30 oder 60 min) - bei
  // 30 und seit v2.0 auch bei 7 Tagen, dort zusätzlich der Wert über dem Balken.
  {
    const schritt = [5, 10, 15, 30, 60].find((st) => (max - min) / st <= 4) || 120;
    for (let v = Math.ceil(min / schritt) * schritt; v <= max; v += schritt) {
      const yy = y(v);
      if (v !== 0) {
        const l = document.createElementNS(NS, 'line');
        l.setAttribute('x1', String(links)); l.setAttribute('x2', String(W));
        l.setAttribute('y1', yy.toFixed(1)); l.setAttribute('y2', yy.toFixed(1));
        l.setAttribute('class', 'delay-chart__grid');
        svg.append(l);
      }
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', String(links - 3)); t.setAttribute('y', (yy + 3).toFixed(1));
      t.setAttribute('text-anchor', 'end'); t.setAttribute('class', 'delay-chart__axis');
      t.textContent = v > 0 ? `+${v}` : String(v);
      svg.append(t);
    }
  }
  const spalte = (W - links) / n;
  const text = (x, yy, t, cls) => {
    const k = document.createElementNS(NS, 'text');
    k.setAttribute('x', x.toFixed(1)); k.setAttribute('y', yy.toFixed(1));
    k.setAttribute('text-anchor', 'middle'); k.setAttribute('class', cls);
    k.textContent = t;
    return k;
  };
  const titel = (g, t) => {
    const k = document.createElementNS(NS, 'title');
    k.textContent = t;
    g.append(k);
  };
  tage.forEach((d, i) => {
    const mx = links + spalte * i + spalte / 2;
    const [, mo, ta] = d.split('-');
    const datum = `${Number(ta)}.${Number(mo)}.`;
    // Bei 30 Tagen nur jedes siebte Datum, vom heutigen aus gezählt.
    if (!lang) {
      // 7 Tage: Wochentag über dem Datum
      const wt = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][new Date(`${d}T12:00:00`).getDay()];
      svg.append(text(mx, H - 18, wt, 'delay-chart__day delay-chart__wd'));
      svg.append(text(mx, H - 6, datum, 'delay-chart__day'));
    } else if ((n - 1 - i) % 7 === 0) {
      const t = text(mx, H - 6, datum, 'delay-chart__day');
      // Der heutige Tag steht ganz rechts - sonst ragt "11.12." hinaus.
      if (lang && i === n - 1) { t.setAttribute('x', String(W - 1)); t.setAttribute('text-anchor', 'end'); }
      svg.append(t);
    }
    const x = nachTag.get(d);
    const g = document.createElementNS(NS, 'g');
    // Kein Wert: "fuhr nicht" (–) oder Lücke im Archiv (?), siehe
    // DbDelayArchive::daysWithCancellations.
    if (!x || x.nf) {
      const leer = document.createElementNS(NS, 'g');
      leer.append(text(mx, y(0) - 4, x ? '–' : '?', 'delay-chart__none' + (x ? '' : ' is-unknown')));
      titel(leer, `${datum} ${x ? 'fuhr laut Fahrplan nicht' : 'keine Daten'}`);
      svg.append(leer);
      return;
    }
    if (x.x) {
      g.setAttribute('class', 'delay-chart__cancel');
      g.append(text(mx, y(0) - 3, '✕', 'delay-chart__x'));
      titel(g, `${datum} fiel aus`);
      svg.append(g);
      return;
    }
    const v = x.v;
    g.setAttribute('class', 'delay-chart__bar ' + (v >= 10 ? 'is-late' : v >= 5 ? 'is-slow' : 'is-ok'));
    const r = document.createElementNS(NS, 'rect');
    const top = Math.min(y(v), y(0));
    const hoehe = Math.max(2, Math.abs(y(v) - y(0)));
    const breite = spalte * (lang ? 0.7 : 0.34);
    r.setAttribute('x', (mx - breite / 2).toFixed(1));
    r.setAttribute('width', breite.toFixed(1));
    r.setAttribute('y', top.toFixed(1));
    r.setAttribute('height', hoehe.toFixed(1));
    r.setAttribute('rx', lang ? '1' : '3');
    g.append(r);
    if (!lang) g.append(text(mx, (v >= 0 ? top - 4 : top + hoehe + 11), `${v > 0 ? '+' : ''}${v}`, 'delay-chart__val'));
    titel(g, `${datum} ${v > 0 ? '+' : ''}${v} min${x.r ? ` – ${x.r}` : ''}`);
    svg.append(g);
  });
  box.append(svg);
  box.append(el('p', 'delay-chart__note', statsLine(delayStats(days, n, heute))));
  box.append(delaySource(days));
  return box;
}

/** Reiter "Zug": was über das Fahrzeug und diese Zugnummer bekannt ist. */
export function trainFacts(journey, leg, comfortEntry, state) {
  const out = [];
  const zeile = (label, text, title) => {
    const p = el('p', 'fahrt__fact');
    p.append(el('span', 'fahrt__label', label), el('span', null, text));
    if (title) p.title = title;
    out.push(p);
  };

  const typ = typeOf(leg);
  zeile('Zug', [trainLabel(leg), typ.long, leg.direction ? `Richtung ${leg.direction}` : null].filter(Boolean).join(' · '));
  if (comfortEntry?.model) {
    // Woher die Angabe kommt: als Hinweis beim Darüberfahren statt eigener
    // Zeile (v2.0 - Erklärungen stehen im Info-Dialog).
    zeile('Fahrzeug', comfortEntry.model.label, modelSource(leg, comfortEntry));
  } else if (leg.seriesName || leg.series) {
    zeile('Fahrzeug', leg.seriesName || `Baureihe ${leg.series}`);
  }
  if (leg.occupancy) {
    const k = (v) => (occLevel(v) ? OCCUPANCY_LABELS[occLevel(v)] : '—');
    zeile('Auslastung', `1. Kl. ${k(leg.occupancy.first)} · 2. Kl. ${k(leg.occupancy.second)}`);
  }
  if (comfortEntry && state.mode === 'nerd') zeile('Komfort', String(comfortEntry.comfort));

  const amen = leg.amenities || [];
  if (amen.length) {
    const box = el('div', 'leg__amenities');
    for (const a of amen) box.append(el('span', 'leg__amenity' + (a.important ? ' leg__amenity--warn' : ''), a.label));
    out.push(box);
  }

  if (out.length === 1) out.push(el('p', 'fahrt__muted', 'Mehr ist über diesen Zug gerade nicht bekannt.'));
  return out;
}

/**
 * Meldungen zum Zugang am Ein- und Ausstieg (Aufzug, Rolltreppe außer
 * Betrieb). Standen früher als eigene Zeile im Abschnitt - jetzt im Reiter
 * "Zugang" der Infos, damit der Verlauf ruhig bleibt.
 */
export function accessNotes(leg) {
  return (leg.stationNotes || []).filter((n) => n.text && (n.at === 'from' || n.at === 'to'));
}

/** Reiter "Zugang": je Halt die Meldungen. */
export function accessInto(leg) {
  const out = [];
  for (const at of ['from', 'to']) {
    const texte = [...new Set(accessNotes(leg).filter((n) => n.at === at).map((n) => n.text))];
    if (!texte.length) continue;
    const halt = (at === 'from' ? leg.from : leg.to)?.name || '';
    out.push(el('p', 'fahrt__label fahrt__label--block', `${at === 'from' ? 'Einstieg' : 'Ausstieg'}${halt ? ` ${halt}` : ''}`));
    for (const t of texte) out.push(el('p', 'fahrt__access', t));
  }
  return out;
}

/** Die Pünktlichkeitsstatistik eines Abschnitts, falls es eine gibt. */
export function historyOf(journey, leg) {
  // Ohne Nummer (MVG) gilt die Linie - wie auf dem Server (Punctuality::forJourney).
  const nummer = String(leg.trainNumber || '').trim() || String(leg.line || leg.name || '').trim();
  return journey.history?.[`${String(leg.category || '').trim()} ${nummer}`] || null;
}

/** Welcher Zeitraum im Reiter "Pünktlichkeit" offen ist - gilt für alle Züge. */
export let punctRange = 7;

/**
 * Reiter "Pünktlichkeit": die Woche wie bisher, umschaltbar auf 30 Tage.
 * Der Monat wird erst beim Umschalten geladen (eigene Abfrage, siehe
 * handlePunctuality) - die Suche selbst bringt nur die Woche mit.
 *
 * Ohne Tageswerte bleibt die Näherung aus der Jahresstatistik.
 */
export function punctualityInto(body, journey, leg, actions) {
  const h = historyOf(journey, leg);
  const cat = String(leg.category || '').trim();
  const num = String(leg.trainNumber || '').trim();
  const kannMonat = Boolean(actions?.loadPunctuality && cat && num);
  const woche = h ? delayChart(h.days) : null;
  if (!woche && !kannMonat) {
    body.replaceChildren(h ? baselineLine(h) : el('p', 'fahrt__muted', 'Für diesen Zug gibt es noch keine Statistik.'));
    return;
  }
  body.replaceChildren(punctualitySwitch(woche, h ? baselineLine(h) : null, cat, num,
    kannMonat ? actions.loadPunctuality : null));
}

/**
 * Pünktlichkeit mit Umschalter "7 Tage | 30 Tage" - im Reiter
 * "Pünktlichkeit" der Verbindung und im Zug auf der Live-Karte. Die Woche
 * ist schon da ($woche, sonst $ersatz), der Monat wird erst beim Umschalten
 * geladen ($load(cat, num, 30), siehe handlePunctuality). Ohne $load nur die
 * Woche.
 *
 * @returns {HTMLElement|null}
 */
export function punctualitySwitch(woche, ersatz, cat, num, load) {
  if (!load || !cat || !num) return woche || ersatz || null;
  const box = el('div', 'punct');
  const leiste = el('div', 'punct__range');
  leiste.setAttribute('role', 'group');
  leiste.setAttribute('aria-label', 'Zeitraum');
  const inhalt = el('div', 'punct__body');
  const zeige = (n) => {
    punctRange = n;
    for (const b of leiste.children) {
      const an = Number(b.dataset.n) === n;
      b.classList.toggle('is-active', an);
      b.setAttribute('aria-pressed', String(an));
    }
    if (n === 7 && woche) {
      // Sofort die Woche, die schon da ist - und dann die frischen Tage:
      // Bei einer gemerkten Reise oder älteren Suche fehlten sonst die
      // letzten Tage, die unter "30 Tage" längst standen.
      inhalt.replaceChildren(woche);
      load(cat, num, 30).then((res) => {
        if (punctRange !== 7) return;
        const frisch = delayChart(res?.days, new Date(), 7);
        const luecken = (bild) => bild.querySelectorAll('.is-unknown').length;
        if (frisch && luecken(frisch) <= luecken(woche)) inhalt.replaceChildren(frisch);
      }).catch(() => { /* dann bleibt die Woche aus der Suche */ });
      return;
    }
    // Ohne Woche aus der Suche (nur die Näherung aus der Jahresstatistik)
    // kommen auch die 7 Tage aus der Abfrage für den Monat - dieselbe,
    // zwischengespeichert. Vorher standen bei "7 Tage" keine Balken, bei
    // "30 Tage" schon.
    inhalt.replaceChildren(el('p', 'fahrt__muted', `Lade ${n} Tage …`));
    load(cat, num, 30).then((res) => {
      if (punctRange !== n || !inhalt.isConnected) return;
      const bild = delayChart(res?.days, new Date(), n);
      inhalt.replaceChildren(bild || (n === 7 && ersatz)
        || el('p', 'fahrt__muted', `Für die letzten ${n} Tage gibt es keine Werte.`));
    }).catch(() => {
      if (punctRange === n) inhalt.replaceChildren((n === 7 && ersatz) || el('p', 'fahrt__muted', `${n} Tage gerade nicht abrufbar.`));
    });
  };
  for (const n of [7, 30]) {
    const b = el('button', 'punct__btn', `${n} Tage`);
    b.type = 'button';
    b.dataset.n = String(n);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      zeige(n);
    });
    leiste.append(b);
  }
  box.append(leiste, inhalt);
  zeige(punctRange);
  return box;
}

/** Ohne Tageswerte: die Näherung aus Jahresstatistik bzw. eigenen Messungen. */
export function baselineLine(h) {
  const num = (v) => (typeof v === 'number' ? v.toFixed(1).replace('.', ',') : '?');
  const p = el('p', 'fahrt__fact');
  p.append(el('span', 'fahrt__label', 'Pünktlich'), el('span', null, `${Math.round((h.rate ?? 0) * 100)} % · Ø +${num(h.avg)} min`));
  p.title = h.source === 'baseline' ? 'Näherung aus der Jahresstatistik des Betreibers.' : 'Aus eigenen Messungen.';
  return p;
}
