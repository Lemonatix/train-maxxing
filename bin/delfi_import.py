"""
DELFI-Sollfahrplan (GTFS, ganz Deutschland) in kleine Dateien für die App.

    python3 bin/delfi_import.py ~/Downloads/<Datum>_fahrplaene_gesamtdeutschland_gtfs.zip [Ausgabe]

QUELLE: DELFI e.V., opendata-oepnv.de (Konto nötig, kostenlos), CC BY 4.0.
Die ZIP-Datei ist rund 600 MB groß, entpackt 5 GB - das kann der Webspace
nicht lesen und eine GitHub Action nicht herunterladen (Anmeldung). Darum
läuft dieses Skript lokal; hochgeladen wird nur, was es erzeugt
(Standard: public/api/data/delfi/, wenige MB).

ERZEUGT:

  walks/index.json         {Schlüssel: [lat, lon, Name]} - Bahnhöfe mit Wegenetz
  walks/<Schlüssel>.json   {"name": ..., "t": {"12": {"26": 264, ...}}}
      Gehzeit in Sekunden von Gleis zu Gleis, aus den `pathways` (Gänge,
      Treppen, Rolltreppen, Aufzüge, mit `traversal_time`). Kürzester Weg
      je Gleispaar; fehlt eine Richtung, zählt die Gegenrichtung.

  platforms/<Fach>.json    {"9590": [[lat*1e4, lon*1e4, "3"], ...]}
      Das planmäßige Gleis je Zugnummer und Halt (Bahn: route_type 2 und
      100-117). Ein Zug hält an einem Bahnhof meist am selben Gleis; gibt es
      mehrere, gewinnt das häufigste. Fach = Nummer modulo 64. Halte werden
      über die Koordinate zugeordnet - DELFI nutzt IFOPT-Kennungen
      (de:09162:100), die App EVA-Nummern (8000261).

  meta.json                Feed-Stand, Gültigkeit, Zahlen

Läuft ein paar Minuten (stop_times.txt hat 4 GB). Neu laufen lassen, wenn
DELFI einen neuen Stand veröffentlicht - spätestens zum Ende der Gültigkeit.
"""
import collections, csv, heapq, io, json, os, re, sys, zipfile

BUCKETS = 64            # wie DelfiData::BUCKETS
MAX_WALK_S = 1200       # weiter sucht der kürzeste Weg nicht
SAME_PLATFORM_S = 60    # Gleis gegenüber am selben Bahnsteig (DELFI: pauschal 180 s)
# Bahn ohne S-Bahn (109): deren Gleisangaben sind in DELFI oft interne
# Kürzel ("RiMue", "SAusw", München tief "81") statt Gleisnummern.
RAIL = {'2'} | {str(t) for t in range(100, 118)} - {'109'}
GLEIS = re.compile(r'^[0-9]{1,3}[a-zA-Z]?$')  # "3", "12", "5a" - nicht "Gl2", "SBahn"


def rows(z, name):
    with z.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, encoding='utf-8-sig', newline=''))


def key(parent):
    return re.sub(r'[^A-Za-z0-9_-]', '_', parent)


