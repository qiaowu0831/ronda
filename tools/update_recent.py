#!/usr/bin/env python3
"""Refresh data/recent.json: the main topics of each journal's papers of the last 12 months.

The data are open (OpenAlex, CC0) and are read in the background; visitors never contact
OpenAlex. Every journal needs one question, and 1,000 questions a day are free, so a daily
job on GitHub works through the list: journals never checked first (higher impact first),
then those whose last check is more than four weeks old. Until a journal has been checked,
the page shows its topics of all years from data/journals.json and says so.

  python3 tools/update_recent.py [journals per run, default 900]
"""
import datetime as dt, json, sys
from concurrent.futures import ThreadPoolExecutor

import update_journals as oa

OUT = oa.DATA / "recent.json"
TOPICS, LEAST = 4, 8                  # topics per journal, papers a journal needs
AGAIN = 14, 28                        # days until the next check: journals in data/first.json, all others


def ask(k):
    """[topic id, ...], most papers first, or None without an answer. News and letters with few references are left out,
    unless that leaves too little, because OpenAlex does not have the references of every publisher."""
    for kind in ("type:article|review,referenced_works_count:>4", "type:!paratext"):
        d = oa.get("works", filter=f"primary_location.source.id:S{k},from_publication_date:{oa.TODAY - dt.timedelta(days=365)},to_publication_date:{oa.TODAY},{kind}",
                   group_by="primary_topic.id", **{"per-page": 200})
        if not d or "group_by" not in d:
            return k, None
        groups = [g for g in d["group_by"] if g["key"].rsplit("/", 1)[-1][1:].isdigit()]
        if sum(g["count"] for g in groups) >= LEAST:
            return k, [(int(g["key"].rsplit("/T", 1)[-1]), g["key_display_name"]) for g in sorted(groups, key=lambda g: -g["count"]) if g["count"] > 1][:TOPICS]
    return k, []


def main():
    limit = next((int(a) for a in sys.argv[1:] if a.isdigit()), 900)
    table, _ = oa.load()
    old = json.loads(OUT.read_text()) if OUT.exists() else {"topics": {}, "journals": {}}
    names, have = dict(old["topics"]), {int(k): v for k, v in old["journals"].items() if int(k) in table}
    early = oa.first()
    due = [str(oa.TODAY - dt.timedelta(days=n)) for n in AGAIN]
    todo = sorted((k for k in table if k not in have or have[k][0] < due[k not in early]), key=lambda k: (k not in early, have.get(k, [""])[0], -table[k][3]))[:limit]
    done = 0
    with ThreadPoolExecutor(4) as pool:
        for k, topics in pool.map(ask, todo):
            if topics is not None:
                have[k] = [str(oa.TODAY), [t for t, _ in topics]]
                names.update({str(t): n for t, n in topics})
                done += 1
    if done:
        used = {str(t) for _, l in have.values() for t in l}
        dump = lambda x: json.dumps(x, ensure_ascii=False, separators=(",", ":"))
        lines = ",\n".join(f'"{k}":{dump(have[k])}' for k in sorted(have))
        OUT.write_text(f'{{"updated":"{oa.TODAY}","topics":{dump({k: names[k] for k in sorted(used, key=int)})},\n"journals":{{\n{lines}\n}}}}\n')
    print(f"{done} of {len(todo)} journals checked, {len(have)} of {len(table)} known" + (" (daily allowance reached)" if oa.stop else ""))


if __name__ == "__main__":
    main()
