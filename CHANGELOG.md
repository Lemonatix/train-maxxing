# Änderungen

## Nächste Version

- **Seltener „Zu viele Anfragen“**: Die Preise für andere Tage, Wetter,
  Pünktlichkeit und Wagen-Tipp zählen weniger stark ins Anfragelimit.
- Die Abfrage für den Zeitraffer ist jetzt auch auf dem Server weg.

## 2.0.2 (Januar 2027)

Vor allem Laufwege im Bahnhof und Linien auf der Karte. Apps ab 2.0 holen sich
die neue Oberfläche beim Start selbst, eine APK gibt es trotzdem.

Vom Server und damit schon in 2.0.1: die Laufwege, Treppen und Ausstiegsseiten
und die Preisauskunft der SBB. Der Rest kommt mit dem Update.

- **Gegenzug**: Derselbe Zug steht nur noch einmal in der Liste. Die S3 nach
  Karlsruhe war dreimal da, weil die Auskunft ihre Zugteile einzeln führt.
- **„Benachrichtigen“ auf dem iPhone**: Der Knopf ist auch in Safari zu sehen und
  erklärt, dass es dafür die App auf dem Home-Bildschirm braucht. Vorher fehlte
  er dort ohne ein Wort.
- **Karten bleiben beim Scrollen gleich groß.** Im Handybrowser wuchs und
  schrumpfte die Live-Karte, wenn die Adressleiste ein- oder ausklappte. In der
  App gibt es die Leiste nicht, dort war es nie zu sehen.
- **Genauere Linien auf der Karte**: Nennt die Auskunft für eine Regionalstrecke
  nur ein paar Punkte (Ulm–Friedrichshafen: 18 auf 102 km), läuft die Linie jetzt
  über die echten Gleise aus OpenStreetMap statt querfeldein.
- **Laufwege**: Baden (CH) nimmt die Rampe am südlichen Ende von Gleis 4/5 und
  läuft nicht mehr außen herum. Eine Treppe mit Absätzen zählt als eine Treppe,
  das ändert Wege in Köln, Berlin, Darmstadt und weiteren. Rampen heißen „Rampe“.
- **Fehlende Treppen, Rampen und Aufzüge** an 21 Bahnhöfen ergänzt. In Wörgl und
  Heidelberg führten viele Wege nur über die Aufzüge; „Ohne Treppen“ gibt es
  jetzt auch in Fulda, Ingolstadt, Klagenfurt, Villach, Brig, Thun und weiteren.
- **Schweizer Preise**: Die Anfrage an die Preisauskunft ist berichtigt („OJP
  Fare: HTTP 400“). Bei Fahrten ganz in der Schweiz steht der Preis der SBB jetzt
  in Franken beim Tarif der DB, statt als zweiter Bereich mit anderem Betrag.
- Die Preise klappen beim Antippen der Zeile auf, ohne Haken davor.
- **Infos zum Zug**: Die Reiterleiste springt auf dem Handy nicht mehr nach ganz
  links, wenn man „Wetter“ oder „Karte“ antippt.
- **Laufwege in der Mitte des Bahnsteigs**: In Kopfbahnhöfen wie Frankfurt,
  München, Leipzig und Wiesbaden lief der Weg oft an der Kante entlang, sogar am
  Gleis gegenüber. Auch Osnabrück, Wörgl, Graz und St. Pölten sind berichtigt.
- **Ausstieg links oder rechts** stimmt jetzt in Salzburg, St. Pölten, Innsbruck,
  Graz und Wien Meidling. Dort war an 13 Gleisen die falsche Seite genannt.
- **RE 8 Würzburg–Stuttgart**: Die Linie auf der Karte machte hinter Heilbronn
  einen Abstecher Richtung Heidelberg mit einem Strich quer durchs Land. Solche
  Fehler der Auskunft fallen weg, stattdessen gilt der Weg auf den Gleisen.

## 2.0.1 (Dezember 2026)

Das erste Update, das sich die App ab 2.0 selbst holt: Beim Start lädt sie die
neue Oberfläche im Hintergrund und zeigt sie nach dem nächsten Wechsel in den
Hintergrund. Eine neue APK braucht es nicht, es gibt sie trotzdem.

Vom Server und damit schon in 2.0: die gleichzeitige Abfrage von Fahrplan und
Preisen, die gepackten Suchergebnisse, die Wagenreihung ab Basel SBB und Zürich
HB und die neuen Orte aus dem Fenster. Der Rest kommt mit dem Update.

- **Baustellen auf der Live-Karte**: eigener Umschalter „Züge | Baustellen“ mit
  Karte, vollständiger Liste je Land und Suche. Der Kasten unter den
  Verbindungen ist weg, der Zeitraffer auch.
- **Störungen für 17 Städte** statt nur München, im Reiter Abfahrten unter
  „Störungen“, mit Suche nach Linie oder Haltestelle: München, Stuttgart,
  Karlsruhe, Freiburg, Mannheim/Heidelberg, Ulm, Augsburg, Nürnberg, Dresden,
  Düsseldorf, Duisburg, Essen, Bochum, Dortmund, Wuppertal, Wien und Linz.
- **Schnellere Suche**: „Umstieg hätte an 13 von 14 Tagen gereicht“ wird erst
  geladen, wenn man den Streckenverlauf öffnet. Vorher holte jede neue Suche
  dafür bis zu 108 Dateien, das dauerte oft länger als alles andere zusammen.
  Fahrplan (ÖBB) und Preise (DB) werden jetzt gleichzeitig gefragt.
- **Weniger Daten**: Suchergebnisse, CSS und JavaScript kommen gepackt an –
  beim ersten Laden rund 0,5 statt 1,5 MB.
- **Aus dem Fenster**: Der Rheinfall fehlte, wie alle Wasserfälle. Neu sind auch
  Denkmäler, Inseln, Industriedenkmäler, Felsen, Stadttore und evangelische
  Kirchen, etwa das Völkerschlachtdenkmal, die Mainau und das Grossmünster.
  Überlange Namen sind gekürzt.
- **Umstieg**: Der Kasten ist neutral, Farbe hat nur noch der Balken.
- **„Was, wenn der Zug später kommt?“** nennt bis zu drei nächste Verbindungen
  mit allen Zügen und Zielen, jede übernehmbar. Gesucht wird ab der verspäteten
  Ankunft: Bei viel Verspätung stand sonst nur noch ein RE da, obwohl danach ein
  ICE fährt.
- **Abgleich**: Ansicht (Normal/Nerd), Klasse, Alter, Umstiegszeit, Gehtempo,
  Verkehrsmittel, Währung, Vorlauf der Mitteilungen und die Nerd-Regler gelten
  jetzt auf allen verbundenen Geräten.
- **Wagenreihung** von ICE ab Basel SBB und Zürich HB, mit Triebzugnummer.
- **Gegenzüge** heißen „RB26 nach …“ statt „RB RB26“ oder „DBS S1“.
- Der Wagen-Tipp steht nur noch im Reisebegleiter, der Haken zum Aufklappen
  links vor dem Text und der Stand der Daten unter „Wichtig für deine Reise“.
- Beim Laden blitzen die Knöpfe Normal und Nerd nicht mehr auf.

## 2.0 (Dezember 2026)

Neues Aussehen, neue Adresse und der Reisebegleiter. Im Browser gilt alles
sofort auf train-maxxing.de, in der App erst mit diesem Update: Bis 1.7.3
bringt sie ihre eigene Oberfläche mit und fragt die alte Adresse. Ab 2.0 kann
sie neue Oberflächen selbst nachladen, ohne neue APK.

- **Neues Aussehen**: dunkel als Standard, Rot als Hauptfarbe, eigenes
  Symbol. Die Reiter liegen am Handy unten, am Computer steht die Karte neben
  den Verbindungen. Hell gibt es weiterhin über das Symbol oben.
- **Eigene Adresse**: train-maxxing.de. Die alte Adresse bleibt für die App
  bis 1.7.3 erreichbar.
- **Wagen-Tipp**: Am Streckenverlauf und im Begleiter steht, welcher Wagen
  beim Aussteigen an der Treppe hält. Beim Umsteigen ist es die Treppe zum
  nächsten Gleis, vor dem Einsteigen steht dabei, in welchem Abschnitt dieser
  Wagen wartet. Wo die Lage nur geschätzt ist, steht „Etwa“ davor.
- **Wagenreihung in den Niederlanden und Belgien**, in der Schweiz auch für
  S-Bahn, RB und weitere Bahnen (BLS, SOB, Thurbo, RhB, Zentralbahn).
- **Geld zurück**: Ab 60 Minuten Verspätung am Ziel steht im Reisen-Tab, wie
  viel es gibt (25 %, ab zwei Stunden 50 %), mit allen Angaben für den Antrag
  zum Kopieren und der Frist. Kennt die App die echte Ankunft nicht, lässt sie
  sich unter „Später angekommen?“ eintragen.
- **Preisalarm** an gemerkten Reisen: Wunschpreis eintragen, und es kommt eine
  Benachrichtigung, sobald die DB diese Verbindung dafür anbietet.
- **Stern an der verfolgten Fahrt**: Im Reisen-Tab lässt sie sich auch nach dem
  Start der Verfolgung noch merken.
- **Live-Karte weit herausgezoomt**: Bis zu 16 Abfragen gingen gleichzeitig
  raus, daran brach der Server oft ab (Fehler 500). Jetzt sind es höchstens
  vier. Der deutsche Fahrplan braucht außerdem viel weniger Speicher.
- **Nach einem Update** nimmt der Browser immer alle neuen Dateien. Fehlte auf
  dem Server die `.htaccess`, mischte er alte und neue, und die App startete
  nicht.
