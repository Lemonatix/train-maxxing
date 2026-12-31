"""
Ausstiegsseite je Gleis: liegt der Bahnsteig links oder rechts vom Gleis?

    python3 bin/build_exit_sides.py              alle Bahnhöfe aus platforms/index.json
    python3 bin/build_exit_sides.py 8000261 …    nur diese (EVA-Nummern)
    python3 bin/build_exit_sides.py --neu        auch schon vorhandene neu holen

WOHER: Keine Auskunft (DB, ÖBB, SBB) nennt die Ausstiegsseite. OpenStreetMap
kennt aber an den großen Bahnhöfen beides - die Gleise mit Nummer
(railway=rail + railway:track_ref) und die Bahnsteige mit den Gleisen, die
sie bedienen (ref/local_ref). Für jeden Punkt eines Bahnsteigs wird die
nächste Stelle seines Gleises gesucht; das Kreuzprodukt aus Gleisrichtung
und Querabstand sagt, auf welcher Seite er liegt.

AUSGABE: public/api/data/exit_sides.json

    {"<EVA>": {"<Gleis>": [Richtung, Seite], …}, …}

Richtung in Grad (0 = Nord, im Uhrzeigersinn), Seite "L", "R" oder "B"
(beidseitig - Bahnsteige auf beiden Seiten). Gemeint ist: wer in dieser
Richtung fährt, steigt auf dieser Seite aus. Fährt der Zug andersherum
(Abweichung über 90 Grad), ist es die andere Seite - siehe exitSide() in
api/index.php.

HÖFLICH: eine Abfrage nach der anderen, mit Pause. Abgebrochen und neu
gestartet geht es dort weiter, wo es war.

Daten: © OpenStreetMap-Mitwirkende, ODbL.
"""
import json, math, os, re, sys, time, urllib.parse, urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'api', 'data')
INDEX = os.path.join(ROOT, 'platforms', 'index.json')
OUT = os.path.join(ROOT, 'exit_sides.json')
ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
]
PAUSE_S = 8
RADIUS_M = 450
# Weiter als so vom Gleis ist ein Bahnsteigpunkt nicht "neben" ihm.
MAX_ABSTAND_M = 25
# Mehrheit, ab der eine Seite gilt; sonst beidseitig.
MEHRHEIT = 3


def fetch(lat, lon):
    q = (f'[out:json][timeout:90];('
         f'way(around:{RADIUS_M},{lat},{lon})["railway"="rail"]["railway:track_ref"];'
         f'way(around:{RADIUS_M},{lat},{lon})["railway"="platform"];'
         f'relation(around:{RADIUS_M},{lat},{lon})["railway"="platform"];way(r);'
         f'way(around:{RADIUS_M},{lat},{lon})["public_transport"="platform"]["train"="yes"];'
         f');out body geom;')
    data = urllib.parse.urlencode({'data': q}).encode()
    for url in ENDPOINTS:
        try:
            req = urllib.request.Request(url, data=data, headers={'User-Agent': 'rail-map-build/1.0'})
            with urllib.request.urlopen(req, timeout=150) as r:
                return json.loads(r.read())
        except Exception as e:  # nächste Instanz
            print(f'    {url.split("/")[2]}: {e}', file=sys.stderr)
    return None


def refs(t):
    r = t.get('local_ref') or t.get('ref') or ''
    return [x.strip() for x in re.split('[;,]', r) if x.strip()]


def eisenbahn(t):
    return not any(t.get(x) == 'yes' for x in ('bus', 'tram', 'subway', 'light_rail'))


def gleispunkte(eva):
    """Gleis -> (Breite, Länge) aus unserem Wegenetz, sonst leer."""
    try:
        w = json.load(open(os.path.join(ROOT, 'walks', f'{eva}.json'), encoding='utf8'))
    except OSError:
        return {}
    return {g: w['nodes'][n][:2] for g, n in w['tracks'].items() if n in w['nodes']}


