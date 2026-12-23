/**
 * Dieses Gerät für Benachrichtigungen anmelden - gebraucht von der
 * Live-Verfolgung (notify.js) und vom Preisalarm (extras/preisalarm.js).
 */
import { api } from '../api.js';
import { b64uBytes, nativePermission, nativePush, nativeToken } from './util.js';

/** Erlaubnis einholen: 'granted', 'denied' oder 'default' (weggewischt). */
export async function pushErlaubnis() {
  if (nativePush()) return nativePermission();
  if (typeof Notification === 'undefined') return 'denied';
  if (Notification.permission !== 'default') return Notification.permission;
  try { return await Notification.requestPermission(); } catch { return 'denied'; }
}

/** Die bestehende Anmeldung dieses Geräts, ohne eine neue anzulegen. */
export async function pushBestehend() {
  try {
    if (nativePush()) return { endpoint: 'fcm:' + await nativeToken() };
    const reg = await navigator.serviceWorker?.getRegistration();
    return (await reg?.pushManager?.getSubscription())?.toJSON() || null;
  } catch { return null; }
}

/** Anmelden (oder die bestehende nehmen). Wirft, wenn es nicht geht. */
export async function pushAnmelden() {
  if (nativePush()) return { subscription: { endpoint: 'fcm:' + await nativeToken() }, running: null };
  const { key, running } = await api.pushKey();
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, nein) => setTimeout(() => nein(new Error('kein Service Worker')), 6000)),
  ]);
  let sub = await reg.pushManager.getSubscription();
  // Mit einem anderen Serverschlüssel angemeldet (neu erzeugt): neu anmelden.
  const alt = sub?.options?.applicationServerKey;
  if (sub && alt && btoa(String.fromCharCode(...new Uint8Array(alt))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== key) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(key) });
  return { subscription: sub.toJSON(), running };
}
