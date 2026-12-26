"""
Fehlen in den Wegenetzen Treppen, Rolltreppen, Rampen oder Aufzüge?

    python3 bin/check_walk_exits.py <ziele.json> <rohdatenordner> [--ergaenzen]

Vergleicht jeden Abgang an einem Bahnsteig aus OpenStreetMap mit
public/api/data/walks/<EVA>.json: Vom einen Ende muss das Netz direkt zum
anderen führen, auf eine andere Ebene. Rohdaten holt das Skript selbst
(qlever.dev, siehe bin/fetch_station_osm.py) - für alle Bahnhöfe zusammen in
gut einer Minute. <ziele.json> wird angelegt, wenn es fehlt.

--ergaenzen trägt ein, was sich eindeutig verbinden lässt, als ENTWURF
(`reviewed: false`, note "abgang"): Ausgeliefert wird ein solches Stück erst,
wenn ein Mensch es freigegeben hat (StationWalks.php).

ANLASS (26.12.2026): In Baden (CH) fehlte der südliche Abgang von Gleis 4/5,
eine Rampe mit nur level=-1. Beide Enden lagen im Netz unten, der Weg lief
außen herum. Die Prüfung fand an 110 Bahnhöfen rund 100 weitere, die sich verbinden
ließen. In Wörgl und Heidelberg ging es deshalb nur über die Aufzüge.

Daten: © OpenStreetMap-Mitwirkende, ODbL.
"""
import collections, glob, heapq, importlib.util, json, math, os, sys

HIER = os.path.dirname(os.path.abspath(__file__))
WALKS = os.path.join(HIER, '..', 'public', 'api', 'data', 'walks')
NAH_M = 2.5         # so nah am Ende eines Abgangs muss ein Netzpunkt liegen
RAMPE_M = 15        # kürzer schafft keine Rampe ein Stockwerk (Biel: nur ihr unterstes Stück)
BAHNSTEIG_M = 45    # so weit vom Einstieg gehört ein Punkt noch zum Bahnsteig
EBENE = {'Treppe': 'steps', 'Rolltreppe': 'escalator', 'Aufzug': 'elevator', 'Rampe': 'walk'}


def netze():
    for f in sorted(glob.glob(WALKS + '/*.json')):
        with open(f, encoding='utf8') as h:
            d = json.load(h)
        if 'nodes' in d:
            yield f, os.path.basename(f)[:-5], d


def hole(ziele, ordner):
    if not os.path.exists(ziele):
        z = {}
        for _, eva, d in netze():
            b = [d['nodes'][n] for e in d['edges'] if e['kind'] == 'board' for n in (e['a'], e['b']) if n in d['nodes']]
            z[eva] = [d.get('name'), (min(p[0] for p in b) + max(p[0] for p in b)) / 2, (min(p[1] for p in b) + max(p[1] for p in b)) / 2]
        with open(ziele, 'w', encoding='utf8') as h:
            json.dump(z, h, ensure_ascii=False)
    spec = importlib.util.spec_from_file_location('station_osm', os.path.join(HIER, 'fetch_station_osm.py'))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    m.TEILE = [('highway', 'steps'), ('highway', 'elevator'), ('conveying', None), ('incline', None)]
    sys.argv = ['fetch_station_osm.py', ziele, ordner]
    m.main()


def steil(t):
    """Eine Rampe, kein ebener Weg mit 0,3 % Neigung."""
    i = t.get('incline', '')
    if i in ('up', 'down'):
        return True
    try:
        return abs(float(i.rstrip('%° '))) >= 4
    except ValueError:
        return False


def art_von(e):
    t = e['tags']
    if t.get('access') in ('no', 'private') or t.get('railway'):
        return None
    if e['type'] == 'node':
        return 'Aufzug' if t.get('highway') == 'elevator' else None
    if not e.get('geometry') or t.get('highway') not in ('steps', 'footway', 'corridor', 'path', 'pedestrian'):
        return None
    if 'conveying' in t:
        return 'Rolltreppe'
    return 'Treppe' if t['highway'] == 'steps' else 'Rampe' if steil(t) else None


