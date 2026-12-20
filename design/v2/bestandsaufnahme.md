# Bestandsaufnahme fürs Redesign (v2.0)

Stand 20.12.2026, Branch `v2.0`. Zweck: festhalten, **was** die App heute
zeigt und kann, damit beim Redesign nichts verloren geht – und **wie**
uneinheitlich es heute gebaut ist. Noch keine Entscheidungen zum neuen
Design; die kommen in der Design-Sprache.

Grundlage: index.html, die Module in `public/assets/js/`, `style.css`
(5994 Zeilen) und ein Durchgang durch alle Ansichten in Handygröße (375 px).

---

## 1. Ansichten und was darin steht

### Immer sichtbar
- **Kopf:** „← Hauptseite“, Titel, Unterzeile („Schweiz · Deutschland ·
  Österreich – maximiert das Zugfahrerlebnis.“), Knöpfe ⓘ (So rechnet
  train-maxxing), ⚙ (Einstellungen), ☀/☾ (Design).
- **Reiter:** Verbindungen · Reisen (mit Zähler) · Live-Karte · Abfahrten.
- **Hinweis auf neue App-Version** (nur App), **Live-Verfolgung** als Fenster
  über allem, sobald eine Fahrt verfolgt wird.

### Verbindungen
**Formular**
- Von / Nach mit Vorschlägen, ◎ Standort, ☆ Favorit merken, Lieblingsorte
  als Chips, ⇅ tauschen. Geteilte DB-Links lassen sich einfügen.
- Datum, Uhrzeit, „Jetzt“, „als Ankunftszeit“.
- Klasse, Alter (DB-Preise), Umsteigezeit, Gehtempo.
- Ausklapper: **Meine Abos** (CH / DE / AT, mit Hinweisen „Strecke frei“,
  „nur abends“ …), **Verkehrsmittel**, **Nachtzüge** (gesparte Hotelnacht),
  **Über eine bestimmte Stadt** (bis zwei Zwischenhalte), **Lieblingsstrecken**
  (Nerd), **Lieblingszüge** (Nerd).
- Verbindungen suchen, Suche teilen.

**Über der Liste**
- Hinweise (z. B. „5 von 7 Verbindungen mit Echtpreis der DB“).
- **Bestpreise des Tages** (Preis je Abfahrtszeit), darunter **Günstiger an
  einem anderen Tag?** mit Nachbartagen und Buchungsempfehlung samt Grund.
- **Hin & zurück:** Reiter Rückfahrten / Hin & zurück, „Hinfahrt verwerfen“.
- Sortierung, Pendelstrecke, Auf der Karte, Frühere Verbindungen laden.

**Eine Verbindung (zugeklappt)**
- Ab–an, Bahnhöfe mit Gleis, Dauer, Umstiege/direkt, Kilometer.
- Zeitleiste (Balken je Abschnitt).
- Preis (Echtpreis / geschätzt / Spanne), Herkunft des Preises.
- Abzeichen: schnellste, bequemste, umstiegsfrei, „77 % klappt“, „63 %
  pünktlich“, Auslastung, Fußwege, knapper Umstieg, Deutschlandticket,
  Umleitung, Ausfall, Takt, Variante … (rund 20 Sorten).
- Zuglabels (z. B. „EC 196 | Astoro (ETR 610)“).
- Route auf der Karte (aufklappbar), Live verfolgen, Rückfahrt, ☆ Merken.
- Tarife und Bedingungen, Preis für den Schweizer Teil, Buchen bei DB / SBB /
  ÖBB (+ Hinweis „nicht garantiert vorausgefüllt“).

**Streckenverlauf und Details (aufgeklappt)**
- Je Abschnitt: Zeit, Halt, Gleis, Zug mit Gattung/Linie/Fahrzeug, Dauer,
  Zwischenhalte (aufklappbar), Ausstiegsseite, Ausstattung, Bemerkungen.
- **Infos** je Zug als Reiter: Wagenreihung (mit Fahrtrichtung), Zuglauf, Zug
  (Fahrzeug, Zubringer „kommt vermutlich als …“), Pünktlichkeit (7/30 Tage,
  Diagramm), Wetter (mit „ⓘ Infos“), Karte.
- **Umstieg:** Gleis → Gleis, Lageplan mit Ebenen, Laufweg in Schritten,
  stufenfrei, gestörte Aufzüge/Rolltreppen, „hätte an 11 von 14 Tagen
  gereicht“, Rückfallebene (nächster Zug, Alternativen übernehmen).
- Fußwege zwischen Haltestellen, „So ist das gerechnet“.

