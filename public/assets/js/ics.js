/**
 * Eine Reise als Kalendereintrag (iCalendar, RFC 5545).
 *
 * WOZU: Die gemerkte Reise für Freitag steht in der App - der Freitag
 * selbst aber im Kalender. Ein Eintrag dort zeigt die Abfahrt neben den
 * übrigen Terminen, erinnert über den Kalender und kennt Züge und Gleise,
 * auch ohne die App zu öffnen.
 *
 * EIN Termin je Reise, von der ersten Abfahrt bis zur letzten Ankunft; die
 * Züge, Umstiege und Gleise stehen in der Beschreibung. Ein Termin je Zug
 * wäre genauer, füllt den Kalender aber mit Bruchstücken einer einzigen
 * Fahrt - so macht es auch die Kalenderfunktion der DB.
 *
 * Die Zeiten stehen in UTC ("Z"). Eine Reise über die Grenze nach London
 * hat zwei Zonen; UTC ist die eine Angabe, die jeder Kalender richtig in
 * die eigene Zeit umrechnet.
 *
 * Reine Funktionen bis auf downloadIcs() - geprüft in bin/test_units.mjs.
 */
import { gleisWort } from './render/platform.js';

/** Ein ISO-Zeitstempel mit Zone als iCalendar-UTC: 20261218T071500Z. */
export function icsTime(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/**
 * Text für ein iCalendar-Feld maskieren.
 *
 * Backslash zuerst - sonst würde der Backslash vor einem Komma noch einmal
 * verdoppelt. Zeilenumbrüche werden zum wörtlichen "\n", das der Kalender
 * wieder als Umbruch zeigt.
 */
export function icsEscape(text) {
  return String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * Zeilen nach 75 Bytes falten (RFC 5545, 3.1).
 *
 * BYTES, nicht Zeichen: "Zürich" ist sechs Zeichen, aber sieben Bytes. Wer
 * nach Zeichen faltet, schneidet bei langen Beschreibungen mit Umlauten ein
 * Zeichen mitten durch - Outlook zeigt dann Ersatzzeichen. Gefaltet wird
 * deshalb nur zwischen ganzen Zeichen.
 */
export function icsFold(line) {
  const enc = new TextEncoder();
  const teile = [];
  let aktuell = '';
  let bytes = 0;
  // Die erste Zeile darf 75 Bytes haben, jede Fortsetzung 74 plus das
  // führende Leerzeichen.
  let grenze = 75;
  for (const zeichen of line) {
    const n = enc.encode(zeichen).length;
    if (bytes + n > grenze) {
      teile.push(aktuell);
      aktuell = '';
      bytes = 0;
      grenze = 74;
    }
    aktuell += zeichen;
    bytes += n;
  }
  teile.push(aktuell);
  return teile.join('\r\n ');
}

/** "08:15" in Ortszeit des Browsers - für die Beschreibung. */
function uhr(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '--:--';
  return new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Die Beschreibung: je Zug eine Zeile, Umstiege und Fußwege dazwischen.
 *
 *   08:00 München Hbf (Gl. 14) - ICE 618 Richtung Hamburg-Altona
 *   14:00 an Hamburg Hbf (Gl. 7)
 *
 * @param {(leg: object) => string} label  Zugbezeichnung, wie die App sie zeigt
 */
function beschreibung(journey, label) {
  const zeilen = [];
  for (const leg of journey.legs || []) {
    if (leg.mode === 'walk') {
      if (leg.changesPlace && leg.to?.name) {
        zeilen.push(`Fußweg zu ${leg.to.name}${leg.durationMin ? ` (${leg.durationMin} min)` : ''}`);
      }
      continue;
    }
    const gleisAb = leg.from?.platform ? ` (${gleisWort(leg)} ${leg.from.platform})` : '';
    const gleisAn = leg.to?.platform ? ` (${gleisWort(leg)} ${leg.to.platform})` : '';
    const richtung = leg.direction ? ` Richtung ${leg.direction}` : '';
    zeilen.push(`${uhr(leg.departure)} ${leg.from?.name || '?'}${gleisAb} - ${label(leg)}${richtung}`);
    zeilen.push(`${uhr(leg.arrival)} an ${leg.to?.name || '?'}${gleisAn}`);
  }
  zeilen.push('');
  zeilen.push('Fahrplanzeiten. Aktuelle Lage und Gleiswechsel in train-maxxing unter "Reisen".');
  return zeilen.join('\n');
}

/**
 * Eine Reise als vollständige .ics-Datei.
 *
 * @param {object} journey  Verbindung, wie sie in den gemerkten Reisen liegt
 * @param {object} opts
 * @param {string} opts.uid          stabile Kennung - dieselbe Reise zweimal
 *                                   exportiert ersetzt den Termin, statt ihn zu
 *                                   verdoppeln (bei Kalendern, die das beachten)
 * @param {(leg: object) => string} opts.label  Zugbezeichnung
 * @param {Date}   [opts.now]        für den Zeitstempel, in Tests fest
 * @returns {?string} null, wenn Abfahrt oder Ankunft fehlen
 */
export function journeyToIcs(journey, { uid, label, now = new Date() }) {
  const zuege = (journey?.legs || []).filter((l) => l.mode !== 'walk');
  const start = icsTime(journey?.departure || zuege[0]?.departure);
  const ende = icsTime(journey?.arrival || zuege[zuege.length - 1]?.arrival);
  if (!start || !ende) return null;

  const erster = zuege[0];
  const letzter = zuege[zuege.length - 1];
  const von = erster?.from?.name || journey.legs?.[0]?.from?.name || '';
  const nach = letzter?.to?.name || journey.legs?.[journey.legs.length - 1]?.to?.name || '';
  const ort = von + (erster?.from?.platform ? `, ${gleisWort(erster, true)} ${erster.from.platform}` : '');

  const zeilen = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//train-maxxing//Reisen//DE',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${icsEscape(uid)}`,
    `DTSTAMP:${icsTime(now.toISOString())}`,
    `DTSTART:${start}`,
    `DTEND:${ende}`,
    `SUMMARY:${icsEscape(`${von} → ${nach}`)}`,
    `LOCATION:${icsEscape(ort)}`,
    `DESCRIPTION:${icsEscape(beschreibung(journey, label))}`,
    // Die Reisezeit ist belegt - andere Termine sollen sich nicht darüber legen.
    'TRANSP:OPAQUE',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  // CRLF ist Pflicht; viele Kalender lesen zwar auch LF, Outlook nicht immer.
  return zeilen.map(icsFold).join('\r\n') + '\r\n';
}

/** Dateiname ohne Zeichen, die Windows oder iOS stören: "2026-12-18_Muenchen-Hamburg.ics". */
export function icsFileName(journey) {
  const zuege = (journey?.legs || []).filter((l) => l.mode !== 'walk');
  const tag = String(journey?.departure || '').slice(0, 10) || 'reise';
  const sauber = (s) => String(s || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 30);
  const von = sauber(zuege[0]?.from?.name);
  const nach = sauber(zuege[zuege.length - 1]?.to?.name);
  return `${tag}_${von || 'Start'}-${nach || 'Ziel'}.ics`;
}

/**
 * Die Datei anbieten. Auf dem iPhone öffnet Safari daraufhin den
 * Kalender-Import, auf Android landet sie im Download und öffnet sich mit
 * einem Tipp im Kalender.
 */
export function downloadIcs(name, text) {
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  // Erst später freigeben: manche Browser lesen die Adresse asynchron.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
