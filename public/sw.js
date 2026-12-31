/**
 * Service Worker: die App funktioniert auch im Funkloch.
 *
 * WAS OFFLINE GEHT: Die Seite selbst lädt, die verfolgte Verbindung steht
 * da (sie liegt ohnehin im localStorage, siehe app.js), und alles, was die
 * App zuletzt vom eigenen Backend geholt hat - Suchergebnisse, Zugläufe,
 * Abfahrtstafeln, Bahnhofspläne -, kommt aus dem Zwischenspeicher, mit dem
 * Stand von damals. Im ICE zwischen Würzburg und Fulda ist das der
 * Unterschied zwischen "weiß ich noch, an welchem Gleis ich umsteige" und
 * einer weißen Seite.
 *
 * NETZ ZUERST, IMMER. Auch für HTML, CSS und JS: ein Service Worker, der
 * die App aus dem Cache ausliefert, würde jedes Update verschlucken - genau
 * das Problem, das .htaccess mit "no-cache" gerade gelöst hat. Der Cache
 * springt nur ein, wenn das Netz nicht antwortet.
 *
 * NICHT GESPEICHERT werden Kartenkacheln: sie kommen als <img> ohne CORS,
 * also als "opake" Antworten, und die rechnet Chrome mit je rund 7 MB auf
 * das Speicherkontingent an. Die Route liegt als SVG über der Karte und ist
 * auch ohne Kacheln zu sehen.
 */

// Bei jeder Änderung an dieser Datei hochzählen - dann räumt activate()
// die alten Caches weg.
const VERSION = 'train-maxxing-v187';
const SHELL = `${VERSION}-shell`;
const DATA = `${VERSION}-data`;

/** Wie viele Backend-Antworten höchstens aufgehoben werden. */
const MAX_DATA = 150;

/** Was die Seite zum Starten braucht. Relativ zum Ort dieser Datei. */
const SHELL_FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'assets/css/style.css',
  'assets/css/v2.css',
  'assets/css/extras.css',
  'assets/fonts/inter-latin.woff2',
  'assets/fonts/inter-latin-ext.woff2',
  'assets/js/app.js',
  'assets/js/app/state.js',
  'assets/js/umstiegstage.js',
  'assets/js/feinlinie.js',
  'assets/js/app/tabs.js',
  'assets/js/app/persistence.js',
  'assets/js/app/controls.js',
  'assets/js/app/auswahl.js',
  'assets/js/app/felder.js',
  'assets/js/icons.js',
  'assets/js/app/form.js',
  'assets/js/app/search.js',
  'assets/js/app/fallback.js',
  'assets/js/app/livemap.js',
  'assets/js/app/prices.js',
  'assets/js/app/trainpanel.js',
  'assets/js/app/selection.js',
  'assets/js/app/share.js',
  'assets/js/extras/abholen.js',
  'assets/js/extras/assistent.js',
  'assets/js/extras/begleiter.js',
  'assets/js/extras/bilder.js',
  'assets/js/extras/fenster.js',
  'assets/js/extras/geldzurueck.js',
  'assets/js/extras/logbuch.js',
  'assets/js/extras/preisalarm.js',
  'assets/js/extras/reichweite.js',
  'assets/js/extras/rueckblick.js',
  'assets/js/extras/simulator.js',
  'assets/js/extras/strecke.js',
  'assets/js/api.js',
  'assets/js/autocomplete.js',
  'assets/js/board.js',
  'assets/js/commutes.js',
  'assets/js/commuteView.js',
  'assets/js/favorites.js',
  'assets/js/ics.js',
  'assets/js/inbound.js',
  'assets/js/live.js',
  'assets/js/live/alerts.js',
  'assets/js/live/glide.js',
  'assets/js/live/journeyState.js',
  'assets/js/live/liveTracker.js',
  'assets/js/live/notify.js',
  'assets/js/live/options.js',
  'assets/js/live/position.js',
  'assets/js/live/pushAnmeldung.js',
  'assets/js/live/sources.js',
  'assets/js/live/util.js',
  'assets/js/live/view.js',
  'assets/js/map.js',
  'assets/js/map/gestures.js',
  'assets/js/map/layers.js',
  'assets/js/map/liveLayer.js',
  'assets/js/map/location.js',
  'assets/js/map/routeMap.js',
  'assets/js/map/station.js',
  'assets/js/map/util.js',
  'assets/js/map/worksLayer.js',
  'assets/js/mvgTicker.js',
  'assets/js/prefetch.js',
  'assets/js/render.js',
  'assets/js/render/card.js',
  'assets/js/render/fares.js',
  'assets/js/render/legs.js',
  'assets/js/render/platform.js',
  'assets/js/render/punctuality.js',
  'assets/js/render/results.js',
  'assets/js/render/sequence.js',
  'assets/js/render/stops.js',
  'assets/js/render/trainInfo.js',
  'assets/js/render/transfers.js',
  'assets/js/render/util.js',
  'assets/js/render/wagenTipp.js',
  'assets/js/render/walk.js',
  'assets/js/render/weather.js',
  'assets/js/scoring.js',
  'assets/js/trips.js',
  'assets/js/tracked.js',
  'assets/js/tripsView.js',
  'assets/js/site.js',
  'assets/js/sync.js',
  'assets/js/syncView.js',
  'assets/js/qr.js',
  'assets/js/data/stations.js',
  'assets/js/works.js',
  'assets/js/update.js',
  'assets/js/info.js',
  'assets/js/settings.js',
  'assets/js/data/routes.js',
  'assets/js/data/trains.js',
];

