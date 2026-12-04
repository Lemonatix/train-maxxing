"""
Verspätung am Ziel je Zug und Tag aus dem Archiv der DB-Fahrplandaten.

    python3 bin/db_daily_delays.py 2026-11-22 [Ausgabeordner]

QUELLE: piebro/deutsche-bahn-data auf Hugging Face (CC BY 4.0, Daten der
Deutschen Bahn). Dort liegen je Tag die Rohantworten der Timetables-API als
Parquet, rund 140 MB: `plan` (Sollfahrplan je Bahnhof und Stunde) und `fchg`
(alle bekannten Änderungen je Bahnhof), alle sechs Stunden abgefragt.

RECHNUNG:
  - Aus `plan`: je Halt die Kennung (s id), Zug (Gattung + Nummer) und ob
    der Zug dort endet - eine Ankunft ohne Abfahrt. Fehlt der Endbahnhof
    (Ziel im Ausland, fehlende Stunde), zählt der letzte bekannte Halt.
  - Aus `fchg`: je Halt die zuletzt gemeldete Ist-Ankunft (ct), Ausfall
    (cs="c") und die Gründe (m t="d", Codes wie bei DbApi::GRUENDE).
  - Verspätung = Ist minus Soll am Endbahnhof, in Minuten. Steht ein
    Endbahnhof in keiner Änderung, war der Zug dort pünktlich (0).
  - Der Tag ist der Starttag des Zuges: die Kennung trägt ihn
    ("...-2611221418-15" = Start 22.11.26 14:18). So passt es zu
    Punctuality::record() in der App, die nach dem ersten Halt datiert.

AUSGABE: <Ausgabeordner>/<Tag>.json, klein (je Zug zwei Zahlen):
  {"date": "2026-11-22", "source": "...", "trains": {"ICE 618": [11, 36], ...}}
  [Minuten] oder [Minuten, Grund-Code]; ausgefallen: ["x"].

  Dazu je Halt: <Ausgabeordner>/stops/<Tag>/<Fach>.json, aufgeteilt nach
  Zugnummer modulo STOP_BUCKETS, damit die Website für einen Zug nur ein
  kleines Stück holen muss:
  {"ICE 618": {"8000261": 3, "8000013": 7}, "RB 17178": {}, ...}
  Ankunftsverspätung in Minuten je EVA-Nummer; fehlende Halte waren
  pünktlich (0), ein leeres Objekt heißt: überall pünktlich. Daraus rechnet
  die App, wie oft ein Umstieg AN DIESEM BAHNHOF gereicht hätte - die
  Verspätung am Ziel sagt dafür wenig, wenn der Zug unterwegs aufholt.

  Und das planmäßige Gleis: <Ausgabeordner>/platforms/<Tag>/<Fach>.json,
  {"ICE 618": {"8000261": "16", ...}} - als Rückfall, wenn eine Quelle
  kein Gleis nennt. Gleise wechseln selten von Tag zu Tag.

Läuft nachts als GitHub Action (.github/workflows/db-delays.yml) und legt
die Dateien in den Zweig `db-delays`. Die Website holt sie sich von dort.
"""
import json, os, re, sys, tempfile, urllib.request
from datetime import date, datetime, timedelta
import xml.etree.ElementTree as ET

import pyarrow.parquet as pq

HF = 'https://huggingface.co'
REPO = 'datasets/piebro/deutsche-bahn-data'
STOP_BUCKETS = 32  # wie DbDelayArchive::STOP_BUCKETS
UA = {'User-Agent': 'train-maxxing (+https://github.com/Lemonatix/train-maxxing)'}


DATEINAME = re.compile(r'date_(\d{4}-\d\d-\d\d)_hour_(\d\d)')


def files_for(tag: date) -> list[str]:
    """Die Rohdateien eines Tages und die erste des Folgetags (späte Ankünfte).

    NACH DEM NAMEN, NICHT NACH DEM ORDNER. Das Archiv legt eine Datei in den
    Ordner des Tages, an dem sie hochgeladen wurde: die Abfragen vom 30.11.
    21-23 Uhr liegen unter day=1, die vom 29.11. 0-1 Uhr unter day=28.
    Gesucht wird deshalb in den Ordnern vom Vortag bis zwei Tage danach, und
    genommen wird, was laut Dateiname ("date_2026-11-30_hour_21_22_23")
    zu diesem Tag gehört - dazu die früheste Datei des Folgetags.
    """
    gefunden: dict[str, tuple[date, int]] = {}
    for i in range(-1, 3):
        d = tag + timedelta(days=i)
        url = f'{HF}/api/{REPO}/tree/main/raw_data/year%3D{d.year}/month%3D{d.month}/day%3D{d.day}'
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                liste = json.load(r)
        except Exception:
            continue
        for x in liste:
            pfad = x['path']
            m = DATEINAME.search(pfad.rsplit('/', 1)[-1])
            if pfad.endswith('.parquet') and m:
                gefunden[pfad] = (date.fromisoformat(m.group(1)), int(m.group(2)))
    eigene = sorted(p for p, (d, _) in gefunden.items() if d == tag)
    folge = sorted((h, p) for p, (d, h) in gefunden.items() if d == tag + timedelta(days=1))
    return eigene + ([folge[0][1]] if folge else [])


