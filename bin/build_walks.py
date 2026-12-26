"""
Wegenetz eines Bahnhofs für den Umstiegsplan (lib/StationWalks.php), aus
den Fußwegen, Treppen und Rolltreppen in OpenStreetMap.

    python3 bin/build_walks.py <overpass.json> <EVA> "<Name>" [--neu] [--gleis <Gleis>=<w|r><id>,… …]

--gleis ordnet Gleise von Hand Bahnsteigen zu (w = Weg, r = Relation in
OSM), statt sie aus ref/local_ref zu lesen. Für U-Bahn und S-Bahn tief, wo
OSM eigene Nummern trägt ("51", "81") und ein Gleis mehrere Bahnsteige hat
(spanische Lösung am Marienplatz). Ohne platforms/<EVA>.json steht der
Gleispunkt dann in der Mitte der Bahnsteige.

<overpass.json> ist die Antwort von Overpass auf diese Abfrage (R = 450 m
um den Bahnhof, `out body geom`, damit die Wege ihre Knotennummern tragen):

    way(around:R,lat,lon)["railway"="platform"];
    relation(around:R,lat,lon)["railway"="platform"]; way(r);
    way(around:R,lat,lon)["highway"~"^(footway|steps|corridor|pedestrian|elevator)$"];
    way(around:R,lat,lon)["conveying"];
    node(around:R,lat,lon)["highway"="elevator"];

Die Gleispunkte kommen aus public/api/data/platforms/<EVA>.json
(bin/build_platforms.php), die Ausgabe ist public/api/data/walks/<EVA>.json.

DAS SKRIPT RECHNET NUR DEN ENTWURF. Jeder Abschnitt steht danach mit
`reviewed: false` da und wird nicht ausgeliefert, bis ein Mensch den Weg
auf der Karte angesehen hat (Prüfmodus: ?wegpruefung an der Adresse) und
ihn abnimmt. Der erste Versuch, Laufwege rein aus OSM zu rechnen, ist genau
daran gescheitert (README, "Kein Laufweg mehr").

Knoten werden je EBENE geführt ("<osmid>@<ebene>"): derselbe OSM-Knoten an
einem Aufzug ist auf jeder Ebene ein eigener Punkt, verbunden durch eine
Aufzugskante. Treppen und Rolltreppen mit "level=0;-1" verbinden ihre beiden
Enden über die Ebenen hinweg; welches Ende oben liegt, sagt die Ebene der
anschließenden Wege.
"""
import heapq, json, math, sys
from collections import defaultdict

import os
HBF, EVA, NAME = sys.argv[1:4]
# --gleis 1=r4462518,r4462516 U-Nord=w251869205
VON_HAND = {}
for i, a in enumerate(sys.argv):
    if a == '--gleis':
        for spec in sys.argv[i + 1:]:
            if spec.startswith('--') or '=' not in spec:
                break
            g, ids = spec.split('=', 1)
            VON_HAND[g] = [(x[0], int(x[1:])) for x in ids.split(',') if x]
_root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'api', 'data')
PLAT = os.path.join(_root, 'platforms', f'{EVA}.json')
OUT = os.path.join(_root, 'walks', f'{EVA}.json')

# Ein abgenommenes Netz nicht stillschweigend durch einen neuen Entwurf
# ersetzen - die Abnahme wäre weg, und mit ihr jeder Weg in der App.
if os.path.exists(OUT) and '--neu' not in sys.argv:
    alt = json.load(open(OUT, encoding='utf8'))
    if any(e.get('reviewed') for e in alt.get('edges', [])):
        sys.exit(f'{OUT} ist schon abgenommen. Mit --neu trotzdem neu rechnen (alles wieder ungeprüft).')
d = json.load(open(HBF))
st = json.load(open(PLAT)) if os.path.exists(PLAT) else {'trackPoints': {}}
if not os.path.exists(PLAT) and not VON_HAND:
    sys.exit(f'{PLAT} fehlt (bin/build_platforms.php) - oder die Gleise mit --gleis zuordnen.')

