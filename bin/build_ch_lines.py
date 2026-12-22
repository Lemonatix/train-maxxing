#!/usr/bin/env python3
"""
Liniennummern der Schweizer IR und IC: "IR 2287" ist am Bahnsteig der IR 37.

    python3 bin/build_ch_lines.py [Tag ...]      # sonst die letzten drei Tage

HAFAS (ÖBB) kennt bei Schweizer IR und IC nur die Zugnummer. Welche Linie
das ist, steht in den Ist-Daten von opentransportdata.swiss (LINIEN_TEXT) -
derselbe Datensatz wie in bin/ch_daily_delays.py, je Tag rund 400 MB, die
hier nur durchlaufen und nicht gespeichert werden.

Ausgabe: public/api/data/ch_lines.json, {"IR": {"2287": "37", ...}, "IC": ...}.
Internationale IC (IC 187) haben keine Linie und fehlen deshalb.

WANN: einmal nach jedem Fahrplanwechsel im Dezember, am besten mit einem
Werktag, einem Samstag und einem Sonntag.
"""
import io, json, os, re, sys, urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from datetime import date, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ch_daily_delays import UA, url_for  # noqa: E402

ZIEL = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'api', 'data', 'ch_lines.json')
FELDER = ('PRODUKT_ID', 'LINIEN_ID', 'LINIEN_TEXT', 'VERKEHRSMITTEL_TEXT')


def tag_lesen(tag: date) -> dict:
    """{('IR', '2287'): {'37': Anzahl Halte}} eines Betriebstags."""
    url = url_for(tag)
    if not url:
        print(f'{tag}: nicht (mehr) im Datensatz', file=sys.stderr)
        return {}
    zahl = defaultdict(Counter)
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=900) as r:
        zeilen = io.TextIOWrapper(r, encoding='utf-8-sig', errors='replace')
        kopf = next(zeilen).strip().split(';')
        produkt, nummer, linie, gattung = (kopf.index(f) for f in FELDER)
        for z in zeilen:
            if ';IR;' not in z and ';IC;' not in z:
                continue
            f = z.rstrip('\n').split(';')
            if len(f) < len(kopf) or f[produkt] != 'Zug' or f[gattung] not in ('IR', 'IC'):
                continue
            m = re.fullmatch(f[gattung] + r'\s?(\d{1,2})', f[linie].strip())
            if m and f[nummer].isdigit():
                zahl[(f[gattung], f[nummer].lstrip('0'))][m.group(1)] += 1
    print(f'{tag}: {len(zahl)} Züge mit Linie', file=sys.stderr)
    return dict(zahl)


def main() -> None:
    tage = [date.fromisoformat(a) for a in sys.argv[1:]] \
        or [date.today() - timedelta(days=i) for i in (1, 2, 3)]
    summe = defaultdict(Counter)
    with ProcessPoolExecutor(max_workers=3) as pool:
        for teil in pool.map(tag_lesen, tage):
            for k, c in teil.items():
                summe[k].update(c)
    if len(summe) < 500:
        sys.exit(f'Nur {len(summe)} Züge gefunden - Datei bleibt, wie sie ist.')
    aus = {g: {n: summe[(g, n)].most_common(1)[0][0]
               for n in sorted((n for gg, n in summe if gg == g), key=int)} for g in ('IR', 'IC')}
    with open(ZIEL, 'w', encoding='utf-8') as f:
        json.dump(aus, f, separators=(',', ':'))
        f.write('\n')
    print({g: len(v) for g, v in aus.items()}, os.path.getsize(ZIEL), 'Byte')


if __name__ == '__main__':
    main()
