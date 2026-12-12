"""
Verspätung am Ziel je Zug und Tag für die Schweiz, aus den Ist-Daten der
Open-Data-Plattform Mobilität Schweiz - das Gegenstück zu
bin/db_daily_delays.py.

    python3 bin/ch_daily_delays.py 2026-12-06 [Ausgabeordner] [--csv datei.csv]

QUELLE: opentransportdata.swiss, Datensatz "ist-daten-v2". Je Betriebstag
eine CSV (rund 400 MB) mit jedem Halt jeder Fahrt im Schweizer ÖV: Soll-
und Ist-Zeit, Ausfall. Dateibasiert, ohne Registrierung; Aufbereiten und
Veröffentlichen ist erlaubt, Pflicht ist die Angabe "opentransportdata.swiss"
als Bezugsort (steht in `source` und in der App unter "Quelle").

Die Download-Adresse trägt je Tag eine eigene Kennung - sie steht auf der
Seite des Datensatzes und wird dort herausgesucht.

RECHNUNG:
  - Nur Züge (PRODUKT_ID "Zug"). Schlüssel wie im DB-Archiv: Gattung und
    Nummer, "IC 717" (VERKEHRSMITTEL_TEXT + LINIEN_ID).
  - Je Fahrt der letzte Halt mit Ist-Ankunft: meist der Endbahnhof. Endet
    der Zug im Ausland, fehlt dort die Ist-Zeit (EC 151 in Milano: Status
    PROGNOSE, aber leer) - dann der letzte Halt davor, wie bei der DB der
    letzte deutsche.
  - Verspätung = Ist minus Soll in ganzen Minuten, nur wenn die Ist-Zeit
    gemessen oder prognostiziert ist (REAL, PROGNOSE, GESCHAETZT). Ohne
    Ist-Zeit kein Wert statt einer erfundenen Null.
  - Fällt die ganze Fahrt aus: ["x"]. Eine verkürzte Fahrt (Endhalt fällt
    aus, der Rest fährt) zählt mit dem letzten gefahrenen Halt - am
    6.12.26 waren das 399 von 582 "Ausfällen".

AUSGABE (dieselbe Form wie bin/db_daily_delays.py, im Unterordner ch/):
  <Ausgabe>/ch/<Tag>.json
    {"date": "...", "source": "opentransportdata.swiss (Ist-Daten)", "trains": {"IC 717": [3], ...}}
  <Ausgabe>/ch/stops/<Tag>/<Fach>.json
    {"IC 717": {"8503000": 2, ...}} - Ankunftsverspätung > 0 je Halt
    (BPUIC = UIC-Nummer wie in HAFAS), fehlende Halte waren pünktlich.

Die Website (lib/DbDelayArchive.php) mischt beides: Kennt die DB einen Zug
auch, gewinnt sie - sie misst bis zum echten Ziel, auch jenseits der Grenze.
"""
import csv, json, os, re, sys, tempfile, urllib.request
from datetime import date, datetime, timedelta

STOP_BUCKETS = 32  # wie DbDelayArchive::STOP_BUCKETS
UA = {'User-Agent': 'train-maxxing (+https://github.com/Lemonatix/train-maxxing)'}
SEITE = 'https://data.opentransportdata.swiss/de/dataset/ist-daten-v2'
MIT_IST = {'REAL', 'PROGNOSE', 'GESCHAETZT'}


def url_for(tag: date) -> str | None:
    """Die Download-Adresse eines Tages, von der Seite des Datensatzes."""
    with urllib.request.urlopen(urllib.request.Request(SEITE, headers=UA), timeout=120) as r:
        seite = r.read().decode('utf8', 'replace')
    m = re.search(r'href="(https://[^"]+/download/' + re.escape(tag.isoformat()) + r'_istdaten\.csv)"', seite, re.I)
    return m.group(1) if m else None


def download(url: str, ziel: str) -> None:
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=900) as r, open(ziel, 'wb') as f:
        while True:
            block = r.read(1 << 20)
            if not block:
                break
            f.write(block)


def zeit(t: str) -> datetime | None:
    """"06.12.2026 06:34" oder "06.12.2026 06:34:12"."""
    t = (t or '').strip()
    for fmt in ('%d.%m.%Y %H:%M:%S', '%d.%m.%Y %H:%M'):
        try:
            return datetime.strptime(t, fmt)
        except ValueError:
            pass
    return None


