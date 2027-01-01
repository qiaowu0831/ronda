#!/usr/bin/env python3
"""Collect open calls for papers (special issues, research topics, collections).

Writes data/calls.json. Uses only the Python standard library.
  python3 tools/update_calls.py                 all publishers
  python3 tools/update_calls.py frontiers mdpi  only these
  python3 tools/update_calls.py --missing       only those not read completely today
  python3 tools/update_calls.py --check         reads nothing, reports what needs attention
Which journals are read is set in data/sources.json.
Entries added by hand live in data/manual_calls.json.

A call leaves the list when its deadline passes, when its journal no longer lists it,
or when nobody has confirmed it for too long (KEEP_DAYS, the same rule as in engine.js).
"""
import datetime as dt, gzip, html, json, re, sys, threading, time, unicodedata, urllib.error, urllib.parse, urllib.request, zlib
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
TODAY = dt.date.today()
UA = "ronda-calls/1.0 (daily check of open calls for papers)"
WORKERS = 4
RECHECK_DAYS = 28          # reread a known call's own page after 28 to 55 days, so that not all are due at once
KEEP_DAYS = (30, 60)       # days a call stays without being confirmed again: without and with a deadline
FULL = "--missing" not in sys.argv      # read long lists to the end; scheduled runs do that for a part of them each day
GIVE_UP = 12               # stop asking a site after this many failures in a row
STOP = set("""the and for with from that this these those are was were been being have has had not but can may will
would could should into onto over under between among within without across about their there where when which who whom
whose what how why also such than then them they our your its it's his her more most many much some any all both each
other another new novel recent research topic topics article articles collection collections issue special call papers
paper submission submissions submit manuscript manuscripts welcome original review reviews journal journals study
studies include including includes focus focuses aim aims aimed explore explores understanding role roles use used using
based approach approaches advance advances advancing current future perspective perspectives field areas area key
important well however through while during further potential provide provides support related contribute contributions
status open closed deadline ongoing springer nature frontiers participating contribution authors author editors guest limited range broad address scope highlight encourage one two first
taylor francis routledge cogent dove jmir mdpi cambridge oxford wiley elsevier sage invite invites invited seek seeks seeking especially
particularly inviting calling cordially editor-in-chief including related relevant interest interested contact email please information researchers scholars manuscript's possible
cookie cookies content update legal cancel location account publications visit full theme themed
https http www html gmail outlook mailto please deadline january february march april june july august september october november december
topical grouped instead submitted published publication applies here dedicated chief creates curated anniversary celebrate""".split())
MONTHS = {m: i for i, m in enumerate(
    "january february march april may june july august september october november december".split(), 1)}


silent, lock = Counter(), threading.Lock()      # failures in a row per site


def fetch(url, tries=2, timeout=40):
    """Text of a page, "" if the site says that it does not exist, None if it could not be read."""
    site = urllib.parse.urlsplit(url).netloc
    for k in range(tries):
        if silent[site] >= GIVE_UP:
            return None
        wait = 2
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
            with lock:
                silent[site] = 0
            return raw.decode("utf-8", "replace")
        except Exception as e:
            err = str(e).split("\n")[0]
            if getattr(e, "code", 0) in (404, 410):
                with lock:
                    silent[site] = 0
                return ""
            if getattr(e, "code", 0) in (429, 503) and str(e.headers.get("Retry-After", "")).isdigit():
                wait = min(60, int(e.headers["Retry-After"]))
        with lock:
            silent[site] += 1
            if silent[site] == GIVE_UP:
                print(f"  {site} does not answer, not asked again in this run", file=sys.stderr)
        if k + 1 < tries:
            time.sleep(wait)
    print(f"  could not read {url}: {err}", file=sys.stderr)
    return None


def plain(page):
    page = re.sub(r"<(script|style|svg|noscript)\b.*?</\1>", " ", page, flags=re.S | re.I)
    page = html.unescape(re.sub(r"<[^>]+>", "|", page))
    return re.sub(r"(?:\s*\|\s*)+", "|", re.sub(r"[ \t\r\n\xa0]+", " ", page))


def find_date(text):
    """First full date in a text: 31 March 2027, 31st Mar 2027 or March 31, 2027."""
    for m in re.finditer(r"(\d{1,2})(?:st|nd|rd|th)?[ .]*([A-Za-z]{3,9})\.?,? *(20\d\d)|([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (20\d\d)", text):
        day, name, year = (m.group(1), m.group(2), m.group(3)) if m.group(1) else (m.group(5), m.group(4), m.group(6))
        month = next((k for w, k in MONTHS.items() if w.startswith(name.lower())), None)
        try:
            if month:
                return dt.date(int(year), month, int(day)).isoformat()
        except ValueError:
            pass
    return None


def clean(text):
    """One line without markup or a leading "Call for papers:"."""
    text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]*>", " ", text or ""))).strip()
    return re.sub(r"^(?:special (?:issue )?)?(?:new )?calls? for (?:papers|submissions)(?: on)?\s*(?:theme issue|special issue)?\s*[:\u2013-]*\s*", "", text, flags=re.I).strip() or text


def age(day):
    return (TODAY - dt.date.fromisoformat(day)).days