- **Verfolgte Fahrt auf allen Geräten**: Mit demselben Sync-Code läuft die
  Live-Verfolgung überall mit. Die zuletzt gestartete gilt, und Beenden wirkt
  auf allen Geräten. Offene Geräte gleichen jetzt jede Minute ab.
- **Reisebegleiter am Rand**: Ein kleiner Knopf in jedem Tab, solange eine
  Fahrt verfolgt wird. Er sagt schon zugeklappt, was als Nächstes kommt, und
  klappt seitlich auf:
  - *Jetzt*: sitzen bleiben, aussteigen, zu Gleis 12. Ist der Anschluss weg
    oder fällt der Zug aus, stehen die Alternativen gleich darunter und
    lassen sich dort übernehmen. Beim Umsteigen zeigt der Anschluss-Radar, wo der
    nächste Zug gerade ist und wie viel Luft bleibt. Mit eingetragener
    Wagennummer steht der Abschnitt dabei. Ist die Wagenreihung bekannt, wählt
    man den Wagen aus der Liste, für jeden Zug der Reise einzeln.
    Nach der Ankunft erscheint dort die Umstiegskarte mit dem Weg zum Gleis.
  - *Fenster*: Schlösser, Berge und Bauwerke an der Strecke, links oder rechts,
    dazu die Brücken, über die man selbst fährt (Filstalbrücke). Der Name
    steht im Bild.
  - *Tacho*: Tempo aus dem GPS, Höhenprofil, Tunnel. Im Tunnel läuft das Gleis
    gestrichelt unter dem Berg durch, darunter steht, wie viele es sind.
  - *Gegenzug*: welcher Zug einem wann entgegenkommt.
- **Abholmodus**: Beim Teilen „Holt mich ab“ wählen. Wer den Link öffnet, trägt
  ein, von wo er kommt, und sieht, wann er losfahren muss. Die Zeit wandert
  mit der Verspätung.
- **Rückblick und Sammlung** im Reisen-Tab: Karte, Kilometer, Länder und
  Verspätung eines Jahres, als Bild zum Teilen, dazu die gefahrenen
  Baureihen. Läuft im Abgleich mit und bleibt, wenn Reisen verschwinden.
- **„Was, wenn der Zug später kommt?“** an jedem Umstieg: Regler für die
  Verspätung, mit nächster Verbindung und neuer Ankunft.
- **„Wie weit komme ich?“** in der Suche, solange kein Ziel gewählt ist:
  erreichbare Bahnhöfe in 1 bis 6 Stunden. Ein Tipp setzt das Ziel.
- **Zeitraffer** auf der Live-Karte: der Fernverkehr eines Tages in
  anderthalb Minuten.
- **Aufzug-Meldungen nur vom eigenen Ein- und Ausstieg**: Bei Stuttgart – München stand
  unter „Wichtig für deine Reise“ ein Aufzug in Hagen, weil der ICE vorher dort
  hielt. Die DB schreibt den Ort nur in den Text, deshalb wird er jetzt dort
  gelesen. Störungen weiter vorn bleiben stehen, sie machen den Zug auch hier
  spät. Ein Aufzug gilt außerdem nicht mehr als Verspätungsgrund.
- **Grund steht bei der Verspätung**: „ICE 514: +14 min – Behördliche Maßnahme“
  statt zweier Zeilen. Etliche Gründe der DB kannte die App nicht als solche.
- **Datum tippen nur mit Ziffern**: erst Tag, dann Monat, dann Jahr, die Punkte
  kommen von selbst. Buchstaben und Tage oder Monate, die es nicht gibt, nimmt
  das Feld nicht an. Auch die Uhrzeit nimmt keine Buchstaben mehr.
  Am Handy öffnet ein Tipp aufs ganze Feld die Auswahl, ohne Tastatur.
- **Größere Favoriten-Sterne am PC**, im Feld und in der Vorschlagsliste.
- **Schweizer IR und IC mit ihrer Linie**: „IR 37“ statt „IR 2287“, wie am
  Bahnsteig. HAFAS kennt nur die Zugnummer; die Linie kommt aus den Ist-Daten
  von opentransportdata.swiss (`data/ch_lines.json`, einmal je Fahrplanjahr mit
  `bin/build_ch_lines.py` neu). Die Zugsuche findet beides.
- **Zugfenster der Live-Karte mit denselben Zeiten wie die Verfolgung**: Es
  fragte nur die ÖBB, die Verfolgung auch DB und SBB. Jetzt nutzen beide
  dieselbe Abfrage und dieselbe Anzeige (an und ab, Plan und erwartet), und
  das offene Fenster frischt sich alle 30 Sekunden auf.
- **Verspätung Schweizer Züge aus dem Ausland**: Die S 36 aus Waldshut stand
  grau auf der Karte. Zugeordnet wird jetzt auch über Ziel, Linie und
  Zugnummer - vorher konnten zwei Züge mit derselben Startminute und
  demselben Ziel verwechselt werden.
- **Reise beendet**: Nach der gemeldeten Ankunft steht das fünf Minuten lang
  da, dann hört die Verfolgung auf und die gemerkte Reise rutscht von selbst
  nach „Vergangen“. Ohne Echtzeit bleibt es bei 20 Minuten.
- **Der Zug in der Halteliste steht, wo er wirklich ist**: Der rote Punkt
  klebte immer direkt vor dem nächsten Halt, auch gerade erst abgefahren.
  Jetzt wandert er mit der gefahrenen Strecke, am Bahnsteig steht er auf dem
  Halt.
- **Erwartete Zeit an jedem Halt**: Die Live-Verfolgung zeigt neben dem Plan
  immer die erwartete Zeit, auch wenn sie gleich ist. Zu früh steht in Grün:
  ÖBB und bahn.de melden dann „pünktlich“, die Prognose kommt deshalb von
  der Tafel der DB, bis drei Stunden voraus (`DbApi::expectedArrivals()`,
  Schlüssel nötig). Vergangene Halte werden nachgetragen, auch wenn man die
  Verfolgung erst später öffnet.
- **Basel SBB**: Hält ein Zug nur dort in der Schweiz, kommt die erwartete
  Ankunft jetzt von der SBB. Die ÖBB meldete die abweichende Planzeit der
  SBB als Verspätung („+6“). Planen SBB und DB verschieden, zählt nur die
  Verspätung gegen den eigenen Plan der SBB.
- **Der verfolgte Zug fährt fließend über die Karte**: Der Punkt bewegt
  sich in jedem Bild ein Stück entlang der Strecke, statt alle 15 bis 30
  Sekunden zu springen (neben der Verfolgung jede Sekunde). Neue Meldungen
  rechnet er sanft ein. Gezeichnet wird dabei nur der Punkt, nicht mehr die
  ganze Karte (`live/glide.js`, `RouteMap.moveTracked()`).
- **Mitfahren (GPS) im Gleichlauf**: Zug, eigener Standort und Ausschnitt
  bewegen sich gemeinsam, zwischen zwei Messungen mit dem gemessenen Tempo.
  Wer die Karte selbst verschiebt, wird erst nach acht Sekunden zurückgeholt.
- **Linie der Live-Verfolgung ohne graue Punkte**: An den Nähten zwischen
  zwei Halten lagen zwei halb durchsichtige Stücke übereinander.
- **Zugfenster der Live-Karte**: An den Halten steht nur noch die Ankunft, am
  Start die Abfahrt, dargestellt wie die Zwischenhalte der Verbindungen. An
  und ab zeigt weiter die Live-Verfolgung.
- **Verfolgter Zug auf der Karte**: ein roter Pfeil mit weißem Rand, der in
  Fahrtrichtung zeigt - auch bei geschätzter Position, herausgezoomt kleiner. Am Bahnhof wartend
  ist er ein Punkt und wird mit der Abfahrt zum Pfeil.
- **Geteilte Fahrt öffnet im Reisen-Tab**: Wer den Link aus der
  Live-Verfolgung öffnet, landet direkt dort, wo die Verfolgung steht -
  auch der Hinweis, dass die Fahrt schon angekommen ist, erscheint dort.
- **Halte der verfolgten Fahrt auf der Karte**: Start, Ziel, Umstiege und
  alle Halte der Fernzüge stehen als Punkte mit Namen auf der Linie. S-Bahn,
  U-Bahn, Tram, Bus und Regionalzüge zeigen ihre Zwischenhalte, sobald sie
  auf dem Bildschirm genug Abstand haben: auf einer kurzen Fahrt gleich, als
  Zubringer zum ICE erst beim Hineinzoomen (`trackedStops()`).
- **Zug und Zuglauf in einem Reiter**: In den Infos zu einem Zug stehen
  Fahrzeug (samt Herkunft der Angabe), Auslastung, Komfort (Nerd-Modus) und
  Ausstattung jetzt oben im Zuglauf - sofort, während der Lauf noch lädt.
  Der eigene Reiter „Zug" bleibt nur, wo die Quelle keinen Lauf kennt.
- **Gemerkte Reisen in den Kalender**: „In den Kalender" an jeder
  kommenden Reise lädt eine `.ics`-Datei — Abfahrt bis Ankunft als ein
  Termin, Gleis im Ort, jeder Zug mit Gleisen in der Beschreibung. Geht ohne
  Server und offline (`ics.js`).
- **Schweizer Adressen auch ohne DB**: Fällt die DB aus, schlug die ÖBB für
  „Dorfstrasse 5 Wädenswil" Going am Wilden Kaiser vor. Dann fragt die
  Ortssuche transport.opendata.ch, mit dem Ort nach vorn gestellt
  („Zürich, Bahnhofstrasse 1" — nur so findet die Schnittstelle die Adresse
  exakt). Bei erreichbarer DB keine einzige zusätzliche Anfrage.
