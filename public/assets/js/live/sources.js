/**
 * LiveTracker: Echtzeit je Quelle und Land (DB, ÖBB, SBB, MVG, NL, FR, BE, GB) und Zeiten der Halte.
 *
 * Teil von live.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { api } from '../api.js';
import { typeOf } from '../data/trains.js';
import { affectsWindow } from '../mvgTicker.js';
import { MVG_FALLBACK_MIN, minutenSpaet } from './util.js';
import { LiveTracker } from './liveTracker.js';

/** Methoden von LiveTracker (siehe liveTracker.js). */
export const sourcesMethods = {

  /**
   * Störungsmeldungen der MVG, gefiltert auf die benutzten Linien.
   *
   * Nur wenn die Verbindung München überhaupt berührt — sonst wäre es
   * Rauschen aus einer fremden Stadt.
   *
   * UND NUR FÜR NAHVERKEHRSABSCHNITTE. Die MVG fährt S-Bahn, U-Bahn, Tram
   * und Bus, und deren Linien heißen im Tram- und Busnetz schlicht "19",
   * "58", "722". Genau so heißt aber auch die Linienkennung, die HAFAS im
   * Fernverkehr ersatzweise aus der Zugnummer bildet — und so hingen unter
   * einem ICE 722 von München nach Frankfurt drei Meldungen über eine
   * verlegte Bushaltestelle am Kennedyplatz. Ein Fernzug kann keine
   * MVG-Störung haben; nur was auch wirklich S, U, Tram oder Bus ist, wird
   * abgeglichen.
   */
  async loadMvgMessages() {
    // Die MVG nennt ihre Halte ohne Ort ("Odeonsplatz") - eine Verbindung
    // von der MVG liegt aber ohnehin in München.
    const inMunich = String(this.journey.source || '').includes('mvg')
      || (this.journey.legs || []).some((leg) =>
        leg.operator === 'MVG' || (leg.stops || []).some((s) => /münchen|munchen/i.test(s.name || '')));
    if (!inMunich) { this.messages = []; return; }

    // NUR ABSCHNITTE IN MÜNCHEN. "S6" gibt es auch am Bodensee (Radolfzell–
    // Singen); eine Fahrt München → Zürich bekam deshalb die Sperrungen der
    // Münchner S6. Und je Abschnitt merken, wann man drin sitzt: eine
    // Sperrung in der Nacht zum 13.10. betrifft die Fahrt heute nicht.
    const MVG_TYPES = ['S', 'U', 'Tram', 'Bus'];
    const imMvv = (s) => s?.lat != null && s?.lon != null
      ? s.lat >= 47.85 && s.lat <= 48.45 && s.lon >= 11.10 && s.lon <= 12.10
      : /münchen|munchen/i.test(s?.name || '');
    const fenster = new Map();   // Linie -> [von, bis] in ms
    for (const leg of this.journey.legs || []) {
      if (leg.mode !== 'train') continue;
      if (!MVG_TYPES.includes(typeOf(leg).label)) continue;
      const halte = [leg.from, leg.to, ...(leg.stops || [])];
      if (leg.operator !== 'MVG' && !halte.some(imMvv)) continue;
      const von = Date.parse(leg.departureReal || leg.departure || '') - 30 * 60000;
      const bis = Date.parse(leg.arrivalReal || leg.arrival || '') + 30 * 60000;
      for (const v of [leg.line, leg.name, leg.category]) {
        if (v) fenster.set(String(v).trim().toUpperCase(), [von, bis]);
      }
    }
    if (fenster.size === 0) { this.messages = []; return; }

    try {
      const res = await api.disruptions();
      this.messages = (res.disruptions || []).filter((m) => (m.lines || []).some((l) => {
        const f = fenster.get(String(l.label || '').toUpperCase());
        return f && affectsWindow(m, Number.isFinite(f[0]) ? f[0] : Date.now(), Number.isFinite(f[1]) ? f[1] : Date.now());
      })).slice(0, 4);
    } catch {
      this.messages = []; // Beiwerk - Fehler bleiben still.
    }
  },
};

