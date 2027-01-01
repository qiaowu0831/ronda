<picture><source media="(prefers-color-scheme: dark)" srcset="logo/ronda-logo-on-dark.svg"><img src="logo/ronda-logo.svg" alt="Ronda" width="260"></picture>

# Ronda

**R**elevant **O**utlets from **N**etworks, **D**ata and **A**bstracts. Ronda works like a roundabout. Your paper drives in, circles past thousands of journals, and takes the exit that fits it best.

**Open it here: https://qiaowu0831.github.io/ronda**

A free web page that recommends journals for a manuscript. Paste a title or abstract, or upload the whole manuscript, add authors if you like, and get a ranked list with the reasons behind each suggestion. Visitors need no account and nothing to install, and there is no daily limit.

## How journals are ranked

| Signal | Points at most | Where it comes from |
|---|---|---|
| Similar papers | 1 | The 200 PubMed papers of the last five years that are closest to the title and abstract (Europe PMC). Newer papers count more. Retracted papers are skipped |
| Journal content | 1 | A word profile of every journal, built from about 100 of its recent titles in any field (`data/words.json`) and compared with the manuscript inside the browser. The main text of an uploaded manuscript is a supplement, see below |
| Your group | 0.7 | Recent PubMed papers by the listed authors. Papers by other people with the same name are left out where the coauthors show it |
| Journals you cite | 0.4 | DOIs in the reference list (Crossref). Word files that use Zotero or Mendeley are read automatically |
| Impact | 0.63, or 0 to 1.5 with the slider | Estimated from open citation counts (`data/journals.json`). The slider sets how much it counts |
| Open calls | 0.15 | Special issues in `data/calls.json` that are close to the manuscript. Loosely related calls are listed but add no points |

For each of the first four signals, the strongest journal gets the full points and the others proportionally less. The weights are at the top of `engine.js`.

**How similar papers are found:**

1. The 25 most telling words of the manuscript are chosen. A word is telling if it is frequent in the manuscript, rare in other abstracts, and of the kind that authors put in titles. This keeps "puberty" and drops "quantified". The weights of 37,000 words come from 130,000 abstracts (`data/topics.json`).
2. Europe PMC is asked for papers that contain at least two of the 12 best words. Because it lists new papers first, each of the last five years gets its own question (60 papers each). One more question asks for papers that contain any of the 25 words, where the best words count more (100 papers).
3. These papers are compared with the manuscript inside the browser, by title and abstract (BM25, a standard measure of text similarity).
4. A paper's points are its similarity squared, minus 10% for every year of age. The 200 papers with the most points count for their journals.

5. For the journals that are shown, Ronda then asks for more papers inside each journal. The 200 papers above are the closest of all journals together, so a journal with many papers on the topic may have only a few among them. A paper is listed as related if its similarity is at least 60% of that of the 100th closest paper, and as very close if it reaches that paper. This list is for reading and does not change the ranking.

**Two separate lists:** specialized and interdisciplinary journals are searched and ranked on their own, so they do not compete with each other.

- *Specialized journals* are ranked with the table above. The 200 closest papers are taken from specialized journals only.
- *Interdisciplinary journals* are *Nature Communications*, *Science Advances*, *PNAS*, *Scientific Reports* and 18 others (`WIDE` in `engine.js`). They publish in so many fields that their word profile fits no manuscript well, and large ones would collect more papers than small ones. So five more questions look for papers in these journals only, and what counts is how close a journal's three closest papers are, compared with the ten closest papers of all journals (up to 1 point). The other signals are the same. All 22 are always listed, those without any related paper last. *Humanities and Social Sciences Communications* has only about 280 papers of the last five years in PubMed, so its match is often too low, and the page says so.

**Ambitious, Realistic and Safe:** these lists combine both kinds of journals. Journals are grouped by comparing their impact with the typical impact of the best matching journals of both lists: at least 1.35 times as high is ambitious, at most 0.75 times is safe. Within a group, impact decides 60% of the order and the match 40%. Only journals with a match of at least 20 of 100 and a reason, such as a related paper, are included. They do not predict acceptance.

The match of a journal is always measured against the best journal of its own kind. This makes the two kinds comparable: in a test with 313 published papers, the journal that had really published a paper reached a match of 67 in the middle if it was specialized, and 74 if it was interdisciplinary.

**How the whole manuscript is used:** this is optional. `reader.js` finds the introduction, the discussion, the keywords and the titles of the cited papers in a Word, PDF or text file. Each of these parts counts like a text of about 22 words, however long it is, so title and abstract keep about 70% of the weight. Before 31 December 2026 the parts made up more than half, although they had improved the journal matches only slightly. They are used for the journal content and for the open calls. The search for similar papers still uses the title and abstract only, so nothing from the main text leaves the browser. Methods and results are left out, because they did not improve the matches in tests. A switch under the text turns all this off.

