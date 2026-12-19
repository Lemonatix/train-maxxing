/**
 * Wetter an den Halten.
 *
 * Teil von render.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { formatTime } from '../scoring.js';
import { el } from './util.js';

/**
 * Alle Tarife einer Verbindung, zum Aufklappen.
 *
 * Die Liste zeigt den günstigsten Preis - meist einen Super Sparpreis mit
 * Zugbindung, ohne dass das dasteht. Hier stehen die übrigen daneben, mit
 * ihren Bedingungen und dem Preis einer Sitzplatzreservierung. Geladen wird
 * erst beim Aufklappen: die DB-Antwort ist groß, und die meisten schauen es
 * sich für die meisten Verbindungen nie an.
 */
/**
 * Das Wetter als Emoji, wie früher - farbig, Regen und Nacht auf einen
 * Blick. Bright Sky meldet bei 72 % Regen oft nur "bewölkt": ab 50 %
 * Regenwahrscheinlichkeit zeigt das Symbol darum Regen, bei Frost Schnee.
 * (Von Dezember 2026 bis 1.8 waren es Strichzeichnungen, weil der Mond auf
 * einem Gerät als Kästchen ankam - Emojis hängen an den Schriften des Geräts.)
 * Nebel heißt hier 🌁, gezeichnet wird er aber selbst (NEBEL_SVG): 🌫 kam
 * auf Android als Kästchen an, und 🌁 ist eigentlich eine Brücke.
 * Dazu nennt .wx__icon die Emoji-Schriften ausdrücklich (style.css).
 */
export const WX_EMOJI = {
  'clear-day': '☀️', 'clear-night': '🌙', 'partly-cloudy-day': '⛅', 'partly-cloudy-night': '☁️',
  cloudy: '☁️', fog: '🌁', wind: '💨', rain: '🌧️', sleet: '🌨️', snow: '❄️', hail: '🌨️', thunderstorm: '⛈️',
};
/** Das Symbol zu einem Vorhersagewert: icon von Bright Sky, korrigiert über die Regenwahrscheinlichkeit. */
export function wxSymbol(w) {
  const name = w?.icon;
  const nass = ['clear-day', 'clear-night', 'partly-cloudy-day', 'partly-cloudy-night', 'cloudy', 'wind'].includes(name)
    && (w?.precipitationProbability ?? 0) >= 50;
  if (nass) return (w?.temperature ?? 5) <= 0 ? '🌨️' : '🌧️';
  return WX_EMOJI[name] || '🌡️';
}
/**
 * NEBEL GEZEICHNET: 🌁 ist eine Brücke im Nebel - auf dem Handy las man
 * darin eher eine Stadt bei Nacht. 🌫️ wäre richtig, kam auf Android aber
 * als Kästchen an. Deshalb eine eigene kleine Zeichnung in Emoji-Farben:
 * eine graue Wolke, davor drei Nebelstreifen. Unabhängig von den Schriften
 * des Geräts, im hellen wie im dunklen Design gleich.
 */
export const NEBEL_SVG = '<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">'
  + '<path d="M6.5 13.5a4 4 0 0 1 .6-7.95A5.5 5.5 0 0 1 17.6 7a3.5 3.5 0 0 1 .4 6.5z" fill="#c9d1da"/>'
  + '<g stroke-linecap="round" stroke-width="2.2" fill="none">'
  + '<path d="M3 14.5h13" stroke="#8d99a6"/>'
  + '<path d="M6 18h15" stroke="#a7b2bd"/>'
  + '<path d="M3 21.5h11" stroke="#8d99a6"/>'
  + '</g></svg>';

/** Das Wettersymbol als Span. */
export function wxIcon(w) {
  const zeichen = wxSymbol(w);
  const i = el('span', 'wx__icon', zeichen === '🌁' ? '' : zeichen);
  if (zeichen === '🌁') {
    i.classList.add('wx__icon--svg');
    i.innerHTML = NEBEL_SVG;
  }
  i.setAttribute('aria-hidden', 'true');
  return i;
}
export const WX_TEXT = {
  'clear-day': 'klar', 'clear-night': 'klar', 'partly-cloudy-day': 'teils bewölkt', 'partly-cloudy-night': 'teils bewölkt',
  cloudy: 'bewölkt', fog: 'Nebel', wind: 'windig', rain: 'Regen', sleet: 'Schneeregen', snow: 'Schnee',
  hail: 'Hagel', thunderstorm: 'Gewitter',
};