def stale(tag: date, ausgabe: str) -> bool:
    """Muss der Tag (neu) gerechnet werden? Ja, wenn es ihn noch nicht gibt
    oder das Archiv inzwischen andere Dateien für ihn hat - es wird
    nachgeliefert, und ein früh gerechneter Tag blieb sonst für immer lückenhaft."""
    try:
        with open(os.path.join(ausgabe, f'{tag.isoformat()}.json'), encoding='utf8') as f:
            alt = json.load(f).get('files')
    except (OSError, ValueError):
        return True
    neu = [p.rsplit('/', 1)[-1] for p in files_for(tag)]
    return bool(neu) and alt != neu


def download(pfad: str, ziel: str) -> None:
    url = f'{HF}/{REPO}/resolve/main/' + pfad.replace('=', '%3D') + '?download=true'
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=600) as r, open(ziel, 'wb') as f:
        while True:
            block = r.read(1 << 20)
            if not block:
                break
            f.write(block)


def ts(t: str | None) -> datetime | None:
    return datetime.strptime(t, '%y%m%d%H%M') if t and len(t) == 10 else None


def parse(dateien: list[str]):
    plan = {}    # id -> (zug, soll_ankunft, endet, eva)
    aend = {}    # id -> (snapshot, ist_ankunft, ausgefallen, [gruende])
    gleise = {}  # zug -> eva -> geplantes Gleis (auch Start- und Endhalt)
    for datei in dateien:
        tab = pq.ParquetFile(datei)
        for batch in tab.iter_batches(columns=['api_name', 'status_code', 'response_data', 'timestamp', 'url'], batch_size=2000):
            for row in batch.to_pylist():
                api = row['api_name']
                if row['status_code'] != '200' or api not in ('timetables/v1/plan', 'timetables/v1/fchg'):
                    continue
                try:
                    doc = ET.fromstring(row['response_data'])
                except ET.ParseError:
                    continue
                snap = row['timestamp']
                # Die EVA-Nummer steht nur in der Abfrage: .../plan/08004760/...
                m = re.search(r'/(?:plan|fchg)/0*(\d+)', row.get('url') or '')
                eva = m.group(1) if m else ''
                for s in doc.iter('s'):
                    sid = s.get('id')
                    if not sid:
                        continue
                    ar = s.find('ar')
                    if api == 'timetables/v1/plan':
                        tl = s.find('tl')
                        halt = s.find('dp') if s.find('dp') is not None else ar
                        if tl is not None and halt is not None and halt.get('pp') and eva:
                            nr = f"{tl.get('c', '').strip()} {tl.get('n', '').strip()}".strip()
                            gleise.setdefault(sid.rsplit('-', 2)[1][:6] if sid.count('-') >= 2 else '', {}) \
                                .setdefault(nr, {})[eva] = halt.get('pp').split()[0]  # "8 D-F" -> "8"
                        if tl is None or ar is None:
                            continue
                        zug = f"{tl.get('c', '').strip()} {tl.get('n', '').strip()}".strip()
                        plan[sid] = (zug, ar.get('pt'), s.find('dp') is None, eva)
                    elif ar is not None:
                        alt = aend.get(sid)
                        if alt is not None and alt[0] > snap:
                            continue
                        gruende = [m.get('c') for m in ar.iter('m') if m.get('t') == 'd' and m.get('c')]
                        aend[sid] = (snap, ar.get('ct'), ar.get('cs') == 'c', gruende)
    return plan, aend, gleise


def compute(tag: date, plan: dict, aend: dict) -> dict:
    kennung = tag.strftime('%y%m%d')
    # Je Fahrt der letzte Halt, den das Archiv kennt: der Endbahnhof, oder -
    # endet der Zug im Ausland (RJ, EC) oder fehlt die Stunde mit seiner
    # Ankunft - der letzte deutsche Halt davor. Sonst fehlten solche Tage.
    letzter = {}
    for sid, (zug, soll, endet, _eva) in plan.items():
        teile = sid.rsplit('-', 2)
        if not zug or len(teile) != 3 or not teile[1].startswith(kennung) or not teile[2].isdigit():
            continue
        fahrt = teile[0] + '-' + teile[1]
        alt = letzter.get(fahrt)
        if alt is None or (endet, int(teile[2])) > (alt[1], alt[0]):
            letzter[fahrt] = (int(teile[2]), endet, sid)
    zuege = {}
    for _, _, sid in letzter.values():
        zug, soll, endet, _eva = plan[sid]
        a = aend.get(sid)
        if a is not None and a[2]:
            wert = ['x']
        else:
            p, i = ts(soll), ts(a[1]) if a else None
            if p is None:
                continue
            minuten = int(round((i - p).total_seconds() / 60)) if i else 0
            # Mehr als 5 min zu früh: fehlende letzte Meldung oder anderes
            # Ziel, kein echter Wert (ICE 1060 am 22.11.26: -29).
            if minuten < -5:
                continue
            wert = [minuten] + ([int(a[3][-1])] if a and a[3] and a[3][-1].isdigit() and minuten > 0 else [])
        # Dieselbe Nummer zweimal am Tag (selten): die größere Verspätung.
        alt = zuege.get(zug)
        if alt is None or (isinstance(wert[0], int) and isinstance(alt[0], int) and wert[0] > alt[0]):
            zuege[zug] = wert
    return zuege


