#!/usr/bin/env python3
"""Refresh data/journals.json, the journal table that ships with the website.

Visitors never contact OpenAlex. Once a week this script reads its open data
(CC0) and stores, for every journal: name, ISSN, impact, publisher, website,
publication fee, DOAJ membership and its four main topics.

Impact is Ronda's own estimate, not the Journal Impact Factor, but follows the same formula:
the citations of one year to everything the journal published in the two years before,
divided by its articles and reviews of these two years. The citations come from OpenAlex's
ready-made two-year average (citations per item of any kind), times the number of items.
Articles and reviews are the ones with a list of references, so that meeting abstracts and
book reviews are not counted (see impact() for the exceptions). SCALE brings the result to the size of the official figures:
OpenAlex also counts citations in books, theses and working papers, which are common in the
social sciences. A new value is computed once a year from June on, when the citations of the
last year are complete and the official figures also change. 100 journals fit in one question.

  python3 tools/update_journals.py [--grow]

The list of journals stays the same. With --grow, journals of all fields are added,
if they are on OpenAlex's list of established journals and cited often enough
(RATING, OTHER) or long established (KNOWN). Run tools/update_words.py afterwards.

If the daily allowance runs out, the old values stay and the next run goes on (about 105 questions
a week, 730 once in June; 1,000 a day are free). Set OPENALEX_KEY to use a free key with a higher allowance.
"""
import datetime as dt, json, math, os, re, sys, time, urllib.error, urllib.parse, urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
# Scale per field. Set on 31 December 2026 with the figures that 523 journals state on their own pages (340 of Springer Nature,
# 133 of MDPI, 50 others, mostly of Cambridge); no journal's figure is stored or shown.
SCALE = {"Agricultural and Biological Sciences": 0.72, "Arts and Humanities": 0.52, "Biochemistry, Genetics and Molecular Biology": 0.76,
         "Business, Management and Accounting": 0.51, "Chemical Engineering": 0.76, "Chemistry": 0.81,
         "Computer Science": 0.52, "Decision Sciences": 0.61, "Dentistry": 0.65,
         "Earth and Planetary Sciences": 0.80, "Economics, Econometrics and Finance": 0.50, "Energy": 0.74,
         "Engineering": 0.73, "Environmental Science": 0.72, "Health Professions": 0.66,
         "Immunology and Microbiology": 0.79, "Materials Science": 0.81, "Mathematics": 0.67,
         "Medicine": 0.68, "Neuroscience": 0.73, "Pharmacology, Toxicology and Pharmaceutics": 0.78,
         "Physics and Astronomy": 0.79, "Psychology": 0.59, "Social Sciences": 0.51}
GENERAL = 0.69
# In these fields, journals of two publishers are cited a lot by sources that do not count for the official figures.
SOFT = {"Social Sciences", "Psychology", "Economics, Econometrics and Finance", "Business, Management and Accounting", "Arts and Humanities",
        "Decision Sciences", "Computer Science"}
# In these fields, meeting abstracts and short letters are common. They are not counted as articles.
LIFE = {"Medicine", "Neuroscience", "Biochemistry, Genetics and Molecular Biology", "Immunology and Microbiology", "Nursing", "Dentistry", "Health Professions",
        "Veterinary", "Pharmacology, Toxicology and Pharmaceutics", "Psychology", "Agricultural and Biological Sciences"}