def lv_list(t):
    v = t.get('level')
    # OHNE level, ABER IM TUNNEL ODER AUF DER BRÜCKE: dann sagt layer die
    # Ebene. In Spiez ist die Unterführung nur als tunnel=yes, layer=-1
    # erfasst - alles lag auf Ebene 0, die Treppen waren keine Wechsel.
    if v is None and (t.get('tunnel') == 'yes' or t.get('bridge') == 'yes') and t.get('layer'):
        v = t['layer']
    if v is None:
        return None
    out = []
    for x in str(v).split(';'):
        try:
            out.append(float(x))
        except ValueError:
            pass
    return out or None

def metres(a, b):
    kx = math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 111320 * kx)

ways = [e for e in d['elements'] if e['type'] == 'way' and 'geometry' in e]
pos = {}
for w in ways:
    for nid, g in zip(w['nodes'], w['geometry']):
        pos[nid] = (g['lat'], g['lon'])

def kind_of(t):
    if t.get('railway') == 'platform' or t.get('public_transport') == 'platform':
        return 'platform'
    if 'conveying' in t:
        return 'escalator'
    h = t.get('highway')
    if h in ('footway', 'corridor', 'pedestrian'):
        return 'walk'
    if h == 'steps':
        return 'steps'
    if h == 'elevator':
        return 'elevator'
    return None

# Ebene jedes Knotens aus den einstufigen Wegen.
node_lv = defaultdict(set)
for w in ways:
    t = w.get('tags', {})
    k = kind_of(t)
    lv = lv_list(t)
    if k in ('walk', 'platform') and lv and len(lv) == 1:
        for n in w['nodes']:
            node_lv[n].add(lv[0])
# Wege ohne Ebene: draußen, Straßenniveau.
for w in ways:
    t = w.get('tags', {})
    if kind_of(t) == 'walk' and lv_list(t) is None and t.get('tunnel') != 'yes':
        for n in w['nodes']:
            node_lv[n].add(0.0)

# Ebene der Bahnsteigumrisse - auch der Ringe von Multipolygonen, deren
# Ebene an der Relation steht. Würzburg Gleis 1: ein Fußweg der
# Unterführung (level=-1) endet am Ring um die Treppe, die Treppe galt
# darum an beiden Enden als unten, der Bahnsteig hing an keinem Weg.
plat_lv = defaultdict(set)
_weg = {w['id']: w for w in ways}
for e in d['elements']:
    t = e.get('tags', {})
    # Ohne level liegt der Bahnsteig auf Ebene 0 (Spiez).
    plv = lv_list(t) or [0.0]
    if kind_of(t) != 'platform' or len(plv) != 1:
        continue
    ns = e.get('nodes', []) if e['type'] == 'way' else [
        n for m in e.get('members', []) if m['type'] == 'way' and m['ref'] in _weg for n in _weg[m['ref']]['nodes']]
    for n in ns:
        plat_lv[n].add(plv[0])

edges = []      # (a, b, kind, via, osmid)
aus_layer = set()  # Knoten von Wegen, deren Ebene aus layer kommt
conveying = {}  # (a, b) -> forward|backward
def key(n, lv):
    return f'{n}@{lv:g}'

