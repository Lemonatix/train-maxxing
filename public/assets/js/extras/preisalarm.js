/**
 * PREISALARM an einer gemerkten Reise: Wunschpreis eintragen, und das
 * Telefon meldet sich, sobald die DB ihn für genau diese Verbindung anbietet.
 * Geprüft wird auf dem Server (lib/PriceWatch.php), etwa alle drei Stunden.
 *
 * Der Alarm gehört zum Gerät, nicht zum Abgleich: eine Benachrichtigung geht
 * immer an ein bestimmtes Telefon.
 */
import { api } from '../api.js';
import { trips } from '../trips.js';
import { LiveTracker } from '../live.js';
import { IS_IOS, IS_STANDALONE, el } from '../live/util.js';
import { pushAnmelden, pushBestehend, pushErlaubnis } from '../live/pushAnmeldung.js';

const KEY = 'train-maxxing:preisalarme';
/** So oft wird der Stand vom Server geholt, solange der Reisen-Tab offen ist. */
const FRISCH_MS = 10 * 60_000;
const listeners = new Set();
let geholt = 0;

const euro = (v) => `${v.toFixed(2).replace('.', ',')} €`;
const EVA = /^\d{7}$/;

/** key -> {target, last, checked, told} */
function lies() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function schreib(v) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* dann nur auf dem Server */ }
  for (const fn of listeners) fn();
}
const uebernimm = (watches) => schreib(Object.fromEntries((watches || []).map((w) => [w.key, { target: w.target, last: w.last, checked: w.checked * 1000, told: w.told }])));

export const preisalarm = {
  get: (key) => lies()[key] || null,
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  /** Den Stand vom Server holen - nur, wenn es Alarme gibt. */
  frische() {
    if (!Object.keys(lies()).length || Date.now() - geholt < FRISCH_MS) return;
    geholt = Date.now();
    pushBestehend().then((subscription) => subscription && api.priceWatch({ op: 'list', subscription }))
      .then((r) => r && uebernimm(r.watches)).catch(() => {});
  },
};

/**
 * Was der Server wissen muss, oder null: ohne echten Preis der DB gibt es
 * nichts zu vergleichen, und kurz vor der Abfahrt keinen Sparpreis mehr.
 */
export function alarmReise(trip, now = Date.now()) {
  const j = trip?.journey;
  const p = j?.price;
  const zuege = (j?.legs || []).filter((l) => l.mode === 'train');
  if (!zuege.length || !p || p.estimated || p.covered || !(p.amount > 0) || (p.currency || 'EUR') !== 'EUR') return null;
  const [a, b] = [zuege[0], zuege[zuege.length - 1]];
  if (!EVA.test(String(a.from?.id)) || !EVA.test(String(b.to?.id)) || Date.parse(a.departure) - now < 6 * 3600_000) return null;
  return {
    key: trip.key, from: String(a.from.id), to: String(b.to.id), fromName: a.from.name, toName: b.to.name,
    dep: a.departure, arr: b.arrival, class: trip.travelClass === 1 ? 1 : 2, discounts: trip.discounts || [],
  };
}

/** Vorschlag: gut ein Zehntel unter dem heutigen Preis, auf ganze Euro. */
export const vorschlag = (preis) => Math.max(1, Math.floor(preis * 0.88));

const knopf = (text, fn, cls = 'live-btn') => {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
  return b;
};

/** Offene Formulare je Reise: die Liste wird immer wieder neu gezeichnet. */
const offen = new Map();

