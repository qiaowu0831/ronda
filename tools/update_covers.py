#!/usr/bin/env python3
"""Refresh data/covers.json, the list behind the journal cards on the start page.

The covers are not copied. The website loads each picture from its publisher, and
this list only says which issues to ask for, newest first. Volume and issue
numbers come from Crossref. Three journals need another way:
- The Lancet and Cell ("feed"): their news feed names the current issue, and its
  number leads to a small picture of the cover at ScienceDirect. A sharper one can be
  put in by hand as the first address under "fixed": open the current issue on the
  journal's website and copy the address of the cover. It stays until the next issue.
- The BMJ ("calendar"): no open database knows its issues, so they are calculated.

A new cover never takes the place of the old one before there is a picture. The covers
before it stay on the list, and the website shows the first one that can be loaded.

  python3 tools/update_covers.py
"""
import datetime as dt, json, re, threading, time, urllib.error, urllib.parse, urllib.request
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


def state(url, least=4000):
    """"yes" if there is a cover, "no" if there is none, "unknown" if the publisher is busy or refuses to answer."""
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Ronda journal finder"}), timeout=30) as r:
            real = r.headers.get("content-type", "").startswith("image/") and len(r.read(least)) == least      # some send a one-pixel picture instead
            return "yes" if real else "no"
    except urllib.error.HTTPError as e:
        return "no" if e.code in (404, 410) else "unknown"
    except Exception:
        return "unknown"


def from_feed(c):
    """The cover of the issue that the journal's news feed names. Nothing changes if it is already shown or has no picture yet."""
    try:
        with urllib.request.urlopen(urllib.request.Request(c["feed"], headers={"User-Agent": "Ronda journal finder"}), timeout=40) as r:
            text = r.read().decode("utf-8", "replace")
    except Exception as e:
        return print(c["label"], "feed not read:", e, flush=True)
    found = [re.search(rf"<prism:{tag}>\s*([^<]+?)\s*<", text) for tag in ("issueIdentifier", "volume", "number")]
    if not all(found):
        return print(c["label"], "feed without an issue number", flush=True)
    number, volume, issue = re.sub(r"\W", "", found[0][1]), found[1][1], found[2][1]
    url = f"https://ars.els-cdn.com/content/image/1-s2.0-{number}-cov200h.gif"
    if number not in c["fixed"][0] and state(url, 1000) == "yes":
        c["older"] = [{"url": old, "issue": c["issue"]} for old in c["fixed"]]          # shown if the new one cannot be loaded
        c["fixed"], c["issue"] = [url], f"volume {volume}, issue {issue}"
    print(c["label"], c["issue"], flush=True)


def by_calendar(c):
    """The BMJ has appeared every two weeks since January 2025: 25 issues a year from the second Saturday of January on, and a new
    volume every quarter. Programs may not look at its covers, so the visitor's browser finds out whether the newest one is there."""
    found, day = [], dt.date(2025, 1, 11)
    number = 8454
    while day <= TODAY:
        found.insert(0, [388 + 4 * (day.year - 2025) + (day.month - 1) // 3, number])
        number += 1
        day += dt.timedelta(days=14)
        if (number - 8454) % 25 == 0:
            first = dt.date(2025 + (number - 8454) // 25, 1, 1)
            day = first + dt.timedelta(days=(5 - first.weekday()) % 7 + 7)
    c["issues"] = found[:3] + [c["calendar"]] * (c["calendar"] not in found[:3])       # the last one is known to exist
    print(c["label"], c["issues"], flush=True)


def refresh(c):
    """Newest issues first. One or two older ones stay on the list, in case the newest cover cannot be loaded."""
    if "feed" in c:
        return from_feed(c)
    if "calendar" in c:
        return by_calendar(c)
    with crossref:
        issues = newest(c["issn"])
        time.sleep(1)
    found, old = [], c.get("issues", [])
    for i in issues[:6]:
        s = state(address(c, *i)[-1])
        if s == "yes":      # newer issues that gave no clear answer are left out: a cover that hangs keeps its card blank
            before = [j for j in old if tuple(j) < i][:2]
            if not before:
                before = [list(j) for j in issues if j < i and state(address(c, *j)[-1]) == "yes"][:1]
            found = [list(i)] + before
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
