/**
 * RÜCKBLICK: das Jahr auf Schienen als Karte und Zahlen, fertig zum Teilen,
 * und die Sammlung der Baureihen. Grundlage ist das Logbuch (logbuch.js).
 */
import { TRAIN_MODELS } from '../data/trains.js';
import { el } from '../render/util.js';
import { zugSvg } from './bilder.js';
import { oeffneFenster } from './fenster.js';
import { dekodiere, logbuch } from './logbuch.js';

const ERDUMFANG_KM = 40_075;
const zahl = (n) => Math.round(n).toLocaleString('de-DE');
const stunden = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')} h`);

/** Was ein Jahr zusammenzählt. */
export function bilanz(items) {
  const laender = new Set(items.flatMap((x) => x.l || []));
  const modelle = new Map();
  for (const x of items) for (const z of x.z || []) if (z.m) modelle.set(z.m, (modelle.get(z.m) || 0) + 1);
  return {
    fahrten: items.length, km: items.reduce((s, x) => s + (x.km || 0), 0), min: items.reduce((s, x) => s + (x.min || 0), 0),
    spaet: items.reduce((s, x) => s + (x.spaet || 0), 0), puenktlich: items.filter((x) => (x.spaet || 0) < 6).length,
    laender: [...laender], modelle,
  };
}

/** Ein Vergleich, unter dem man sich etwas vorstellen kann. */
export function vergleich(km) {
  const runden = km / ERDUMFANG_KM;
  if (runden >= 1.05) return `${runden.toFixed(1).replace('.', ',')}-mal um die Erde`;
  if (runden >= 0.95) return 'einmal um die Erde';
  if (runden >= 0.1) return `${Math.round(runden * 100)} % einmal um die Erde`;
  if (km >= 1700) return 'weiter als von Berlin nach Rom';
  if (km >= 800) return 'weiter als von Hamburg nach München';
  if (km >= 300) return 'weiter als von Zürich nach Genf';
  return 'der Anfang ist gemacht';
}

const jahrVon = (x) => new Date(x.ab).getFullYear();

let bahnhoefe = null;
const ladeBahnhoefe = () => (bahnhoefe ??= import('../data/stations.js').then((m) => m.STATIONS).catch(() => []));

/** Lage der Reisen auf einer Fläche: Funktion [lat, lon] -> [x, y]. */
function projektion(strecken, [x, y, w, h]) {
  const M = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * (180 / Math.PI);
  const pts = strecken.flat();
  let [w0, w1, s0, s1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [la, lo] of pts) { w0 = Math.min(w0, lo); w1 = Math.max(w1, lo); s0 = Math.min(s0, M(la)); s1 = Math.max(s1, M(la)); }
  // Nie näher als rund 300 km: sonst füllt eine S-Bahn-Fahrt das Bild.
  const [cx, cy] = [(w0 + w1) / 2, (s0 + s1) / 2];
  const f = Math.min(w / Math.max(4, (w1 - w0) * 1.12), h / Math.max(4, (s1 - s0) * 1.12));
  return ([la, lo]) => [x + w / 2 + (lo - cx) * f, y + h / 2 - (M(la) - cy) * f];
}

/**
 * Karte und Zahlen auf eine Fläche malen - dieselbe Funktion für die
 * Ansicht (nur Karte) und das Bild zum Teilen.
 */