def walks(z, stops, out):
    graph = collections.defaultdict(list)
    gleis = lambda sid: (stops.get(sid) or {}).get('platform_code', '').strip()
    for p in rows(z, 'pathways.txt'):
        try:
            t = float(p['traversal_time'] or 0)
        except ValueError:
            t = 0
        if t <= 0:
            try:
                t = float(p['length'] or 0) / 1.2
            except ValueError:
                t = 0
        if t <= 0:
            t = 20
        a, b = p['from_stop_id'], p['to_stop_id']
        # Direkt verbundene Gleise sind zwei Kanten eines Bahnsteigs (München
        # Hbf 20 <-> 21). DELFI setzt dafür 180 s an - so lange dauert der
        # Schritt über den Bahnsteig nicht.
        if gleis(a) and gleis(b):
            t = min(t, SAME_PLATFORM_S)
        graph[a].append((b, t))
        if p['is_bidirectional'] == '1':
            graph[b].append((a, t))

    # Bahnsteige mit Gleisnummer je Bahnhof, die im Wegenetz hängen.
    gleise = collections.defaultdict(lambda: collections.defaultdict(list))
    for sid, s in stops.items():
        parent = s['parent_station']
        if parent and s['platform_code'] and sid in graph:
            gleise[parent][s['platform_code'].strip()].append(sid)

    def dijkstra(starts):
        dist = {s: 0.0 for s in starts}
        q = [(0.0, s) for s in starts]
        while q:
            d, u = heapq.heappop(q)
            if d > dist.get(u, 1e18) or d > MAX_WALK_S:
                continue
            for v, w in graph[u]:
                nd = d + w
                if nd < dist.get(v, 1e18):
                    dist[v] = nd
                    heapq.heappush(q, (nd, v))
        return dist

    os.makedirs(os.path.join(out, 'walks'), exist_ok=True)
    index = {}
    for parent, codes in gleise.items():
        if len(codes) < 2:
            continue
        t = {}
        for a, starts in codes.items():
            dist = dijkstra(starts)
            for b, ziele in codes.items():
                if a == b:
                    continue
                d = min((dist[x] for x in ziele if x in dist), default=None)
                if d is not None:
                    t.setdefault(a, {})[b] = int(round(d))
        # Fehlende Richtung: die Gegenrichtung nehmen (Einbahn-Erfassung).
        for a in list(codes):
            for b in codes:
                if a != b and b not in t.get(a, {}) and a in t.get(b, {}):
                    t.setdefault(a, {})[b] = t[b][a]
        if not t:
            continue
        s = stops.get(parent) or next(stops[x] for x in next(iter(codes.values())))
        k = key(parent)
        index[k] = [round(float(s['stop_lat']), 5), round(float(s['stop_lon']), 5), s['stop_name']]
        with open(os.path.join(out, 'walks', f'{k}.json'), 'w', encoding='utf8') as f:
            json.dump({'name': s['stop_name'], 't': t}, f, ensure_ascii=False, separators=(',', ':'))
    with open(os.path.join(out, 'walks', 'index.json'), 'w', encoding='utf8') as f:
        json.dump(index, f, ensure_ascii=False, separators=(',', ':'))
    return len(index)


def platforms(z, stops, out):
    routes = {r['route_id']: r['route_type'] for r in rows(z, 'routes.txt')}
    nummer = {}
    for t in rows(z, 'trips.txt'):
        if routes.get(t['route_id']) in RAIL and t['trip_short_name'].strip().isdigit():
            nummer[t['trip_id']] = str(int(t['trip_short_name']))
    print(f'  {len(nummer)} Bahnfahrten mit Zugnummer', flush=True)

    # (Nummer, Halt-Koordinate) -> Zähler je Gleis
    zaehler = collections.defaultdict(collections.Counter)
    n = 0
    for st in rows(z, 'stop_times.txt'):
        n += 1
        if n % 20_000_000 == 0:
            print(f'  {n // 1_000_000} Mio. Zeilen', flush=True)
        nr = nummer.get(st['trip_id'])
        if nr is None:
            continue
        s = stops.get(st['stop_id'])
        if not s or not GLEIS.match(s['platform_code'].strip()):
            continue
        ort = (int(round(float(s['stop_lat']) * 1e4)), int(round(float(s['stop_lon']) * 1e4)))
        zaehler[(nr, ort)][s['platform_code'].strip()] += 1

    faecher = collections.defaultdict(dict)
    for (nr, (la, lo)), c in zaehler.items():
        gleis = c.most_common(1)[0][0]
        faecher[int(nr) % BUCKETS].setdefault(nr, []).append([la, lo, gleis])
    os.makedirs(os.path.join(out, 'platforms'), exist_ok=True)
    for b in range(BUCKETS):
        with open(os.path.join(out, 'platforms', f'{b}.json'), 'w', encoding='utf8') as f:
            json.dump(faecher.get(b, {}), f, ensure_ascii=False, separators=(',', ':'))
    return sum(len(v) for v in faecher.values()), len(zaehler)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    quelle = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), '..', 'public', 'api', 'data', 'delfi')
    z = zipfile.ZipFile(quelle)
    info = next(rows(z, 'feed_info.txt'), {})
    print('Halte lesen …', flush=True)
    stops = {s['stop_id']: s for s in rows(z, 'stops.txt')}
    print('Wegenetze …', flush=True)
    n_walk = walks(z, stops, out)
    print(f'  {n_walk} Bahnhöfe mit Gleis-zu-Gleis-Zeiten', flush=True)
    print('Gleise je Zug …', flush=True)
    n_zuege, n_halte = platforms(z, stops, out)
    meta = {
        'source': 'DELFI e.V. (CC BY 4.0)',
        'version': info.get('feed_version'),
        'valid': [info.get('feed_start_date'), info.get('feed_end_date')],
        'stations': n_walk, 'trains': n_zuege, 'stops': n_halte,
    }
    with open(os.path.join(out, 'meta.json'), 'w', encoding='utf8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    print(json.dumps(meta, ensure_ascii=False))


if __name__ == '__main__':
    main()
