#!/usr/bin/env python3
"""Refresh data/covers.json, the list behind the journal cards on the start page.

The covers are not copied. The website loads each picture from its publisher, and
this list only says which issues to ask for, newest first. Volume and issue
numbers come from Crossref. Entries with "fixed" addresses (Cell, The Lancet, The
BMJ) have no predictable address: open the journal's current issue, copy the
address of the cover picture and put it in data/covers.json by hand.

  python3 tools/update_covers.py
"""
import datetime as dt, json, threading, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

FILE = Path(__file__).resolve().parent.parent / "data" / "covers.json"
TODAY = dt.date.today()
crossref = threading.Lock()              # Crossref allows one request at a time


def newest(issn):
    """[(volume, issue)] of the last weeks, newest first."""
    url = "https://api.crossref.org/works?" + urllib.parse.urlencode({
        "filter": f"issn:{issn},from-pub-date:{TODAY - dt.timedelta(days=75)}", "rows": 300, "select": "volume,issue", "sort": "published", "order": "desc"})
    for k in range(4):
        try:
            with urllib.request.urlopen(url, timeout=40) as r:
                items = json.load(r)["message"]["items"]
            return sorted({(int(x["volume"]), int(x["issue"])) for x in items if x.get("volume", "").isdigit() and x.get("issue", "").isdigit()}, reverse=True)
        except Exception:
            time.sleep(2 * (k + 1))
    return []


def address(c, volume, issue):
    v0, y0, per = c.get("year", [volume, 0, 1])       # volume v0 belongs to year y0, `per` volumes a year
    return [a.replace("{v}", str(volume)).replace("{n}", str(issue)).replace("{y}", str(y0 + (volume - v0) // per)) for a in c["address"]]


def state(url):
    """"yes" if there is a cover, "no" if there is none, "unknown" if the publisher is busy or refuses to answer."""
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Ronda journal finder"}), timeout=30) as r:
            real = r.headers.get("content-type", "").startswith("image/") and len(r.read(4000)) == 4000      # some send a one-pixel picture instead
            return "yes" if real else "no"
    except urllib.error.HTTPError as e:
        return "no" if e.code in (404, 410) else "unknown"
    except Exception:
        return "unknown"


def refresh(c):
    """Newest issues first. Up to two older ones stay on the list, for days when a publisher's picture server is busy."""
    if "fixed" in c:
        return
    with crossref:
        issues = newest(c["issn"])
        time.sleep(1)
    found, old = [], c.get("issues", [])
    for i in issues[:6]:
        s = state(address(c, *i)[-1])
        if s == "yes":      # newer issues that gave no clear answer are left out: a cover that hangs keeps its card blank
            found = [list(i)] + [j for j in old if tuple(j) < i][:2]
            break
        if s == "unknown":
            found.append(list(i))
    else:
        found = found[:2] + [j for j in old if j not in found[:2]][:3]
    c["issues"] = [i for k, i in enumerate(found) if i not in found[:k]] or old
    print(c["label"], c["issues"], flush=True)


def main():
    data = json.loads(FILE.read_text())
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(refresh, data["covers"]))
    rows = ",\n".join(json.dumps(c, ensure_ascii=False) for c in data["covers"])
    FILE.write_text(f'{{"updated": "{TODAY}", "covers": [\n{rows}\n]}}\n')


if __name__ == "__main__":
    main()
