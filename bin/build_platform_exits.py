"""
Wo am Bahnsteig geht es zur Treppe? Lage und Abgänge je Gleis, für den
Wagen-Tipp (public/api/lib/WagenTipp.php).

    python3 bin/build_platform_exits.py <rohdatenordner> [EVA …]

Rohdaten: bin/fetch_station_osm.py. Ausgabe je Bahnhof:
public/api/data/exits/<EVA>.json

    {"<Gleis>": {"a": [Breite, Länge], "b": [Breite, Länge], "m": Länge in Metern,
                 "x": [[Meter ab a, "steps"|"escalator"|"elevator"|"end"], …],
                 "s": [["A", Meter ab a], …], "k": "a"|"b"}, …}

k: an diesem Ende steht der Prellbock (Kopfgleis); dort steht auch ein Abgang
der Art "end".

a und b sind die beiden Enden des Bahnsteigs an diesem Gleis. Die Lage kommt
aus der Bahnsteigkante (railway=platform_edge), sonst aus der Fläche. Ein
Abgang zählt, wenn er auf dem Bahnsteig beginnt UND seine Ebene passt: in
Berlin Hbf liegen Bahnsteige zweier Ebenen übereinander.

Daten: © OpenStreetMap-Mitwirkende, ODbL.
"""
import glob, json, math, os, re, sys

ROH = sys.argv[1]
NUR = set(sys.argv[2:])
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'api', 'data', 'exits')
MIN_M = 60          # kürzer: vorne oder hinten sagt nichts
MAX_M = 700
RAND_M = 4          # so weit neben der Fläche darf ein Abgang beginnen


def refs(t):
    r = t.get('local_ref') or t.get('ref') or ''
    r = re.sub(r'^(\d+)-(\d+)$', r'\1;\2', r.strip())      # "3-4": die beiden Seiten eines Bahnsteigs
    return [re.sub(r'^(Gleis|Gl\.?|Voie|Binario|Fern|Regio)\s*', '', x.strip(), flags=re.I) for x in re.split('[;,/:]', r) if x.strip()]


def ebenen(t):
    out = []
    for x in re.split('[;,]', t.get('level') or ''):
        m = re.fullmatch(r'\s*(-?\d+(?:\.\d+)?)(?:\s*-\s*(-?\d+(?:\.\d+)?))?\s*', x)
        if m:
            out += [float(m[1])] + ([float(m[2])] if m[2] else [])
    return out


def eisenbahn(t):
    return t.get('train') == 'yes' or not any(t.get(x) == 'yes' for x in ('bus', 'tram', 'subway', 'light_rail', 'monorail')) and t.get('highway') != 'platform'