def bucket(zug: str) -> int:
    """Das Fach eines Zuges: Nummer modulo STOP_BUCKETS (PHP rechnet gleich)."""
    nummer = zug.rsplit(' ', 1)[-1]
    return int(nummer) % STOP_BUCKETS if nummer.isdigit() else sum(nummer.encode()) % STOP_BUCKETS


def compute_stops(tag: date, plan: dict, aend: dict) -> dict:
    """Je Zug die Ankunftsverspätung an jedem Halt mit Verspätung."""
    kennung = tag.strftime('%y%m%d')
    zuege: dict[str, dict[str, int]] = {}
    for sid, (zug, soll, _endet, eva) in plan.items():
        teile = sid.rsplit('-', 2)
        if not zug or not eva or len(teile) != 3 or not teile[1].startswith(kennung):
            continue
        halte = zuege.setdefault(zug, {})
        a = aend.get(sid)
        if a is None or a[2] or not a[1]:
            continue  # pünktlich, oder Halt ausgefallen (zählt nicht)
        p, i = ts(soll), ts(a[1])
        if p is None or i is None:
            continue
        minuten = int(round((i - p).total_seconds() / 60))
        if minuten > 0:
            # Dieselbe Nummer zweimal am Tag: die größere Verspätung.
            halte[eva] = max(minuten, halte.get(eva, 0))
    return zuege


def main() -> None:
    # --stale TAG ORDNER: Exit 0, wenn der Tag (neu) gerechnet werden muss.
    if len(sys.argv) > 3 and sys.argv[1] == '--stale':
        sys.exit(0 if stale(date.fromisoformat(sys.argv[2]), sys.argv[3]) else 1)
    tag = date.fromisoformat(sys.argv[1]) if len(sys.argv) > 1 else date.today() - timedelta(days=1)
    ausgabe = sys.argv[2] if len(sys.argv) > 2 else 'out'
    os.makedirs(ausgabe, exist_ok=True)
    pfade = files_for(tag)
    if not pfade:
        sys.exit(f'Keine Rohdaten für {tag} im Archiv.')
    with tempfile.TemporaryDirectory() as tmp:
        dateien = []
        for p in pfade:
            ziel = os.path.join(tmp, os.path.basename(p))
            download(p, ziel)
            dateien.append(ziel)
        plan, aend, gleise = parse(dateien)
    zuege = compute(tag, plan, aend)
    faecher: dict[int, dict] = {}
    for zug, halte in compute_stops(tag, plan, aend).items():
        faecher.setdefault(bucket(zug), {})[zug] = halte
    ordner = os.path.join(ausgabe, 'stops', tag.isoformat())
    os.makedirs(ordner, exist_ok=True)
    for fach in range(STOP_BUCKETS):
        with open(os.path.join(ordner, f'{fach}.json'), 'w', encoding='utf8') as f:
            json.dump(faecher.get(fach, {}), f, ensure_ascii=False, separators=(',', ':'))
    with open(os.path.join(ausgabe, f'{tag.isoformat()}.json'), 'w', encoding='utf8') as f:
        json.dump({'date': tag.isoformat(), 'trains': zuege,
                   'source': 'Deutsche Bahn (CC BY 4.0) via piebro/deutsche-bahn-data',
                   # Woraus gerechnet - siehe stale().
                   'files': [p.rsplit('/', 1)[-1] for p in pfade]},
                  f, ensure_ascii=False, separators=(',', ':'))
    # Gleise der Züge, die an diesem Tag starten (Kennung JJMMTT).
    gfaecher: dict[int, dict] = {}
    for zug, halte in gleise.get(tag.strftime('%y%m%d'), {}).items():
        gfaecher.setdefault(bucket(zug), {})[zug] = halte
    ordner = os.path.join(ausgabe, 'platforms', tag.isoformat())
    os.makedirs(ordner, exist_ok=True)
    for fach in range(STOP_BUCKETS):
        with open(os.path.join(ordner, f'{fach}.json'), 'w', encoding='utf8') as f:
            json.dump(gfaecher.get(fach, {}), f, ensure_ascii=False, separators=(',', ':'))
    print(f'{tag}: {len(zuege)} Züge aus {len(pfade)} Dateien')


if __name__ == '__main__':
    main()
