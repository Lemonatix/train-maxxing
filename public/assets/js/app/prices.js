/**
 * Bestpreise über den Tag und an Nachbartagen samt Buchungsempfehlung.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { api } from '../api.js';
import { money, convertAmount, displayCurrency } from '../scoring.js';
import { $, state } from './state.js';
import { runSearch } from './search.js';
import { localDateTime } from './form.js';

// ======================================================================
// Bestpreise über den Tag
// ======================================================================

/**
 * Zeigt, wann am Reisetag die günstigsten Abfahrten liegen. Läuft nach der
 * Suche nebenher; schlägt es fehl, bleibt der Bereich einfach leer.
 */
export async function loadBestPrices() {
  const box = $('#bestprices');
  if (!box || !state.from || !state.to) return;
  box.replaceChildren();
  box.hidden = true;

  try {
    const res = await api.bestPrices({
      from: state.from.id, to: state.to.id, date: state.date,
      travelClass: state.travelClass, discounts: state.discounts, products: state.products,
    });
    const iv = (res.intervals || []).filter((x) => typeof x.amount === 'number');
    if (iv.length < 2) {
      // Heute fast vorbei oder nichts zu holen: Andere Tage gehen trotzdem.
      if (res.ok === false) return;
      // Statt einer leeren Fläche über der Linie: sagen, warum hier keine
      // Balken stehen. Für den laufenden Tag gibt die DB grundsätzlich keine
      // Tagespreise heraus ("Es ist keine Preisauskunft möglich", gemessen am
      // 22.12.2026 um 0:03 für mehrere Strecken und Uhrzeiten) - "der Tag ist
      // fast vorbei" stand deshalb auch um elf Uhr morgens da.
      const head = document.createElement('div');
      head.className = 'bp__head bp__head--note';
      const tagName = new Date(`${state.date}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
      const jetzt = new Date();
      const heute = state.date === `${jetzt.getFullYear()}-${String(jetzt.getMonth() + 1).padStart(2, '0')}-${String(jetzt.getDate()).padStart(2, '0')}`;
      head.textContent = iv.length
        ? `${tagName}: ab ${iv[0].from} Uhr ab ${money(iv[0].amount, 'EUR')}.`
        : heute ? 'Preise nach Tageszeit nennt die DB erst ab morgen, nicht für den laufenden Tag.'
          : `Preise nach Tageszeit liefert die DB für ${tagName} gerade nicht.`;
      box.append(head);
      box.append(flexibleDays(iv.length ? Math.min(...iv.map((x) => x.amount)) : null));
      box.hidden = false;
      return;
    }

    const min = Math.min(...iv.map((x) => x.amount));
    const max = Math.max(...iv.map((x) => x.amount));

    const head = document.createElement('div');
    head.className = 'bp__head';
    const tagName = new Date(`${state.date}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
    head.textContent = min < max
      ? `Günstigste Abfahrtszeit am ${tagName}: ab ${money(min, 'EUR')}`
      : `Preis über den Tag konstant: ${money(min, 'EUR')}`;
    box.append(head);

    const bars = document.createElement('div');
    bars.className = 'bp__bars';
    for (const x of iv) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'bp__bar';
      if (x.amount === min) b.classList.add('is-best');
      // Balkenhöhe relativ zwischen günstigstem und teuerstem Fenster.
      const rel = max > min ? (x.amount - min) / (max - min) : 0;
      b.style.setProperty('--fill', String(0.35 + 0.65 * (1 - rel)));
      b.title = `${x.from}–${x.to} Uhr ab ${x.amount.toFixed(2).replace('.', ',')} € — anklicken, um diese Zeit zu suchen`;

      const t = document.createElement('span');
      t.className = 'bp__time';
      t.textContent = x.from;
      const p = document.createElement('span');
      p.className = 'bp__price';
      p.textContent = x.amount.toFixed(0) + ' €';
      b.append(p, t);

      // Klick übernimmt die Uhrzeit und sucht neu.
      b.addEventListener('click', () => {
        state.time = x.from;
        $('#time').value = x.from;
        runSearch();
      });
      bars.append(b);
    }
    box.append(bars);
    box.append(flexibleDays(min, max));
    box.hidden = false;
  } catch {
    // Bestpreise sind Beiwerk.
  }
}

/**
 * ANDERE TAGE: der günstigste Preis an den Tagen um den Reisetag, dazu eine
 * Empfehlung, welcher Tag und wann buchen.
 *
 * Vorher stand hier nur ein Knopf "Flexibel? Andere Tage vergleichen" unter
 * den Preisen des Tages - was er tut, sah man erst danach, und eine Aussage
 * gab es nicht. Jetzt lädt die Leiste von selbst, sobald sie ins Bild
 * kommt (sieben Tage sind sieben Anfragen bei der DB, die soll niemand
 * zahlen, der nicht hinsieht). Der Reisetag selbst kommt aus den Preisen
 * darüber, ohne eigene Anfrage. Ein Tipp auf einen Tag sucht dort neu.
 *
 * @param {?number} minHeute günstigster Preis am Reisetag (oben schon geladen)
 * @param {?number} maxHeute teuerster Preis am Reisetag
 */
export function flexibleDays(minHeute = null, maxHeute = null) {
  const wrap = document.createElement('div');
  wrap.className = 'bp__days';
  const titel = document.createElement('div');
  titel.className = 'bp__head bp__days-head';
  titel.textContent = 'Günstiger an einem anderen Tag?';
  const status = document.createElement('p');
  status.className = 'bp__days-status';
  status.textContent = 'Lade die Preise der Tage um den Reisetag …';
  wrap.append(titel, status);

  let geladen = false;
  const lade = async () => {
    if (geladen) return;
    geladen = true;
    const reisetag = state.date;
    const heute = localDateTime(Date.now()).date;
    const tage = [-3, -2, -1, 0, 1, 2, 3]
      .map((d) => { const t = new Date(`${reisetag}T12:00:00`); t.setDate(t.getDate() + d); return localDateTime(t.getTime()).date; })
      .filter((t) => t >= heute);
    const ergebnis = new Map();
    if (minHeute != null) ergebnis.set(reisetag, minHeute);
    const frage = async (tag) => {
      try {
        const res = await api.bestPrices({
          from: state.from.id, to: state.to.id, date: tag,
          travelClass: state.travelClass, discounts: state.discounts, products: state.products,
        });
        const p = (res.intervals || []).map((x) => x.amount).filter((v) => typeof v === 'number');
        ergebnis.set(tag, p.length ? Math.min(...p) : null);
      } catch { ergebnis.set(tag, null); }
    };
    const offen = tage.filter((t) => !ergebnis.has(t));
    for (let i = 0; i < offen.length; i += 3) await Promise.all(offen.slice(i, i + 3).map(frage));
    // Inzwischen anders gesucht: diese Leiste gehört zu einer alten Suche.
    if (!wrap.isConnected || state.date !== reisetag) return;

    const preise = [...ergebnis.values()].filter((v) => v != null);
    if (!preise.length) { status.textContent = 'Für diese Tage nennt die DB keine Preise.'; return; }
    const min = Math.min(...preise);
    const leiste = document.createElement('div');
    leiste.className = 'bp__dayrow';
    for (const tag of tage) {
      const v = ergebnis.get(tag);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'bp__day' + (tag === reisetag ? ' is-current' : '') + (v === min ? ' is-best' : '');
      const d = new Date(`${tag}T12:00:00`);
      const kopf = document.createElement('span');
      kopf.className = 'bp__day-name';
      kopf.textContent = d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric' });
      const preis = document.createElement('span');
      preis.className = 'bp__day-price';
      preis.textContent = v == null ? '–' : kurzPreis(v);
      // Säule (v2.0): Höhe nach Preis, der teuerste Tag ganz hoch.
      const saeule = document.createElement('i');
      saeule.className = 'bp__day-bar';
      b.style.setProperty('--h', v == null ? '0' : (v / Math.max(...preise)).toFixed(3));
      b.append(preis, saeule, kopf);
      b.disabled = v == null;
      b.title = v == null ? 'Kein Preis' : `ab ${money(v, 'EUR')} — antippen, um an diesem Tag zu suchen`;
      b.addEventListener('click', () => {
        state.date = tag;
        $('#date').value = tag;
        runSearch();
      });
      leiste.append(b);
    }
    const rat = document.createElement('div');
    rat.className = 'bp__advice';
    for (const satz of bookingAdvice(tage, ergebnis, reisetag, heute, maxHeute)) {
      const p = document.createElement('p');
      const fett = document.createElement('strong');
      fett.textContent = satz.kurz;
      p.append(fett, ' ' + satz.warum);
      rat.append(p);
    }
    status.replaceWith(leiste, rat);
  };

  // Erst laden, wenn die Leiste ins Bild kommt.
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((eintraege) => {
      if (eintraege.some((e) => e.isIntersecting)) { io.disconnect(); lade(); }
    }, { rootMargin: '200px' });
    queueMicrotask(() => io.observe(wrap));
  } else {
    queueMicrotask(lade);
  }
  return wrap;
}