function maleKarte(ctx, items, rahmen, orte, farben) {
  const strecken = items.map((i) => (i.p ? dekodiere(i.p) : [])).filter((p) => p.length > 1);
  if (!strecken.length) return;
  const auf = projektion(strecken, rahmen);
  const [x, y, w, h] = rahmen;
  const m = w / 276;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  // Die großen Bahnhöfe als leise Punkte: daraus liest man das Land.
  ctx.fillStyle = farben.punkt;
  for (const o of orte) { const [a, b] = auf([o.lat, o.lon]); ctx.beginPath(); ctx.arc(a, b, 1.3 * m, 0, 7); ctx.fill(); }
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const [breite, alpha] of [[6, 0.16], [2, 0.9]]) {
    ctx.strokeStyle = farben.akzent;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = breite * m;
    for (const s of strecken) { ctx.beginPath(); s.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](...auf(p))); ctx.stroke(); }
  }
  ctx.globalAlpha = 1;
  // Start und Ziel, die häufigsten zuerst beschriftet und nie übereinander.
  const enden = new Map();
  items.forEach((i) => { const s = i.p ? dekodiere(i.p) : []; if (s.length < 2) return;
    for (const [n, p] of [[i.von, s[0]], [i.nach, s[s.length - 1]]]) enden.set(n, { p, n: (enden.get(n)?.n || 0) + 1 }); });
  const belegt = [];
  ctx.font = `600 ${11 * m}px Inter, system-ui, sans-serif`;
  for (const [name, e] of [...enden].sort((p, q) => q[1].n - p[1].n)) {
    const [a, b] = auf(e.p);
    ctx.fillStyle = farben.text;
    ctx.beginPath(); ctx.arc(a, b, 3 * m, 0, 7); ctx.fill();
    const kurz = name.replace(/\s*(Hbf|Hauptbahnhof|HB)(\s*\(.*\))?$/i, '').replace(/\(.*?\)/g, ' ').trim();
    const breit = ctx.measureText(kurz).width;
    const links = a + 7 * m + breit > x + w;
    const feld = [links ? a - 7 * m - breit : a + 7 * m, b - 7 * m, breit, 13 * m];
    if (belegt.length > 9 || belegt.some((r) => feld[0] < r[0] + r[2] && r[0] < feld[0] + feld[2] && feld[1] < r[1] + r[3] && r[1] < feld[1] + feld[3])) continue;
    belegt.push(feld);
    ctx.lineWidth = 3.5 * m;
    ctx.strokeStyle = farben.grund;
    ctx.strokeText(kurz, feld[0], b + 4 * m);
    ctx.fillText(kurz, feld[0], b + 4 * m);
  }
  ctx.restore();
}

/** Das Bild zum Teilen, 1080 × 1350, immer dunkel. */
async function teilbild(jahr, items) {
  const b = bilanz(items);
  const c = document.createElement('canvas');
  c.width = 1080;
  c.height = 1350;
  const ctx = c.getContext('2d');
  const orte = await ladeBahnhoefe();
  await document.fonts?.ready;
  const text = (t, x, y, px, farbe = '#eef1f5', gewicht = 750, anker = 'left') => {
    ctx.font = `${gewicht} ${px}px Inter, system-ui, sans-serif`;
    ctx.fillStyle = farbe;
    ctx.textAlign = anker;
    ctx.fillText(t, x, y);
    ctx.textAlign = 'left';
  };
  const kasten = (x, y, w, h, r, farbe) => { ctx.fillStyle = farbe; ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fill(); };
  ctx.fillStyle = '#0f1217';
  ctx.fillRect(0, 0, 1080, 1350);
  text('Mein Jahr auf Schienen', 64, 100, 36, '#a9b2bf', 500);
  text(String(jahr), 60, 208, 118, '#eef1f5', 780);
  kasten(56, 250, 968, 640, 52, '#161a21');
  maleKarte(ctx, items, [76, 270, 928, 600], orte, { punkt: '#39414e', akzent: '#ef4b5f', text: '#eef1f5', grund: '#161a21' });
  text(`${zahl(b.km)} km`, 60, 1012, 104, '#eef1f5', 780);
  text(vergleich(b.km), 64, 1064, 34, '#a9b2bf', 500);
  const drei = [[String(b.laender.length), b.laender.length === 1 ? 'Land' : 'Länder', '#eef1f5'], [String(b.fahrten), b.fahrten === 1 ? 'Fahrt' : 'Fahrten', '#eef1f5'], [stunden(b.spaet), 'Verspätung', '#f2b33d']];
  drei.forEach(([w, l, f], i) => { const x = 56 + i * 330; kasten(x, 1106, 308, 158, 40, '#1a1e26');
    text(w, x + 154, 1186, 58, f, 750, 'center'); text(l, x + 154, 1232, 30, '#a9b2bf', 500, 'center'); });
  text('train-maxxing', 540, 1318, 26, '#737d8b', 600, 'center');
  return new Promise((ok) => c.toBlob(ok, 'image/png'));
}

