"""
Hauptstrecken der Bahn aus OpenStreetMap holen - Rohdaten für
bin/build_main_lines.py.

    python3 bin/fetch_main_lines.py <rohdatenordner>

Gefragt wird Overpass in Feldern von zwei Grad, eins nach dem anderen und mit
Pause: der Dienst ist kostenlos und gehört allen. Was schon da ist, wird nicht
noch einmal geholt - nach einem Abbruch einfach wieder starten.

Daten: © OpenStreetMap-Mitwirkende, ODbL.
"""
import json, os, sys, time, urllib.error, urllib.parse, urllib.request

ROH = sys.argv[1]
URL = 'https://overpass-api.de/api/interpreter'
SUED, NORD, WEST, OST, FELD = 45, 55, 3, 19, 2
# usage=main sind die Hauptbahnen; reine Güterstrecken interessieren hier nicht.
FRAGE = ('[out:json][timeout:120];way["railway"="rail"]["usage"="main"][!"service"]["railway:traffic_mode"!="freight"]'
         '({},{},{},{});out skel geom qt;')


def hole(s, w):
    daten = urllib.parse.urlencode({'data': FRAGE.format(s, w, s + FELD, w + FELD)}).encode()
    for versuch in range(5):
        try:
            r = urllib.request.Request(URL, data=daten, headers={'User-Agent': 'rail-map-build/1.0'})
            d = json.load(urllib.request.urlopen(r, timeout=150))
            if 'remark' not in d:
                return d['elements']
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
            print('  noch einmal:', e, flush=True)
        time.sleep(20 * (versuch + 1))
    sys.exit(f'Feld {s},{w}: keine Antwort')


os.makedirs(ROH, exist_ok=True)
for s in range(SUED, NORD + 1, FELD):
    for w in range(WEST, OST, FELD):
        ziel = os.path.join(ROH, f'{s}_{w}.json')
        if os.path.exists(ziel):
            continue
        wege = {e['id']: [[round(p['lat'], 5), round(p['lon'], 5)] for p in e['geometry']] for e in hole(s, w)}
        with open(ziel + '.tmp', 'w') as f:
            json.dump(wege, f, separators=(',', ':'))
        os.rename(ziel + '.tmp', ziel)
        print(s, w, len(wege), 'Wege', flush=True)
        time.sleep(3)
print('FERTIG', flush=True)
