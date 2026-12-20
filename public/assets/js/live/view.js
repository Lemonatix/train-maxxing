/**
 * LiveTracker: die Teile der Anzeige (Kopf, Ankunft, Abschnitte, Halte).
 *
 * Teil von live.js, aufgeteilt in v2.0. Der Code ist derselbe wie vorher;
 * was mehrere Teile brauchen, wird importiert.
 */
import { wantsInbound, inboundFor, inboundText } from '../inbound.js';
import { trainLabel } from '../map.js';
import { exitSideBadge, platformLabel, gleisNr } from '../render.js';
import { IS_IOS, IS_STANDALONE, el, fmtTime } from './util.js';
import { LiveTracker } from './liveTracker.js';
import { tripAlerts } from './alerts.js';
import { typeOf } from '../data/trains.js';

/** Methoden von LiveTracker (siehe liveTracker.js). */
export const viewMethods = {

  /**
   * WICHTIG FÜR DEINE REISE, oben über allem (v2.0, wie im Entwurf):
   * Ausfall, geplatzter oder knapper Umstieg, Gleiswechsel, Verspätung,
   * Störungen auf dem eigenen Abschnitt. Dieselbe Auswahl wie im Reisen-Tab
   * (live/alerts.js); die verfolgte Fahrt steht dort nicht noch einmal.
   */
  renderAlerts() {
    const zeilen = tripAlerts(this.journey, this.legs.map((e) => e.data));
    if (!zeilen.length) return null;
    const box = el('section', 'live__alerts' + (zeilen.some((z) => z.level >= 3) ? ' is-bad' : ''));
    box.setAttribute('role', 'status');
    box.append(el('strong', 'live__alerts-title', 'Wichtig für deine Reise'));
    for (const z of zeilen.slice(0, 4)) box.append(el('p', `live__alert is-l${z.level}`, z.text));
    if (zeilen.length > 4) {
      const mehr = el('details', 'live__alerts-more');
      mehr.append(el('summary', null, zeilen.length === 5 ? 'ein weiterer Hinweis' : `${zeilen.length - 4} weitere Hinweise`),
        ...zeilen.slice(4).map((z) => el('p', `live__alert is-l${z.level}`, z.text)));
      box.append(mehr);
    }
    return box;
  },

  /** Kasten mit allen Gleiswechseln, die noch vor einem liegen. */
  renderPlatformChanges() {
    const jetzt = Date.now();
    const zeilen = [];
    for (const entry of this.legs) {
      const an = Date.parse(entry.leg.arrivalReal || entry.leg.arrival || '');
      if (Number.isFinite(an) && an < jetzt) continue;
      if (LiveTracker.isCancelled(entry)) continue;
      const label = trainLabel(entry.leg);
      for (const g of LiveTracker.platformChanges(entry)) {
        if (g.where === 'ab') {
          const ab = Date.parse(entry.leg.departureReal || entry.leg.departure || '');
          if (Number.isFinite(ab) && ab < jetzt - 60_000) continue; // schon eingestiegen
        }
        zeilen.push({ label, ...g });
      }
    }
    if (!zeilen.length) return null;
    const box = el('div', 'live__platforms');
    box.setAttribute('role', 'status');
    for (const z of zeilen) {
      const p = el('p', 'live__platform-change');
      p.append(el('strong', null, 'Gleiswechsel'), ` ${z.label} – ${z.where === 'ab' ? 'Abfahrt' : 'Ankunft'} ${z.name}: `);
      const neu = platformLabel('leg__platform is-changed', z.now);
      p.append(neu, ` statt `, el('s', null, `Gl. ${gleisNr(z.planned)}`));
      box.append(p);
    }
    return box;
  },

  /**
   * "Ankunft Stuttgart Hbf voraussichtlich 17:10 (+8 min)" - groß oben, die
   * Frage, wegen der man unterwegs hinschaut. Nur mit Echtzeit: nach
   * Fahrplan steht die Zeit schon in der Verbindung.
   */
  /**
   * Die voraussichtliche Ankunft am Ziel, wenn es Echtzeit gibt.
   *
   * ERST DER ANSCHLUSS. Ist ein Umstieg geplatzt oder fällt ein Zug aus,
   * sagt die Echtzeit des letzten Zuges nichts mehr - der fährt pünktlich
   * ohne einen ab. Dann gilt die nächste Fahrt derselben Linie (Takt) oder
   * die früheste gefundene Ersatzverbindung, und solange keine feststeht,
   * nur: so nicht mehr zu schaffen.
   */
  renderEta() {
    const ziel = this.legs[this.legs.length - 1];
    if (!ziel) return null;
    const an = LiveTracker.legTime(ziel, 'arrival');
    const plan = Date.parse(ziel.leg.arrival || '');
    const name = ziel.leg.to?.name || 'am Ziel';
    const box = el('p', 'live__eta');
    const zeile = (label, at, ca) => {
      const diff = Number.isFinite(plan) ? Math.round((at - plan) / 60000) : null;
      box.append(el('span', 'live__eta-label', label));
      // Weicht sie ab, steht die geplante Ankunft durchgestrichen davor -
      // wie in der Trefferliste: Plan und neue Zeit auf einen Blick.
      if (diff) box.append(el('s', 'live__eta-plan', fmtTime(ziel.leg.arrival)));
      box.append(el('strong', 'live__eta-time', (ca ? 'ca. ' : '') + fmtTime(new Date(at).toISOString())));
      if (diff == null) return;
      if (diff === 0) {
        box.append(el('span', 'live__eta-diff is-ok', 'pünktlich'));
        return;
      }
      const d = el('span', 'live__eta-diff' + (diff < 0 ? ' is-early' : diff >= 5 ? ' is-late' : ' is-slow'),
        diff > 0 ? `+${diff} min` : `${diff} min`);
      d.title = `geplant ${fmtTime(ziel.leg.arrival)}`;
      box.append(d);
    };

    const r = this.risk;
    if (r && (r.status === 'missed' || r.status === 'cancelled')) {
      // Takt: dieselbe Linie eine Fahrt später - die Ankunft verschiebt sich
      // um ungefähr so viel, wie die nächste Fahrt später abfährt.
      const n = this.taktFor === r.key ? this.taktNext : null;
      const leg = this.legs[r.legIndex];
      const ab = leg ? LiveTracker.legTime(leg, 'departure') : null;
      if (n && ab && an && r.status === 'missed') {
        const spaeter = r.arrivalAt + n.laterMin * 60000 - ab.at;
        zeile(`Ankunft ${name} mit der nächsten Fahrt`, an.at + Math.max(0, spaeter), true);
        return box;
      }
      const opts = this.optionsFor === r.key ? (this.options || []) : [];
      const frueh = opts
        .map((o) => Date.parse(o.arrivalReal || o.arrival || ''))
        .filter(Number.isFinite)
        .sort((x, y) => x - y)[0];
      if (frueh) {
        zeile(`Ankunft ${name} mit der nächsten Verbindung`, frueh, false);
        return box;
      }
      box.classList.add('is-broken');
      box.append(el('span', 'live__eta-label',
        r.status === 'cancelled' ? `${r.train} fällt aus — Ankunft ${name}` : `Anschluss ${r.train} weg — Ankunft ${name}`));
      if (Number.isFinite(plan)) box.append(el('s', 'live__eta-time', fmtTime(ziel.leg.arrival)));
      box.append(el('span', 'live__eta-diff is-late',
        this.optionsLoading ? 'suche Alternative …' : 'so nicht zu schaffen'));
      return box;
    }

    if (!an?.live) return null;
    zeile(an.at < Date.now() ? `Angekommen in ${name}` : `Ankunft ${name} voraussichtlich`, an.at, false);
    // v2.0 wie im Entwurf: rechts groß, wie lange es noch dauert.
    const rest = Math.round((an.at - Date.now()) / 60000);
    if (rest > 0) {
      const r = el('span', 'live__eta-rest');
      const text = rest < 60 ? `${rest} min` : `${Math.floor(rest / 60)}:${String(rest % 60).padStart(2, '0')} h`;
      r.append(el('span', 'live__eta-rest-label', 'noch'), el('strong', 'live__eta-rest-value', text));
      box.append(r);
    }
    return box;
  },

  /**
   * Wie weit die Fahrt ist, als kleiner Zug auf einer Schiene (v2.0).
   *
   * Nach der Zeit, nicht nach GPS: von der Abfahrt des ersten bis zur
   * Ankunft des letzten Zuges, mit Echtzeit, wo es sie gibt. Bei jedem
   * Auffrischen fährt der Zug von seiner letzten Stelle zur neuen - langsam,
   * aber man sieht ihn vorankommen.
   */
  renderRideTrack() {
    const erster = this.legs[0];
    const letzter = this.legs[this.legs.length - 1];
    if (!erster || !letzter) return null;
    const ab = LiveTracker.legTime(erster, 'departure')?.at ?? Date.parse(erster.leg.departure || '');
    const an = LiveTracker.legTime(letzter, 'arrival')?.at ?? Date.parse(letzter.leg.arrival || '');
    if (!Number.isFinite(ab) || !Number.isFinite(an) || an <= ab) return null;
    const jetzt = Date.now();
    // Nur unterwegs: kurz vor der Abfahrt bis zur Ankunft.
    if (jetzt < ab - 15 * 60000 || jetzt > an + 5 * 60000) return null;
    const pos = Math.max(0, Math.min(1, (jetzt - ab) / (an - ab)));
    const box = el('div', 'live__ride');
    box.style.setProperty('--from', String(this.ridePos ?? Math.max(0, pos - 0.08)));
    box.style.setProperty('--to', pos.toFixed(4));
    this.ridePos = pos;
    box.title = `${Math.round(pos * 100)} % der Fahrzeit`;
    const schiene = el('div', 'live__ride-rail');
    schiene.append(el('i', 'live__ride-done'));
    box.append(schiene);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 46 14');
    svg.setAttribute('class', 'live__ride-train');
    svg.setAttribute('aria-hidden', 'true');
    // Endwagen und Kopf mit ICE-3-Nase, nach rechts fahrend
    svg.innerHTML = '<rect x="0.5" y="2.5" width="18" height="9" rx="2.5" class="b"/>'
      + '<rect x="3" y="4.6" width="13" height="2.6" rx="1" class="w"/>'
      + '<path d="M21 2.5 H33 C38.5 2.5 43 6 45 9.6 Q45.6 11.5 43.6 11.5 H21 Z" class="b"/>'
      + '<rect x="23.5" y="4.6" width="9" height="2.6" rx="1" class="w"/>'
      + '<path d="M35 4.6 C38.5 4.8 40.6 6.2 41.8 7.2 H35 Z" class="w"/>';
    box.append(svg);
    const enden = el('div', 'live__ride-ends');
    enden.append(el('span', null, erster.leg.from?.name || ''), el('span', null, letzter.leg.to?.name || ''));
    box.append(enden);
    return box;
  },

  renderHead() {
    const head = el('div', 'live__head');

    // v2.0 wie im Entwurf: der Zug, in dem man gerade sitzt (oder der als
    // nächstes kommt), wohin er fährt und die Verspätung am Ziel.
    const title = el('div', 'live__title');
    if (this.journey.shared) title.append(el('strong', null, 'Geteilt'));
    const jetzt = Date.now();
    const aktiv = this.legs.find((e) => Date.parse(e.leg.arrivalReal || e.leg.arrival || '') > jetzt)
      || this.legs[this.legs.length - 1];
    if (aktiv) {
      const typ = typeOf(aktiv.leg);
      title.append(el('span', 'chip ' + (typ?.longDistance ? 'chip--fern' : 'chip--nah'), trainLabel(aktiv.leg)));
      const wohin = aktiv.leg.direction || aktiv.leg.to?.name;
      if (wohin) title.append(el('span', 'live__route', `nach ${wohin}`));
    } else {
      const from = this.journey.legs?.[0]?.from?.name;
      const trains = this.journey.legs?.filter((l) => l.mode === 'train') || [];
      const to = trains[trains.length - 1]?.to?.name;
      if (from && to) title.append(el('span', 'live__route', `${from} → ${to}`));
    }
    const spaet = this.destinationDelay?.();
    if (spaet != null && spaet !== 0) {
      title.append(el('span', 'live__badge' + (spaet >= 5 ? ' is-late' : spaet > 0 ? ' is-slow' : ' is-early'),
        spaet > 0 ? `+${spaet} min` : `${spaet} min`));
    }
    if (this.journey.rerouted) {
      const tag = el('span', 'live__rerouted', 'umdisponiert');
      title.append(tag);
      // Zurück zur ursprünglichen Verbindung - im Zug will man eine
      // Fehlentscheidung ohne Neusuche korrigieren können.
      if (this.journey.original) {
        const undo = el('button', 'live__undo', 'zurück');
        undo.type = 'button';
        undo.title = 'Wieder die ursprüngliche Verbindung verfolgen';
        undo.addEventListener('click', () => {
          const wasGps = this.gps;
          this.start(this.journey.original);
          if (wasGps) this.startGps();
        });
        title.append(undo);
      }
    }
    head.append(title);

    const ctl = el('div', 'live__ctl');

    const gpsBtn = el('button', 'live__gps', this.gps ? 'GPS aus' : 'Mitfahren (GPS)');
    gpsBtn.type = 'button';
    if (this.gps) gpsBtn.classList.add('is-on');
    gpsBtn.setAttribute('aria-pressed', String(this.gps));
    gpsBtn.addEventListener('click', () => this.toggleGps());
    ctl.append(gpsBtn);

    // Nur anbieten, wo es auch geht - über HTTP oder in Safari ohne
    // Startbildschirm-App gibt es keine Benachrichtigungen.
    if (LiveTracker.canNotify()) {
      const bell = el('button', 'live__gps live__notify', this.notify ? 'Hinweise an' : 'Benachrichtigen');
      bell.type = 'button';
      if (this.notify) bell.classList.add('is-on');
      bell.setAttribute('aria-pressed', String(this.notify));
      bell.title = this.notify
        ? 'Meldet Umstiege vorher, Ausfall, Verspätung ab 5 min und Gleiswechsel — antippen zum Abschalten.'
        : 'Umstiege ankündigen und bei Ausfall, Verspätung ab 5 min oder Gleiswechsel melden — auch bei gesperrtem Bildschirm.';
      bell.addEventListener('click', () => this.toggleNotify());
      ctl.append(bell);
    }

    // Die Route liegt auf der Live-Karte, einen Tab weiter.
    if (this.onShowMap) {
      const karte = el('button', 'live__gps live__map', 'Karte');
      karte.type = 'button';
      karte.title = 'Die Fahrt mit der Position des Zuges auf der Live-Karte zeigen.';
      karte.addEventListener('click', () => {
        this.map?.fitTracked();
        this.onShowMap();
      });
      ctl.append(karte);
    }

    // Ankunft teilen: ein Link, der beim Empfänger live mitläuft.
    const teilen = el('button', 'live__gps live__share', this.shareState || 'Teilen');
    teilen.type = 'button';
    teilen.title = 'Einen Link verschicken, mit dem andere diese Fahrt live mitverfolgen.';
    teilen.disabled = this.shareState === 'teile …';
    teilen.addEventListener('click', () => this.share());
    ctl.append(teilen);

    const stand = this.updatedAt ? `Stand ${fmtTime(this.updatedAt.toISOString())}` : '';
    const stamp = el('span', 'live__stamp',
      this.loading ? 'aktualisiert …'
        : this.offline ? `offline${stand ? ' · ' + stand : ''}`
        : stand);
    if (this.offline) stamp.classList.add('is-offline');
    ctl.append(stamp);

    const close = el('button', 'live__close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Live-Verfolgung beenden');
    close.addEventListener('click', () => this.stop());
    // Oben rechts im Kopf, wie im Entwurf.
    title.append(close);

    head.append(ctl);

    // Was "Hinweise an" gerade bedeutet - das hängt am Gerät und am Server.
    if (this.notify) {
      let text;
      if (this.push?.on && this.push?.running) {
        text = 'Auch bei gesperrtem Bildschirm: Abfahrt 15 Min vorher, Umstieg 5 Min vorher (Nahverkehr 2), '
          + 'Ankunft, Verspätung (sobald sie sich um 5 Min ändert), Gleiswechsel, Ausfall.';
      } else if (this.push?.on) {
        text = 'Hinweise vorerst nur, solange diese Seite offen ist — der Server-Takt für den '
          + 'gesperrten Bildschirm läuft gerade nicht.';
      } else if (IS_IOS && !IS_STANDALONE) {
        text = 'Bei gesperrtem Bildschirm geht es auf dem iPhone nur als App: in Safari Teilen → '
          + '„Zum Home-Bildschirm", dann dort „Benachrichtigen".';
      } else {
        text = 'Hinweise, solange diese Seite offen ist.';
      }
      head.append(el('p', 'live__notify-note', text));
    }
    return head;
  },

  renderProgress(prog) {
    if (!prog) {
      return el('p', 'live__progress live__progress--wait', 'Warte auf Standort …');
    }
    const box = el('p', 'live__progress');
    const km = prog.metres >= 1000
      ? `${(prog.metres / 1000).toFixed(1)} km`
      : `${Math.round(prog.metres)} m`;

    // "in Zürich HB", nicht "an Zürich HB": Bahnhofsnamen tragen die
    // Präposition nicht mit, und "in" passt sowohl auf den Bahnhof als auch
    // auf den Ort. "an" klingt nur bei Halten ohne Ortsnamen richtig.
    box.textContent = prog.atStop
      ? `Du bist in ${prog.from.name}.`
      : prog.to
        ? `Zwischen ${prog.from.name} und ${prog.to.name} — ${km} hinter ${prog.from.name}.`
        : `${km} von ${prog.from.name}.`;

    if (prog.remaining > 0) {
      box.append(el('span', 'live__progress-rest',
        prog.remaining === 1 ? ' Noch 1 Halt.' : ` Noch ${prog.remaining} Halte.`));
    }
    return box;
  },

  /**
   * Die Zeile "Kommt vermutlich als RE 9 aus Ulm …" - nur für Züge, die am
   * Einstieg beginnen und dort noch keine Echtzeit haben (inbound.js).
   *
   * Geholt wird im Hintergrund, höchstens einmal je Minute; ist die Antwort
   * da, zeichnet das Panel neu.
   */
  inboundLine(entry) {
    const { leg, data } = entry;
    if (!wantsInbound(leg, data)) return null;
    const key = `${leg.from.id}|${leg.trainNumber || leg.line}|${leg.departure}`;
    const e = this.inbound.get(key);
    if (!e || (Date.now() - e.at > 60_000 && !e.loading)) {
      this.inbound.set(key, { at: Date.now(), link: e?.link ?? null, loading: true });
      inboundFor(leg).then((link) => {
        this.inbound.set(key, { at: Date.now(), link, loading: false });
        if (this.journey) this.render();
      });
    }
    const link = e?.link;
    if (!link) return null;
    const t = inboundText(link);
    const p = el('p', 'live__inbound' + (t.late ? ' is-late' : ''), t.text);
    p.title = t.title;
    return p;
  },

  renderLeg(entry) {
    const { leg, data, jid } = entry;
    const box = el('section', 'live__leg');

    const head = el('div', 'live__leg-head');
    head.append(el('span', 'live__leg-name', trainLabel(leg)));

    // ZWEI QUELLEN für die Verspätung, und die schlechtere zu nehmen wäre
    // falsch: der nachgeladene Zuglauf ist die frischere, aber die Ist-Zeiten
    // am Abschnitt selbst kommen von der DB und stehen auch dann da, wenn
    // HAFAS nichts weiß. Vorher zählte allein `data.hasRealtime` - dadurch
    // stand "keine Echtzeitdaten" an Abschnitten, deren Verspätung eine
    // Zeile weiter oben in der Trefferliste zu lesen war.
    const echtzeit = leg.hasRealtime || Boolean(leg.departureReal || leg.arrivalReal)
      || Boolean(data?.hasRealtime);
    // Der nachgeladene Zuglauf ist frischer als die Ist-Zeiten der Suche -
    // die stehen nach einer halben Stunde Fahrt noch auf dem alten Stand.
    const delay = LiveTracker.liveDelay(entry);

    const badge = el('span', 'live__delay');
    if (leg.cancelled || data?.cancelled) {
      badge.textContent = 'Fällt aus';
      badge.dataset.state = 'bad';
    } else if (!data && entry.src) {
      badge.textContent = 'lädt …';
      badge.dataset.state = 'unknown';
    } else if (!echtzeit) {
      badge.textContent = 'keine Echtzeitdaten';
      badge.dataset.state = 'unknown';
    } else if (typeof data?.delay === 'number' && delay != null && Math.abs(data.delay - delay) >= 5) {
      // JETZT UND AM AUSSTIEG GEHEN AUSEINANDER: NJ 40490 war unterwegs
      // +66, holte bis Amsterdam aber auf +6 auf. Nur die Zahl am Ausstieg
      // las sich wie ein Widerspruch zur Karte und zu den Zeiten darunter.
      const fmt = (d) => (d > 0 ? `+${d}` : d === 0 ? '±0' : String(d));
      badge.textContent = `jetzt ${fmt(data.delay)} · Ziel ${fmt(delay)} min`;
      badge.title = `Gerade ${data.delay} min verspätet, an ${leg.to?.name || 'deinem Ausstieg'} laut Prognose ${delay} min.`;
      const m = Math.max(data.delay, delay);
      badge.dataset.state = m >= 5 ? 'bad' : m > 0 ? 'warn' : 'good';
    } else if (delay > 0) {
      badge.textContent = `+${delay} min`;
      badge.dataset.state = delay >= 5 ? 'bad' : 'warn';
    } else {
      badge.textContent = 'pünktlich';
      badge.dataset.state = 'good';
    }
    head.append(badge);
    box.append(head);

    const zubringer = this.inboundLine(entry);
    if (zubringer) box.append(zubringer);

    // Ohne nachgeladenen Zuglauf die Halte aus der Suche - die tragen zwar
    // seltener Ist-Zeiten, sagen aber immerhin, wo es langgeht.
    const stops = data?.stops?.length ? data.stops : (leg.stops || []);

    // MELDUNGEN: NUR VOM EIGENEN ABSCHNITT, und nur einmal.
    //
    // Ein Zuglauf reicht weiter als die eigene Fahrt. Auf München–Freiburg
    // standen unter dem ICE ein defekter Aufzug in Salzburg und ein nicht
    // barrierefreier Bahnsteig in Villach — beides richtig, beides Hunderte
    // Kilometer entfernt, weil derselbe Zug dort vorher entlangkam. Jede
    // Meldung bringt deshalb ihren Geltungsbereich mit; hier wird er gegen
    // das eigene Teilstück geschnitten.
    const [vonIdx, bisIdx] = LiveTracker.ownSection(leg, stops);
    const neu = [];
    for (const m of data?.messages || []) {
      const text = typeof m === 'string' ? m : m?.text;
      if (!text || this.gezeigteMeldungen.has(text)) continue;

      // Meldung ohne Verortung gilt für den ganzen Lauf, also auch für uns.
      if (vonIdx >= 0 && typeof m === 'object'
        && Number.isInteger(m.from) && Number.isInteger(m.to)
        && (Math.max(m.from, m.to) < vonIdx || Math.min(m.from, m.to) > bisIdx)) {
        continue;
      }

      this.gezeigteMeldungen.add(text);
      // Ein Grund von der Tafel ist als solcher erkennbar.
      neu.push(typeof m === 'object' && m?.reason ? `Grund: ${text}` : text);
      if (neu.length >= 3) break;
    }

    // Zwei Zeilen, dann "…" - ein Tipp zeigt den ganzen Satz. Die
    // HAFAS-Überschriften sind zwar gekürzt, aber 130 Zeichen sind auf dem
    // Telefon trotzdem vier Zeilen.
    const zeile = (text) => {
      const z = el('p', 'live__leg-msg', text);
      z.title = text;
      z.tabIndex = 0;
      z.setAttribute('role', 'button');
      z.setAttribute('aria-expanded', 'false');
      const umschalten = () => {
        const offen = z.classList.toggle('is-open');
        z.setAttribute('aria-expanded', String(offen));
      };
      z.addEventListener('click', umschalten);
      z.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); umschalten(); }
      });
      return z;
    };
    if (neu.length > 0) box.append(zeile(neu[0]));
    if (neu.length > 1) {
      const mehr = el('details', 'live__msgs');
      mehr.append(el('summary', null,
        neu.length === 2 ? 'eine weitere Meldung' : `${neu.length - 1} weitere Meldungen`));
      for (const m of neu.slice(1)) mehr.append(zeile(m));
      box.append(mehr);
    }

    if (stops.length) box.append(this.renderStops(leg, stops));
    return box;
  },

  renderStops(leg, all) {
    const [from, to] = LiveTracker.ownSection(leg, all);
    const slice = from >= 0 ? all.slice(from, to + 1) : all;

    const list = el('ol', 'live__stops');
    const now = Date.now();

    slice.forEach((s, i) => {
      const li = el('li', 'live__stop');
      if (s.cancelled) li.classList.add('is-cancelled');
      if (s.extra) li.classList.add('is-extra');

      // Bereits passierte Halte treten zurück - der Blick soll nach vorn gehen.
      const t = Date.parse(s.departureReal || s.departure || s.arrivalReal || s.arrival || '');
      if (Number.isFinite(t) && t < now) li.classList.add('is-past');

      // JE HALT ANKUNFT UND ABFAHRT, jeweils Plan und Erwartung. Vorher
      // stand nur eine Zeit da, an Zwischenhalten die Abfahrt - wann man
      // ankommt, musste man sich denken. Am Einstieg zählt nur die Abfahrt,
      // am Ausstieg nur die Ankunft.
      const zeiten = el('span', 'live__stop-times');
      const zeile = (art, plan, real) => {
        const p = fmtTime(plan);
        if (!p) return;
        const z = el('span', 'live__stop-tline');
        z.append(el('span', 'live__stop-kind', art));
        const time = el('span', 'live__stop-time', p);
        z.append(time);
        const r = fmtTime(real);
        if (r && r !== p) {
          time.classList.add('is-shifted');
          const spaet = Math.round((Date.parse(real) - Date.parse(plan)) / 60000);
          const ist = el('span', 'live__stop-real' + (spaet < 5 ? ' is-minor' : ''), r);
          ist.title = spaet > 0 ? `${spaet} min später als geplant` : `${-spaet} min früher als geplant`;
          z.append(ist);
        } else if (r) {
          // Echtzeit da und pünktlich: das ist eine Auskunft, kein Fahrplan.
          time.classList.add('is-live');
          time.title = 'pünktlich laut Echtzeit';
        }
        zeiten.append(z);
      };
      // EINSTIEG AB: Am Einstieg zählt sonst nur die Abfahrt. Steht der Zug
      // dort schon vorher (Ankunft vor Abfahrt), steht darüber, ab wann man
      // einsteigen kann - mit Echtzeit, wenn es eine gibt.
      if (i === 0 && slice.length > 1 && s.arrival) {
        const an = Date.parse(s.arrivalReal || s.arrival);
        const ab = Date.parse(s.departureReal || s.departure || '');
        if (Number.isFinite(an) && Number.isFinite(ab) && ab - an >= 60000) {
          zeile('Einstieg ab', s.arrival, s.arrivalReal);
          // Eigene Zeile über der ganzen Reihe, nicht in der Zeitenspalte:
          // dort machte sie die Spalte breiter und schob den Namen aus der
          // Flucht der anderen Halte.
          const board = zeiten.lastElementChild;
          if (board) {
            board.classList.add('live__stop-tline--board');
            li.classList.add('has-board');
            li.append(board);
          }
        }
      }
      // An Zwischenhalten die Ankunft nur bei längerem Halt (ab 3 min) -
      // sonst sagt die Abfahrt dasselbe, und die Liste bleibt knapp wie im
      // Entwurf. Am Ausstieg immer.
      const halt = Date.parse(s.departure || '') - Date.parse(s.arrival || '');
      if (i > 0 && (i === slice.length - 1 || !(halt < 180_000))) zeile('an', s.arrival, s.arrivalReal);
      if (i < slice.length - 1 || slice.length === 1) zeile('ab', s.departure, s.departureReal);
      if (!zeiten.childElementCount) zeiten.append(el('span', 'live__stop-time', '--:--'));
      li.append(zeiten);

      const name = el('span', 'live__stop-name', s.name);
      if (s.extra) {
        const b = el('span', 'live__stop-badge', 'Zusatzhalt');
        b.title = 'Außerplanmäßiger Halt - steht nicht im Fahrplan.';
        name.append(b);
      }
      if (s.cancelled) name.append(el('span', 'live__stop-badge is-bad', 'entfällt'));
      li.append(name);
      // Das Gleis aus dem Zuglauf; fehlt es dort am Ein- oder Ausstieg, das
      // der Verbindung. Die U6 nach Klinikum Großhadern hat ihr Endgleis nur
      // dort (aus der Wende an der Endstation, withMvgPlatforms()).
      const ende = slice.length > 1 && i === slice.length - 1;
      const gleis = s.platform
        || (ende ? leg.to?.platformReal || leg.to?.platform : null)
        || (i === 0 && slice.length > 1 ? leg.from?.platformReal || leg.from?.platform : null)
        || null;
      // Ausstiegsseite am eigenen Ausstieg - nur für das Gleis, für das sie
      // berechnet wurde; nach einem Gleiswechsel stimmt sie nicht mehr.
      // Sie steht VOR dem Gleis, damit die Gleise rechts eine Flucht bilden.
      const geplant = String(leg.to?.platformReal || leg.to?.platform || '');
      if (i === slice.length - 1 && slice.length > 1 && leg.to?.exitSide
        && (!gleis || String(gleis) === geplant)) {
        const b = exitSideBadge(leg.to);
        if (b) li.append(b);
      }
      if (gleis) {
        // Gleiswechsel kenntlich machen: gegen das Plangleis der Verbindung
        // am Ein- und Ausstieg, unterwegs gegen das Plangleis des Zuglaufs.
        const plan = i === 0 && slice.length > 1 ? leg.from?.platform
          : ende ? leg.to?.platform
          : s.platformPlanned;
        const pill = platformLabel('live__stop-platform', gleis);
        if (plan && !LiveTracker.samePlatform(plan, gleis)) {
          pill.classList.add('is-changed');
          pill.title = `Gleiswechsel: jetzt Gleis ${gleis} statt ${plan}`;
          pill.append(el('s', 'live__stop-platform-old', String(plan)));
        }
        li.append(pill);
      }
      list.append(li);
    });
    return list;
  },
};

/** Statische Methoden von LiveTracker. */
export const viewStatics = {
};