def fresh(old):
    """A call whose own page need not be read again yet. Shortly before a deadline it is, because editors often give more time."""
    if not old or not old.get("read") or (old.get("deadline") or "9") < TODAY.isoformat():
        return False
    soon = old.get("deadline") and age(old["deadline"]) >= -5
    return age(old["read"]) < (3 if soon else RECHECK_DAYS + zlib.crc32(old["id"].encode()) % RECHECK_DAYS)


def current(c):
    """The deadline has not passed, and the call was confirmed recently enough."""
    return (c.get("deadline") or "9") >= TODAY.isoformat() and age(c["checked"]) <= KEEP_DAYS[bool(c.get("deadline"))]


key = lambda name: re.sub(r"[^a-z0-9]+", "", name.lower().replace("&", "and"))


def terms(text, n=30):
    """Most frequent content words. The page stores these, not the publisher's text."""
    words = [w for w in re.findall(r"[a-z][a-z-]{3,}", text.lower()) if w not in STOP]
    return [w for w, _ in Counter(words).most_common(n)]


# Every collector returns its open calls, the names of the journals whose lists were read completely,
# the lists that could not be read, and how many lists there are.
# ---------------------------------------------------------------- Frontiers
def frontiers(slugs, known):
    """Each list has up to 40 pages of 24 topics, open ones mostly first. A scheduled run reads a journal's list completely
    once a week, a seventh of the journals each day, and only the first three pages on the other days."""
    def journal(slug):
        name, cards, full = None, [], FULL or zlib.crc32(slug.encode()) % 7 == TODAY.weekday()
        for n in range(1, 61 if full else 4):
            page = fetch(f"https://www.frontiersin.org/journals/{slug}/research-topics" + f"?page={n}" * (n > 1))
            here = re.split(r'<article class="CardResearchTopic', page or "")[1:]
            if page is None or n == 1 and not here:
                return slug, name, cards, None
            if n == 1:
                m = re.search(r"<title>([^<]+)</title>", page)
                name = re.sub(r"\s*\|.*$", "", html.unescape(m.group(1) if m else "").replace("Frontiers |", "")).strip()
                if not name.lower().startswith("frontiers"):
                    name = "Frontiers in " + slug.replace("-", " ").title()
            here = [c for c in here if "Submission open" in c]
            cards += here
            if not here:                              # only closed topics from here on, or the end of the list
                return slug, name, cards, True
        return slug, name, cards, False

    found, names, unread, empty = {}, set(), [], 0
    with ThreadPoolExecutor(WORKERS) as pool:
        for slug, name, cards, complete in pool.map(journal, slugs):
            if complete is None:
                unread.append(slug)
            elif complete:
                names.add(name)
            empty += not cards
            for card in cards:
                link = re.search(r'href="(https://www\.frontiersin\.org/research-topics/(\d+)/[^"]*)"', card)
                title = re.search(r'CardResearchTopic__title">(.*?)</h2>', card, re.S)
                if link and title:
                    c = found.setdefault("fr" + link.group(2), {
                        "id": "fr" + link.group(2), "publisher": "Frontiers", "journals": [],
                        "title": html.unescape(re.sub(r"<[^>]+>", "", title.group(1))).strip(),
                        "url": "https://www.frontiersin.org/research-topics/" + link.group(2)})
                    if name not in c["journals"]:
                        c["journals"].append(name)
    if empty > len(slugs) / 2:
        raise ValueError("most lists show no open topic")

    def detail(c):
        old = known.get(c["id"])
        page = None if fresh(old) else fetch(c["url"])          # only this page gives the deadline
        if not page and old and (old.get("deadline") or "9") >= TODAY.isoformat():
            more = [j for j in old["journals"] if j not in c["journals"] and j not in names]
            return {**old, "url": c["url"], "journals": c["journals"] + more, "checked": TODAY.isoformat()}
        if page:
            text = plain(page)
            days = [find_date(x) for x in re.findall(r"Manuscript (?:Extension )?Submission Deadline([^|]{0,40})", text)]
            c["deadline"] = max(filter(None, days), default=None)
            if not c["deadline"] and "currently accepting articles, but is closing soon" in text:
                c["soon"] = True                      # the deadline has passed, but the topic still takes papers
            body = text[text.find("|Background|"):] if "|Background|" in text else ""
            body = body.split("|Submit|")[0][:6000]
            kw = re.search(r"\|Keywords?:?\|([^|]{5,600})", text)
            c["terms"] = terms(c["title"] + " " + (kw.group(1) + " " if kw else "") + body, 20)
            c["read"] = c["checked"] = TODAY.isoformat()
        return c

    with ThreadPoolExecutor(WORKERS) as pool:
        out = [c for c in pool.map(detail, found.values()) if c.get("checked")]
    # Known topics that stand further down in lists not read to the end today.
    out += [c for c in known.values() if c["id"].startswith("fr") and c["id"] not in found and current(c) and not names & set(c["journals"])]
    return out, names, unread, len(slugs)


