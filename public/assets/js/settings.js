/**
 * EINSTELLUNGEN: ein Fenster hinter dem Zahnrad oben, neben ⓘ und Hell/Dunkel.
 *
 * Drin steht, was man einmal einstellt und dann vergisst:
 *   - Ansicht: Normal oder Nerd (die Knöpfe standen vorher groß im Kopf).
 *   - Geräte: Abgleich per Code und welche Geräte ihn gerade nutzen.
 *   - Mitteilungen: wie lange vorher an Abfahrt und Aussteigen erinnert wird.
 *   - Währung: in welcher Währung Preise stehen (EUR, CHF, GBP).
 *
 * Abos, Klasse und Gehtempo bleiben bewusst im Suchformular - die ändert man
 * pro Suche.
 */
import { createSyncPanel } from './syncView.js';
import { sync } from './sync.js';
import { CURRENCIES, displayCurrency, setDisplayCurrency } from './scoring.js';

const LEAD_KEY = 'train-maxxing:notifyLead';
/** Wie in PushWatch.php (LEAD_START, LEAD_ALIGHT für Fernverkehr). */
export const LEAD_DEFAULT = { start: 15, alight: 5 };
const START_WAHL = [5, 10, 15, 20, 30, 45];
const ALIGHT_WAHL = [2, 3, 5, 8, 10];

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

/**
 * Selbst gewählter Vorlauf, oder null (dann rechnet der Server mit seinen
 * Voreinstellungen, die zwischen Fern- und Nahverkehr unterscheiden).
 */
export function notifyLead() {
  try {
    const v = JSON.parse(localStorage.getItem(LEAD_KEY) || 'null');
    if (v && Number.isInteger(v.start) && Number.isInteger(v.alight)) return v;
  } catch { /* kaputt */ }
  return null;
}

export function setLead(v) {
  try { localStorage.setItem(LEAD_KEY, JSON.stringify(v)); } catch { /* privat */ }
}

/** Währung oder Vorlauf geändert: app.js gibt es an die anderen Geräte weiter. */
const geaendert = () => document.dispatchEvent(new CustomEvent('train-maxxing:prefs'));

function seit(sek) {
  const min = Math.round((Date.now() / 1000 - sek) / 60);
  if (min < 20) return 'gerade aktiv';
  if (min < 90) return `vor ${min} min`;
  const h = Math.round(min / 60);
  if (h < 36) return `vor ${h} h`;
  const t = Math.round(h / 24);
  return `vor ${t} Tag${t === 1 ? '' : 'en'}`;
}

let dialog = null;
let syncPanel = null;
let geraeteBox = null;

function renderGeraete() {
  if (!geraeteBox) return;
  geraeteBox.replaceChildren();
  if (!sync.enabled()) return;
  const liste = sync.devices();
  const aktiv = liste.filter((d) => Date.now() / 1000 - d.seen < 30 * 86400);
  geraeteBox.append(el('h4', 'settings__sub',
    liste.length ? `${aktiv.length} ${aktiv.length === 1 ? 'Gerät nutzt' : 'Geräte nutzen'} diesen Code` : 'Geräte mit diesem Code'));
  const ul = el('ul', 'settings__devices');
  for (const d of liste) {
    const li = el('li', 'settings__device' + (d.self ? ' is-self' : ''));
    li.append(el('span', 'settings__device-name', d.name + (d.self ? ' (dieses Gerät)' : '')));
    li.append(el('span', 'settings__device-seen', d.self ? 'jetzt' : seit(d.seen)));
    if (d.self) {
      const b = el('button', 'settings__link', 'umbenennen');
      b.type = 'button';
      b.addEventListener('click', () => {
        const neu = prompt('Name für dieses Gerät', d.name);
        if (neu != null) sync.rename(neu).then(renderGeraete);
      });
      li.append(b);
    } else {
      const b = el('button', 'settings__link', 'entfernen');
      b.type = 'button';
      b.title = 'Aus der Liste nehmen. Wer den Code kennt, kann sich wieder verbinden - dafür auf allen Geräten trennen und neu verbinden.';
      b.addEventListener('click', () => sync.forget(d.id).then(renderGeraete));
      li.append(b);
    }
    ul.append(li);
  }
  if (!liste.length) ul.append(el('li', 'settings__hint', 'Wird beim nächsten Abgleich geladen …'));
  geraeteBox.append(ul);
}

function section(titel) {
  const sec = el('section', 'info__sec settings__sec');
  sec.append(el('h3', null, titel));
  return sec;
}

function auswahl(label, werte, aktuell, onChange) {
  const wrap = el('label', 'settings__field');
  wrap.append(el('span', null, label));
  const sel = el('select');
  for (const w of werte) {
    const o = el('option', null, `${w} min vorher`);
    o.value = String(w);
    if (w === aktuell) o.selected = true;
    sel.append(o);
  }
  sel.addEventListener('change', () => onChange(Number(sel.value)));
  wrap.append(sel);
  return wrap;
}

