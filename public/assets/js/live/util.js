/**
 * Hilfen der Live-Verfolgung: Konstanten, Benachrichtigungs-Einstellung, nativer Push, kleine DOM- und Zeit-Helfer.
 *
 * Teil von live.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */


export const REFRESH_MS = 30_000;
/** Unterwegs und kurz vor der Abfahrt öfter: da ändern sich Gleis und Verspätung. */
export const REFRESH_NAH_MS = 15_000;
export const REFRESH_NAH_AB_MS = 45 * 60_000;

/**
 * Ab wie vielen Minuten Restumsteigezeit wir Entwarnung geben.
 *
 * Unter zwei Minuten ist ein Umstieg auch bei bestem Willen Glückssache —
 * dann werden Alternativen gezeigt, ohne dass der Anschluss rechnerisch
 * schon weg sein muss.
 */
export const SAFE_TRANSFER_MIN = 2;
/**
 * So kurz vor der Abfahrt wird in München nachgefragt, wenn die DB für
 * einen Abschnitt keine Ist-Zeiten hat. Der Server fragt die Auskunft des
 * MVV, sonst die MVG-Tafel (siehe MvvEfa.php). Weiter voraus ist auch
 * deren Prognose nur der Fahrplan.
 */
export const MVG_FALLBACK_MIN = 30;

/** Nur solange die Verbindung noch läuft, ist Auffrischen sinnvoll. */
export const STALE_AFTER_ARRIVAL_MS = 15 * 60_000;
/**
 * Ist die Ankunft gemeldet, steht so lange noch "Reise beendet" da. Danach
 * hört die Verfolgung auf, und die Reise liegt unter "Vergangen".
 */
export const ENDED_SHOWN_MS = 5 * 60_000;

/**
 * Fahrgastrechte, nachgelesen bei DB und SBB (2026-09):
 *
 *   - Entschädigung ab 60 Minuten Verspätung am Ziel 25 %, ab 120 Minuten
 *     50 % des Fahrpreises. So in der EU (DB, ÖBB) und in der Schweiz.
 *   - Zugbindung aufgehoben (DB): bei erwarteter Verspätung am Ziel ab 20
 *     Minuten auf innerdeutschen Reisen, ab 60 Minuten auf internationalen.
 */
export const RIGHTS = [
  { min: 120, share: 50 },
  { min: 60, share: 25 },
];
export const RIGHTS_LINKS = {
  de: ['DB', 'https://www.bahn.de/service/informationen-buchung/fahrgastrechte'],
  at: ['ÖBB', 'https://www.oebb.at/de/reiseplanung-services/nach-ihrer-reise/fahrgastrechte'],
  ch: ['SBB', 'https://www.sbb.ch/de/hilfe-und-kontakt/erstattung-entschaedigung/rueckerstattung/entschaedigung-bei-verspaetung.html'],
};

/** Ob Benachrichtigungen gewünscht sind - gilt über die einzelne Fahrt hinaus. */
export const NOTIFY_KEY = 'train-maxxing:notify';

/**
 * Ab welcher Verspätung eine Benachrichtigung kommt, und in welchen Stufen.
 *
 * Jede Minute zu melden wäre Lärm: bei einer Verspätung, die langsam
 * anwächst, klingelte das Telefon im Halbminutentakt. Gemeldet wird deshalb
 * erst ab fünf Minuten und danach, sobald sie sich um mindestens fünf
 * Minuten geändert hat - nach oben wie nach unten (+5, +12, wieder +3).
 */
export const DELAY_STEP_MIN = 5;

/**
 * Wie viele Alternativen sofort dastehen. Der Rest ist einen Tipp entfernt -
 * vier Vorschläge mit je drei Zeilen füllten auf dem Telefon den ganzen
 * Bildschirm, bevor man überhaupt sah, welcher Zug betroffen ist.
 */
export const OPTIONS_VISIBLE = 2;

