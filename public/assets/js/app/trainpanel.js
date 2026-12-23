/**
 * Zugsuche und das Fenster mit den Details eines Zuges.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { tippbar } from './felder.js';
import { api } from '../api.js';
import { delayChart, punctualitySwitch, gleisNr, gleisWort } from '../render.js';
import { sameTrain, trainLabel, TRACKED_JID } from '../map.js';
import { LiveTracker } from '../live.js';
import { stopTimeLine } from '../live/util.js';
import { $, live, map, state } from './state.js';
import { nextStopDelay } from './search.js';
import { showTab } from './tabs.js';
import { localDateTime } from './form.js';
import { loadPunctuality } from './fallback.js';
import { updateShareUrl } from './share.js';

// ======================================================================
// Details eines Live-Zuges
// ======================================================================

export let trainAbort = null;

/** Lädt den Lauf eines angetippten Zuges und zeigt ihn unter der Karte. */
/**
 * Aus einem Zuglauf eine "Verbindung" für die Live-Verfolgung: ein einziger
 * Abschnitt vom ersten bis zum letzten Halt. So lässt sich auch ein Zug
 * verfolgen, den man nicht über die Verbindungssuche gefunden hat - über
 * die Zugsuche oder einen Tipp auf die Karte.
 */
export function journeyFromRun(t, jid) {
  const stops = t.stops || [];
  const a = stops[0];
  const b = stops[stops.length - 1];
  const ort = (s) => ({ id: s.id || '', name: s.name, country: s.country || '', lat: s.lat ?? null, lon: s.lon ?? null, platform: s.platform ?? null });
  const ab = a.departure || a.arrival;
  const an = b.arrival || b.departure;
  // Die Ist-Zeiten gehören dazu: ohne sie hielt die Verfolgung den ICE 1214
  // mit 31 Minuten Verspätung für längst angekommen (Plan 15:56) und
  // beendete sich sofort wieder - es erschien gar kein Fenster.
  const abReal = a.departureReal || a.arrivalReal || undefined;
  const anReal = b.arrivalReal || b.departureReal || undefined;
  return {
    // Ohne jid (Münchner Linie aus der MVV-Auskunft): Linie und Abfahrt.
    id: jid ? `zug-${jid}` : `zug-${t.line || t.name}-${ab}`,
    source: 'train',
    departure: ab,
    arrival: an,
    departureReal: abReal,
    arrivalReal: anReal,
    durationMin: Math.max(0, Math.round((Date.parse(an) - Date.parse(ab)) / 60000)),
    changes: 0,
    countries: [],
    price: null,
    legs: [{
      // Ohne jid holt die Verfolgung den Lauf über die MVG-Kennungen der
      // Halte (LiveTracker.sourceOf -> 'mvg').
      mode: 'train', jid: jid || undefined,
      category: t.category || '', categoryName: t.categoryName || '', line: t.line || '',
      trainNumber: t.trainNumber || '', name: t.name || '', direction: t.direction || '', operator: t.operator || '',
      from: ort(a), to: ort(b), departure: ab, arrival: an,
      departureReal: abReal, arrivalReal: anReal,
      stops, geometry: Array.isArray(t.geometry) && t.geometry.length > 1 ? t.geometry : undefined,
    }],
  };
}

/**
 * Die Zugsuche über der Live-Karte: "RJ 80" eingeben, Treffer antippen, das
 * Zugfenster geht auf - von dort lässt sich der Zug verfolgen.
 */