/** Kurz und gerundet, in der Anzeigewährung (DB-Preise sind Euro). */
export function kurzPreis(v) {
  const kurz = convertAmount(v, 'EUR');
  return kurz == null ? `${v.toFixed(0)} €`
    : `${kurz.toFixed(0)} ${{ EUR: '€', CHF: 'CHF', GBP: '£' }[displayCurrency()]}`;
}

/**
 * Bundesweite Feiertage (und Heiligabend, Silvester) eines Jahres als
 * 'YYYY-MM-DD' -> Name. Ostern nach der Gaußschen Osterformel.
 */
export function feiertage(jahr) {
  const a = jahr % 19, b = Math.floor(jahr / 100), c = jahr % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const monat = Math.floor((h + l - 7 * m + 114) / 31), tag = ((h + l - 7 * m + 114) % 31) + 1;
  const ostern = Date.UTC(jahr, monat - 1, tag);
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const plus = (n) => iso(ostern + n * 86_400_000);
  return new Map([
    [`${jahr}-01-01`, 'Neujahr'], [plus(-2), 'Karfreitag'], [plus(0), 'Ostern'], [plus(1), 'Ostermontag'],
    [`${jahr}-05-01`, '1. Mai'], [plus(39), 'Christi Himmelfahrt'], [plus(49), 'Pfingsten'], [plus(50), 'Pfingstmontag'],
    [`${jahr}-10-03`, 'Tag der Deutschen Einheit'], [`${jahr}-12-24`, 'Heiligabend'],
    [`${jahr}-12-25`, 'Weihnachten'], [`${jahr}-12-26`, 'Weihnachten'], [`${jahr}-12-31`, 'Silvester'],
  ]);
}

