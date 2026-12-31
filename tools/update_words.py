#!/usr/bin/env python3
"""Rebuild data/words.json, the word profile of every journal in the table.

For each journal, about 100 recent titles are read, from Europe PMC where it
covers the journal and otherwise from Crossref. Words that a journal uses more
often than others do make up its profile. The website compares a manuscript with
these profiles inside the browser. A full run takes about an hour.

  python3 tools/update_words.py
"""
import datetime as dt, json, math, re, time, unicodedata, urllib.parse, urllib.request, threading
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
START, LATEST = time.time(), 140          # minutes until the journals outside data/first.json stop, because the job ends after 180
ENOUGH, KEEP, BACK = 25, 80, 48          # titles that suffice, words per profile, months to look back
WINDOWS = (.1, .25, .5, 1, 2, 3, 5, 8, 12, 18, 24, 36, 48)       # months
STOP = set(("the and for with from that this these those are was were been have has had not but can may will into onto over under between among within "
            "without across about their there where when which who what how why also than then them they our your more most many much some any all both "
            "each other another using based via during after before case study analysis effect effects role new use review").split())   # keep in step with engine.js
TODAY = dt.date.today()
lock, last = threading.Lock(), {}


def get(url, host, gap):
    """At most one request per `gap` seconds and host."""
    for k in range(4):
        with lock:
            at = max(time.time(), last.get(host, 0) + gap)
            last[host] = at
        time.sleep(max(0, at - time.time()))
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                return json.load(r)
        except Exception:
            time.sleep(1.5 * (k + 1))
    return None


def tokens(title):
    s = "".join(c for c in unicodedata.normalize("NFD", re.sub(r"<[^>]+>|&[a-z]+;", " ", title)) if not "\u0300" <= c <= "\u036f").lower()
    return [re.sub(r"([^sui])s$", r"\1", re.sub("ies$", "y", w)).replace("ageing", "aging")
            for w in re.split("[^a-z0-9]+", s) if len(w) > 2 and w not in STOP and re.search("[a-z]{2}", w)]


def since(months):
    return TODAY - dt.timedelta(days=int(months * 30.5) + 1)


def per_year(r):
    return max(4, r[10] if len(r) > 10 else 60)


def from_pubmed(r):
    """The newest titles of one journal in PubMed, and how many papers it has there. Every journal gets a question of its own,
    because in a shared answer journals with many papers push out the others."""
    q = "(" + " OR ".join(f'ISSN:"{i}"' for i in r[2].split()) + f") AND SRC:MED AND FIRST_PDATE:[{since(BACK)} TO {TODAY}]"
    d = get("https://www.ebi.ac.uk/europepmc/webservices/rest/search?" + urllib.parse.urlencode(
        {"query": q, "format": "json", "pageSize": 100, "resultType": "lite"}), "pmc", .12)
    return r[0], {x["title"] for x in ((d or {}).get("resultList") or {}).get("result", []) if x.get("title")}, d and d.get("hitCount", 0)


def packs(rows, longer=1):
    """Journals that are asked for together at Crossref: each with a period that holds about 80 papers, about 850 papers in all."""
    by = {}
    for r in rows:
        months = min(BACK, 960 / per_year(r) * longer)
        by.setdefault(next(w for w in WINDOWS if w >= months), []).append(r)
    for months, group in by.items():
        pack, size = [], 0
        for r in sorted(group, key=per_year):
            n = per_year(r) * months / 12
            if pack and (size + n > 850 or len(pack) == 15):
                yield months, pack
                pack, size = [], 0
            pack.append(r)
            size += n
        if pack:
            yield months, pack


def from_crossref(months, group):
    ids = {i: r[0] for r in group for i in r[2].split()}
    d = get("https://api.crossref.org/works?" + urllib.parse.urlencode(
        {"filter": ",".join("issn:" + i for i in ids) + f",type:journal-article,from-pub-date:{since(months)}", "rows": 1000, "select": "title,ISSN"}), "crossref", 1.1)
    for x in ((d or {}).get("message") or {}).get("items", []):
        j = next((ids[i] for i in x.get("ISSN", []) if i in ids), None)
        if j and x.get("title"):
            yield j, x["title"][0]