**How open calls are matched:**

1. 70% of the match are shared words. Words that few calls use count more.
2. 30% is a related subject, even if the words differ, such as "pace of aging" and "epigenetic clocks". `data/related.json` holds 64 numbers for each of 7,800 words, learned from 130,000 papers and the calls themselves.
3. Up to 60 calls are shown. Those above a match of 0.3 are marked as close, the others as loosely related, because a paper can often be adapted to a call. The three best stand above the journals, with the place of their journal in the list, and again at the journal itself. All other open calls can be searched by topic or journal.
4. Calls and journal table can write the same journal differently, for example "The Journals of Gerontology, Series A: Biological Sciences and Medical Sciences" and "The Journals of Gerontology Series A". The daily job looks up such names by ISSN at Crossref and saves the result as `names` in `data/calls.json` (`link_names()` in `tools/update_calls.py`). A wrong or missing link can be corrected under `names` in `data/sources.json`: the name in the call, then the number of the journal in `data/journals.json`, or 0 if the journal is not in the table.

**Looking up a journal:** the search field above the results shows the place in the list of its kind, the match and the reasons for any journal in the table, also if it matches too weakly to be suggested. Short forms such as "nat commun" or "PNAS" work.

## How well it works

Published papers were entered without telling Ronda where they appeared. The table shows how often the journal that published a paper was among the first 5, 10 and 20 suggestions of its list (specialized or interdisciplinary). This is a strict test, because other journals on the list may suit a paper just as well.

| Test papers | Input | Top 5 | Top 10 | Top 20 |
|---|---|---|---|---|
| 108 recent papers from 15 biomedical areas | title and abstract | 51% | 63% | 71% |
| same papers | plus authors | 57% | 69% | 76% |
| same papers, JANE, limited to the same journals, one list | title and abstract | 36% | 46% | 51% |
| 37 papers from social science, economics, business and environment | title and abstract | 19% | 27% | 41% |
| 259 papers with free full text, search used until 30 December 2026 | title and abstract | 32% | 46% | 56% |
| same papers and search | whole manuscript | 32% | 47% | 58% |