async function teile(jahr, items, knopf) {
  const alt = knopf.textContent;
  knopf.disabled = true;
  try {
    const blob = await teilbild(jahr, items);
    const datei = new File([blob], `bahnjahr-${jahr}.png`, { type: 'image/png' });
    if (navigator.canShare?.({ files: [datei] })) {
      try { await navigator.share({ files: [datei], title: `Mein Jahr auf Schienen ${jahr}` }); } catch (err) { if (err?.name !== 'AbortError') throw err; }
    } else {
      const a = el('a');
      a.href = URL.createObjectURL(blob);
      a.download = datei.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      knopf.textContent = 'Bild gespeichert';
    }
  } catch { knopf.textContent = 'Das ging nicht'; }
  knopf.disabled = false;
  setTimeout(() => { knopf.textContent = alt; }, 3000);
}

function kacheln(b) {
  const d = el('div', 'begl__drei');
  for (const [w, l, cls] of [[String(b.laender.length), b.laender.length === 1 ? 'Land' : 'Länder'], [String(b.fahrten), b.fahrten === 1 ? 'Fahrt' : 'Fahrten'], [stunden(b.spaet), 'Verspätung', 'is-knapp']]) {
    const k = el('div', cls);
    k.append(el('b', null, w), el('small', null, l));
    d.append(k);
  }
  return d;
}

function sammlung(items) {
  const { modelle } = bilanz(items);
  const out = el('section', 'rueck__sammlung');
  out.append(el('h3', null, 'Deine Sammlung'), el('p', 'rueck__gross', `${modelle.size} von ${TRAIN_MODELS.length}`));
  const balken = el('div', 'rueck__balken');
  const i = el('i');
  i.style.width = `${(modelle.size / TRAIN_MODELS.length) * 100}%`;
  balken.append(i);
  const gitter = el('div', 'rueck__gitter');
  for (const m of [...TRAIN_MODELS].sort((x, y) => (modelle.get(y.id) || 0) - (modelle.get(x.id) || 0))) {
    const n = modelle.get(m.id) || 0;
    const d = el('div', n ? null : 'is-zu');
    d.innerHTML = zugSvg(m.id, { grau: !n });
    d.append(el('b', null, m.label), el('small', null, n ? `${n}-mal gefahren` : 'fehlt noch'));
    gitter.append(d);
  }
  out.append(balken, gitter, el('p', 'begl__hin', 'Eine Baureihe zählt, wenn sie aus der Wagenreihung, früheren Fahrten oder der Gattung bekannt war.'));
  return out;
}