export function readNotifyPref() {
  try { return localStorage.getItem(NOTIFY_KEY) === '1'; } catch { return false; }
}

export function writeNotifyPref(on) {
  try { localStorage.setItem(NOTIFY_KEY, on ? '1' : '0'); } catch { /* privat */ }
}

/** Base64url -> Uint8Array, für den VAPID-Schlüssel beim Anmelden. */
export function b64uBytes(s) {
  const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

/**
 * PUSH IN DER ANDROID-APP. Im WebView gibt es weder Notification noch
 * PushManager; die App meldet sich über das Capacitor-Plugin bei Firebase an
 * und gibt dem Server das Token als Endpunkt "fcm:<token>" (lib/Fcm.php).
 */
export const pushPlugin = () => (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.()
  ? window.Capacitor.Plugins?.PushNotifications : null) || null;
export const nativePush = () => Boolean(pushPlugin());

export let tokenPromise = null;
/** Das FCM-Token dieses Geräts; einmal je Start geholt. */
export function nativeToken() {
  const pn = pushPlugin();
  if (!pn) return Promise.reject(new Error('kein Push-Plugin'));
  tokenPromise ??= new Promise((ok, fehler) => {
    const zeit = setTimeout(() => { tokenPromise = null; fehler(new Error('kein Token von Firebase')); }, 15000);
    pn.addListener('registration', (t) => { clearTimeout(zeit); ok(t.value); });
    pn.addListener('registrationError', (e) => { clearTimeout(zeit); tokenPromise = null; fehler(new Error(e?.error || 'Firebase-Anmeldung fehlgeschlagen')); });
    // Eigener Kanal mit hoher Wichtigkeit, damit die Meldung aufpoppt.
    Promise.resolve(pn.createChannel?.({ id: 'reise', name: 'Reise', description: 'Umstiege, Verspätungen, Gleiswechsel', importance: 5, vibration: true }))
      .catch(() => {})
      .then(() => pn.register());
  });
  return tokenPromise;
}

/** Erlaubnis in der App, in den Werten der Notification-API. */
export async function nativePermission() {
  const pn = pushPlugin();
  let r = await pn.checkPermissions();
  if (r.receive === 'prompt' || r.receive === 'prompt-with-rationale') r = await pn.requestPermissions();
  return r.receive === 'granted' ? 'granted' : 'denied';
}

/** iPhone/iPad - und läuft die Seite als App vom Home-Bildschirm? */
export const IS_IOS = typeof navigator !== 'undefined'
  && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
export const IS_STANDALONE = typeof window !== 'undefined'
  && (window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true);

/**
 * Woran ein Hinweis beim Auffrischen wiedererkannt wird: am Wortlaut ohne
 * Zahlen. Aus "+8 min" wird "+9 min", aus "bis zu 10 Min" "bis zu 15 Min" -
 * es bleibt derselbe Hinweis.
 */
export const hinweisKey = (text) => String(text || '').replace(/\d+/g, '#').trim();

const offeneKaesten = new Set();

/**
 * Ein <details>, das offen bleibt, wenn man es geöffnet hat. Die Verfolgung
 * wird bei jedem Auffrischen neu gebaut - ohne das klappten die gelben
 * Kästen dabei mitten im Lesen zu.
 */
export function bleibtOffen(box, key) {
  box.open = offeneKaesten.has(key);
  box.addEventListener('toggle', () => {
    if (box.open) offeneKaesten.add(key); else offeneKaesten.delete(key);
  });
  return box;
}

/**
 * Eine Meldung, zugeklappt auf ihre Überschrift.
 *
 * DIE GELBEN KÄSTEN WAREN ZU LANG. Die MVG schickt zu jeder Störung einen
 * Fließtext mit - Ursache, betroffene Halte, Ersatzverkehr, Umleitungen,
 * oft mehrere Absätze. Der stand vollständig in der Verfolgung, und auf dem
 * Telefon schob eine einzige Meldung die Zugabschnitte aus dem Bild. Jetzt
 * steht nur die Überschrift da (höchstens zwei Zeilen); der Rest ist einen
 * Tipp entfernt.
 *
 * @param {string} cls    CSS-Klasse des Kastens
 * @param {string} title  immer sichtbar
 * @param {string} [body] aufklappbar
 */
export function messageBox(cls, title, body) {
  const text = (body || '').trim();
  if (!text || text === title) {
    const p = el('p', cls);
    p.append(el('span', 'live__msg-title', title));
    return p;
  }
  const box = bleibtOffen(el('details', `${cls} live__msg--more`), `${cls}|${hinweisKey(title)}`);
  const sum = el('summary', null);
  sum.append(el('span', 'live__msg-title', title));
  box.append(sum);
  box.append(el('p', 'live__msg-text', text));
  return box;
}

export const el = (tag, className, text) => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
};