# ---------------------------------------------------------------- Springer Nature
def springer(pages, known):
    """A journal's list gives title, status and deadline of its collections, so it is read every time.
    The page of a call is read only once, for its topic words and the other journals that take part."""
    found, names, failed = {}, {}, []
    closed = STATE["closed"]      # collections that some lists show without a status and that were closed when last read

    def listing(job):
        url, n = job
        query = ["filter=Open"] * ("link.springer.com" in url) + [f"page={n}"] * (n > 1)
        return url, n, fetch(url + ("?" + "&".join(query) if query else ""))

    def read(url, n, page):
        """Adds the calls on one page of a list and returns how many pages the list has."""
        if not page:
            failed.append(url)
            return 1
        m = re.search(r"<title>([^<]+)</title>", page)
        parts = [p.strip() for p in html.unescape(m.group(1)).split("|")] if m else []
        name = next((p for p in reversed(parts) if p and not re.search(
            r"collections|calls? for papers|springer|nature portfolio", p, re.I)), None)
        names[url] = name
        site = "https://www.nature.com" if "nature.com" in url else "https://link.springer.com"
        for card in re.split(r"<article\b", page)[1:]:
            link = re.search(r'href="[^"]*/collections/([a-z]{8,12})"[^>]*>(.*?)</a>', card, re.S)
            text = plain(card)
            status = re.search(r"(?i)submission status\W+(\w+)", text)
            # The "Collections" page of some Nature journals gives no status; the call's own page does.
            if not link or (status.group(1).lower() != "open" if status else not url.endswith("/collections")):
                continue
            c = found.setdefault("sn" + link.group(1), {
                "id": "sn" + link.group(1), "publisher": "Springer Nature", "journals": [],
                "title": clean(link.group(2)), "url": f"{site}/collections/{link.group(1)}"})
            if status:
                due = re.search(r"(?i)deadline\W+([^|]+)", text)
                about = re.search(r'(?:data-test="description"|app-card-collection__text")[^>]*>(.*?)</div>', card, re.S)
                c.update(open=True, deadline=find_date(due.group(1)) if due else None, about=clean(about.group(1)) if about else "")
            if name and name not in c["journals"]:
                c["journals"].append(name)
        if url.endswith("/collections") and "nature.com" in url:
            return 1                                  # newest first, older ones are closed
        return min(150, max([int(x) for x in re.findall(r"(?:Page \d+ of |page(?:=|&#x3D;))(\d+)", page)] or [1]))

    def detail(c):
        old, about = known.get(c["id"]), c.pop("about", "")
        c["checked"] = TODAY.isoformat()
        if not c.get("open") and c["id"] in closed and age(closed[c["id"]]) < 7 + zlib.crc32(c["id"].encode()) % 7:
            return None
        if c.get("open") and old and old["title"] == c["title"] and fresh({**old, "deadline": None}):       # the list gives the deadline
            c.update(terms=old["terms"], read=old["read"], journals=c["journals"] + [j for j in old["journals"] if j not in c["journals"]])
            return c
        page = fetch(c["url"], tries=1)
        text = plain(page[page.find("</h1>"):]) if page and "</h1>" in page else ""
        if not page and old and old.get("terms") and (c.get("open") or current(old)):
            seen = {} if not c.get("open") else {"checked": c["checked"], "deadline": c["deadline"]}
            return {**old, **seen, "journals": c["journals"] + [j for j in old["journals"] if j not in c["journals"]]}
        if not c.get("open"):
            if not re.search(r"(?i)submission status\W+open|\|open for submissions", text[:300]):
                if text:
                    closed[c["id"]] = TODAY.isoformat()
                return None
            closed.pop(c["id"], None)
            due = re.search(r"(?i)deadline\W+([^|]+)", text[:300])
            c["deadline"] = find_date(due.group(1)) if due else None
        body = re.sub(r"(?i)this collection supports and amplifies.{0,250}?\.\|", "|", text)
        stop = re.search(r"All manuscripts submitted|Submit your manuscript to this|\|Editors?\||\|Articles\||Collection content|To submit, see", body)
        body = body[:stop.start()] if stop else body[:6000]
        body = re.sub(r"(?i)^\|?(?:participating journals?:.*?open for submissions|submission status\|open)\|(?:submission deadline\|[^|]*\|)?", "", body)
        if "participating-journals-link" in (page or ""):
            more = fetch(c["url"] + "/participating-journals", tries=1)
            text = text if more else ""               # read this call again next week
            for j in re.findall(r'participating journal title"[^>]*>([^<]+)</a>', more or ""):
                if clean(j) not in c["journals"]:
                    c["journals"].append(clean(j))
        for j in c["journals"]:
            body = body.replace(j, " ")
        c["terms"] = terms(" ".join([c["title"]] * 2 + [about, body]))
        if text:
            c["read"] = TODAY.isoformat()
        return c

    with ThreadPoolExecutor(WORKERS) as pool:
        first = [(url, read(url, n, page)) for url, n, page in pool.map(listing, [(url, 1) for url in pages])]
        for got in pool.map(listing, [(url, n) for url, last in first for n in range(2, last + 1)]):
            read(*got)
        # Known calls that no list shows today: their own page tells whether they are closed.
        gone = [c for c in known.values() if c["id"].startswith("sn") and c["id"] not in found and current(c)]
        if len(gone) <= 300:
            for c in gone:
                found[c["id"]] = {k: c[k] for k in ("id", "publisher", "title", "url")} | {"journals": list(c["journals"])}
        out = [c for c in pool.map(detail, found.values()) if c]
    for c in out:
        c.pop("open", None)
    return out, {n for u, n in names.items() if n and u not in failed}, sorted(set(failed)), len(pages)