/**
 * Die Orte für das Wetter: das Ziel bei Ankunft und die Umstiege. Nur bis
 * zehn Tage voraus (weiter reicht die Vorhersage nicht) und nicht für
 * Reisen, die schon vorbei sind.
 *
 * @returns {Array<{name: string, lat: number, lon: number, time: number, ziel: boolean}>}
 */
export function weatherPoints(journey, jetzt = Date.now()) {
  const out = [];
  const legs = (journey?.legs || []).filter((l) => l.mode !== 'walk');
  legs.forEach((l, i) => {
    const o = l.to;
    const t = Date.parse(l.arrivalReal || l.arrival || '');
    if (typeof o?.lat !== 'number' || typeof o?.lon !== 'number' || !Number.isFinite(t)) return;
    if (t < jetzt - 3600_000 || t > jetzt + 10 * 86400_000) return;
    out.push({ name: o.name || '', lat: o.lat, lon: o.lon, time: Math.floor(t / 1000), ziel: i === legs.length - 1 });
  });
  return out.slice(-6);
}

/**
 * Die Orte für den Reiter "Wetter" eines Zuges: Einstieg, Halte unterwegs
 * und Ausstieg, je zu der Zeit, zu der der Zug dort ist. Höchstens sechs
 * (so viele fragt der Server auf einmal) - bei langen Läufen gleichmäßig
 * verteilt, Ein- und Ausstieg immer dabei.
 *
 * @returns {Array<{name: string, lat: number, lon: number, time: number, iso: string}>}
 */
export function legWeatherPoints(leg, jetzt = Date.now()) {
  const halte = [
    { ...leg?.from, departure: leg?.departure, departureReal: leg?.departureReal },
    ...(leg?.stops || []),
    { ...leg?.to, arrival: leg?.arrival, arrivalReal: leg?.arrivalReal },
  ];
  const punkte = [];
  halte.forEach((s, i) => {
    const iso = i === halte.length - 1
      ? s.arrivalReal || s.arrival
      : s.departureReal || s.departure || s.arrivalReal || s.arrival;
    const t = Date.parse(iso || '');
    if (typeof s?.lat !== 'number' || typeof s?.lon !== 'number' || !Number.isFinite(t)) return;
    if (t < jetzt - 3600_000 || t > jetzt + 10 * 86400_000) return;
    // Doppelte (der Lauf enthält Ein- und Ausstieg oft selbst) und Halte im
    // selben Ort nur einmal.
    const letzter = punkte[punkte.length - 1];
    if (letzter && Math.abs(letzter.lat - s.lat) < 0.02 && Math.abs(letzter.lon - s.lon) < 0.02) {
      if (i === halte.length - 1) punkte[punkte.length - 1] = { name: s.name || '', lat: s.lat, lon: s.lon, time: Math.floor(t / 1000), iso };
      return;
    }
    punkte.push({ name: s.name || '', lat: s.lat, lon: s.lon, time: Math.floor(t / 1000), iso });
  });
  if (punkte.length <= 6) return punkte;
  const out = [];
  for (let k = 0; k < 6; k++) out.push(punkte[Math.round((k * (punkte.length - 1)) / 5)]);
  return out;
}

