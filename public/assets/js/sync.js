/**
 * Gemerkte Reisen, Lieblingsorte, Pendelstrecken, Abos und Lieblingszüge auf mehreren
 * Geräten - mit einem Sync-Code statt Konto.
 *
 * DER CODE ist das Einzige, was die Geräte teilen: 20 Zeichen, rund 100 Bit
 * Zufall. Aus ihm leitet jedes Gerät zwei Dinge ab (HKDF):
 *   - eine Kennung, unter der der Server einen Block ablegt,
 *   - einen Schlüssel, mit dem der Block verschlüsselt ist (AES-GCM).
 * Der Server bekommt nur die Kennung und den verschlüsselten Block - er kann
 * die Reisen nicht lesen und den Code nicht zurückrechnen. Wer den Code hat,
 * hat die Reisen; deshalb steht er nur hier und in der Hand des Nutzers.
 *
 * ABGLEICH: holen, zusammenführen (mergeTrips in trips.js), und wenn der
 * Server danach etwas anderes hat als das Gerät, zurückschreiben - mit der
 * Version, auf der das beruht. Hat inzwischen ein anderes Gerät geschrieben,
 * kommt dessen Stand zurück und die Runde beginnt von vorn.
 *
 * WANN: beim Start, beim Zurückkehren in die App, wenn wieder Netz da ist,
 * kurz nach jeder Änderung und, solange die App offen ist, jede Minute.
 *
 * VIER TEILE, zwei Regeln:
 *   - Reisen, Lieblingsorte und Pendelstrecken sind Listen. Zusammengeführt wird, was beide
 *     Seiten haben; was eine Seite nach dem Merken gelöscht hat, ist weg.
 *   - Abos und Lieblingszüge sind Einstellungen. Dort gewinnt die zuletzt
 *     geänderte Fassung als Ganzes (mergePrefs) - zwei Abo-Listen zu
 *     vereinigen wäre falsch: wer die BahnCard kündigt, will sie auf allen
 *     Geräten los sein. Die übrigen Einstellungen (Ansicht, Klasse,
 *     Währung, Vorlauf der Mitteilungen …) gleichen sich einzeln ab.
 *
 * FORMAT: Die Reisen stehen weiter oben im Block (trips, removed), wo
 * Version 1 sie erwartet; Lieblingsorte, Pendelstrecken und Einstellungen kommen als eigene
 * Felder dazu. Ein noch nicht neu geladenes Gerät verliert so keine Reisen -
 * es lässt nur die neuen Felder weg, bis es neu lädt.
 */
import { api } from './api.js';
import { siteUrl } from './site.js';
import { trips, mergeTrips, tripsSignature } from './trips.js';
import { places, mergeFavorites, favoritesSignature } from './favorites.js';
import { commutes, mergeCommutes, commutesSignature } from './commutes.js';
import { mergeTracked, tracked, trackedSignature } from './tracked.js';
import { logbuch, logbuchSignature, mergeLogbuch } from './extras/logbuch.js';
import { geldSignature, geldZurueck, mergeGeld } from './extras/geldzurueck.js';

const KEY = 'train-maxxing:sync';
/** Ohne I, L, O, U: nichts, was man beim Abtippen verwechselt. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LEN = 20;
/** Nach einer Änderung kurz warten - drei Sterne hintereinander, ein Abgleich. */
const DEBOUNCE_MS = 1500;
/** Beim Zurückkehren in die App höchstens so oft. */
const RESUME_MIN_MS = 30_000;
/** Solange die App offen ist, so oft nachsehen. */
const POLL_MS = 60_000;

const enc = new TextEncoder();
const dec = new TextDecoder();

// --- Code -----------------------------------------------------------------

/** Ein neuer Code, z.B. "K7QM-2XPA-9DTE-R4HB-6WNC". */
export function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LEN));
  return [...bytes].map((b) => ALPHABET[b % 32]).join('');
}

/**
 * Eingabe zu Code: Groß, ohne Striche und Leerzeichen; O, I und L als die
 * Ziffern, die gemeint waren. null, wenn es keiner ist.
 */
export function normalizeCode(input) {
  const c = String(input || '').toUpperCase().replace(/[\s-]/g, '')
    .replace(/O/g, '0').replace(/[IL]/g, '1');
  return c.length === CODE_LEN && [...c].every((ch) => ALPHABET.includes(ch)) ? c : null;
}

/** In Viererblöcken, zum Lesen und Abtippen. */
export function formatCode(code) {
  return String(code).match(/.{1,4}/g).join('-');
}

