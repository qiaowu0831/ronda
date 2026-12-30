#!/usr/bin/env python3
"""Collect open calls for papers (special issues, research topics, collections).

Writes data/calls.json. Uses only the Python standard library.
  python3 tools/update_calls.py                 all publishers
  python3 tools/update_calls.py frontiers mdpi  only these
Which journals are read is set in data/sources.json.
Entries added by hand live in data/manual_calls.json and are always kept
until their deadline passes.
"""
import datetime as dt, gzip, html, json, re, sys, time, urllib.parse, urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
TODAY = dt.date.today()
UA = "ronda-calls/1.0 (weekly check of open calls for papers)"
WORKERS = 4
RECHECK_DAYS = 28          # reread a known call's own page after this many days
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


def fetch(url, tries=2, timeout=40):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
                return raw.decode("utf-8", "replace")
        except Exception as e:
            err = e
            time.sleep(2)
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


def fresh(old):
    """A call whose own page was read recently and that is still open."""
    return old and old.get("read") and (TODAY - dt.date.fromisoformat(old["read"])).days < RECHECK_DAYS \
        and (old.get("deadline") or "9") >= TODAY.isoformat()


def terms(text, n=30):
    """Most frequent content words. The page stores these, not the publisher's text."""
    words = [w for w in re.findall(r"[a-z][a-z-]{3,}", text.lower()) if w not in STOP]
    return [w for w, _ in Counter(words).most_common(n)]


# ---------------------------------------------------------------- Frontiers
def frontiers(slugs, known):
    found = {}

    def listing(slug):
        return slug, fetch(f"https://www.frontiersin.org/journals/{slug}/research-topics")

    failed = 0
    with ThreadPoolExecutor(WORKERS) as pool:
        for slug, page in pool.map(listing, slugs):
            if not page:
                failed += 1
                continue
            m = re.search(r"<title>([^<]+)</title>", page)
            name = html.unescape(m.group(1)) if m else slug
            name = re.sub(r"\s*\|.*$", "", name.replace("Frontiers |", "")).strip()
            if not name.lower().startswith("frontiers"):
                name = "Frontiers in " + slug.replace("-", " ").title()
            for card in re.split(r'<article class="CardResearchTopic', page)[1:]:
                link = re.search(r'href="(https://www\.frontiersin\.org/research-topics/(\d+)/[^"]+)"', card)
                title = re.search(r'CardResearchTopic__title">(.*?)</h2>', card, re.S)
                if link and title and "Submission open" in card:
                    c = found.setdefault("fr" + link.group(2), {
                        "id": "fr" + link.group(2), "publisher": "Frontiers", "journals": [],
                        "title": html.unescape(re.sub(r"<[^>]+>", "", title.group(1))).strip(),
                        "url": link.group(1)})
                    if name not in c["journals"]:
                        c["journals"].append(name)

    def detail(c):
        old = known.get(c["id"])
        if fresh(old):
            return {**old, "journals": c["journals"], "checked": TODAY.isoformat()}
        page = fetch(c["url"])
        if page:
            text = plain(page)
            m = re.search(r"Manuscript Submission Deadline([^|]{0,40})", text)
            c["deadline"] = find_date(m.group(1)) if m else None
            body = text[text.find("|Background|"):] if "|Background|" in text else ""
            body = body.split("|Submit|")[0][:6000]
            kw = re.search(r"\|Keywords?:?\|([^|]{5,600})", text)
            c["terms"] = terms(c["title"] + " " + (kw.group(1) + " " if kw else "") + body)
            c["read"] = c["checked"] = TODAY.isoformat()
        return c

    with ThreadPoolExecutor(WORKERS) as pool:
        out = [c for c in pool.map(detail, found.values()) if c.get("checked")]
    print(f"Frontiers: {len(out)} open topics from {len(slugs) - failed} of {len(slugs)} journals")
    return out, failed < len(slugs) / 2


