/**
 * "So rechnet train-maxxing": ein Fenster mit allen Erklärungen.
 *
 * Vorher stand unter jeder Verbindung ein Absatz wie "Schätzung auf Basis
 * von 17 km (DE 17 km). Ohne Abo. Kein Echtpreis verfügbar ...". Richtig,
 * aber in jeder Karte derselbe Text. Jetzt öffnet der ⓘ-Knopf oben (neben
 * Hell/Dunkel) die allgemeinen Erklärungen, und ein kleiner Link an der
 * Verbindung dasselbe Fenster mit ihren Zahlen obenauf.
 */

const ABSCHNITTE = [
  ['preise', 'Preise', [
    'Wo die DB einen Preis für genau diese Verbindung nennt, steht er so da. Das ist meist der günstigste Sparpreis mit Zugbindung; alle Tarife stehen unter „Tarife und Bedingungen“.',
    'Ohne Echtpreis (ÖBB-, SBB- oder Stadtfahrten) wird geschätzt: aus den Kilometern je Land und dem Kilometerpreis des jeweiligen Normaltarifs. Deine Abos ziehen ihren Rabatt auf dem Teil der Strecke ab, für den sie gelten.',
    'Das Deutschlandticket deckt Nahverkehr in Deutschland und einzelne IC-Strecken, auf denen es anerkannt ist (etwa den IC 87 Stuttgart–Singen).',
    'Für den Schweizer Teil fragt „Preis der SBB“ beim Aufklappen die Schweizer Preisauskunft (NOVA über opentransportdata.swiss, Beta): das günstigste Billett für genau diesen Zug, mit Halbtax, wenn du es angehakt hast. Mit GA ist der Teil frei. Liegt die ganze Fahrt in der Schweiz, steht er unter „Tarife und Bedingungen“: Die DB verkauft dort oft dasselbe Billett in Euro, mit ihrem eigenen Umrechnungskurs.',
    'Spar- und Super Sparpreise sind kontingentiert und können beim Buchen schon weg sein. Abos, die die DB nicht kennt (Halbtax, GA, Vorteilscard, KlimaTicket), stecken in ihren Tarifen nicht.',
    'Sparbillette der SBB gelten nur für den gewählten Zug. In Großbritannien kommen die Tarife von der Rail Delivery Group: Off-Peak und Super Off-Peak gelten nicht zu allen Zeiten, Advance-Tickets und Railcards sind nicht eingerechnet.',
    'Verbindlich ist immer der Preis im Ticketshop.',
  ]],
  ['puenktlich', 'Pünktlichkeit', [
    'Die Quote ist der Anteil der Fahrten, die weniger als sechs Minuten zu spät ankamen.',
    'Für deutsche Züge kommt jeder Tag aus dem Archiv der DB-Fahrplandaten (piebro/deutsche-bahn-data, CC BY 4.0): die Verspätung am letzten bekannten Halt. Dazu kommen eigene Messungen, wenn jemand den Zug verfolgt oder seinen Lauf öffnet.',
    'Gibt es noch keine Messungen, steht eine Näherung aus der Jahresstatistik des Betreibers da – das steht dann dabei.',
  ]],
  ['umstieg', 'Klappt der Umstieg?', [
    'Die Umsteigezeit minus den Weg ist der Puffer. Den Weg von Gleis zu Gleis kennt das Wegenetz des Bahnhofs (DELFI) für rund 3000 Bahnhöfe, nach deinem Gehtempo; sonst zählen pauschal zwei Minuten. Mit Tageswerten zählt, an wie vielen der letzten Tage der ankommende Zug weniger als diesen Puffer zu spät war.',
    'Ohne Tageswerte: Verspätungen fallen grob exponentiell ab – aus der Pünktlichkeitsquote folgt, wie oft der Puffer nicht reicht.',
    'An deutschen Bahnhöfen zählt die Ankunftsverspätung des Zuges an genau diesem Bahnhof an den letzten 14 Tagen (DB-Archiv) – ein Zug kann unterwegs aufholen. Sonst die Verspätung an seinem Ziel. Eine Schätzung, keine Vorhersage.',
    '„Klappt zu X %“ an der Verbindung fasst alles zusammen: die Chance, dass jeder Anschluss hält und kein Zug ausfällt (Ausfälle laut Archiv der letzten Tage). Umstiege auf Busse und Bahnen im Takt zählen nicht – dort wartet man nur kurz. Gestrichelt heißt geschätzt: zu einem Zubringer gibt es noch keine Statistik. Ob man pünktlich ankommt, steht daneben als eigene Zahl.',
  ]],
  ['echtzeit', 'Echtzeit und Verspätung', [
    'In Deutschland erzeugt die DB die Echtzeit, in Österreich die ÖBB, in der Schweiz die SBB. Widersprechen sich die Quellen, gelten außerhalb von Österreich und der Schweiz die Zeiten der DB.',
    'Die Farbe auf der Live-Karte ist die Verspätung am nächsten Halt: grün pünktlich, gelb ab 3, rot ab 10 Minuten, grau ohne Echtzeit. Ein Tipp auf den Zug holt seinen ganzen Lauf und korrigiert den Punkt.',
    'Die Live-Verfolgung zeigt „jetzt“ und „Ziel“, wenn beide auseinandergehen: Ein Zug kann gerade eine Stunde zu spät sein und bis zum Ziel aufholen.',
  ]],
  ['komfort', 'Komfort', [
    'Der Komfortwert kommt vom Fahrzeug: aus der Wagenreihung, wenn es eine gibt, sonst aus dem Fahrzeug, mit dem der Zug zuletzt fuhr, oder aus der Strecke. Die Baureihen der Fernzüge lernt der Server laufend im Hintergrund aus der Wagenreihung – so steht „ICE 4“ auch Tage vor der Fahrt da. Im Nerd-Modus steht dabei, woher er kommt.',
  ]],
  ['wagenreihung', 'Wagenreihung', [
    'Die Wagenreihung kommt von der DB (deutscher Fernverkehr) und der SBB (Train Formation Service) und gibt es nur am Reisetag, meist erst wenige Stunden vor der Abfahrt. Bei der SBB stehen die Wagen maßstäblich zueinander, aber nicht zum Bahnsteig.',
    'Gezeigt wird der Zug am Einstieg, so breit wie möglich; darüber die Sektoren des Bahnsteigs. Die dunkle Nase ist der Triebkopf, der gelbe Streifen die 1. Klasse.',
    'Unter dem Zug stehen Baureihe und Triebzugnummer (Tz) aus der Wagenreihung, dazu der Taufname des Triebzugs, wo er bekannt ist (Liste aus der Wikipedia, CC BY-SA 4.0). Dieselbe Triebzugnummer in zwei Zügen heißt: dasselbe Fahrzeug - daraus kommen „kommt als“, „kam als“ und „wendet auf“ ohne „vermutlich“.',
    'Der Pfeil zeigt die Fahrtrichtung: aus der Lage der Sektorschilder (OpenStreetMap) und dem Streckenverlauf, im Kopfbahnhof vom Prellbock weg. Wo sie sich nicht bestimmen lässt, fehlt er.',
  ]],
  ['wege', 'Umstiegswege', [
    'Die Lagepläne zeigen Bahnsteige aus OpenStreetMap. An großen Bahnhöfen gibt es ein eigenes, geprüftes Wegenetz mit Metern und Minuten; „Probe“ heißt, dass ein Weg neu ist und noch beobachtet wird.',
    'Die Minuten richten sich nach dem Gehtempo in den Einstellungen.',
  ]],
  ['wetter', 'Wetter', [
    'Beim Aufklappen einer Verbindung steht das Wetter am Ziel zur Ankunft – die Vorhersage des Deutschen Wetterdienstes, bis zehn Tage voraus. Amtliche Warnungen vor Sturm, Schnee, Glätte, Starkregen oder Gewitter an Ziel und Umstiegen stehen darunter: Das sind die häufigsten Wetter-Gründe für Störungen im Bahnverkehr.',
  ]],
  ['quellen', 'Datenquellen', [
    'Fahrplan: ÖBB (HAFAS) und DB (bahn.de). München: MVG und MVV. Schweiz: opentransportdata.swiss. Live-Karte Deutschland: gtfs.de (DELFI, CC BY-SA 4.0). Live-Karte Niederlande: OVapi (NDOV). Pünktlichkeit Österreich: Datenquelle ÖBB-Infrastruktur AG (CC BY 3.0 AT). Abfahrtstafeln: DB OpenBoards. Wagenreihung: DB und SBB. Preise Schweiz: NOVA über opentransportdata.swiss; Großbritannien: Rail Delivery Group (Rail Data Marketplace). Wetter: Deutscher Wetterdienst über Bright Sky. Wege im Bahnhof und Gleise nach Jahresfahrplan: DELFI e.V. (CC BY 4.0). Baustellen: strecken-info.de, ÖBB, Ereignismeldungen der Schweiz. Störungen im Stadtverkehr: MVG, MVV und die Auskünfte von VVS, KVV, VRN, DING, VGN, VVO, VRR, Linz AG, bahnland-bayern.de und efa-bw.de; Wien: Datenquelle Stadt Wien – data.wien.gv.at (CC BY 4.0).',
  ]],
];