/** Reiter "Wetter": wie es unterwegs aussieht, Halt für Halt. */
export function weatherInto(body, leg, actions) {
  const punkte = legWeatherPoints(leg);
  body.replaceChildren(el('p', 'fahrt__muted', 'Lade Wetter …'));
  actions.loadWeather(punkte).then((res) => {
    const werte = res?.points || [];
    const zeilen = [];
    punkte.forEach((p, i) => {
      const w = werte[i];
      if (!w || typeof w.temperature !== 'number') return;
      const zeile = el('div', 'wx__row');
      const regen = (w.precipitationProbability ?? 0) >= 30 ? `Regen\u00a0${w.precipitationProbability}\u00a0%` : null;
      const boeen = (w.gust ?? 0) >= 50 ? `Böen\u00a0${Math.round(w.gust)}\u00a0km/h` : null;
      zeile.append(
        el('span', 'wx__time', formatTime(p.iso)),
        wxIcon(w),
        el('span', 'wx__temp', `${Math.round(w.temperature)}\u00a0°C`),
        el('span', 'wx__place', p.name),
        el('span', 'wx__what', [WX_TEXT[w.icon], regen, boeen].filter(Boolean).join(' · ')),
      );
      zeile.title = `Vorhersage des DWD${w.station ? ` (Station ${w.station})` : ''}, über Bright Sky.`;
      zeilen.push(zeile);
      for (const a of (w.alerts || []).filter((x) => x.rail)) {
        zeilen.push(el('p', 'wx__alert' + (a.severity === 'severe' || a.severity === 'extreme' ? ' is-severe' : ''),
          `⚠ ${a.headline || a.event} – kann den Bahnverkehr stören`));
      }
    });
    if (!zeilen.length) {
      body.replaceChildren(el('p', 'fahrt__muted', 'Für diese Fahrt gibt es gerade keine Vorhersage.'));
      return;
    }
    const liste = el('div', 'wx wx--tab');
    liste.append(...zeilen);
    // Die Quelle zugeklappt unter "ⓘ Infos", wie beim Bahnhofsplan -
    // vorher ein Absatz unter der Liste.
    const info = el('details', 'xfer__info');
    const kopf = el('summary', null, 'ⓘ Infos');
    kopf.addEventListener('click', (e) => e.stopPropagation());
    info.append(kopf, ...[
      'Vorhersage des Deutschen Wetterdienstes (MOSMIX, über Bright Sky) zur Uhrzeit, zu der der Zug dort ist.',
      'Jeder Halt bekommt die Werte der nächsten Wetterstation. Zwischen einer Station in der Stadt und einer '
        + 'am Stadtrand liegen im Winter oft ein paar Grad, auch wenn die Halte nah beieinander sind.',
      'Warnungen gibt es nur für Deutschland.',
    ].map((t) => el('p', 'xfer__source', t)));
    body.replaceChildren(liste, info);
  }).catch(() => {
    body.replaceChildren(el('p', 'fahrt__muted', 'Das Wetter ist gerade nicht abrufbar.'));
  });
}

/**
 * "Wetter in Bern bei Ankunft: 3 °C, Regen (70 %)" und amtliche Warnungen,
 * die den Bahnverkehr stören können (Sturm, Schnee, Glätte, Gewitter) - am
 * Ziel und an den Umstiegen. Geladen, wenn die Details aufgehen.
 */
export function renderWeather(journey, actions) {
  if (!actions?.loadWeather) return null;
  const punkte = weatherPoints(journey);
  if (!punkte.some((p) => p.ziel)) return null;
  const box = el('div', 'wx');
  box.hidden = true;
  actions.loadWeather(punkte).then((res) => {
    const werte = res?.points || [];
    const teile = [];
    punkte.forEach((p, i) => {
      const w = werte[i];
      if (!w) return;
      if (p.ziel && typeof w.temperature === 'number') {
        const zeile = el('p', 'wx__line');
        const regen = (w.precipitationProbability ?? 0) >= 30 ? ` · Regen\u00a0${w.precipitationProbability}\u00a0%` : '';
        const boeen = (w.gust ?? 0) >= 60 ? ` · Böen\u00a0${Math.round(w.gust)}\u00a0km/h` : '';
        zeile.append(
          wxIcon(w),
          el('span', null, `${p.name} bei Ankunft: ${Math.round(w.temperature)}\u00a0°C, ${WX_TEXT[w.icon] || '–'}${regen}${boeen}`),
        );
        zeile.title = `Vorhersage des DWD${w.station ? ` (Station ${w.station})` : ''}, über Bright Sky.`;
        teile.push(zeile);
      }
      for (const a of (w.alerts || []).filter((x) => x.rail)) {
        const warn = el('p', 'wx__alert' + (a.severity === 'severe' || a.severity === 'extreme' ? ' is-severe' : ''),
          `⚠ ${a.headline || a.event} in ${p.name} – kann den Bahnverkehr stören`);
        warn.title = 'Amtliche Warnung des Deutschen Wetterdienstes';
        teile.push(warn);
      }
    });
    if (teile.length) {
      box.replaceChildren(...teile);
      box.hidden = false;
    }
  }).catch(() => { /* Wetter ist Beiwerk */ });
  return box;
}