- **Zürcher Stadtfahrten mit Prognose**: Die DB kennt die Zürcher Trams,
  aber ohne jede Prognose, und Bellevue → Stadelhofen fand weder sie noch
  HAFAS. Liegen Start und Ziel als Schweizer Halte höchstens 30 km
  auseinander, fragt die Suche zusätzlich transport.opendata.ch: gleiche
  Fahrten behalten Preis und Kennung der DB und bekommen Prognose und Kante
  dazu, fehlende kommen hinzu (`CityTrips::complement()`). Eine Minute
  gemerkt; Zürich – Bern und alles mit Adresse fragen dort nicht.
- **Kein „Durch Abo gedeckt" mehr ohne Abo**: Eine Fahrt unter einem halben
  Kilometer (eine Haltestelle Tram) kostete 0 € und galt als gedeckt. Jetzt
  gilt der Mindestpreis; mit GA bleibt sie frei.
- README „Bekannte Grenzen" neu geprüft: Schweizer Adressen findet die DB
  längst selbst, Halbtax und reine Schweizer Strecken haben mit
  OJP-Fare-Schlüssel den Preis der SBB, und eine geöffnete U-Bahn zeigt ihre
  Verspätung. Stadtfahrten gibt es nicht nur in München, sondern überall,
  wo die DB den Nahverkehr kennt — Freiburg etwa samt Echtzeit und
  Live-Verfolgung.

### Behoben

- Gemerkte Reisen zeigen dieselben Kilometer wie die Trefferliste statt einer
  Schätzung („ca. 270 km“ statt 331 km): die Länge der Züge wird beim Merken
  festgehalten, ältere Reisen bekommen sie einmal nachgeladen.
- **Datenschutz und Impressum** ganz unten auf jeder Ansicht, der Datenschutz
  aufklappbar und direkt unter `#datenschutz`.
- **Schrift vom eigenen Server** statt von Google.
- **Keine Ortung über die IP-Adresse mehr**: Lieferte der Browser keinen
  Standort, fragte die Karte einen fremden Dienst nach der ungefähren Stadt.
  Jetzt steht dort, warum es nicht geht.

## 1.7.3 (Dezember 2026)

Vom Server und damit auch für ältere Apps: die Laufwege in 17 weiteren
Bahnhöfen, rechtwinklig gezeichnet und mit Rolltreppen nur in Fahrtrichtung,
die richtigen Zubringer bei „Kommt vermutlich als …“, die feineren Linien
langer Strecken und Züge, die im Bahnhof Kopf machen. Mit dem Update kommen
die Fahrtrichtung in der Wagenreihung, der Reiter „Karte“ beim Zug, „Route
auf der Karte“ an jeder Verbindung und gemerkten Reise, der zweite
Zwischenhalt, „Günstiger an einem anderen Tag?“, die Knöpfe Fernverkehr und
Nahverkehr bei den Abfahrten, „Gl. 2“ statt „Gl. Gleis 2“ und die
Wetter-Infos.

### Neu

- Fahrtrichtung in der Wagenreihung: ein Pfeil über dem Zug zeigt, zu
  welchem Sektor er abfährt. In Kopfbahnhöfen (München, Stuttgart,
  Frankfurt, Leipzig, Wiesbaden, Kiel, Hamburg-Altona) steht sie fest - der
  Zug fährt vom Prellbock weg. Sonst kommt sie aus der Lage der
  Sektorschilder in OpenStreetMap und dem Streckenverlauf, also nur dort,
  wo die Schilder erfasst sind (etwa Mannheim, Köln, Hannover, Karlsruhe,
  nicht Berlin).
- In den Infos zu einem Zug ein Reiter „Karte“ mit genau der Strecke dieses
  Zuges.
- „Route auf der Karte“ steht jetzt an jeder Verbindung, nicht erst an der
  angetippten - auch an den gemerkten Reisen im Reiter „Reisen“.
- Genauere Routen auf der Karte: lange Strecken folgen den Gleisen jetzt so
  fein wie kurze, und Verbindungen ohne mitgelieferten Verlauf bekommen ihn
  für alle angezeigten Treffer nachgeladen statt nur für den gewählten.
- Ein zweiter Zwischenhalt bei „Über eine bestimmte Stadt“: die Route führt
  in dieser Reihenfolge über beide.
- „Günstiger an einem anderen Tag?“ ersetzt den Knopf „Flexibel? Andere
  Tage vergleichen“: Die Preise der Nachbartage laden von selbst, sobald man
  hinscrollt, und darunter steht eine Empfehlung, wann man am besten bucht,
  mit kurzer Begründung.
- Abfahrten: Knöpfe „Fernverkehr“ und „Nahverkehr“ (alles außer
  Fernverkehr) neben Alle, S-Bahn, Tram …
- Laufwege beim Umsteigen in Baden (CH).
- Laufwege beim Umsteigen in 16 weiteren Bahnhöfen: Hamburg Hbf, Würzburg,
  Bonn, Wien Hbf, Wien Westbahnhof, St. Pölten, Villach, Klagenfurt, Bregenz,
  Feldkirch, Biel, Thun, Spiez, Brig, Zug und Lugano.

### Behoben

- „Gl. Gleis 2“: Liefert eine Auskunft das Gleis schon mit Wort (Garching,
  U6), steht jetzt nur noch „Gl. 2“ da.
- „Günstiger an einem anderen Tag?“: Statt „ab 44 € – 23 € günstiger“
  (las sich wie eine Rechnung) steht da „ab 44 €, 23 € weniger als an
  deinem Reisetag“. Als Grund kommen jetzt auch Feiertage vor: rund um
  Weihnachten, Ostern oder Pfingsten sind die Sparpreise schneller weg, am
  Feiertag selbst länger da.
- Wetter: Die Quelle steht jetzt unter „ⓘ Infos“, dazu warum zwei nahe
  Halte ein paar Grad auseinanderliegen können (Stadt- gegen
  Stadtrandstation).

- Die Enden der Züge in der Wagenreihung haben eine abgerundete Spitze
  statt einer Pillenform; der Satz unter der Reihung nennt den Sektor, der
  wirklich links steht (in Stuttgart Hbf ist das G, nicht A).
- Das Nebel-Symbol im Wetter ist ein eigenes Bild statt des Emojis, das auf
  manchen Handys als leeres Quadrat erschien.
- Klasse und Alter sind so hoch wie Datum und Uhrzeit daneben.
- Laufwege am Bahnsteig: Der Weg vom Zug zur Treppe zählt bei der Wahl des
  Abgangs mit - vorher nahm die Suche mitunter die Treppe am anderen Ende
  des Bahnsteigs (in Berlin Hbf bis zu 490 m kürzer).
- „Kommt vermutlich als …“: Ein ICE kommt nicht mehr als IC an (ICE 1064
  „als IC 2044 aus Hannover“). Zubringer müssen dieselbe Art Fahrzeug sein:
  ICE nur aus ICE, IC/EC aus IC/EC, Railjet aus Railjet.
- Laufwege nehmen Rolltreppen nur noch in ihrer Fahrtrichtung - in Basel
  SBB ging es an Gleis 4 die Abwärts-Rolltreppe hinauf.
- Laufwege am Bahnsteig laufen gerade und rechtwinklig: Die Richtung der
  Gleise ist jetzt über den ganzen Bahnsteig gemittelt statt an einer
  Stelle gemessen (in Karlsruhe bis zu 12 Grad daneben), und nach einer
  Treppe geht es geradeaus weiter statt mit kleinem Versatz.
- Laufwege werden mit rechten Winkeln gezeichnet: geradeaus, dann um 90
  Grad - leichter zu lesen als die schrägen Stücke aus der Karte. Nur
  sehr lange schräge Gänge bleiben schräg; kleine Kehren hin und zurück
  fallen weg. Gilt jetzt auch an Bahnhöfen ohne bekannte Gleisrichtung.
- Nach einer Korrektur an einem fest hinterlegten Bahnhof zeigte die Karte
  bis zu einer Woche lang die alten Gleispunkte und zog eine Linie dorthin.
- Züge, die in einem Bahnhof Kopf machen (etwa die S 36 in Koblenz CH),
  endeten auf der Karte vor dem Bahnhof.

## 1.7.2 (Dezember 2026)

Vom Server und damit auch für ältere Apps: die Gründe für Verspätungen,
die Live-Karte der Niederlande, die U-Bahn-Gleise in München, das Fahrzeug
je Wochentag und aus der Wagenreihung, die Baustellen in der Schweiz, die
Live-Karte über Süddeutschland und die Laufwege am Bahnsteig samt
Meterangabe. Mit dem Update kommen die Altersgruppe in den Einstellungen,
die hellere Karte und die ganzen Ebenen im Lageplan, die Abos und der Kopf
auf dem Handy, das Nebel-Symbol, das Verfolgen verspäteter Züge, der
Komfortwert nur einmal und die Wiederholung, wenn der Server kurz
überlastet ist.

### Neu

- **Alter in den Einstellungen:** Von 15 bis 26 und ab 65 Jahren hat die
  DB eigene Sparpreise. Suche, Bestpreise und Tarife fragen jetzt mit der
  eingestellten Altersgruppe.
- **Gründe für Verspätungen:** Nennt der Zuglauf keinen Grund, holt die
  Live-Verfolgung ihn ab fünf Minuten Verspätung von der Abfahrtstafel
  („Verspätetes Personal aus vorheriger Fahrt“). Ebenso in „Wichtig für
  deine Reisen“.
- **Live-Karte Niederlande:** Die Züge sind sofort in Pünktlichkeitsfarben
  eingefärbt, statt bis zum Antippen grau zu bleiben. Die Daten kommen
  jetzt aus dem offenen Echtzeit-Feed von OVapi.