# Consistency adjustment, set on 31 December 2026 with 536 journals. A group is adjusted only if this also helped journals that were
# left out when it was set. It is never set for a single journal, because that would copy the published figure.
CONSISTENT = {"IOP Publishing": 1.08, "De Gruyter": 0.87}
HIGH, HIGH_POWER, HIGH_MOST = 8, 0.2, 1.25      # values above 8 were too low, the more so the higher they are
LOWER = {"Multidisciplinary Digital Publishing Institute": 0.74, "Frontiers Media": 0.74}
SHARE = 0.6                       # at most this share of a year's citations goes to the two years before
REFERENCES = {59628311: 39}       # Behavioral and Brain Sciences: only main articles, not the many short commentaries on each of them
LATE = 0.2, 0.5                   # handicap of journals that are added: in the priority list, all others
TOPICS = 4                        # topics per journal
# With --grow, a journal is added if it publishes at least 20 papers a year and OpenAlex counts this many citations per paper
# of the last two years (its ready-made rating). The fields that Ronda wants to cover broadly have a low limit.
RATING = {"Psychology": 1.5, "Neuroscience": 1.5, "Decision Sciences": 1.5, "Arts and Humanities": 1.5, "Social Sciences": 2,
          "Economics, Econometrics and Finance": 2, "Environmental Science": 2, "Health Professions": 2, "Nursing": 2,
          "Computer Science": 4, "Business, Management and Accounting": 4, "Mathematics": 4}
OTHER = 6                         # all other fields
# Long-established journals are added whatever their rating, which is too low if a journal also publishes meeting abstracts
# or reviews of books (Annals of Oncology, Journal of Vision). The number is the h-index: in the fields above, in all others.
KNOWN = (100, 200)
LEAST = 25                        # and no journal with a lower h-index: the ratings of small, young journals are often far too high
ALSO = {4220651559}               # added by hand: Collective Intelligence
SIZES = (">4999", "2500-4999", "1000-2499", "500-999", "300-499", "150-299", "60-149", "<60")   # OpenAlex shows at most 10,000 journals per question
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
# engine.js knows these journals by name, so their names stay as they are, even if OpenAlex writes them differently one day.
KEEP_NAME = {"Scientific Reports", "PLoS ONE", "Nature Communications", "Science Advances", "Advanced Science", "Proceedings of the National Academy of Sciences", "Nature", "Science",
             "PNAS Nexus", "National Science Review", "The Innovation", "Heliyon", "iScience", "PeerJ", "Royal Society Open Science", "Humanities and Social Sciences Communications",
             "Research", "Science Bulletin", "Journal of Advanced Research", "Annals of the New York Academy of Sciences",
             "Philosophical Transactions of the Royal Society B: Biological Sciences", "Proceedings of the Royal Society B: Biological Sciences"}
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


def scale(s):
    """Weighted by the fields of the journal's topics."""
    n = fields(s)
    lower = LOWER.get(s.get("host_organization_name"), 1)
    return math.exp(sum(c * math.log(SCALE.get(f, GENERAL) * (lower if f in SOFT else 1)) for f, c in n.items()) / sum(n.values())) if n else GENERAL


def consistent(s, v):
    """The consistency adjustment, for groups of journals that were on average more than 5% away from their published figures."""
    v *= CONSISTENT.get(s.get("host_organization_name"), 1)
    return v * min(HIGH_MOST, (v / HIGH) ** HIGH_POWER) if v > HIGH else v


def impact(s, n, year, saved=None):
    """Citations of this year to the two years before, per article or review. n: papers of these two years with references, with
    at least 10, without references, and how many of the latter are cited. OpenAlex does not have the reference lists of some
    publishers. If most papers without references are cited, they are articles, not comments or news."""
    some, many, none, cited_none, cited_some, long = n
    life = main_field(s) in LIFE
    articles = (many if life else some) + (none * min(1, max(0, (cited_none / none - 0.2) / 0.4)) if none else 0)
    by = {y["year"]: y for y in s.get("counts_by_year") or []}
    rate, items, cited = saved or (ready(s), sum(by.get(y, {}).get("works_count", 0) for y in (year - 2, year - 1)), by.get(year, {}).get("cited_by_count", 0))
    if not life and items > 2 * articles:         # no meeting abstracts here, but public review comments or proceedings
        items = some + none
    # More citations than believable: the average then rests on fewer items than are listed (eLife, with its review letters).
    if items > articles >= 10 and rate * items <= SHARE * cited:
        rate *= items / articles
    v = consistent(s, scale(s) * rate)
    return round(v, 1 if v >= 1 else 2)