export function oeffneRueckblick(jahr) {
  const { body } = oeffneFenster('Dein Rückblick', { cls: 'extra--rueck' });
  let gewaehlt = jahr;
  const zeichne = () => {
    const alle = logbuch.all();
    const jahre = [...new Set(alle.map(jahrVon))].sort((a, b) => b - a);
    if (!jahre.includes(gewaehlt)) gewaehlt = jahre[0];
    if (!alle.length) { body.replaceChildren(el('p', 'begl__hin', 'Noch keine Fahrten.')); return; }
    const items = alle.filter((x) => jahrVon(x) === gewaehlt);
    const b = bilanz(items);
    const out = [];
    if (jahre.length > 1) {
      const wahl = el('div', 'begl__reiter');
      for (const j of jahre) { const k = el('button', j === gewaehlt ? 'is-active' : null, String(j)); k.type = 'button'; k.addEventListener('click', () => { gewaehlt = j; zeichne(); }); wahl.append(k); }
      out.push(wahl);
    }
    out.push(el('small', 'rueck__klein', 'Dein Jahr auf Schienen'), el('p', 'rueck__jahr', String(gewaehlt)));
    const karte = el('canvas', 'rueck__karte');
    karte.setAttribute('role', 'img');
    karte.setAttribute('aria-label', `Karte deiner Fahrten ${gewaehlt}`);
    out.push(karte, el('p', 'rueck__gross', `${zahl(b.km)} km`), el('p', 'rueck__klein', vergleich(b.km)), kacheln(b));
    out.push(el('p', 'begl__hin', [`${stunden(b.min)} im Zug`, b.fahrten ? `${Math.round((b.puenktlich / b.fahrten) * 100)} % pünktlich am Ziel` : null, b.laender.join(', ')].filter(Boolean).join(' · ')));
    const teilen = el('button', 'btn btn--primary rueck__teilen', 'Bild teilen');
    teilen.type = 'button';
    teilen.addEventListener('click', () => teile(gewaehlt, items, teilen));
    out.push(teilen, sammlung(alle));

    const det = el('details', 'section rueck__fahrten');
    det.append(el('summary', null, `Alle Fahrten ${gewaehlt} (${items.length})`));
    const ul = el('ul', 'begl__liste');
    for (const x of [...items].reverse()) {
      const li = el('li');
      const weg = el('button', 'rueck__weg', '×');
      weg.type = 'button';
      weg.setAttribute('aria-label', `${x.von} nach ${x.nach} entfernen`);
      weg.title = 'Nicht gefahren? Aus dem Rückblick nehmen.';
      weg.addEventListener('click', () => { logbuch.remove(x.k); zeichne(); });
      li.append(el('b', null, new Date(x.ab).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })),
        el('span', null, `${x.von} → ${x.nach}, ${zahl(x.km)} km`), weg);
      ul.append(li);
    }
    det.append(ul);
    out.push(det, el('p', 'begl__hin', 'Gezählt wird, was du verfolgt oder gemerkt hast, seit es den Rückblick gibt. Nicht gefahren? Nimm die Fahrt mit × heraus.'));
    body.replaceChildren(...out);

    ladeBahnhoefe().then((orte) => {
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      const [w, h] = [karte.clientWidth, karte.clientHeight];
      if (!w) return;
      karte.width = w * dpr;
      karte.height = h * dpr;
      const css = getComputedStyle(karte);
      const v = (n) => css.getPropertyValue(n).trim();
      maleKarte(karte.getContext('2d'), items, [0, 0, karte.width, karte.height], orte, { punkt: v('--text-muted'), akzent: v('--accent'), text: v('--text'), grund: v('--surface-inset') });
    });
  };
  zeichne();
}

/** Die Karte im Reisen-Tab, vor "Vergangen". null ohne Fahrten. */
export function rueckblickKarte() {
  logbuch.sammle();
  const alle = logbuch.all();
  if (!alle.length) return null;
  const jahr = Math.max(...alle.map(jahrVon));
  const b = bilanz(alle.filter((x) => jahrVon(x) === jahr));
  const k = el('button', 'rueck-karte');
  k.type = 'button';
  const t = el('span', 'rueck-karte__text');
  t.append(el('small', null, `Dein Jahr auf Schienen ${jahr}`), el('strong', null, `${zahl(b.km)} km`),
    el('span', null, `${b.fahrten} ${b.fahrten === 1 ? 'Fahrt' : 'Fahrten'} · ${bilanz(alle).modelle.size} von ${TRAIN_MODELS.length} Baureihen`));
  const zug = el('span', 'rueck-karte__zug');
  zug.innerHTML = zugSvg([...b.modelle].sort((x, y) => y[1] - x[1])[0]?.[0] || 'regio');
  k.append(t, zug);
  k.addEventListener('click', () => oeffneRueckblick(jahr));
  return k;
}
