"""
An welchem Ende des Bahnsteigs beginnt die DB zu zählen?

    python3 bin/build_platform_meters.py <ziele.json> <reihungen.jsonl> [--pruefen]

Die Wagenreihung nennt jeden Wagen in Metern am Bahnsteig, aber nicht, wo der
Meter 0 liegt. Ohne das ist "Wagen 24 hält bei Meter 180" auf der Karte
wertlos. Drei Quellen, die beste gewinnt:

  1. ABSCHNITTSSCHILDER aus OpenStreetMap: die DB nennt die Abschnitte A, B, C
     in Metern, die Karte ihre Lage. Ergibt Richtung UND genauen Nullpunkt.
  2. KOPFGLEISE: der Meter 0 ist der Prellbock (nachgemessen in München,
     Stuttgart, Frankfurt, Leipzig, Hamburg-Altona, siehe
     leavesFromMeterZero() in Handlers/Trains.php).
  3. DIE ZÜGE SELBST: ihre Wagen stehen an jedem Halt in derselben
     Reihenfolge. Ist an einem Halt bekannt, welcher Wagen vorne ist, ist es
     das am nächsten auch - und daraus, wie herum dort gezählt wird. Viele
     Züge stimmen ab. Ergibt nur die Richtung.

Ausgabe: public/api/data/platform_meters.json
    {"<EVA>": {"<Gleis>": [r], [r, v] oder [r, v, 1]}}
Lage ab Ende a (data/exits) = v + r * DB-Meter; ohne v ist nur r bekannt, mit
der 1 am Ende ist v nur ungefähr.

--pruefen: rechnet Quelle 3 an Bahnhöfen nach, deren Antwort aus 1 und 2
bekannt ist, ohne diese dabei zu benutzen.
"""
import collections, json, math, os, re, sys

HIER = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HIER, '..', 'public', 'api', 'data')
ZIELE = json.load(open(sys.argv[1], encoding='utf8'))
ZUEGE = collections.defaultdict(dict)
for z in open(sys.argv[2], encoding='utf8'):
    x = json.loads(z)
    if x['seq'] and x['seq']['v']:
        ZUEGE[(x['cat'], x['num'])][x['i']] = x
SCHILDER = json.load(open(DATA + '/sections.json', encoding='utf8'))
UNGEFAEHR = 12      # passen Schilder und DB schlechter als so (m), gilt die Lage als geschätzt
MIN_SICHER = 1.5    # so viel Vorsprung braucht eine Richtung aus den Zügen (nachgerechnet: 46 von 47 richtig)


def lade(eva, _c={}):
    if eva not in _c:
        p = f'{DATA}/exits/{eva}.json'
        _c[eva] = json.load(open(p, encoding='utf8')) if os.path.exists(p) else {}
    return _c[eva]


def nr(g):
    m = re.search(r'\d+', g or '')
    return m[0] if m else ''


def vektor(a, b):
    return ((b[1] - a[1]) * math.cos(math.radians(a[0])), b[0] - a[0])


def achse(b):
    """Einheitsvektor a nach b und sein Vorzeichen gegen "nach Osten"."""
    x, y = vektor(b['a'], b['b'])
    l = math.hypot(x, y)
    return (x / l, y / l), (1 if (x, y) > (0, 0) else -1)


def aus_schildern(eva, gleis, b, sektoren):
    s = {n: m for n, m in b.get('s', [])}
    if len(s) < 2:
        x, y = vektor(b['a'], b['b'])
        l = math.hypot(x, y) * 111320
        for la, lo, n, g in SCHILDER.get(eva, []):
            if g is None or gleis not in re.split(r'[;,/ ]+', str(g)):
                continue
            px, py = vektor(b['a'], (la, lo))
            s.setdefault(n, (px * x + py * y) * 111320 ** 2 / l)
    paare = [((q['start'] + q['end']) / 2, s[q['name']]) for q in sektoren if q['name'] in s]
    if len(paare) < 2 or max(p[0] for p in paare) - min(p[0] for p in paare) < 90:
        return None
    best = None
    for r in (1, -1):
        v = sum(m - r * d for d, m in paare) / len(paare)
        rest = math.sqrt(sum((m - r * d - v) ** 2 for d, m in paare) / len(paare))
        if best is None or rest < best[2]:
            best = (r, v, rest)
    return best if best[2] <= 25 else None


genau, gesehen = {}, {}
rest = []
for zug in ZUEGE.values():
    for x in zug.values():
        g = nr(x['seq']['platform'])
        b = lade(x['eva']).get(g)
        if not b:
            continue
        gesehen[(x['eva'], g)] = x['seq']
        f = aus_schildern(x['eva'], g, b, x['seq']['sectors'])
        if f:
            genau[(x['eva'], g)] = (f[0], round(f[1])) + ((1,) if f[2] > UNGEFAEHR else ())
            rest.append(f[2])
        elif 'k' in b:
            genau[(x['eva'], g)] = (1, 0) if b['k'] == 'a' else (-1, b['m'])