# ---------------------------------------------------------------- Taylor & Francis
def taylor(_, known):
    """The open list behind https://authorservices.taylorandfrancis.com/call-for-papers/ (also Routledge, Cogent, Dove)."""
    out, unread = [], []
    for kind in ("special_issues", "article_collections"):
        fields = ",".join(["id", "link"] + [f"{kind}._{kind}_{x}" for x in ("journal_title", "title", "copy", "deadline")])
        page = 1
        while True:
            text = fetch(f"https://callforpapers.taylorandfrancis.com/wp-json/wp/v2/{kind}?_fields={fields}&per_page=100&page={page}")
            try:
                rows = json.loads(text or "")
            except ValueError:
                unread.append(kind)
                break
            for r in rows:
                get = lambda x: next(iter(r[kind].get(f"_{kind}_{x}") or [""]), "")
                title, journal = clean(get("title")), clean(get("journal_title"))
                if title and journal:
                    out.append({"id": f"tf{r['id']}", "publisher": "Taylor & Francis", "journals": [journal], "title": title,
                                "url": r["link"], "deadline": find_date(get("deadline")), "checked": TODAY.isoformat(),
                                "terms": terms(title + " " + clean(get("copy")), 20)})
            time.sleep(10)                            # the site asks for ten seconds between requests
            if len(rows) < 100:
                break
            page += 1
    return out, {c["journals"][0] for c in out} if not unread else set(), unread, 2


# ---------------------------------------------------------------- MDPI
def mdpi(slugs, known):
    """Open special issues. The pages carry their list as data; titles and deadlines are all that is kept."""
    def journal(slug):
        out, page, total = [], 1, 1
        while len(out) < total and page <= 80:
            text = fetch(f"https://www.mdpi.com/journal/{slug}/special_issues?page={page}")
            m = re.search(r'<script[^>]*id="__NUXT_DATA__"[^>]*>(.*?)</script>', text or "", re.S)
            try:
                d = json.loads(m.group(1))
                box = next(x for x in d if isinstance(x, dict) and "collections" in x and "count" in x)
                rows, total = d[box["collections"]], d[box["count"]]
            except (AttributeError, StopIteration, ValueError, TypeError, IndexError):
                return slug, None
            name = next(d[d[x["name"]]["full"]] for x in d if isinstance(x, dict) and "issn" in x and "apcChf" in x)
            for k in rows:
                c = {a: d[b] for a, b in d[k].items() if isinstance(b, int)}
                if not c.get("isSubmissionClosed"):
                    out.append({"id": "md" + c["nameSystem"], "publisher": "MDPI", "journals": [name],
                                "title": clean(c["name"]), "url": f"https://www.mdpi.com/journal/{slug}/special_issues/{c['nameSystem']}",
                                "deadline": (c.get("submissionDeadline") or "")[:10] or None, "checked": TODAY.isoformat()})
            if not rows:
                break
            page += 1
            time.sleep(0.3)
        return slug, out

    found, names, failed = {}, set(), []
    with ThreadPoolExecutor(3) as pool:
        for slug, calls in pool.map(journal, slugs):
            if calls is None:
                failed.append(slug)
            for c in calls or []:
                found.setdefault(c["id"], c)
                names.add(c["journals"][0])
    return list(found.values()), names, failed, len(slugs)


# ---------------------------------------------------------------- Cambridge
def cambridge(slugs, known):
    host = "https://www.cambridge.org"

    def journal(slug):
        page = fetch(f"{host}/core/journals/{slug}/announcements/call-for-papers", tries=1)
        if page is None:                              # "" means that the journal has no page for calls at the moment
            return None
        out = []
        for block in page.split('<ul class="overview')[1:]:
            part = {k: plain(v) for k, v in re.findall(r'<li class="(title|date|description)">(.*?)</li>', block, re.S)}
            link = re.search(r'href="(/core/journals/[a-z0-9-]+/announcements/call-for-papers/([^"?#]+))"', block)
            title, when = clean(part.get("title", "").replace("|", " ")), part.get("date", "")
            if re.fullmatch(r"(?i)calls? for papers", title):          # the topic is in the description instead
                title = clean(part.get("description", "").replace("|", " "))[:160]
            if not link or not title or re.search(r"(?i)\bclosed\b|commentary proposals?", title):
                continue
            # "24 Mar 2026 to 24 Jun 2026" ends on the deadline; a single date is a deadline only if it lies ahead.
            day = find_date(when.split(" to ")[-1])
            if " to " in when and day and day < TODAY.isoformat():
                continue
            out.append({"id": "cu" + slug[:12] + "-" + link.group(2)[:60], "publisher": "Cambridge University Press", "journals": [slugs[slug]],
                        "title": re.sub(r"(?i)^special (?:issue|themed collection)\s*(?:on|:)\s*", "", title), "url": host + link.group(1),
                        "deadline": day if day and day >= TODAY.isoformat() else None})
        return out

    def detail(c):
        old = known.get(c["id"])
        if fresh(old):
            return {**old, "checked": TODAY.isoformat()}
        if (c["deadline"] or "9") < TODAY.isoformat():
            return None
        page = fetch(c["url"], tries=1)
        if not page and old and (old.get("deadline") or "9") >= TODAY.isoformat():
            return {**old, "checked": TODAY.isoformat()}
        page = page or ""
        text = plain(page)
        text = text[text.rfind(c["title"][:40]):] if c["title"][:40] in text else ""
        dates = [d for d in (find_date(x) for x in re.findall(r"(?i)(?:deadline|submi\w+ (?:by|before|until|closes?|due)|closing date|no later than)[^.]{0,90}", text)) if d]
        c["deadline"] = c["deadline"] or (max(dates) if dates else None)
        if not c["deadline"]:                         # without any date nobody can tell whether it is still open
            return None
        c["terms"] = terms(c["title"] + " " + text[:6000], 20)
        c["read"] = c["checked"] = TODAY.isoformat()
        return c

    with ThreadPoolExecutor(WORKERS) as pool:
        lists = list(pool.map(journal, slugs))
        out = [c for c in pool.map(detail, [c for x in lists if x for c in x]) if c]
    return out, {slugs[s] for s, x in zip(slugs, lists) if x is not None}, [s for s, x in zip(slugs, lists) if x is None], len(slugs)


