#!/usr/bin/env python3
"""
Die FAHRTRICHTUNG der Rolltreppen in die Wegenetze nachtragen.

    python3 bin/add_conveying.py            alle Netze in public/api/data/walks
    python3 bin/add_conveying.py 8500010 …  nur diese (EVA-Nummern)

WOZU: Rolltreppen liegen oft paarweise nebeneinander, eine fährt hinauf, eine
hinunter. Ohne Richtung nahm die Suche irgendeine - in Basel SBB an Gleis 4
die Abwärts-Rolltreppe nach oben, obwohl die Aufwärts-Rolltreppe direkt
daneben liegt.

OSM: `conveying=forward` fährt in Richtung des Weges, `backward` dagegen,
`reversible`/`yes` mal so, mal so (bleibt offen). Am Abschnitt steht danach
`conveying` relativ zu a -> b: "forward" heißt, nur von a nach b.

Neue Netze aus bin/build_walks.py tragen das Feld schon; das hier ist für
die vorhandenen.
"""
import glob
import json
import os
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
WALKS = os.path.join(ROOT, 'public', 'api', 'data', 'walks')
ENDPOINTS = [
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
]
UA = 'train-maxxing add_conveying'


def overpass(q):
    for v in range(6):
        url = ENDPOINTS[v % len(ENDPOINTS)]
        try:
            req = urllib.request.Request(url, data=urllib.parse.urlencode({'data': q}).encode(),
                                         headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001 - jeder Fehler: nächster Server
            print(f'    {url.split("/")[2]}: {e}', file=sys.stderr)
            time.sleep(5 * (v + 1))
    return None


def main():
    nur = [a for a in sys.argv[1:] if a.isdigit()]
    for f in sorted(glob.glob(os.path.join(WALKS, '*.json'))):
        eva = os.path.basename(f)[:-5]
        if not eva.isdigit() or (nur and eva not in nur):
            continue
        with open(f, encoding='utf-8') as fh:
            w = json.load(fh)
        rolltreppen = [e for e in w.get('edges', []) if e.get('kind') == 'escalator']
        if not rolltreppen:
            continue
        pts = [n for n in w['nodes'].values()]
        lat = sum(p[0] for p in pts) / len(pts)
        lon = sum(p[1] for p in pts) / len(pts)
        r = max(max(abs(p[0] - lat) * 111320 for p in pts), 200) + 100
        res = overpass(f'[out:json][timeout:60];way(around:{int(r)},{lat:.6f},{lon:.6f})["conveying"];out body;')
        if res is None:
            print(f'{w.get("name", eva)}: Overpass antwortet nicht')
            continue
        richtung = {}
        for e in res.get('elements', []):
            c = e.get('tags', {}).get('conveying')
            if c in ('forward', 'backward') and len(e.get('nodes', [])) >= 2:
                a, b = str(e['nodes'][0]), str(e['nodes'][-1])
                richtung[(a, b)] = c
                richtung[(b, a)] = 'backward' if c == 'forward' else 'forward'
        n = 0
        for e in rolltreppen:
            k = (e['a'].split('@')[0], e['b'].split('@')[0])
            if k in richtung:
                if e.get('conveying') != richtung[k]:
                    e['conveying'] = richtung[k]
                    n += 1
            elif 'conveying' in e:
                del e['conveying']
                n += 1
        mit = sum(1 for e in rolltreppen if 'conveying' in e)
        print(f'{w.get("name", eva):30s} {len(rolltreppen):3d} Rolltreppen, {mit:3d} mit Richtung, {n} geändert')
        if n:
            with open(f, 'w', encoding='utf-8') as fh:
                json.dump(w, fh, ensure_ascii=False, separators=(',', ':'))
        time.sleep(1)


if __name__ == '__main__':
    main()