function formular(trip, reise, fertig) {
  const box = el('div', 'alarm');
  box.addEventListener('click', (e) => e.stopPropagation());
  const alt = preisalarm.get(trip.key);
  const preis = alt?.last ?? trip.journey.price.amount;
  const label = el('label', 'geld__preis', 'Melden, sobald es höchstens kostet');
  const feld = el('input');
  Object.assign(feld, { type: 'text', inputMode: 'decimal', value: String(alt?.target ?? vorschlag(preis)).replace('.', ',') });
  const euroFeld = el('span', 'geld__euro');
  euroFeld.append(feld, '€');
  label.append(euroFeld);
  const hin = el('p', 'geld__hin', `Zuletzt kostete diese Verbindung ${euro(preis)}. Geprüft wird etwa alle drei Stunden, bis zur Abfahrt.`);
  const an = knopf(alt ? 'Ändern' : 'Einschalten', async () => {
    const ziel = Number.parseFloat(feld.value.replace(',', '.'));
    if (!(ziel >= 1 && ziel <= 2000)) { hin.textContent = 'Bitte einen Preis in Euro eintragen.'; return; }
    if (ziel >= preis) { hin.textContent = `Sie kostet schon ${euro(preis)}. Trag einen niedrigeren Preis ein.`; return; }
    if (!LiveTracker.canPush()) {
      hin.textContent = IS_IOS && !IS_STANDALONE
        ? 'Auf dem iPhone geht das nur mit der App auf dem Home-Bildschirm: Teilen, dann „Zum Home-Bildschirm“.'
        : 'Dieser Browser kann keine Benachrichtigungen empfangen.';
      return;
    }
    an.disabled = true;
    hin.textContent = 'Wird eingeschaltet …';
    try {
      if (await pushErlaubnis() !== 'granted') {
        hin.textContent = 'Benachrichtigungen sind blockiert. Freigeben lassen sie sich in den Einstellungen des Browsers.';
        return;
      }
      const { subscription } = await pushAnmelden();
      const r = await api.priceWatch({ op: 'set', subscription, trip: { ...reise, age: api.age() }, target: ziel, price: preis });
      uebernimm(r.watches);
      if (!r.running) { hin.textContent = 'Gespeichert. Der Minutentakt des Servers läuft aber gerade nicht, solange kommt keine Meldung.'; return; }
      offen.delete(trip.key);
      fertig();
    } catch (err) {
      hin.textContent = `Das ging nicht: ${err.message}`;
    } finally { an.disabled = false; }
  }, 'live-btn is-on');
  const reihe = el('div', 'geld__reihe');
  reihe.append(an);
  if (alt) {
    reihe.append(knopf('Löschen', async (b) => {
      b.disabled = true;
      try {
        const subscription = await pushBestehend();
        // Ohne Anmeldung erreicht einen der Alarm ohnehin nicht mehr.
        if (subscription) uebernimm((await api.priceWatch({ op: 'remove', subscription, key: trip.key })).watches);
        else { const v = lies(); delete v[trip.key]; schreib(v); }
        offen.delete(trip.key);
        fertig();
      } catch (err) { hin.textContent = `Das ging nicht: ${err.message}`; b.disabled = false; }
    }));
  }
  reihe.append(knopf('Schließen', () => { offen.delete(trip.key); fertig(); }));
  box.append(label, hin, reihe);
  return box;
}

/**
 * Knopf und Zeile für die Karte einer gemerkten Reise.
 *
 * @returns {{knopf: ?HTMLElement, zeile: ?HTMLElement}}
 */
export function alarmTeile(trip, neuZeichnen) {
  const reise = alarmReise(trip);
  const alt = preisalarm.get(trip.key);
  if (!reise) return { knopf: null, zeile: null };
  const b = knopf(alt ? `Alarm unter ${euro(alt.target)}` : 'Preisalarm', () => {
    if (offen.has(trip.key)) offen.delete(trip.key);
    else offen.set(trip.key, formular(trip, reise, neuZeichnen));
    neuZeichnen();
  }, `live-btn${alt ? ' is-on' : ''}`);
  b.setAttribute('aria-expanded', String(offen.has(trip.key)));
  b.title = 'Benachrichtigen, sobald diese Verbindung deinen Wunschpreis erreicht.';
  if (offen.has(trip.key)) return { knopf: b, zeile: offen.get(trip.key) };
  if (!alt) return { knopf: b, zeile: null };
  const wann = new Date(alt.checked).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const erreicht = alt.last != null && alt.last <= alt.target;
  return {
    knopf: b,
    zeile: el('p', `alarm__stand${erreicht ? ' is-gut' : ''}`, alt.last == null ? `Zuletzt kein Preis, vielleicht ausverkauft (${wann}).`
      : `${erreicht ? 'Wunschpreis erreicht: ' : 'Zuletzt '}${euro(alt.last)} (${wann}).`),
  };
}

// Eine gelöschte Reise braucht keinen Alarm mehr.
trips.onChange(() => {
  const da = new Set(trips.all().map((t) => t.key));
  const weg = Object.keys(lies()).filter((k) => !da.has(k));
  if (!weg.length) return;
  const v = lies();
  for (const k of weg) delete v[k];
  schreib(v);
  pushBestehend().then((subscription) => {
    if (subscription) for (const key of weg) api.priceWatch({ op: 'remove', subscription, key }).catch(() => {});
  });
});