def active(s):
    """Published something this year or last. Series of working papers take no submissions."""
    return s["type"] == "journal" and not re.search(r"\b(working|discussion|issues) papers?\b", s["display_name"], re.I) and any(y["year"] >= TODAY.year - 1 and y["works_count"] > 0 for y in s.get("counts_by_year") or [])


def ready(s):
    return (s.get("summary_stats") or {}).get("2yr_mean_citedness") or 0


def papers(s):
    """Papers per year, from last year and the part of this year that has passed."""
    return round(sum(y["works_count"] for y in s.get("counts_by_year") or [] if y["year"] >= TODAY.year - 1) / (1 + TODAY.timetuple().tm_yday / 365))


def fields(s):
    n = Counter()
    for t in s.get("topics") or []:
        n[(t.get("field") or {}).get("display_name")] += t["count"]
    return n


def main_field(s):
    n = fields(s)
    return n.most_common(1)[0][0] if n else ""


def h_index(s):
    return (s.get("summary_stats") or {}).get("h_index") or 0


def wanted(s):
    """Small journals (10 to 19 papers a year) are added if they are cited at least twice per paper."""
    if not s.get("issn") or not active(s) or h_index(s) < LEAST:
        return False
    field, n = main_field(s), papers(s)
    return ready(s) >= RATING.get(field, OTHER) and n >= (10 if ready(s) >= 2 else 20) or n >= 20 and h_index(s) >= KNOWN[field not in RATING]


def established():
    """All journals on OpenAlex's list of established journals (about 37,000, 190 questions)."""
    for size in SIZES:
        for page in range(1, 51):
            d = get("sources", filter=f"type:journal,is_core:true,works_count:{size}", select=FIELDS, page=page, **{"per-page": 200})
            yield from (d or {}).get("results", [])
            if not d or len(d["results"]) < 200:
                break


def first():
    """The priority journals (data/first.json): aging and gerontology, population and public health, epidemiology, demography,
    epigenetics, molecular biology, exposome, health policy and economics, medical sociology, child development, and general journals. All updates take them first, so that only the
    others have to wait if a free limit or the time runs out."""
    path = DATA / "first.json"
    return set(json.loads(path.read_text())) if path.exists() else set()


def load(path=DATA / "journals.json"):
    """{id: row}, {topic id: name}"""
    if not path.exists():
        return {}, {}
    d = json.loads(path.read_text())
    return {r[0]: r for r in d["journals"]}, d["topics"]


def row(s, old, names):
    """One line of the table. The impact estimate of this year is kept. Journals that are added later carry a handicap in the last
    column, which engine.js takes off their points: tests showed that otherwise results for the priority fields got a little worse."""
    topics = []
    for t in sorted(s.get("topics") or [], key=lambda t: -t["count"])[:TOPICS]:
        k = t["id"].rsplit("/T", 1)[-1]
        names[k] = t["display_name"]
        topics.append(int(k))
    home = s.get("homepage_url") or ""
    value, year = (old[3], old[4]) if old and old[4] else (round(scale(s) * ready(s), 1), "")
    number = int(s["id"].rsplit("/S", 1)[-1])
    return [number, old[1] if old and old[1] in KEEP_NAME else NAMES.get(number) or re.sub(r"\s+", " ", s["display_name"]).strip(), " ".join(s.get("issn") or []), value, year,
            s.get("host_organization_name") or "", home if re.match(r"https?://", home) else "", s.get("apc_usd") or 0, int(bool(s.get("is_in_doaj"))), topics, papers(s),
            *(old[11:] if old else [LATE[number not in first()]])]


def save(rows, names):
    used = {str(t) for r in rows.values() for t in r[9]}
    dump = lambda x: json.dumps(x, ensure_ascii=False, separators=(",", ":"))
    topics = dump({k: names[k] for k in sorted(used, key=int) if k in names})
    lines = ",\n".join(dump(rows[k]) for k in sorted(rows))
    (DATA / "journals.json").write_text(f'{{"updated":"{TODAY.isoformat()}","topics":{topics},\n"journals":[\n{lines}\n]}}\n')