/** Link, der auf einem anderen Gerät das Verbinden anbietet - immer auf die Website (site.js). */
export function codeLink(code) {
  return siteUrl(`#sync=${formatCode(code)}`);
}

// --- Krypto ---------------------------------------------------------------

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

function b64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

const keyCache = new Map();

/** Kennung und Schlüssel aus dem Code. */
export async function keysOf(code) {
  if (keyCache.has(code)) return keyCache.get(code);
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'HKDF', false, ['deriveBits', 'deriveKey']);
  // NICHT UMBENENNEN, auch wenn das Projekt nicht mehr OmniRail heißt: aus
  // diesem Salz entstehen Kennung und Schlüssel jedes Sync-Codes. Ein
  // anderer Wert, und kein verbundenes Gerät fände seinen Block wieder.
  const hkdf = (info) => ({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('omnirail-trips-v1'), info: enc.encode(info) });
  const id = hex(await crypto.subtle.deriveBits(hkdf('id'), base, 256));
  const key = await crypto.subtle.deriveKey(hkdf('key'), base, { name: 'AES-GCM', length: 256 }, false,
    ['encrypt', 'decrypt']);
  const out = { id, key };
  keyCache.set(code, out);
  return out;
}

async function through(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

/**
 * Stand -> verschlüsselter Block. Vorne ein Byte Format (1 = gzip, 0 = roh),
 * dann 12 Byte IV, dann der Geheimtext. Gepackt sind 40 Reisen mit Halten
 * ein Zehntel so groß; ältere Browser ohne CompressionStream schicken roh.
 */
export async function encryptState(key, state) {
  let plain = enc.encode(JSON.stringify({
    v: 2,
    trips: state.trips,
    removed: state.removed,
    ...(state.favorites ? { favorites: state.favorites } : {}),
    ...(state.commutes ? { commutes: state.commutes } : {}),
    ...(state.prefs ? { prefs: state.prefs } : {}),
    ...(state.logbuch?.items?.length || Object.keys(state.logbuch?.removed || {}).length ? { logbuch: state.logbuch } : {}),
    ...(state.geld?.items?.length ? { geld: state.geld } : {}),
    ...(state.tracked?.active || Object.keys(state.tracked?.stopped || {}).length ? { tracked: state.tracked } : {}),
  }));
  let format = 0;
  if (typeof CompressionStream === 'function') {
    plain = await through(plain, new CompressionStream('gzip'));
    format = 1;
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  const out = new Uint8Array(1 + iv.length + ct.length);
  out[0] = format;
  out.set(iv, 1);
  out.set(ct, 1 + iv.length);
  return b64url(out);
}

export async function decryptState(key, data) {
  const raw = unb64url(data);
  const format = raw[0];
  let plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(1, 13) }, key,
    raw.subarray(13)));
  if (format === 1) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Dieser Browser kann den Abgleich nicht entpacken. Bitte aktualisieren.');
    }
    plain = await through(plain, new DecompressionStream('gzip'));
  }
  const v = JSON.parse(dec.decode(plain));
  const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : null);
  return {
    trips: Array.isArray(v.trips) ? v.trips : [],
    removed: obj(v.removed) || {},
    favorites: {
      items: Array.isArray(v.favorites?.items) ? v.favorites.items : [],
      removed: obj(v.favorites?.removed) || {},
    },
    // Ältere Blöcke kennen keine Pendelstrecken: dann eben leer.
    commutes: {
      items: Array.isArray(v.commutes?.items) ? v.commutes.items : [],
      removed: obj(v.commutes?.removed) || {},
    },
    prefs: obj(v.prefs),
    logbuch: {
      items: Array.isArray(v.logbuch?.items) ? v.logbuch.items : [],
      removed: obj(v.logbuch?.removed) || {},
    },
    geld: { items: Array.isArray(v.geld?.items) ? v.geld.items : [] },
    tracked: { active: obj(v.tracked?.active), stopped: obj(v.tracked?.stopped) || {} },
  };
}

// --- Geräte ---------------------------------------------------------------

const DEVICE_KEY = 'train-maxxing:device';

/** Ein Name, den man wiedererkennt: "App (Android)", "Firefox auf Linux". */
export function guessDeviceName(ua = navigator.userAgent, nativ = Boolean(window.Capacitor?.isNativePlatform?.())) {
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
    : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  if (nativ) return `App${os ? ` (${os})` : ''}`;
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return os ? `${br} auf ${os}` : br;
}