export const fmtTime = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
};

/**
 * Verspätung in Minuten, so wie die Uhrzeiten DASTEHEN: 7:59:00 geplant und
 * 7:59:40 erwartet sind beide "7:59", also 0. Gerundet kam +1 heraus, und
 * daneben stand 7:59 durchgestrichen neben 7:59.
 */
export const minutenSpaet = (plan, real) => Math.floor(real / 60_000) - Math.floor(plan / 60_000);

/**
 * Eine Zeit an einem Halt: "an 20:15 20:13" - Plan und erwartete Zeit. Für
 * die Halte der Verfolgung und das Zugfenster der Karte, damit beide
 * dasselbe zeigen.
 *
 * @returns {?HTMLElement} null ohne Planzeit
 */
export function stopTimeLine(art, plan, real) {
  const p = fmtTime(plan);
  if (!p) return null;
  const z = el('span', 'live__stop-tline');
  z.append(el('span', 'live__stop-kind', art));
  const time = el('span', 'live__stop-time', p);
  z.append(time);
  const r = fmtTime(real);
  if (r && r !== p) {
    time.classList.add('is-shifted');
    const spaet = minutenSpaet(Date.parse(plan), Date.parse(real));
    const ist = el('span', 'live__stop-real' + (spaet < 0 ? ' is-early' : spaet < 5 ? ' is-minor' : ''), r);
    ist.title = spaet > 0 ? `${spaet} min später als geplant` : `${-spaet} min früher als geplant`;
    z.append(ist);
  } else if (r) {
    // Auch pünktlich steht die erwartete Zeit da: das ist eine Auskunft,
    // kein Fahrplan.
    time.classList.add('is-plan');
    const ist = el('span', 'live__stop-real is-ontime', r);
    ist.title = 'pünktlich laut Echtzeit';
    z.append(ist);
  }
  return z;
}