export function setupTrainSearch() {
  const form = $('#train-search');
  const feld = $('#train-search-input');
  const tag = $('#train-search-date');
  const liste = $('#train-search-results');
  if (!form || !feld || !liste) return;
  // Heute vorbelegt - die Suche gilt immer für einen Betriebstag.
  if (tag && !tag.value) tag.value = localDateTime(Date.now()).date;
  tippbar('date', tag, $('#train-search-date-text'));
  const zeit = (iso) => (iso ? new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '');
  const melde = (text) => {
    const li = document.createElement('li');
    li.className = 'train-search__note';
    li.textContent = text;
    liste.replaceChildren(li);
    liste.hidden = false;
  };
  /** Eine Zeile der Liste; ein Tipp öffnet den Zug und zeigt ihn auf der Karte. */
  const trefferZeile = (t, { badge = '', vorbei = false, weg = '' } = {}) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'train-search__hit' + (vorbei ? ' is-past' : '');
    const name = document.createElement('strong');
    name.textContent = trainLabel(t);
    b.append(name);
    if (badge) {
      const mark = document.createElement('span');
      mark.className = 'train-search__live';
      mark.textContent = badge;
      b.append(mark);
    }
    const w = document.createElement('span');
    w.textContent = weg;
    b.append(w);
    b.addEventListener('click', () => {
      liste.hidden = true;
      showTrainDetails(t, { focus: true });
      $('#train-panel')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    li.append(b);
    return li;
  };

  // VORSCHLÄGE BEIM TIPPEN: die Züge, die gerade auf der Karte fahren
  // (Ausschnitt und Filter wie dort). Die volle Suche über den ganzen Tag
  // bleibt beim Abschicken.
  const norm = (v) => String(v || '').toUpperCase().replace(/\s+/g, '');
  feld.addEventListener('input', () => {
    const q = norm(feld.value);
    if (q.length < 2) { if (q === '') liste.hidden = true; return; }
    const heute = !tag?.value || tag.value === localDateTime(Date.now()).date;
    if (!heute) return;
    const gesehen = new Set();
    const treffer = (map?.liveTrains || []).filter((t) => {
      const namen = [trainLabel(t), t.name, t.line, `${t.category || ''}${t.trainNumber || ''}`, t.trainNumber].map(norm);
      if (!namen.some((n) => n && n.startsWith(q))) return false;
      const k = t.jid || trainLabel(t) + t.direction;
      if (gesehen.has(k)) return false;
      gesehen.add(k);
      return t.jid && t.lat != null;
    }).slice(0, 8);
    lauf++;
    if (treffer.length === 0) { liste.hidden = true; return; }
    const kopf = document.createElement('li');
    kopf.className = 'train-search__note';
    kopf.textContent = 'Gerade unterwegs im Kartenausschnitt - Enter sucht den ganzen Tag';
    liste.replaceChildren(kopf, ...treffer.map((t) => trefferZeile(t, {
      badge: t.delay > 0 ? `+${t.delay} min` : 'fährt gerade',
      weg: t.direction ? `→ ${t.direction}` : '',
    })));
    liste.hidden = false;
  });

  let lauf = 0;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = feld.value.trim();
    if (q === '') { liste.hidden = true; return; }
    const meiner = ++lauf;
    melde('Suche …');
    try {
      const datum = tag?.value || '';
      // Wo die Karte gerade steht: in München kommen die Münchner Linien
      // zuerst ("Bus 181" ist dann der an der Studentenstadt).
      const c = map?.center;
      const near = c ? `${c.lat.toFixed(3)},${c.lon.toFixed(3)}` : '';
      const res = await api.trainSearch(q, datum, near);
      if (meiner !== lauf) return;
      const zuege = res.trains || [];
      if (zuege.length === 0) {
        const wann = !datum || datum === localDateTime(Date.now()).date ? 'Heute'
          : `Am ${new Date(`${datum}T12:00`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' })}`;
        melde(res.note || (res.error ? 'Die Zugsuche ist gerade nicht erreichbar.' : `${wann} fährt kein Zug „${q}“.`));
        return;
      }
      // Was gerade fährt, steht oben - bei einer Linie wie "RB 65" kommen
      // sonst erst zwanzig Läufe von heute früh. Vorbei ist blass.
      const jetzt = Date.now();
      const phase = (t) => {
        const ab = Date.parse(t.departure), an = Date.parse(t.arrival);
        if (ab <= jetzt && jetzt <= an) return 0;
        return an < jetzt ? 2 : 1;
      };
      const sortiert = zuege.map((t) => ({ t, p: phase(t) })).sort((a, b) => a.p - b.p);
      liste.replaceChildren(...sortiert.map(({ t, p }) => trefferZeile(t, {
        badge: p === 0 ? 'fährt gerade' : '',
        vorbei: p === 2,
        weg: `${t.from} ${zeit(t.departure)} → ${t.to} ${zeit(t.arrival)}`,
      })));
      liste.hidden = false;
    } catch (err) {
      if (meiner === lauf) melde('Die Zugsuche ist gerade nicht erreichbar: ' + err.message);
    }
  });
}