/** Dieses Gerät: zufällige Kennung (bleibt), Name (änderbar). */
export function thisDevice() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(DEVICE_KEY) || 'null'); } catch { /* kaputt */ }
  if (!d || !/^[0-9a-f]{16}$/.test(d.id || '')) {
    d = { id: hex(crypto.getRandomValues(new Uint8Array(8)).buffer), name: null };
    try { localStorage.setItem(DEVICE_KEY, JSON.stringify(d)); } catch { /* privat */ }
  }
  return { id: d.id, name: d.name || guessDeviceName() };
}

function renameDevice(name) {
  const d = thisDevice();
  const n = String(name || '').trim().slice(0, 40);
  try { localStorage.setItem(DEVICE_KEY, JSON.stringify({ id: d.id, name: n || null })); } catch { /* privat */ }
}

/** Kurzer Text, verschlüsselt mit dem Schlüssel des Codes - für Gerätenamen. */
async function encryptText(key, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(text)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64url(out);
}

async function decryptText(key, data) {
  try {
    const raw = unb64url(data);
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12) }, key, raw.subarray(12)));
  } catch {
    return null;
  }
}

/** Zuletzt vom Server gemeldete Geräte, Namen entschlüsselt. */
let devices = [];
/** Verschlüsselter Name dieses Geräts, je Code und Name nur einmal rechnen. */
let nameCipher = { for: '', data: '' };

async function deviceParams(code, key) {
  const d = thisDevice();
  const fuer = `${code}|${d.name}`;
  if (nameCipher.for !== fuer) nameCipher = { for: fuer, data: await encryptText(key, d.name) };
  return { dev: d.id, dn: nameCipher.data };
}

async function takeDevices(key, list) {
  if (!Array.isArray(list)) return;
  const ich = thisDevice().id;
  devices = await Promise.all(list.map(async (x) => ({
    id: x.id,
    seen: x.seen,
    self: x.id === ich,
    name: (x.name && await decryptText(key, x.name)) || 'Unbekanntes Gerät',
  })));
}

// --- Einstellungen ---------------------------------------------------------

/**
 * Die übrigen Einstellungen (Ansicht, Klasse, Währung, Vorlauf … siehe
 * persistence.js): Schlüssel -> {v, at}, jeder für sich - der neuere Wert
 * gewinnt, bei gleicher Zeit entscheidet der Inhalt, damit beide Geräte
 * dasselbe wählen. Ältere Fassungen kennen `mehr` nicht: dann bleibt, was
 * die andere Seite hat.
 */
export function mergeMehr(a, b) {
  const out = { ...(a || {}) };
  for (const [k, e] of Object.entries(b || {})) {
    const da = out[k];
    const [ta, tb] = [Date.parse(da?.at || 0) || 0, Date.parse(e?.at || 0) || 0];
    if (!da || tb > ta || (tb === ta && JSON.stringify(e.v) > JSON.stringify(da.v))) out[k] = e;
  }
  return out;
}
const mehrInhalt = (p) => Object.entries(p?.mehr || {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, e]) => [k, e?.v, e?.at || '']);

/** Abos und Lieblingszüge, ohne Zeitstempel - für den Vergleich. */
const prefsInhalt = (p) => JSON.stringify([
  [...(p?.discounts || [])].sort(),
  Object.entries(p?.modelPrefs || {}).filter(([, v]) => v).sort(([a], [b]) => a.localeCompare(b)),
]);
const leer = (p) => !(p?.discounts?.length) && !Object.values(p?.modelPrefs || {}).some(Boolean);

/**
 * Welche Fassung der Einstellungen gilt: die zuletzt geänderte (`at`).
 *
 * SYMMETRISCH, damit zwei Geräte zum selben Ergebnis kommen und nicht
 * abwechselnd ihre eigene Fassung hochladen. Bei gleichem Zeitstempel - vor
 * allem "nie geändert seit dem Einbau des Abgleichs" (null) - gewinnt die
 * nicht leere, sonst entscheidet der Inhalt. So überschreibt ein frisch
 * verbundenes Gerät mit leeren Voreinstellungen nicht die Abos des anderen.
 */
export function mergePrefs(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const p = neuere(a, b);
  return a.mehr || b.mehr ? { ...p, mehr: mergeMehr(a.mehr, b.mehr) } : p;
}

function neuere(a, b) {
  const ta = Date.parse(a.at || 0) || 0;
  const tb = Date.parse(b.at || 0) || 0;
  if (ta !== tb) return ta > tb ? a : b;
  if (leer(a) !== leer(b)) return leer(a) ? b : a;
  return prefsInhalt(a) >= prefsInhalt(b) ? a : b;
}

export function prefsSignature(p) {
  return p ? `${p.at || ''}|${prefsInhalt(p)}|${JSON.stringify(mehrInhalt(p))}` : '';
}

