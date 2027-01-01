#!/usr/bin/env python3
"""Rebuild data/topics.json, the table that tells topic words from filler words.

About 130,000 abstracts from days spread over the last ten years are read from
Europe PMC. A word weighs more the rarer it is in abstracts, and the more often
authors who use it also put it in the title: "puberty" stands in the title of
every fourth paper that mentions it, "quantified" in almost none. Ronda uses these
weights to choose its search words and to rank the papers that were found.

The use of words changes slowly, so GitHub runs this once a year. It takes about
ten minutes. Words missing from the table count as rare. If the new table is very
different from the present one, something went wrong, and the present one stays.

  python3 tools/update_topics.py
"""
import datetime as dt, gzip, json, math, random, re, time, unicodedata, urllib.parse, urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data" / "topics.json"
DAYS, LEAST = 130, 8          # days to read (up to 1,000 abstracts each), abstracts a word must occur in
SKIP = ("the and for with from that this these those are was were been have has had not but can may will would could should into onto over under between among within "
        "without across about their there where when which who whom whose what how why also such than then them they our your its his her she him more most many much some any "
        "all both each other another using use used based via during after before while because through per one two three four five six seven eight nine ten did does done being "
        "only very here however thus therefore whereas although though nor yet")
skip = set(SKIP.split())


def words(text):
    """The same steps as topicWords() in engine.js."""
    s = "".join(c for c in unicodedata.normalize("NFD", re.sub("<[^>]+>", " ", text or "")) if not "\u0300" <= c <= "\u036f").lower().replace("ageing", "aging")
    return {re.sub(r"([^sui])s$", r"\1", re.sub("ies$", "y", w)) for w in re.split("[^a-z0-9]+", s) if len(w) > 2 and w not in skip and re.search("[a-z]{2}", w)}


def read(day):
    query = {"query": f"SRC:MED AND HAS_ABSTRACT:Y AND FIRST_PDATE:{day}", "format": "json", "pageSize": 1000, "resultType": "core"}
    ask = urllib.request.Request("https://www.ebi.ac.uk/europepmc/webservices/rest/search?" + urllib.parse.urlencode(query), headers={"Accept-Encoding": "gzip"})
    for k in range(3):
        try:
            with urllib.request.urlopen(ask, timeout=90) as r:
                body = r.read()
                body = gzip.decompress(body) if r.headers.get("Content-Encoding") == "gzip" else body
            return [(x.get("title"), x.get("abstractText")) for x in json.loads(body)["resultList"]["result"]]
        except Exception:
            time.sleep(3 * (k + 1))
    return []


def count(papers):
    n, texts, titles = 0, Counter(), Counter()
    for title, abstract in papers:
        if abstract:
            n, t = n + 1, words(title)
            titles.update(t)
            texts.update(t | words(abstract))
    return n, texts, titles


def build(counted):
    total, texts, titles = 0, Counter(), Counter()
    for n, a, t in counted:
        total += n
        texts.update(a)
        titles.update(t)
    usual = sum(titles.values()) / sum(texts.values())       # share of abstract words that are in the title too
    weight = lambda a, t: round(math.log((total + 1) / (a + 1)) * min(1, (t + 30 * usual) / (a + 30) / 0.3) ** 0.4, 1)
    table = {w: weight(a, titles[w]) for w, a in sorted(texts.items(), key=lambda x: (-x[1], x[0])) if a >= LEAST}
    return {"updated": str(dt.date.today()), "abstracts": total, "skip": SKIP, "other": weight(2, 2 * usual), "words": " ".join(table), "weights": list(table.values())}


def some_days():
    """Also used by update_related.py."""
    end, days = dt.date.today() - dt.timedelta(days=9), set()
    while len(days) < DAYS:
        day = end - dt.timedelta(days=int(3630 * (1 - random.random() ** 0.7)))      # recent years a little more often
        if day.weekday() < 5:
            days.add(day)
    return sorted(days)


def differs(new):
    """How the weights of the 5,000 most frequent words of the present table have changed: share of words lost, mean difference."""
    if not OUT.exists():
        return 0, 0
    old, now = json.loads(OUT.read_text()), dict(zip(new["words"].split(" "), new["weights"]))
    pairs = [(x, now.get(w)) for w, x in list(zip(old["words"].split(" "), old["weights"]))[:5000]]
    both = [abs(x - y) for x, y in pairs if y is not None]
    return 1 - len(both) / len(pairs), sum(both) / max(1, len(both))


def main():
    with ThreadPoolExecutor(4) as pool:
        table = build(pool.map(lambda d: count(read(d)), some_days()))
    if table["abstracts"] < 600 * DAYS:
        raise SystemExit("Too few abstracts were found, so the old file stays as it is.")
    lost, change = differs(table)
    print(f"{lost:.1%} of the frequent words lost, weights changed by {change:.2f} on average")
    if lost > 0.05 or change > 0.4:
        raise SystemExit("The new table is too different, so the old file stays as it is.")
    OUT.write_text(json.dumps(table, separators=(",", ":")) + "\n")
    print(f'{table["abstracts"]:,} abstracts, {len(table["weights"]):,} words')


if __name__ == "__main__":
    main()