On 1 January 2027, Ronda and [JANE](https://jane.biosemantics.org) were compared with 364 new papers (title and abstract). They are original articles of 2023 and 2024 from the better cited part of their field and year: the top 25% without the top 5%, with at least 3 citations. The journals are a mix of lower, middle and higher impact, without the lowest quarter of their field, with at most two papers each.

| Test papers | Tool | Top 5 | Top 10 |
|---|---|---|---|
| 150 from journals in the priority fields | Ronda | 39% | 48% |
|  | JANE | 35% | 41% |
| 64 by researchers of one institute for psychology and human development | Ronda | 33% | 45% |
|  | JANE | 34% | 38% |
| 150 others, from all fields | Ronda | 32% | 44% |
|  | JANE | 33% | 41% |
| All 364 | Ronda | 35% | 46% |
|  | JANE | 34% | 40% |

Each paper itself was taken out of the results of both tools. JANE was limited to Ronda's journals, and each journal was ranked among its own kind, as in Ronda. As shown on its website, JANE reached 32% and 37%. Over all papers, Ronda's lead is small, and its handicap for added journals (see Limits) was adjusted with the help of these papers, so results for new papers may be slightly lower. JANE covers only PubMed. For the 290 papers in PubMed, Ronda reached 41% and 52%, JANE 41% and 49%. 22 of the papers are from interdisciplinary journals, which are easier to find.

An earlier test on 31 December 2026 used 307 papers that were not chosen by citations. Ronda reached 39% and 49%, JANE 26% and 33%. The handicap was first set with those papers, so that result is probably too good for Ronda. In that test, the added journals did not change the results in the priority fields.

The 108 papers were 102 from specialized and 6 from interdisciplinary journals. For the 102, the numbers are 48%, 61% and 70%. JANE mixes both kinds in one list, which makes its task a little harder.

The interdisciplinary list has only 22 journals, so it was tested on its own, with 109 papers from these journals. The right journal was first for 31% of the papers, among the first three for 55% and among the first five for 69%. By chance, it would be 5%, 14% and 23%. When all journals still shared one list, it was among the first five for 22%.

In the ambitious, realistic and safe lists, the right journal was among the first ten for 51% of 193 papers from specialized journals and for 72% of the 109 papers from interdisciplinary journals. The difference comes mainly from specialized journals that are not found at all. Of the ten first journals in "Ambitious", about five are interdisciplinary, in "Realistic" two and in "Safe" one.

The similar papers were also checked against PubMed's own list of similar articles. Of the first ten papers Ronda finds, 51% are on that list (65 papers that were not used for tuning). With the method used until 29 December 2026, it was 13%. This was measured before the search was spread over five years.

Open calls were tested with published papers that had appeared in a call that was still open. The table shows how often this call was among the first 10, 20 and 50 of 16,000 calls.

| Test papers | Input | First 10 | First 20 | First 50 |
|---|---|---|---|---|
| 346 papers, method used until 30 December 2026 | title and abstract | 35% | 42% | 53% |
| same papers, present method | title and abstract | 44% | 54% | 66% |
| 193 of them with free full text | title and abstract | 48% | 58% | 69% |
| same 193 papers | whole manuscript | 52% | 61% | 75% |

The earlier method also hid every call below a fixed limit, which left only 24% of the right calls visible.

The weights were chosen with the help of these papers, so results for new papers may be slightly lower. The test papers' own titles were left out of the word profiles. The same signals are weaker outside the health and life sciences.

**The recent impact index is an estimate.** Official Journal Impact Factors are licensed. Ronda uses the same formula with open data, a scale per field and a consistency adjustment for groups of journals. [impact.html](https://qiaowu0831.github.io/ronda/impact.html) explains it and `tools/update_journals.py` has the details. On 31 December 2026 it was compared with the figures that 536 journals state on their own pages (mainly Springer Nature, MDPI, Frontiers, Cambridge and IOP): the typical difference was 9%, 80% were within 20%, and 95% less than 1.5 times too high or too low. Leaving journals out in turn gave nearly the same result (9%, 77%). Elsevier, Wiley and Oxford were not checked. The published figures are not stored, and no single journal is adjusted to its own figure. Everything from 20 on is shown as "20+".

## What is updated, and how

| File | Content | Updated by | When |
|---|---|---|---|
| `data/calls.json` | open calls | `tools/update_calls.py` | every day |
| `data/calls_state.json` | lists that did not answer, and collections known to be closed | `tools/update_calls.py` | every day |
| `data/journals.json` | names, ISSN, impact, fees, websites | `tools/update_journals.py` | every Monday, impact once a year from June on |
| `data/first.json` | the priority journals, which every update takes first: aging and gerontology, population and public health, epidemiology, demography, epigenetics, molecular biology, omics, exposome, health policy, health economics, medical sociology, child development, and general journals that publish much of this | by hand | never |
| `data/impact_2025.json` | citation data of 2025, needed until June 2027 | by hand | never |
| `data/articles.json` | numbers of papers used for the impact | `tools/update_journals.py` | once a year from June on |
| `data/recent.json` | what each journal published most in the last 12 months | `tools/update_recent.py` | every day, up to 900 journals; the first journals again after two weeks, the others after four |
| `data/words.json` | word profiles | `tools/update_words.py` | every month |
| `data/topics.json` | how telling a word is | `tools/update_topics.py` | once a year, if the new table passes a check |
| `data/related.json` | which words belong together | `tools/update_related.py` | once a year, if the new table is at least as good |
| `data/covers.json` | which journal covers to show | `tools/update_covers.py` | every Monday |

GitHub runs all updates by itself and saves the new files. The website then shows them within a few minutes, without any other step. Each update has a second start time, because GitHub sometimes skips one. The second start does nothing if the first one worked. The yearly tables are tried every month once they are a year old. If an update fails, the old file stays and GitHub sends an e-mail to the owner. GitHub pauses updates in projects without any activity for 60 days, but the daily saving counts as activity. If they ever stand still, turn them back on in the Actions tab.

The journal table and the list of recent topics are the only parts that use OpenAlex, whose data are free to copy (CC0). They do so in the background. Visitors never contact OpenAlex, so its daily allowance cannot affect them.

- **Journal covers:** this site holds no copies. The covers are shown directly from the publishers' websites. The newest issue of each journal is looked up every week, and the issues of *The BMJ* are calculated from the calendar. A new cover is shown only if it can be loaded. Otherwise the one before it stays. For *The Lancet* and *Cell*, only a small picture can be found automatically. For a sharper one, open the current issue, copy the address of the cover picture and paste it as the first address under `fixed` in `data/covers.json`. It is replaced with the next issue. This is optional. A journal whose cover cannot be loaded is left out of the gallery.

## Where the open calls come from

| Source | What is read | How |
|---|---|---|
| Taylor & Francis, Routledge, Cogent, Dove | all calls | every day |
| Frontiers | all open research topics of the journals under `frontiers` | every day, whole lists once a week |
| MDPI | special issues of the journals under `mdpi` (titles and deadlines only) | every day |
| Springer Nature, BMC, Nature Portfolio | all open collections of the 490 journals under `springer_nature`. Nature Reviews journals are left out, because they usually invite their authors | every day |
| Cambridge University Press, JMIR Publications | calls of the journals under `cambridge` and `jmir` | every day |
| [McMaster Institute for Research on Aging](https://mira.mcmaster.ca/resources/calls-for-papers/) | its list of calls on aging from Oxford, Springer Nature, Cell Press and others | every day |
| BMJ, Sage, APA, Elsevier, Wiley, Oxford, PLOS and others | single calls in `data/manual_calls.json` | by hand |

BMJ, Sage, APA, Elsevier, Wiley and Oxford do not let programs read their pages, so their calls do not renew by themselves. On the page, every call says when it was confirmed, or that it was found by web search and still needs checking.

**How the list stays up to date**

- Every publisher is read every day at 04:17 UTC. At 11:47 UTC, a second start reads again whatever did not answer the first time.
- A call disappears on the day after its deadline, or as soon as its journal no longer lists it. Deadlines that editors move are updated every day for most publishers. For Frontiers, they are read again during the last five days before a deadline and every four to eight weeks.
- Frontiers has up to 40 pages of topics per journal. The first three pages are read every day, and the whole list once a week, a seventh of the journals each day. Topics whose deadline has passed but that still take papers are shown as "closing soon".
- If a list cannot be read, its known calls stay, with the date when they were last confirmed. The same happens if a publisher suddenly shows less than half of its calls, because its page has probably changed.
- A call that nobody has confirmed for 60 days is no longer shown. Without a deadline, the limit is 30 days. The web page applies this rule itself, so it also works if the updates stand still. It applies to calls added by hand as well.
- On Mondays, `python3 tools/update_calls.py --check` looks for problems: a publisher not read for more than three days, a list without an answer for more than two weeks, calls added by hand that are about to disappear, or a data file that stands still. If it finds one, the run is marked as failed, and GitHub sends an e-mail to the owner. The message is at the end of the run in the Actions tab.
- `python3 tools/test_update_calls.py` checks these rules without using the internet.

- **Which journals are checked:** edit `data/sources.json`.
- **Adding a call by hand:** add an entry to `data/manual_calls.json`. Use `"confirmed": true` if you saw it on the publisher's page, or `"via": "web search"` if not. Write the date of your check under `"checked"`. The call disappears by itself after its deadline, or 60 days after the check (30 days without a deadline). To keep it longer, check it again and change that date.
- Only titles, journals, deadlines, links and a few key words are stored, not the publishers' texts.

## Privacy

Up to 25 single words from the title, abstract and keywords, each in singular and plural, and the author names, are sent to Europe PMC. Cited DOIs are sent to Crossref. Both are public research databases. Manuscript files are read inside the browser and are never uploaded, and no word is taken from their main text. What a visitor enters is kept in the browser tab until it is closed, and Ronda itself stores nothing. GitHub hosts the site and [logs visitors' internet addresses for security](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages#data-collection). Visits and searches are counted with [GoatCounter](https://www.goatcounter.com/help/privacy), without cookies and without storing internet addresses. It learns which page was opened, the site a visitor came from, browser, system, screen width and country, and that a search was made, but not what was entered (`tally()` in `app.js`). The covers are loaded from the publishers' websites and the PDF reader, only when a PDF is uploaded, from cdnjs.cloudflare.com. These can see a visitor's internet address but nothing that is entered in Ronda.

## Limits

- Similar papers and group papers come from PubMed. The fewer of the journals closest in content are in PubMed, the less similar papers count. Fields outside PubMed rest on the word profiles.
- About 190 journals had too few recent titles for a word profile. They can still appear through similar papers, authors or references.
- "What it publishes most recently" shows the main topics of a journal's articles and reviews of the last 12 months. Until a journal has been checked, or if it published fewer than eight, the line shows its topics of all years and says so.
- About 10,400 journals are in the table, from all fields. About 6,200 of them were added on 31 December 2026 and start with a small handicap, 0.2 points in the priority fields and 0.5 in others, or 0.3 if fewer than a quarter of the 20 best journals are in the priority fields. They also do not decide how telling a word is. Without these two rules, results for the priority fields got a little worse. Others can be named at the end of a list, but without details. The weekly update does not add journals. To add some from all fields, run `python3 tools/update_journals.py --grow`, then `python3 tools/update_words.py`.

## Copies and changes

This repository is the complete copy of Ronda. To change something, edit a file here (pencil icon) or upload a new version. The page is updated within a few minutes.

## Files

`index.html` and `style.css` are the page, `zh.html` and `impact-zh.html` the Chinese versions of `index.html` and `impact.html`. Change a text in both languages: in the pages side by side, in the scripts inside `say(English, Chinese)`. The Chinese pages are a translation only: same search, same results. Everything about single journals and calls stays in English. Further files: `cards.js` the turning journal covers, `app.js` the behaviour, `engine.js` the matching, `reader.js` reads Word and PDF files and finds the parts of a manuscript, `logo/` holds the logo. Journal covers remain the property of their owners.
