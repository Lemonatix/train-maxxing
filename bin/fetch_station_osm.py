"""
Rohdaten vieler Bahnhöfe aus OpenStreetMap, einmal geholt für
bin/build_platform_exits.py und bin/build_platform_meters.py.

    python3 bin/fetch_station_osm.py <ziele.json> <ausgabeordner>

<ziele.json>: {"<EVA>": [Name, Breite, Länge, …], …}. Je Bahnhof entsteht
<ausgabeordner>/<EVA>.json mit Bahnsteigen, Gleisen, Treppen, Rolltreppen,
Aufzügen und Abschnittsschildern, im Format von Overpass (`out body geom`),
damit die Auswertung nur eines kennen muss.

QUELLE: qlever.dev, die SPARQL-Suche der Universität Freiburg über den
ganzen OpenStreetMap-Bestand. Die Overpass-Server waren am 23.12.2026 über
Stunden ausgelastet. ALLE Bahnhöfe in einer Anfrage je Merkmal: jede geht dort
über den weltweiten Bestand, 300 Bahnhöfe kosten 2 Sekunden, einzeln gefragt
war das Kontingent (600 s je Stunde) nach 20 aufgebraucht. Danach die Merkmale
der gefundenen Objekte. Bei 429 wird gewartet, solange der Dienst es verlangt.
Zwischenstände liegen in <ausgabeordner>/.teile, ein Neustart macht weiter.

Daten: © OpenStreetMap-Mitwirkende, ODbL.
"""
import hashlib, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

URL = 'https://qlever.dev/api/osm-planet'
KEY = 'https://www.openstreetmap.org/wiki/Key:'
KOPF = f'PREFIX osmkey: <{KEY}>\nPREFIX geo: <http://www.opengis.net/ont/geosparql#>\nPREFIX geof: <http://www.opengis.net/def/function/geosparql/>\n'
PAUSE_S = 3
R_KM = 0.45
JE_BLOCK = 1500

TEILE = [
    ('railway', 'platform'), ('railway', 'platform_edge'), ('railway', 'rail'),
    ('public_transport', 'platform'), ('public_transport', 'platform_section_sign'),
    ('highway', 'steps'), ('highway', 'elevator'), ('conveying', None), ('railway:platform:section', None),
]


def frage(ordner, sparql):
    datei = f'{ordner}/.teile/{hashlib.sha1(sparql.encode()).hexdigest()}.json'
    if os.path.exists(datei):
        return json.load(open(datei, encoding='utf8'))
    for versuch in range(8):
        req = urllib.request.Request(URL, data=urllib.parse.urlencode({'query': KOPF + sparql}).encode(),
                                     headers={'User-Agent': 'station-build/1.0', 'Accept': 'application/sparql-results+json'})
        t = time.time()
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                zeilen = [{k: v['value'] for k, v in z.items()} for z in json.load(r)['results']['bindings']]
            print(f'  {len(zeilen)} Zeilen, {time.time() - t:.1f} s', flush=True)
            json.dump(zeilen, open(datei, 'w', encoding='utf8'), ensure_ascii=False)
            time.sleep(PAUSE_S)
            return zeilen
        except urllib.error.HTTPError as e:
            text = e.read().decode('utf8', 'replace')
            warten = str(e.headers.get('Retry-After') or '')
            if 'timed out' in text:
                sys.exit('Anfrage zu groß: ' + text[:200])
            print('  ', e.code, 'warten', warten, flush=True)
            time.sleep(int(warten) + 20 if warten.isdigit() else 60)
    sys.exit('antwortet nicht')


def punkte(text):
    return [{'lat': float(b), 'lon': float(a)} for a, b in re.findall(r'(-?[\d.]+) (-?[\d.]+)', text)]


def element(o, wkt):
    """Ein Objekt von qlever.dev als Element von Overpass."""
    art, nr = o.rsplit('/', 2)[-2:]
    e = {'type': art, 'id': int(nr), 'tags': {}}
    if wkt.startswith('POINT'):
        e.update(punkte(wkt)[0])
    elif art == 'way':
        e['geometry'] = punkte(wkt)
    else:
        # Nur die äußeren Ringe: Löcher im Bahnsteig sind für die Lage egal.
        ringe = re.findall(r'\(\(([^)]*)\)', wkt) if 'POLYGON' in wkt else re.findall(r'\(([^()]*)\)', wkt)
        e['members'] = [{'type': 'way', 'role': 'outer', 'geometry': punkte(r)} for r in ringe]
    return e


def main():
    ziele = json.load(open(sys.argv[1], encoding='utf8'))
    ordner = sys.argv[2]
    os.makedirs(ordner + '/.teile', exist_ok=True)
    offen = {eva: z for eva, z in sorted(ziele.items()) if not os.path.exists(f'{ordner}/{eva}.json')}
    print(len(offen), 'offen', flush=True)
    if not offen:
        return
    orte = ' '.join(f'("{eva}" "POINT({z[2]:.5f} {z[1]:.5f})"^^geo:wktLiteral)' for eva, z in offen.items())
    je = {eva: set() for eva in offen}
    el = {}
    for k, v in TEILE:
        print(k, v or '*', flush=True)
        merkmal = f'<{KEY}{k}> ' + (f'"{v}"' if v else '?w')
        for z in frage(ordner, f'SELECT DISTINCT ?eva ?o ?wkt WHERE {{ {{ SELECT ?o ?wkt WHERE {{ ?o {merkmal} . ?o geo:hasGeometry/geo:asWKT ?wkt }} }} '
                               f'VALUES (?eva ?ort) {{ {orte} }} FILTER(geof:distance(?wkt, ?ort) <= {R_KM}) }}'):
            el.setdefault(z['o'], element(z['o'], z['wkt']))
            je[z['eva']].add(z['o'])
    alle = sorted(el)
    print(len(alle), 'Objekte, jetzt ihre Merkmale', flush=True)
    for i in range(0, len(alle), JE_BLOCK):
        werte = ' '.join(f'<{o}>' for o in alle[i:i + JE_BLOCK])
        for z in frage(ordner, f'SELECT ?o ?p ?v WHERE {{ VALUES ?o {{ {werte} }} ?o ?p ?v }}'):
            if z['p'].startswith(KEY):
                el[z['o']]['tags'][urllib.parse.unquote(z['p'][len(KEY):])] = z['v']
    for eva, objekte in je.items():
        with open(f'{ordner}/{eva}.json', 'w', encoding='utf8') as f:
            json.dump({'elements': [el[o] for o in sorted(objekte)]}, f, ensure_ascii=False)
    print('fertig,', sum(1 for o in je.values() if not o), 'ohne Daten', flush=True)


if __name__ == '__main__':
    main()