# ---------------------------------------------------------------- JMIR
def jmir(hosts, known):
    found, failed = {}, []
    for host in hosts:
        page = fetch(f"https://{host}/announcements", tries=1)
        if not page:
            failed.append(host)
            continue
        for m in re.finditer(r'href="/announcements/(\d+)"[^>]*>([^<]{10,})<', page):
            title, day = clean(m.group(2)), re.search(r"20\d\d-\d\d-\d\d", page[m.end():m.end() + 1500])
            if day and re.search(r"(?i)calls? for|theme issue", m.group(2)) and (TODAY - dt.date.fromisoformat(day.group(0))).days < 550:
                found.setdefault(m.group(1), {"id": "jm" + m.group(1), "publisher": "JMIR Publications", "journals": [], "title": title,
                                              "url": f"https://{host}/announcements/{m.group(1)}", "posted": day.group(0)})

    # Lists show the 20 newest announcements only. Older calls that are still open are kept by asking their own page.
    listed = {c["id"] for c in found.values()}
    for c in known.values():
        if c["id"].startswith("jm") and current(c):
            found.setdefault(c["id"][2:], {k: c.get(k) for k in ("id", "publisher", "journals", "title", "url")} | {"posted": c.get("posted") or c["read"]})

    def detail(c):
        old = known.get(c["id"])
        if fresh(old) and c["id"] in listed:
            return {**old, "posted": c["posted"], "checked": TODAY.isoformat()}
        page = fetch(c["url"], tries=1)
        if page == "":
            return None
        if not page:
            return {**old, **({"checked": TODAY.isoformat()} if c["id"] in listed else {})} if old and (old.get("deadline") or "9") >= TODAY.isoformat() else None
        text = plain(page)
        m = re.match(r"\W*([^|]*?) - ", text)
        c["journals"] = [m.group(1).strip()] if m else []
        text = text[text.find("Back to Announcements Index") + 27:]
        m = re.search(r"(?i)deadline[^A-Za-z0-9]{0,6}([^.]{0,60})", text)
        c["deadline"] = find_date(m.group(1)) if m else None
        # Calls without a deadline count as open for one year after they were posted.
        if not c["journals"] or not c["deadline"] and (TODAY - dt.date.fromisoformat(c["posted"])).days > 365:
            return None
        c["terms"] = terms(c["title"] + " " + text.split("How to Submit")[0][:5000], 20)
        c["read"] = c["checked"] = TODAY.isoformat()
        return c

    with ThreadPoolExecutor(WORKERS) as pool:
        out = [c for c in pool.map(detail, found.values()) if c]
    return out, {j for c in out for j in c["journals"]} if not failed else set(), failed, len(hosts)


# ---------------------------------------------------------------- McMaster
OWNERS = {"nature.com": "Springer Nature", "springer.com": "Springer Nature", "biomedcentral.com": "Springer Nature", "academic.oup.com": "Oxford University Press",
          "taylorandfrancis.com": "Taylor & Francis", "tandfonline.com": "Taylor & Francis", "cell.com": "Cell Press", "sciencedirect.com": "Elsevier",
          "wiley.com": "Wiley", "sagepub.com": "Sage", "mdpi.com": "MDPI", "frontiersin.org": "Frontiers", "karger.com": "Karger", "cambridge.org": "Cambridge University Press"}