/**
 * Wo ein Zug JETZT ist, aus seinem Lauf geschätzt: zwischen dem letzten und
 * dem nächsten Halt nach Zeitanteil, mit Ist-Zeiten, wo bekannt. null, wenn
 * er nicht unterwegs ist. Für den Punkt nach der Zugsuche - steht der Zug
 * in den gemeldeten Positionen, nimmt die Karte die (map.trainsOnMap).
 */
export function runPosition(stops, now = Date.now()) {
  const st = (stops || []).filter((s) => s.lat != null && s.lon != null);
  const wann = (s, art) => Date.parse((art === 'dep' ? s.departureReal || s.departure : s.arrivalReal || s.arrival) || s.departure || s.arrival || '');
  for (let i = 0; i < st.length - 1; i++) {
    const t0 = wann(st[i], 'dep');
    const t1 = wann(st[i + 1], 'arr');
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || now < t0 || now > t1) continue;
    const f = t1 > t0 ? (now - t0) / (t1 - t0) : 0;
    return { lat: st[i].lat + (st[i + 1].lat - st[i].lat) * f, lon: st[i].lon + (st[i + 1].lon - st[i].lon) * f };
  }
  // Am Halt: zwischen Ankunft und Abfahrt.
  for (const s of st) {
    const an = wann(s, 'arr'), ab = wann(s, 'dep');
    if (Number.isFinite(an) && Number.isFinite(ab) && an <= now && now <= ab) return { lat: s.lat, lon: s.lon };
  }
  return null;
}

/**
 * DER LAUF WIE IN DER VERFOLGUNG: ÖBB, dazu DB, SBB und die Landesquellen
 * (LiveTracker.fetchRun). Vorher fragte das Zugfenster nur die ÖBB, und
 * derselbe Zug hatte hier andere Zeiten als im Reisen-Tab.
 *
 * Ist es der verfolgte Zug, gilt genau sein Abschnitt: er trägt die Kennung
 * der DB, die der Punkt auf der Karte nicht hat.
 */
function holeLauf(train) {
  const gleich = (live?.legs || []).find((e) => e.src && (e.leg === train.leg || (sameTrain(e.leg, train)
    // Dieselbe Nummer fährt morgen wieder.
    && Math.abs(Date.parse(e.leg.departure || '') - Date.now()) < 12 * 3600_000)));
  if (gleich) return LiveTracker.fetchRun(gleich);
  const leg = {
    jid: train.jid, trainNumber: train.trainNumber || '', category: train.category || '',
    line: train.line || '', direction: train.direction || '',
  };
  return LiveTracker.fetchRun({ leg, jid: train.jid, src: 'hafas' });
}

/**
 * Das offene Fenster frischt sich auf wie die Verfolgung - sonst standen
 * dort nach ein paar Minuten ältere Zeiten als im Reisen-Tab. Neu
 * gezeichnet werden nur Lage und Halte.
 */
let auffrischen = null;
function frischHalten(panel, train, signal) {
  clearInterval(auffrischen);
  let laeuft = false;
  const takt = auffrischen = setInterval(async () => {
    if (signal.aborted || panel.hidden) { clearInterval(takt); return; }
    // Nur, solange man es sieht (Tab der App und des Browsers).
    if (laeuft || document.hidden || panel.offsetParent === null) return;
    laeuft = true;
    try {
      const { train: t } = await holeLauf(train);
      if (signal.aborted || panel.hidden) return;
      zeigeLage(panel, t);
      const alt = panel.querySelector('.train-panel__stops');
      if (alt) {
        const oben = alt.scrollTop;
        const neu = halteListe(t);
        alt.replaceWith(neu);
        neu.scrollTop = oben;
      }
      const d = t.hasRealtime ? nextStopDelay(t.stops) : null;
      if (d != null && train.jid) map?.setTrainDelay(train.jid, d);
    } catch { /* der letzte Stand bleibt */ } finally { laeuft = false; }
  }, 30_000);
}