/**
 * Backend-Aktionen, deren letzte Antwort offline noch etwas taugt. Nicht
 * dabei: livetrains (Positionen von vor einer Stunde sind falsch, nicht
 * alt) und health.
 */
const CACHED_ACTIONS = new Set([
  'journeys', 'traindetails', 'departures', 'locations', 'catalogue',
  'platforms', 'works', 'offers', 'fxrate', 'disruptions', 'nextconnection', 'localroute', 'trainline', 'lines',
  // Eine geteilte Fahrt soll sich auch im Funkloch wieder öffnen lassen.
  'shared',
  // Fußwege ändern sich nicht - der von vorhin taugt auch offline.
  'walkroute',
  // Der Begleiter soll auch im Tunnel wissen, was kommt.
  'strecke', 'sehenswert',
]);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // Einzeln statt addAll: fehlt eine Datei, soll nicht die ganze
    // Installation scheitern.
    await Promise.allSettled(SHELL_FILES.map((f) => cache.add(new Request(f, { cache: 'no-cache' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (!key.startsWith(VERSION)) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // Kacheln, Schriften, Fremdes

  const scope = new URL(self.registration.scope);
  if (!url.pathname.startsWith(scope.pathname)) return;

  // Downloads (das Android-APK) nicht anfassen: der Shell-Cache legte sonst
  // jedes heruntergeladene APK - 6 MB - im Speicher des Browsers ab.
  if (url.pathname.startsWith(new URL('downloads/', scope).pathname)) return;

  const isApi = url.pathname.startsWith(new URL('api/', scope).pathname);
  if (isApi) {
    if (!CACHED_ACTIONS.has(url.searchParams.get('action') || '')) return;
    event.respondWith(networkFirst(req, DATA, true));
    return;
  }
  event.respondWith(networkFirst(req, SHELL, false));
});

/**
 * Netz zuerst, bei Erfolg eine Kopie in den Cache; ohne Netz die Kopie.
 *
 * Aus dem Cache gelieferte API-Antworten bekommen den Kopf
 * `X-From-Cache: 1` - daran erkennt die App, dass sie alt sind.
 */
async function networkFirst(req, cacheName, isApi) {
  const cache = await caches.open(cacheName);
  try {
    // Die Oberfläche immer beim Server nachfragen (304, wenn nichts neu ist):
    // Schickt er kein Cache-Control mit, mischt der Browser sonst nach einem
    // Update alte und neue Module, und die App startet gar nicht.
    const res = await (isApi ? fetch(req) : fetch(req, { cache: 'no-cache' }));
    if (res.ok) {
      cache.put(req, res.clone()).then(() => (isApi ? trim(cache) : null)).catch(() => {});
    }
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreVary: true })
      // Die Startseite unter jeder Adresse: "./?von=…" gibt es nicht im
      // Cache, "./" schon.
      || (req.mode === 'navigate' ? await cache.match('./') || await cache.match('index.html') : null);
    if (!hit) throw err;
    if (!isApi) return hit;
    const headers = new Headers(hit.headers);
    headers.set('X-From-Cache', '1');
    return new Response(await hit.blob(), { status: hit.status, statusText: hit.statusText, headers });
  }
}

/** Die ältesten Einträge verwerfen, damit der Cache nicht wächst. */
async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_DATA; i++) await cache.delete(keys[i]);
}

// Web Push vom Server (lib/PushWatch.php): Umstieg, Verspätung, Gleiswechsel
// - auch wenn die Seite zu ist und der Bildschirm gesperrt. Die Nachricht
// ist JSON: {title, body, tag}. Gleicher tag ersetzt die vorige Meldung
// derselben Sorte, statt sie zu stapeln.
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data?.text() }; }
  event.waitUntil(self.registration.showNotification(d.title || 'train-maxxing', {
    body: d.body || '',
    tag: d.tag || 'train-maxxing',
    renotify: true,
    // Relativ zu sw.js, also zum Ordner der App. Das Abzeichen ist der
    // einfarbige Umriss - Android färbt es selbst (make-icons.sh).
    icon: 'assets/icons/icon-192.png',
    badge: 'assets/icons/badge-96.png',
    vibrate: [180, 90, 180],
    data: { url: d.url || './' },
  }));
});

// Tipp auf eine Benachrichtigung der Live-Verfolgung: zur App zurück.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const own = all.find((c) => c.url.startsWith(self.registration.scope));
    if (own) return own.focus();
    return self.clients.openWindow(self.registration.scope);
  })());
});