### Behoben

- **Abos auf dem Handy:** In älteren Android-WebViews rutschte
  „Verkehrsmittel“ in die Österreich-Gruppe der Abos. Die Gruppen stehen
  jetzt sauber untereinander.
- **Wetter bei Nebel:** das Symbol kam auf Android als Kästchen an. Nebel
  ist jetzt 🌁, und alle Wettersymbole nennen die Emoji-Schriften des Geräts
  ausdrücklich.
- **Bahnhofspläne:** Karlsruhe Hbf und Stuttgart Hbf öffneten auf Ebene 0,
  obwohl die Gleise auf +1 liegen. Der Plan öffnet jetzt die Ebene mit den
  meisten Gleisen. Der Weg von Gleis 9 zu Gleis 2 in Stuttgart hat keinen
  Haken mehr. Auf einer Ebene über der Straße bleibt die Karte jetzt hell:
  Die Gleishalle sieht man von oben, abgeblendet waren die Gleise auf +1
  kaum zu erkennen. Nur unter der Erde tritt die Karte zurück.
- **U-Bahn-Gleise:** Für Verbindungen, die mehr als drei Stunden in der
  Zukunft liegen, fehlten in München die Gleise der U-Bahn. Sie kommen
  jetzt aus der Verbindungsauskunft der MVG.
- **Fahrzeug je Wochentag:** Die gelernte Baureihe gilt jetzt je Tagesart
  (Mo–Fr, Sa, So). Der ICE 594 stand für den nächsten Dienstag als ICE 1,
  weil er an einem Sonntag so gefahren war. Was die Wagenreihung gerade
  zeigt, lernt die Suche sofort mit.
- **Verspätete Züge verfolgen:** Ein Zug aus der Zugsuche oder von der
  Karte, der nach Plan schon angekommen war, aber noch fuhr (ICE 1214 mit
  32 Minuten), ließ sich nicht verfolgen: Das Fenster ging gar nicht erst
  auf. Die Verfolgung kennt jetzt die erwartete Ankunft. Für Züge, die
  wirklich angekommen sind, gibt es den Knopf nicht mehr.
- **Live-Karte über Süddeutschland:** Mit Schweiz und Elsass im Bild
  reichte der Speicher des Servers manchmal nicht, die Karte blieb leer.
  Die Echtzeit-Feeds werden jetzt nacheinander gelesen und gleich wieder
  freigegeben.
- **Komfort nur einmal:** Im Nerd-Modus stand der Komfortwert auch in
  der Zeile mit Gattung und Fahrzeit jedes Zuges. Er steht jetzt nur noch in
  der Fahrtinfo des Zuges und als Abzeichen für die ganze Verbindung.
- **Zwischenebenen im Lageplan:** Ebenen wie 0.2, 0.3, 0.5 und 0.7 (Rampen
  und Podeste in Erfurt und Stuttgart) stehen nicht mehr einzeln im
  Umschalter. Sie zählen zur nächsten ganzen Ebene.
- **Laufwege am Bahnsteig:** Für alle Bahnhöfe gilt jetzt eine Regel: vom
  Gleis erst ein Schritt quer auf den Bahnsteig, dann entlang, dann zum
  Abgang – und beim Einsteigen genauso. Liegen Treppen, Rolltreppen oder
  Aufzüge im Weg, weicht die Spur seitlich aus oder geht um ihr Ende herum.
  In Erfurt lief der Weg an Gleis 10 durch die Rolltreppe der Gegenrichtung,
  an Gleis 4 über eine Treppe und an Gleis 2 fast an der Bahnsteigkante.
- **Server kurz überlastet:** Antwortet der Webserver mit einer Fehlerseite
  statt mit Daten (HTTP 500, etwa Trudering nach Luxembourg am 08.01.), fragt
  die App nach anderthalb Sekunden ein zweites Mal. Klappt auch das nicht,
  steht da „Der Server ist gerade überlastet“ statt eines Hinweises für
  Entwickler.
- **Fußweg im Bahnhof:** Die Meterangabe zählt jetzt auch das Stück auf den
  Bahnsteigen mit, von der Zugmitte bis zur Treppe. In Erfurt (Gleis 4 nach
  10) stehen statt 70 jetzt 240 m da.
- **Fahrzeug aus der Wagenreihung:** Die Wagenreihung meldet jetzt auch die
  Baureihe. Ein Blick darauf lehrt die Suche für die nächsten Tage (ICE 594
  als ICE 4 statt ICE 1).
- **Baustellen in der Schweiz:** Die meisten Bahn-Baustellen nennen keine
  Linie, sondern die betroffenen Züge, und fielen deshalb heraus. Dazu las
  die App nur jede zweite Meldung. Jetzt stehen Großbaustellen wie
  Sonceboz–Moutier und Palézieux–Romont in der Liste.
- **„Ohne Treppen“** ohne Rollstuhl-Symbol.
- **Kopf in der App:** Die Knöpfe für Info, Einstellungen und Tag/Nacht
  verdeckten „Schweiz · Deutschland · Österreich“. Der Titel steht jetzt
  neben den Knöpfen, die Zeile darunter.

## 1.7.1 (Dezember 2026)

Vom Server und damit auch für ältere Apps: die Live-Verspätungen (Schweiz,
Deutschland), die österreichische Pünktlichkeit, die ergänzten Gleise
(Flügelzüge, Basel SBB), die Baustellenkarte und die Push-Mitteilung bei
einem neuen Ankunftsgleis. Mit dem Update kommen das Öffnen von DB-Links,
die Währungswahl, die Gleiswechsel im Live-Fenster, die Ebenen im
Bahnhofsplan und die übrigen Verbesserungen an der Oberfläche.

### Neu

- **DB-Verbindung öffnen:** einen geteilten Link aus dem DB Navigator oder
  von bahn.de (mit `vbid=`) in „Von“ oder „Nach“ einfügen - die App sucht
  dieselbe Verbindung (Start, Ziel, Tag und Uhrzeit). Auch als
  `?vbid=…` an der Adresse.
- **Live-Karte Schweiz:** Verspätungen aus dem GTFS-RT-Feed von
  opentransportdata.swiss, auch für S-Bahnen und Regionalzüge, für die HAFAS
  nur den Fahrplan kennt.
- **Live-Karte Deutschland:** S-Bahnen und Regionalzüge zeigen ihre
  Verspätung jetzt auch dort, wo HAFAS nur den Fahrplan hat (Berlin,
  Stuttgart, Köln, Hamburg …) - aus der Echtzeit von gtfs.de (DELFI,
  CC BY-SA 4.0). Der Fahrplan dazu wird einmal am Tag im Push-Cron geholt.
- **Pünktlichkeit Österreich:** das Verspätungsdiagramm kennt jetzt auch
  österreichische Züge, aus den Zuglaufdaten der ÖBB-Infrastruktur
  (wöchentlich, etwa zwei Wochen alt; die jüngsten Tage fehlen deshalb).
- **Währung wählbar:** in den Einstellungen unter „Preise“ Euro, Franken
  oder Pfund. Alle Preise stehen dann in dieser Währung, umgerechnet mit dem
  EZB-Referenzkurs und mit „≈“ markiert; der Originalpreis steht im Tooltip.
  Die zusätzliche Zeile „≈ … CHF“ unter Euro-Preisen fällt weg.

### Verbessert

- **Gleiswechsel in der Live-Verfolgung** gut sichtbar oben im Live-Fenster
  und farbig im Verlauf, jetzt auch am Ausstieg. Sie stehen unter „Wichtig
  für deine Reisen“ und kommen als Mitteilung, auch wenn die Fahrt nicht
  gemerkt ist. „7“ und „7 A-C“ gelten nicht mehr als Wechsel.
- **Gleiche Zeiten überall:** die Live-Zeiten und -Gleise der verfolgten
  Fahrt gehen in die Verbindung und in die gemerkte Reise - vorher stand
  dort weiter der Stand der Suche.
- **Fehlende Gleise ergänzt:** Flügelzüge (RJ/RJX, EN), bei denen die ÖBB
  das Gleis nur bei einem Zugteil nennen, und durchfahrende Züge an
  Schweizer Bahnhöfen (z. B. ICE nach Basel SBB).
- **Ebenen im Bahnhofsplan:** wechselt man mit ▲ ▼ die Ebene, zeigt der Plan
  die Gänge dieser Ebene, die Straßenkarte tritt zurück. Der Umstieg nennt
  die Ebenen ausgeschrieben („Ebene −4 (4. Untergeschoss)“).
- **Zuglauf auf dem Handy:** „pünktlich“ rutscht im Kopf nicht mehr in eine
  eigene Zeile.
- **Wetter wieder als Emoji**, auch nachts mit Mond. Meldet die Vorhersage
  „bewölkt“, aber ab 50 % Regen, zeigt das Symbol Regen (bei Frost Schnee).
  „Regen 72 %“ bricht auf dem Handy nicht mehr auseinander.
- **Zugangs-Meldungen** (Rolltreppe oder Aufzug außer Betrieb) stehen jetzt
  im Reiter „Zugang“ unter „Infos“ statt als eigene Zeile im Verlauf.
- **Pünktlichkeit einheitlich:** U-Bahn, S-Bahn und Tram von der MVG
  bekommen dieselbe Schätzung je Linie wie dieselbe Linie von der DB - vorher
  stand sie bei der einen Verbindung und bei der anderen nicht.
- **Baustellenkarte:** Meldungen zu einem einzelnen Zug („Dieser Zug wird
  zwischen Nürnberg und Linz umgeleitet“) erscheinen nicht mehr als
  Baustelle von Nürnberg bis Wien. Die Karte lädt jetzt auch ohne Suche
  nach drei Sekunden oder beim Herunterscrollen.

