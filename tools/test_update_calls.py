#!/usr/bin/env python3
"""Checks the rules of tools/update_calls.py without using the internet: python3 tools/test_update_calls.py"""
import contextlib, datetime as dt, io, json, sys, tempfile, unittest, urllib.error
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import update_calls as u

DAY0 = dt.date(2027, 3, 1)      # a Monday


def call(n, publisher="MDPI", journal="Nutrients", deadline="2027-12-31", **more):
    return {"id": f"{publisher}{n}", "publisher": publisher, "journals": [journal], "title": f"Topic {publisher} {n}",
            "url": f"https://example.org/{publisher}/{n}", "deadline": deadline, "terms": ["topic"], **more}


class Rules(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.site = {"MDPI": [call(n, journal="Nutrients" if n < 30 else "Cells") for n in range(40)], "JMIR Publications": [call(1, "JMIR Publications", "JMIR Aging", None)]}
        self.unread, self.hand, self.asked = {}, [], []
        for name, value in (("DATA", Path(self.dir.name)), ("STATE", {"unread": {}, "closed": {}}),
                            ("SOURCES", [(p, lambda _, known, p=p: self.read(p), None) for p in self.site])):
            patch = mock.patch.object(u, name, value)
            patch.start()
            self.addCleanup(patch.stop)
        self.write("sources", {})
        self.write("calls", {"updated": "2027-02-28", "status": {}, "calls": []})
        self.run_on(0)

    def write(self, name, data):
        (u.DATA / f"{name}.json").write_text(json.dumps(data))

    def read(self, publisher):
        self.asked.append(publisher)
        shown, unread = self.site[publisher], self.unread.get(publisher, [])
        if shown is None:
            raise ValueError("page changed")
        shown = [c for c in shown if c["journals"][0] not in unread]
        names = {c["journals"][0] for c in self.site[publisher]} - set(unread)
        return [{**c, "checked": u.TODAY.isoformat()} for c in shown], names, unread, 4

    def run_on(self, day, *args):
        self.write("manual_calls", self.hand)
        self.asked, out = [], io.StringIO()
        with mock.patch.object(u, "TODAY", DAY0 + dt.timedelta(day)), mock.patch.object(sys, "argv", ["x", *args]), contextlib.redirect_stdout(out):
            try:
                u.main()
                self.code = 0
            except SystemExit as e:
                self.code = e.code
        self.out = out.getvalue()
        self.file = json.loads((u.DATA / "calls.json").read_text())
        return {c["id"] for c in self.file["calls"]}

    def test_new_and_closed_calls(self):
        self.site["MDPI"] = self.site["MDPI"][5:] + [call(99)]
        ids = self.run_on(1)
        self.assertIn("MDPI99", ids)
        self.assertNotIn("MDPI0", ids)
        self.assertEqual(len(ids), 37)

    def test_deadline(self):
        self.site["MDPI"][0] = call(0, deadline="2027-03-02")
        self.assertIn("MDPI0", self.run_on(1))
        self.assertNotIn("MDPI0", self.run_on(2))
        self.site["MDPI"][0] = call(0, deadline="2027-05-02")       # the editors gave more time
        self.assertIn("MDPI0", self.run_on(3))

    def test_one_list_unread(self):
        self.unread["MDPI"] = ["Cells"]
        self.site["MDPI"] = self.site["MDPI"][1:]
        ids = self.run_on(1)
        self.assertIn("MDPI35", ids)                                 # not read, so it stays
        self.assertNotIn("MDPI0", ids)                               # read and gone
        kept = next(c for c in self.file["calls"] if c["id"] == "MDPI35")
        self.assertEqual(kept["checked"], "2027-03-01")
        self.assertNotIn("checked", next(c for c in self.file["calls"] if c["id"] == "MDPI5"))

    def test_changed_pages_do_not_empty_the_list(self):
        for shown in (None, [], self.site["MDPI"][:10]):
            self.site["MDPI"] = shown
            self.assertEqual(len(self.run_on(1)), 41)
            self.assertEqual(self.file["status"]["MDPI"], "2027-03-01")

    def test_one_journal_suddenly_empty(self):
        self.site["MDPI"] = self.site["MDPI"][:30]
        self.assertEqual(len(self.run_on(1)), 41)

    def test_real_drop_is_accepted_in_the_end(self):
        self.site["MDPI"] = self.site["MDPI"][:10]
        for day in range(1, 40):
            ids = self.run_on(day)
            self.assertEqual(len(ids), 41 if day <= 30 else 11, day)
            if day in (7, 14, 21, 28):                               # every Monday until then, the owner gets a message
                self.run_on(day, "--check")
                self.assertEqual(self.code, 1)
        self.assertEqual(self.file["status"]["MDPI"], self.file["updated"])

    def test_no_calls_at_all_is_never_believed(self):
        self.site["MDPI"] = []
        for day in range(1, 61):
            self.assertEqual(len(self.run_on(day)), 41)
        self.assertEqual(self.file["status"]["MDPI"], "2027-03-01")
        self.assertEqual(len(self.run_on(61)), 1)

    def test_unconfirmed_calls_run_out(self):
        self.site["JMIR Publications"] = None
        self.assertIn("JMIR Publications1", self.run_on(30))
        self.assertNotIn("JMIR Publications1", self.run_on(31))      # no deadline: 30 days
        self.site.update({"JMIR Publications": [call(1, "JMIR Publications", "JMIR Aging", None)], "MDPI": None})
        self.assertIn("MDPI1", self.run_on(91))                      # last seen on day 31
        self.assertNotIn("MDPI1", self.run_on(92))                   # with a deadline: 60 days

    def test_nothing_answers(self):
        self.site = dict.fromkeys(self.site)
        before = (u.DATA / "calls.json").read_text()
        self.run_on(1)
        self.assertTrue(self.code)
        self.assertEqual(before, (u.DATA / "calls.json").read_text())

    def test_second_start(self):
        self.run_on(0, "--missing")
        self.assertEqual(self.asked, [])
        good, self.site["MDPI"] = self.site["MDPI"], None
        self.run_on(1, "--missing")
        self.assertCountEqual(self.asked, ["MDPI", "JMIR Publications"])
        self.site["MDPI"] = good
        self.run_on(1, "--missing")
        self.assertEqual(self.asked, ["MDPI"])
        self.unread["MDPI"] = ["Cells"]
        self.run_on(2, "--missing")
        self.unread.clear()
        self.run_on(2, "--missing")
        self.assertEqual(self.asked, ["MDPI"])
        self.assertEqual(u.STATE["unread"]["MDPI"], {})

    def test_calls_added_by_hand(self):
        self.hand = [call(1, "Sage", "Aging", checked="2027-03-01"), call(2, "Sage", "Aging", None, checked="2027-03-01")]
        self.assertLessEqual({"Sage1", "Sage2"}, self.run_on(30))
        self.assertIn("Sage1", self.run_on(60))
        self.assertNotIn("Sage2", self.run_on(60))
        self.assertNotIn("Sage1", self.run_on(61))

    def test_check(self):
        self.run_on(0, "--check")
        self.assertEqual(self.code, 0)
        self.run_on(4, "--check")
        self.assertIn("MDPI has not been read completely since 2027-03-01", self.out)
        self.assertEqual(self.code, 1)
        self.hand = [call(1, "Sage", "Aging", checked="2027-03-01")]
        self.unread["MDPI"] = ["Cells"]
        for day in range(1, 51):
            self.run_on(day)
            if day in (10, 16, 40):
                self.run_on(day, "--check")
                self.assertEqual(self.code, int(day == 16))
        self.run_on(50, "--check")
        self.assertIn("1 of the 1 calls added by hand", self.out)

    def test_journals_with_another_name(self):
        """The page has to find the journal of every call, also if data/journals.json writes its name differently."""
        self.write("journals", {"journals": [
            [1, "The Journals of Gerontology Series A", "1079-5006 1758-535X", 3.4, "", "Oxford University Press"],
            [2, "Parenting", "1529-5192", 2.0, "", "Taylor & Francis"], [3, "Women\u2019s Studies", "1225-7214", 0.1, "", "Korea Women's Development Institute"],
            [4, "Applied Statistics", "1111-1111", 1.0, "", "Taylor & Francis"], [5, "Nutrients", "2072-6643", 5.0, "", "Multidisciplinary Digital Publishing Institute"],
            [6, "Environmental Technology & Innovation", "2352-1864", 7.0, "", "Elsevier BV"], [7, "Sozial", "3333-3333", 1.0, "", "Other"]]})
        a, own = "The Journals of Gerontology, Series A: Biological Sciences and Medical Sciences", "Applied Statistics: Data Science"
        calls = [call(1, "Oxford University Press", a), call(2, "Taylor & Francis", "Parenting: Science and Practice"), call(3, "Taylor & Francis", "Women's Studies"),
                 call(4, "Taylor & Francis", own), call(5), call(6, "Taylor & Francis", "Environmental Technology"), call(7, "Taylor & Francis", "Social Work")]
        crossref, asked = {a: {"1758-535X"}, "Women's Studies": {"0049-7878"}, own: {"2222-2222"}}, []
        ask = lambda name: asked.append(name) or crossref.get(name, set())
        with mock.patch.object(u, "issns_of", ask):
            links = u.link_names(calls, {})
            self.assertEqual(links, {a: 1, "Parenting: Science and Practice": 2, "Women's Studies": 0})
            self.assertEqual(sorted(asked), sorted([a, "Parenting: Science and Practice", "Women's Studies", own, "Environmental Technology"]))
            asked.clear()
            self.assertEqual(u.link_names(calls, {}), links)            # known names are not asked again
            self.assertEqual(asked, [])
            self.assertEqual(u.link_names(calls, {own: 4})[own], 4)      # a person can overrule it
        with mock.patch.object(u, "issns_of", lambda name: None):         # Crossref does not answer
            u.STATE["names"] = {}
            self.assertEqual(u.link_names(calls[:3] + calls[4:], {}), {a: 1, "Parenting: Science and Practice": 2})
            self.assertEqual(u.STATE["names"], {})

    def test_silent_site_is_left_alone(self):
        with mock.patch.object(u.urllib.request, "urlopen", side_effect=TimeoutError("no answer")) as ask, \
                mock.patch.object(u.time, "sleep"), contextlib.redirect_stderr(io.StringIO()):
            for n in range(100):
                self.assertIsNone(u.fetch(f"https://silent.example/{n}"))
            self.assertEqual(ask.call_count, u.GIVE_UP)
            ask.side_effect = urllib.error.HTTPError("x", 404, "Not Found", {}, None)
            for n in range(100):
                self.assertEqual(u.fetch(f"https://other.example/{n}"), "")
            self.assertEqual(ask.call_count, u.GIVE_UP + 100)


class Pages(unittest.TestCase):
    """The collectors for Frontiers and Springer Nature on imitated pages."""
    def setUp(self):
        self.pages, self.asked, self.day = {}, [], DAY0
        for name, value in (("fetch", self.fetch), ("STATE", {"unread": {}, "closed": {}}), ("FULL", True)):
            patch = mock.patch.object(u, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def fetch(self, url, tries=2, timeout=40):
        self.asked.append(url)
        return self.pages.get(url, "")

    def frontiers(self, topics, day=0, full=True, broken=()):
        """topics: numbers of the open topics of Frontiers in Aging, newest first, 24 on a page; 30 closed ones follow."""
        cards = [(n, "open") for n in topics] + [(n, "closed") for n in range(900, 930)]
        base = "https://www.frontiersin.org/journals/aging/research-topics"
        self.pages, self.asked = {}, []
        for k in range(0, len(cards), 24):
            n = k // 24 + 1
            self.pages[base + f"?page={n}" * (n > 1)] = None if n in broken else "<title>Frontiers in Aging | Research Topics</title>" + "".join(
                f'<article class="CardResearchTopic"><p>Submission {s}</p><h2 class="CardResearchTopic__title">Topic {i}</h2>'
                f'<a href="https://www.frontiersin.org/research-topics/{i}/x">x</a>' for i, s in cards[k:k + 24])
        for i in range(1, 200):
            self.pages[f"https://www.frontiersin.org/research-topics/{i}"] = {
                7: "<b>Manuscript Submission Deadline 1 March 2027</b><b>Manuscript Extension Submission Deadline 5 May 2027</b>",
                8: "<p>This Research Topic is currently accepting articles, but is closing soon.</p>"}.get(
                i, "<b>Manuscript Submission Deadline 1 June 2027</b>") + "<h2>Background</h2><p>aging cells</p>"
        with mock.patch.object(u, "TODAY", DAY0 + dt.timedelta(day)), mock.patch.object(u, "FULL", full):
            got, names, unread, _ = u.frontiers(["aging"], getattr(self, "known", {}))
        self.known = {c["id"]: c for c in got}
        return {int(i[2:]) for i in self.known}, unread

    def test_frontiers_reads_all_pages(self):
        ids, unread = self.frontiers(range(1, 101))
        self.assertEqual((ids, unread), (set(range(1, 101)), []))
        self.assertEqual(self.known["fr100"]["deadline"], "2027-06-01")
        self.assertEqual(self.known["fr7"]["deadline"], "2027-05-05")
        self.assertEqual((self.known["fr8"]["deadline"], self.known["fr8"]["soon"]), (None, True))

    def test_frontiers_topic_moves_down_and_closes(self):
        self.frontiers(range(1, 101))
        week = [self.frontiers([*range(101, 111), *range(1, 90)], day, full=False)[0] for day in range(1, 8)]
        whole = [d for d, _ in enumerate(week) if 95 not in week[d]]
        self.assertTrue(whole and whole == list(range(whole[0], 7)))   # 90 to 100 closed: gone once the list was read to the end
        for ids in week:
            self.assertLessEqual({1, 89, 101, 110}, ids)               # 89 is below the third page and stays
        self.assertLess(len(self.asked), 20)                           # known topics are not opened again

    def test_frontiers_page_missing(self):
        self.frontiers(range(1, 101))
        ids, unread = self.frontiers(range(1, 101), 1, broken=(2,))
        self.assertEqual((len(ids), unread), (100, ["aging"]))
        self.assertEqual(self.known["fr60"]["checked"], "2027-03-01")

    def test_frontiers_wording_changed(self):
        self.frontiers(range(1, 101))
        with self.assertRaises(ValueError):
            self.frontiers([], 1)

    def test_springer_call_that_left_the_list(self):
        lists = "https://link.springer.com/journal/1/collections"
        item = lambda i: f'<article><a href="/collections/{i}">Topic {i}</a> <b>Submission status</b> <i>Open</i> <b>Submission deadline</b> <i>1 June 2027</i>'
        own = lambda state: f"<h1>Topic</h1><b>Submission status</b><i>{state}</i><b>Submission deadline</b><i>1 July 2027</i><p>text on aging</p>"
        self.pages = {lists + "?filter=Open": "<title>Collections | GeroScience</title>" + "".join(map(item, ("aaaaaaaaaa", "bbbbbbbbbb", "cccccccccc"))),
                      **{f"https://link.springer.com/collections/{i * 10}": own("Open") for i in "abc"}}
        with mock.patch.object(u, "TODAY", DAY0):
            known = {c["id"]: c for c in u.springer([lists], {})[0]}
        self.assertEqual(len(known), 3)
        self.pages[lists + "?filter=Open"] = "<title>Collections | GeroScience</title>" + item("aaaaaaaaaa")
        self.pages["https://link.springer.com/collections/cccccccccc"] = own("Closed")
        with mock.patch.object(u, "TODAY", DAY0 + dt.timedelta(1)):
            got = {c["id"]: c for c in u.springer([lists], known)[0]}
        self.assertEqual(set(got), {"snaaaaaaaaaa", "snbbbbbbbbbb"})
        self.assertEqual(got["snbbbbbbbbbb"]["deadline"], "2027-07-01")


if __name__ == "__main__":
    unittest.main()
