#!/usr/bin/env python3
"""Refresh data/journals.json, the journal table that ships with the website.

Visitors never contact OpenAlex. Once a week this script reads its open data
(CC0) and stores, for every journal: name, ISSN, impact, publisher, website,
publication fee, DOAJ membership and its four main topics.

Impact: OpenAlex offers a ready-made two-year citation average, but it is far
too low for journals that also publish meeting abstracts (Gut, Neurology). For
the journals that matter most here, the script therefore counts only articles
and reviews with at least 10 references from the last two complete years, caps
the top 2.5% most cited papers, and combines the result with the ready-made
figure when that one is plausible. The two scale factors bring the result close
to the size of a Journal Impact Factor.

  python3 tools/update_journals.py [impact checks per run, default 600] [--grow]

The list of journals stays the same. With --grow, the most read journals of all
fields are added, up to about 10,000 in total.

If the daily allowance runs out, the old values stay and the next run goes on.
Set OPENALEX_KEY to use a free key with a higher allowance.
"""
import datetime as dt, json, math, os, re, sys, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
SCALE_ARTICLES, SCALE_READY, CAP = 0.45, 0.76, 0.975
MOST, TOPICS = 10000, 4           # journals to add at most with --grow, topics per journal
# Journals that OpenAlex lists under a former name or in another script
NAMES = {4210192535: "JAMA Pediatrics",
         78750095: "Biopsychosocial Science and Medicine",
         115510430: "Alcohol, Clinical & Experimental Research",
         153257185: "BMC Primary Care",
         155422402: "Clinical and Experimental Pediatrics",
         189543122: "Investigative and Clinical Urology",
         4210232398: "Journal of Neurologic Physical Therapy",
         4306557092: "Journal of Geriatric Cardiology",
         4306496843: "Korean Journal of Community Nutrition",
         118634233: "Zoological Research"}
FIELDS = "id,display_name,issn,summary_stats,counts_by_year,topics,is_in_doaj,apc_usd,homepage_url,host_organization_name,type"
TODAY = dt.date.today()
KEY = os.environ.get("OPENALEX_KEY", "").strip()
stop = False


def get(path, **params):
    global stop
    if stop:
        return None
    if KEY:
        params["api_key"] = KEY
    url = "https://api.openalex.org/" + path + "?" + urllib.parse.urlencode(params)
    for k in range(3):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 429 and "per second" not in e.read().decode("utf-8", "replace").lower():
                stop = True
                return None
        except Exception:
            pass
        time.sleep(1.5 * (k + 1))
    return None


def estimate(groups, ready):
    v = sorted((int(g["key"]), g["count"]) for g in groups)
    n = sum(c for _, c in v)
    if n < 20:
        return SCALE_READY * ready
    run, cap = 0, v[-1][0]
    for cites, c in v:
        run += c
        if run >= CAP * n:
            cap = cites
            break
    a = SCALE_ARTICLES * sum(min(k, cap) * c for k, c in v) / n
    b = SCALE_READY * ready
    return math.sqrt(a * b) if b > 0.6 * a else a


def active(s):
    """Published something this year or last. Series of working papers take no submissions."""
    return s["type"] == "journal" and not re.search(r"\b(working|discussion|issues) papers?\b", s["display_name"], re.I) and any(y["year"] >= TODAY.year - 1 and y["works_count"] > 0 for y in s.get("counts_by_year") or [])


def ready(s):
    return (s.get("summary_stats") or {}).get("2yr_mean_citedness") or 0


def load(path=DATA / "journals.json"):
    """{id: row}, {topic id: name}"""
    if not path.exists():
        return {}, {}
    d = json.loads(path.read_text())
    return {r[0]: r for r in d["journals"]}, d["topics"]


def row(s, old, names):
    """One line of the table. A detailed impact estimate from an earlier run is kept."""
    topics = []
    for t in sorted(s.get("topics") or [], key=lambda t: -t["count"])[:TOPICS]:
        k = t["id"].rsplit("/T", 1)[-1]
        names[k] = t["display_name"]
        topics.append(int(k))
    home = s.get("homepage_url") or ""
    impact, checked = (old[3], old[4]) if old and old[4] else (round(SCALE_READY * ready(s), 1), "")
    number = int(s["id"].rsplit("/S", 1)[-1])
    return [number, NAMES.get(number) or re.sub(r"\s+", " ", s["display_name"]).strip(), " ".join(s.get("issn") or []), impact, checked,
            s.get("host_organization_name") or "", home if re.match(r"https?://", home) else "", s.get("apc_usd") or 0, int(bool(s.get("is_in_doaj"))), topics]


def save(rows, names):
    used = {str(t) for r in rows.values() for t in r[9]}
    dump = lambda x: json.dumps(x, ensure_ascii=False, separators=(",", ":"))
    topics = dump({k: names[k] for k in sorted(used, key=int) if k in names})
    lines = ",\n".join(dump(rows[k]) for k in sorted(rows))
    (DATA / "journals.json").write_text(f'{{"updated":"{TODAY.isoformat()}","topics":{topics},\n"journals":[\n{lines}\n]}}\n')


def main():
    limit = next((int(a) for a in sys.argv[1:] if a.isdigit()), 600)
    table, names = load()
    before, found, cursor = len(table), [], "*" if "--grow" in sys.argv else None
    while cursor:                                     # about 200 pages of 200 journals
        d = get("sources", filter="type:journal,is_core:true", select=FIELDS, cursor=cursor, **{"per-page": 200})
        if not d or not d.get("results"):
            break
        found += [s for s in d["results"] if active(s) and s.get("issn")]
        cursor = (d.get("meta") or {}).get("next_cursor")
    recent = lambda s: sum(y["works_count"] for y in s["counts_by_year"] if y["year"] >= TODAY.year - 2)
    found.sort(key=lambda s: -ready(s) * math.sqrt(recent(s)))      # most read first, without favouring sheer size
    info = {}
    for s in found[:MOST]:
        k = int(s["id"].rsplit("/S", 1)[-1])
        info[k] = s
        table[k] = row(s, table.get(k), names)
    rest = [k for k in table if k not in info]        # without --grow, this is the whole table
    for i in range(0, len(rest), 50):
        d = get("sources", filter="openalex:" + "|".join(f"S{k}" for k in rest[i:i + 50]), select=FIELDS, **{"per-page": 50})
        for s in (d or {}).get("results", []):
            k = int(s["id"].rsplit("/S", 1)[-1])
            info[k] = s
            if active(s):
                table[k] = row(s, table.get(k), names)
            else:
                table.pop(k, None)                    # no longer publishing

    # Detailed impact: journals never checked first, then the oldest checks, larger impact first.
    todo = sorted((k for k in info if k in table), key=lambda k: (table[k][4], -table[k][3]))[:limit]
    years = f"{TODAY.year - 2}|{TODAY.year - 1}"

    def one(k):
        d = get("works", filter=f"primary_location.source.id:S{k},publication_year:{years},type:article|review,referenced_works_count:>9",
                group_by="cited_by_count", **{"per-page": 200})
        return k, (estimate(d["group_by"], ready(info[k])) if d and d.get("group_by") else None)

    done = 0
    with ThreadPoolExecutor(4) as pool:
        for k, v in pool.map(one, todo):
            if v is not None:
                table[k][3], table[k][4] = round(v, 1 if v >= 1 else 2), TODAY.isoformat()
                done += 1
    if info:
        save(table, names)
    print(f"{len(table)} journals ({len(table) - before:+d}), {len(info)} refreshed, {done} impact values checked"
          + (" (daily allowance reached)" if stop else ""))


if __name__ == "__main__":
    main()