# ---------------------------------------------------------------- Springer Nature
def springer(pages, known):
    """A journal's list gives title, status and deadline of its collections, so it is read every time.
    The page of a call is read only once, for its topic words and the other journals that take part."""
    found, failed = {}, []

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
        if c.get("open") and old and old.get("read") and old["title"] == c["title"]:
            c.update(terms=old["terms"], read=old["read"], journals=c["journals"] + [j for j in old["journals"] if j not in c["journals"]])
            return c
        page = fetch(c["url"], tries=1)
        text = plain(page[page.find("</h1>"):]) if page and "</h1>" in page else ""
        if not c.get("open"):
            if not re.search(r"(?i)submission status\W+open|\|open for submissions", text[:300]):
                return None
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
        out = [c for c in pool.map(detail, found.values()) if c]
    for c in out:
        c.pop("open", None)
    if failed:      # an unread list must not cost us the calls we already know
        got = {c["id"] for c in out}
        out += [c for c in known.values() if c["id"].startswith("sn") and c["id"] not in got]
    print(f"Springer Nature: {len(out)} open collections from {len(pages) - len(set(failed))} of {len(pages)} lists")
    return out, len(set(failed)) < len(pages) / 2


# ---------------------------------------------------------------- Taylor & Francis
def taylor(_, known):
    """The open list behind https://authorservices.taylorandfrancis.com/call-for-papers/ (also Routledge, Cogent, Dove)."""
    out, complete = [], True
    for kind in ("special_issues", "article_collections"):
        fields = ",".join(["id", "link"] + [f"{kind}._{kind}_{x}" for x in ("journal_title", "title", "copy", "deadline")])
        page = 1
        while True:
            text = fetch(f"https://callforpapers.taylorandfrancis.com/wp-json/wp/v2/{kind}?_fields={fields}&per_page=100&page={page}")
            try:
                rows = json.loads(text or "")
            except ValueError:
                complete = False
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
    print(f"Taylor & Francis: {len(out)} calls")
    return out, complete and bool(out)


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

    found, failed = {}, []
    with ThreadPoolExecutor(3) as pool:
        for slug, calls in pool.map(journal, slugs):
            if calls is None:
                failed.append(slug)
            for c in calls or []:
                found.setdefault(c["id"], c)
    print(f"MDPI: {len(found)} open special issues from {len(slugs) - len(failed)} of {len(slugs)} journals" + (f" (not read: {', '.join(failed)})" if failed else ""))
    return list(found.values()), len(failed) < len(slugs) / 2


# ---------------------------------------------------------------- Cambridge
def cambridge(slugs, known):
    host = "https://www.cambridge.org"

    def journal(slug):
        page = fetch(f"{host}/core/journals/{slug}/announcements/call-for-papers", tries=1)
        if not page:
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
        page = fetch(c["url"], tries=1) or ""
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
    read = sum(x is not None for x in lists)
    print(f"Cambridge: {len(out)} calls from {read} of {len(slugs)} journals")
    return out, read > len(slugs) / 2


# ---------------------------------------------------------------- JMIR
def jmir(hosts, known):
    found, failed = {}, 0
    for host in hosts:
        page = fetch(f"https://{host}/announcements", tries=1)
        if not page:
            failed += 1
            continue
        for m in re.finditer(r'href="/announcements/(\d+)"[^>]*>([^<]{10,})<', page):
            title, day = clean(m.group(2)), re.search(r"20\d\d-\d\d-\d\d", page[m.end():m.end() + 1500])
            if day and re.search(r"(?i)calls? for|theme issue", m.group(2)) and (TODAY - dt.date.fromisoformat(day.group(0))).days < 550:
                found.setdefault(m.group(1), {"id": "jm" + m.group(1), "publisher": "JMIR Publications", "journals": [], "title": title,
                                              "url": f"https://{host}/announcements/{m.group(1)}", "posted": day.group(0)})

    def detail(c):
        old = known.get(c["id"])
        if fresh(old):
            return {**old, "checked": TODAY.isoformat()}
        page = fetch(c["url"], tries=1)
        if not page:
            return None
        text = plain(page)
        m = re.match(r"\W*([^|]*?) - ", text)
        c["journals"] = [m.group(1).strip()] if m else []
        text = text[text.find("Back to Announcements Index") + 27:]
        m = re.search(r"(?i)deadline[^A-Za-z0-9]{0,6}([^.]{0,60})", text)
        c["deadline"] = find_date(m.group(1)) if m else None
        # Calls without a deadline count as open for one year after they were posted.
        if not c["journals"] or not c["deadline"] and (TODAY - dt.date.fromisoformat(c["posted"])).days > 365:
            return None
        del c["posted"]
        c["terms"] = terms(c["title"] + " " + text.split("How to Submit")[0][:5000], 20)
        c["read"] = c["checked"] = TODAY.isoformat()
        return c

    with ThreadPoolExecutor(WORKERS) as pool:
        out = [c for c in pool.map(detail, found.values()) if c]
    print(f"JMIR: {len(out)} calls from {len(hosts) - failed} of {len(hosts)} journals")
    return out, failed < len(hosts) / 2