def compute(d, lat0, punkte=None):
    """punkte: Gleis -> Lage, nur für die ÖBB (siehe unten)."""
    k = math.cos(math.radians(lat0))

    def xy(g):
        return (g['lon'] * 111320 * k, g['lat'] * 111320)

    ways = {e['id']: e for e in d['elements'] if e['type'] == 'way' and 'geometry' in e}
    rails = {}
    for w in ways.values():
        t = w.get('tags', {})
        if t.get('railway') == 'rail' and t.get('railway:track_ref'):
            for r in re.split('[;,]', t['railway:track_ref']):
                rails.setdefault(r.strip(), []).append([xy(g) for g in w['geometry']])
    # ÖBB-INTERNE NUMMERN: In OSM tragen die Schienen dort 201, 506 oder 551,
    # und die letzten Ziffern sind NICHT das Gleis: 506 ist in Wien Meidling
    # Gleis 3, 553 in Graz Gleis 2. Als "Nummer ohne Hunderter" gelesen lag
    # der Bahnsteig in Salzburg, St. Pölten, Innsbruck, Graz und Meidling an
    # 13 Gleisen auf der falschen Seite. Es gilt die Schiene, auf der
    # unser Gleispunkt liegt.
    if punkte is not None:
        def abstand(p, linien):
            best = 1e9
            for ln in linien:
                for a, b in zip(ln, ln[1:]):
                    ux, uy = b[0] - a[0], b[1] - a[1]
                    l2 = ux * ux + uy * uy or 1e-9
                    s = max(0.0, min(1.0, ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / l2))
                    best = min(best, math.hypot(p[0] - a[0] - s * ux, p[1] - a[1] - s * uy))
            return best

        neu = {}
        for gleis, (lat, lon) in punkte.items():
            p = xy({'lat': lat, 'lon': lon})
            weit, ref = min(((abstand(p, ln), r) for r, ln in rails.items()), default=(1e9, None))
            if weit <= 2:
                neu[gleis] = rails[ref]
        rails = neu

    plats = []
    for w in ways.values():
        t = w.get('tags', {})
        if (t.get('railway') == 'platform' or t.get('public_transport') == 'platform') and eisenbahn(t) and refs(t):
            plats.append((refs(t), [xy(g) for g in w['geometry']]))
    for r in d['elements']:
        t = r.get('tags', {})
        if r['type'] == 'relation' and t.get('railway') == 'platform' and eisenbahn(t) and refs(t):
            pts = [xy(g) for m in r.get('members', [])
                   if m['type'] == 'way' and m.get('role', 'outer') in ('outer', '') and m['ref'] in ways
                   for g in ways[m['ref']]['geometry']]
            if pts:
                plats.append((refs(t), pts))

    out = {}
    alle_refs = {x for rs, _ in plats for x in rs}

    def passend(gleis):
        # "4" passt auch zu den Abschnitten "4 Nord", "4a".
        muster = re.compile(rf'^{re.escape(gleis)}(?:[ ]?[^\d].*)?$')
        return [pts for rs, pts in plats if any(muster.match(x) for x in rs)]

    for gleis, linien in sorted(rails.items(), key=lambda kv: len(kv[0])):
        meine = passend(gleis)
        # DB-INTERNE NUMMERN: In Freiburg tragen die Gleise 301 bis 308,
        # die Bahnsteige aber 1 bis 8 ("2;3"). Ohne Bahnsteig zur dreistelligen
        # Nummer gilt sie als Gleis "Nummer ohne Hunderter" - wenn es das
        # nicht schon unter eigener Nummer gibt.
        if not meine and re.fullmatch(r'[1-9]\d\d', gleis) and gleis not in alle_refs:
            kurz = str(int(gleis) % 100)
            if kurz != '0' and kurz not in rails and kurz not in out:
                meine = passend(kurz)
                gleis = kurz if meine else gleis
        stimmen = []
        for pts in meine:
            for p in pts[::max(1, len(pts) // 20)]:
                best = None
                for ln in linien:
                    for a, b in zip(ln, ln[1:]):
                        ux, uy = b[0] - a[0], b[1] - a[1]
                        l2 = ux * ux + uy * uy
                        if l2 == 0:
                            continue
                        s = max(0.0, min(1.0, ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / l2))
                        vx, vy = p[0] - a[0] - s * ux, p[1] - a[1] - s * uy
                        dd = math.hypot(vx, vy)
                        if best is None or dd < best[0]:
                            best = (dd, ux, uy, vx, vy)
                if best and 0.5 < best[0] < MAX_ABSTAND_M:
                    _, ux, uy, vx, vy = best
                    richtung = math.degrees(math.atan2(ux, uy)) % 360
                    stimmen.append((richtung, 'L' if ux * vy - uy * vx > 0 else 'R'))
        if not stimmen:
            continue
        # Alle Stimmen auf die Richtung der ersten bringen.
        r0 = stimmen[0][0]
        links = rechts = 0
        for r, seite in stimmen:
            if abs((r - r0 + 180) % 360 - 180) > 90:
                seite = 'R' if seite == 'L' else 'L'
            if seite == 'L':
                links += 1
            else:
                rechts += 1
        seite = 'L' if links >= MEHRHEIT * rechts else 'R' if rechts >= MEHRHEIT * links else 'B'
        # DIE RICHTUNG ALS MITTEL ALLER STIMMEN, nicht die der ersten: Die
        # erste ist das Gleisstück neben EINEM Bahnsteigpunkt - liegt der an
        # einer Weiche oder im Bogen am Bahnsteigende, war sie schief. In
        # Karlsruhe lagen die Gleise 2 bis 6 zwischen 236 und 256 Grad, die
        # Schienen laufen alle mit 248,6. Gemittelt über die doppelten
        # Winkel (Richtung und Gegenrichtung zählen gleich), dann zurück auf
        # die Seite von r0 - dazu gehört die Bahnsteigseite.
        sx = sum(math.cos(math.radians(2 * r)) for r, _ in stimmen)
        sy = sum(math.sin(math.radians(2 * r)) for r, _ in stimmen)
        mittel = (math.degrees(math.atan2(sy, sx)) / 2) % 180
        if abs((mittel - r0 + 180) % 360 - 180) > 90:
            mittel = (mittel + 180) % 360
        out[gleis] = [round(mittel), seite]
    return out


def main():
    args = sys.argv[1:]
    neu = '--neu' in args
    nur = [a for a in args if re.fullmatch(r'\d{7}', a)]
    index = json.load(open(INDEX, encoding='utf8'))
    alle = json.load(open(OUT, encoding='utf8')) if os.path.exists(OUT) else {}
    evas = nur or list(index)
    for i, eva in enumerate(evas, 1):
        if eva not in index or (eva in alle and not neu and not nur):
            continue
        lat, lon, name = index[eva]
        d = fetch(lat, lon)
        if d is None:
            print(f'{i:3d}/{len(evas)} {name}: nicht erreicht')
            time.sleep(PAUSE_S * 3)
            continue
        seiten = compute(d, lat, gleispunkte(eva) if eva.startswith('81') else None)
        alle[eva] = seiten
        json.dump(alle, open(OUT, 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'), sort_keys=True)
        print(f'{i:3d}/{len(evas)} {name}: {len(seiten)} Gleise', flush=True)
        time.sleep(PAUSE_S)


if __name__ == '__main__':
    main()