function build() {
  dialog = el('dialog', 'info settings');
  dialog.setAttribute('aria-label', 'Einstellungen');
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  const kopf = el('div', 'info__head');
  kopf.append(el('h2', 'info__title', 'Einstellungen'));
  const zu = el('button', 'info__close', '×');
  zu.type = 'button';
  zu.setAttribute('aria-label', 'Schließen');
  zu.addEventListener('click', () => dialog.close());
  kopf.append(zu);

  const body = el('div', 'info__body');

  // ANSICHT: die vorhandenen Knöpfe herüberholen - app.js hat sie schon
  // verdrahtet (setupMode/applyMode), also nur umhängen.
  const ansicht = section('Ansicht');
  const modes = document.querySelector('.page-head .modes');
  if (modes) ansicht.append(modes);
  ansicht.append(el('p', 'settings__hint', 'Nerd zeigt zusätzlich Fahrzeug, Strecke, Komfort und woher die Zahlen kommen.'));
  // WÄHRUNG: alle Preise in einer Währung, umgerechnet mit dem EZB-Kurs.
  // Ändern zeichnet die Trefferliste neu (app.js hört auf das Ereignis).
  const wahl = el('label', 'settings__field');
  wahl.append(el('span', null, 'Preise anzeigen in'));
  const sel = el('select');
  const NAMEN = { EUR: 'Euro (€)', CHF: 'Franken (CHF)', GBP: 'Pfund (£)' };
  for (const c of CURRENCIES) {
    const o = el('option', null, NAMEN[c] || c);
    o.value = c;
    if (c === displayCurrency()) o.selected = true;
    sel.append(o);
  }
  sel.addEventListener('change', () => {
    setDisplayCurrency(sel.value);
    geaendert();
    document.dispatchEvent(new CustomEvent('train-maxxing:currency'));
  });
  wahl.append(sel);
  body.append(ansicht);
  const preise = section('Preise');
  preise.append(wahl);
  preise.append(el('p', 'settings__hint', 'Preise in anderer Währung werden mit dem EZB-Referenzkurs umgerechnet und mit ≈ markiert; der Originalpreis steht im Tooltip.'));
  body.append(preise);

  // GERÄTE: der Abgleich, vorher unten im Reisen-Tab.
  const geraete = section('Geräte');
  syncPanel = createSyncPanel();
  geraeteBox = el('div', 'settings__devbox');
  geraete.append(syncPanel.el, geraeteBox);
  body.append(geraete);
  sync.onStatus(renderGeraete);

  // MITTEILUNGEN
  const mit = section('Mitteilungen');
  const lead = notifyLead();
  const jetzt = lead || LEAD_DEFAULT;
  mit.append(el('p', 'settings__hint', 'Gilt für Fahrten, bei denen „Benachrichtigen“ an ist – ab dem nächsten Einschalten.'));
  const vorlauf = (teil) => { setLead({ ...(notifyLead() || LEAD_DEFAULT), ...teil }); geaendert(); };
  const start = auswahl('Erinnerung vor der Abfahrt', START_WAHL, jetzt.start, (v) => vorlauf({ start: v }));
  const alight = auswahl('Vor dem Aussteigen und Umsteigen', ALIGHT_WAHL, jetzt.alight, (v) => vorlauf({ alight: v }));
  mit.append(start, alight);
  // Ein anderes Gerät hat etwas geändert: die Felder hier nachziehen.
  document.addEventListener('train-maxxing:prefs-neu', () => {
    const l = notifyLead() || LEAD_DEFAULT;
    sel.value = displayCurrency();
    start.querySelector('select').value = String(l.start);
    alight.querySelector('select').value = String(l.alight);
  });
  if (!lead) {
    mit.append(el('p', 'settings__hint', 'Voreinstellung: 15 min vor der Abfahrt; 5 min vor dem Aussteigen im Fernverkehr, 2 min im Nahverkehr.'));
  }
  body.append(mit);

  dialog.append(kopf, body);
  document.body.append(dialog);
}

export function openSettings() {
  if (!dialog) build();
  renderGeraete();
  if (!dialog.open) dialog.showModal?.() ?? dialog.setAttribute('open', '');
}

export const settings = {
  open: openSettings,
  /** Ein Link mit Sync-Code wurde geöffnet: Fenster auf, Verbinden anbieten. */
  offerSync(code) {
    openSettings();
    syncPanel.offer(code);
    syncPanel.el.scrollIntoView({ block: 'center' });
  },
  /** Beim Start: Knopf verdrahten und die Modus-Knöpfe gleich umhängen. */
  setup() {
    document.getElementById('settings-toggle')?.addEventListener('click', openSettings);
    if (!dialog) build();
  },
};