class Netz:
    def __init__(self, d):
        self.N = d['nodes']
        self.kx = math.cos(math.radians(next(iter(self.N.values()))[0])) * 111320
        self.X = {n: self.xy(p[0], p[1]) for n, p in self.N.items()}
        self.adj = collections.defaultdict(list)
        self.senkrecht = set()
        self.mitten = collections.defaultdict(list)  # Zelle -> Zwischenpunkte von Wegstücken
        gleise, einstieg = set(d['tracks'].values()), set()
        for e in d['edges']:
            if e['a'] not in self.N or e['b'] not in self.N:
                continue
            if e['kind'] == 'board':
                einstieg |= {e['a'], e['b']} - gleise
                continue
            p = [self.X[e['a']], *[self.xy(q[0], q[1]) for q in e.get('via', [])], self.X[e['b']]]
            m = sum(math.dist(a, b) for a, b in zip(p, p[1:]))
            for i, q in enumerate(p[1:-1]):
                self.mitten[int(q[0] // 10), int(q[1] // 10)].append((q, e, i))
            self.adj[e['a']].append((e['b'], m))
            self.adj[e['b']].append((e['a'], m))
            if self.N[e['a']][2] != self.N[e['b']][2]:
                self.senkrecht |= {e['a'], e['b']}
        # Der Bahnsteig: was von einem Einstieg aus auf derselben Ebene nah ist.
        self.bahnsteig = self.weit({n: 0 for n in einstieg}, BAHNSTEIG_M, eben=True)
        self.zelle = collections.defaultdict(list)
        for n, p in self.X.items():
            self.zelle[int(p[0] // 10), int(p[1] // 10)].append(n)

    def xy(self, lat, lon):
        return lon * self.kx, lat * 111320

    def weit(self, start, grenze, eben=False):
        d, h = dict(start), [(m, n) for n, m in start.items()]
        heapq.heapify(h)
        while h:
            m, u = heapq.heappop(h)
            if m > d[u]:
                continue
            for v, l in self.adj[u]:
                if m + l <= grenze and m + l < d.get(v, math.inf) and not (eben and self.N[v][2] != self.N[u][2]):
                    d[v] = m + l
                    heapq.heappush(h, (m + l, v))
        return d

    def nah(self, p, r):
        i, j = int(p[0] // 10), int(p[1] // 10)
        return sorted((n for x in (-1, 0, 1) for y in (-1, 0, 1) for n in self.zelle[i + x, j + y] if math.dist(self.X[n], p) <= r),
                      key=lambda n: math.dist(self.X[n], p))


    def auf_weg(self, p, r):
        """Wegstücke, auf denen p als Zwischenpunkt liegt: [(Kante, Nummer des Punkts)]."""
        i, j = int(p[0] // 10), int(p[1] // 10)
        return [(e, k) for x in (-1, 0, 1) for y in (-1, 0, 1) for q, e, k in self.mitten[i + x, j + y] if math.dist(q, p) <= r]


def pruefe(d, elemente):
    """-> (Zahl je Art, [(Art, OSM-Element, a, b)]) - a/b None, wenn unklar ist, was zu verbinden wäre."""
    z, zahl, fehlt = Netz(d), collections.Counter(), []
    for e in elemente:
        art = art_von(e)
        if art is None:
            continue
        if art == 'Aufzug':
            p = z.xy(e['lat'], e['lon'])
            hier = z.nah(p, 4)
            if not any(n in z.bahnsteig for n in hier):
                continue
            zahl[art] += 1
            if any(n in z.senkrecht for n in hier):
                continue
            oben = next(n for n in hier if n in z.bahnsteig)
            andere = [n for n in hier if 0 < abs(z.N[n][2] - z.N[oben][2]) <= 1]
            fehlt.append((art, e, oben, andere[0] if len({z.N[n][2] for n in andere}) == 1 else None))
            continue
        g = [z.xy(p['lat'], p['lon']) for p in e['geometry']]
        lang = sum(math.dist(a, b) for a, b in zip(g, g[1:]))
        if not 3 <= lang <= 150:
            continue
        enden = z.nah(g[0], NAH_M), z.nah(g[-1], NAH_M)
        auf = [[n for n in x if n in z.bahnsteig] for x in enden]
        if not auf[0] and not auf[1]:
            continue
        zahl[art] += 1
        gut, paare = False, []
        for i in (0, 1):
            for p in auf[i][:4]:
                da = z.weit({p: 0}, lang * 1.5 + 15)
                gut |= any(n in da and z.N[n][2] != z.N[p][2] for n in enden[1 - i])
                # Kurze Stufen auf dem Bahnsteig selbst wechseln keine Ebene.
                gut |= art != 'Rolltreppe' and lang < 12 and any(n in da for n in enden[1 - i])
                paare += [(p, n) if i == 0 else (n, p) for n in enden[1 - i] if 0 < abs(z.N[n][2] - z.N[p][2]) <= 1]
        if gut:
            continue
        # Eindeutig nur, wenn alle Paare dieselben zwei Ebenen meinen.
        ebenen = {(z.N[a][2], z.N[b][2]) for a, b in paare}
        if ebenen:
            a, b = paare[0] if len(ebenen) == 1 else (None, None)
            fehlt.append((art, e, a, b))
            continue
        # DAS ANDERE ENDE LIEGT MITTEN AUF EINEM WEGSTÜCK: Das Netz ist
        # ausgedünnt, die Rampe und der Gang dahinter sind dort eine Kante.
        weiter = None
        for i in (0, 1):
            for p in auf[i][:4]:
                for k, nr in z.auf_weg(g[-1 if i == 0 else 0], NAH_M):
                    da = z.weit({p: 0}, lang * 1.5 + 15)
                    if p in (k['a'], k['b']) or k['a'] in da or k['b'] in da:
                        gut = gut or z.N[k['a']][2] != z.N[k['b']][2] or (art != 'Rolltreppe' and lang < 12)
                    fern = max((k['a'], k['b']), key=lambda n: math.dist(z.X[n], z.X[p]))
                    if k['kind'] == 'walk' and z.N[k['a']][2] == z.N[k['b']][2] and 0 < abs(z.N[fern][2] - z.N[p][2]) <= 1:
                        # Vom Bahnsteig über den Abgang, dann den Rest der Kante entlang.
                        rest = k['via'][nr:] if fern == k['b'] else k['via'][:nr + 1][::-1]
                        eigen = [[round(q['lat'], 7), round(q['lon'], 7)] for q in e['geometry'][1:-1]]
                        weiter = weiter or (p, fern, (eigen if i == 0 else eigen[::-1]) + rest)
        if gut:
            continue
        # Eine Rolltreppe samt Gang dahinter wäre keine Rolltreppe mehr.
        if weiter and art == 'Rampe':
            fehlt.append((art, {**e, 'via': weiter[2]}, weiter[0], weiter[1]))
        else:
            fehlt.append((art, e, None, None))
    return zahl, fehlt


def strecke(d, a, b, e):
    """Meter von a nach b über die Zwischenpunkte der Rampe."""
    via = e.get('via') or [[p['lat'], p['lon']] for p in e['geometry'][1:-1]]
    p = [d['nodes'][a], *via, d['nodes'][b]]
    k = math.cos(math.radians(p[0][0]))
    return sum(math.hypot((x[0] - y[0]) * 111320, (x[1] - y[1]) * 111320 * k) for x, y in zip(p, p[1:]))


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    ergaenzen = '--ergaenzen' in sys.argv
    ziele, ordner = sys.argv[1:3]
    hole(ziele, ordner)
    summe, offen, neu = collections.Counter(), 0, 0
    for f, eva, d in netze():
        with open(f'{ordner}/{eva}.json', encoding='utf8') as h:
            zahl, fehlt = pruefe(d, json.load(h)['elements'])
        summe.update(zahl)
        vorher = neu
        for art, e, a, b in fehlt:
            if a is not None and b is not None and art == 'Rampe' and strecke(d, a, b, e) < RAMPE_M * abs(d['nodes'][a][2] - d['nodes'][b][2]):
                a = None
            if a is None or b is None:
                offen += 1
                print(f"{d['name']}: {art} {e['type']}/{e['id']} unklar")
                continue
            neu += 1
            kante = {'a': a, 'b': b, 'via': e.get('via') or [[round(p['lat'], 7), round(p['lon'], 7)] for p in e.get('geometry', [])[1:-1]],
                     'kind': EBENE[art], 'reviewed': False, 'note': 'abgang'}
            if art == 'Rolltreppe' and e['tags'].get('conveying') in ('forward', 'backward'):
                kante['conveying'] = e['tags']['conveying']
            d['edges'].append(kante)
        if ergaenzen and neu > vorher:
            with open(f, 'w', encoding='utf8') as h:
                json.dump(d, h, ensure_ascii=False, separators=(',', ':'))
    print(dict(summe), f'geprüft; {neu} ließen sich verbinden, {offen} unklar' + (' - eingetragen als Entwurf' if ergaenzen else ''))


if __name__ == '__main__':
    main()