/** Statische Methoden von LiveTracker. */
export const sourcesStatics = {

  /**
   * Die Zugabschnitte einer Verbindung.
   *
   * ALLE, nicht nur die mit `jid`. Die Kennung braucht es, um den Zuglauf
   * bei HAFAS nachzuladen — sie fehlt aber, wenn der Fahrplan von der DB kam
   * (bei Nahverkehrshalten, die die ÖBB nicht kennt, der Regelfall). Vorher
   * war die Verfolgung dort komplett abgeschaltet: kein Knopf, keine Anzeige,
   * obwohl die DB Ist-Zeiten schon in der Suchantwort mitliefert. Jetzt zeigt
   * der Abschnitt, was bekannt ist, und aufgefrischt wird, was sich
   * auffrischen lässt — siehe refresh().
   */
  trackableLegs(journey) {
    return (journey.legs || []).filter((l) => l.mode === 'train');
  },

  /**
   * Woher kommt die Echtzeit für diesen Abschnitt?
   *
   * DREI QUELLEN, in dieser Reihenfolge:
   *   hafas - der Zuglauf über die jid; Fernverkehr, Regionalzug, S-Bahn.
   *   db    - der Zuglauf bei der DB (`dbJourneyId`). Kommt der Fahrplan von
   *           der DB, ist das die einzige Kennung - in München bei U-Bahn,
   *           Tram und Bus der Normalfall.
   *   mvg   - für Abschnitte aus der MVG-Verbindungssuche: die Abfahrtstafel
   *           an Ein- und Ausstieg, siehe Mvg::trip().
   * Vorher kannte die Verfolgung nur die erste. Eine U-Bahn stand deshalb
   * immer mit "keine Echtzeitdaten" da.
   */
  sourceOf(leg) {
    if (leg.jid) return 'hafas';
    if (leg.dbJourneyId) return 'db';
    const mvg = (id) => String(id || '').startsWith('mvg:');
    if (mvg(leg.from?.id) && mvg(leg.to?.id) && leg.line) return 'mvg';
    return null;
  },

  /**
   * Ist-Zeiten der DB in einen Zuglauf von HAFAS einsetzen - außer an
   * Halten in Österreich und der Schweiz, wo ÖBB und SBB selbst messen.
   * Die Verspätung des Laufs ist danach die am nächsten Halt.
   */
  withDbTimes(run, db) {
    const nachId = new Map((db.stops || []).map((s) => [String(s.id), s]));
    const stops = (run.stops || []).map((s) => {
      // Österreich (81…) und die Schweiz (85…) messen selbst; überall sonst
      // rechnet die DB weiter (auch in die Niederlande hinein).
      const d = /^8[15]\d{5}$/.test(String(s.id)) ? null : nachId.get(String(s.id));
      if (!d || (d.arrivalReal == null && d.departureReal == null)) return s;
      return { ...s, arrivalReal: d.arrivalReal ?? s.arrivalReal, departureReal: d.departureReal ?? s.departureReal, delay: d.delay ?? s.delay };
    });
    const jetzt = Date.now();
    let delay = run.delay;
    for (const s of stops) {
      if (typeof s.delay !== 'number') continue;
      delay = s.delay;
      const wann = Date.parse(s.arrivalReal || s.departureReal || s.arrival || s.departure || '');
      if (wann > jetzt) break;
    }
    // DIE MELDUNGEN DER DB DAZU: Sie nennt oft den Grund ("Unbefugte
    // Personen auf der Strecke"), wo HAFAS für denselben Zug nichts hat -
    // ICE 919 stand mit +49 ohne Grund in "Wichtig für deine Reisen".
    const messages = [...(run.messages || [])];
    const text = (m) => (typeof m === 'string' ? m : m?.text) || '';
    const da = new Set(messages.map(text));
    for (const m of db.messages || []) {
      if (text(m) && !da.has(text(m))) { da.add(text(m)); messages.push(m); }
    }
    return { ...run, stops, delay, messages };
  },

  /** Den Zuglauf eines Abschnitts aus seiner Quelle holen. */
  async fetchRun(entry) {
    const leg = entry.leg;
    if (entry.src === 'hafas') {
      const res = await api.trainDetails(entry.jid);
      // DIE DB HAT IN DEUTSCHLAND DAS LETZTE WORT. Die Münchner S-Bahn kennt
      // HAFAS oft nur nach Fahrplan, und manchmal hinkt die ÖBB der DB weit
      // hinterher: NJ 420 stand dort mit +4 in Würzburg, die DB sagte +62
      // (technische Störung). Hat der Abschnitt eine DB-Kennung, gelten an
      // deutschen Halten die Ist-Zeiten der DB.
      if (leg.dbJourneyId) {
        try {
          const db = await api.trainRun({ db: leg.dbJourneyId, num: leg.trainNumber || '' });
          if (db.train?.hasRealtime) {
            if (!res.train?.hasRealtime) {
              // Auch dann zählt in Belgien die SNCB (iRail) vor der DB.
              await LiveTracker.addNeighbours(leg, db);
              return db;
            }
            res.train = LiveTracker.withDbTimes(res.train, db.train);
          }
        } catch { /* dann eben der Stand von HAFAS */ }
      }
      // DER SCHWEIZER TEIL: die Prognose der SBB - über OJP, wenn der Server
      // einen Schlüssel hat, sonst über opendata.ch -, eingesetzt in den
      // Zuglauf von HAFAS. Die Zugnummer findet den Zug auf der Tafel
      // sicherer als Gattung und Minute.
      //
      // Vorher nur, wenn HAFAS gar keine Echtzeit hatte UND Ein- wie
      // Ausstieg in der Schweiz lagen. Ein ECE München-Zürich fiel damit
      // durch - und mit ihm der Zusatzhalt in Wil SG, den er nach einem
      // Personenunfall einlegte: die SBB kannte ihn, HAFAS und die DB nicht.
      const teil = LiveTracker.swissSection(leg, res.train);
      if (teil) {
        try {
          const sbb = await api.trainRun({
            chFrom: teil.from.id, chTo: teil.to.id, cat: leg.category || '',
            num: /^\d{1,6}$/.test(String(leg.trainNumber || '')) ? leg.trainNumber : '',
            dir: leg.direction || '', dep: teil.from.departure, arr: teil.to.arrival,
          });
          if (sbb.train?.hasRealtime) {
            res.train = LiveTracker.withPrognosis(res.train, teil, sbb.train);
          }
        } catch { /* dann eben der Stand von HAFAS */ }
      }
      await LiveTracker.addNeighbours(leg, res);
      return res;
    }
    if (entry.src === 'db') {
      const res = await api.trainRun({ db: leg.dbJourneyId, num: leg.trainNumber || '' });
      await LiveTracker.addNeighbours(leg, res);
      // DIE U6 UND ANDERE OHNE PROGNOSE BEI DER DB: kurz vor der Abfahrt
      // wissen MVV und MVG am Einstieg mehr. Zugeordnet wird über die
      // Koordinaten - der Abschnitt kennt nur DB-Halte.
      if (!res.train?.hasRealtime && LiveTracker.wantsMvgFallback(leg)) {
        try {
          const mvg = await api.trainRun({
            mvgFrom: `@${leg.from.lat},${leg.from.lon}`, mvgTo: `@${leg.to.lat},${leg.to.lon}`,
            line: LiveTracker.mvgLine(leg), dep: leg.departure, arr: leg.arrival,
            fromName: leg.from.name, toName: leg.to.name,
          });
          if (mvg.train?.hasRealtime) res.train = LiveTracker.withMvgRealtime(res.train, leg, mvg.train);
        } catch { /* dann eben der Fahrplan */ }
      }
      return res;
    }

    const res = await api.trainRun({
      mvgFrom: String(leg.from.id).slice(4), mvgTo: String(leg.to.id).slice(4),
      line: leg.line, dep: leg.departure, arr: leg.arrival,
      fromName: leg.from.name, toName: leg.to.name,
    });
    // Die MVV liefert den ganzen Lauf mit Prognose je Halt - der gilt so.
    // Die MVG (Rückfall) meldet nur Ein- und Ausstieg: dann kommen die Halte
    // dazwischen aus der Verbindung, verschoben um die gemeldete Verspätung -
    // so bleiben Halteliste und Zugposition auf der Karte vollständig.
    if ((res.train?.stops || []).length > 2) return res;
    res.train = { ...res.train, stops: LiveTracker.mergeStops(leg.stops || [], res.train) };
    return res;
  },

  /**
   * Echtzeit der Länder ohne eigene HAFAS-Echtzeit: Belgien, Frankreich,
   * Niederlande, Großbritannien. Je Land höchstens eine Anfrage, und nur, wenn
   * der Abschnitt dort mindestens zweimal hält.
   */
  async addNeighbours(leg, res) {
    await LiveTracker.addBelgium(leg, res);
    await LiveTracker.addFrance(leg, res);
    await LiveTracker.addNetherlands(leg, res);
    await LiveTracker.addGreatBritain(leg, res);
  },

  /**
   * DER BRITISCHE TEIL: Ist- und erwartete Zeiten, Gleis am Einstieg und
   * Ausfälle von National Rail (GreatBritainDarwin.php). Gefragt wird mit
   * der Lage von Ein- und Ausstieg und der Planabfahrt; HAFAS-Zugnummern
   * kennt Darwin nicht. Ohne Schlüssel auf dem Server bleibt alles, wie es ist.
   */
  async addGreatBritain(leg, res) {
    const teil = LiveTracker.countrySection(leg, res?.train, LiveTracker.isBritish);
    const pt = (s) => (s?.lat != null && s?.lon != null ? `${s.lat},${s.lon}` : '');
    if (!teil || !pt(teil.to)) return;
    const ab = LiveTracker.britishAnchor(res.train, teil, Date.now());
    if (!ab || !pt(ab)) return;
    try {
      const gb = await api.trainRun({ gbFrom: pt(ab), gbTo: pt(teil.to), dep: ab.departure });
      if (gb.train?.hasRealtime) {
        res.train = LiveTracker.withCountryTimes(res.train, { from: ab, to: teil.to }, gb.train, LiveTracker.isBritish, 'National Rail');
      }
    } catch { /* ohne Schlüssel oder bei Störung: Stand von HAFAS */ }
  },

  /**
   * Wo National Rail gefragt wird: am Einstieg, solange dessen Abfahrt
   * höchstens 100 Minuten zurückliegt. Die Tafel reicht nur zwei Stunden
   * zurück; bei längeren Fahrten nimmt der erste britische Halt danach, der
   * noch im Fenster liegt, den Platz des Einstiegs ein. Er kennt denselben
   * Zug mit den Halten bis zum Ausstieg.
   */
  britishAnchor(run, teil, jetzt) {
    const grenze = jetzt - 100 * 60_000;
    const frisch = (s) => s?.departure && Date.parse(s.departure) >= grenze;
    if (frisch(teil.from)) return teil.from;
    const stops = run?.stops || [];
    const b = stops.indexOf(teil.to);
    for (let i = stops.indexOf(teil.from) + 1; i >= 1 && i < b; i++) {
      const s = stops[i];
      if (LiveTracker.isBritish(s) && !s.cancelled && s.lat != null && frisch(s)) return s;
    }
    return null;
  },

  /** Halt in Großbritannien? HAFAS schreibt das Land dazu, die DB nur die UIC-Nummer (70…). */
  isBritish(s) {
    return s?.country === 'gb' || /^70\d{5}$/.test(String(s?.id || ''));
  },

  /**
   * DER NIEDERLÄNDISCHE TEIL: Ist-Zeiten, Gleise und Ausfälle der NS, dazu
   * die GPS-Position des Zuges (NetherlandsNs.php). Braucht einen Schlüssel
   * auf dem Server; ohne antwortet er mit 400, dann bleibt alles, wie es ist.
   */
  async addNetherlands(leg, res) {
    const teil = LiveTracker.countrySection(leg, res?.train, LiveTracker.isDutch);
    const num = String(leg.trainNumber || '');
    if (!teil || !/^\d{1,6}$/.test(num) || !teil.from.departure) return;
    try {
      const nl = await api.trainRun({ nlNum: num, dep: teil.from.departure });
      if (nl.train?.hasRealtime) {
        res.train = LiveTracker.withCountryTimes(res.train, teil, nl.train, LiveTracker.isDutch, 'NS');
      }
    } catch { /* ohne Schlüssel oder bei Störung: Stand von HAFAS oder der DB */ }
  },

  /** Halt in den Niederlanden? HAFAS und DB nutzen dort beide die UIC-Nummer (84…). */
  isDutch(s) {
    return s?.country === 'nl' || /^84\d{5}$/.test(String(s?.id || ''));
  },

  /**
   * DER FRANZÖSISCHE TEIL: HAFAS kennt französische Züge nur nach Fahrplan.
   * Die Echtzeit der SNCF kommt aus ihrem offenen GTFS-RT-Feed
   * (FranceSncf.php), gefunden über Zugnummer und Planabfahrt am ersten
   * französischen Halt. Ändert `res.train` an Ort und Stelle.
   */
  async addFrance(leg, res) {
    const teil = LiveTracker.frenchSection(leg, res?.train);
    const num = String(leg.trainNumber || '');
    if (!teil || !/^\d{1,6}$/.test(num) || !teil.from.departure) return;
    try {
      const fr = await api.trainRun({ frNum: num, dep: teil.from.departure });
      if (fr.train?.hasRealtime) res.train = LiveTracker.withFrenchTimes(res.train, teil, fr.train);
    } catch { /* dann eben der Stand von HAFAS oder der DB */ }
  },

  /** Halt in Frankreich? HAFAS schreibt das Land dazu, die DB nur die UIC-Nummer (87…). */
  isFrench(s) {
    return s?.country === 'fr' || /^87\d{5}$/.test(String(s?.id || ''));
  },

  frenchSection(leg, run) {
    return LiveTracker.countrySection(leg, run, LiveTracker.isFrench);
  },

  /**
   * Die Ist-Zeiten der SNCF in einen Zuglauf einsetzen. Zugeordnet wird
   * über die UIC-Nummer (Läufe der DB) oder über die Planzeit (HAFAS
   * nummeriert französische Bahnhöfe eigen: Paris Est ist dort 8700011,
   * bei der SNCF 8711300). In Frankreich gelten die Zeiten der SNCF.
   */
  withFrenchTimes(run, teil, fr) {
    return LiveTracker.withCountryTimes(run, teil, fr, LiveTracker.isFrench, 'SNCF (transport.data.gouv.fr)');
  },

  /**
   * Ist-Zeiten einer Landesquelle (SNCF, NS, National Rail) in einen
   * Zuglauf einsetzen, an den Halten, für die `inLand` gilt. Zugeordnet über
   * die Kennung, sonst über die Lage, sonst über die Planzeit. Wo die Quelle etwas weiß, gilt ihr Wert, auch
   * vor dem der DB; Halte im eigenen Abschnitt ohne Meldung werden um die
   * Verspätung verschoben. Eine GPS-Position der Quelle geht mit.
   */
  withCountryTimes(run, teil, quelle, inLand, name) {
    const stops = run?.stops || [];
    const gleich = (a, b) => a && b && Math.abs(Date.parse(a) - Date.parse(b)) <= 60_000;
    // Unter 600 m: derselbe Bahnhof, auch wenn die Quelle ihn anders nennt
    // (National Rail kennt nur CRS-Codes, HAFAS eigene Nummern).
    const nah = (g, s) => s?.lat != null && g?.lat != null
      && Math.hypot((s.lat - g.lat) * 111320, (s.lon - g.lon) * 111320 * Math.cos(s.lat * Math.PI / 180)) < 600;
    const finde = (s) => (quelle.stops || []).find((g) => g.id && String(g.id) === String(s.id))
      ?? (quelle.stops || []).find((g) => nah(g, s))
      ?? (quelle.stops || []).find((g) => gleich(g.departure, s.departure) || gleich(g.arrival, s.arrival));
    const a = stops.indexOf(teil.from);
    const b = stops.indexOf(teil.to);
    const delay = Number.isFinite(quelle.delay) ? quelle.delay : null;
    const shift = (iso) => (iso && delay !== null ? new Date(Date.parse(iso) + delay * 60000).toISOString() : null);
    const neu = stops.map((s, i) => {
      if (!inLand(s)) return s;
      const g = finde(s);
      if (g && (g.arrivalReal || g.departureReal || g.cancelled)) {
        return { ...s,
          arrivalReal: (s.arrival && g.arrivalReal) || s.arrivalReal,
          departureReal: (s.departure && g.departureReal) || s.departureReal,
          delay: Number.isFinite(g.delay) ? g.delay : s.delay,
          platform: g.platform ?? s.platform,
          cancelled: Boolean(s.cancelled || g.cancelled) };
      }
      if (a >= 0 && b > a && i > a && i < b) {
        return { ...s, arrivalReal: s.arrivalReal ?? shift(s.arrival), departureReal: s.departureReal ?? shift(s.departure) };
      }
      return s;
    });
    const jetzt = Date.now();
    let d = run?.delay;
    for (const s of neu) {
      if (typeof s.delay !== 'number') continue;
      d = s.delay;
      const wann = Date.parse(s.arrivalReal || s.departureReal || s.arrival || s.departure || '');
      if (wann > jetzt) break;
    }
    return {
      ...run, stops: neu, hasRealtime: true, delay: d ?? delay,
      cancelled: Boolean(run?.cancelled || quelle.cancelled),
      realtimeSource: run?.hasRealtime && run?.realtimeSource ? `${run.realtimeSource}, ${name}` : name,
      gpsPosition: quelle.gpsPosition ?? run?.gpsPosition,
      // Gründe der Quelle (National Rail) zu den Meldungen, ohne Doppelte.
      messages: [...(run?.messages || []), ...(quelle.messages || []).filter((m) => m?.text
        && !(run?.messages || []).some((x) => (typeof x === 'string' ? x : x?.text) === m.text))],
    };
  },


  /**
   * DER BELGISCHE TEIL: HAFAS kennt belgische Züge nur nach Fahrplan. Die
   * Echtzeit der SNCB kommt über iRail (BelgiumIrail.php) und wird in den
   * Zuglauf eingesetzt, wie bei der Schweiz. Gefragt wird mit der Lage von
   * Ein- und Ausstieg, weil HAFAS und iRail die Bahnhöfe verschieden
   * nummerieren (8800004 und 8814001 sind beide Bruxelles-Midi).
   * Ändert `res.train` an Ort und Stelle; Fehler lassen den Lauf, wie er ist.
   */
  async addBelgium(leg, res) {
    const teil = LiveTracker.belgianSection(leg, res?.train);
    const pt = (s) => (s?.lat != null && s?.lon != null ? `${s.lat},${s.lon}` : '');
    if (!teil || !pt(teil.from) || !pt(teil.to)) return;
    try {
      const be = await api.trainRun({
        beFrom: pt(teil.from), beTo: pt(teil.to),
        num: /^\d{1,6}$/.test(String(leg.trainNumber || '')) ? leg.trainNumber : '',
        dep: teil.from.departure, arr: teil.to.arrival,
      });
      if (be.train?.hasRealtime) res.train = LiveTracker.withBelgianTimes(res.train, teil, be.train);
    } catch { /* dann eben der Stand von HAFAS oder der DB */ }
  },

  /** Halt in Belgien? HAFAS schreibt das Land dazu, die DB nur die UIC-Nummer (88…). */
  isBelgian(s) {
    return s?.country === 'be' || /^88\d{5}$/.test(String(s?.id || ''));
  },

  /** Wie swissSection(), für Belgien. */
  belgianSection(leg, run) {
    return LiveTracker.countrySection(leg, run, LiveTracker.isBelgian);
  },

  /**
   * Die Ist-Zeiten von iRail in einen Zuglauf einsetzen. Zugeordnet wird
   * über die Lage (unter 600 m). Wo iRail Ist-Zeiten hat, gelten die, auch
   * vor denen der DB: die SNCB misst in Belgien selbst. Belgische Halte im
   * eigenen Abschnitt, die iRail nicht nennt (bei der Tafel-Abfrage alle
   * zwischen Ein- und Ausstieg), werden um die Verspätung verschoben.
   */
  withBelgianTimes(run, teil, be) {
    const stops = run?.stops || [];
    const nah = (s, g) => s?.lat != null && g?.lat != null
      && Math.hypot((s.lat - g.lat) * 111320, (s.lon - g.lon) * 111320 * Math.cos(s.lat * Math.PI / 180)) < 600;
    const a = stops.indexOf(teil.from);
    const b = stops.indexOf(teil.to);
    const delay = Number.isFinite(be.delay) ? be.delay : null;
    const shift = (iso) => (iso && delay !== null ? new Date(Date.parse(iso) + delay * 60000).toISOString() : null);
    const neu = stops.map((s, i) => {
      if (!LiveTracker.isBelgian(s)) return s;
      const g = (be.stops || []).find((x) => nah(s, x));
      if (g) {
        return { ...s,
          arrivalReal: (s.arrival && g.arrivalReal) || s.arrivalReal,
          departureReal: (s.departure && g.departureReal) || s.departureReal,
          delay: Number.isFinite(g.delay) ? g.delay : s.delay,
          platform: g.platform ?? s.platform,
          cancelled: Boolean(s.cancelled || g.cancelled) };
      }
      if (a >= 0 && b > a && i > a && i < b) {
        return { ...s, arrivalReal: s.arrivalReal ?? shift(s.arrival), departureReal: s.departureReal ?? shift(s.departure) };
      }
      return s;
    });
    // Die Verspätung des Laufs: die am nächsten Halt, wie in withDbTimes().
    const jetzt = Date.now();
    let d = run?.delay;
    for (const s of neu) {
      if (typeof s.delay !== 'number') continue;
      d = s.delay;
      const wann = Date.parse(s.arrivalReal || s.departureReal || s.arrival || s.departure || '');
      if (wann > jetzt) break;
    }
    return {
      ...run, stops: neu, hasRealtime: true, delay: d ?? delay,
      cancelled: Boolean(run?.cancelled || be.cancelled),
      realtimeSource: run?.hasRealtime && run?.realtimeSource ? `${run.realtimeSource}, iRail (SNCB)` : 'iRail (SNCB)',
    };
  },

  /**
   * Der Teil des eigenen Abschnitts in einem Land (`test` prüft den Halt):
   * vom ersten Halt dort mit Abfahrt bis zum letzten mit Ankunft. null,
   * wenn der Zug dort nicht mindestens zweimal hält.
   */
  countrySection(leg, run, test) {
    const stops = run?.stops || [];
    let [von, bis] = LiveTracker.ownSection(leg, stops);
    if (von < 0) [von, bis] = [0, stops.length - 1];
    let a = -1;
    let b = -1;
    for (let i = von; i <= bis; i++) {
      if (!test(stops[i]) || stops[i].cancelled) continue;
      if (a < 0 && stops[i].departure && i < bis) a = i;
      if (stops[i].arrival && i > von) b = i;
    }
    return a >= 0 && b > a ? { from: stops[a], to: stops[b] } : null;
  },

  /**
   * Der Teil des eigenen Abschnitts, der in der Schweiz liegt: vom ersten
   * Schweizer Halt mit Abfahrt bis zum letzten mit Ankunft. null, wenn der
   * Zug dort nicht mindestens zweimal hält.
   *
   * @returns {?{from: object, to: object}} Halte aus `run.stops`
   */
  swissSection(leg, run) {
    return LiveTracker.countrySection(leg, run, (s) => /^85\d{5}$/.test(String(s?.id || '')));
  },


  /**
   * Lohnt die MVG-Tafel für diesen Abschnitt? Nur im Raum München (wie
   * Mvg::inArea()) und nur kurz vor bis kurz nach der Abfahrt.
   */
  wantsMvgFallback(leg, now = Date.now()) {
    const { lat, lon } = leg.from || {};
    const zu = leg.to || {};
    const imNetz = (a, o) => a >= 47.85 && a <= 48.45 && o >= 11.10 && o <= 12.10;
    if (lat == null || lon == null || zu.lat == null || zu.lon == null) return false;
    if (!imNetz(lat, lon) || !imNetz(zu.lat, zu.lon)) return false;
    const ab = Date.parse(leg.departure || '');
    return Number.isFinite(ab) && ab - now < MVG_FALLBACK_MIN * 60_000 && now - ab < 15 * 60_000
      && LiveTracker.mvgLine(leg) !== '';
  },

  /** Die Linie, wie die MVG sie schreibt: "U6", "182", "S8" - nicht "Bus 182". */
  mvgLine(leg) {
    if (leg.line) return String(leg.line);
    return String(leg.name || '').replace(/^(Bus|STR|Tram)\s+/i, '').trim();
  },

  /**
   * Die Ist-Zeiten der MVG in den Lauf der DB einsetzen. Der Einstieg
   * bekommt die gemeldete Abfahrt, der Ausstieg die gemeldete (oder
   * hochgerechnete) Ankunft, und die Halte dazwischen werden um die
   * Verspätung am Einstieg verschoben - der Rest des Laufs bleibt Fahrplan.
   */
  withMvgRealtime(run, leg, mvg) {
    const stops = (run?.stops || []).map((s) => ({ ...s }));
    const finde = (p) => stops.findIndex((s) => (p?.id && String(s.id) === String(p.id)) || s.name === p?.name);
    const von = finde(leg.from);
    const bis = finde(leg.to);
    // Die MVV liefert inzwischen den GANZEN Lauf, nicht nur Ein- und
    // Ausstieg - die beiden also suchen, nicht den ersten und letzten nehmen.
    // Gefunden über die Lage: die MVV schreibt "Freimann", die DB
    // "Freimann, München".
    const nah = (s, p) => s?.lat != null && p?.lat != null
      && Math.hypot((s.lat - p.lat) * 111320, (s.lon - p.lon) * 111320 * Math.cos(p.lat * Math.PI / 180)) < 250;
    const mStops = mvg.stops || [];
    const mFinde = (p, fallback) => mStops.find((s) => nah(s, p) || s.name === p?.name) ?? fallback;
    const ein = mFinde(leg.from, mStops.length === 2 ? mStops[0] : undefined);
    const aus = mFinde(leg.to, mStops.length === 2 ? mStops[1] : undefined);
    const delay = Number.isFinite(mvg.delay) ? mvg.delay : 0;
    const plus = (iso) => (iso ? new Date(Date.parse(iso) + delay * 60_000).toISOString() : null);
    if (von >= 0 && bis > von) {
      for (let i = von; i <= bis; i++) {
        const s = stops[i];
        s.arrivalReal = s.arrivalReal ?? plus(s.arrival);
        s.departureReal = s.departureReal ?? plus(s.departure);
        s.delay = s.delay ?? delay;
      }
      if (ein?.departureReal) stops[von].departureReal = ein.departureReal;
      if (aus?.arrivalReal) stops[bis].arrivalReal = aus.arrivalReal;
      if (ein?.platform) stops[von].platform = ein.platform;
    }
    return {
      ...run,
      stops,
      hasRealtime: true,
      delay,
      realtimeSource: mvg.source === 'mvv' ? 'MVV' : 'MVG',
      cancelled: Boolean(run?.cancelled || mvg.cancelled),
      messages: [...(run?.messages || []), ...(mvg.messages || [])],
    };
  },

  /**
   * Einen Zuglauf von HAFAS um die Schweizer Prognose ergänzen.
   *
   * Die Prognose gilt für Ein- und Ausstieg; die Halte dazwischen werden
   * um die Verspätung verschoben, der Rest des Laufs bleibt, wie er ist.
   * Kommt sie von OJP, kennt sie jeden Halt dazwischen einzeln (`sbb.stops`,
   * über die UIC-Nummer zugeordnet) - dann gelten deren Zeiten.
   */
  withPrognosis(run, leg, sbb) {
    const stops = run?.stops || [];
    const idx = (place) => stops.findIndex((s) => String(s.id) === String(place?.id));
    const a = idx(leg.from);
    const b = idx(leg.to);
    const delay = Number.isFinite(sbb.delay) ? sbb.delay : null;
    const shift = (iso) => (iso && delay !== null ? new Date(Date.parse(iso) + delay * 60000).toISOString() : null);
    const genau = new Map((sbb.stops || []).filter((s) => s.id).map((s) => [String(s.id), s]));
    // Was HAFAS schon an Ist-Zeit hat, bleibt, wo die SBB nichts Genaueres
    // weiß - verschoben wird nur, was sonst leer bliebe.
    const neu = stops.map((s, i) => {
      const g = genau.get(String(s.id));
      if (i === a) {
        return { ...s, departureReal: sbb.departureReal ?? s.departureReal ?? shift(s.departure),
          platform: sbb.platformFrom ?? s.platform };
      }
      if (i === b) {
        return { ...s, arrivalReal: sbb.arrivalReal ?? g?.arrivalReal ?? s.arrivalReal ?? shift(s.arrival),
          platform: sbb.platformTo ?? s.platform };
      }
      if (a >= 0 && b > a && i > a && i < b) {
        return g
          ? { ...s, departureReal: g.departureReal ?? s.departureReal ?? shift(s.departure),
            arrivalReal: g.arrivalReal ?? s.arrivalReal ?? shift(s.arrival),
            platform: g.platform ?? s.platform, cancelled: g.cancelled || s.cancelled }
          : { ...s, departureReal: s.departureReal ?? shift(s.departure), arrivalReal: s.arrivalReal ?? shift(s.arrival) };
      }
      return s;
    });
    // HALTE, DIE NUR DIE SBB KENNT: außerplanmäßige Halte stehen in keinem
    // Fahrplan, also auch nicht im Zuglauf von HAFAS. Sie kommen nach der
    // Zeit an ihre Stelle zwischen Ein- und Ausstieg des Schweizer Teils.
    let messages = run?.messages;
    if (a >= 0 && b > a) {
      const bekannt = new Set(stops.map((s) => String(s.id || '')));
      const zeitVon = (s) => Date.parse(s.arrival || s.departure || s.arrivalReal || s.departureReal || '');
      for (const g of sbb.stops || []) {
        if (!g.id || bekannt.has(String(g.id))) continue;
        const t = zeitVon(g);
        if (!Number.isFinite(t)) continue;
        const ende = neu.findIndex((s) => String(s.id) === String(leg.to?.id));
        let pos = neu.findIndex((s, i) => i > a && i <= ende && zeitVon(s) > t);
        if (pos < 0) pos = ende;
        if (pos <= a) continue;
        neu.splice(pos, 0, {
          id: String(g.id), name: g.name, country: 'ch', lat: null, lon: null,
          arrival: g.arrival ?? null, arrivalReal: g.arrivalReal ?? null,
          departure: g.departure ?? null, departureReal: g.departureReal ?? null,
          platform: g.platform ?? null, cancelled: Boolean(g.cancelled), extra: true,
        });
        bekannt.add(String(g.id));
        // Meldungen tragen Haltindizes - die dahinter rücken eins weiter.
        messages = (messages || []).map((m) => (typeof m === 'object' && m ? {
          ...m,
          from: Number.isInteger(m.from) && m.from >= pos ? m.from + 1 : m.from,
          to: Number.isInteger(m.to) && m.to >= pos ? m.to + 1 : m.to,
        } : m));
      }
    }

    return {
      ...run, stops: neu, messages, hasRealtime: true, delay: delay ?? run?.delay,
      cancelled: Boolean(run?.cancelled || sbb.cancelled),
      realtimeSource: sbb.source === 'ojp' ? 'OJP (SBB)' : 'opendata.ch',
    };
  },

  /**
   * Halte einer MVG-Verbindung mit den Ist-Zeiten von Ein- und Ausstieg.
   *
   * @param {object[]} stops  Halte aus der Suche
   * @param {object} run      Antwort von Mvg::trip()
   */
  mergeStops(stops, run) {
    const [ein, aus] = run?.stops || [];
    const delay = Number.isFinite(run?.delay) ? run.delay : null;
    const shift = (iso) => (iso && delay !== null
      ? new Date(Date.parse(iso) + delay * 60000).toISOString() : null);
    const last = stops.length - 1;
    return stops.map((s, i) => {
      if (i === 0 && ein) {
        return { ...s, departureReal: ein.departureReal ?? null, platform: ein.platform ?? s.platform, cancelled: ein.cancelled };
      }
      if (i === last && aus) {
        return { ...s, arrivalReal: aus.arrivalReal ?? null, platform: aus.platform ?? s.platform, cancelled: aus.cancelled };
      }
      return run?.hasRealtime
        ? { ...s, departureReal: shift(s.departure), arrivalReal: shift(s.arrival) }
        : s;
    });
  },

  /**
   * Verspätung eines Abschnitts nach dem nachgeladenen Zuglauf.
   *
   * NICHT delayOf(): das bevorzugt die Ist-Zeiten, die die Suche
   * mitgebracht hat, und die sind nach einer halben Stunde Fahrt veraltet.
   * Für eine Benachrichtigung zählt der frischeste Stand - also der Halt im
   * Zuglauf, Ankunft am Ausstieg vor Abfahrt am Einstieg.
   */
  liveDelay(entry) {
    const stops = entry.data?.stops || [];
    const find = (place) => stops.find((s) => String(s.id || '') === String(place?.id || ' '))
      || stops.find((s) => s.name === place?.name);
    const aus = find(entry.leg.to);
    const ein = find(entry.leg.from);
    for (const [plan, real] of [[aus?.arrival, aus?.arrivalReal], [ein?.departure, ein?.departureReal]]) {
      const p = Date.parse(plan || '');
      const r = Date.parse(real || '');
      if (Number.isFinite(p) && Number.isFinite(r)) return minutenSpaet(p, r);
    }
    return entry.data ? (entry.data.delay ?? 0) : LiveTracker.delayOf(entry);
  },

  // -------------------------------------------------------------------
  // Anschlusswache
  // -------------------------------------------------------------------

  /**
   * Ist-Zeit eines Halts innerhalb eines geladenen Zuglaufs.
   *
   * @param {object} data   Antwort von traindetails
   * @param {object} place  leg.from oder leg.to
   * @param {'arrival'|'departure'} kind
   */
  stopTime(data, place, kind) {
    const stops = data?.stops || [];
    const hit = stops.find((s) => String(s.id || '') === String(place?.id || ' '))
      || stops.find((s) => s.name === place?.name);
    if (!hit) return null;

    const real = kind === 'arrival' ? hit.arrivalReal : hit.departureReal;
    const plan = kind === 'arrival' ? hit.arrival : hit.departure;
    const t = Date.parse(real || plan || '');
    return Number.isFinite(t) ? { at: t, live: Boolean(real), platform: hit.platform } : null;
  },

  /**
   * Wann ist der Zug dieses Abschnitts da bzw. weg?
   *
   * Erst aus dem nachgeladenen Zuglauf - der ist frischer und kennt auch
   * Gleiswechsel. Fehlt er (kein `jid`, oder die Abfrage lief ins Leere),
   * zählen die Zeiten am Abschnitt selbst: bei DB-Fahrplänen stehen dort
   * Ist-Zeiten, und genau die entscheiden über einen Anschluss.
   *
   * @param {object} entry  Eintrag aus this.legs
   * @param {'arrival'|'departure'} kind
   */
  legTime(entry, kind) {
    const place = kind === 'arrival' ? entry.leg.to : entry.leg.from;

    const ausLauf = LiveTracker.stopTime(entry.data, place, kind);
    if (ausLauf) return ausLauf;

    const real = kind === 'arrival' ? entry.leg.arrivalReal : entry.leg.departureReal;
    const plan = kind === 'arrival' ? entry.leg.arrival : entry.leg.departure;
    const t = Date.parse(real || plan || '');
    return Number.isFinite(t)
      ? { at: t, live: Boolean(real), platform: place?.platform }
      : null;
  },

  /** Fällt dieser Abschnitt aus — als Zug oder nur an unserem Halt? */
  isCancelled(entry) {
    if (entry.leg.cancelled || entry.data?.cancelled) return true;

    const stops = entry.data?.stops || [];
    const ein = stops.find((s) => String(s.id || '') === String(entry.leg.from?.id || ' '))
      || stops.find((s) => s.name === entry.leg.from?.name);
    return Boolean(ein?.cancelled);
  },

  /**
   * Verspätung eines Abschnitts in Minuten.
   *
   * Bevorzugt die Ist-Zeiten des Abschnitts selbst (die kommen von der DB
   * und sind die genaueren), sonst die Meldung aus dem Zuglauf.
   */
  delayOf(entry) {
    const pairs = [
      [entry.leg.arrival, entry.leg.arrivalReal],
      [entry.leg.departure, entry.leg.departureReal],
    ];
    for (const [plan, real] of pairs) {
      const p = Date.parse(plan || '');
      const r = Date.parse(real || '');
      if (Number.isFinite(p) && Number.isFinite(r)) return minutenSpaet(p, r);
    }
    return Number.isFinite(entry.data?.delay) ? entry.data.delay : 0;
  },

  /**
   * Halte des Zuglaufs, beschränkt auf den Teil, den man tatsächlich mitfährt.
   *
   * traindetails liefert den kompletten Lauf — bei einem ICE von Hamburg nach
   * Basel wären das Dutzende Halte, von denen die meisten nichts mit der
   * eigenen Reise zu tun haben.
   */
  /**
   * Welchen Teil des Zuglaufs fährt man selbst?
   *
   * Ein ICE von Graz nach Münster hat vierunddreißig Halte; wer in München
   * einsteigt und in Mannheim aussteigt, fährt sieben davon. Die Grenzen
   * braucht nicht nur die Halteliste, sondern auch die Meldungsauswahl —
   * deshalb steht das hier für sich.
   *
   * @returns {[number, number]} Indizes in `all`, oder [-1, -1]
   */
  ownSection(leg, all) {
    const idOf = (s) => String(s.id || '');
    let from = leg.from?.id ? all.findIndex((s) => idOf(s) === String(leg.from.id)) : -1;
    let to = leg.to?.id ? all.findIndex((s) => idOf(s) === String(leg.to.id)) : -1;
    // Ohne ID-Treffer über den Namen versuchen.
    if (from < 0) from = all.findIndex((s) => s.name === leg.from?.name);
    if (to < 0) to = all.findIndex((s) => s.name === leg.to?.name);
    return from >= 0 && to > from ? [from, to] : [-1, -1];
  },
};