def mcmaster(address, known):
    """Calls on aging research, collected by hand by the McMaster Institute for Research on Aging."""
    page = fetch(address)
    if not page:
        return [], set(), [address], 1
    text = re.sub(r"<(script|style|svg|noscript)\b.*?</\1>", " ", page, flags=re.S | re.I)
    text = plain(re.sub(r'<a\b[^>]*href="([^"]+)"[^>]*>', r"| @@\1 |", text))
    listed = find_date((re.search(r"Last updated:?([^|]{0,40})", text) or [None, ""])[1]) or TODAY.isoformat()

    def journals(name):
        if name.startswith("Cell, "):                 # one call for several Cell Press journals
            return [x.strip() for x in re.split(r",\s*(?:and\s+)?", name)]
        name = re.sub(r"(?i)^nature (?=communications|scientific)", "", name)
        return [{"nature portfolio": "Nature Portfolio journals", "scientific reviews": "Scientific Reviews", "communications biology": "Communications Biology",
                 "cogent aging": "Cogent Gerontology"}.get(name.lower(), re.sub(r"^npj a", "npj A", name))]

    parts, out = re.split(r"(?i)submission deadline:?", text[text.find("Last updated"):]), []
    for before, after in zip(parts, parts[1:]):
        links = re.findall(r"@@(https?://[^|\s]+)\|learn more", after, re.I)
        names = [x for x in before.split("|") if x.strip()][-2:]
        if not links or not names:
            continue
        # A journal name can be split over two pieces: "npj" + "Aging".
        name = " ".join(names) if names[0].strip().lower() in ("npj", "bmc", "nature", "the", "jmir") else names[-1]
        after = after[:after.find("@@" + links[0])]
        pieces = [x.strip() for x in after.split("|") if x.strip() and not x.startswith("@@")]
        body = " ".join(pieces[1:])
        body = re.sub(r"(?i)^(?:spe\w+ issue|(?:article |topical )?collection|special section|call for papers)\s*:?\s*", "", body)
        title = re.sub(r"(?i)^(?:spe\w+ issue|(?:article |topical )?collection|special section)\s*:?\s*", "", pieces[1] if len(pieces) > 1 else "")
        title = clean(title or (pieces[2] if len(pieces) > 2 else "")).split(" Brief description:")[0].strip(" :")
        url = links[0].split("?_gl=")[0]
        host = urllib.parse.urlsplit(url).netloc
        owner = next((v for k, v in OWNERS.items() if host.endswith(k)), "")
        if title and owner:
            out.append({"id": "mc" + re.sub(r"[^a-z0-9]+", "-", (name + " " + title).lower())[:60], "publisher": owner, "journals": journals(clean(name)), "title": title,
                        "url": url, "deadline": find_date(pieces[0]) if pieces else None, "checked": listed,
                        "via": "the McMaster Institute for Research on Aging", "terms": terms(title + " " + body, 20)})
    for c in out:
        words = re.sub(r"^(?:special issue )?(?:call for papers )?", "", re.sub(r"[-_]+", " ", c["url"].rstrip("/").split("/")[-1]))
        if any(c is not x and c["title"] == x["title"] and c["journals"] == x["journals"] and c["url"] != x["url"] for x in out) \
                and " " in words and not set(words.split()) & set(re.findall(r"[a-z]{4,}", c["title"].lower())):
            c["title"] = words[:1].upper() + words[1:]
    return out, set(), [], 1


# ---------------------------------------------------------------- putting it together
SOURCES = [("Frontiers", frontiers, "frontiers"), ("Springer Nature", springer, "springer_nature"), ("Taylor & Francis", taylor, None),
           ("MDPI", mdpi, "mdpi"), ("Cambridge University Press", cambridge, "cambridge"), ("JMIR Publications", jmir, "jmir"),
           ("McMaster aging list", mcmaster, "mcmaster")]
STATE = {"unread": {}, "closed": {}}      # data/calls_state.json: lists without an answer, and closed collections


def own(c):
    return "McMaster aging list" if str(c.get("via", "")).startswith("the McMaster") else c["publisher"]


def merge(label, got, names, unread, total, old):
    """Adds the known calls that today's reading says nothing about. Returns all calls and whether the reading can be trusted."""
    ids = {c["id"] for c in got}
    known = [c for c in old if own(c) == label and not c.get("manual") and current(c)]
    # A changed page can look like a page without calls. Such a reading must not empty the list.
    # Less than half is believed only after a month, no calls at all never while known ones are left.
    recent = sum(age(c["checked"]) <= 30 for c in known)
    trusted = len(unread) < max(1, total / 2) and (bool(got) or len(known) < 3) and (len(got) >= recent / 2 or recent < 20)
    count = Counter(key(j) for c in known if age(c["checked"]) <= 14 for j in c["journals"][:1])
    here = {key(j) for c in got for j in c["journals"]}
    read = {key(j) for j in names}
    read -= {j for j, n in count.items() if n >= 8 and j not in here}
    if not trusted:
        lost = [c for c in known if c["id"] not in ids]
    elif unread or any(j not in here for j, n in count.items() if n >= 8):
        lost = [c for c in known if c["id"] not in ids and not any(key(j) in read for j in c["journals"])]
    else:
        lost = []
    print(f"{label}: {len(got)} open calls from {total - len(unread)} of {total} lists" + (f", {len(lost)} kept from earlier" if lost else "")
          + ("" if trusted else ". TOO FEW, the earlier list is kept") + (f" (not read: {', '.join(unread[:8])}{' and more' if len(unread) > 8 else ''})" if unread else ""))
    return got + lost, trusted