def minuten(soll: str, ist: str) -> int | None:
    p, i = zeit(soll), zeit(ist)
    if p is None or i is None:
        return None
    # Ganze Minuten, wie die Anzeigen: 2:59 zu spät sind 2 Minuten.
    return int((i - p).total_seconds() // 60)


def bucket(zug: str) -> int:
    """Das Fach eines Zuges: Nummer modulo STOP_BUCKETS (PHP rechnet gleich)."""
    nummer = zug.rsplit(' ', 1)[-1]
    return int(nummer) % STOP_BUCKETS if nummer.isdigit() else sum(nummer.encode()) % STOP_BUCKETS


def compute(pfad: str) -> tuple[dict, dict]:
    """(Ziel je Zug, Verspätung je Halt je Zug) aus einer Ist-Daten-CSV."""
    # Je Fahrt: Zug, letzte Verspätung mit Ist-Zeit, ob alles ausfiel.
    fahrten: dict[str, list] = {}
    halte: dict[str, dict[str, int]] = {}
    with open(pfad, encoding='utf-8-sig', newline='') as f:
        for z in csv.DictReader(f, delimiter=';'):
            if z.get('PRODUKT_ID') != 'Zug':
                continue
            gattung = (z.get('VERKEHRSMITTEL_TEXT') or '').strip()
            nummer = (z.get('LINIEN_ID') or '').strip()
            if not gattung or not nummer or not z.get('ANKUNFTSZEIT'):
                continue
            zug = f'{gattung} {nummer}'
            fahrt = fahrten.setdefault(z['FAHRT_BEZEICHNER'], [zug, None, True])
            if z.get('FAELLT_AUS_TF') == 'true':
                continue
            fahrt[2] = False
            if z.get('AN_PROGNOSE_STATUS') not in MIT_IST:
                continue
            m = minuten(z['ANKUNFTSZEIT'], z.get('AN_PROGNOSE'))
            if m is None:
                continue
            # Die Zeilen stehen in Fahrtreihenfolge: der letzte Wert bleibt.
            fahrt[1] = m
            # Je Halt, für "hätte der Umstieg gereicht?".
            h = halte.setdefault(zug, {})
            if m > 0 and z.get('BPUIC'):
                h[z['BPUIC']] = max(m, h.get(z['BPUIC'], 0))

    zuege: dict[str, list] = {}
    for zug, m, alles_aus in fahrten.values():
        if alles_aus:
            wert = ['x']
        # Mehr als 5 min zu früh: kein echter Wert (wie im DB-Archiv).
        elif m is None or m < -5:
            continue
        else:
            wert = [m]
        # Dieselbe Nummer zweimal am Tag (selten): die größere Verspätung;
        # ein gefahrener Wert schlägt einen Ausfall des Zwillings.
        alt = zuege.get(zug)
        if alt is None or (alt[0] == 'x' and wert[0] != 'x') \
                or (isinstance(wert[0], int) and isinstance(alt[0], int) and wert[0] > alt[0]):
            zuege[zug] = wert
    return zuege, halte


def main() -> None:
    args = [a for a in sys.argv[1:]]
    csvpfad = None
    if '--csv' in args:
        i = args.index('--csv')
        csvpfad = args[i + 1]
        del args[i:i + 2]
    tag = date.fromisoformat(args[0]) if args else date.today() - timedelta(days=1)
    ausgabe = os.path.join(args[1] if len(args) > 1 else 'out', 'ch')

    with tempfile.TemporaryDirectory() as tmp:
        if csvpfad is None:
            url = url_for(tag)
            if url is None:
                sys.exit(f'{tag}: noch keine Ist-Daten')
            csvpfad = os.path.join(tmp, f'{tag}.csv')
            download(url, csvpfad)
        zuege, halte = compute(csvpfad)

    if not zuege:
        sys.exit(f'{tag}: keine Züge in den Ist-Daten')
    faecher: dict[int, dict] = {}
    for zug, h in halte.items():
        faecher.setdefault(bucket(zug), {})[zug] = h
    ordner = os.path.join(ausgabe, 'stops', tag.isoformat())
    os.makedirs(ordner, exist_ok=True)
    for fach in range(STOP_BUCKETS):
        with open(os.path.join(ordner, f'{fach}.json'), 'w', encoding='utf8') as f:
            json.dump(faecher.get(fach, {}), f, ensure_ascii=False, separators=(',', ':'))
    with open(os.path.join(ausgabe, f'{tag.isoformat()}.json'), 'w', encoding='utf8') as f:
        json.dump({'date': tag.isoformat(), 'source': 'opentransportdata.swiss (Ist-Daten)', 'trains': zuege},
                  f, ensure_ascii=False, separators=(',', ':'))
    print(f'{tag}: {len(zuege)} Schweizer Züge')


if __name__ == '__main__':
    main()