### Reisen
- **Nächste Reise** groß (in, Gleis, Verspätung, Verfolgen).
- **Wichtig für deine Reisen** (Ausfälle, Gleiswechsel, knappe Umstiege …).
- Gemerkte Reisen nach Tag, kompakte Karte wie in der Liste, Echtzeit-Zeile,
  Route auf der Karte, Live verfolgen, Neu suchen, ✕.
- **Pendelstrecken** (Tage, Uhrzeit, nächste Verbindungen), **Vergangen**.
- Fußnote zur Herkunft der Daten.

### Live-Karte
- „Züge live anzeigen“, Filter Verkehrsmittel, Zugsuche (Nummer + Datum).
- Karte mit Zügen in Pünktlichkeitsfarben, Routen der Suche, Baustellen,
  eigener Standort; Hinweis darunter („105 Züge gerade im Ausschnitt …“).
- **Zug-Fenster:** Name, Richtung, Status, Verfolgen, Pünktlichkeit,
  Meldungen, Halte mit Plan/Ist/Gleis, Verlauf.

### Abfahrten
- Bahnhof (☆), Abfahrt/Ankunft, Uhrzeit, „jetzt“, Anzeigen.
- Filter-Chips: Alle, Fernverkehr, Nahverkehr, Regional, S-Bahn, U-Bahn,
  Tram, Bus.
- Zeilen: Plan/Ist, Linie, Ziel, Gleis, Verspätung, „in 2 min“; aufklappbar
  mit Halten.

### Live-Verfolgung (Fenster)
- Route, Mitfahren (GPS), Benachrichtigen, Karte, Teilen, Stand, ✕.
- Zug mit Echtzeit, Zubringer, Ankunft (erwartet), Gleiswechsel, Anschluss-
  risiko, Fahrgastrechte, Alternativen („früher ankommen“), Halte.

### Dialoge und unten auf der Seite
- **Einstellungen:** Ansicht (Normal/Nerd), Währung, Geräte (Sync-Code),
  Mitteilungen (Erinnerung vor Abfahrt, vor dem Aussteigen).
- **So rechnet train-maxxing:** alle Erklärungen.
- Unten: MVG-Störungen, Große Baustellen im Netz (Liste + Karte).

---

## 2. Gemessen (Handy, 375 × 812)

| Was | Wert |
|---|---|
| Kopf + Reiter, auf jeder Ansicht | ~230 px, gut ein Viertel des Bildschirms |
| Suchformular (Abos offen) | 1846 px hoch |
| Knopf „Verbindungen suchen“ | bei 1926 px – **2,4 Bildschirme** nach unten |
| Erste Verbindung | bei 2649 px – **3,3 Bildschirme** |
| Eine Verbindung, zugeklappt | 470–650 px: kaum mehr als eine je Bildschirm |
| Eine Verbindung, aufgeklappt | bis 1160 px |
| Live-Karte | beginnt etwa in der Mitte des Bildschirms |

| style.css | Wert |
|---|---|
| Schriftgrößen | **43** verschiedene, die meisten zwischen 0,66 und 0,9 rem (0,72 · 0,74 · 0,76 · 0,78 · 0,8 · 0,82 …) |
| Farben | 75 Variablen, daneben **107** Farben direkt im Code |
| Abstände | 113 verschiedene `padding`, 34 `gap` |
| Ecken / Schatten | 16 Radien, 15 Schatten |
| Schriften | Mono **133-mal**, Outfit 7-mal – das Aussehen der Website |
| Klassen | rund 750 |

---

## 3. Was uneinheitlich ist

**Dasselbe, mehrfach gebaut**
- **Halt mit Zeit und Gleis:** viermal eigenständig – `.stop` (Abschnitte),
  `.live__stop` (Verfolgung), `.dep__stop` (Abfahrten),
  `.train-panel__stop` (Zug-Fenster).
- **Zeit Plan/Ist mit Verspätung:** in jeder dieser Familien eigens.
- **Zuglabel:** farbige Pille in den Abschnitten („S8“), schlichter Text in
  den Abfahrten („S1“), Doppelpille in der Karte („EC 196 | Astoro“).
- **Knöpfe:** 13 Klassen (`btn`, `btn--primary`, `btn--ghost`, `live-btn`,
  `save-btn`, `mode-btn`, `seg__btn`, `here-btn`, `map__btn` …). Der
  Hauptknopf sieht in der Suche anders aus als „Anzeigen“ in den Abfahrten
  (dort cyan gefüllt).
- **Umschalter:** mindestens vier Bauarten (Normal/Nerd, Abfahrt/Ankunft,
  Rückfahrten/Hin & zurück, Pünktlichkeit 7/30 Tage).
- **Abzeichen:** rund 20 Sorten `badge--…`, dazu `chip`, `board__chip`,
  `fav-chip`, `abo__tag`, `model__tag`, `map__…-tag` – Farben ohne festes
  System (blau, grau, gelb, grün, rot, violett gemischt).