## 1.7 (Dezember 2026)

Die Umstiegswege an den neuen Bahnhöfen, die Schweizer Pünktlichkeitsdaten,
die Korrektur hängender ÖBB-Prognosen und das U6-Endgleis kommen vom Server
und gelten auch für ältere Apps, sobald die Website aktualisiert ist. Der
Rest – Einstellungen, Klappt-Zahl, Wege in Schritten, britische Echtzeit und
Preise, das neue Symbol – kommt mit dem Update.

### Neu

- **Neues Symbol:** eine Zugfront, die auf einem Gleis aus dem Bild
  herausfährt, mit Lichtkegeln der Scheinwerfer und Fahrtlinien - in der App,
  im Browser-Tab, auf dem Home-Bildschirm und in Benachrichtigungen. In der
  Statusleiste ein eigener klarer Umriss, das Startbild ist größer.
- **Einstellungen** hinter dem Zahnrad oben: Normal/Nerd, der Abgleich
  per Code (vorher unten im Reisen-Tab) mit der Liste der Geräte, die ihn
  nutzen (Namen verschlüsselt), und die Zeiten der Mitteilungen – wie lange
  vor Abfahrt und Aussteigen erinnert wird.
- **Umstiegswege in Schritten:** unter dem Lageplan lässt sich der Weg als
  kurze Liste aufklappen („Treppe runter → ca. 85 m durch die Unterführung →
  Treppe hoch zu Gleis 10“), dazu, ob der Abgang eher vorne oder hinten im
  Zug liegt.
- **Ohne Treppen:** wo der kürzeste Weg Treppen hat, zeigt ein Knopf den Weg
  über die Aufzüge – mit eigener Karte und eigenen Schritten.
- **Der Weg läuft erst über die Mitte des Bahnsteigs** und dann hinüber,
  statt quer über das Nachbargleis oder auf dem Gleis (Mannheim 2 → 4). Die
  Mitte richtet sich nach dem Gleis und dem Gleis gegenüber; in Stuttgart
  (8 → 4) lag sie vorher jenseits von Gleis 4. Liegt auf ihr eine Treppe,
  geht der Weg daneben vorbei. Keine Zacken und Haken mehr an den Enden
  des Wegs – vor Rolltreppen (Mannheim), hinter Treppen (Köln, Aschaffenburg,
  Graz, Duisburg und weitere) und wo er die Laufachse überschießt. In
  Stuttgart geht es über den Querbahnsteig statt direkt an den Prellböcken
  entlang. In Salzburg führt der Weg von den Bahnsteigen zur Lokalbahn
  direkt durch die Unterführung statt 44 m außen herum (in Erprobung).
  Stimmt die Gleisrichtung in den Kartendaten nicht, lief die „Mitte“ auf
  langen Bahnsteigen schräg hinüber auf den Nachbarbahnsteig (Karlsruhe
  8 → 2 über Bahnsteig 3/4, ähnlich in München, Essen und Mainz); dann geht
  der Weg jetzt direkt über den eigenen Bahnsteig. Treppen und Rolltreppen bekommen
  einen Farbverlauf zur anderen Ebene.
- **Gleiswechsel in der Verbindung:** Steht in „Wichtig für deine Reisen“
  ein anderes Gleis, zeigt es jetzt auch die Karte der Reise (gelb), ebenso
  die Suchergebnisse der DB.
- **„Klappt zu 92 %“** an jeder Verbindung mit Umstieg: eine Zahl dafür,
  dass alle Anschlüsse halten und kein Zug ausfällt. Antippen zeigt die
  Teile („Umstieg Augsburg Hbf 83 %“). Takt-Umstiege zählen nicht.
- **Umstiegswege am Marienplatz und Odeonsplatz (Entwurf):** S-Bahn,
  U3/U6 und U4/U5, welcher Bahnsteig gilt, richtet sich nach Linie und
  Richtung. Noch nicht abgenommen – sichtbar nur mit `?wegpruefung`.
- **Zwölf weitere Bahnhöfe mit Umstiegsweg (Entwurf):** Berlin Südkreuz,
  Gesundbrunnen, Ostbahnhof, Spandau, Friedrichstraße, Hamburg-Altona und
  -Harburg, Frankfurt Flughafen und Süd, Köln Messe/Deutz, Wien Praterstern,
  Zürich Stadelhofen. Noch nicht abgenommen.
- **Nächste Reise groß obenauf** im Reisen-Tab: Abfahrt, Gleis, Verspätung,
  wie lange noch. Gemerkte Reisen stehen jetzt über den Pendelstrecken.
- Quelle und Erklärung des Lageplans stehen unter „ⓘ Infos“ statt als
  Absatz unter jeder Karte.
- **Pünktlichkeit über 30 Tage:** Im Reiter „Pünktlichkeit“ lässt sich
  zwischen der Woche und den letzten 30 Tagen umschalten. Darunter steht
  eine Zeile mit Anteil pünktlich, Median und Ausfällen; die Quelle ist
  aufklappbar statt eines Absatzes. Ausgefallene Tage tragen ein rotes ✕,
  Tage, an denen der Zug laut Fahrplan nicht fährt, ein –, Lücken im
  Archiv ein ?. Die 30 Tage haben eine Minutenskala. Dasselbe gibt es
  beim Antippen eines Zuges auf der Live-Karte.
- **Pünktlichkeit für Schweizer Züge:** Tagesdiagramm, 30 Tage und
  Umstiegsschätzung jetzt auch für IC, IR, RE, S-Bahn und Co. in der
  Schweiz – aus den Ist-Daten von opentransportdata.swiss, jede Nacht
  vorgerechnet. An Schweizer Umsteigebahnhöfen zählt die Verspätung genau
  dort.
- **Umstieg aus den Zugdaten:** An jedem Umstieg steht, an wie vielen der
  letzten Tage er gereicht hätte – nicht mehr nur an den knappen.
- **Echtzeit in Großbritannien:** Mit einem Schlüssel des Rail Data
  Marketplace zeigt die Live-Verfolgung auf britischen Abschnitten Ist-
  und erwartete Zeiten von National Rail, das Gleis am Einstieg und
  Ausfälle samt Grund, etwa London Kings Cross - Cambridge oder
  Thameslink ab St Pancras. Der Zuglauf zeigt auch die Halte vor dem
  Einstieg mit Ist-Zeiten, und Fahrten über zwei Stunden bleiben bis zum
  Ziel in Echtzeit.
- **Preise in Großbritannien:** Unter Verbindungen mit britischem Teil
  stehen aufklappbar die Preise von National Rail: Anytime, Off-Peak und
  Super Off-Peak, einfach und hin und zurück, etwa London Kings Cross -
  Cambridge Super Off-Peak Single £25,00. Ist eine Fahrkarte nur über einen
  Betreiber oder Weg günstiger, steht das daneben.

### Verbessert

- **Wettersymbole als Zeichnung** statt Emoji – der Mond kam auf manchen
  Geräten als weißes Kästchen an.
- **Der farbige Balken eines Zuges beginnt erst an der Abfahrt:** Warnung,
  Alternativen und Lageplan des Umstiegs davor stehen in einem eigenen Block
  über dem Abschnitt.
- **Am selben Bahnsteig** steht im Lageplan ein Hinweis statt eines Wegs,
  auch wo OpenStreetMap den Bahnsteig in Teilflächen zerlegt (Augsburg 4/5).
- **Britische Züge auf der Karte farbig:** Die Karte fragt für die Züge im
  Ausschnitt selbst bei National Rail nach. Vorher standen sie grau da und
  wurden erst beim Antippen grün – auch ohne echte Meldung.
- **Busse nur noch beim Hineinzoomen:** Buslinien, die HAFAS als Fernverkehr
  führt („Bus L40“), standen beim weiten Zoom zwischen den ICE.
- **Die Kennzeichen an einer Verbindung sind gleich groß:** „99 % klappt“
  war größer als „91 % pünktlich“.
- **Der Mond am Wolkensymbol** steht frei neben der Wolke, statt in sie
  hineinzuragen.

### Behoben

- **Endgleis der U-Bahn an der Endstation:** Die U6 nach Klinikum
  Großhadern hatte nie ein Ankunftsgleis. Es kommt jetzt aus der Wende –
  von welchem Gleis die Bahnen dort wieder abfahren – und steht in der
  Verbindung und der Live-Verfolgung.
- **Hängende Verspätung an der Grenze:** RJX 366 stand in Buchs SG mit
  +261, weil der ÖBB die Abfahrtsmeldung fehlte und ihre Prognose immer
  weiter auf „jetzt“ rutschte. Pünktlich angekommen, viel zu lange Haltezeit
  und danach keine Echtzeit mehr: Solche Prognosen werden jetzt verworfen,
  Karte und Verfolgung rechnen dort nach Fahrplan.
- **„Vergangen“ klappt nicht mehr zu,** wenn man darin eine alte Reise löscht.
- **„Wichtig für deine Reisen“ nennt auch die späteren Züge:** Bisher
  wurden sie erst drei Stunden vor der Abfahrt nachgeladen; bei einer Reise
  am Abend stand nur, was den ersten Zug betraf. Jetzt alle Züge der
  Reisen, die in den nächsten zwölf Stunden abfahren.
- **Balken bei „7 Tage“:** Wo die Suche keine Wochenwerte mitbrachte, stand
  im Reiter „Pünktlichkeit“ bei 7 Tagen nur ein Satz, bei 30 Tagen aber das
  Diagramm. Jetzt gibt es für beide die Balken.