# The same journal can have different names here and in data/journals.json ("The Journals of Gerontology, Series A: Biological Sciences
# and Medical Sciences" and "The Journals of Gerontology Series A"), and two journals can share a name. The page would then show a call
# without its journal, or at the wrong one. Doubtful names are looked up by ISSN at Crossref, once a year. The result is saved as "names"
# in calls.json: the number of the journal in data/journals.json, or 0 if it is not in there. "names" in data/sources.json overrules it.
def plain_name(name):
    name = re.sub(r"(?i)^the ", "", re.sub(r"\(.*?\)", "", name)).replace("&", "and")
    return "".join(c for c in unicodedata.normalize("NFD", name) if not unicodedata.combining(c)).lower().strip()


def name_key(name):
    """Keep in step with nameKey() in engine.js."""
    return re.sub(r"[^a-z0-9]", "", plain_name(name))


def longer(a, b):
    """0: neither name is the other one with something added. 1: one is. 2: what was added is a subtitle, as in "Parenting: Science and Practice"."""
    long, short = sorted((plain_name(a), plain_name(b)), key=len, reverse=True)
    words = re.findall(r"[a-z0-9]+", short)
    m = words and re.match(r"[^a-z0-9]*" + r"[^a-z0-9]+".join(words) + r"([^a-z0-9]+)[a-z0-9]", long)
    return 0 if not m else 2 if re.search(r"[:,/\u2013\u2014-]", m[1]) else 1


def issns_of(name):
    """The ISSNs that Crossref knows for a journal of exactly this name. None without an answer."""
    url = "https://api.crossref.org/works?" + urllib.parse.urlencode(
        {"query.container-title": name, "filter": "type:journal-article", "rows": 40, "select": "container-title,ISSN"})
    try:
        items = json.loads(fetch(url))["message"]["items"]
    except Exception:
        return None
    return {i for x in items if any(name_key(html.unescape(t)) == name_key(name) for t in x.get("container-title") or []) for i in x.get("ISSN") or []}


def owner_key(publisher):
    p = (publisher or "").lower()
    for house, names in {"springer": "springer|nature|biomed central|palgrave|adis|birkh|pleiades", "taylor": "taylor|routledge|cogent|dove|informa|landes", "elsevier": "elsevier|cell press", "mdpi": "mdpi|multidisciplinary digital"}.items():
        if re.search(names, p):
            return house
    return re.sub(r"[^a-z]", "", p)[:4]


def link_names(calls, by_hand, most=60):
    """{name in a call: number in data/journals.json, or 0} for all names that the page cannot match by itself."""
    path = DATA / "journals.json"
    if not path.exists():
        return {}
    table, same, known, links, asked = json.loads(path.read_text())["journals"], {}, STATE.setdefault("names", {}), {}, 0
    for r in table:
        same.setdefault(name_key(r[1]), []).append(r)
    same.pop("", None)
    owners = {j: c["publisher"] for c in calls for j in c["journals"]}
    for name in sorted(owners):
        k, house = name_key(name), owner_key(owners[name])
        exact = same.get(k, [])
        if name in by_hand:
            links[name] = by_hand[name]
            continue
        if len(exact) == 1 and owner_key(exact[0][5]) == house:
            continue
        # A longer or shorter form of the same name, such as one with a subtitle.
        near = exact or [r for x, rows in same.items() if x[:5] == k[:5] for r in rows if longer(name, r[1]) > (min(len(x), len(k)) < 8)]
        if not near:
            continue
        if name not in known or age(known[name][1]) > (365 if known[name][0] else 30) or known[name][0] and not any(r[0] == known[name][0] for r in near):
            if asked == most:
                continue
            asked += 1
            found = issns_of(name)
            hit = [r[0] for r in near if found and found & set(r[2].split())]
            # Crossref does not know the name, or did not answer: the same publisher and nothing but a subtitle more is enough.
            guess = [r[0] for r in near if owner_key(r[5]) == house and longer(name, r[1]) == 2] if not found else []
            number = (hit or (guess if len(guess) == 1 else []) or [exact[0][0] if exact and not found else 0])[0]
            if found is None:
                links[name] = number        # asked again tomorrow
                continue
            known[name] = [number, TODAY.isoformat()]
        links[name] = known[name][0]
    for name in set(known) - set(owners):
        if age(known[name][1]) > 365:
            del known[name]
    normal = lambda name: (same.get(name_key(name)) or [[0]])[0][0]
    return {name: n for name, n in links.items() if n != normal(name)}


def load():
    file = json.loads((DATA / "calls.json").read_text())
    for c in file["calls"]:       # calls confirmed on the day of the last reading carry no date of their own
        c.setdefault("checked", file["status"].get(own(c)) or file["updated"])
    path = DATA / "calls_state.json"
    if path.exists():
        STATE.update(json.loads(path.read_text()))
    return file


