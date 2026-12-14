"""
Verspätung am Ziel je Zug und Tag für Österreich, aus den Zuglaufdaten der
ÖBB-Infrastruktur - das Gegenstück zu bin/db_daily_delays.py und
bin/ch_daily_delays.py.

    python3 bin/at_daily_delays.py <Ausgabeordner> [--zip datei.zip] [--days 40]

QUELLE: data.oebb.at, Datensatz "Datenbereitstellung Delegierte Verordnung
(EU) 2024/490", Ressource "Zuglaufdaten (CSV)". Ein ZIP (rund 50 MB) mit
einer CSV je Woche, wöchentlich ergänzt und etwa zwei Wochen hinter dem
heutigen Tag. Lizenz CC BY 3.0 AT, Namensnennung "Datenquelle:
ÖBB-Infrastruktur AG" (steht in `source` und in der App unter "Quelle").

SPALTEN: zugnummer, betriebstag, abfahrtzeit_soll, abfahrtzeit_ist,
start_betriebsstelle, ankunftzeit_soll, ankunftzeit_ist, ziel_betriebsstelle,
fahrzeit_delta. Je Zug und Tag eine Zeile, vom ersten bis zum letzten Halt
im Netz der ÖBB - bei Zügen ins Ausland also bis zur Grenze. Eine Gattung
steht nicht drin, nur die Nummer.

RECHNUNG:
  - Verspätung = Ist- minus Soll-Ankunft am Ziel, in ganzen Minuten.
  - Ohne Ist-Ankunft: steht der Zug in der Ausfall-Datei der Woche
    (*_ausgefallen.csv), ["x"]; sonst kein Wert.

AUSGABE (im Unterordner at/, Schlüssel nur die Nummer):
  <Ausgabe>/at/<Tag>.json
    {"date": "...", "source": "ÖBB-Infrastruktur AG", "trains": {"3829": [2], "1505": ["x"], ...}}
  <Ausgabe>/at/.stand  - Last-Modified des ZIP, damit es nur nach einer
    Aktualisierung neu geholt wird.

Die Website (lib/DbDelayArchive.php) nimmt Österreich nur, wenn weder DB
noch Schweiz den Zug kennen.
"""

import csv
import io
import json
import os
import sys
import urllib.request
import zipfile
from datetime import date, datetime, timedelta

URL = 'https://static.web.oebb.at/open-data/infra/datenbereitstellung/delVO_mmtis/mmtis_zugfahrten.zip'
UA = 'train-maxxing (+https://github.com/Lemonatix/train-maxxing)'
QUELLE = 'ÖBB-Infrastruktur AG (Zuglaufdaten, CC BY 3.0 AT)'


def zeit(s):
    return datetime.strptime(s, '%Y-%m-%dT%H:%M:%S%z')


def verspaetung(zeile):
    """Minuten am Ziel oder None."""
    soll, ist = zeile.get('ankunftzeit_soll', ''), zeile.get('ankunftzeit_ist', '')
    if not soll or not ist:
        return None
    try:
        return round((zeit(ist) - zeit(soll)).total_seconds() / 60)
    except ValueError:
        return None


def tage(zf, ab):
    """{Tag: {Nummer: [Minuten] | ["x"]}} für alle Tage ab `ab`."""
    out = {}
    namen = sorted(n for n in zf.namelist() if n.endswith('_mmtis_zugfahrten.csv'))
    for name in namen:
        # Die Datei trägt das Datum ihrer Veröffentlichung, die Fahrten sind
        # aus der Woche davor - eine Woche Spielraum.
        try:
            stand = date.fromisoformat(os.path.basename(name)[:10])
        except ValueError:
            continue
        if stand < ab:
            continue
        ausfall = set()
        name_x = name.replace('_mmtis_zugfahrten.csv', '_mmtis_zugfahrten_ausgefallen.csv')
        if name_x in zf.namelist():
            with zf.open(name_x) as f:
                for z in csv.DictReader(io.TextIOWrapper(f, 'utf-8-sig')):
                    ausfall.add((z['zugnummer'].strip(), z['betriebstag']))
        with zf.open(name) as f:
            for z in csv.DictReader(io.TextIOWrapper(f, 'utf-8-sig')):
                tag, nr = z['betriebstag'], z['zugnummer'].strip()
                if not nr or tag < ab.isoformat():
                    continue
                v = verspaetung(z)
                if v is not None:
                    out.setdefault(tag, {})[nr] = [v]
                elif (nr, tag) in ausfall:
                    out.setdefault(tag, {})[nr] = ['x']
    return out


def holen(ausgabe):
    """Das ZIP als Bytes, oder None, wenn es sich seit dem letzten Lauf nicht geändert hat."""
    stand_datei = os.path.join(ausgabe, 'at', '.stand')
    alt = open(stand_datei).read().strip() if os.path.exists(stand_datei) else ''
    kopf = urllib.request.urlopen(urllib.request.Request(URL, method='HEAD', headers={'User-Agent': UA}), timeout=60)
    neu = kopf.headers.get('Last-Modified', '')
    if neu and neu == alt:
        return None, neu
    with urllib.request.urlopen(urllib.request.Request(URL, headers={'User-Agent': UA}), timeout=600) as r:
        return r.read(), neu


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    ausgabe = argv[1]
    zip_pfad = argv[argv.index('--zip') + 1] if '--zip' in argv else None
    n = int(argv[argv.index('--days') + 1]) if '--days' in argv else 40
    os.makedirs(os.path.join(ausgabe, 'at'), exist_ok=True)

    stand = ''
    if zip_pfad:
        daten = open(zip_pfad, 'rb').read()
    else:
        daten, stand = holen(ausgabe)
        if daten is None:
            print('ÖBB-Zuglaufdaten unverändert')
            return 0

    ab = date.today() - timedelta(days=n)
    with zipfile.ZipFile(io.BytesIO(daten)) as zf:
        alle = tage(zf, ab)
    for tag, zuege in sorted(alle.items()):
        with open(os.path.join(ausgabe, 'at', tag + '.json'), 'w', encoding='utf-8') as f:
            json.dump({'date': tag, 'source': QUELLE, 'trains': zuege}, f, ensure_ascii=False, separators=(',', ':'))
        print(tag, len(zuege), 'Züge')
    if stand:
        with open(os.path.join(ausgabe, 'at', '.stand'), 'w') as f:
            f.write(stand)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
