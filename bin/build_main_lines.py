"""
Das Netz der Hauptstrecken für die Karte: dünne Linien unter der eigenen Route,
wie auf den Bildschirmen im ICE (public/assets/js/map/netz.js).

    python3 bin/build_main_lines.py <rohdatenordner>

Rohdaten: bin/fetch_main_lines.py. Ausgabe: public/assets/data/hauptstrecken.json

    {"q": Quelle, "n": ["<kodierte Linie>", ...]}      (vier Nachkommastellen)

AUS GLEISEN WERDEN STRECKEN: OSM kennt jedes Gleis einzeln, eine zweigleisige
Strecke sind zwei Linien, ein Bahnhofsvorfeld zwanzig. Gezeichnet ergäbe das
einen dicken Strich und vier Megabyte. Deshalb: Gleise aneinanderhängen, die
längste Kette zuerst nehmen, und von jeder weiteren nur, was nicht schon neben
einer gezeichneten herläuft.

Daten: © OpenStreetMap-Mitwirkende, ODbL.
"""
import collections, glob, json, math, os, sys

ROH = sys.argv[1]
ZIEL = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'assets', 'data', 'hauptstrecken.json')
SCHRITT = 80        # Abtastung in Metern
NEBEN = 150         # so nah und gleichgerichtet: dieselbe Strecke
NEBEN_WINKEL = 35
MIN_M = 2500        # kürzere Reste sind Verbindungskurven und Gleisfelder
ANSCHLUSS = 450     # so weit wird ein Ende an die nächste Strecke herangezogen
GENAU = 45          # Vereinfachung in Metern
KLAT = 111_200


def xy(p):
    # Eine Ebene für alle: über elf Breitengrade verzerrt das um ein paar Prozent, das genügt hier.
    return p[1] * KLAT * math.cos(math.radians(p[0])), p[0] * KLAT


def meter(a, b):
    return math.hypot((a[0] - b[0]) * KLAT, (a[1] - b[1]) * KLAT * math.cos(math.radians((a[0] + b[0]) / 2)))


def kurs(a, b):
    return math.degrees(math.atan2((b[1] - a[1]) * math.cos(math.radians(a[0])), b[0] - a[0])) % 360


def ketten(wege):
    """Wege an ihren Enden aneinanderhängen, an Weichen geradeaus."""
    enden = collections.defaultdict(list)
    for i, g in wege.items():
        enden[tuple(g[0])].append(i)
        enden[tuple(g[-1])].append(i)
    offen = set(wege)

    def weiter(kette):
        while True:
            ende, davor = kette[-1], kette[-2]
            k = kurs(davor, ende)
            best = None
            for j in enden[tuple(ende)]:
                if j not in offen:
                    continue
                g = wege[j]
                g = g if tuple(g[0]) == tuple(ende) else g[::-1]
                d = abs((kurs(g[0], g[1]) - k + 180) % 360 - 180)
                if d < 40 and (best is None or d < best[0]):
                    best = (d, j, g)
            if best is None:
                return kette
            offen.discard(best[1])
            kette = kette + best[2][1:]

    out = []
    for i in sorted(wege, key=lambda i: -len(wege[i])):
        if i in offen:
            offen.discard(i)
            out.append(weiter(weiter(list(wege[i]))[::-1]))
    return out


def abtasten(g):
    out, rest = [g[0]], SCHRITT
    for a, b in zip(g, g[1:]):
        m = meter(a, b)
        while m >= rest:
            f = rest / m
            a = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]
            out.append(a)
            m -= rest
            rest = SCHRITT
        rest -= m
    out.append(g[-1])
    return out