export async function showTrainDetails(train, { focus = false } = {}) {
  const panel = $('#train-panel');
  // Der verfolgte Punkt ohne jid (U-Bahn, Bus): Lauf über den Abschnitt.
  const ueberAbschnitt = train.jid === TRACKED_JID && train.leg;
  // Ein Tipp auf einen anderen Zug nimmt die Hervorhebung der Suche weg.
  if (!focus || map?.focus?.jid !== train.jid) map?.focusTrain(null);
  // Aus den Vorschlägen kommt der Zug mit Position: sofort hinfahren.
  if (focus && train.lat != null && train.lon != null) map?.focusTrain(train);
  panel.hidden = false;
  panel.replaceChildren();

  // Der offene Zug gehört in die Adresszeile - siehe updateShareUrl().
  state.trainJid = ueberAbschnitt ? null : train.jid || null;
  updateShareUrl();

  const head = document.createElement('div');
  head.className = 'train-panel__head';

  // "ICE 516 → Hamburg Hbf". Die Nummer kommt aus dem Live-Zug, ist dort
  // aber nicht immer getrennt geliefert - trainLabel() fällt in dem Fall
  // auf den Produktnamen zurück. Sobald der Zuglauf geladen ist, wird der
  // Titel mit den vollständigeren Daten von dort überschrieben.
  const title = document.createElement('strong');
  title.className = 'train-panel__train';
  title.textContent = trainLabel(train);
  head.append(title);

  const dir = document.createElement('span');
  dir.className = 'train-panel__dir';
  dir.textContent = train.direction ? '→ ' + train.direction : '';
  dir.hidden = !train.direction;
  head.append(dir);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'train-panel__close';
  close.textContent = '×';
  close.setAttribute('aria-label', 'Schließen');
  close.addEventListener('click', () => {
    panel.hidden = true;
    map?.focusTrain(null);
    state.trainJid = null;
    updateShareUrl();
  });
  head.append(close);
  panel.append(head);

  const status = document.createElement('p');
  status.className = 'train-panel__status';
  status.textContent = 'Lade Zuglauf …';
  panel.append(status);

  if (trainAbort) trainAbort.abort();
  trainAbort = new AbortController();

  try {
    let res;
    if (train.train?.stops?.length) {
      // Aus der Zugsuche mit ganzem Lauf (Münchner Linie): nichts zu holen.
      res = { train: train.train };
    } else if (ueberAbschnitt) {
      const src = LiveTracker.sourceOf(train.leg);
      if (!src) throw new Error('für diesen Abschnitt gibt es keinen abrufbaren Lauf');
      res = await LiveTracker.fetchRun({ leg: train.leg, jid: train.leg.jid || null, src });
      if (trainAbort.signal.aborted) return;
    } else {
      res = await holeLauf(train);
      if (trainAbort.signal.aborted) return;
    }
    renderTrainPanel(panel, head, res.train);
    if (!train.train?.stops?.length) frischHalten(panel, train, trainAbort.signal);
    // Der Zuglauf ist genauer als die Positionsmeldung: seine Verspätung am
    // nächsten Halt gilt jetzt auch für den Punkt auf der Karte.
    // Nur mit Echtzeit: sonst steht "Ist" gleich "Plan" da und der Punkt
    // würde grün, obwohl niemand etwas gemeldet hat.
    const naechste = res.train?.hasRealtime ? nextStopDelay(res.train.stops) : null;
    if (naechste != null && train.jid) map?.setTrainDelay(train.jid, naechste);
    // Aus der Zugsuche und gerade unterwegs: den Punkt auf der Karte zeigen.
    if (focus && train.lat == null) {
      const pos = runPosition(res.train?.stops);
      if (pos) {
        const t = res.train;
        map?.focusTrain({
          jid: train.jid, category: t.category || train.category, line: t.line || train.line,
          trainNumber: t.trainNumber || train.trainNumber, name: t.name || train.name,
          direction: t.direction || train.direction, delay: t.hasRealtime ? t.delay : null,
          lat: pos.lat, lon: pos.lon, estimated: true,
        });
        $('#map')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    status.textContent = 'Zuglauf nicht verfügbar: ' + err.message;
  }
}

/**
 * Geltungsbereich einer Meldung, oder null.
 *
 * null heißt "gilt für den ganzen Lauf" - entweder weil HAFAS keinen
 * Bereich mitliefert, oder weil er von der ersten bis zur letzten Station
 * reicht. Dann wäre der Zusatz nur Rauschen.
 *
 * @returns {?{label: string, von: number, bis: number}}
 */
export function messageScope(m, stops) {
  if (!m || typeof m !== 'object') return null;
  if (!Number.isInteger(m.from) || !Number.isInteger(m.to)) return null;

  const von = Math.min(m.from, m.to);
  const bis = Math.max(m.from, m.to);
  if (von <= 0 && bis >= stops.length - 1) return null;

  const a = stops[von]?.name;
  const b = stops[bis]?.name;
  if (!a || !b) return null;
  return { label: a === b ? a : `${a} – ${b}`, von, bis };
}

export let flagTimer = null;

/**
 * Hebt die Halte eines Abschnitts hervor und scrollt sie ins Bild.
 *
 * Die Markierung verschwindet nach ein paar Sekunden von selbst: sie
 * beantwortet ein "wo ist das?" und soll nicht als dauerhafter Zustand
 * stehen bleiben - sonst sieht der Zuglauf nach dem dritten Klick aus wie
 * ein Textmarker-Unfall.
 */
export function flagStops(panel, von, bis) {
  clearTimeout(flagTimer);
  const zuruecksetzen = () => {
    for (const el of panel.querySelectorAll('.train-panel__stop.is-flagged')) {
      el.classList.remove('is-flagged');
    }
  };
  zuruecksetzen();

  let erster = null;
  for (let i = von; i <= bis; i++) {
    const li = panel.querySelector(`.train-panel__stop[data-index="${i}"]`);
    if (!li) continue;
    li.classList.add('is-flagged');
    erster ??= li;
  }
  // block:'nearest' scrollt nur die Halteliste, nicht die ganze Seite.
  erster?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  flagTimer = setTimeout(zuruecksetzen, 4000);
}

/**
 * Eine Zeile Pünktlichkeit, oder null wenn nichts bekannt ist.
 *
 * Die Quelle steht immer dabei: eine Näherung aus der Jahresstatistik des
 * Betreibers ist etwas anderes als zwanzig eigene Messungen, und wer das
 * verwechselt, hält eine Schätzung für eine Beobachtung.
 */
export function renderTrainHistory(h) {
  if (!h || typeof h !== 'object') return null;

  const num = (v) => (typeof v === 'number' ? v.toFixed(1).replace('.', ',') : '?');
  const quote = Math.round((h.rate ?? 0) * 100);

  const p = document.createElement('p');
  p.className = 'train-panel__history';
  // Dieselben drei Stufen wie beim Verspätungsabzeichen darüber.
  p.dataset.state = quote >= 80 ? 'good' : quote >= 60 ? 'warn' : 'bad';

  const zahl = document.createElement('strong');
  zahl.textContent = `${quote} % pünktlich`;
  p.append(zahl);

  const teile = [`Ø +${num(h.avg)} min`];
  if (h.samples7d > 0) teile.push(`letzte 7 Tage Ø +${num(h.avg7d)} min`);
  const eigene = `${h.samples} eigene ${h.samples === 1 ? 'Messung' : 'Messungen'}`;
  teile.push(
    h.source === 'own' ? eigene
      : h.source === 'blend' ? `${eigene}, ergänzt um die Betreiber-Statistik`
      : 'Näherung aus der Jahresstatistik des Betreibers'
  );

  p.append(document.createTextNode(' · ' + teile.join(' · ')));
  return p;
}

export function renderTrainPanel(panel, head, t) {
  panel.replaceChildren(head);

  // Der Zuglauf kennt Gattung, Nummer und Ziel zuverlässiger als die
  // Positionsmeldung, aus der der Kopf gebaut wurde - jetzt nachziehen.
  const title = head.querySelector('.train-panel__train');
  if (title) title.textContent = trainLabel(t);

  const dir = head.querySelector('.train-panel__dir');
  if (dir && t.direction) {
    dir.textContent = '→ ' + t.direction;
    dir.hidden = false;
  }

  zeigeLage(panel, t);

  // Diesen Zug verfolgen - den ganzen Lauf, vom ersten bis zum letzten Halt.
  const jid = state.trainJid;
  // Längst angekommen (Ist-Ankunft plus eine Viertelstunde): kein Knopf -
  // die Verfolgung endete sonst, kaum begonnen, ohne ein Wort.
  const zuEnde = (j) => Date.now() > Math.max(Date.parse(j.arrival) || 0, Date.parse(j.arrivalReal || '') || 0) + 15 * 60_000;
  const lauf = (jid || t.source === 'mvv') && (t.stops || []).length >= 2 ? journeyFromRun(t, jid) : null;
  if (lauf && (!zuEnde(lauf) || live.isTracking(lauf))) {
    const journey = lauf;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'live-btn train-panel__track' + (live.isTracking(journey) ? ' is-on' : '');
    b.textContent = live.isTracking(journey) ? 'Verfolgung beenden' : 'Verfolgen';
    b.addEventListener('click', () => {
      const lief = live.isTracking(journey);
      live.start(journey);
      b.classList.toggle('is-on', !lief);
      b.textContent = lief ? 'Verfolgen' : 'Verfolgung beenden';
      // Die Verfolgung steht im Reisen-Tab (v2.0).
      if (!lief) showTab('trips');
    });
    panel.append(b);
  }

  // Meldungen kommen als { text, from, to } - `from`/`to` sind Haltindizes
  // des Zuglaufs. Hier stand vorher das Objekt selbst im textContent, und
  // im gelben Feld las man "[object Object]".
  //
  // Anders als in der Live-Ansicht wird hier nichts weggefiltert: das Panel
  // zeigt den ganzen Lauf, also gehören auch dessen Meldungen dazu. Wo eine
  // nur einen Abschnitt betrifft, steht der dabei - sonst sucht man den
  // defekten Aufzug am falschen Bahnhof.
  const gesehen = new Set();
  for (const m of t.messages || []) {
    const text = typeof m === 'string' ? m : m?.text;
    if (!text || gesehen.has(text)) continue;
    gesehen.add(text);

    const p = document.createElement('p');
    p.className = 'train-panel__msg';
    p.textContent = text;

    const bereich = messageScope(m, t.stops || []);
    if (bereich) {
      // Anklickbar: der Abschnitt steht über einer Halteliste, die
      // gescrollt werden muss. Ein Klick bringt den betroffenen Teil ins
      // Bild und hebt ihn kurz hervor - sonst zählt man Bahnhofsnamen ab.
      const wo = document.createElement('button');
      wo.type = 'button';
      wo.className = 'train-panel__msg-scope';
      wo.textContent = bereich.label;
      wo.title = 'Im Zuglauf zeigen';
      wo.addEventListener('click', () => flagStops(panel, bereich.von, bereich.bis));
      p.append(wo);
    }
    panel.append(p);
  }

  // PÜNKTLICHKEIT. Das Backend führt die Statistik ohnehin mit - jeder
  // Aufruf dieses Panels trägt selbst einen Messwert bei. Sie nur zu
  // sammeln und nie zu zeigen wäre schade, und hier steht sie am richtigen
  // Ort: man hat den Zug angetippt, um zu erfahren, woran man mit ihm ist.
  const hist = renderTrainHistory(t.history);
  if (hist) panel.append(hist);
  // Die letzten sieben Tage als Balken, wie bei delaybahn - umschaltbar
  // auf 30 Tage wie im Reiter "Pünktlichkeit" der Verbindung.
  // Ohne Woche nur bei Zügen, die das Archiv kennen kann - nicht bei
  // Bus und Tram.
  const woche = delayChart(t.history?.days);
  const bahn = /^(ICE|ICD|IC|EC|ECE|RJ|RJX|NJ|EN|TGV|FLX|WB|IRE|IR|RE|RB|S|D|EST)$/i.test(String(t.category || '').trim());
  const diagramm = punctualitySwitch(woche, null,
    String(t.category || '').trim(), String(t.trainNumber || '').trim(), woche || bahn ? loadPunctuality : null);
  if (diagramm) panel.append(diagramm);

  const liste = halteListe(t);
  panel.append(liste);
  // Unterwegs beginnt die Liste beim letzten Halt, nicht am Startbahnhof.
  const vorbei = liste.querySelectorAll('.train-panel__stop.is-past');
  const letzter = vorbei[vorbei.length - 1];
  if (letzter && vorbei.length < liste.childElementCount) liste.scrollTop = letzter.offsetTop - liste.firstElementChild.offsetTop;
}

/**
 * Das Abzeichen im Kopf: die Verspätung am nächsten Halt - dieselbe Zahl,
 * die den Punkt auf der Karte färbt.
 */
function zeigeLage(panel, t) {
  const badge = document.createElement('span');
  badge.className = 'train-panel__delay';
  const spaet = nextStopDelay(t.stops) ?? t.delay;
  if (t.cancelled) {
    badge.textContent = 'Fällt aus';
    badge.dataset.state = 'bad';
  } else if (!t.hasRealtime) {
    badge.textContent = 'keine Echtzeitdaten';
    badge.dataset.state = 'unknown';
  } else if (spaet) {
    badge.textContent = spaet > 0 ? `+${spaet} min` : `${spaet} min`;
    badge.dataset.state = spaet >= 5 ? 'bad' : spaet > 0 ? 'warn' : 'good';
  } else {
    badge.textContent = 'pünktlich';
    badge.dataset.state = 'good';
  }
  // Vor dem Schließen-Knopf: dahinter rutschte es auf dem Handy in eine
  // eigene Zeile.
  const head = panel.querySelector('.train-panel__head');
  head.querySelector('.train-panel__delay')?.remove();
  head.insertBefore(badge, head.querySelector('.train-panel__close'));
}

/**
 * Die Halte mit ihrer Ankunft, am Start mit der Abfahrt: wer sich nur einen
 * Zug ansieht, will wissen, wann er wo ist. An UND ab steht in der Verfolgung.
 */
function halteListe(t) {
  const list = document.createElement('ol');
  list.className = 'train-panel__stops';
  const stops = t.stops || [];
  const jetzt = Date.now();
  stops.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = 'train-panel__stop';
    // Der Index ist der, auf den sich from/to einer Meldung beziehen.
    li.dataset.index = String(i);
    if (s.cancelled) li.classList.add('is-cancelled');
    const weg = Date.parse(s.departureReal || s.departure || s.arrivalReal || s.arrival || '');
    if (weg < jetzt) li.classList.add('is-past');

    const zeiten = document.createElement('span');
    zeiten.className = 'live__stop-times';
    // Fehlt die Ankunft (reiner Einstieg), bleibt die Abfahrt.
    const zeile = (i > 0 ? stopTimeLine('an', s.arrival, s.arrivalReal) : null)
      ?? stopTimeLine('ab', s.departure, s.departureReal);
    if (zeile) zeiten.append(zeile); else zeiten.textContent = '--:--';

    const name = document.createElement('span');
    name.className = 'train-panel__name';
    name.textContent = s.name;
    li.append(zeiten, name);

    if (s.platform) {
      const pl = document.createElement('span');
      pl.className = 'train-panel__platform';
      pl.textContent = `${gleisWort(t)} ${gleisNr(s.platform)}`;
      li.append(pl);
    }
    list.append(li);
  });
  return list;
}