# ---------------------------------------------------------------- McMaster
OWNERS = {"nature.com": "Springer Nature", "springer.com": "Springer Nature", "biomedcentral.com": "Springer Nature", "academic.oup.com": "Oxford University Press",
          "taylorandfrancis.com": "Taylor & Francis", "tandfonline.com": "Taylor & Francis", "cell.com": "Cell Press", "sciencedirect.com": "Elsevier",
          "wiley.com": "Wiley", "sagepub.com": "Sage", "mdpi.com": "MDPI", "frontiersin.org": "Frontiers", "karger.com": "Karger", "cambridge.org": "Cambridge University Press"}


def mcmaster(address, known):
    """Calls on aging research, collected by hand by the McMaster Institute for Research on Aging."""
    page = fetch(address)
    if not page:
        return [], False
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
    print(f"McMaster aging list: {len(out)} calls, updated there on {listed}")
    return out, bool(out)


def main():
    only = set(a.lower() for a in sys.argv[1:])
    src = json.loads((DATA / "sources.json").read_text())
    path = DATA / "calls.json"
    old = json.loads(path.read_text())["calls"] if path.exists() else []
    known = {c["id"]: c for c in old}
    manual = json.loads((DATA / "manual_calls.json").read_text())
    jobs = [("Frontiers", frontiers, src["frontiers"]),
            ("Springer Nature", springer, src["springer_nature"]),
            ("Taylor & Francis", taylor, None),
            ("MDPI", mdpi, src["mdpi"]),
            ("Cambridge University Press", cambridge, src["cambridge"]),
            ("JMIR Publications", jmir, src["jmir"]),
            ("McMaster aging list", mcmaster, src["mcmaster"])]
    calls, status = {}, {}
    prev = json.loads(path.read_text()).get("status", {}) if path.exists() else {}
    own = lambda c: "McMaster aging list" if str(c.get("via", "")).startswith("the McMaster") else c["publisher"]
    def collect(job):
        label, run, arg = job
        if only and label.split()[0].lower() not in only:
            return label, [], False
        try:
            return (label, *run(arg, known))
        except Exception as e:                        # a changed page must not cost us the other publishers
            print(f"{label}: failed, keeping the earlier list ({type(e).__name__}: {e})")
            return label, [], False

    # Every publisher has its own site, so they can be read at the same time.
    with ThreadPoolExecutor(len(jobs)) as pool:
        results = list(pool.map(collect, jobs))
    for label, got, ok in results:
        if not ok:      # not reached, or not asked for: keep what we had
            got = got + [c for c in old if own(c) == label and not c.get("manual")
                         and c["id"] not in {g["id"] for g in got}]
        status[label] = TODAY.isoformat() if ok else prev.get(label)
        calls.update({c["id"]: c for c in got})
    for c in manual:
        calls[c["id"]] = {**c, "manual": True, "terms": terms(c["title"] + " " + c.get("about", ""))}
    # The same call can come from several places: the publisher's own list wins, then McMaster, then entries added by hand.
    order = lambda c: 0 if not c.get("manual") and not c.get("via") else 1 if c.get("confirmed") or not c.get("manual") else 2
    key = lambda t: re.sub(r"[^a-z0-9]+", "", t.lower())
    live, urls, titles = [], set(), set()
    for c in sorted(calls.values(), key=order):
        if (c.get("deadline") or "9999") < TODAY.isoformat() or not c.get("journals"):
            continue
        url, title = c["url"].split("?")[0].rstrip("/"), (key(c["title"]), key(c["journals"][0]))
        if title in titles or order(c) and url in urls and not c.get("list_page"):
            continue
        urls.add(url)
        titles.add(title)
        live.append(c)
    live.sort(key=lambda c: (c["publisher"], c.get("deadline") or "9999", c["id"]))
    rows = ",\n".join(json.dumps(c, ensure_ascii=False, separators=(",", ":")) for c in live)
    path.write_text('{"updated":"%s","status":%s,"calls":[\n%s\n]}\n' % (TODAY.isoformat(), json.dumps(status), rows))
    print(f"Saved {len(live)} open calls: " + ", ".join(f"{p} {n}" for p, n in Counter(c["publisher"] for c in live).most_common()))


if __name__ == "__main__":
    main()