for w in ways:
    t = w.get('tags', {})
    k = kind_of(t)
    if k is None or k == 'platform' or t.get('access') in ('no', 'private'):
        continue
    lv = lv_list(t) or [0.0]
    ns = w['nodes']
    # TREPPE MIT NUR EINER EBENE: In Baden (CH) tragen die Bahnsteigtreppen
    # nur level=-1 (dazu incline), nicht level=-1;0. Beide Enden landeten so
    # in der Unterführung, kein Bahnsteig hing am Netz. Liegt das andere Ende
    # an einem Weg einer anderen Ebene, verbindet die Treppe beide.
    # Ebenso eine Rampe: ein Fußweg mit Gefälle und nur level=-1. Ohne sie fehlte
    # in Baden der südliche Abgang von Gleis 4/5, der Weg lief außen herum.
    if (k in ('steps', 'escalator') or (k == 'walk' and t.get('incline') in ('up', 'down'))) and len(lv) == 1:
        andere = (node_lv.get(ns[0], set()) | node_lv.get(ns[-1], set())) - set(lv)
        if len(andere) == 1:
            lv = sorted(set(lv) | andere)
    # RAMPE: ein Fußweg über zwei Ebenen (level=-1;0) verbindet sie wie
    # eine Treppe - in Würzburg der einzige Weg in die alte Unterführung
    # zu Gleis 1.
    if k in ('steps', 'escalator', 'walk') and len(lv) >= 2:
        # Ende oben/unten über die anschließenden Wege.
        a, b = ns[0], ns[-1]
        la = node_lv.get(a, set()) & set(lv)
        lb = node_lv.get(b, set()) & set(lv)
        hi, lo = max(lv), min(lv)
        pa = plat_lv.get(a, set()) & set(lv)
        pb = plat_lv.get(b, set()) & set(lv)
        if pa and not pb:
            ea = max(pa); eb = lo if ea == hi else hi
        elif pb and not pa:
            eb = max(pb); ea = lo if eb == hi else hi
        elif la and lb and la != lb:
            ea, eb = max(la), max(lb)
        elif la:
            ea = max(la); eb = lo if ea == hi else hi
        elif lb:
            eb = max(lb); ea = lo if eb == hi else hi
        else:
            continue  # nicht angebunden
        via = [pos[n] for n in ns[1:-1]]
        edges.append((key(a, ea), key(b, eb), k, via, w['id']))
        # Fahrtrichtung der Rolltreppe, relativ zu a -> b (siehe
        # bin/add_conveying.py und StationWalks::route()).
        if k == 'escalator' and t.get('conveying') in ('forward', 'backward'):
            conveying[(key(a, ea), key(b, eb))] = t['conveying']
        continue
    if len(lv) != 1:
        continue
    L = lv[0]
    if t.get('level') is None and lv_list(t) is not None:
        aus_layer.update(ns)
    for x, y in zip(ns, ns[1:]):
        edges.append((key(x, L), key(y, L), 'steps' if k == 'steps' else 'walk', [], w['id']))

# EIN KNOTEN, ZWEI EBENEN: Ein Weg mit Ebene nur aus layer (Tunnel) und ein
# Weg ohne Ebene treffen sich am selben OSM-Knoten - das ist derselbe Ort,
# die Rampe in die Unterführung. In Arth-Goldau hing so die Rigibahn nicht
# mehr am Netz.
_ebenen = defaultdict(set)
for a_, b_, *_r in edges:
    for k_ in (a_, b_):
        n_, l_ = k_.split('@')
        if n_.isdigit() and int(n_) in aus_layer:
            _ebenen[n_].add(k_)
for n_, ks in _ebenen.items():
    ks = sorted(ks)
    for x, y in zip(ks, ks[1:]):
        edges.append((x, y, 'walk', [], 0))

# Aufzüge als Knoten mit mehreren Ebenen.
for e in d['elements']:
    if e['type'] == 'node' and e.get('tags', {}).get('highway') == 'elevator':
        lv = sorted(lv_list(e['tags']) or [])
        pos[e['id']] = (e['lat'], e['lon'])
        for a, b in zip(lv, lv[1:]):
            edges.append((key(e['id'], a), key(e['id'], b), 'elevator', [], e['id']))

# Bahnsteige: jeder Gleispunkt wird ein Knoten, verbunden mit den Knoten des
# Bahnsteigumrisses, an denen ein Weg anschließt.
adj_nodes = defaultdict(set)
for a, b, *_ in edges:
    adj_nodes[a.split('@')[0]].add(a)
    adj_nodes[b.split('@')[0]].add(b)