let dialog = null;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

/**
 * Das Fenster öffnen.
 *
 * @param {string} [abschnitt] dorthin scrollen
 * @param {string[]} [diese]   Sätze zu einer bestimmten Verbindung, obenauf
 */
export function openInfo(abschnitt, diese = []) {
  if (!dialog) {
    dialog = el('dialog', 'info');
    dialog.setAttribute('aria-label', 'So rechnet train-maxxing');
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
    document.body.append(dialog);
  }
  const kopf = el('div', 'info__head');
  kopf.append(el('h2', 'info__title', 'So rechnet train-maxxing'));
  const zu = el('button', 'info__close', '×');
  zu.type = 'button';
  zu.setAttribute('aria-label', 'Schließen');
  zu.addEventListener('click', () => dialog.close());
  kopf.append(zu);

  const inhalt = el('div', 'info__body');
  if (diese.length) {
    const sec = el('section', 'info__sec info__sec--this');
    sec.append(el('h3', null, 'Diese Verbindung'));
    for (const t of diese) sec.append(el('p', null, t));
    inhalt.append(sec);
  }
  for (const [id, titel, saetze] of ABSCHNITTE) {
    const sec = el('section', 'info__sec');
    sec.id = `info-${id}`;
    sec.append(el('h3', null, titel));
    for (const t of saetze) sec.append(el('p', null, t));
    inhalt.append(sec);
  }
  dialog.replaceChildren(kopf, inhalt);
  if (!dialog.open) dialog.showModal?.() ?? dialog.setAttribute('open', '');
  const ziel = diese.length ? null : abschnitt && dialog.querySelector(`#info-${abschnitt}`);
  inhalt.scrollTop = 0;
  ziel?.scrollIntoView({ block: 'start' });
}

/** Den Knopf oben neben Hell/Dunkel verdrahten. */
export function setupInfoButton() {
  document.getElementById('info-toggle')?.addEventListener('click', () => openInfo());
}
