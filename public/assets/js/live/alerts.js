/**
 * Was ist an einer Reise gerade wichtig? Geteilt von "Wichtig für deine
 * Reisen" (tripsView.js) und dem Hinweisblock oben in der Live-Verfolgung
 * (v2.0, liveTracker.js).
 */
import { LiveTracker } from './liveTracker.js';
import { GRUND_RE } from './util.js';
import { trainLabel } from '../map.js';
import { gleisWort } from '../render/platform.js';

/**
 * Was ist an einer gemerkten Reise gerade wichtig? Aus den nachgeladenen
 * Zugläufen: Ausfall, Umstieg geplatzt oder knapp, Gleiswechsel am Einstieg,
 * Verspätung ab 5 min, Störungsmeldungen auf dem eigenen Abschnitt
 * ("Unbefugte Personen auf der Strecke"). Schwerstes zuerst.
 *
 * @returns {{level:number, text:string}[]}
 */
export function tripAlerts(journey, runs) {
  const legs = LiveTracker.trackableLegs(journey);
  const out = [];
  const jetzt = Date.now();
  legs.forEach((leg, i) => {
    const run = runs?.[i];
    if (!run) return;
    const an = Date.parse(leg.arrivalReal || leg.arrival || '');
    if (Number.isFinite(an) && an < jetzt) return; // liegt hinter einem
    const label = trainLabel(leg);
    const entry = { leg, data: run };

    // Meldungen nur, wenn sie den eigenen Abschnitt betreffen - wie in der
    // Live-Verfolgung (renderLeg in live.js).
    const [von, bis] = LiveTracker.ownSection(leg, run.stops || []);
    const meldungen = [];
    for (const m of run.messages || []) {
      const text = typeof m === 'string' ? m : m?.text;
      if (!text) continue;
      if (von >= 0 && typeof m === 'object' && Number.isInteger(m.from) && Number.isInteger(m.to)
        && (Math.max(m.from, m.to) < von || Math.min(m.from, m.to) > bis)) continue;
      meldungen.push(text);
    }
    // Der Grund steht direkt bei Ausfall oder Verspätung, statt als eigene
    // Zeile weiter unten - dieselbe Auswahl wie recordRunDelay() in api/index.php.
    const grund = meldungen.find((t) => GRUND_RE.test(t) && !/fällt aus/i.test(t)) || null;
    const mitGrund = (t) => (grund ? `${t} – ${grund}` : t);

    if (LiveTracker.isCancelled(entry)) {
      out.push({ level: 3, text: mitGrund(`${label} fällt aus (ab ${leg.from?.name || '?'})`) });
      return;
    }
    const delay = run.hasRealtime ? LiveTracker.liveDelay(entry) : null;
    const grundGenannt = delay >= 5 && grund;
    if (delay >= 5) out.push({ level: 2, text: mitGrund(`${label}: +${delay} min`) });
    // Gleiswechsel an Ein- und Ausstieg - der am Ausstieg zählt für den Umstieg.
    for (const g of LiveTracker.platformChanges(entry)) {
      out.push({ level: 2, text: g.where === 'ab'
        ? `${label} in ${g.name}: ${gleisWort(leg, true)} ${g.now} statt ${g.planned}`
        : `${label} kommt in ${g.name} ${gleisWort(leg) === 'Steig' ? 'an' : 'auf'} ${gleisWort(leg, true)} ${g.now} an statt ${g.planned}` });
    }

    for (const text of meldungen) {
      if (grundGenannt && text === grund) continue;
      out.push({ level: 1, text: `${label}: ${text}` });
    }

    // Umstieg auf den nächsten Zug noch zu schaffen?
    const naechster = legs[i + 1];
    const runN = runs?.[i + 1];
    if (naechster && runN) {
      const a = LiveTracker.stopTime(run, leg.to, 'arrival');
      const d = LiveTracker.stopTime(runN, naechster.from, 'departure');
      if (a && d && (a.live || d.live)) {
        const luecke = Math.round((d.at - a.at) / 60000);
        if (luecke < 2) {
          out.push({ level: 3, text: luecke < 0
            ? `Anschluss ${trainLabel(naechster)} in ${naechster.from?.name} ist weg`
            : `Umstieg in ${naechster.from?.name} wird knapp (${luecke} min)` });
        }
      }
    }
  });
  const gesehen = new Set();
  return out.filter((h) => !gesehen.has(h.text) && gesehen.add(h.text))
    .sort((a, b) => b.level - a.level);
}