def gleichung():
    """Je Zugfahrt zwischen zwei Halten: R[S] * R[T] = Vorzeichen, mit Gewicht."""
    out = []
    for zug in ZUEGE.values():
        hs = sorted(zug.values(), key=lambda x: x['i'])
        for p, q in zip(hs, hs[1:]):
            gp, gq = nr(p['seq']['platform']), nr(q['seq']['platform'])
            bp, bq = lade(p['eva']).get(gp), lade(q['eva']).get(gq)
            if not bp or not bq:
                continue
            # Kopfbahnhof dazwischen (ohne Reihung): der Zug hat gewendet.
            zwischen = [e for e in p['halte'][p['i'] + 1:q['i']] if e]
            if any(sum('k' in v for v in lade(e).values()) >= 3 for e in zwischen):
                continue
            vp = {n: s for n, s, e in p['seq']['v'] if n}
            vq = {n: s for n, s, e in q['seq']['v'] if n}
            gemein = sorted(set(vp) & set(vq), key=lambda n: int(n) if n.isdigit() else 0)
            if len(gemein) < 3:
                continue
            c1, c2 = gemein[0], gemein[-1]
            o = (1 if vp[c2] > vp[c1] else -1) * (1 if vq[c2] > vq[c1] else -1)
            nach = next((ZIELE[e] for e in p['halte'][p['i'] + 1:] if e in ZIELE), None)
            von = next((ZIELE[e] for e in reversed(q['halte'][:q['i']]) if e in ZIELE), None)
            if not nach or not von:
                continue
            def richtung(b, ziel, raus):
                (ux, uy), vz = achse(b)
                if 'k' in b:                     # Kopfgleis: eindeutig
                    hin = 1 if b['k'] == 'a' else -1
                    return (hin if raus else -hin), 1.0
                x, y = vektor(b['a'], ziel[1:3])
                c = (x * ux + y * uy) / (math.hypot(x, y) or 1)
                return (1 if c > 0 else -1) * (1 if raus else -1), abs(c)
            dp, wp = richtung(bp, nach, True)
            dq, wq = richtung(bq, von, False)
            # Die Luftlinie zum Nachbarhalt taugt nur, wenn sie längs zum Gleis liegt:
            # aus Köln Hbf fährt man nach Westen hinaus, Bonn liegt im Südosten.
            if min(wp, wq) < 0.7:
                continue
            sp, sq = achse(bp)[1], achse(bq)[1]
            out.append(((p['eva'], gp), (q['eva'], gq), o * dp * dq * sp * sq, wp * wq))
    return out


KANTEN = gleichung()


def loese(fest):
    """fest: {(EVA, Gleis): +1|-1 gegen Osten}. Je Bahnhof eine Richtung, ausgebreitet von den festen."""
    R = {}
    st = collections.defaultdict(list)
    for (eva, g), r in fest.items():
        st[eva].append(r)
    for eva, l in st.items():
        if abs(sum(l)) == len(l):
            R[eva] = (l[0], 9.0)
    for _ in range(40):
        stimmen = collections.defaultdict(float)
        for (p, gp), (q, gq), s, w in KANTEN:
            for (x, gx), (y, gy) in (((p, gp), (q, gq)), ((q, gq), (p, gp))):
                bekannt = fest.get((x, gx)) or (R[x][0] if x in R else None)
                if bekannt:
                    # Wer selbst nur geraten ist, zählt weniger.
                    stimmen[y] += bekannt * s * w * min(1, R[x][1] / 2 if x in R and (x, gx) not in fest else 1)
        neu = dict(R)
        for y, v in stimmen.items():
            if y not in st:
                neu[y] = (1 if v > 0 else -1, abs(v))
        if neu == R:
            break
        R = neu
    return R


FEST = {k: w[0] * achse(lade(k[0])[k[1]])[1] for k, w in genau.items()}
if '--pruefen' in sys.argv:
    ja = nein = 0
    for eva in sorted({k[0] for k in FEST}):
        R = loese({k: v for k, v in FEST.items() if k[0] != eva})
        soll = [v for k, v in FEST.items() if k[0] == eva]
        if eva in R and R[eva][1] >= MIN_SICHER:
            for v in soll:
                ja += v == R[eva][0]
                nein += v != R[eva][0]
            if any(v != R[eva][0] for v in soll):
                print('  anders:', ZIELE[eva][0], [(k[1], v) for k, v in FEST.items() if k[0] == eva], 'geraten', R[eva])
    print('richtig', ja, 'falsch', nein)
    abw = [genau[k][1] - (lade(k[0])[k[1]]['m'] - genau[k][0] * gesehen[k]['length']) / 2 for k in genau if 'k' not in lade(k[0])[k[1]] and gesehen[k]['length']]
    print('Mitte statt Schild, Abweichung in m:', sorted(round(a) for a in abw))

R = loese(FEST)
aus = collections.defaultdict(dict)
for eva in {k[0] for k in gesehen}:
    for g, b in lade(eva).items():
        if (eva, g) in genau:
            aus[eva][g] = list(genau[(eva, g)])
        elif 'k' in b:
            aus[eva][g] = [1, 0] if b['k'] == 'a' else [-1, b['m']]
        elif eva in R and R[eva][1] >= MIN_SICHER:
            aus[eva][g] = [R[eva][0] * achse(b)[1]]
with open(DATA + '/platform_meters.json', 'w', encoding='utf8') as f:
    f.write('{\n' + ',\n'.join(f'"{e}": {json.dumps(dict(sorted(v.items(), key=lambda kv: (int(nr(kv[0])), kv[0]))), separators=(",", ":"))}' for e, v in sorted(aus.items()) if v) + '\n}\n')
print(len(gesehen), 'Gleise gesehen,', len({k[0] for k in gesehen}), 'Bahnhöfe;', len(genau), 'genau;', len(aus), 'Bahnhöfe in der Datei;', len(KANTEN), 'Zugfahrten')