def drin(p, poly):
    x, y = p
    c = False
    for (x1, y1), (x2, y2) in zip(poly, poly[1:] + poly[:1]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            c = not c
    return c


def abstand(p, linie):
    best = 1e9
    for a, b in zip(linie, linie[1:]):
        ux, uy = b[0] - a[0], b[1] - a[1]
        l2 = ux * ux + uy * uy
        t = 0 if l2 == 0 else max(0, min(1, ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / l2))
        best = min(best, math.hypot(p[0] - a[0] - t * ux, p[1] - a[1] - t * uy))
    return best


def bahnhof(d):
    geo = [g for e in d['elements'] if e.get('geometry') for g in e['geometry'] if g]
    if not geo:
        return {}
    la0, lo0 = geo[0]['lat'], geo[0]['lon']
    k = math.cos(math.radians(la0))
    xy = lambda g: ((g['lon'] - lo0) * 111320 * k, (g['lat'] - la0) * 111320)
    zurueck = lambda p: [round(la0 + p[1] / 111320, 6), round(lo0 + p[0] / 111320 / k, 6)]
    ways = {e['id']: e for e in d['elements'] if e['type'] == 'way' and e.get('geometry')}

    flaechen, kanten = [], {}
    for e in d['elements']:
        t = e.get('tags', {})
        if t.get('railway') == 'platform_edge' and e.get('geometry'):
            for r in refs(t):
                kanten.setdefault(r, []).append([xy(g) for g in e['geometry'] if g])
            continue
        if not (t.get('railway') == 'platform' or t.get('public_transport') == 'platform') or not eisenbahn(t):
            continue
        if e['type'] == 'way' and e.get('geometry'):
            flaechen.append((refs(t), ebenen(t), [xy(g) for g in e['geometry'] if g]))
        elif e['type'] == 'relation':
            pts = [[xy(g) for g in m['geometry'] if g] for m in e.get('members', [])
                   if m['type'] == 'way' and m.get('role', 'outer') in ('outer', '') and m.get('geometry')]
            # Umriss aus mehreren Stücken zusammensetzen.
            ring = pts.pop(0) if pts else []
            while pts:
                i = min(range(len(pts)), key=lambda j: min(math.dist(ring[-1], pts[j][0]), math.dist(ring[-1], pts[j][-1])))
                q = pts.pop(i)
                ring += q if math.dist(ring[-1], q[0]) <= math.dist(ring[-1], q[-1]) else q[::-1]
            if ring:
                flaechen.append((refs(t), ebenen(t), ring))

    gleise = {}
    for rs, lv, pts in flaechen:
        for r in rs:
            gleise.setdefault(r, []).append((lv, pts))
            # "4 Nord", "5a": auch unter der bloßen Nummer.
            m = re.match(r'^(\d+)\s*[A-Za-z]', r)
            if m:
                gleise.setdefault('~' + m[1], []).append((lv, pts))
    # Kanten ohne eigene Fläche: die Fläche, an der sie liegen.
    for r, ls in kanten.items():
        if r not in gleise:
            for rs, lv, pts in flaechen:
                p = ls[0][len(ls[0]) // 2]
                if abstand(p, pts + pts[:1]) < 2:
                    gleise.setdefault(r, []).append((lv, pts))
    for r in [x for x in gleise if x[0] == '~']:
        gleise.setdefault(r[1:], gleise[r])
        del gleise[r]

    schilder = [(xy(e), (e['tags'].get('railway:platform:section') or e['tags'].get('local_ref') or e['tags'].get('ref') or '').strip().upper(),
                 re.split(r'[;,/ ]+', e['tags'].get('ref:track') or e['tags'].get('platform_ref') or e['tags'].get('railway:track_ref') or ''))
                for e in d['elements'] if e['type'] == 'node' and ('railway:platform:section' in e.get('tags', {}) or e.get('tags', {}).get('public_transport') == 'platform_section_sign')]

    abgaenge = []
    for e in d['elements']:
        t = e.get('tags', {})
        if e['type'] == 'node' and t.get('highway') == 'elevator':
            abgaenge.append(('elevator', ebenen(t), [xy(e)], t))
        elif e['type'] == 'way' and e.get('geometry'):
            pts = [xy(g) for g in e['geometry'] if g]
            if t.get('highway') == 'elevator':
                abgaenge.append(('elevator', ebenen(t), [(sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))], t))
            elif t.get('highway') == 'steps' or t.get('conveying') and t.get('highway') in ('steps', 'footway'):
                abgaenge.append(('escalator' if t.get('conveying') not in (None, 'no') else 'steps', ebenen(t), pts, t))

    # Schienen fein abgetastet, damit lange gerade Stücke nicht durchrutschen.
    rails = []
    for e in d['elements']:
        # Tunnelgleise nicht: unter der Halle von Zürich HB liegt der Durchgangsbahnhof.
        if e['type'] == 'way' and e.get('tags', {}).get('railway') == 'rail' and e.get('geometry') and e['tags'].get('tunnel') != 'yes':
            q = [xy(g) for g in e['geometry'] if g]
            fein = q[:1]
            for p1, p2 in zip(q, q[1:]):
                n = max(1, int(math.dist(p1, p2) // 15))
                fein += [(p1[0] + (p2[0] - p1[0]) * i / n, p1[1] + (p2[1] - p1[1]) * i / n) for i in range(1, n + 1)]
            rails.append(fein)

    out = {}
    for gleis, fl in sorted(gleise.items()):
        if not re.fullmatch(r'\d{1,3}[A-Za-z]?', gleis) or gleis == '0':
            continue
        pts = [p for l in kanten.get(gleis, []) for p in l] or [p for _, q in fl for p in q]
        a = max(pts, key=lambda p: math.dist(p, pts[0]))
        b = max(pts, key=lambda p: math.dist(p, a))
        m = math.dist(a, b)
        # Eine Kante, die nur ein Stück des Bahnsteigs abdeckt, taugt nicht.
        ganz = [p for _, q in fl for p in q]
        if gleis in kanten and ganz:
            a2 = max(ganz, key=lambda p: math.dist(p, ganz[0]))
            b2 = max(ganz, key=lambda p: math.dist(p, a2))
            if m < 0.6 * math.dist(a2, b2) and math.dist(a2, b2) < MAX_M:
                a, b, m = a2, b2, math.dist(a2, b2)
        if not MIN_M <= m <= MAX_M:
            continue
        u = ((b[0] - a[0]) / m, (b[1] - a[1]) / m)
        lage = lambda p: (p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1]
        lvs = {x for lv, _ in fl for x in lv}
        x = []
        for art, lv, ps, t in abgaenge:
            if lvs and lv and not lvs & set(lv):
                continue
            auf = [p for p in (ps if len(ps) == 1 else [ps[0], ps[-1]])
                   if any(drin(p, q) or abstand(p, q + q[:1]) <= RAND_M for _, q in fl)]
            if not auf:
                continue
            if len(auf) == 2:
                # Beide Enden liegen über der Fläche (die Treppe führt unter
                # den Bahnsteig). Welches Ende oben ist, sagt incline.
                hoch = (t.get('incline') or '').strip()
                oben = 1 if hoch == 'up' or re.match(r'^\d', hoch) else 0 if hoch == 'down' or hoch.startswith('-') else None
                bahnsteig_oben = None if not (lv and lvs) or min(lv) == max(lv) else max(lv) in lvs
                if oben is None or bahnsteig_oben is None:
                    p = ((auf[0][0] + auf[1][0]) / 2, (auf[0][1] + auf[1][1]) / 2)
                else:
                    p = auf[oben if bahnsteig_oben else 1 - oben]
            else:
                p = auf[0]
            s = lage(p)
            if -10 <= s <= m + 10:
                x.append([round(min(max(s, 0), m)), art])
        # KOPFGLEIS: hinter dem einen Ende liegen keine Schienen mehr. Dort
        # geht es ebenerdig hinaus, auch ohne eine einzige Treppe.
        def schienen(vorne):
            for r in rails:
                for p in r:
                    s = lage(p)
                    weg = s - m if vorne else -s
                    quer = abs(-(p[0] - a[0]) * u[1] + (p[1] - a[1]) * u[0])
                    if 25 <= weg <= 160 and quer <= 15 + weg * 0.35:
                        return True
            return False
        zu_a, zu_b = not schienen(False), not schienen(True)
        kopf = None
        if zu_a != zu_b and m >= 120 and not any(v < 0 for v in lvs):
            kopf = 'a' if zu_a else 'b'
            x.append([0 if zu_a else round(m), 'end'])
        x.sort()
        # Treppe und Rolltreppe nebeneinander sind ein Abgang.
        eng = []
        for s, art in x:
            if any(art == q[1] and abs(s - q[0]) < 8 for q in eng):
                continue
            eng.append([s, art])
        s = {}
        for p, name, zu in schilder:
            if not re.fullmatch('[A-Z]', name) or (zu != [''] and gleis not in zu):
                continue
            if any(drin(p, q) or abstand(p, q + q[:1]) <= 6 for _, q in fl):
                s.setdefault(name, []).append(lage(p))
        sch = [[n, round(sum(v) / len(v))] for n, v in sorted(s.items()) if max(v) - min(v) < 60]
        out[gleis] = {'a': zurueck(a), 'b': zurueck(b), 'm': round(m), 'x': eng} | ({'k': kopf} if kopf else {}) | ({'s': sch} if len(sch) > 1 else {})
    # Einzelne "Kopfgleise" sind meist Lücken in der Karte oder ein Bogen.
    if sum(1 for v in out.values() if 'k' in v) < 3:
        for v in out.values():
            if v.pop('k', None):
                v['x'] = [q for q in v['x'] if q[1] != 'end']
    return out


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    n = g = mit = 0
    for f in sorted(glob.glob(ROH + '/*.json')):
        eva = os.path.basename(f)[:-5]
        if NUR and eva not in NUR:
            continue
        r = bahnhof(json.load(open(f, encoding='utf8')))
        if not r:
            continue
        with open(f'{OUT}/{eva}.json', 'w', encoding='utf8') as h:
            h.write('{\n' + ',\n'.join(f'{json.dumps(t)}: {json.dumps(v, separators=(",", ":"))}' for t, v in sorted(r.items(), key=lambda kv: (int(re.match(r"\d+", kv[0])[0]), kv[0]))) + '\n}\n')
        n += 1
        g += len(r)
        mit += sum(1 for v in r.values() if v['x'])
    print(n, 'Bahnhöfe,', g, 'Gleise,', mit, 'mit Abgang')