def collect(rows):
    """{journal: titles}, and the journals that PubMed covers well: at least a fifth of their papers of the last four years.
    Others, such as Computers in Human Behavior, have only single papers there. The journals in data/first.json are read
    completely before all others, which stop when the time is up."""
    titles, old, pubmed = {}, set(), set()
    if (DATA / "words.json").exists():
        old = set(json.loads((DATA / "words.json").read_text())["pubmed"])
    path = DATA / "first.json"
    first = set(json.loads(path.read_text())) if path.exists() else set()
    for group in ([r for r in rows if r[0] in first], [r for r in rows if r[0] not in first]):
        late = lambda: group and group[0][0] not in first and time.time() - START > LATEST * 60
        if late():
            break
        with ThreadPoolExecutor(8) as pool:
            for r, (j, found, papers) in zip(group, pool.map(from_pubmed, group)):
                titles[j] = set(found)
                if j in old if papers is None else papers >= max(15, per_year(r) * BACK / 12 / 5):
                    pubmed.add(j)
        for longer in (1, 5):
            todo = [r for r in group if r[2] and (len(titles[r[0]]) < ENOUGH or r[0] not in pubmed and longer == 1)]
            for months, pack in packs(todo, longer):
                if late():
                    break
                for j, title in from_crossref(months, pack):
                    titles[j].add(title)
        print(len(group), "journals read,", sum(len(titles[r[0]]) >= ENOUGH for r in group), "have enough titles, after", round((time.time() - START) / 60), "minutes", flush=True)
    return titles, pubmed


def earlier():
    """{journal: profile} of the present file"""
    if not (DATA / "words.json").exists():
        return {}, set()
    d = json.loads((DATA / "words.json").read_text())
    words = d["words"].split(" ")
    return {int(j): {words[v[i]]: v[i + 1] / 200 for i in range(0, len(v), 2)} for j, v in d["journals"].items()}, set(d["pubmed"])


def build(titles, pubmed, keep=None, basis=()):
    """{journal: titles} -> word list with weights, per journal its most telling words, and which journals are in PubMed.
    basis: the journals that decide how telling a word is. With all fields together, results for the priority fields got worse."""
    counts, spread, everywhere = {}, Counter(), Counter()
    for j, found in titles.items():
        use = sorted(t for t in found if len(t) > 25)[:150]
        if len(use) >= 8:
            counts[j] = (Counter(w for t in use for w in set(tokens(t))), len(use))
            everywhere.update(counts[j][0].keys())
            if not basis or j in basis:
                spread.update(counts[j][0].keys())
    size = sum(not basis or j in basis for j in counts)
    weight = {w: math.log(size / max(3, spread[w])) for w, n in everywhere.items() if n >= 3}
    profile = {}
    for j, (c, n) in counts.items():
        v = {w: math.sqrt(k / n) * weight[w] for w, k in c.items() if w in weight and (k > 1 or n < 20)}
        size = math.sqrt(sum(x * x for x in v.values())) or 1
        profile[j] = {w: x / size for w, x in sorted(v.items(), key=lambda a: (-a[1], a[0]))[:KEEP]}
    for j, v in (keep or {}).items():             # journals without titles this time
        if j not in profile:
            profile[j] = {w: x for w, x in v.items() if w in weight}
    used = sorted({w for v in profile.values() for w in v})
    at = {w: i for i, w in enumerate(used)}
    dump = lambda x: json.dumps(x, separators=(",", ":"))
    lines = ",\n".join(f'"{j}":' + dump([y for w, x in sorted(v.items(), key=lambda a: at[a[0]]) for y in (at[w], max(1, round(200 * x)))]) for j, v in sorted(profile.items()))
    (DATA / "words.json").write_text(f'{{"updated":"{TODAY}","words":{dump(" ".join(used))},\n"weights":{dump([round(weight[w], 1) for w in used])},\n"pubmed":{dump(sorted(int(j) for j in pubmed if j in profile))},\n"journals":{{\n{lines}\n}}}}\n')
    return len(profile), len(used)


def main():
    rows = json.loads((DATA / "journals.json").read_text())["journals"]
    titles, pubmed = collect(rows)
    if sum(len(t) >= ENOUGH for t in titles.values()) < 0.6 * len(titles):
        raise SystemExit("Too few titles were found, so the old file stays as it is.")
    # Journals that were not reached, or without an answer, keep their present profile.
    keep, known = earlier()
    keep = {r[0]: keep[r[0]] for r in rows if r[0] in keep and len(titles.get(r[0], ())) < 8}
    basis = {r[0] for r in rows if len(r) < 12}     # not the journals that were added later
    print("%d journals, %d words" % build(titles, pubmed | known & set(keep), keep, basis))


if __name__ == "__main__":
    main()