def main():
    table, names = load()
    before, info, had = len(table), {}, set(table)
    if "--grow" in sys.argv:
        for s in established():
            k = int(s["id"].rsplit("/S", 1)[-1])
            if k in table and active(s) or k not in table and (wanted(s) or k in ALSO):
                info[k] = s
                table[k] = row(s, table.get(k), names)
        # OpenAlex lists a few journals twice, the second time without a publisher.
        same = Counter(re.sub(r"\W", "", r[1].lower()) for r in table.values())
        for k in [k for k, r in table.items() if not r[5] and k not in had and same[re.sub(r"\W", "", r[1].lower())] > 1]:
            del table[k], info[k]
    early = first()
    rest = sorted((k for k in table if k not in info), key=lambda k: k not in early)   # without --grow, this is the whole table
    for i in range(0, len(rest), 100):
        d = get("sources", filter="openalex:" + "|".join(f"S{k}" for k in rest[i:i + 100]), select=FIELDS, **{"per-page": 100})
        for s in (d or {}).get("results", []):
            k = int(s["id"].rsplit("/S", 1)[-1])
            info[k] = s
            if active(s):
                table[k] = row(s, table.get(k), names)
            else:
                table.pop(k, None)                    # no longer publishing

    year = TODAY.year - (1 if TODAY.month >= 6 else 2)
    # Optional: OpenAlex's average, items and citations as they were at the end of that year's window (made by hand for 2025).
    kept = DATA / f"impact_{year}.json"
    kept = json.loads(kept.read_text()) if kept.exists() else {}
    # The numbers of papers are saved, so that the formula can be changed without asking again.
    path = DATA / "articles.json"
    counts = json.loads(path.read_text()) if path.exists() else {}
    counts = {k: n for k, n in counts["journals"].items() if len(n) == 6} if counts.get("year") == year else {}
    need = sorted((k for k in {*table, *map(int, kept)} if str(k) not in counts), key=lambda k: k not in early)
    plain = [k for k in need if k not in REFERENCES]

    def articles(pack):
        least = REFERENCES.get(pack[0])
        found = []
        for part in ([f"referenced_works_count:>{least}"] if least else ["referenced_works_count:>0", "referenced_works_count:>9", "referenced_works_count:0", "referenced_works_count:0,cited_by_count:>1",
                     "referenced_works_count:>0,cited_by_count:>1", "referenced_works_count:>24"]):
            d = get("works", filter="primary_location.source.id:" + "|".join(f"S{k}" for k in pack) + f",publication_year:{year - 2}|{year - 1},type:article|review,{part}",
                    group_by="primary_location.source.id", **{"per-page": 200})
            if not d:
                return {}
            found.append({int(g["key"].rsplit("/S", 1)[-1]): g["count"] for g in d["group_by"]})
        return {str(k): [f.get(k, 0) for f in found] if len(found) > 1 else [found[0].get(k, 0)] * 2 + [0, 0, 0] + [found[0].get(k, 0)] for k in pack}

    new = set()
    with ThreadPoolExecutor(4) as pool:
        for n in pool.map(articles, [[k] for k in need if k in REFERENCES] + [plain[i:i + 100] for i in range(0, len(plain), 100)]):
            counts.update(n)
            new.update(n)
    path.write_text(json.dumps({"year": year, "journals": counts}, separators=(",", ":")) + "\n")
    done = 0
    for k in table:
        if k in info and str(k) in counts and (table[k][4] != str(year) or str(k) in new):
            table[k][3], table[k][4] = impact(info[k], counts[str(k)], year, kept.get(str(k))), str(year)
            done += 1
    if info:
        save(table, names)
    print(f"{len(table)} journals ({len(table) - before:+d}), {len(info)} refreshed, {done} impact values computed"
          + (" (daily allowance reached)" if stop else ""))


if __name__ == "__main__":
    main()
