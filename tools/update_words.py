#!/usr/bin/env python3
"""Rebuild data/words.json, the word profile of every journal in the table.

For each journal, about 100 recent titles are read, from Europe PMC where it
covers the journal and otherwise from Crossref. Words that a journal uses more
often than others do make up its profile. The website compares a manuscript with
these profiles inside the browser. A full run takes under an hour.

  python3 tools/update_words.py
"""
import datetime as dt, json, math, re, time, unicodedata, urllib.parse, urllib.request, threading
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
WANT, ENOUGH, KEEP = 90, 25, 80          # titles to aim for, titles that suffice, words per profile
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


def batches(rows, window, most, size=900):
    """Journals with a similar number of papers per month are asked for together."""
    by = {}
    for r in rows:
        by.setdefault(window[r[0]], []).append(r)
    for months, group in by.items():
        for i in range(0, len(group), most):
            yield months, group[i:i + most]


def collect(rows):
    titles, window = {r[0]: set() for r in rows}, {r[0]: 12 for r in rows}

    def pmc(job):
        months, group = job
        ids = {i: r[0] for r in group for i in r[2].split()}
        since = TODAY - dt.timedelta(days=int(months * 30.5) + 1)
        q = "(" + " OR ".join(f'ISSN:"{i}"' for i in ids) + f") AND SRC:MED AND FIRST_PDATE:[{since} TO {TODAY}]"
        d = get("https://www.ebi.ac.uk/europepmc/webservices/rest/search?" + urllib.parse.urlencode(
            {"query": q, "format": "json", "pageSize": 1000, "resultType": "lite"}), "pmc", .25)
        for x in ((d or {}).get("resultList") or {}).get("result", []):
            j = next((ids[i] for i in re.findall(r"\d{4}-\d{3}[\dX]", x.get("journalIssn") or "") if i in ids), None)
            if j and x.get("title"):
                titles[j].add(x["title"])
        return (d or {}).get("hitCount", 0)

    def crossref(job):
        months, group = job
        ids = {i: r[0] for r in group for i in r[2].split()}
        since = TODAY - dt.timedelta(days=int(months * 30.5) + 1)
        d = get("https://api.crossref.org/works?" + urllib.parse.urlencode(
            {"filter": ",".join("issn:" + i for i in ids) + f",type:journal-article,from-pub-date:{since}", "rows": 1000, "select": "title,ISSN"}), "crossref", 1.1)
        for x in ((d or {}).get("message") or {}).get("items", []):
            j = next((ids[i] for i in x.get("ISSN", []) if i in ids), None)
            if j and x.get("title"):
                titles[j].add(x["title"][0])

    pubmed = set()
    # Papers per month are not known in advance: start with a year and widen or narrow the window where needed.
    for ask, workers, most in ((pmc, 4, 12), (crossref, 1, 12)):
        for months in (1, 12, 48):
            todo = [r for r in rows if len(titles[r[0]]) < (WANT if months == 1 else ENOUGH if ask is crossref or months > 12 else WANT // 2)]
            if ask is crossref:
                todo = [r for r in todo if len(titles[r[0]]) < ENOUGH]
            for r in todo:
                window[r[0]] = months
            with ThreadPoolExecutor(workers) as pool:
                list(pool.map(ask, list(batches(todo, window, most))))
            print(ask.__name__, months, "months:", sum(len(t) >= ENOUGH for t in titles.values()), "journals have enough titles", flush=True)
        if ask is pmc:
            pubmed = {j for j, t in titles.items() if len(t) >= 15}
    return titles, pubmed


def build(titles, pubmed):
    """{journal: titles} -> word list with weights, per journal its most telling words, and which journals are in PubMed."""
    counts, spread = {}, Counter()
    for j, found in titles.items():
        use = sorted(t for t in found if len(t) > 25)[:150]
        if len(use) >= 8:
            counts[j] = (Counter(w for t in use for w in set(tokens(t))), len(use))
            spread.update(counts[j][0].keys())
    weight = {w: math.log(len(counts) / n) for w, n in spread.items() if n >= 3}
    profile = {}
    for j, (c, n) in counts.items():
        v = {w: math.sqrt(k / n) * weight[w] for w, k in c.items() if w in weight and (k > 1 or n < 20)}
        size = math.sqrt(sum(x * x for x in v.values())) or 1
        profile[j] = {w: x / size for w, x in sorted(v.items(), key=lambda a: (-a[1], a[0]))[:KEEP]}
    used = sorted({w for v in profile.values() for w in v})
    at = {w: i for i, w in enumerate(used)}
    dump = lambda x: json.dumps(x, separators=(",", ":"))
    lines = ",\n".join(f'"{j}":' + dump([y for w, x in sorted(v.items(), key=lambda a: at[a[0]]) for y in (at[w], max(1, round(200 * x)))]) for j, v in sorted(profile.items()))
    (DATA / "words.json").write_text(f'{{"updated":"{TODAY}","words":{dump(" ".join(used))},\n"weights":{dump([round(weight[w], 1) for w in used])},\n"pubmed":{dump(sorted(int(j) for j in pubmed if j in profile))},\n"journals":{{\n{lines}\n}}}}\n')
    return len(profile), len(used)


def main():
    rows = json.loads((DATA / "journals.json").read_text())["journals"]
    titles, pubmed = collect(rows)
    if sum(len(t) >= ENOUGH for t in titles.values()) < 0.6 * len(rows):
        raise SystemExit("Too few titles were found, so the old file stays as it is.")
    print("%d journals, %d words" % build(titles, pubmed))


if __name__ == "__main__":
    main()
