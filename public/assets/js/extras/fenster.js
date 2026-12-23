/** Ein Dialog im Stil der Einstellungen, für Rückblick und Reichweite. */
import { el } from '../render/util.js';

/**
 * @param {string} titel
 * @param {{cls?: string, zu?: () => void}} [opts]
 * @returns {{dialog: HTMLDialogElement, body: HTMLElement, schliesse: () => void}}
 */
export function oeffneFenster(titel, { cls = '', zu } = {}) {
  const dialog = el('dialog', `info extra ${cls}`.trim());
  dialog.setAttribute('aria-label', titel);
  const kopf = el('div', 'info__head');
  const x = el('button', 'info__close', '×');
  x.type = 'button';
  x.setAttribute('aria-label', 'Schließen');
  const schliesse = () => dialog.close();
  x.addEventListener('click', schliesse);
  kopf.append(el('h2', 'info__title', titel), x);
  const body = el('div', 'info__body');
  dialog.append(kopf, body);
  dialog.addEventListener('click', (e) => { if (e.target === dialog) schliesse(); });
  dialog.addEventListener('close', () => { dialog.remove(); zu?.(); });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, body, schliesse };
}
