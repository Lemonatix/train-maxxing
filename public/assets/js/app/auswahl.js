/**
 * Kalender und Uhrzeit zum Anklicken - am PC (v2.0).
 *
 * Am Handy öffnet das Browserfeld die gewohnte Auswahl. Am PC taugt das
 * nicht: Firefox hat für die Uhrzeit gar keine, und jeder Browser zeigt
 * etwas anderes. Deshalb hier ein eigenes kleines Fenster unter dem Feld.
 * Der Cursor bleibt dabei im Text - tippen und klicken geht beides.
 */

/** Maus statt Finger? (null ohne Browser, in den Tests) */
export const PC = typeof matchMedia === 'function' ? matchMedia('(hover: hover) and (pointer: fine)') : null;
const zwei = (n) => String(n).padStart(2, '0');
const tag = (d) => `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())}`;
const el = (name, cls, text) => {
  const n = document.createElement(name);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

/** Die Tage eines Monatsblatts, Montag zuerst, immer ganze Wochen. */
export function monatsblatt(jahr, monat) {
  const erster = new Date(jahr, monat, 1, 12);
  const vor = (erster.getDay() + 6) % 7;
  const wochen = Math.ceil((vor + new Date(jahr, monat + 1, 0).getDate()) / 7);
  return Array.from({ length: wochen * 7 }, (_, i) => tag(new Date(jahr, monat, 1 - vor + i, 12)));
}

/**
 * @param {'date'|'time'} art
 * @param {HTMLInputElement} text  das Feld, in das man tippt
 * @param {{wert:() => string, waehle:(v:string) => void}} o
 * @returns {{zeige:() => void}} zeige(): der Wert hat sich geändert
 */
export function auswahl(art, text, { wert, waehle }) {
  const reihe = text.closest('.row--when, .train-search');
  const teil = text.closest('.when__part');
  const symbol = teil?.querySelector('.when__pick');
  if (!PC || !reihe || !symbol) return { zeige() {} };
  let box = null;
  let blatt = null; // gezeigter Monat: [Jahr, Monat]

  const knopf = (cls, label, tun, titel) => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.tabIndex = -1;
    if (titel) { b.title = titel; b.setAttribute('aria-label', titel); }
    b.addEventListener('click', tun);
    return b;
  };
  const fertig = (v) => { waehle(v); zu(); };

  function kalender() {
    const heute = tag(new Date());
    const [j, m] = blatt;
    const kopf = el('div', 'pick__head');
    const blaettern = (n) => () => {
      const d = new Date(j, m + n, 1);
      blatt = [d.getFullYear(), d.getMonth()];
      zeichne();
    };
    kopf.append(knopf('pick__nav', '‹', blaettern(-1), 'Voriger Monat'),
      el('strong', 'pick__title', new Date(j, m, 1).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })),
      knopf('pick__nav', '›', blaettern(1), 'Nächster Monat'));
    const gitter = el('div', 'pick__days');
    for (const t of ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']) gitter.append(el('span', 'pick__wd', t));
    for (const t of monatsblatt(j, m)) {
      const b = knopf('pick__day', String(Number(t.slice(8))), () => fertig(t),
        new Date(`${t}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
      b.classList.toggle('is-other', Number(t.slice(5, 7)) !== m + 1);
      b.classList.toggle('is-past', t < heute);
      b.classList.toggle('is-today', t === heute);
      b.classList.toggle('is-on', t === wert());
      gitter.append(b);
    }
    const fuss = el('div', 'pick__foot');
    const morgen = new Date();
    morgen.setDate(morgen.getDate() + 1);
    fuss.append(knopf('pick__quick', 'Heute', () => fertig(heute)), knopf('pick__quick', 'Morgen', () => fertig(tag(morgen))));
    box.replaceChildren(kopf, gitter, fuss);
  }

  function uhr() {
    const [h, min] = (wert() || '08:00').split(':');
    const spalte = (titel, werte, an, tun) => {
      const s = el('div', 'pick__col');
      s.setAttribute('role', 'group');
      s.setAttribute('aria-label', titel);
      for (const w of werte) {
        const b = knopf('pick__num', w, () => tun(w));
        b.classList.toggle('is-on', w === an);
        s.append(b);
      }
      return s;
    };
    const stunden = spalte('Stunde', Array.from({ length: 24 }, (_, i) => zwei(i)), h, (w) => waehle(`${w}:${min}`));
    const minuten = spalte('Minute', Array.from({ length: 12 }, (_, i) => zwei(i * 5)), min, (w) => fertig(`${h}:${w}`));
    const spalten = el('div', 'pick__cols');
    spalten.append(stunden, minuten);
    const kopf = el('div', 'pick__cols pick__cols--head');
    kopf.append(el('span', 'pick__wd', 'Stunde'), el('span', 'pick__wd', 'Minute'));
    box.replaceChildren(kopf, spalten);
    // Das Gewählte in die Mitte - ohne die Seite mitzuscrollen.
    const mitte = (s, n) => {
      const b = s.children[n];
      if (b) s.scrollTop = b.offsetTop - s.clientHeight / 2 + b.offsetHeight / 2;
    };
    mitte(stunden, Number(h));
    mitte(minuten, Math.round(Number(min) / 5));
  }

  const zeichne = () => (art === 'date' ? kalender() : uhr());

  function auf() {
    if (box || !PC.matches) return;
    if (art === 'date') {
      const d = new Date(`${wert() || tag(new Date())}T12:00:00`);
      blatt = [d.getFullYear(), d.getMonth()];
    }
    box = el('div', `pick pick--${art}`);
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', art === 'date' ? 'Datum wählen' : 'Uhrzeit wählen');
    // Der Cursor bleibt im Text, sonst schlösse schon der Klick das Fenster.
    box.addEventListener('mousedown', (e) => e.preventDefault());
    reihe.append(box);
    const r = reihe.getBoundingClientRect();
    const links = teil.getBoundingClientRect().left - r.left - 12;
    box.style.left = `${Math.max(0, Math.min(links, r.width - box.offsetWidth))}px`;
    zeichne();
  }
  function zu() {
    box?.remove();
    box = null;
  }

  text.addEventListener('focus', auf);
  text.addEventListener('click', auf);
  text.addEventListener('blur', zu);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') zu(); });
  symbol.addEventListener('mousedown', (e) => { if (PC.matches) e.preventDefault(); });
  symbol.addEventListener('click', (e) => {
    if (!PC.matches) return;
    e.preventDefault();
    if (box) { zu(); return; }
    text.focus();
    auf();
  });

  return {
    zeige() {
      if (!box) return;
      if (art === 'date' && wert()) blatt = [Number(wert().slice(0, 4)), Number(wert().slice(5, 7)) - 1];
      zeichne();
    },
  };
}