def tracks_of(t):
    ref = t.get('local_ref') or t.get('ref') or ''
    return [x.strip() for x in ref.replace(',', ';').replace('/', ';').split(';') if x.strip()]

tracks = {}
# Nur Bahnsteige der Eisenbahn: Tram- und Bussteige tragen eigene Nummern
# ("Hauptbahnhof Süd, 1"), die U-Bahn ist bei der DB ein eigener Halt - und
# die S-Bahn tief ein eigener Bahnhof mit eigener EVA-Nummer.
def eisenbahn(t):
    if t.get('railway') != 'platform':
        return False
    return not any(t.get(x) == 'yes' for x in ('bus', 'tram', 'subway', 'light_rail'))
plat_ways = [w for w in ways if eisenbahn(w.get('tags', {}))]
# BAHNSTEIGE ALS RELATION: in Zürich und Pasing sind die Bahnsteige
# Multipolygone - der Umriss besteht aus den äußeren Wegen, die Daten
# (Gleise, Ebene) stehen an der Relation. Dafür muss die Abfrage auch
#   relation(around:R,lat,lon)["railway"="platform"]; way(r);
# enthalten (siehe oben). Ein Bahnsteig, der schon als Weg da ist, zählt
# nicht doppelt.
weg_nach_id = {w['id']: w for w in ways}
schon = {tuple(tracks_of(w['tags'])) for w in plat_ways}
for r in d['elements']:
    if r['type'] != 'relation' or not eisenbahn(r.get('tags', {})):
        continue
    if tracks_of(r['tags']) and tuple(tracks_of(r['tags'])) in schon:
        continue
    # Auch die INNEREN Ringe: das sind die Aussparungen für Treppen und
    # Aufzüge - genau dort schließen die Wege an. In Spiez hingen die
    # Bahnsteige 2/3 und 4/5 sonst an keinem Weg.
    knoten = []
    for m in r.get('members', []):
        if m['type'] == 'way' and m.get('role', 'outer') in ('outer', 'inner', '') and m['ref'] in weg_nach_id:
            knoten.extend(weg_nach_id[m['ref']]['nodes'])
    if knoten:
        plat_ways.append({'id': r['id'], 'tags': r['tags'], 'nodes': knoten})
# VON HAND: genau die genannten Bahnsteige, mit den genannten Gleisen.
if VON_HAND:
    rel_nach_id = {r['id']: r for r in d['elements'] if r['type'] == 'relation'}
    plat_ways = []
    for g, refs in VON_HAND.items():
        for typ, oid in refs:
            if typ == 'w':
                w = weg_nach_id[oid]
                plat_ways.append({'id': oid, 'tags': {**w.get('tags', {}), '_gleis': g}, 'nodes': w['nodes']})
            else:
                r = rel_nach_id[oid]
                kn = [n for m in r.get('members', []) if m['type'] == 'way' and m['ref'] in weg_nach_id
                      for n in weg_nach_id[m['ref']]['nodes']]
                plat_ways.append({'id': oid, 'tags': {**r.get('tags', {}), '_gleis': g}, 'nodes': kn})
    gesehen = {}
# Wegenden je Ebene (Knoten mit nur einem Nachbarn) - für Anschlüsse am
# Bahnsteigrand, siehe unten.
_grad = defaultdict(int)
for a_, b_, *_r in edges:
    _grad[a_] += 1
    _grad[b_] += 1
enden = defaultdict(list)
for k_, g_ in _grad.items():
    if g_ == 1 and k_.split('@')[0].isdigit():
        enden[float(k_.split('@')[1])].append(k_)