- **Ausstiegsseite in Freiburg (Breisgau):** Dort fehlte „Ausstieg
  links/rechts“, weil OpenStreetMap die Gleise intern als 301 bis 308
  führt. Solche Nummern werden jetzt den Bahnsteigen 1 bis 8 zugeordnet.

## 1.6.2 (Dezember 2026)

Umstiegswege in Zürich, Ausstiegsseite, Auslastung und die
Push-Benachrichtigungen kommen vom Server und gelten auch für ältere Apps,
sobald die Website aktualisiert ist. Der Rest kommt mit dem Update.

### Neu

- **Ausstieg links oder rechts:** Am Ausstieg jedes Zuges steht, auf
  welcher Seite in Fahrtrichtung der Bahnsteig liegt, etwa „Ausstieg
  rechts · Gl. 13“ (das Gleis bleibt ganz rechts, auf dem Handy steht die
  Seite darunter) - in der Verbindung, in der Live-Verfolgung und in der
  Erinnerung vor Umstieg und Ankunft. Alle Gleise stehen jetzt in einer
  Flucht, auch an den Zwischenhalten: „Gl.“ untereinander, die Nummer am
  rechten Rand. Berechnet aus der Lage von Gleis und
  Bahnsteig in OpenStreetMap und der Fahrtrichtung des Zuges; wo die
  Richtung nicht sicher ist, steht nichts.
- **Früher ans Ziel bei aufgehobener Zugbindung:** Ist die Zugbindung
  aufgehoben, sucht die Live-Verfolgung Wege, die mindestens 5 Minuten
  früher ankommen - zuerst mit Sitzenbleiben bis zum Umsteigebahnhof und
  einem anderen Anschluss dort, statt eine Dreiviertelstunde zu warten.
  Früheres Aussteigen wird nur vorgeschlagen, wenn es noch einmal 5 Minuten
  bringt. Ein Tipp übernimmt den Weg.
- **Wichtig für deine Reisen:** Oben im Reisen-Tab stehen die Änderungen
  an den kommenden gemerkten Reisen auf einen Blick: Ausfall, geplatzter
  oder knapper Umstieg, Gleiswechsel, Verspätung ab 5 Minuten und
  Störungsmeldungen auf dem eigenen Abschnitt (etwa „Unbefugte Personen
  auf der Strecke“). Bei Verspätung und Ausfall steht der Grund gleich
  dabei, etwa „ICE 517 fällt aus – Streckensperrung“: aus den Meldungen
  von ÖBB und DB zum Zug, bei einem Ausfall notfalls von der
  Abfahrtstafel. Ein Tipp springt zur Reise.
- **„Einstieg ab …“:** Steht der Zug am Einstieg schon vor der Abfahrt
  bereit, zeigt die Live-Verfolgung über „ab 13:36“, ab wann man
  einsteigen kann.

### Verbessert

- **Umstiege in Zürich HB zu den tiefen Gleisen:** Die Gleise 31-34
  (Löwenstrasse) und 41-44 (Museumstrasse) haben jetzt Wege, etwa 16 → 31
  in 150 m statt keinem. Die Passagen darunter sind in OpenStreetMap
  Flächen; die Wege führen gerade durch sie hindurch. Noch in Erprobung.
- **Verspätung als Push, sobald sie sich ändert:** Gemeldet wird jede
  Änderung um 5 Minuten oder mehr, auch wenn der Zug aufholt (+12, dann
  wieder +6). Vorher kamen nur steigende Fünferstufen.
- **Beim Mitfahren ist der Zug, wo du bist:** Mit „Mitfahren (GPS)“
  steht der Zugpunkt auf der Karte an deiner eigenen Position auf der
  Strecke, statt aus dem Fahrplan geschätzt davonzulaufen - etwa wenn der
  Zug unterwegs steht, ohne dass eine Verspätung gemeldet ist.
- **Abfahrts-Erinnerung 15 Minuten vorher** statt 10 (Fernverkehr) bzw. 5
  (Nahverkehr).
- **„2 min Halt“ neben der neuen Zeit:** Bei Verspätung steht die Haltezeit
  eines Zwischenhalts auf der Höhe der verspäteten Uhrzeit, nicht darunter.

### Behoben

- **„Stufe 99“ statt „ausgebucht“:** Ist ein Zug voll ausgebucht, meldet die
  DB Stufe 99. Das stand so in der Auslastung; jetzt steht dort
  „ausgebucht“.

## 1.6.1 (Dezember 2026)

Die Umstiegswege in Zürich und die Live-Karte kommen vom Server und gelten
auch für ältere Apps, sobald die Website aktualisiert ist. Zugfenster,
Lageplan, Farben, Aufklappen und die kompakteren Reisen kommen mit dem
Update.

### Verbessert

- **Pünktlichkeit auf der Live-Karte auch in Belgien, Frankreich und den
  Niederlanden:** Die Züge dort waren grau (nur Fahrplan). Jetzt tragen
  SNCF, SNCB und NS die Verspätung nach, und das Zugfenster zeigt ihre
  Ist-Zeiten. NS-Züge stehen an ihrer GPS-Position. In Belgien und den
  Niederlanden füllt sich die Karte nach und nach (acht bzw. vier Züge je
  Abfrage).
- **Live-Karte gleichmäßiger:** Je weiter herausgezoomt, desto größer die
  Züge: ganz weit nur Fernverkehr, dann dazu Regionalzüge und S-Bahnen,
  Busse und Trams erst beim Hineinzoomen. Vorher gingen die Plätze einer
  Region an die Stadtbusse (um Innsbruck ein Klumpen, daneben kaum ein Zug).
  Insgesamt zeigt die Karte so viele Punkte wie bisher.
- **Bahnsteig gegenüber:** Ein kurzer Pfeil im Lageplan zeigt, von welchem
  Gleis zu welchem man wechselt (etwa 2 → 3).
- **Farben im Lageplan:** Treppen, Rolltreppen und Aufzüge sind grau, die
  hilfreichen hell. Vorher waren sie bernsteinfarben und auf Ebene −1 kaum
  vom gelben Laufweg zu unterscheiden. Statt Lila gibt es ein gedecktes
  Stahlblau, passend zum Rest.
- **Aufklappen auf iPhone und iPad** etwas ruhiger statt eines Sprungs.
- **„Fahrrad nur mit Reservierung“** steht nur noch in der Fahrtinfo, nicht
  mehr an jedem IC in der Verbindung.
- **Reisen kompakter:** Eine gemerkte Reise zeigt keinen Preis, keine
  Tarife und kein „Buchen bei“ mehr - wer neu kaufen will, hat „Neu
  suchen“. Statt „★ Gemerkt“ steht rechts wieder ein ✕ zum Entfernen.

### Behoben

- **Keine Umstiegswege in Zürich:** Schweizer Gleise kommen oft mit
  Sektoren („7AB“), das Wegenetz kennt nur „7“. Jetzt werden die Sektoren
  dafür weggelassen, und die Gleise sind im Lageplan auch wieder markiert.
- **Reise breiter als der Bildschirm:** Auf dem iPhone lief eine gemerkte
  Reise rechts aus dem Bild, sobald man „Infos“ an einem Zug aufklappte.
  Die Reiterleiste darin scrollt jetzt in sich, wie in der Trefferliste.

## 1.6 (Dezember 2026)

Echtzeit, Wegnetze und Gleise laufen auf dem Server und gelten auch für
ältere Apps, sobald die Website aktualisiert ist. Die neue Karte (Kontrast,
Pfeile, NS-Züge an ihrer Position) kommt in der App mit dem Update.

### Neu

- **Echtzeit in Belgien, Frankreich und den Niederlanden:** Die
  Live-Verfolgung zeigt für belgische Züge Ist-Zeiten, Ausfälle und
  Gleiswechsel der SNCB (über iRail), für französische Ist-Zeiten und
  Ausfälle der SNCF (TGV, OUIGO, Intercités, TER), für niederländische
  die Daten der NS samt Gleis. NS-Züge stehen auf der Karte an ihrer
  GPS-Position. Bisher gab es dort nur den Fahrplan.
- **Wege zwischen den Gleisen an rund 70 weiteren Bahnhöfen:** Aus den
  Fußwegen in OpenStreetMap, jetzt auch in Österreich (Graz, Innsbruck,
  Salzburg, Wien Meidling, Wörgl) und der Schweiz (Basel SBB, Bern, Chur,
  Fribourg, Lausanne, Luzern, Olten, St. Gallen, Visp, Winterthur, Zürich
  Flughafen und Oerlikon). Alle geprüft und in der Verbindung zu sehen.
- **Laufwege mit Richtung:** Der Weg zum Anschlussgleis ist jetzt eine
  durchgehende Linie mit Pfeilen in Laufrichtung, alle Linien gleich dick.

### Verbessert

- **Karte im Dunkelmodus heller:** Straßen und Gleise sind besser zu
  erkennen, vor allem auf dem iPad.

### Behoben

- **Kein Gleis an Schweizer Bahnhöfen bei DB-Zügen:** Der IC
  Schaffhausen–Stuttgart hatte überall ein Gleis außer in Schaffhausen. Fehlt
  es an einem Schweizer Halt, kommt es jetzt von der Abfahrtstafel der SBB.

## 1.5.2 (Dezember 2026)

Fast alles hier läuft auf dem Server und gilt auch für ältere Apps, sobald
die Website aktualisiert ist. Nur die Gleisanzeige kommt mit dem Update.

### Neu

- **Pünktlichkeit der letzten 7 Tage, auch wenn das DB-Archiv Lücken hat:**
  Jeder Zug aus einer Suche wird zwei Wochen lang täglich direkt nach seiner
  Ankunft gemessen. Nach einer Woche hat so jeder Zug, der dich
  interessiert, seine sieben Tage. Das Archiv rechnet außerdem Tage neu,
  sobald es Daten nachliefert.