def check():
    """What needs a person. The daily job runs this on Mondays; a message makes it fail, and GitHub then sends an e-mail."""
    file, notes = load(), []
    for label, _, _ in SOURCES:
        last = file["status"].get(label)
        if not last or age(last) > 3:
            notes.append(f"{label} has not been read completely since {last}. Its page may have changed: see tools/update_calls.py.")
    for label, lists in STATE["unread"].items():
        dead = [x for x, day in lists.items() if 14 < age(day) <= 28]
        if dead:
            notes.append(f"{label}: no answer from these lists for more than two weeks. Correct or remove them in data/sources.json: {', '.join(dead)}")
    for name, days in (("recent", 7), ("journals", 15), ("covers", 15), ("words", 70), ("topics", 430), ("related", 430)):
        path = DATA / f"{name}.json"
        last = re.search(r'"updated": ?"([\d-]+)"', path.read_text()) if path.exists() else None
        if last and age(last[1]) > days:
            notes.append(f"data/{name}.json has not been updated since {last[1]}. See its job in the Actions tab.")
    by_hand = [c for c in json.loads((DATA / "manual_calls.json").read_text()) if (c.get("deadline") or "9") >= TODAY.isoformat()]
    late = [c for c in by_hand if 0 <= KEEP_DAYS[bool(c.get("deadline"))] - age(c["checked"]) < 14]
    if late:
        notes.append(f"{len(late)} of the {len(by_hand)} calls added by hand disappear within two weeks, because nobody has checked them since {min(c['checked'] for c in late)}. "
                     "Look them up, then correct the dates under \"checked\" in data/manual_calls.json.")
    print("\n".join(notes) or "Everything is up to date.")
    return 1 if notes else 0


def main():
    args = {a.lower() for a in sys.argv[1:]}
    if "--check" in args:
        sys.exit(check())
    src, file = json.loads((DATA / "sources.json").read_text()), load()
    old, status, today = file["calls"], dict(file["status"]), TODAY.isoformat()
    known = {c["id"]: c for c in old}
    short = lambda label: label.split()[0].lower()
    if "--missing" in args:
        args = {short(label) for label, _, _ in SOURCES if status.get(label) != today or today in STATE["unread"].get(label, {}).values()}
        if not args:
            sys.exit(print("All publishers were already read today."))
    jobs = [s for s in SOURCES if not args or short(s[0]) in args]

    def collect(job):
        label, run, name = job
        try:
            return run(src.get(name), known)
        except Exception as e:                        # a changed page must not cost us the other publishers
            print(f"{label}: failed ({type(e).__name__}: {e})")
            return [], set(), ["all"], 1

    # Every publisher has its own site, so they can be read at the same time.
    with ThreadPoolExecutor(len(jobs)) as pool:
        results = dict(zip([j[0] for j in jobs], pool.map(collect, jobs)))
    calls, trusted = {}, 0
    for label, _, _ in SOURCES:
        if label not in results:                      # not asked for: keep what we had
            calls.update({c["id"]: c for c in old if own(c) == label and not c.get("manual")})
            continue
        got, ok = merge(label, *results[label], old)
        calls.update({c["id"]: c for c in got})
        before = STATE["unread"].get(label, {})
        STATE["unread"][label] = {x: before.get(x, today) for x in results[label][2]}
        if ok:
            status[label], trusted = today, trusted + 1
    if not trusted:
        sys.exit("No publisher could be read. Nothing was changed.")
    for c in json.loads((DATA / "manual_calls.json").read_text()):
        calls[c["id"]] = {**c, "manual": True, "terms": terms(c["title"] + " " + c.get("about", ""))}
    # The same call can come from several places: the publisher's own list wins, then McMaster, then entries added by hand.
    order = lambda c: 0 if not c.get("manual") and not c.get("via") else 1 if c.get("confirmed") or not c.get("manual") else 2
    live, urls, titles = [], set(), set()
    for c in sorted(calls.values(), key=order):
        if not current(c) or not c.get("journals"):
            continue
        url, title = c["url"].split("?")[0].rstrip("/"), (key(c["title"]), key(c["journals"][0]))
        url = re.sub(r"(frontiersin\.org/research-topics/\d+)/.*", r"\1", url)
        if title in titles or order(c) and url in urls and not c.get("list_page"):
            continue
        urls.add(url)
        titles.add(title)
        live.append(c)
    live.sort(key=lambda c: (c["publisher"], c.get("deadline") or "9999", c["id"]))
    ids = {c["id"] for c in live}
    print(f"New: {len(ids - set(known))}, gone: {len(set(known) - ids)}")
    rows = ",\n".join(json.dumps({k: v for k, v in c.items() if k != "checked" or c.get("manual") or v != status.get(own(c))},
                                 ensure_ascii=False, separators=(",", ":")) for c in live)
    names = link_names(live, src.get("names", {}))
    if names:
        print("Journals with another name in data/journals.json: " + ", ".join(f"{k} ({v or 'not in the list'})" for k, v in names.items()))
    (DATA / "calls.json").write_text('{"updated":"%s","status":%s,"names":%s,"calls":[\n%s\n]}\n' % (today, json.dumps(status), json.dumps(names, ensure_ascii=False), rows))
    STATE["closed"] = {k: v for k, v in sorted(STATE["closed"].items()) if age(v) < 14}
    (DATA / "calls_state.json").write_text(json.dumps(STATE, indent=0, ensure_ascii=False) + "\n")
    print(f"Saved {len(live)} open calls: " + ", ".join(f"{p} {n}" for p, n in Counter(c["publisher"] for c in live).most_common()))


if __name__ == "__main__":
    main()