/** Der Feiertag am Tag selbst bzw. bis zu zwei Tage davor oder danach - oder null. */
export function feiertagAm(t, spanne = 0) {
  const ms = Date.parse(`${t}T12:00:00Z`);
  for (let n = 0; n <= spanne; n++) {
    for (const v of n === 0 ? [0] : [-n, n]) {
      const tag = new Date(ms + v * 86_400_000).toISOString().slice(0, 10);
      const name = feiertage(Number(tag.slice(0, 4))).get(tag);
      if (name) return name;
    }
  }
  return null;
}

/**
 * EMPFEHLUNG: welcher Tag und wann buchen - je ein Satz mit Begründung.
 *
 * Grundlage sind die Preise oben und die Regeln der DB-Sparpreise: Es sind
 * Kontingente je Zug. Sind die günstigen verkauft, gilt die nächste Stufe;
 * dass ein Preis später wieder fällt, ist die Ausnahme. Gibt es an keinem
 * Tag einen Unterschied, ist es der Flexpreis (oder der Vorverkauf der
 * Sparpreise ist noch nicht offen).
 *
 * @returns {{kurz: string, warum: string}[]}
 */
export function bookingAdvice(tage, ergebnis, reisetag, heute, maxHeute = null) {
  const out = [];
  const mitPreis = tage.filter((t) => ergebnis.get(t) != null);
  if (!mitPreis.length) return out;
  const preis = (t) => ergebnis.get(t);
  const min = Math.min(...mitPreis.map(preis));
  const max = Math.max(...mitPreis.map(preis));
  const besterTag = mitPreis.find((t) => preis(t) === min);
  const name = (t) => new Date(`${t}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'numeric' });
  const wd = (t) => new Date(`${t}T12:00:00`).getDay();
  const eigen = preis(reisetag);

  // 1. WELCHER TAG
  if (eigen != null && besterTag !== reisetag && eigen - min >= 2) {
    const ruhig = [2, 3, 4, 6].includes(wd(besterTag));
    // FEIERTAGE: Davor und danach (Brückentage, Heimfahrten) sind viele
    // unterwegs, am Feiertag selbst wenige.
    const amFeiertag = feiertagAm(besterTag);
    const umFeiertag = feiertagAm(reisetag, 2);
    // "ab 44 € – 23 € günstiger" las sich wie eine Rechnung (gemeldet):
    // jetzt in Worten.
    out.push({
      kurz: `Am ${name(besterTag)} ab ${kurzPreis(min)}, ${kurzPreis(eigen - min)} weniger als an deinem Reisetag.`,
      warum: amFeiertag && !feiertagAm(reisetag)
        ? `Am Feiertag selbst (${amFeiertag}) fahren wenige Leute, deshalb sind dort länger Sparpreise übrig.`
        : umFeiertag
          ? `Rund um ${/^(1\.|Tag)/.test(umFeiertag) ? 'den ' : ''}${umFeiertag} sind viele unterwegs, an deinem Reisetag sind die günstigen Kontingente deshalb schneller weg.`
          : ruhig
            ? 'Dienstag bis Donnerstag und samstags fahren weniger Pendler und Wochenendreisende, deshalb sind dort länger Sparpreise übrig.'
            : 'An diesem Tag sind auf der Strecke noch mehr günstige Kontingente frei.',
    });
  } else if (eigen != null && max - min >= 2) {
    out.push({
      kurz: 'Dein Reisetag ist schon der günstigste.',
      warum: `Die Tage drumherum kosten bis zu ${kurzPreis(max - min)} mehr.`,
    });
  }

  // 2. WANN BUCHEN
  const tageBis = Math.round((new Date(`${reisetag}T12:00:00`) - new Date(`${heute}T12:00:00`)) / 86_400_000);
  const flach = max - min < 1 && (maxHeute == null || maxHeute - min < 1);
  if (flach && tageBis > 120) {
    out.push({
      kurz: 'In ein paar Wochen noch einmal schauen.',
      warum: 'Überall derselbe Preis – vermutlich sind die Sparpreise für diesen Zeitraum noch nicht im Verkauf.',
    });
  } else if (flach) {
    out.push({
      kurz: 'Warten bringt nichts.',
      warum: 'An allen Tagen und zu allen Zeiten gilt derselbe Preis, meist der Flexpreis – günstigere Kontingente gibt es hier nicht.',
    });
  } else if (tageBis <= 7) {
    out.push({
      kurz: 'Bald buchen.',
      warum: 'In der letzten Woche vor der Fahrt sind die günstigen Kontingente oft schon verkauft; billiger wird es dann selten.',
    });
  } else {
    out.push({
      kurz: 'Am besten jetzt buchen.',
      warum: 'Sparpreise sind Kontingente je Zug: Sind die günstigen weg, gilt die nächste Preisstufe. Dass ein Preis später fällt, ist die Ausnahme. Sparpreise binden an den Zug.',
    });
  }
  return out;
}