### Behoben

- **Zugsuche fand den RE 3 aus Ulm nicht:** Gezeigt wurden nur Ersatzbusse
  „Bus RE3“ aus NRW und Niederbayern, und das bis zum nächsten Morgen. Jetzt
  ab einer Stunde vor jetzt bis Tagesende, Züge vor Ersatzbussen, und die
  Läufe in der Nähe der Karte zuerst.
- **Verspätung stand als Fahrplanzeit da:** Bei Verbindungen aus der
  ÖBB-Auskunft hatte ein verspäteter Zug seine Ist-Zeit als Planzeit –
  Singen → Erzingen begann um 18:32, der IC 281 darin um 18:41, ohne
  Hinweis auf die neun Minuten. Jetzt steht ~~18:32~~ 18:41, und ein
  dadurch verpasster Anschluss wird als „Anschluss weg“ gemeldet.
- **„Gleis 4CDS“:** Das S oder U am Gleis steht nur noch an Münchner
  Bahnhöfen, an denen U- und S-Bahn dieselben Gleisnummern haben (Hbf,
  Marienplatz, Karlsplatz, Ostbahnhof …). In Schaffhausen heißt es wieder
  „4CD“ (Gleis 4, Sektoren C und D).

## 1.5.1 (Dezember 2026)

### Neu

- **Wetter je Zug:** Unter „Infos“ (vorher „Fahrtinfos“) gibt es einen
  Reiter „Wetter“ – Temperatur und Himmel am Einstieg, an einigen Halten
  und am Ausstieg, jeweils zu der Zeit, zu der der Zug dort ist.
- **Voraussichtliche Ankunft in der Live-Verfolgung:** „Ankunft Stuttgart
  Hbf voraussichtlich 19:51 +8 min“, die geplante Zeit durchgestrichen
  davor. Ist ein Anschluss weg oder fällt ein Zug aus, gilt die nächste
  Fahrt derselben Linie oder die früheste Ersatzverbindung – und solange
  keine feststeht: „so nicht zu schaffen“.
- **Gemerkte Reisen wie in der Trefferliste:** dieselbe Karte mit
  Ist-Zeiten, Pünktlichkeit, Auslastung, Wetter und „Buchen bei“, dazu
  „Neu suchen“. Pünktlichkeit, Auslastung und Buchungslinks gibt es für
  Reisen, die ab jetzt gemerkt werden.

### Behoben

- **Falsche frühe Ankunft:** Bei manchen Verbindungen stand die Ankunft an
  einem Zwischenhalt als Ist-Zeit am Ziel – z. B. ICE 562 mit „16:20“
  (Ulm) statt 17:10 in Stuttgart, in Grün als „früher“.
- **„Pünktlich“ trotz verpasstem Anschluss:** Die Ankunftszeile der
  Live-Verfolgung rechnet jetzt mit dem Umstieg statt nur mit dem letzten
  Zug.

## 1.5 (Dezember 2026)

### Neu

- **Schweizer Echtpreise:** Für den Schweizer Teil einer Verbindung steht
  der Preis der SBB-Preisauskunft (OJP Fare, Sparbillett), auf Wunsch mit
  Halbtax – z. B. Zürich HB → Bern 36,20 CHF, mit Halbtax 20,00 CHF.
- **Wetter am Ziel und an den Umstiegen:** Temperatur und Himmel zur
  Ankunft (Vorhersage des Deutschen Wetterdienstes über Bright Sky, rund
  zehn Tage voraus), dazu amtliche Warnungen vor Sturm, Schnee, Glätte,
  Starkregen oder Gewitter.
- **Andere Tage vergleichen:** „Flexibel?“ zeigt die Bestpreise von drei
  Tagen vorher bis drei Tage nachher.
- **Klappt der Umstieg? Genauer:** Gezählt wird die Verspätung des
  ankommenden Zuges an genau dem Umstiegsbahnhof an den letzten 14 Tagen,
  nicht mehr an seinem Ziel. Und der Weg von Gleis zu Gleis kommt aus dem
  offiziellen Wegenetz der Bahnhöfe (DELFI, rund 3000 Bahnhöfe, nach dem
  eingestellten Gehtempo) statt pauschal zwei Minuten. Der Umstiegsplan
  nennt diese Gehzeit, wo die Karte keinen Weg zeichnen kann.
- **Gleise, auch wenn die Auskunft keines nennt:** aus dem Fahrplan der
  letzten Tage (DB-Archiv) oder dem Jahresfahrplan (DELFI), gestrichelt und
  mit dem Hinweis, vor Ort zu prüfen.
- **U-Bahn-Gleise in München** auch bei Verbindungen von der DB, aus der
  Abfahrtstafel der MVG. U-Bahn und S-Bahn heißen jetzt „1U“ und „1S“ – am
  Hbf und am Marienplatz gibt es beide Gleis 1.
- **Baureihe in gemerkten Reisen:** „ICE 618 (ICE 4)“. Die App lernt die
  Baureihen der Fernzüge an großen Bahnhöfen im Hintergrund mit, damit sie
  sie öfter kennt.
- **Zugfenster bei der Live-Verfolgung:** Es geht beim Start der Verfolgung
  von selbst auf und wechselt nach jedem Umstieg zum nächsten Zug.
- **„So rechnet train-maxxing“:** Alle Erklärungen zu Preisen, Umstiegen,
  Pünktlichkeit und Quellen in einem Fenster (Knopf ⓘ oben rechts) statt
  unter jeder Verbindung.
- **Baustellen auf der Karte antippbar,** mit Zeitraum und Beschreibung.
- **Früher als geplant** steht in Grün.

### Geändert

- Info, Hell/Dunkel und – am Desktop – Normal/Nerd stehen oben rechts.
- Reine Stadtfahrten (U-Bahn, S-Bahn, Tram, Bus) zeigen kein „Buchen bei“
  mehr: dafür gilt ein Verbundticket oder das Deutschlandticket.
- Der Knopf „Auf der Karte zeigen“ im Reiter Reisen ist weg; die
  Live-Verfolgung zeigt die Reise auf der Karte.

### Behoben

- **Fehlende Preise:** Kam von der DB einmal keine Antwort, blieb die
  Verbindung ohne Preis, bis der Zwischenspeicher ablief. Jetzt fragt die
  App einmal nach und merkt sich leere Antworten nicht.
- **Deutschlandticket uneinheitlich:** Derselbe Zug galt in einem Abschnitt
  als frei und im nächsten nicht.
- **Kein DB-Gleis am U-Bahn-Umstieg:** „Gleis 1“ der U-Bahn wurde am Hbf als
  oberirdisches Gleis 1 gelesen.

## 1.4 (November 2026)

### Neu

- **Einstieg und Ausstieg mit Gleis** schon auf der zugeklappten Karte:
  „ab Nürnberg Hbf Gl. 12 → an München Marienplatz Gl. 1“. Beginnt die
  Reise mit einem Fußweg, steht die Abfahrtszeit des Zuges dabei.
- **Störungen im ganzen MVV:** Der Ticker zeigt neben U-Bahn, Tram und
  Stadtbus jetzt auch Regionalzüge, S-Bahn-Ersatzverkehre und Regionalbusse
  (aus der MVV-Auskunft).
- **Verspätung je Tag wie bei delaybahn:** Im Reiter „Zug“ der Fahrtinfo und
  im Zugfenster der Live-Karte ein Balken je Tag der letzten Woche, grün,
  gelb oder rot, mit dem Grund beim Antippen und dem Median darunter. Für
  deutsche Züge ist jeder Tag gefüllt: Die Werte kommen aus dem Archiv der
  DB-Fahrplandaten (piebro/deutsche-bahn-data, CC BY 4.0), jede Nacht von
  einer GitHub Action vorgerechnet.
- **Umstiegswege am München Hbf zur S-Bahn und U-Bahn** (Probe): Gleis 1/2
  tief, U4/U5 und die Bahnsteige von U1/U2/U7/U8. Der Lageplan sagt dazu,
  dass der Weg neu ist und noch erprobt wird.
- **Baustellen in der Schweiz:** geplante Unterbrüche auf Bahnstrecken aus
  den Ereignismeldungen des öffentlichen Verkehrs (opentransportdata.swiss),
  z. B. Laufen – Basel SBB oder Bern – Bern Brünnen.
- **Ruhigere Farben im hellen Modus:** dieselben Farbfamilien, gedämpft und
  aufeinander abgestimmt, auf einem neutraleren Grau.
- **Benachrichtigungen in der Android-App,** auch bei gesperrtem Bildschirm:
  Umstiege vorher, Verspätungen, Gleiswechsel und Ausfälle (über Firebase
  Cloud Messaging).
- **Eigener Reiter „Pünktlichkeit“** in der Fahrtinfo mit Quote, Schnitt
  und dem Balken je Tag.
- **Klappt der Umstieg?** Bei knappen Umstiegen steht, an wie vielen der
  letzten Tage der Puffer gereicht hätte.
- **Verspätung jetzt und am Ziel:** Gehen beide auseinander, zeigt die
  Live-Verfolgung „jetzt +66 · Ziel +11 min“. Außerhalb von Österreich und
  der Schweiz gelten dabei die Zeiten der DB, die dort die Echtzeit erzeugt.
- **Gekoppelte Nachtzüge** (z. B. NJ 420 / NJ 40490) sind auf der Live-Karte
  ein Punkt; ein Tipp auf einen Zug übernimmt die Verspätung aus seinem Lauf.
- **Favoriten zuerst:** Beginnt ein Favorit mit dem Getippten, steht er in
  den Vorschlägen ganz oben.