/** Entfernung zweier Punkte in Metern. */
export function distance(aLat, aLon, bLat, bLon) {
  const R = 6371000;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

/**
 * Woran man einen VERSPÄTUNGS- ODER AUSFALLGRUND erkennt ("Reparatur am
 * Zug", "Verspätung eines vorausfahrenden Zuges"). Auch tripsView.js.
 */
export const GRUND_RE = /verspät|störung|reparatur|bauarbeit|personal|bereitstellung|polizei|notarzt|unwetter|signal|weiche|stellwerk|vorausfahrend|verzögerung|unbefugt|feuerwehr|sperrung|\btiere?\b|baum|oberleitung|defekt|technisch|ausfall eines|zugfolge|warten auf|behördlich|ärztlich|rettung|zollkontrolle|personen (?:im|am|auf)|gegenst[aä]nde? (?:im|am|auf)|vandalismus|entschärfung|beschädigung|unfall|anhängen von|geschwindigkeit|vorfahrt|zusätzlicher halt|umleitung|schnee|sturm|erdrutsch|hochwasser|streik/iu;

/** Aufzug, Rolltreppe: betrifft nur, wer an diesem Bahnhof ein- oder aussteigt. */
const AUFZUG_RE = /aufzug|aufzüge|fahrstuhl|personenlift|\blifte?s?\b|rolltreppe|fahrtreppe/iu;
/** Hinweise zum Bahnsteig ("Abstand zwischen Zug und Bahnsteig"). */
const BAHNSTEIG_RE = /bahnsteig|beim (?:aus|ein)steigen/iu;

/**
 * Nennt die Meldung einen Verspätungsgrund? Ein defekter Aufzug ist keiner,
 * auch wenn "Umbauarbeiten" oder "technische Störung" darin vorkommt.
 */
export const istGrund = (text) => GRUND_RE.test(text) && !AUFZUG_RE.test(text);

/**
 * Betrifft eine Zugmeldung den eigenen Abschnitt (Halte `von` bis `bis`)?
 *
 * Trägt sie ihren Geltungsbereich mit, entscheidet der. Die Meldungen der DB
 * haben keinen, der Ort steht nur im Text: "Hagen Hbf: Der Aufzug ..." stand
 * so auch bei Stuttgart - München oben, weil der ICE vorher in Hagen hielt.
 * Aufzüge und Bahnsteige zählen nur am Ein- und Ausstieg, unterwegs bleibt man
 * sitzen (wie DbVendo::stationNotesOf()). Mit `alleHalte` zählt jeder Halt des
 * Abschnitts: an der Abfahrtstafel weiß man nicht, wo jemand aussteigt. Ein
 * Polizeieinsatz weiter vorn bleibt stehen, der macht den Zug auch hier spät.
 */
export function betrifftAbschnitt(m, stops, von, bis, alleHalte = false) {
  if (von < 0 || bis < von) return true;
  if (typeof m === 'object' && Number.isInteger(m?.from) && Number.isInteger(m?.to)
    && (Math.max(m.from, m.to) < von || Math.min(m.from, m.to) > bis)) return false;
  const text = (typeof m === 'string' ? m : m?.text) || '';
  if (!AUFZUG_RE.test(text) && !(BAHNSTEIG_RE.test(text) && !GRUND_RE.test(text))) return true;
  const genannt = genannteHalte(text, stops || []);
  return !genannt.length || genannt.some((i) => (alleHalte ? i >= von && i <= bis : i === von || i === bis));
}

/** "Frankfurt (Main) Hauptbahnhof" und "Frankfurt(Main)Hbf" gleich schreiben. */
const ortsname = (s) => String(s || '').toLowerCase().replace(/\([^)]*\)/g, ' ')
  .replace(/hauptbahnhof/g, 'hbf').replace(/\s+gl\.\s*[\d-]+$/, '').replace(/\s+/g, ' ').trim();

/** Die Halte, deren Namen im Text stehen: erst die vollen, dann ohne "Hbf". */
function genannteHalte(text, stops) {
  let rest = ortsname(text);
  const out = new Set();
  const suche = (namen) => {
    namen.sort((a, b) => b.name.length - a.name.length);
    for (const { name, i } of namen) {
      if (name.length < 3) continue;
      // Ganzes Wort: "Hamburg" steckt nicht in "Hamburg-Harburg".
      const da = rest.split(name);
      if (da.some((teil, k) => k > 0 && !/[\p{L}\d-]$/u.test(da[k - 1]) && !/^[\p{L}\d-]/u.test(teil))) out.add(i);
    }
    // Gefundenes heraus, damit "Hamburg" nicht noch einmal in "Hamburg Hbf" trifft.
    for (const { name, i } of namen) if (out.has(i)) rest = rest.split(name).join('|');
  };
  const voll = stops.map((s, i) => ({ name: ortsname(s?.name), i }));
  suche(voll);
  suche(voll.map(({ name, i }) => ({ name: name.replace(/ (?:hbf|bahnhof|bf)$/, ''), i })));
  return [...out];
}

/** Gründe von der Abfahrtstafel, je Zug fünf Minuten gemerkt. */
export const tafelGruende = new Map();