class Raster:
    def __init__(self):
        self.z = collections.defaultdict(list)

    def dazu(self, p, k):
        x, y = xy(p)
        self.z[int(x // NEBEN), int(y // NEBEN)].append((x, y, k, p))

    def nahe(self, p, weit):
        x, y = xy(p)
        r = int(weit // NEBEN) + 1
        cx, cy = int(x // NEBEN), int(y // NEBEN)
        for i in range(cx - r, cx + r + 1):
            for j in range(cy - r, cy + r + 1):
                for q in self.z.get((i, j), ()):
                    d = math.hypot(q[0] - x, q[1] - y)
                    if d <= weit:
                        yield d, q

    def belegt(self, p, k):
        for d, q in self.nahe(p, NEBEN):
            w = abs((q[2] - k + 90) % 180 - 90)
            if w < NEBEN_WINKEL or d < 25:
                return True
        return False

    def naechster(self, p):
        return min(self.nahe(p, ANSCHLUSS), key=lambda t: t[0], default=(None, None))[1]


def einfach(g, tol):
    """Douglas-Peucker ohne Rekursion."""
    pts = [xy(p) for p in g]
    halt = {0, len(g) - 1}
    stapel = [(0, len(g) - 1)]
    while stapel:
        a, b = stapel.pop()
        (ax, ay), (bx, by) = pts[a], pts[b]
        l = math.hypot(bx - ax, by - ay) or 1e-9
        weit, wo = 0, None
        for i in range(a + 1, b):
            d = abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / l if l > 1 else math.hypot(pts[i][0] - ax, pts[i][1] - ay)
            if d > weit:
                weit, wo = d, i
        if weit > tol:
            halt.add(wo)
            stapel += [(a, wo), (wo, b)]
    return [g[i] for i in sorted(halt)]


def kodiert(g):
    out, v = [], (0, 0)
    for p in g:
        q = (round(p[0] * 1e4), round(p[1] * 1e4))
        for n in (q[0] - v[0], q[1] - v[1]):
            n = ~(n << 1) if n < 0 else n << 1
            while n >= 32:
                out.append(chr((32 | (n & 31)) + 63))
                n >>= 5
            out.append(chr(n + 63))
        v = q
    return ''.join(out)


wege = {}
for f in glob.glob(os.path.join(ROH, '*.json')):
    with open(f) as h:
        wege.update({i: g for i, g in json.load(h).items() if len(g) > 1})
print(len(wege), 'Gleise')
alle = sorted(ketten(wege), key=lambda g: -sum(meter(a, b) for a, b in zip(g, g[1:])))
print(len(alle), 'Ketten')

raster, linien = Raster(), []
for g in alle:
    p = abtasten(g)
    if len(p) * SCHRITT < MIN_M:
        continue
    k = [kurs(p[max(0, i - 1)], p[min(len(p) - 1, i + 1)]) for i in range(len(p))]
    frei = [not raster.belegt(p[i], k[i]) for i in range(len(p))]
    # Kurze Berührungen (Kreuzung, enge Stelle) unterbrechen die Linie nicht.
    i = 0
    while i < len(p):
        j = i
        while j < len(p) and frei[j] == frei[i]:
            j += 1
        if not frei[i] and 0 < i and j < len(p) and (j - i) * SCHRITT < 800:
            frei[i:j] = [True] * (j - i)
        i = j
    i = 0
    while i < len(p):
        if not frei[i]:
            i += 1
            continue
        j = i
        while j < len(p) and frei[j]:
            j += 1
        if (j - i) * SCHRITT >= MIN_M:
            stueck = p[i:j]
            for vorn in (True, False):
                n = raster.naechster(stueck[0] if vorn else stueck[-1])
                if n:
                    stueck = [n[3]] + stueck if vorn else stueck + [n[3]]
            linien.append(stueck)
            for m in range(i, j):
                raster.dazu(p[m], k[m])
        i = j

km = sum(meter(a, b) for g in linien for a, b in zip(g, g[1:])) / 1000
kurz = [einfach(g, GENAU) for g in linien]
os.makedirs(os.path.dirname(ZIEL), exist_ok=True)
with open(ZIEL, 'w') as f:
    json.dump({'q': '© OpenStreetMap-Mitwirkende, ODbL', 'n': [kodiert(g) for g in kurz]}, f, ensure_ascii=False, separators=(',', ':'))
print(f'{len(linien)} Linien, {km:.0f} km, {sum(map(len, kurz))} Punkte, {os.path.getsize(ZIEL) / 1024:.0f} kB')