- **Ausklapper:** „▸ Route auf der Karte“, „Streckenverlauf und Details“,
  „Infos ▾“, „ⓘ Infos“, „3 Zwischenhalte“ – unterschiedliche Zeichen und
  Gewichte.

**Lesbarkeit**
- Viele Beschriftungen in Mono-Großbuchstaben (KLASSE, UMSTEIGEZEIT …), bei
  den Abos sogar ganze Erklärsätze – schwer zu lesen.
- Sehr kleine Schriften (0,66–0,72 rem) für wichtige Angaben.

**Kleinigkeiten, die auffielen**
- Dieselbe Verbindung: 331 km in der Liste, „ca. 270 km“ in den Reisen (dort
  fehlt der Verlauf, bis er nachgeladen ist) – wird auf main behoben.
- „München Hbf Gl.27-36“ ist der Bahnhofsabschnitt, kein doppeltes Gleis –
  im Entwurf aber so setzen, dass Abschnitt und Gleis nicht verwechselt
  werden.
- „Züge live anzeigen“ als Kästchen auf der Live-Karte, obwohl die Ansicht
  genau dafür da ist.

**Einstellungen verstreut**

| Einstellung | heute | Art |
|---|---|---|
| Normal / Nerd, Währung, Sync, Mitteilungen | Dialog Einstellungen | dauerhaft |
| Abos, Alter, Gehtempo, Lieblingszüge, -strecken, Verkehrsmittel, Nachtzug-Wert | im Suchformular | dauerhaft |
| Klasse, Umsteigezeit | im Suchformular | je Suche oder dauerhaft |
| Datum, Uhrzeit, Zwischenhalte | im Suchformular | je Suche |

Das Dauerhafte macht das Formular lang, obwohl man es selten ändert.

---

## 4. Erste Folgerungen (Vorschläge, noch nicht entschieden)

1. **Suche zuerst:** Von, Nach, Wann und der Knopf auf den ersten Bildschirm;
   Dauerhaftes (Abos, Alter, Gehtempo, Lieblingszüge …) in die Einstellungen,
   im Formular nur eine Zeile „Halbtax · 2. Kl. · normal ✎“.
2. **Kompakte Verbindung:** zugeklappt etwa halb so hoch – Zeiten, Dauer,
   Umstiege, Preis, die zwei, drei wichtigsten Abzeichen; der Rest beim
   Aufklappen.
3. **Bausteine statt Einzelbau:** je einmal definiert und überall benutzt –
   Zeit (Plan/Ist), Zuglabel, Gleis, Halt-Zeile, Abzeichen (wenige Stufen:
   neutral, gut, Achtung, schlecht), Knopf (Haupt-, Neben-, Text-, Symbol-
   knopf), Umschalter, Ausklapper, Karte (Kasten), Dialog, Kartenrahmen.
4. **Maßstäbe:** etwa 6 Schriftgrößen, eine Abstandsreihe (4/8/12/16/24/32),
   3 Radien, 3 Schatten, Farben nur über Variablen mit Bedeutung.
5. **Schrift:** Mono nur noch für Zahlen (Zeiten, Gleise, Preise), sonst eine
   gut lesbare Schrift; keine Großbuchstaben für Sätze.
6. **Kopf kleiner** auf dem Handy, Reiter unten oder als feste Leiste; Live-
   Karte über die ganze Höhe.

## 5. Offene Fragen an dich

- **Eigenständig heißt:** eigene Farbe als Erkennungszeichen? Welche Richtung
  – ruhig/sachlich (wie eine Bahn-App), technisch/„nerdig“, oder freundlicher?
- **Hell und dunkel** beide gleichwertig, oder eines als Hauptdesign?
- **Normal/Nerd** behalten, oder Nerd-Angaben einfach eingeklappt zeigen?
- **Desktop:** Liste und Karte nebeneinander, oder wie heute untereinander?
- **Kopf:** „← Hauptseite“ und Unterzeile behalten (Verbindung zur Website),
  oder in der App ganz weglassen?

---

## 6. Abgleich: jede Funktion und ihr Platz in v2.0

Regel: **Nichts fällt weg.** Was heute geht, geht auch in 2.0 – sonst wäre
es ein Rückschritt. „Entwurf“ heißt: in `entwurf.html` schon zu sehen;
„bleibt“ heißt: wird mit den neuen Bausteinen umgebaut, Inhalt und
Verhalten wie heute.