/**
 * Die Einstellungen gehören app.js - es meldet sie hier an (sync.usePrefs).
 * Ohne Anmeldung reicht der Abgleich die Fassung vom Server unverändert
 * weiter, statt sie zu verwerfen.
 */
let prefsSource = null;

// --- Alle Teile zusammen ---------------------------------------------------

function snapshotAll() {
  const t = trips.snapshot();
  return {
    trips: t.trips, removed: t.removed, favorites: places.snapshot(), commutes: commutes.snapshot(),
    prefs: prefsSource?.snapshot() ?? null, logbuch: logbuch.snapshot(), geld: geldZurueck.snapshot(),
    tracked: tracked.snapshot(),
  };
}

/** @returns {{trips, removed, favorites, commutes, prefs}} */
export function mergeAll(lokal, fern) {
  const t = mergeTrips(lokal, fern);
  return {
    trips: t.trips,
    removed: t.removed,
    favorites: mergeFavorites(lokal.favorites, fern.favorites),
    commutes: mergeCommutes(lokal.commutes, fern.commutes),
    prefs: mergePrefs(lokal.prefs, fern.prefs),
    logbuch: mergeLogbuch(lokal.logbuch, fern.logbuch),
    geld: mergeGeld(lokal.geld, fern.geld),
    tracked: mergeTracked(lokal.tracked, fern.tracked),
  };
}

export function signatureAll(st) {
  return JSON.stringify([
    tripsSignature(st), favoritesSignature(st.favorites), commutesSignature(st.commutes), prefsSignature(st.prefs),
    logbuchSignature(st.logbuch), geldSignature(st.geld), trackedSignature(st.tracked),
  ]);
}

/** Nur übernehmen, was sich wirklich geändert hat - jede Übernahme zeichnet neu. */
function adoptAll(merged, lokal) {
  if (tripsSignature(merged) !== tripsSignature(lokal)) trips.adopt(merged);
  if (favoritesSignature(merged.favorites) !== favoritesSignature(lokal.favorites)) places.adopt(merged.favorites);
  if (commutesSignature(merged.commutes) !== commutesSignature(lokal.commutes)) commutes.adopt(merged.commutes);
  if (logbuchSignature(merged.logbuch) !== logbuchSignature(lokal.logbuch)) logbuch.adopt(merged.logbuch);
  if (geldSignature(merged.geld) !== geldSignature(lokal.geld)) geldZurueck.adopt(merged.geld);
  if (trackedSignature(merged.tracked) !== trackedSignature(lokal.tracked)) tracked.adopt(merged.tracked);
  if (prefsSource && merged.prefs && prefsSignature(merged.prefs) !== prefsSignature(lokal.prefs)) {
    prefsSource.adopt(merged.prefs);
  }
}

// --- Zustand --------------------------------------------------------------

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return v && normalizeCode(v.code) ? v : null;
  } catch {
    return null;
  }
}

function save(v) {
  try {
    if (v) localStorage.setItem(KEY, JSON.stringify(v));
    else localStorage.removeItem(KEY);
  } catch { /* dann eben nur bis zum Neuladen */ }
}

const listeners = new Set();
let status = { state: load() ? 'idle' : 'off', at: load()?.at || null, error: null };

function setStatus(s) {
  status = { ...status, ...s };
  for (const fn of listeners) fn(status);
}

// --- Abgleich -------------------------------------------------------------

let running = null;
let again = false;
let timer = null;
let adopting = false;
let lastRun = 0;

async function runOnce() {
  const cfg = load();
  if (!cfg) return;
  const { id, key } = await keysOf(cfg.code);
  let remote = await api.syncGet(id, await deviceParams(cfg.code, key));
  await takeDevices(key, remote.devices);
  for (let runde = 0; runde < 4; runde++) {
    const fern = remote.data
      ? await decryptState(key, remote.data)
      : { trips: [], removed: {}, favorites: { items: [], removed: {} }, commutes: { items: [], removed: {} }, prefs: null };
    const lokal = snapshotAll();
    const merged = mergeAll(lokal, fern);
    const sig = signatureAll(merged);
    if (sig !== signatureAll(lokal)) {
      adopting = true;
      try { adoptAll(merged, lokal); } finally { adopting = false; }
    }
    if (remote.data && sig === signatureAll(fern)) {
      save({ ...load(), rev: remote.rev, at: new Date().toISOString() });
      return;
    }
    const res = await api.syncPut(id, remote.rev, await encryptState(key, merged));
    if (!res.conflict) {
      save({ ...load(), rev: res.rev, at: new Date().toISOString() });
      return;
    }
    remote = res;
  }
  throw new Error('Zu viele gleichzeitige Änderungen - gleich noch einmal.');
}