- **Hinweis auf eine neue App-Version:** Ist die installierte App älter als
  die auf der Website, steht oben, welche Version es seit wann gibt, mit
  Link zum Herunterladen.

### Behoben

- **Baustellen in Deutschland fehlten:** strecken-info.de hatte seine
  Schnittstelle geändert; die App holt den nötigen Datenstand jetzt so wie
  die Webseite selbst.
- **Echtzeit an der Abfahrtstafel** kommt jetzt aus der neuen OpenBoards-API
  der DB, die die alte Timetables-API ablöst.
- **Fußwege in gemerkten Reisen** fehlten im Streckenverlauf.
- **Gleise und Haltnamen einheitlich:** Verbindungen von der DB hatten kein
  Ankunftsgleis und schrieben „Hauptbahnhof, München“ statt „München Hbf“.
  Ohne Gleis fehlte auch der Umstiegsweg zur U-Bahn am Hbf.
- **„Frühere/Spätere Verbindungen“** verschwand manchmal, wenn die
  Verbindungen von der DB kamen.
- **Zuglauf nicht verfügbar** („Interner Fehler“) bei jedem Zug.
- **Lücken in der Tagesverspätung:** Züge mit Ziel im Ausland und Tage ohne
  Meldung am Endbahnhof fehlten; jetzt zählt der letzte bekannte Halt.
- **Gleis der Zwischenhalte** rutschte bei Verspätung in die Zeile darunter;
  jetzt steht es direkt neben dem Halt.
- **Grauer Kasten beim Antippen** im hellen Modus der App.
- **Standort in der iPhone-Web-App:** Verweigert iOS das GPS, zeigt die
  Karte wenigstens den ungefähren Standort.
- **Falscher Zielort in Österreich:** „Niederau Wildenbach, Wildschönau“
  führte nach Peygarten-Ottenstein in Niederösterreich, weil die DB für
  Halte im Ausland eigene Nummern hat, die die ÖBB anders liest.

## 1.3 (November 2026)

Gilt für Website und App. Was der Server rechnet (Zugsuche, Baustellen,
Störungen, Preise), bekommt auch eine ältere App, sobald die Website
aktualisiert ist. Die Oberfläche (Farben, Karte, Zugsuche) gibt es in der App
erst mit dem Update auf 1.3.

### Neu

- **Zugsuche auf der Live-Karte.** Einen Zug nach Name oder Nummer finden
  („RJ 80“, „ICE 690“, „RB 65“), auch für einen anderen Tag. Jeder Treffer
  lässt sich öffnen und verfolgen, auch ein Zug, mit dem man nicht selbst
  fährt (zum Beispiel beim Abholen).
  - Nur noch genaue Treffer: „Bus 181“ liefert nicht mehr die Busse
    1810–1819 aus Polen.
  - Was gerade fährt, steht oben und ist mit „fährt gerade“ markiert.
    Bereits gefahrene Züge sind blass.
  - Ein Tipp auf einen fahrenden Zug zeigt ihn auf der Karte als großen,
    beschrifteten Punkt.
  - Schon beim Tippen erscheinen Vorschläge aus den Zügen, die gerade im
    Kartenausschnitt fahren.
  - Auch Münchner Bus-, U- und S-Bahn-Linien („Bus 181“, „U6“), mit ganzem
    Lauf und zum Verfolgen. Steht die Karte über München, kommen sie zuerst.
- **Fenster zur angetippten Route:** Auf der Live-Karte zeigt ein Tipp auf
  eine Route, welche Verbindung es ist (Zeiten, Umstiege, Züge), mit einem
  Sprung zur Verbindung in der Liste.
- **Streckenkilometer** an jeder Verbindung.
- **Baustellen mit echtem Verlauf.** Der betroffene Abschnitt folgt jetzt den
  Gleisen (aus den Karten von strecken-info.de) statt einer geraden Linie.
  Ohne bekannten Verlauf markieren Ringe die beiden Enden.
- **Störungen in München nach Verkehrsmittel gruppiert:** zuerst die Bahn,
  dann U-Bahn, Tram und Bus. Dazu Filter, alle Meldungen statt nur sechs und
  ausklappbare Texte.
- **Züge in Großbritannien** heißen auf der Live-Karte nach ihrem Betreiber
  („Elizabeth line“, „Southern“).
- **Umstiegswege in München-Pasing und Zürich HB.** Wie am München Hbf
  zeigt der Lageplan dort den Weg vom Ankunfts- zum Abfahrtsgleis mit Metern
  und Minuten: in Pasing durch die Unterführung, in Zürich an den
  Bahnsteigköpfen der Halle (Gleise 3–18, die unterirdischen Gleise folgen
  später). Der Laufweg ist im Lageplan gelb eingezeichnet.
- **Weitere Umstiegswege:** Augsburg Hbf, München Ost, Nürnberg Hbf und
  Stuttgart Hbf (Gleise 1–16) – jeweils mit Metern und Minuten vom
  Ankunfts- zum Abfahrtsgleis.
- **Gehtempo beim Umsteigen** in den Einstellungen: gemütlich (Gepäck,
  Kinder, Kinderwagen), normal oder zügig. Die Minuten der gezeichneten
  Umstiegswege richten sich danach, und der Plan sagt, mit welchem Tempo
  gerechnet ist.
- **Umstiegswege zu U-Bahn und S-Bahn am München Hbf** (in Vorbereitung).
  Die Wege zur S-Bahn tief und zu den U-Bahnen sind gezeichnet. Die U-Bahn
  findet ihren Bahnsteig über Linie und Richtung, weil der Fahrplan für sie
  kein Gleis nennt. Sichtbar werden die Wege, sobald sie geprüft sind.

### Aussehen

- **Farben je Verkehrsmittel** (U-Bahn, S-Bahn, Tram, Bus, Fern- und
  Regionalverkehr) in den Fahrtdetails, dazu ein Fahrtbalken über der
  ganzen Reise.
- **Live-Karte in Pünktlichkeitsfarben:** grün pünktlich, gelb ab 3 Minuten,
  rot ab 10 Minuten, grau ohne Echtzeitdaten. Die Verspätung steht im
  Tooltip. Beim Drüberfahren bleibt die Farbe erhalten.
- **Der verfolgte Zug ist ein großer weißer Punkt mit blauem Ring** und
  seinem Namen daneben. Auf seiner eigenen blauen Strecke war er vorher kaum
  zu sehen. Rot heißt jetzt „mehr als zehn Minuten zu spät“.
- Symbole an den Reitern und Platzhalter, solange Ergebnisse laden.
- **Fahrtdetails auf dem Handy:** Der Knopf „Fahrtinfo“ bleibt oben rechts.
  Zeit und Ort stehen in einer Zeile, lange Ortsnamen brechen in ihrer
  eigenen Spalte um.
- Weiches Aufklappen jetzt auch in Firefox und älterem Safari, und ohne
  den kleinen Sprung am Anfang und Ende bei den Zwischenhalten.
- **Außer Betrieb im Lageplan zugeklappt:** Eine Zeile sagt, wie viele
  Aufzüge und Rolltreppen gerade nicht gehen. Die Liste dazu klappt auf.

### Verbessert

- **Keine doppelten Verbindungen mehr.** Fahren zwei Verbindungen mit
  denselben Zügen und unterscheiden sich nur im Fußweg, bleibt die
  schnellere.
- **Echtzeiten rund um Fußwege:** Verspätet sich der Zug, verschieben sich
  der Weg zur Haltestelle und von ihr weg mit.
- **Verspätung auf der Live-Karte:** Es zählt die Verspätung am nächsten
  Halt, nicht mehr die größte des ganzen Laufs. Ein Nacht-ICE, der Minuten
  aufgeholt hat, steht nicht mehr dauerhaft rot da.
- Die Baustellen stehen wieder unter der Suche.

### Behoben

- **Zuglauf von U-Bahn, Tram und Bus:** Er begann an der eigenen
  Einstiegshaltestelle. Die U6 ab Freimann „begann in Freimann“. Jetzt kommt
  der ganze Lauf von der MVV, mit Prognose an jedem Halt, und in der
  richtigen Richtung.
- **Linie quer durch Deutschland auf der Karte:** Bei manchen Zügen lieferte
  die ÖBB-Auskunft einen kaputten Streckenverlauf (RE Ulm – Friedrichshafen
  mit einem Abstecher bis Hannover). Punkte weit abseits der Halte fallen
  jetzt weg.
- **Zürich HB:** Die Umstiegswege liefen mitten über die Bahnsteige und
  damit über die Gleise. Jetzt führen sie entlang der Bahnsteigköpfe durch
  die Halle.
- **Umstiegsweg im Lageplan fehlte manchmal:** Entstand der Plan, während
  sein Kasten noch aufklappte, zoomte die Karte ganz heraus, und Weg und
  Gleise lagen auf einem Punkt.
- **Tipp auf den verfolgten Punkt:** Bei U-Bahn, Bus und manchen DB-Zügen
  passierte nichts. Jetzt öffnet sich der Zuglauf.
- **Deutschlandticket bei MVG-Bussen:** Eine Fahrt, die vollständig im
  Deutschlandticket liegt, bekam trotzdem einen Preis („ca. 2,35 €“).
- **Umstieg an derselben Haltestelle:** Statt „Garching → Garching, Umstieg
  2 min“ stehen jetzt die Zeit zwischen den Zügen und der Fußweg da.
- **Standort auf dem iPhone:** Wird er verweigert, erklärt ein Hinweis, wie
  man die App auf dem Home-Bildschirm zurücksetzt.
- Über der Live-Karte stand ein schmaler, leerer Balken.