def rand_abstand(p, ns):
    kx = math.cos(math.radians(p[0]))
    best = float('inf')
    for u, v in zip(ns, ns[1:]):
        if u not in pos or v not in pos:
            continue
        ax, ay = (pos[u][1] - p[1]) * 111320 * kx, (pos[u][0] - p[0]) * 111320
        bx, by = (pos[v][1] - p[1]) * 111320 * kx, (pos[v][0] - p[0]) * 111320
        dx, dy = bx - ax, by - ay
        l = dx * dx + dy * dy
        f = 0 if l == 0 else max(0, min(1, -(ax * dx + ay * dy) / l))
        best = min(best, math.hypot(ax + f * dx, ay + f * dy))
    return best

# BAHNSTEIG OHNE NUMMER (ÖBB: Wien Hbf, Wels, Bregenz): Gleise, die kein
# Bahnsteig mit ref nennt, gehören zum nächsten Bahnsteig ohne ref - wenn
# er höchstens 12 m neben dem Gleispunkt liegt.
if not VON_HAND:
    genannt = {tr for w in plat_ways for tr in tracks_of(w['tags'])}
    ohne = [w for w in plat_ways if not tracks_of(w['tags']) and all(n in pos for n in w['nodes'])]
    def abstand(p, w):
        kx = math.cos(math.radians(p[0]))
        best = float('inf')
        for u, v in zip(w['nodes'], w['nodes'][1:]):
            ax, ay = (pos[u][1] - p[1]) * 111320 * kx, (pos[u][0] - p[0]) * 111320
            bx, by = (pos[v][1] - p[1]) * 111320 * kx, (pos[v][0] - p[0]) * 111320
            dx, dy = bx - ax, by - ay
            l = dx * dx + dy * dy
            f = 0 if l == 0 else max(0, min(1, -(ax * dx + ay * dy) / l))
            best = min(best, math.hypot(ax + f * dx, ay + f * dy))
        return best
    for tr, p in st['trackPoints'].items():
        if tr in genannt or not ohne:
            continue
        d_, w = min((abstand(p, w), i) for i, w in enumerate(ohne)), None
        if d_[0] <= 12:
            ohne[d_[1]]['tags'] = {**ohne[d_[1]]['tags'], '_gleise': ohne[d_[1]]['tags'].get('_gleise', []) + [tr]}
for w in plat_ways:
    t = w['tags']
    trs = [t['_gleis']] if '_gleis' in t else (t.get('_gleise') or tracks_of(t))
    lv = (lv_list(t) or [0.0])[0]
    # BAHNSTEIG OHNE level: die Ebene der Wege, die an ihn stoßen (die
    # meisten). Der Rigibahn-Steig in Arth-Goldau liegt auf einer Brücke,
    # sein Zugang trägt level=1 - auf Ebene 0 hing er an nichts.
    # Stoßen Wege verschiedener Ebenen an (dort auch Fußwege ohne level von
    # der Straße), zählen sie alle: der Bahnsteig ist für beide da.
    anschluss = [n for n in w["nodes"] if key(n, lv) in adj_nodes.get(str(n), set())]
    fremd = []
    if lv_list(t) is None:
        fremd = sorted({k for n in w['nodes'] for k in adj_nodes.get(str(n), ()) if k != key(n, lv)})
    # WEGENDEN KNAPP VOR DEM BAHNSTEIG: Am Hausbahnsteig von Lugano enden
    # die Wege vom Bahnhofsplatz einen Meter vor dem Umriss - ohne sie lag
    # der nächste Anschluss 200 m weit weg. Ein Wegende (nur ein Nachbar)
    # auf derselben Ebene höchstens 4 m vom Rand zählt mit.
    for k in enden.get(lv, ()):
        n = int(k.split('@')[0])
        if n not in w['nodes'] and n in pos and rand_abstand(pos[n], w['nodes']) <= 4:
            anschluss.append(n)
    for tr in trs:
        p = st['trackPoints'].get(tr)
        if not p:
            p = (sum(pos[n][0] for n in w['nodes']) / len(w['nodes']), sum(pos[n][1] for n in w['nodes']) / len(w['nodes']))
        tid = f'G{tr}'
        if VON_HAND and tr in tracks:
            # Zweiter Bahnsteig desselben Gleises: derselbe Gleisknoten.
            # Liegt er auf einer anderen Ebene, bekommt er dort einen
            # eigenen Knoten - über die Ebenen hinweg steigt niemand aus.
            if key(tid, lv) != tracks[tr]:
                pos[tid + 'b'] = tuple(p)
                for n in set(anschluss):
                    edges.append((key(tid + 'b', lv), key(n, lv), 'board', [], f'platform:{w["id"]}'))
                gesehen.setdefault(tr, []).append(key(tid + 'b', lv))
                continue
        else:
            pos[tid] = tuple(p)
            tracks[tr] = key(tid, lv)
        # EINSTIEG, nicht Weg: wo man am Bahnsteig steht, hängt am Wagen.
        # Der Weg beginnt am Anschluss - in der Kopfhalle am Bahnsteigkopf.
        for n in set(anschluss):
            edges.append((key(tid, lv), key(n, lv), 'board', [], f'platform:{w["id"]}'))
        for k in fremd:
            edges.append((key(tid, lv), k, 'board', [], f'platform:{w["id"]}'))