/** Jetzt abgleichen. Läuft schon einer, folgt direkt danach ein zweiter. */
export function syncNow() {
  clearTimeout(timer);
  timer = null;
  if (!load()) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  lastRun = Date.now();
  setStatus({ state: 'syncing' });
  running = (async () => {
    try {
      do {
        again = false;
        await runOnce();
      } while (again);
      setStatus({ state: 'ok', at: load()?.at || new Date().toISOString(), error: null });
    } catch (err) {
      setStatus({ state: 'error', error: err?.message || String(err) });
    } finally {
      running = null;
    }
  })();
  return running;
}

function schedule(ms) {
  if (!load()) return;
  clearTimeout(timer);
  timer = setTimeout(syncNow, ms);
}

export const sync = {
  status: () => status,
  code: () => load()?.code || null,
  /** Geräte mit diesem Code, neueste zuerst: {id, seen, self, name}. */
  devices: () => devices,
  thisDevice,

  /** Dieses Gerät umbenennen; der neue Name geht beim nächsten Abgleich mit. */
  rename(name) {
    renameDevice(name);
    return syncNow();
  },

  /** Ein altes Gerät aus der Liste nehmen (der Code gilt dort weiter). */
  async forget(devId) {
    const cfg = load();
    if (!cfg) return;
    const { id, key } = await keysOf(cfg.code);
    const r = await api.syncGet(id, { forget: devId });
    await takeDevices(key, r.devices);
    setStatus({});
  },
  enabled: () => Boolean(load()),
  syncNow,

  /** Neuen Code für dieses Gerät anlegen und die Reisen hochladen. */
  async create() {
    save({ code: newCode(), rev: 0, at: null });
    setStatus({ state: 'idle', at: null, error: null });
    await syncNow();
    return load()?.code;
  },

  /**
   * Mit dem Code eines anderen Geräts verbinden. Die Reisen beider Seiten
   * werden zusammengeführt; hier geht nichts verloren.
   */
  async connect(input) {
    const code = normalizeCode(input);
    if (!code) throw new Error(`Ein Sync-Code hat ${CODE_LEN} Zeichen, z.B. K7QM-2XPA-9DTE-R4HB-6WNC.`);
    save({ code, rev: 0, at: null });
    setStatus({ state: 'idle', at: null, error: null });
    await syncNow();
  },

  /** Dieses Gerät trennen. Die Reisen bleiben hier und auf den anderen Geräten. */
  disconnect() {
    clearTimeout(timer);
    const cfg = load();
    // Sich selbst austragen - im Hintergrund, Fehler egal.
    if (cfg) keysOf(cfg.code).then(({ id }) => api.syncGet(id, { forget: thisDevice().id })).catch(() => {});
    devices = [];
    save(null);
    setStatus({ state: 'off', at: null, error: null });
  },

  onStatus(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  /**
   * Abos und Lieblingszüge anmelden - sie liegen im Zustand von app.js.
   * @param {{snapshot: () => object, adopt: (p: object) => void, onChange: (fn: () => void) => void}} src
   */
  usePrefs(src) {
    prefsSource = src;
    src.onChange(() => { if (!adopting) schedule(DEBOUNCE_MS); });
  },

  /** Einmal beim Start: Auslöser einhängen und den ersten Abgleich anstoßen. */
  start() {
    trips.onChange(() => { if (!adopting) schedule(DEBOUNCE_MS); });
    places.onChange(() => { if (!adopting) schedule(DEBOUNCE_MS); });
    commutes.onChange(() => { if (!adopting) schedule(DEBOUNCE_MS); });
    logbuch.onChange(() => { if (!adopting) schedule(DEBOUNCE_MS); });
    geldZurueck.onChange(() => { if (!adopting) schedule(DEBOUNCE_MS); });
    tracked.onChange(() => { if (!adopting) schedule(DEBOUNCE_MS); });
    // Liegen Laptop und Handy offen nebeneinander, meldet sich sonst keiner.
    // Nicht bei offenem Fenster: dort tippt man gerade Code oder Gerätename.
    setInterval(() => {
      if (!document.hidden && navigator.onLine && Date.now() - lastRun >= POLL_MS && !document.querySelector('dialog[open]')) schedule(0);
    }, 5000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - lastRun > RESUME_MIN_MS) schedule(0);
    });
    window.addEventListener('online', () => schedule(0));
    schedule(0);
  },
};
