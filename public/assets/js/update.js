/**
 * Hinweis auf eine neuere Android-App.
 *
 * Die App aktualisiert sich nicht selbst - sie kommt als APK von der Website.
 * Wer eine alte Version hat, merkte davon nichts. Hier fragt die App den
 * Server nach der neuesten (action=appversion, api/data/app.json) und zeigt
 * oben einen Hinweis, wenn die eigene Build-Nummer kleiner ist: welche
 * Version, seit wann, und ein Link zum Herunterladen.
 *
 * Nur in der App (im Browser ist die Seite immer aktuell). Weggeklickt
 * bleibt der Hinweis für diese Version weg; eine noch neuere zeigt ihn wieder.
 *
 * NEUE OBERFLÄCHE OHNE NEUE APK (ab v2.0): Steht in app.json ein Eintrag
 * `web` ({version, url, checksum, minBuild}), lädt die App die Oberfläche als
 * ZIP von der Website und nimmt sie beim nächsten Wechsel in den Hintergrund
 * (Plugin @capgo/capacitor-updater, nur mit unserem Server - siehe
 * capacitor.config.json). Den Hinweis zum Herunterladen gibt es dann nur
 * noch, wenn die Oberfläche eine neuere APK braucht (minBuild). Bestätigt
 * die neue Oberfläche ihren Start nicht (confirmStart), springt das Plugin
 * nach zehn Sekunden auf die vorige zurück.
 */
import { api } from './api.js';
import { APP_VERSION } from './site.js';

const KEY = 'train-maxxing:update-dismissed';

/** Das Updater-Plugin, nur in einer App, die es mitbringt. */
const updater = () => (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()
  ? window.Capacitor.Plugins?.CapacitorUpdater : null) || null;

/**
 * Diese Oberfläche ist sauber gestartet. Ohne den Aufruf hält das Plugin
 * eine frisch geladene Oberfläche für kaputt und nimmt wieder die vorige.
 */
export function confirmStart() {
  updater()?.notifyAppReady?.().catch(() => {});
}

/** Ist Version a neuer als b? "2.0.10" > "2.0.9", fehlende Stellen sind 0. */
export function isNewer(a, b) {
  const x = String(a || '').split('.').map((n) => parseInt(n, 10) || 0);
  const y = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

/** Neue Oberfläche holen und für den nächsten Start vormerken. Still bei Fehlern. */
async function loadWeb(u, web) {
  try {
    const da = (await u.list())?.bundles?.find((b) => b.version === web.version && b.status !== 'error');
    const bundle = da || await u.download({ url: web.url, version: web.version, checksum: web.checksum || undefined });
    await u.next({ id: bundle.id });
  } catch {
    // Offline, Prüfsumme falsch, Platz voll: beim nächsten Start wieder.
  }
}

export async function checkForUpdate(mount) {
  if (!APP_VERSION || !mount) return;
  let neu;
  try {
    neu = (await api.appVersion())?.app;
  } catch {
    return;   // Offline oder Server alt: kein Hinweis, kein Fehler.
  }
  if (!neu) return;
  const web = neu.web;
  const u = updater();
  const perWeb = Boolean(u && web?.url && web.version && APP_VERSION.build >= (Number(web.minBuild) || 0));
  if (perWeb && isNewer(web.version, APP_VERSION.web)) loadWeb(u, web);
  // Kommt die Oberfläche über den Updater, braucht es keine neue APK. Sonst
  // wie bisher: neuere Build-Nummer, Hinweis.
  if (perWeb || !(Number(neu.build) > APP_VERSION.build)) return;
  try {
    if (localStorage.getItem(KEY) === String(neu.build)) return;
  } catch { /* dann eben zeigen */ }

  const seit = neu.released
    ? new Date(`${neu.released}T12:00:00`).toLocaleDateString('de-DE', { day: 'numeric', month: 'long' })
    : '';
  const box = document.createElement('div');
  box.className = 'update-hint';
  box.setAttribute('role', 'status');

  const text = document.createElement('span');
  text.className = 'update-hint__text';
  text.textContent = `Neue Version ${neu.version}${seit ? ` seit ${seit}` : ''} - installiert ist ${APP_VERSION.version || 'eine ältere'}.`;

  const link = document.createElement('a');
  link.className = 'update-hint__link';
  link.href = neu.download || 'https://mika-riesterer.de/downloads/#train-maxxing';
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = 'Herunterladen';

  const zu = document.createElement('button');
  zu.type = 'button';
  zu.className = 'update-hint__close';
  zu.textContent = '×';
  zu.setAttribute('aria-label', 'Hinweis schließen');
  zu.addEventListener('click', () => {
    try { localStorage.setItem(KEY, String(neu.build)); } catch { /* nur für jetzt */ }
    box.remove();
  });

  box.append(text, link, zu);
  mount.prepend(box);
}
