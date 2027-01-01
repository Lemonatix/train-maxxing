"""
Wagenreihungen eines Tages sammeln - Rohdaten für bin/build_platform_meters.py.

    python3 bin/collect_sequences.py <API-Adresse> <ziele.json> <ausgabe.jsonl> [Höchstzahl] [80|85] [je Bahnhof]

WOZU: Die DB nennt die Lage jedes Wagens in Metern am Bahnsteig, aber nicht,
an welchem Ende der Meter 0 liegt. Aus mehreren Halten desselben Zuges lässt
es sich ausrechnen: die Wagen stehen immer in derselben Reihenfolge.

Die Züge des Tages kommen von bin/fernverkehr.php (braucht PHP hier auf dem
Rechner), die Reihung von der eigenen Schnittstelle (?action=sequence), eine
Abfrage nach der anderen mit Pause.
Beim zweiten Ausfall in Folge ist Schluss, damit die DB den Server nicht
sperrt. Ein Neustart macht weiter, wo es war. Nur kommende Halte von heute.
85 sammelt statt der deutschen die Schweizer Halte; dort kommt der ganze Zug
mit einer Abfrage, der Server merkt ihn sich.
"""
import collections, datetime, json, os, subprocess, sys, time, urllib.parse, urllib.request

API, ZIELE, AUS = sys.argv[1:4]
MAX = int(sys.argv[4]) if len(sys.argv) > 4 else 400
NETZ = sys.argv[5] if len(sys.argv) > 5 else '80'
PAUSE_S = 2.5 if NETZ == '80' else 1
GATTUNG = ('ICE', 'IC', 'EC', 'ECE') if NETZ == '80' else ('ICE', 'IC', 'EC', 'IR', 'RE')
GENUG = int(sys.argv[6]) if len(sys.argv) > 6 else 3      # so viele Reihungen je Bahnhof reichen


def frage(**p):
    req = urllib.request.Request(API + '?' + urllib.parse.urlencode(p), headers={'User-Agent': 'station-build/1.0'})
    with urllib.request.urlopen(req, timeout=45) as r:
        return json.load(r)


def fernverkehr(tag, stunde):
    skript = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fernverkehr.php')
    r = subprocess.run(['php', skript, tag, str(stunde)], capture_output=True, text=True, timeout=60)
    if r.returncode:
        sys.exit(f'Züge um {stunde} Uhr nicht geladen: {r.stderr.strip()}')
    return json.loads(r.stdout)


ziele = json.load(open(ZIELE, encoding='utf8'))
nach = {(z[0], round(z[1], 4), round(z[2], 4)): e for e, z in ziele.items()}
heute = datetime.date.today().isoformat()
# Ein Aufruf nennt je Zug nur die Halte SEINER Stunde (dazu Anfang und Ende).
# Erst alle Stunden zusammen ergeben den Laufweg - und nur der zeigt, ob der
# Zug zwischendurch in einem Kopfbahnhof gewendet hat.
laeufe = collections.defaultdict(dict)
for h in range(24):
    d = fernverkehr(heute, h)
    for t in d['trains']:
        if t['category'] in GATTUNG and t['trainNumber'].isdigit():
            for i, an, ab in t['stops']:
                name, la, lo = d['stations'][i][:3]
                laeufe[(t['category'], t['trainNumber'])][ab or an] = (nach.get((name, la, lo)), an, ab)
zuege = {k: [v[z] for z in sorted(v)] for k, v in laeufe.items()}
json.dump({' '.join(k): [h[0] for h in v] for k, v in zuege.items()}, open(AUS + '.laeufe', 'w', encoding='utf8'))
print(len(zuege), 'Züge', flush=True)
da = collections.Counter()
fertig = set()
if os.path.exists(AUS):
    for z in open(AUS, encoding='utf8'):
        x = json.loads(z)
        fertig.add((x['cat'], x['num'], x['eva']))
        da[x['eva']] += bool(x['seq'])
aus = open(AUS, 'a', encoding='utf8')
n = pech = 0
while n < MAX and zuege:
    jetzt = time.time()
    def wert(kv):
        k, hs = kv
        offen = [e for e, an, ab in hs if e and e.startswith(NETZ) and ab > jetzt + 120 and (*k, e) not in fertig]
        return sum(1 / (1 + 4 * da[e]) for e in offen if da[e] < GENUG)
    k, halte = max(zuege.items(), key=wert)
    if wert((k, halte)) < (0.3 if GENUG <= 3 else 0.1):
        break
    del zuege[k]
    leer = 0
    for i, (eva, an, ab) in enumerate(halte):
        if not eva or not eva.startswith(NETZ) or ab < jetzt + 120 or (*k, eva) in fertig or i == len(halte) - 1:
            continue
        zeit = datetime.datetime.fromtimestamp(ab, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        try:
            r = frage(action='sequence', eva=eva, cat=k[0], num=k[1], time=zeit)
        except Exception as e:
            r = {'failed': True, 'e': str(e)[:80]}
        n += 1
        if r.get('failed'):
            pech += 1
            print('Ausfall', k, eva, r.get('e', ''), flush=True)
            if pech >= 2:
                sys.exit('zweimal in Folge nicht erreichbar, Schluss')
            time.sleep(60)
            continue
        pech = 0
        s = r.get('sequence')
        aus.write(json.dumps({'cat': k[0], 'num': k[1], 'eva': eva, 'i': i, 'halte': [h[0] for h in halte], 'seq': s and {
            'platform': s['platform'], 'length': s['length'], 'sectors': s['sectors'],
            'v': [[v['n'], v['start'], v['end']] for v in s['vehicles']]}}, ensure_ascii=False) + '\n')
        aus.flush()
        fertig.add((*k, eva))
        da[eva] += bool(s)
        leer = 0 if s else leer + 1
        time.sleep(PAUSE_S)
        if leer >= 2 or n >= MAX:
            break
print('fertig:', n, 'Abfragen,', sum(1 for v in da.values() if v), 'Bahnhöfe')
