/* Ronda: matching engine.
 * Everything runs in the visitor's browser. Similar papers and papers by the authors
 * are looked up live in Europe PMC, cited DOIs in Crossref. Both are public databases
 * that need no key and have no daily limit. Everything else comes with the site:
 * journal details in data/journals.json, their topics of the last 12 months in
 * data/recent.json, word profiles in data/words.json, the weights of topic words in
 * data/topics.json, open calls in data/calls.json.
 */
"use strict";

/* The pages exist in English and Chinese. Every text in the scripts stands in both: say(English, Chinese). */
const ZH = document.documentElement.lang.startsWith("zh");
const say = (en, zh) => ZH ? zh : en;

const Engine = (() => {
  /* Weights were checked on 120 recent papers from 15 fields (see README). Order chosen by
   * Qiao Wu: similar papers and journal content count most, then the coauthors' journals,
   * then the cited journals. "impact" is set by the slider on the page. */
  const W = { papers: 1, content: 1, group: 0.7, cited: 0.4, call: 0.15 };
  const PRIORITY = 0.25, LATE = 0.3; // see setPriority
  const IMPACT_MAX = 1.5;          // weight of impact when the slider is at "aim high" (grows with its square)
  const REVIEW_ONLY = /^(annual review|nature reviews|trends in|current opinion)|\breviews?$/i;
  const WIDE_TOP = 3;              // interdisciplinary journals have a list of their own, in which their three closest papers count
  const LEAST = 0.2;               // specialized journals with a lower match are not suggested, others not listed under a level of impact
  const TIER = { impact: 0.6, match: 0.4 };   // order of the ambitious, realistic and safe journals of both kinds
  const CLOSE = 0.4;               // content match from which it is given as a reason
  const PAPERS = 200, VERY_CLOSE = 100, YEARS = 5, GROUP_YEARS = 5, WORDS = 25;
  const EACH_YEAR = 60, ANY_YEAR = 100, IN_JOURNAL = 100;   // papers asked for: from each of the last five years, from all of them, and from one journal
  const BAR = 0.6;                       // a paper is shown as related if it is at least this close, compared with the 100th closest of all journals (VERY_CLOSE)
  const PAIRS = 12, LONGEST = 7500;      // words that are asked for in pairs, and the longest question (in characters) Europe PMC is sent
  const PER_YEAR = 0.9;                  // newer papers count more: 10% less for every year of age

  class ApiError extends Error {
    constructor(kind, message) { super(message); this.kind = kind; }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* ---------- small helpers ---------- */
  const fold = s => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const norm = s => fold(s).replace(/[^a-z0-9]/g, "");
  const nameKey = s => norm((s || "").replace(/\(.*?\)/g, "").replace(/^the /i, "").replace(/&/g, "and"));
  const plain = s => (s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/<\/?[a-z][^<>]*>/gi, "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
  const issns = s => (s || "").match(/\d{4}-\d{3}[\dX]/g) || [];
  const add = (map, k, v) => map.set(k, (map.get(k) || 0) + v);
  const push = (map, k, v) => (map.get(k) || map.set(k, []).get(k)).push(v);
  const scale = (map, f = x => x) => {
    const m = Math.max(0, ...map.values());
    return new Map([...map].map(([k, v]) => [k, m ? f(v) / f(m) : 0]));
  };
  const today = () => new Date().toLocaleDateString("en-CA");
  const yearsAgo = n => `${new Date().getFullYear() - n}-01-01`;
  const daysBack = years => { const d = new Date(); d.setFullYear(d.getFullYear() - years); return d.toLocaleDateString("en-CA"); };

  /* ---------- the journal table ---------- */
  const journals = new Map(), byIssn = new Map();
  let topicNames = {}, wide = [];
  function setJournals(data) {
    topicNames = data.topics;
    for (const [id, name, issn, impact, checked, publisher, home, apc, doaj, topics, , late = 0] of data.journals) {
      journals.set(id, { id, name, issns: issns(issn), impact, publisher, home, apc, doaj: !!doaj, topics, late });   // late: handicap of journals that were added later
      for (const i of issns(issn)) byIssn.set(i, id);
    }
    const names = new Map([...journals.values()].map(j => [j.name, j]));
    wide = WIDE.map(l => l.map(n => names.get(n)).filter(Boolean));
    for (const j of wide.flat()) j.wide = true;
  }
  /* Journals that publish in many fields, in five groups that get one question each. Their word profile fits no manuscript well,
   * so they are judged by the papers closest to the manuscript that they published in the last five years. */
  const WIDE = [
    ["Scientific Reports", "PLoS ONE"],
    ["Nature Communications", "Science Advances", "Advanced Science", "Proceedings of the National Academy of Sciences"],
    ["Nature", "Science", "PNAS Nexus", "National Science Review", "The Innovation"],
    ["Heliyon", "iScience", "PeerJ", "Royal Society Open Science", "Humanities and Social Sciences Communications"],
    ["Research", "Science Bulletin", "Journal of Advanced Research", "Annals of the New York Academy of Sciences",
      "Philosophical Transactions of the Royal Society B: Biological Sciences", "Proceedings of the Royal Society B: Biological Sciences"]
  ];
  /* Journals of the priority fields (data/first.json). Journals that were added later have a handicap, which protects the results
   * in these fields. If fewer than a quarter of the 20 best journals are priority journals, it is at most LATE. */
  let priority = new Set();
  function setPriority(ids) { priority = new Set(ids); }
  /* Main topics of the papers of the last 12 months (data/recent.json, tools/update_recent.py). */
  const recent = new Map();
  function setRecent(data) {
    for (const [id, [, topics]] of Object.entries(data.journals)) if (topics.length) recent.set(Number(id), topics.map(t => data.topics[t]).filter(Boolean));
  }
  /* Word profiles: the words each journal uses more often in its titles than other journals
   * do (data/words.json, tools/update_words.py). They cover every field, also those that
   * PubMed does not, and are compared with the manuscript inside the browser. */
  const profiles = new Map();
  let inPubMed = new Set();
  let wordAt = new Map(), wordWeight = [];
  function setWords(data) {
    wordAt = new Map(data.words.split(" ").map((w, i) => [w, i]));
    wordWeight = data.weights;
    inPubMed = new Set(data.pubmed);
    for (const [id, flat] of Object.entries(data.journals)) profiles.set(Number(id), flat);
  }
  const SKIP = new Set(("the and for with from that this these those are was were been have has had not but can may will into onto over under between among within " +
    "without across about their there where when which who what how why also than then them they our your more most many much some any all both " +
    "each other another using based via during after before case study analysis effect effects role new use review").split(" "));
  const profileWords = text => fold(text.replace(/<[^>]+>/g, " ")).split(/[^a-z0-9]+/).filter(w => w.length > 2 && !SKIP.has(w) && /[a-z]{2}/.test(w))
    .map(w => w.replace(/ies$/, "y").replace(/([^sui])s$/, "$1").replace("ageing", "aging"));
  /* How often the manuscript uses each word. Words of the title count several times. If the whole manuscript
   * was uploaded, its parts are added as a supplement: each counts like a text of about 22 words, however
   * long it is, so that title and abstract keep about 70% of the weight. Methods and results are left out,
   * because they did not improve the matches in tests. The parts are only used here in the browser: for the journals'
   * content and the open calls, never for the questions to Europe PMC. */
  const MORE = { keywords: 0.15, references: 0.15, introduction: 0.15, discussion: 0.15 }, PART = 150;
  function countIn(input, split, titleTimes) {
    const n = new Map();
    for (const w of split(input.title)) add(n, w, titleTimes);
    for (const w of split(input.abstract)) add(n, w, 1);
    for (const [part, share] of Object.entries(MORE)) {
      const words = share && input.parts && input.parts[part] ? split(input.parts[part]) : [];
      for (const w of words) add(n, w, share * PART / Math.max(words.length, 25));
    }
    return n;
  }
  function contentMatch(input) {
    const q = [], out = new Map();
    for (const [w, c] of countIn(input, profileWords, 3)) if (wordAt.has(w)) q[wordAt.get(w)] = Math.sqrt(c) * wordWeight[wordAt.get(w)];
    for (const [id, flat] of profiles) {
      let s = 0;
      for (let i = 0; i < flat.length; i += 2) if (q[flat[i]]) s += q[flat[i]] * flat[i + 1];
      if (s && journals.has(id)) out.set(id, s);
    }
    return scale(out);
  }
  /* Similar papers come from PubMed. The fewer of the journals closest in content are in
   * PubMed, the less they count: fully from about a third on, not at all below a tenth. */
  function pubMedTrust(content) {
    const near = [...content].sort((a, b) => b[1] - a[1]).slice(0, 30), sum = l => l.reduce((s, x) => s + x[1], 0);
    return Math.max(0, Math.min(1, (sum(near.filter(x => inPubMed.has(x[0]))) / (sum(near) || 1) - 0.1) / 0.25));
  }
  const journalOf = list => byIssn.get(list.find(i => byIssn.has(i)));

  /* ---------- asking the databases ----------
   * Both are now and then busy for a moment, so each question is repeated a few
   * times. Returns null when there is no answer in time. */
  const cache = new Map();
  async function ask(url, signal, patience = 20000) {
    if (cache.has(url)) return cache.get(url);
    const until = Date.now() + patience;
    for (let attempt = 0; attempt < 4 && Date.now() < until - 500; attempt++) {
      const limit = new AbortController(), stop = () => limit.abort(), timer = setTimeout(stop, Math.min(12000, until - Date.now()));
      if (signal) signal.addEventListener("abort", stop);
      try {
        const res = await fetch(url, { signal: limit.signal });
        if (res.ok) {
          const data = await res.json();
          cache.set(url, data);
          return data;
        }
      } catch (e) { /* try again */ } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", stop);
      }
      if (signal && signal.aborted) throw new DOMException("Stopped", "AbortError");
      const pause = 700 * (attempt + 1);
      if (Date.now() + pause < until) await sleep(pause);
    }
    return null;
  }
  const NOT_PAPERS = 'NOT PUB_TYPE:("Retracted Publication" OR "Retraction of Publication" OR "Editorial" OR "Comment" OR "News" OR "Published Erratum")';
  const pmcAddress = (query, size, detail) => "https://www.ebi.ac.uk/europepmc/webservices/rest/search?" +
    new URLSearchParams({ query: `${query} AND SRC:MED ${NOT_PAPERS}`, format: "json", pageSize: size, resultType: detail });
  /* With detail "core" the answer contains the abstracts, with "lite" only titles. */
  async function europePmc(query, size, signal, detail = "lite") {
    const d = await ask(pmcAddress(query, size, detail), signal);
    return d && ((d.resultList || {}).result || []).map(x => {
      const j = (x.journalInfo || {}).journal || {};
      return {
        id: x.id, title: plain(x.title), abstract: x.abstractText || "", date: x.firstPublicationDate || "", year: Number(x.pubYear) || "", authors: x.authorString || "",
        journalName: x.journalTitle || j.medlineAbbreviation || j.title || "", journal: journalOf(issns(x.journalIssn || `${j.issn} ${j.essn}`)),
        url: x.doi ? `https://doi.org/${x.doi}` : `https://europepmc.org/article/MED/${x.id}`
      };
    });
  }

  /* ---------- authors ---------- */
  function parseAuthors(text) {
    if (!text) return [];
    let t = text.replace(/\r/g, "").replace(/[\u00b9\u00b2\u00b3\u2070-\u209f*†‡§¶#]/g, "").replace(/\d+/g, "");
    const semi = t.includes(";");
    const parts = t.split(semi ? /[;\n]/ : /,|\n|\band\b|&/);
    const drop = /^(ph\.?d|m\.?d|m\.?p\.?h|m\.?s\.?c?|b\.?s\.?c?|dr|prof|jr|sr|mba|rn)\.?$/i;
    const seen = new Set(), out = [];
    for (let p of parts) {
      p = p.replace(/\b(dr|prof)\.\s*/i, "").replace(/\s+/g, " ").trim().replace(/^[,.\s]+|[,\s]+$/g, "");
      if (semi && /^[^,]+,\s*[^,]+$/.test(p)) { const [l, f] = p.split(","); p = `${f.trim()} ${l.trim()}`; }
      if (!p || drop.test(p) || !/\s/.test(p) || p.length > 60) continue;
      if (seen.has(norm(p))) continue;
      seen.add(norm(p));
      out.push(p);
    }
    return out.slice(0, 40);
  }
  const surname = name => fold(name.replace(/-/g, " ").replace(/[^\p{L}\s']/gu, " ")).trim().split(/\s+/);
  /* PubMed lists "Raffington L", so names are compared by surname and first initial. */
  function initialKey(name) {
    const t = name.trim().split(/\s+/), at = t.findIndex((x, i) => i > 0 && /^(van|von|der|den|de|del|della|di|da|dos|la|le|ter|ten|al|el|bin|ibn)$/i.test(x));
    const last = t.slice(at > 0 ? at : -1).join(" ");
    return `${surname(last).join(" ")} ${fold(t[0])[0]}`;
  }
  function authorQuery(name) {
    const t = name.trim().replace(/"/g, "").split(/\s+/), at = t.findIndex((x, i) => i > 0 && /^(van|von|der|den|de|del|della|di|da|dos|la|le|ter|ten|al|el|bin|ibn)$/i.test(x));
    const last = t.slice(at > 0 ? at : -1).join(" "), given = t.slice(0, at > 0 ? at : -1).map(x => x.replace(/\./g, ""));
    if (given[0].length > 1) return `AUTH:"${last} ${given[0]}"`;
    return `(AUTH:"${last} ${given.join(" ")}" OR AUTH:"${last} ${given.map(x => x[0]).join("")}")`;
  }
  const listed = authors => new Set(authors.replace(/\.$/, "").split(", ").map(a => {
    const t = a.split(" ");
    return t.length > 1 ? `${surname(t.slice(0, -1).join(" ")).join(" ")} ${fold(t[t.length - 1])[0]}` : "";
  }).filter(Boolean));

  /* Papers by the listed authors that touch the subject of the manuscript. Many researchers
   * share a name. A paper is taken as certain if two listed authors are on it, and as likely
   * if it is tied to such a paper, or to most papers of the same author, by shared coauthors.
   * All others count little and are not shown. */
  async function groupPapers(names, words, own, signal) {
    const people = names.map(name => ({ name, key: initialKey(name), on: true, papers: 0 }));
    const found = await europePmc(`(${names.map(authorQuery).join(" OR ")}) AND ${anyOf(words)} AND FIRST_PDATE:[${yearsAgo(GROUP_YEARS)} TO ${today()}]`, 300, signal);
    if (!found) return null;
    const papers = found.filter(p => !sameTitle(p.title, own)).map(p => {
      const all = listed(p.authors);
      return { ...p, all, by: people.filter(x => all.has(x.key)) };
    }).filter(p => p.by.length);
    const keys = new Set(people.map(x => x.key)), near = new Set();
    for (const p of papers) {
      p.with = [...p.all].filter(a => !keys.has(a));
      p.sure = p.by.length > 1 ? 1 : 0.25;
      if (p.sure === 1 && p.all.size < 60) for (const a of p.with) near.add(a);
    }
    for (let grew = true; grew;) {
      grew = false;
      for (const p of papers) {
        if (p.sure > 0.5 || p.all.size >= 60) continue;
        const n = p.with.filter(a => near.has(a)).length;
        if (n >= 2 || (n && p.with.length <= 3)) { p.sure = 0.7; grew = true; }
      }
      if (grew) for (const p of papers) if (p.sure === 0.7) for (const a of p.with) near.add(a);
    }
    for (const x of people) {
      const mine = papers.filter(p => p.by.includes(x) && p.all.size < 60);
      let sets = [];
      if (mine.filter(p => p.sure < 0.5).length < 3) continue;
      for (const p of mine) {
        const ties = sets.filter(c => p.with.filter(a => c.names.has(a)).length >= 2);
        sets = [...sets.filter(c => !ties.includes(c)), { papers: [p, ...ties.flatMap(c => c.papers)], names: new Set([...p.with, ...ties.flatMap(c => [...c.names])]) }];
      }
      const largest = sets.sort((a, b) => b.papers.length - a.papers.length)[0];
      if (largest.papers.length >= 0.4 * mine.length) for (const p of largest.papers) p.sure = Math.max(p.sure, 0.7);
    }
    for (const p of papers) if (p.sure > 0.5) for (const x of p.by) x.papers++;
    return { people, papers };
  }

  /* ---------- open calls ---------- */
  const STOP = new Set(("the and for with from that this these those are was were been have has had not but can may will would could " +
    "should into onto over under between among within without across about their there where when which who what how why also such than then " +
    "them they our your more most many much some any all both each other another new novel recent research study studies include including using used use " +
    "based approach role results methods conclusions background objective findings suggest after before further event events type types change changes health human disease diseases outcome outcomes factor factors associated association associations analysis data long term short challenge challenges impact impacts level levels").split(" "));
  /* Keep in step with words() in tools/update_related.py. */
  const callTokens = text => fold((text || "").replace(/<[^>]+>/g, " ")).replace(/ageing/g, "aging").split(/[^a-z0-9]+/)
    .filter(w => w.length > 2 && !STOP.has(w) && !topicSkip.has(w) && /[a-z]{2}/.test(w)).map(stem);
  /* Which words belong together, such as "pace of aging" and "epigenetic clock" (data/related.json, made by
   * tools/update_related.py). Every word is a list of numbers, and the sum of a text's words describes its subject. */
  let related = null;
  function setRelated(data) {
    const raw = atob(data.vectors), size = data.size, at = new Map(data.words.split(" ").map((w, i) => [w, i])), table = new Float32Array(at.size * size);
    for (let i = 0, k = 0; i < at.size; i++) {
      const unit = 2 ** (raw.charCodeAt(k++) / 8 + data.least);
      for (let j = 0; j < size; j++) table[i * size + j] = (raw.charCodeAt(k++) << 24 >> 24) * unit;
    }
    related = { size, at, table };
    callWords = null;
  }
  /* The subject of a text, from its words and their counts, as a list of numbers of length 1. */
  function subject(counts, out = new Float32Array(related.size), from = 0) {
    const { size, at, table } = related;
    let len = 0;
    for (const [w, n] of counts) {
      const i = at.get(w);
      if (i !== undefined) for (let j = 0, x = Math.log1p(n); j < size; j++) out[from + j] += x * table[i * size + j];
    }
    for (let j = 0; j < size; j++) len += out[from + j] ** 2;
    if (len) for (let j = 0, x = Math.sqrt(len); j < size; j++) out[from + j] /= x;
    return out;
  }
  const SHORT_CALL = 0.75, SUBJECT = 0.3, CLOSE_CALL = 0.3, LOOSE_CALL = 0.1;
  /* A call is shown until its deadline, and only while somebody has seen it open lately: within 60 days,
   * or 30 if it has no deadline. This also holds when the daily update stands still (KEEP_DAYS in tools/update_calls.py). */
  function openCalls(calls, now = new Date()) {
    const day = n => new Date(now - n * 864e5).toLocaleDateString("en-CA"), today = day(0), month = day(30), twoMonths = day(60);
    return calls.filter(c => (!c.deadline || c.deadline >= today) && (!c.checked || c.checked >= (c.deadline ? twoMonths : month)));
  }
  /* Finds the journals of every call in the journal table, once, so that the calls above the list and the calls at a journal
   * cannot differ. Calls and table can write the same journal differently ("names", worked out by link_names() in
   * tools/update_calls.py). "journals" then holds the names of the table, "ids" their numbers, or 0 for journals that are not in it. */
  function linkCalls(calls, names = {}) {
    const byName = new Map();
    for (const j of journals.values()) { const k = nameKey(j.name); if (k && !byName.has(k)) byName.set(k, j.id); }
    for (const c of calls) {
      const found = new Map();
      for (const n of c.journals) {
        const id = Object.hasOwn(names, n) ? names[n] : byName.get(nameKey(n)), j = journals.get(id);
        found.set(j ? j.name : n, j ? id : 0);
      }
      c.called = c.journals;
      c.journals = [...found.keys()];
      c.ids = [...found.values()];
    }
  }
  /* Which open calls use which words, and how much. This is the same for every search, so it is worked out once. */
  let callWords = null;
  function readCalls(calls) {
    const day = new Date().toDateString();
    if (callWords && callWords.calls === calls && callWords.day === day) return callWords;
    const live = openCalls(calls), uses = new Map(), stems = new Map(), n = live.length, subjects = related && new Float32Array(n * related.size);
    const words = w => { let s = stems.get(w); if (!s) stems.set(w, s = callTokens(w)); return s; };
    live.forEach((c, i) => {
      const counts = new Map();
      for (const w of callTokens(c.title)) add(counts, w, 2);
      (c.terms || []).forEach((w, k) => { for (const s of words(w)) add(counts, s, 1.2 - k * 0.025); });
      for (const [w, x] of counts) {
        let u = uses.get(w);
        if (!u) uses.set(w, u = { at: [], x: [] });
        u.at.push(i);
        u.x.push(x);
      }
      if (related) subject(counts, subjects, i * related.size);
    });
    const idf = w => Math.log((n + 1) / ((uses.has(w) ? uses.get(w).at.length : 0) + 0.5)), lens = new Float64Array(n);
    for (const [w, u] of uses) {
      const rare = idf(w);
      u.at.forEach((i, k) => { const x = u.x[k] = Math.log1p(u.x[k]) * rare; lens[i] += x * x; });
    }
    for (let i = 0; i < n; i++) lens[i] = Math.sqrt(lens[i]) || 1;
    // Some calls are known by their title only. Without a minimum length two shared words would lift them above calls described in full.
    const full = [...lens].filter((x, i) => (live[i].terms || []).length >= 20).sort((a, b) => a - b), least = SHORT_CALL * (full[full.length >> 1] || 0);
    return callWords = { calls, day, live, uses, idf, lens, least, subjects };
  }
  /* Open calls, best first. 70% of the match are shared words, where rare words count more, and 30% a related
   * subject. Every call with something in common is returned: people can often adapt a paper to a call.
   * "close" marks the ones that fit without that. */
  function matchCalls(calls, input) {
    const { live, uses, idf, lens, least, subjects } = readCalls(calls), counts = countIn(input, callTokens, 4), n = live.length;
    const score = new Float64Array(n), shared = Array.from({ length: n }, () => []), out = [];
    let size = 0;
    for (const [w, count] of counts) {
      const u = uses.get(w);
      if (!u) continue;
      const x = Math.log1p(count) * idf(w);
      size += x * x;
      u.at.forEach((i, k) => { score[i] += x * u.x[k]; shared[i].push([x * u.x[k], w]); });
    }
    const mine = related && subject(counts);
    for (let i = 0; i < n; i++) {
      let near = 0;
      if (mine) for (let j = 0, at = i * related.size; j < related.size; j++) near += mine[j] * subjects[at + j];
      const match = (1 - SUBJECT) * score[i] / (Math.max(lens[i], least) * (Math.sqrt(size) || 1)) + SUBJECT * Math.max(0, near);
      if (match > LOOSE_CALL) out.push({ ...live[i], match, close: match >= CLOSE_CALL && shared[i].length > 1, shared: shared[i].sort((a, b) => b[0] - a[0]).slice(0, 5).map(s => s[1]) });
    }
    return out.sort((a, b) => b.match - a.match);
  }

  /* ---------- papers like this one ----------
   * 1. The 25 most telling words of the manuscript are chosen: words that are frequent in it,
   *    rare elsewhere, and of the kind that authors put in titles (data/topics.json). This keeps
   *    "puberty" and drops "quantified".
   * 2. Europe PMC is asked for papers that contain at least two of the 12 best words, and for
   *    papers that contain any of the 25, where the best words count more. Only these single
   *    words are sent, never the text.
   * 3. The papers found are compared with the manuscript here in the browser, by title and
   *    abstract (BM25, a standard measure of text similarity, with the weights of step 1). */
  let topicWeight = new Map(), otherWeight = 7, topicSkip = new Set();
  function setTopics(data) {
    topicWeight = new Map(data.words.split(" ").map((w, i) => [w, data.weights[i]]));
    otherWeight = data.other;
    topicSkip = new Set(data.skip.split(" "));
  }
  const weightOf = w => topicWeight.has(w) ? topicWeight.get(w) : otherWeight;
  const stem = w => w.replace(/ies$/, "y").replace(/([^sui])s$/, "$1");
  /* Keep in step with words() in tools/update_topics.py. */
  const topicWords = text => fold((text || "").replace(/<[^>]+>/g, " ")).replace(/ageing/g, "aging").split(/[^a-z0-9]+/)
    .filter(w => w.length > 2 && !topicSkip.has(w) && /[a-z]{2}/.test(w));
  const countWords = (title, abstract) => countIn({ title, abstract }, text => topicWords(text).map(stem), 2);
  /* Each word comes with its singular and plural, because Europe PMC tells them apart. */
  function tellingWords(title, abstract) {
    const forms = new Map();
    for (const w of [...topicWords(title), ...topicWords(abstract)]) if (!(forms.get(stem(w)) || []).includes(w)) push(forms, stem(w), w);
    return [...countWords(title, abstract)].map(([word, n]) => ({ word, weight: Math.sqrt(n) * weightOf(word) }))
      .sort((a, b) => b.weight - a.weight || (a.word < b.word ? -1 : 1)).slice(0, WORDS)
      .map(x => ({ ...x, forms: x.word === "aging" ? ["aging", "ageing"] : [...new Set([...forms.get(x.word).slice(0, 2), x.word, /[^aeiou]y$/.test(x.word) ? x.word.slice(0, -1) + "ies" : x.word + "s"])].slice(0, 3) }));
  }
  const has = (x, n = 3) => `TITLE_ABS:(${x.forms.slice(0, n).join(" OR ")})`;
  const anyOf = words => `(${words.map(x => has(x)).join(" OR ")})`;
  const anyWeighted = words => `(${words.map(x => `${has(x)}^${(10 * x.weight / words[0].weight).toFixed(1)}`).join(" OR ")})`;
  const twoOf = words => `(${words.flatMap((x, i) => words.slice(0, i).map(y => `(${has(x, 2)} AND ${has(y, 2)})`)).join(" OR ")})`;
  const between = (from, to) => ` AND HAS_ABSTRACT:Y AND FIRST_PDATE:[${daysBack(from)} TO ${daysBack(to)}]`;
  /* The question for papers with at least two of the best words. "where" limits it to years or journals. */
  function pairs(words, where) {
    let n = PAIRS;
    while (n > 3 && pmcAddress(twoOf(words.slice(0, n)) + where, 100, "core").length > LONGEST) n--;
    return twoOf(words.slice(0, n)) + where;
  }
  const inJournals = list => ` AND (${list.flatMap(j => j.issns).map(i => `ISSN:"${i}"`).join(" OR ")})`;
  /* How close a paper is to the manuscript (BM25). The abstract is dropped afterwards to save memory. */
  function compare(papers, mine) {
    for (const p of papers) {
      const theirs = countWords(p.title, p.abstract), size = [...theirs.values()].reduce((a, b) => a + b, 0), k = 2 * (0.6 + 0.4 * size / 130);
      p.like = 0;
      for (const [w, c] of mine) if (theirs.has(w)) p.like += weightOf(w) * c / (c + 1.2) * theirs.get(w) / (theirs.get(w) + k);
      p.abstract = "";
    }
    return papers;
  }
  const age = p => Math.max(0, (Date.now() - (Date.parse(p.date) || Date.now() - 1.6e11)) / 3.156e10);
  const points = (p, best) => (p.like / best) ** 2 * PER_YEAR ** age(p);
  /* Europe PMC puts new papers first. Each of the last five years is therefore asked for on its own,
   * otherwise nine of ten papers would be from the last two years. */
  async function similarPapers(words, mine, kind, signal, tick) {
    const found = await Promise.all([...Array(YEARS).keys()].map(y => europePmc(pairs(words, between(y + 1, y) + kind), EACH_YEAR, signal, "core"))
      .concat(europePmc(anyWeighted(words) + between(YEARS, 0) + kind, ANY_YEAR, signal, "core")).map(tick));
    if (!found.some(x => x)) return null;
    const papers = compare([...new Map(found.flatMap(x => x || []).map(p => [p.id, p])).values()], mine), best = Math.max(0.0001, ...papers.map(p => p.like));
    for (const p of papers) { p.best = best; p.points = points(p, best); }
    return papers.sort((a, b) => b.points - a.points);
  }
  /* Papers in journals of many fields, which get their own questions (WIDE). */
  async function widePapers(words, mine, kind, signal, tick) {
    const found = await Promise.all(wide.map(list => europePmc(pairs(words, inJournals(list) + between(YEARS, 0) + kind), 100, signal, "core")).map(tick));
    return compare([...new Map(found.flatMap(x => x || []).map(p => [p.id, p])).values()], mine).filter(p => p.journal);
  }
  /* The closest papers inside single journals. They are only looked up for journals that are shown, and make the
   * list of related papers complete: the papers above are the closest of all journals together, so that a journal
   * with many papers on the topic may have only a few among them. */
  async function closest(state, ids, signal) {
    const todo = state.count ? ids.filter(id => !state.near.has(id) && journals.get(id).issns.length) : [];
    const work = async () => {
      for (let id; !state.tired && (id = todo.shift()) !== undefined;) {
        const l = await europePmc(pairs(state.words, inJournals([journals.get(id)]) + between(YEARS, 0) + state.kind), IN_JOURNAL, signal, "core");
        if (!l) { state.tired = true; return; }      // Europe PMC is busy: the list stays as it is
        show(state, compare(l, state.mine).filter(p => p.journal === id && !sameTitle(p.title, state.own)));
        state.near.add(id);
      }
    };
    await Promise.all([...Array(10)].map(work));
  }
  /* How close the three closest papers of each interdisciplinary journal are, compared with the ten closest papers found (0 to 1). */
  function judgeWide(papers) {
    const mean = (l, n) => l.sort((a, b) => b - a).slice(0, n).reduce((a, b) => a + b, 0) / n, by = new Map(), usual = mean(papers.map(p => p.like), 10) || 1;
    for (const p of papers) if (isWide(p)) push(by, p.journal, p.like * PER_YEAR ** (age(p) / 2));
    return new Map([...by].map(([id, l]) => [id, Math.min(1, mean(l, WIDE_TOP) / usual) ** 2]));
  }
  /* Adds papers to the lists that are shown, closest and newest first. */
  function show(state, papers) {
    const touched = new Set();
    for (const p of papers) {
      if (!p.journal || p.like < state.bar) continue;
      p.points = points(p, state.best);
      p.close = p.like >= state.bar / BAR;
      const l = state.similar.get(p.journal) || state.similar.set(p.journal, []).get(p.journal);
      if (!l.some(x => x.id === p.id)) l.push(p);
      touched.add(p.journal);
    }
    for (const id of touched) state.similar.get(id).sort((a, b) => b.points - a.points);
  }
  const FEW = "Humanities and Social Sciences Communications";      // few of its papers are in PubMed, so its content has to be enough
  const isWide = p => !!p.journal && journals.get(p.journal).wide === true;
  const sameTitle = (a, own) => own.length >= 20 && norm(a).slice(0, 70) === own;

  /* ---------- the search ---------- */
  async function citedJournals(dois, signal) {
    const cited = new Map();
    const d = await ask("https://api.crossref.org/works?" + new URLSearchParams({
      filter: dois.slice(0, 100).map(x => `doi:${x}`).join(","), rows: 100, select: "DOI,ISSN"
    }), signal);
    if (!d) return null;
    for (const x of d.message.items) { const j = journalOf(x.ISSN || []); if (j) add(cited, j, 1); }
    return cited;
  }

  async function search(input, { signal, onStep = () => {} } = {}) {
    const own = norm(input.title).slice(0, 70), words = tellingWords(input.title, input.abstract), mine = countWords(input.title, input.abstract);
    const content = contentMatch(input);
    if (words.length < 3 || !content.size) throw new ApiError("input", say("This text is too short for a search. Please add the abstract.", "可用于检索的英文内容太少，请补充英文摘要。"));
    onStep("content", "done", say(`${journals.size.toLocaleString("en-US")} journals compared ${input.parts ? "with your whole manuscript" : "by what they publish"}`,
      `已${input.parts ? "用整篇稿件" : "按发表内容"}比较 ${journals.size.toLocaleString("en-US")} 种期刊`));

    /* Every answer moves the counter, so that visitors see that something happens. */
    const questions = YEARS + 1 + wide.length;
    let answers = 0;
    const count = () => onStep("papers", "active", say(`Looking for papers like yours, ${answers} of ${questions} searches done`, `正在查找相似论文，已完成 ${answers}/${questions} 次检索`));
    const tick = question => question.then(x => { answers++; count(); return x; });
    count();
    const kind = input.kind === "review" ? ' AND PUB_TYPE:"Review"' : "";
    const main = similarPapers(words, mine, kind, signal, tick), others = widePapers(words, mine, kind, signal, tick);
    others.catch(() => {});   // a stopped search is reported by the first question
    const authors = input.authors.length ? groupPapers(input.authors, words, own, signal) : null;
    const refs = input.dois.length ? citedJournals(input.dois, signal) : null;
    if (authors) { onStep("authors", "active", say("Looking for papers by you and your coauthors", "正在查找你和合作者的论文")); authors.catch(() => {}); }
    if (refs) { onStep("cited", "active", say("Checking the journals you cite", "正在核对你引用的期刊")); refs.catch(() => {}); }

    /* The two kinds of journals are kept apart from here on: "papers" are in specialized journals, "inWide" in interdisciplinary ones. */
    const found = ((await main) || []).filter(p => !sameTitle(p.title, own)), papers = found.filter(p => !isWide(p)).slice(0, PAPERS);
    const every = [...new Map([...found, ...(await others)].filter(p => !sameTitle(p.title, own)).map(p => [p.id, p])).values()];
    const best = found.length ? found[0].best : 1, bar = found.length ? BAR * Math.min(...found.slice(0, VERY_CLOSE).map(p => p.like)) : Infinity, inWide = every.filter(p => isWide(p) && p.like >= bar);
    const trust = pubMedTrust(content), answered = !!(await main), papersBy = new Map(), unlisted = new Map(), match = new Map();
    for (const p of papers) {
      if (!p.journal) { if (p.journalName) add(unlisted, p.journalName, 1); continue; }
      add(match, p.journal, p.points);
      push(papersBy, p.journal, p);
    }
    onStep("papers", "done", answered ? say(`${papers.length} papers like yours in ${papersBy.size + unlisted.size} specialized journals and ${inWide.length} in ${new Set(inWide.map(p => p.journal)).size} interdisciplinary journals${trust < 0.3 ? ". Those in specialized journals count little here, because PubMed hardly covers your field" : ""}`,
      `在 ${papersBy.size + unlisted.size} 种专业期刊中找到 ${papers.length} 篇相似论文，在 ${new Set(inWide.map(p => p.journal)).size} 种综合性期刊中找到 ${inWide.length} 篇${trust < 0.3 ? "。专业期刊中的相似论文在此权重较低，因为 PubMed 很少收录你的领域" : ""}`)
      : say("Europe PMC did not answer, so papers like yours are missing", "Europe PMC 没有响应，因此缺少相似论文"));

    const cited = refs && await refs, group = authors && await authors;
    if (refs) onStep("cited", "done", cited ? say(`${[...cited.values()].reduce((a, b) => a + b, 0)} cited papers recognised`, `已识别 ${[...cited.values()].reduce((a, b) => a + b, 0)} 篇引用文献`)
      : say("Crossref did not answer, so cited journals are missing", "Crossref 没有响应，因此缺少你引用的期刊"));
    if (authors) onStep("authors", "done", group ? say(`Recent papers found for ${group.people.filter(p => p.papers).length} of ${group.people.length} authors`, `${group.people.length} 位作者中有 ${group.people.filter(p => p.papers).length} 位找到了近期论文`)
      : say("Europe PMC did not answer, so papers by your group are missing", "Europe PMC 没有响应，因此缺少你团队的论文"));
    const state = { words, mine, own, kind, best, bar, near: new Set(), similar: new Map(), input, content, trust, papersBy, nearest: judgeWide(every), inWide: new Set(inWide.map(p => p.journal)), match: scale(match, Math.sqrt), cited: cited || new Map(), count: papers.length,
      people: group ? group.people : [], groupPapers: group ? group.papers : [], missing: !answered || (refs && !cited) || (authors && !group),
      unlisted: [...unlisted].sort((a, b) => b[1] - a[1]).map(x => x[0]) };
    show(state, every);
    return state;
  }

  /* Pure function: re-run whenever the slider, the filters or the authors change. "special" and "wide" are the two lists,
   * "tiers" holds the ambitious, realistic and safe journals of both, and "rest" the journals that match too weakly, so
   * that a search for a journal can still show its match. */
  function rank(state, { aim = 0.65, minImpact = 0, calls = [] } = {}) {
    const callsBy = new Map(), group = new Map(), groupBy = new Map();
    for (const c of calls) for (const id of c.ids) if (id) push(callsBy, id, c);
    for (const p of state.groupPapers) {
      const by = p.by.filter(x => x.on);
      if (!p.journal || !by.length) continue;
      const sure = by.length === 1 ? Math.min(p.sure, 0.7) : p.sure;
      add(group, p.journal, sure);
      if (sure > 0.5) push(groupBy, p.journal, { ...p, names: by.map(x => x.name) });
    }
    const f = { group: scale(group, Math.log1p), cited: scale(state.cited, Math.sqrt) };
    const special = [], across = [], rest = [];
    for (const [id, j] of journals) {
      const content = state.content.get(id) || 0, reviews = state.input.kind !== "review" && REVIEW_ONLY.test(j.name);      // some journals take reviews only
      const reason = content >= CLOSE || state.papersBy.has(id) || state.inWide.has(id) || j.name === FEW && content >= 0.1 || groupBy.has(id) || state.cited.has(id);
      const fit = W.group * (f.group.get(id) || 0) + W.cited * (f.cited.get(id) || 0) + (j.wide
        ? W.papers * (state.nearest.get(id) || 0) : W.papers * state.trust * (state.match.get(id) || 0)) + W.content * content;
      const open = (callsBy.get(id) || []).sort((a, b) => b.match - a.match);
      (j.wide ? across : reason && !reviews ? special : rest).push({
        id, name: j.name, publisher: j.publisher, impact: j.impact, fit, close: content >= CLOSE, reviews, wide: !!j.wide, reason, few: j.name === FEW,
        late: j.late, score: fit - j.late + IMPACT_MAX * aim * aim * Math.min(1, Math.log1p(j.impact) / Math.log(31)) + (open.length && open[0].close ? W.call * Math.min(1, open[0].match * 2.5) : 0),
        similar: state.similar.get(id) || [], group: groupBy.get(id) || [], citedCount: state.cited.get(id) || 0,
        recent: recent.get(id) || [], topics: j.topics.map(t => topicNames[t]), calls: open, doaj: j.doaj, apc: j.apc, home: j.home
      });
    }
    /* The match of a journal is measured against the best journal of its own kind. In the tests, the journals that had really
     * published a paper reached a similar match in both lists (in the middle 67 and 74 of 100), so it can be compared across them. */
    const top = l => Math.max(0.0001, ...l.map(r => r.fit)), best = top(special), bestWide = top(across);
    for (const r of across) r.relative = r.fit / bestWide;
    for (const r of [...special, ...rest]) r.relative = Math.min(1, r.fit / best);
    // The interdisciplinary journals are few, so all of them are shown, those without any related paper last.
    for (const r of rest) r.weak = true;
    for (const r of special) r.weak = r.relative < LEAST;
    if (priority.size) {
      const first = special.filter(r => !r.weak).sort((a, b) => b.score + b.late - a.score - a.late).slice(0, 20);
      if (first.filter(r => priority.has(r.id)).length < PRIORITY * first.length) {
        for (const r of [...special, ...rest]) { const less = Math.min(r.late, LATE); r.score += r.late - less; r.late = less; }
      }
    }
    const listed = [...special, ...across].filter(r => !r.weak && r.reason);
    // "Typical" impact: the middle of the best matching journals of both lists, weighted by their match.
    const byFit = [...listed].sort((a, b) => b.relative - a.relative).slice(0, 25).sort((a, b) => a.impact - b.impact);
    const half = byFit.reduce((s, r) => s + r.relative, 0) / 2;
    let run = 0, typical = byFit.length ? byFit[byFit.length - 1].impact : 0;
    for (const r of byFit) { run += r.relative; if (run >= half) { typical = r.impact; break; } }
    for (const r of [...special, ...across]) r.tier = r.impact >= typical * 1.35 ? "ambitious" : r.impact <= typical * 0.75 ? "safe" : "realistic";
    const shown = l => l.filter(r => !r.weak && r.impact >= minImpact || !rest.push(r)).sort((a, b) => b.reason - a.reason || b.score - a.score), lists = { special: shown(special), wide: shown(across) }, tiers = {};
    for (const t of ["ambitious", "realistic", "safe"]) {
      const l = [...lists.special, ...lists.wide].filter(r => r.tier === t && r.reason && r.relative >= LEAST), size = r => Math.log(r.impact + 0.3);
      const low = Math.min(...l.map(size)), range = Math.max(...l.map(size)) - low || 1, value = r => TIER.impact * (size(r) - low) / range + TIER.match * (r.relative - r.late / best);
      tiers[t] = l.sort((a, b) => value(b) - value(a));
    }
    return { ...lists, tiers, rest, typical };
  }

  /* Journals whose name fits what was typed: "nature comm", "nat commun" or "pnas", best first. */
  function findJournals(text) {
    const q = fold(text).split(/[^a-z0-9]+/).filter(w => w && !/^(the|of|and|for|in|on)$/.test(w)), whole = nameKey(text), found = [];
    if (!q.length) return [];
    for (const j of journals.values()) {
      const words = fold(j.name).split(/[^a-z0-9]+/).filter(w => w && !/^(the|of|and|for|in|on)$/.test(w)), key = nameKey(j.name);
      let at = -1;
      const inOrder = q.every(w => (at = words.findIndex((x, i) => i > at && x.startsWith(w))) >= 0), first = words.map(w => w[0]).join("");
      const points = key === whole ? 6 : key.startsWith(whole) ? 5 : q.length === 1 && q[0].length > 2 && first === q[0] ? 4 : q.length === 1 && q[0].length > 3 && first.startsWith(q[0]) ? 3
        : inOrder ? 2 : q.every(w => words.some(x => x.startsWith(w))) ? 1 : 0;
      if (points) found.push({ j, points: points + 1 / (2 + words.length) });
    }
    return found.sort((a, b) => b.points - a.points || b.j.impact - a.j.impact).map(x => x.j);
  }

  return { search, closest, rank, matchCalls, findJournals, openCalls, linkCalls, parseAuthors, setJournals, setRecent, setWords, setTopics, setRelated, setPriority, contentMatch, tellingWords, ApiError, nameKey, journals };
})();