nodes = {}
for a, b, *_ in edges:
    for k in (a, b):
        n, lv = k.split('@')
        p = pos[int(n) if n.isdigit() else n]
        nodes[k] = [round(p[0], 7), round(p[1], 7), float(lv)]

# Ketten von Knoten mit genau zwei Nachbarn zu einem Abschnitt zusammenfassen:
# weniger Abschnitte zum Abnehmen, dieselben Wege.
nachbarn = defaultdict(list)
for i, (a, b, k, via, oid) in enumerate(edges):
    nachbarn[a].append(i); nachbarn[b].append(i)
behalten = {k for k in nodes if len(nachbarn[k]) != 2} | set(tracks.values())
for i, (a, b, k, via, oid) in enumerate(edges):
    if k != 'walk':
        behalten.update((a, b))
fertig = set()
out_edges = []
for start in behalten:
    for i in nachbarn[start]:
        if i in fertig:
            continue
        kette, via, cur, ei = [start], [], start, i
        kinds = set()
        while True:
            fertig.add(ei)
            a, b, k, v, oid = edges[ei]
            kinds.add(k)
            nxt = b if a == cur else a
            via.extend(v if a == cur else list(reversed(v)))
            if nxt in behalten or k != 'walk':
                break
            via.append(nodes[nxt][:2])
            weiter = [j for j in nachbarn[nxt] if j != ei and j not in fertig and edges[j][2] == 'walk']
            if not weiter:
                break
            cur, ei = nxt, weiter[0]
        kind = next((x for x in ('board', 'elevator', 'escalator', 'steps') if x in kinds), 'walk')
        out_edges.append({'a': start, 'b': nxt, 'via': [[round(p[0], 7), round(p[1], 7)] for p in via],
                          'kind': kind, 'reviewed': False})
for e in out_edges:
    if e['kind'] == 'escalator':
        c = conveying.get((e['a'], e['b']))
        r = conveying.get((e['b'], e['a']))
        if c or r:
            e['conveying'] = c or ('backward' if r == 'forward' else 'forward')
used = {e['a'] for e in out_edges} | {e['b'] for e in out_edges}
json.dump({'eva': EVA, 'name': NAME,
           'source': '© OpenStreetMap-Mitwirkende (ODbL), von Hand geprüft',
           'nodes': {k: v for k, v in nodes.items() if k in used},
           'tracks': tracks, 'edges': out_edges},
          open(OUT, 'w'), ensure_ascii=False, separators=(',', ':'))
print('Knoten', len(used), 'Abschnitte', len(out_edges), 'Gleise', sorted(tracks, key=lambda x: int(x) if x.isdigit() else 999))
