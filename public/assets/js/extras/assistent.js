/**
 * Der Reiseassistent: immer nur der EINE nächste Schritt.
 *
 * Reine Funktion auf dem Stand der Live-Verfolgung - welche Karte daraus
 * wird, entscheidet begleiter.js. Geprüft in bin/test_units.mjs.
 *
 * GRUNDSATZ: Ein falscher Hinweis stört mehr als keiner. Was nicht bekannt
 * ist (Gleis, Ausstiegsseite, Weg), wird weggelassen, nicht vermutet.
 */

const MIN = 60_000;
/** So lange vor der Ankunft heißt es "gleich aussteigen". */
export const AUSSTEIGEN_MIN = 6;

const uhr = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
/** "6 min", "1:05 h", "45 s" */
export function spanne(ms) {
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))} s`;
  const m = Math.floor(ms / MIN);
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h` : `${Math.floor(m / 1440)} T.`;
}

/**
 * @param {object} stand
 *   zuege: [{label, ab, an, abLive, anLive, von, nach, gleisAb, gleisAbPlan, gleisAn, gleisWort, seite, wegMin, chance, faelltAus}]
 *   fussweg: {min, nach} | null     Weg zum ersten Bahnhof
 *   problem: {status, index, ersatz: {label, ab, gleis} | null,
 *     suche: 'laeuft' | 'fehler' | 'auswahl' | null} | null   auswahl: darunter stehen Vorschläge
 *   beendet: boolean
 * @returns {{art, ton, klein, gross, text, index, bis, danach: Array<{t, text}>}|null}
 */
export function naechsterSchritt(stand, now = Date.now()) {
  const z = stand.zuege || [];
  if (!z.length) return null;
  const letzter = z[z.length - 1];
  const gleis = (nr, wort = 'Gleis') => (nr ? `${wort} ${nr}` : null);
  const danach = [];
  const spaeter = (ab) => {
    for (let i = ab; i < z.length; i++) {
      danach.push({ t: z[i].ab, text: `${z[i].label} ab ${z[i].von}${z[i].gleisAb ? `, ${gleis(z[i].gleisAb, z[i].gleisWort)}` : ''}` });
      danach.push({ t: z[i].an, text: `${i === z.length - 1 ? 'Ankunft' : 'Aussteigen'} in ${z[i].nach}${z[i].seite ? `, ${z[i].seite}` : ''}` });
    }
  };

  if (stand.beendet || now > letzter.an + 2 * MIN) {
    return { art: 'ziel', ton: 'gut', klein: 'Geschafft', gross: 'Du bist da', text: `Angekommen in ${letzter.nach} um ${uhr(letzter.an)}`,
      index: z.length - 1, bis: null, danach };
  }

  const i = z.findIndex((x) => now < x.an);
  const k = i < 0 ? z.length - 1 : i;
  const zug = z[k];
  const imZug = now >= zug.ab;

  // Ein geplatzter Anschluss geht allem vor, sobald er der nächste ist. Auch
  // nach seiner Abfahrt: in diesem Zug sitzt man ja gerade nicht.
  const p = stand.problem;
  if (p && (p.status === 'cancelled' || p.status === 'missed') && p.index >= k && p.index <= k + 1) {
    const e = p.ersatz;
    const ohne = {
      laeuft: ['Suche Ersatz', 'Einen Moment …'],
      fehler: ['Neu planen', 'Die Alternativen sind gerade nicht abrufbar, der nächste Versuch folgt gleich.'],
      auswahl: ['Neu planen', 'Such dir unten eine Verbindung aus.'],
    }[p.suche] || ['Neu planen', 'Keine spätere Verbindung gefunden. Frag im Zug oder am Bahnhof nach.'];
    return {
      art: 'warnung', ton: 'schlecht',
      klein: p.status === 'cancelled' ? `${z[p.index].label} fällt aus` : `${z[p.index].label} ist weg`,
      gross: e ? `Nimm ${e.label}` : ohne[0],
      text: e ? `Ab ${z[p.index].von} um ${uhr(e.ab)}${e.gleis ? `, Gleis ${e.gleis}` : ''}` : ohne[1],
      index: p.index, bis: e?.ab ?? null, danach,
    };
  }

  if (imZug) {
    const rest = zug.an - now;
    const ende = k === z.length - 1;
    spaeter(k + 1);
    if (rest <= AUSSTEIGEN_MIN * MIN) {
      const wo = [zug.gleisAn && gleis(zug.gleisAn, zug.gleisWort), zug.seite && `Ausstieg ${zug.seite}`].filter(Boolean).join(', ');
      return { art: 'aussteigen', ton: 'jetzt', klein: rest <= 2 * MIN ? 'Jetzt aussteigen' : 'Gleich aussteigen', gross: zug.nach,
        text: [`In ${spanne(rest)}`, wo].filter(Boolean).join(' · '), index: k, bis: zug.an, danach };
    }
    danach.unshift({ t: zug.an, text: `${ende ? 'Ankunft' : 'Aussteigen'} in ${zug.nach}${zug.seite ? `, ${zug.seite}` : ''}` });
    return { art: 'sitzen', ton: 'ruhig', klein: 'Sitzen bleiben', gross: spanne(rest), text: `bis ${zug.nach}, an ${uhr(zug.an)}`,
      index: k, bis: zug.an, danach };
  }

  // Noch nicht im Zug: vor der Reise oder beim Umsteigen.
  const warten = zug.ab - now;
  danach.push({ t: zug.an, text: `${k === z.length - 1 ? 'Ankunft' : 'Aussteigen'} in ${zug.nach}${zug.seite ? `, ${zug.seite}` : ''}` });
  spaeter(k + 1);
  if (k === 0 && stand.fussweg?.min > 0) {
    const los = zug.ab - (stand.fussweg.min + 3) * MIN;
    if (now < los) {
      return { art: 'gehen', ton: 'ruhig', klein: 'Losgehen in', gross: spanne(los - now),
        text: `um ${uhr(los)}, ${stand.fussweg.min} min zu Fuß bis ${zug.von}`, index: 0, bis: los,
        danach: [{ t: zug.ab, text: `${zug.label} ab ${zug.von}` }, ...danach] };
    }
  }
  const neu = zug.gleisAb && zug.gleisAbPlan && zug.gleisAb !== zug.gleisAbPlan;
  const ort = gleis(zug.gleisAb, zug.gleisWort);
  const umstieg = k > 0;
  // Stunden vorher ist das Gleis nicht der nächste Schritt.
  if (!umstieg && warten > 60 * MIN) {
    return { art: 'warten', ton: 'ruhig', klein: 'Deine Reise beginnt in', gross: spanne(warten),
      text: `${zug.label} ab ${zug.von} um ${uhr(zug.ab)}${ort ? `, ${ort}` : ''}`, index: k, bis: zug.ab, danach };
  }
  return {
    art: 'gleis', ton: neu ? 'achtung' : 'jetzt',
    klein: neu ? `Gleis geändert, nicht mehr ${zug.gleisAbPlan}` : umstieg ? 'Jetzt umsteigen' : 'Einsteigen',
    gross: ort ? `Zu ${ort}` : `${zug.label}`,
    text: [ort ? zug.label : `ab ${zug.von}`, umstieg && zug.wegMin ? `etwa ${zug.wegMin} min zu Fuß` : null].filter(Boolean).join(' · '),
    index: k, bis: zug.ab, danach,
  };
}
