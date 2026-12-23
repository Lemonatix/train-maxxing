/**
 * LiveTracker: Fahrgastrechte, Anschlussrisiko und Alternativen.
 *
 * Teil von live.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { api } from '../api.js';
import { trainLabel, nextOnLine, lineKey } from '../map.js';
import { spliceJourney, bridgeOption, mergeAlternatives } from '../scoring.js';
import { typeOf } from '../data/trains.js';
import { OPTIONS_VISIBLE, RIGHTS, RIGHTS_LINKS, SAFE_TRANSFER_MIN, bleibtOffen, el, fmtTime } from './util.js';
import { LiveTracker } from './liveTracker.js';

/** Methoden von LiveTracker (siehe liveTracker.js). */
export const optionsMethods = {

  /**
   * Was gilt gerade an Fahrgastrechten?
   *
   * @returns {?{delay:number, share:number, trainChoice:boolean, national:boolean}}
   */
  rights() {
    const delay = this.destinationDelay();
    const ausfall = this.risk?.status === 'cancelled';
    if ((delay == null || delay < 20) && !ausfall) return null;
    const laender = this.journey?.countries || [];
    const national = laender.length > 0 && laender.every((c) => c === 'de');
    const share = RIGHTS.find((r) => (delay ?? 0) >= r.min)?.share ?? 0;
    // Aufgehoben ist die Zugbindung bei der DB ab 20 min (national) bzw.
    // 60 min (international) erwarteter Verspätung - oder bei Ausfall.
    const trainChoice = laender.includes('de')
      && (ausfall || (delay ?? 0) >= (national ? 20 : 60));
    if (!share && !trainChoice) return null;
    return { delay: delay ?? 0, share, trainChoice, national };
  },

  /** Der Kasten zu den Fahrgastrechten, oder null. */
  renderRights() {
    const r = this.rights();
    if (!r) return null;
    const box = el('section', 'live__rights');
    box.append(el('strong', null, 'Fahrgastrechte'));

    if (r.trainChoice) {
      box.append(el('p', 'live__rights-text',
        'Die Zugbindung ist aufgehoben: mit Sparpreis oder Super Sparpreis darfst du '
        + 'einen anderen Zug zum selben Ziel nehmen'
        + (r.national ? ' (DB, ab 20 Minuten erwarteter Verspätung).' : ' (DB, international ab 60 Minuten).')));
    }
    const c = r.trainChoice ? this.choice : null;
    if (c?.loading) {
      box.append(el('p', 'live__risk-note', 'Suche frühere Wege …'));
    } else if (c?.options?.length) {
      box.append(el('p', 'live__risk-note', 'Früher ans Ziel:'));
      box.append(this.renderChoice());
    }
    if (r.share) {
      box.append(el('p', 'live__rights-text',
        `Voraussichtlich ${r.delay} Minuten später am Ziel — dir stehen ${r.share} % des Fahrpreises zu `
        + '(ab 60 Minuten 25 %, ab 120 Minuten 50 %). Kleinstbeträge unter 4 € bzw. 5 CHF zahlen DB und SBB nicht aus.'));
    }

    const links = (this.journey?.countries || [])
      .map((c) => RIGHTS_LINKS[c]).filter(Boolean);
    if (links.length > 0) {
      const p = el('p', 'live__rights-links');
      p.append(document.createTextNode('Beantragen: '));
      links.forEach(([name, href], i) => {
        if (i > 0) p.append(document.createTextNode(' · '));
        const a = el('a', null, name);
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        p.append(a);
      });
      box.append(p);
    }
    return box;
  },

  /** Die früheren Wege als Vorschläge - hier und im Begleiter. */
  renderChoice() {
    const list = el('div', 'live__options');
    for (const { opt, anchor } of this.choice?.options || []) {
      const wo = anchor.stop
        ? `in ${anchor.station.name} aussteigen`
        : anchor.cut > 0 && anchor.stay ? `umsteigen in ${anchor.station.name}` : `ab ${anchor.station.name}`;
      list.append(this.renderOption(opt, () => this.switchToChoice(opt, anchor), wo));
    }
    return list;
  },

  /** Überschrift zur Gefahr - im Panel und in der Benachrichtigung dieselbe. */
  riskTitle(r) {
    const takt = r.status !== 'cancelled' && this.taktFor === r.key && this.taktNext;
    if (takt) return r.status === 'missed' ? 'Umstieg verpasst' : 'Umstieg wird knapp';
    return { cancelled: 'Zug fällt aus', missed: 'Anschluss weg' }[r.status] || 'Anschluss wird knapp';
  },

  /** Fährt der Anschluss im Takt (S, U, Tram, Bus)? Siehe `frequent` in trains.js. */
  isTakt(r) {
    const leg = this.legs[r?.legIndex]?.leg;
    return Boolean(leg && typeOf(leg).frequent && lineKey(leg) !== '');
  },

  /** Der Satz zur Gefahr - im Panel und in der Benachrichtigung derselbe. */
  riskText(r) {
    const n = r.status !== 'cancelled' && this.taktFor === r.key ? this.taktNext : null;
    if (n) {
      const um = fmtTime(n.real || n.planned);
      return r.status === 'missed'
        ? `${r.train} in ${r.station?.name} fährt ${Math.abs(r.gap)} min vor deiner Ankunft — die nächste um ${um}.`
        : `Nur ${r.gap} min für den Umstieg auf ${r.train} in ${r.station?.name} — sonst die nächste um ${um}.`;
    }
    return {
      cancelled: `${r.train} ab ${r.station?.name} fällt aus.`,
      missed: `${r.train} in ${r.station?.name} ist ${Math.abs(r.gap)} min vor deiner Ankunft weg.`,
    }[r.status] || `Nur ${r.gap} min für den Umstieg auf ${r.train} in ${r.station?.name}.`;
  },

  /**
   * Was ist gerade das größte Problem?
   *
   * EIN AUSFALL SCHLÄGT JEDEN KNAPPEN UMSTIEG. Vorher wurde ausschließlich
   * gerechnet, ob die Lücke zwischen Ankunft und Abfahrt noch reicht — bei
   * einem Zug, der gar nicht fährt, ist diese Lücke aber völlig in Ordnung,
   * und die Verfolgung meldete seelenruhig „alles gut". Genau das ist im
   * Betrieb passiert: der Zug fiel aus, die Information kam nicht an, und
   * Alternativen wurden nie geladen.
   */
  assessRisk() {
    return this.findCancellation() ?? this.assessTransfers();
  },

  /**
   * Fällt einer der noch bevorstehenden Züge aus?
   *
   * Drei Stellen sagen es, und keine ist verlässlich genug allein: der
   * Abschnitt aus der Suche (`leg.cancelled`, die DB setzt ihn), der
   * nachgeladene Zuglauf (`data.cancelled`), und der Einstiegshalt im
   * Zuglauf — ein Zug kann fahren und trotzdem den eigenen Bahnhof
   * auslassen. Das Letzte ist der Fall, den man am ehesten übersieht.
   */
  findCancellation() {
    const now = Date.now();

    for (let i = 0; i < this.legs.length; i++) {
      const entry = this.legs[i];

      // Was hinter einem liegt, ist kein Problem mehr.
      const an = Date.parse(entry.leg.arrivalReal || entry.leg.arrival || '');
      if (Number.isFinite(an) && an < now) continue;

      if (!LiveTracker.isCancelled(entry)) continue;

      // Ab wo geht es weiter? Vom Einstiegsbahnhof dieses Zuges — dort
      // steht man, wenn er nicht kommt.
      const vorher = i > 0 ? LiveTracker.legTime(this.legs[i - 1], 'arrival') : null;
      const planAb = Date.parse(entry.leg.departure || '');
      const ab = vorher?.at ?? (Number.isFinite(planAb) ? planAb : now);

      return {
        legIndex: i,
        station: entry.leg.from,
        gap: 0,
        status: 'cancelled',
        arrivalAt: Math.max(ab, now - 60_000),
        train: trainLabel(entry.leg),
        key: ['cncl', entry.leg.from?.id, entry.leg.trainNumber].join('|'),
      };
    }
    return null;
  },

  /**
   * Den kritischsten Umstieg der Verbindung bestimmen.
   *
   * Gerechnet wird mit den Ist-Zeiten: der Zubringer kommt um X an, der
   * Anschluss fährt um Y ab. Ist Y vor X, ist der Anschluss weg — auch wenn
   * im Fahrplan zwanzig Minuten standen.
   */
  assessTransfers() {
    let worst = null;

    for (let i = 0; i < this.legs.length - 1; i++) {
      const inc = this.legs[i];
      const out = this.legs[i + 1];

      const arr = LiveTracker.legTime(inc, 'arrival');
      const dep = LiveTracker.legTime(out, 'departure');
      if (!arr || !dep) continue;

      const gap = Math.round((dep.at - arr.at) / 60000);
      const status = gap < 0 ? 'missed' : gap < SAFE_TRANSFER_MIN ? 'risky' : 'ok';
      // Nur echte Echtzeitdaten rechtfertigen einen Alarm. Ein knapper
      // Fahrplanumstieg ist bereits an der Verbindungskarte vermerkt.
      if (status === 'ok' || (!arr.live && !dep.live)) continue;

      if (worst === null || gap < worst.gap) {
        worst = {
          legIndex: i + 1,               // der Anschlusszug
          station: out.leg.from,
          gap,
          status,
          arrivalAt: arr.at,
          train: trainLabel(out.leg),
          // Kennung, damit Alternativen nicht bei jedem Auffrischen neu geholt werden.
          key: [out.leg.from?.id, out.leg.trainNumber, Math.round(arr.at / 60000)].join('|'),
        };
      }
    }

    return worst;
  },

  /**
   * Die nächste Fahrt derselben Linie nach der tatsächlichen Ankunft.
   *
   * TAKTVERKEHR FÄNGT AUF. Wer den Bus 181 verpasst, nimmt den nächsten 181
   * sieben Minuten später - und braucht keine neue Route über die halbe
   * Stadt. Früher stand hier "Anschluss weg" und "Keine spätere Verbindung
   * gefunden". Gefragt wird die Abfahrtstafel, wie bei der Trefferliste
   * (loadNextOnLine in app.js); gezählt wird ab der Ankunft, nicht ab der
   * geplanten Abfahrt.
   *
   * @returns {Promise<boolean>} true, wenn eine nächste Fahrt feststeht
   */
  async loadTakt() {
    const r = this.risk;
    if (!r || r.status === 'cancelled' || !this.isTakt(r)) return false;
    if (this.taktFor === r.key) return this.taktNext !== null;

    const leg = this.legs[r.legIndex].leg;
    const ab = new Date(r.arrivalAt);
    const p = (n) => String(n).padStart(2, '0');
    let treffer = null;
    try {
      const res = await api.departures({
        station: leg.from.id,
        lat: leg.from.lat, lon: leg.from.lon,
        date: `${ab.getFullYear()}-${p(ab.getMonth() + 1)}-${p(ab.getDate())}`,
        time: `${p(ab.getHours())}:${p(ab.getMinutes())}`,
        type: 'dep',
        duration: 60,
      });
      treffer = nextOnLine({ ...leg, departure: ab.toISOString() }, res.departures || []);
    } catch { /* dann eben die ganze Verbindungssuche */ }
    // Zwischenzeitlich kann sich das Risiko geändert haben.
    // Dann gleich für das neue fragen - sonst blieb "wird geprüft" stehen.
    if (this.risk?.key !== r.key) return this.loadTakt();
    this.taktFor = r.key;
    this.taktNext = treffer;
    return treffer !== null;
  },

  /** Die Alternativen, die noch nicht abgefahren sind. */
  openOptions(now = Date.now()) {
    return (this.options || []).filter((o) => !(Date.parse(o.departureReal || o.departure || '') < now - 60_000));
  },

  /** Alternativen ab dem gefährdeten Umsteigebahnhof holen. */
  async loadOptions() {
    if (!this.risk) { this.options = []; this.optionsFor = null; return; }
    if (this.optionsLoading) return;
    // Sind alle Vorschläge abgefahren, braucht es neue.
    if (this.optionsFor === this.risk.key && (!this.options.length || this.openOptions().length)) return;

    // Fängt der Takt auf, braucht es keine neue Route.
    if (await this.loadTakt()) {
      this.options = [];
      this.optionsFor = this.risk?.key ?? null;
      return;
    }
    if (!this.risk) return;

    const trains = LiveTracker.trackableLegs(this.journey);
    const dest = trains[trains.length - 1]?.to?.id;
    const from = this.risk.station?.id;
    if (!dest || !from) return;

    // Ab der tatsächlichen Ankunft suchen, plus eine Minute zum Aussteigen.
    const at = new Date(Math.max(this.risk.arrivalAt + 60_000, Date.now()));
    const p = (n) => String(n).padStart(2, '0');
    const ctx = this.context();

    const date = `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
    const time = `${p(at.getHours())}:${p(at.getMinutes())}`;
    const bedroht = this.legs[this.risk.legIndex]?.leg;

    // Zu diesem Risiko gehört die Antwort, auch wenn es sich inzwischen ändert.
    const { key } = this.risk;
    let fehler = false;
    this.optionsLoading = true;
    try {
      const neu = api.nextConnection({
        from,
        to: dest,
        date,
        time,
        travelClass: ctx.travelClass,
        discounts: ctx.discounts,
        products: ctx.products,
        // Den Zug, den man gerade verpasst, nicht noch einmal anbieten.
        exclude: bedroht?.trainNumber || '',
        limit: 3,
      }).then((res) => res.connections || []).catch(() => { fehler = true; return []; });

      // Fällt der Zug AUS, zusätzlich die Brücke über die MVG: in München
      // kennt nur sie die U-Bahn, und genau die ist bei einer gesperrten
      // Stammstrecke der Weg. Bei einem bloss verpassten Anschluss fährt der
      // Zug ja noch — dort reicht der nächste.
      const bruecke = this.risk.status === 'cancelled'
        && bedroht?.from?.lat != null && bedroht?.to?.lat != null
        ? api.localRoute({
            fromLat: bedroht.from.lat, fromLon: bedroht.from.lon,
            toLat: bedroht.to.lat, toLon: bedroht.to.lon,
            date, time,
          })
            .then((res) => {
              const cut = (this.journey.legs || []).indexOf(bedroht);
              return (res.connections || [])
                .map((b) => bridgeOption(this.journey, cut, b))
                .filter(Boolean);
            })
            .catch(() => [])
        : Promise.resolve([]);

      const [b, n] = await Promise.all([bruecke, neu]);
      // Höchstens zwei Brücken — siehe loadReplacements() in app.js.
      this.options = mergeAlternatives([...b.slice(0, 2), ...n], 4);
      // Kam nichts, weil das Netz weg war, fragt das nächste Auffrischen neu.
      // Vorher blieb es für den Rest der Fahrt bei "keine gefunden".
      this.optionsFailed = fehler && this.options.length === 0;
      this.optionsFor = this.optionsFailed ? null : key;
    } catch {
      this.options = [];
      this.optionsFailed = true;
    } finally {
      this.optionsLoading = false;
    }
  },

  /**
   * Auf eine Alternative umschalten.
   *
   * Die bereits gefahrenen Abschnitte bleiben stehen — man sitzt ja im Zug.
   * Ab dem geplatzten Umstieg wird die Verbindung durch die gewählte ersetzt,
   * und die Verfolgung läuft mit der neuen Route weiter.
   */
  switchTo(option) {
    if (!this.journey || !this.risk) return;

    const missed = this.legs[this.risk.legIndex]?.leg;
    const cut = (this.journey.legs || []).indexOf(missed);
    if (cut < 0) return;

    const merged = spliceJourney(this.journey, cut, option);
    const wasGps = this.gps;
    this.start(merged);
    if (wasGps) this.startGps();
  },

  // -------------------------------------------------------------------
  // Zugbindung aufgehoben: früher ans Ziel
  // -------------------------------------------------------------------

  /**
   * Wo kann man gerade auf einen anderen Zug wechseln?
   *
   * Noch nicht eingestiegen: am Einstieg, ab jetzt. Im Zug: am nächsten
   * Halt, der noch kommt - von dort findet die Suche auch die Wege, bei
   * denen man früher aussteigt, statt am Umsteigebahnhof eine Dreiviertel-
   * stunde zu warten. Bleibt bis zum Ausstieg kein Halt, dann der Ausstieg.
   *
   * SITZEN BLEIBEN ZUERST: Im Zug gibt es immer zwei Anker - das Ende des
   * laufenden Zuges (man bleibt sitzen und steigt dort anders um) und den
   * nächsten Halt (man steigt früher aus). Vorher gab es nur den zweiten,
   * und so stand "umsteigen in Böblingen: RE14a" da, obwohl der pünktliche
   * IC in Stuttgart genauso den ICE 1095 erreicht hätte.
   *
   * @returns {{station:object, at:number, cut:number, stop:?object, entry:object, stay:boolean}[]}
   *   cut: Index in journey.legs, ab dem ersetzt wird; stop: Zwischenhalt,
   *   an dem der laufende Abschnitt endet (null = ganzer Abschnitt bleibt
   *   bzw. fällt weg); stay: man bleibt im laufenden Zug
   */
  choiceAnchors() {
    const now = Date.now();
    const legs = this.journey?.legs || [];
    for (const entry of this.legs) {
      const an = LiveTracker.legTime(entry, 'arrival');
      if (!an || an.at <= now) continue;
      const cut = legs.indexOf(entry.leg);
      if (cut < 0) return [];
      const ab = LiveTracker.legTime(entry, 'departure');
      if (!ab || ab.at > now) {
        return [{ station: entry.leg.from, at: now, cut, stop: null, entry, stay: true }];
      }
      const ende = { station: entry.leg.to, at: an.at + 60_000, cut: cut + 1, stop: null, entry, stay: true };
      const alle = entry.data?.stops || [];
      const [von, bis] = LiveTracker.ownSection(entry.leg, alle);
      if (von >= 0) {
        for (let k = von + 1; k < bis; k++) {
          const h = alle[k];
          if (h.cancelled || !h.id) continue;
          const t = Date.parse(h.departureReal || h.departure || '');
          if (Number.isFinite(t) && t > now + 2 * 60_000) {
            return [ende, { station: { id: h.id, name: h.name, lat: h.lat, lon: h.lon }, at: t, cut, stop: h, entry, stay: false }];
          }
        }
      }
      return [ende];
    }
    return [];
  },

  /** Wann ist man nach heutigem Stand am Ziel? Infinity, wenn so gar nicht. */
  expectedArrival() {
    const r = this.risk;
    if (r && (r.status === 'missed' || r.status === 'cancelled')) {
      const opts = this.optionsFor === r.key ? (this.options || []) : [];
      const t = opts.map((o) => Date.parse(o.arrivalReal || o.arrival || '')).filter(Number.isFinite);
      return t.length ? Math.min(...t) : Infinity;
    }
    const ziel = this.legs[this.legs.length - 1];
    return ziel ? (LiveTracker.legTime(ziel, 'arrival')?.at ?? Infinity) : Infinity;
  },

  /**
   * Ist die Zugbindung aufgehoben, darf man jeden Zug nehmen. Dann suchen
   * wir ab dem nächsten Halt nach Wegen, die FRÜHER ankommen als der
   * gebuchte - vorher stand nur der Satz, dass man dürfte.
   */
  async loadChoiceOptions() {
    if (!this.journey || !this.rights()?.trainChoice) { this.choice = null; return; }
    const trains = LiveTracker.trackableLegs(this.journey);
    const dest = trains[trains.length - 1]?.to?.id;
    const anker = this.choiceAnchors()
      .filter((a) => a.station?.id && String(a.station.id) !== String(dest));
    if (!anker.length || !dest) { this.choice = null; return; }

    const key = anker.map((a) => `${a.station.id}|${Math.round(a.at / 300_000)}`).join('/');
    if (this.choice?.key === key) return;
    this.choice = { key, options: [], loading: true, near: anker[anker.length - 1].station };
    this.render();

    const p = (n) => String(n).padStart(2, '0');
    const ctx = this.context();
    const suche = (a) => {
      const at = new Date(a.at);
      return api.nextConnection({
        from: a.station.id,
        to: dest,
        date: `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`,
        time: `${p(at.getHours())}:${p(at.getMinutes())}`,
        travelClass: ctx.travelClass,
        discounts: ctx.discounts,
        products: ctx.products,
        limit: 4,
      }).then((res) => (res.connections || []).map((opt) => ({ opt, anchor: a }))).catch(() => []);
    };
    const listen = await Promise.all(anker.map(suche));
    if (this.choice?.key !== key) return;

    const an = (o) => Date.parse(o.opt.arrivalReal || o.opt.arrival || '');
    const kennung = (o) => `${(o.departure || '').slice(0, 16)}|${(o.trains || []).join(',')}`;
    const schon = new Set((this.options || []).map(kennung));
    // Nur was wirklich früher da ist - fünf Minuten müssen es schon sein.
    const bisher = this.expectedArrival();
    const alle = listen.flat().filter((o) => Number.isFinite(an(o)) && !schon.has(kennung(o.opt)));
    const sitzen = alle.filter((o) => o.anchor.stay && an(o) <= bisher - 5 * 60_000);
    // Früher aussteigen lohnt nur, wenn es gegenüber dem Sitzenbleiben
    // noch einmal fünf Minuten bringt.
    const besteSitzen = Math.min(bisher, ...alle.filter((o) => o.anchor.stay).map(an));
    const raus = alle.filter((o) => !o.anchor.stay && an(o) <= besteSitzen - 5 * 60_000);
    const gesehen = new Set();
    this.choice.options = [...sitzen, ...raus]
      .sort((a, b) => an(a) - an(b) || (a.opt.changes ?? 0) - (b.opt.changes ?? 0))
      .filter((o) => !gesehen.has(kennung(o.opt)) && gesehen.add(kennung(o.opt)))
      .slice(0, 3);
    this.choice.loading = false;
    this.render();
  },

  /**
   * Einen früheren Weg übernehmen. Steigt man unterwegs um, endet der
   * laufende Abschnitt am Wechselhalt; ist der erste Zug der Alternative
   * derselbe, in dem man sitzt, wird er nur verlängert.
   */
  switchToChoice(option, a) {
    if (!this.journey || !a) return;
    let journey = this.journey;
    let cut = a.cut;
    const legs = [...(journey.legs || [])];
    const erster = (option.legs || [])[0];
    const gleicherZug = a.stop && erster?.mode === 'train'
      && String(erster.trainNumber || '') !== '' && String(erster.trainNumber) === String(a.entry.leg.trainNumber || '');

    if (a.stop && gleicherZug) {
      // Sitzen bleiben, dann anders weiter: der Abschnitt beginnt wie gehabt.
      const verlaengert = { ...erster, from: a.entry.leg.from, departure: a.entry.leg.departure,
        departureReal: a.entry.leg.departureReal ?? null };
      option = { ...option, legs: [verlaengert, ...option.legs.slice(1)] };
    } else if (a.stop) {
      const h = a.stop;
      legs[a.cut] = {
        ...a.entry.leg,
        to: { ...a.entry.leg.to, id: h.id, name: h.name, lat: h.lat, lon: h.lon, platform: h.platform || null },
        arrival: h.arrival || h.departure,
        arrivalReal: h.arrivalReal ?? null,
        geometry: undefined,
      };
      journey = { ...journey, legs };
      cut = a.cut + 1;
    }
    const merged = spliceJourney(journey, cut, option);
    const wasGps = this.gps;
    this.start(merged);
    if (wasGps) this.startGps();
  },

  /** Warnung samt auswählbarer Alternativen. */
  renderRisk() {
    const r = this.risk;
    const box = el('section', `live__risk live__risk--${r.status}`);

    const head = el('div', 'live__risk-head');
    head.append(el('strong', null, this.riskTitle(r)));
    head.append(el('span', 'live__risk-text', this.riskText(r)));
    box.append(head);

    // Im Takt ist die nächste Fahrt die ganze Antwort - schon im Satz oben.
    if (r.status !== 'cancelled' && this.taktFor === r.key && this.taktNext) {
      box.classList.add('live__risk--takt');
      return box;
    }
    if (r.status !== 'cancelled' && this.isTakt(r) && this.taktFor !== r.key) {
      box.append(el('p', 'live__risk-note', 'Nächste Fahrt dieser Linie wird geprüft …'));
      return box;
    }

    if (this.optionsLoading) {
      box.append(el('p', 'live__risk-note', 'Suche Alternativen …'));
      return box;
    }
    if (this.options.length === 0) {
      box.append(el('p', 'live__risk-note', this.optionsFailed
        ? 'Die Alternativen sind gerade nicht abrufbar, der nächste Versuch folgt gleich.'
        : 'Keine spätere Verbindung gefunden — im Zug nach einer Umleitung fragen.'));
      return box;
    }

    box.append(el('p', 'live__risk-note',
      r.status === 'ok' ? 'Falls es nicht klappt:' : 'Stattdessen:'));

    const list = el('div', 'live__options');
    for (const opt of this.options.slice(0, OPTIONS_VISIBLE)) list.append(this.renderOption(opt));
    box.append(list);

    const rest = this.options.slice(OPTIONS_VISIBLE);
    if (rest.length > 0) {
      const mehr = bleibtOffen(el('details', 'live__msgs live__more-options'), 'live-moeglichkeiten');
      mehr.append(el('summary', null,
        rest.length === 1 ? 'eine weitere Möglichkeit' : `${rest.length} weitere Möglichkeiten`));
      const l2 = el('div', 'live__options');
      for (const opt of rest) l2.append(this.renderOption(opt));
      mehr.append(l2);
      box.append(mehr);
    }
    return box;
  },

  /** Eine Alternative als anklickbarer Vorschlag. */
  renderOption(opt, take = () => this.switchTo(opt), wo = null) {
    const btn = el('button', 'live__option');
    btn.type = 'button';

    // Die ERWARTETEN Zeiten: ein Zug, der planmäßig um 15:08 fährt und erst
    // um 15:45 kommt, ist einer um 15:45. Die Planzeit steht an der Tafel.
    const [ab, an] = [opt.departureReal || opt.departure, opt.arrivalReal || opt.arrival];
    btn.append(el('span', 'live__option-times', `${fmtTime(ab)} → ${fmtTime(an)}`));

    const meta = [];
    // Aus den Abschnitten beschriften, mit derselben Regel wie überall sonst.
    const zuege = (opt.legs || []).filter((l) => l.mode === 'train').map(trainLabel);
    const namen = zuege.length ? zuege : (opt.trains || []);
    if (namen.length) meta.push(namen.join(' · '));
    if (typeof opt.changes === 'number') {
      meta.push(opt.changes === 0 ? 'direkt' : `${opt.changes} Umstieg${opt.changes > 1 ? 'e' : ''}`);
    }
    btn.append(el('span', 'live__option-meta', meta.join(' · ')));
    if (fmtTime(ab) !== fmtTime(opt.departure)) {
      btn.append(el('span', 'live__option-note is-plan', `planmäßig ${fmtTime(opt.departure)}`));
    }
    // Nur das Stück um den Ausfall ist neu, danach geht es wie geplant weiter.
    if (opt.bridged) btn.append(el('span', 'live__option-note', 'weiter wie geplant'));
    if (wo) btn.append(el('span', 'live__option-note', wo));

    // Wie viel später als ursprünglich geplant — die Zahl, die zählt.
    const lost = Math.round(
      (Date.parse(an || '') - Date.parse(this.journey.arrival || '')) / 60000
    );
    if (Number.isFinite(lost) && lost > 0) {
      btn.append(el('span', 'live__option-lost', `+${lost} min`));
    }

    btn.append(el('span', 'live__option-take', 'übernehmen'));
    btn.addEventListener('click', take);
    return btn;
  },
};

/** Statische Methoden von LiveTracker. */
export const optionsStatics = {
};