### Suche
| Funktion | in v2.0 | Stand |
|---|---|---|
| Von/Nach, Vorschläge, Standort, Favoriten, Tauschen, DB-Link einfügen | Suchkasten | Entwurf (Teile), Rest bleibt |
| Datum, Uhrzeit, Jetzt, als Ankunftszeit | Suchkasten / Optionen | Entwurf |
| Klasse, Abos, Alter, Gehtempo | Zeile „2. Kl. · Halbtax …“ → Ändern (Einstellungen) | Entwurf |
| Umsteigezeit, Verkehrsmittel, Zwischenhalte (2), Nachtzug-Wert | „Optionen“ im Suchkasten | Entwurf |
| Lieblingszüge, Lieblingsstrecken (Nerd) | Optionen, nur mit Nerd-Angaben | Entwurf |
| Suche teilen | Teilen-Knopf im Kopf der Liste | bleibt |

### Über der Liste
| Funktion | in v2.0 | Stand |
|---|---|---|
| Hinweise („5 von 7 mit Echtpreis“) | Zeile über der Liste | bleibt |
| Bestpreise des Tages | Streifen „Günstigste Abfahrt am Tag“ | Entwurf |
| Günstiger an einem anderen Tag? + Buchungsempfehlung mit Grund (Feiertage) | Kasten mit Tagessäulen und Tipp | Entwurf |
| Hin & zurück (Rückfahrten / beide), Hinfahrt verwerfen | Umschalter über der Liste, sobald eine Hinfahrt gewählt ist | bleibt |
| Sortierung | Umschalter Abfahrt/Preis/Dauer (+ Empfehlung) | Entwurf |
| Frühere / spätere Verbindungen, Pendelstrecke, Auf der Karte | Leiste über der Liste, „Spätere“ am Ende | Entwurf (Teile) |

### Verbindung
| Funktion | in v2.0 | Stand |
|---|---|---|
| Zeiten mit Verspätung, Dauer, Umstiege, Kilometer, Gleis + Abschnitt | Kopf der Karte | Entwurf |
| Preis (Echtpreis/geschätzt/Spanne) und Herkunft | rechts im Kopf | Entwurf |
| Zeitleiste der Abschnitte | Balken | Entwurf |
| Abzeichen (schnellste, bequemste, klappt %, pünktlich %, Auslastung, Fußwege, knapper Umstieg, D-Ticket, Umleitung, Ausfall, Takt …) | 4 Stufen: neutral/gut/Achtung/schlecht | Entwurf (Teile), alle bleiben |
| Fahrzeug, km, Komfort (Nerd) | Nerd-Zeile oder „Mehr“ | Entwurf |
| Route auf der Karte | in der aufgeklappten Verbindung | Entwurf |
| Live verfolgen, Rückfahrt, Merken | Knöpfe | Entwurf |
| Tarife und Bedingungen, Preis für den Schweizer Teil, Buchen bei DB/SBB/ÖBB | Ausklapper und Knöpfe | Entwurf |
| Halte, Zwischenhalte („x Halte“), Ausstiegsseite, Ausstattung, Bemerkungen | Halt-Linie | Entwurf (Teile) |
| Infos je Zug: Wagenreihung (Fahrtrichtung), Zuglauf, Zug/Zubringer, Pünktlichkeit 7/30, Wetter, Karte | Reiter im Kasten | Entwurf |
| Umstieg: Lageplan mit Ebenen, Laufweg in Schritten, stufenfrei, gestörte Aufzüge, Einschätzung, Rückfallebene | Umstiegskasten | Entwurf |
| So ist das gerechnet | Textknopf | bleibt |

### Reisen, Live, Karte, Abfahrten, Einstellungen
| Funktion | in v2.0 | Stand |
|---|---|---|
| Nächste Reise, Wichtig für deine Reisen, Liste nach Tag, Pendelstrecken, Vergangen | Reiter Reisen | Entwurf (angedeutet), bleibt |
| Live-Verfolgung: Echtzeit, Zubringer, Ankunft, Gleiswechsel, Anschlussrisiko, Fahrgastrechte, früher ankommen, GPS, Benachrichtigen, Teilen | Ansicht „Unterwegs“ | Entwurf |
| Live-Karte: Filter, Zugsuche, Züge in Pünktlichkeitsfarben, Baustellen, Standort, Zug-Fenster | Reiter Live-Karte, Karte über die ganze Höhe | Entwurf (angedeutet), bleibt |
| Abfahrten: Bahnhof, Ab/An, Zeit, Filter-Chips, Zeilen mit Halten | Reiter Abfahrten | Entwurf |
| Einstellungen: Modus, Währung, Sync, Mitteilungen – dazu neu Abos, Alter, Gehtempo | Dialog Einstellungen | bleibt |
| So rechnet train-maxxing, MVG-Störungen, große Baustellen | ⓘ, unten in der Liste | bleibt |
| Neue App-Version, Updater | wie heute | bleibt |
