/**
 * Teilen: die Suche in der Adresszeile ablegen und wieder einlesen.
 *
 * Teil der Startseite, aufgeteilt aus app.js (v2.0). Die Funktionen sind
 * dieselben wie vorher; was mehrere Teile brauchen, wird importiert.
 */
import { IN_APP, siteUrl } from '../site.js';
import { $, state } from './state.js';
import { hereLocation } from './form.js';

// ======================================================================
// Teilen: Suche in der Adresszeile ablegen und wieder einlesen
// ======================================================================

/**
 * Schreibt die aktuelle Suche in die URL. Damit lässt sich eine Verbindung
 * verschicken oder als Lesezeichen ablegen — ohne Server und ohne Konto.
 */
export function updateShareUrl() {
  if (!state.from || !state.to) return;

  // DER EIGENE STANDORT NUR GROB: die Adresse wandert in Verlauf, Lesezeichen
  // und geteilte Links. Auf drei Nachkommastellen (gut 100 m) findet der
  // Fahrplan dieselbe Haltestelle, die Hausnummer verrät es nicht mehr.
  // Und unter anderem Namen: wer den Link öffnet, steht nicht am selben Ort.
  const fuerAdresse = (l) => (l.private
    ? { ...hereLocation(+l.lat.toFixed(3), +l.lon.toFixed(3), 'Startpunkt (ungefähr)'), here: false } : l);
  const von = fuerAdresse(state.from);
  const nach = fuerAdresse(state.to);

  const p = new URLSearchParams();
  p.set('von', von.id);
  p.set('vonName', von.name);
  p.set('nach', nach.id);
  p.set('nachName', nach.name);
  p.set('datum', state.date);
  p.set('zeit', state.time);
  if (state.arrival) p.set('an', '1');
  if (state.travelClass === 1) p.set('klasse', '1');
  if (state.discounts.length) p.set('abos', state.discounts.join(','));
  if (state.products.length) p.set('vm', state.products.join(','));
  if (state.mode === 'nerd') p.set('modus', 'nerd');
  if (state.via) { p.set('via', state.via.id); p.set('viaName', state.via.name); }
  if (state.via2) { p.set('via2', state.via2.id); p.set('via2Name', state.via2.name); }
  // Der offene Zuglauf. HAFAS baut die jid pro Antwort neu auf, sie taugt
  // also nicht als dauerhafte Kennung eines Zuges - für den Reisetag hält
  // sie aber, und länger will man so einen Link ohnehin nicht verschicken.
  if (state.trainJid) p.set('zug', state.trainJid);
  // Koordinaten, damit auch eine geteilte Stadtfahrt als solche erkannt wird.
  const koord = (l) => (Number.isFinite(l?.lat) && Number.isFinite(l?.lon)
    ? `${l.lat.toFixed(5)},${l.lon.toFixed(5)}` : null);
  if (koord(von)) p.set('vonKoord', koord(von));
  if (koord(nach)) p.set('nachKoord', koord(nach));

  history.replaceState(null, '', '?' + p.toString() + location.hash);
}

/**
 * Liest eine geteilte Suche aus der URL. Gibt true zurück, wenn Start und
 * Ziel gesetzt wurden — dann kann direkt gesucht werden.
 */
export function applyShareUrl() {
  const p = new URLSearchParams(location.search);
  if (!p.get('von') || !p.get('nach')) return false;

  const koord = (v) => {
    const [lat, lon] = String(v || '').split(',').map(Number);
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : {};
  };
  state.from = { id: p.get('von'), name: p.get('vonName') || p.get('von'), ...koord(p.get('vonKoord')) };
  state.to   = { id: p.get('nach'), name: p.get('nachName') || p.get('nach'), ...koord(p.get('nachKoord')) };
  if (p.get('via')) state.via = { id: p.get('via'), name: p.get('viaName') || p.get('via') };
  if (p.get('via2')) state.via2 = { id: p.get('via2'), name: p.get('via2Name') || p.get('via2') };

  if (p.get('datum')) state.date = p.get('datum');
  if (p.get('zeit')) state.time = p.get('zeit');
  state.arrival = p.get('an') === '1';
  state.travelClass = p.get('klasse') === '1' ? 1 : 2;
  if (p.get('abos')) state.discounts = p.get('abos').split(',').filter(Boolean);
  if (p.get('vm')) state.products = p.get('vm').split(',').filter(Boolean);
  if (p.get('modus') === 'nerd') state.mode = 'nerd';
  if (p.get('zug')) state.trainJid = p.get('zug');

  return true;
}

export function setupShare() {
  const btn = $('#share');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    updateShareUrl();
    // In der App zeigt der Link auf die Website, nicht auf "localhost".
    const url = IN_APP ? siteUrl(location.search + location.hash) : location.href;
    const label = btn.textContent;
    try {
      // Auf dem Telefon das native Teilen-Menü, sonst Zwischenablage.
      if (navigator.share) {
        await navigator.share({ title: 'Zugverbindung', url });
        return;
      }
      await navigator.clipboard.writeText(url);
      btn.textContent = 'Link kopiert';
    } catch {
      // Zwischenablage kann gesperrt sein — dann bleibt die URL sichtbar.
      btn.textContent = 'Link steht in der Adresszeile';
    }
    setTimeout(() => { btn.textContent = label; }, 2500);
  });
}
