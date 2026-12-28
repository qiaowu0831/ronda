/* Ronda: matching engine.
 * Everything runs in the visitor's browser. Similar papers and papers by the authors
 * are looked up live in Europe PMC, cited DOIs in Crossref. Both are public databases
 * that need no key and have no daily limit. Everything about the journals comes with
 * the site: details in data/journals.json, word profiles in data/words.json, open
 * calls in data/calls.json.
 */
"use strict";

const Engine = (() => {
  /* Weights were checked on 120 recent papers from 15 fields (see README).
   * "impact" is set by the slider on the page. */
  const W = { papers: 1, content: 1, group: 1.1, cited: 0.4, call: 0.15 };
  const IMPACT_MAX = 1.5;          // weight of impact when the slider is at "aim high" (grows with its square)
  const REVIEW_ONLY = /^(annual review|nature reviews|trends in|current opinion)|\breviews?$/i;
  const CLOSE = 0.4;               // content match from which it is given as a reason
  const PAPERS = 100, PAPER_YEARS = 10, GROUP_YEARS = 5, WORDS = 25;

  class ApiError extends Error {
    constructor(kind, message) { super(message); this.kind = kind; }
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* ---------- small helpers ---------- */
  const fold = s => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const norm = s => fold(s).replace(/[^a-z0-9]/g, "");
  const nameKey = s => norm((s || "").replace(/\(.*?\)/g, "").replace(/^the /i, "").replace(/&/g, "and"));
  const plain = s => (s || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
  const issns = s => (s || "").match(/\d{4}-\d{3}[\dX]/g) || [];
  const add = (map, k, v) => map.set(k, (map.get(k) || 0) + v);
  const push = (map, k, v) => (map.get(k) || map.set(k, []).get(k)).push(v);
  const scale = (map, f = x => x) => {
    const m = Math.max(0, ...map.values());
    return new Map([...map].map(([k, v]) => [k, m ? f(v) / f(m) : 0]));
  };
  const today = () => new Date().toLocaleDateString("en-CA");
  const yearsAgo = n => `${new Date().getFullYear() - n}-01-01`;

  /* ---------- the journal table ---------- */
  const journals = new Map(), byIssn = new Map();
  let topicNames = {};
  function setJournals(data) {
    topicNames = data.topics;
    for (const [id, name, issn, impact, checked, publisher, home, apc, doaj, topics] of data.journals) {
      journals.set(id, { id, name, impact, publisher, home, apc, doaj: !!doaj, topics });
      for (const i of issns(issn)) byIssn.set(i, id);
    }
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
  function contentMatch(title, abstract) {
    const n = new Map(), q = [], out = new Map();
    for (const w of profileWords(`${title} ${title} ${title} ${abstract}`)) if (wordAt.has(w)) add(n, wordAt.get(w), 1);
    for (const [i, c] of n) q[i] = Math.sqrt(c) * wordWeight[i];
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
  async function europePmc(query, size, signal) {
    const d = await ask("https://www.ebi.ac.uk/europepmc/webservices/rest/search?" +
      new URLSearchParams({ query: `${query} AND SRC:MED ${NOT_PAPERS}`, format: "json", pageSize: size, resultType: "lite" }), signal);
    return d && ((d.resultList || {}).result || []).map(x => ({
      title: plain(x.title), year: Number(x.pubYear) || "", authors: x.authorString || "", journalName: x.journalTitle || "",
      url: x.doi ? `https://doi.org/${x.doi}` : `https://europepmc.org/article/MED/${x.id}`, journal: journalOf(issns(x.journalIssn))
    }));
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
    "them they our your more most many much some any all both each other another new novel recent research study studies include using used use " +
    "based approach role results methods conclusions background objective findings suggest after before further event events type types change changes health human disease diseases outcome outcomes factor factors associated association associations analysis data long term short challenge challenges impact impacts level levels").split(" "));
  function tokens(text) {
    return fold(text).replace(/ageing/g, "aging").split(/[^a-z-]+/).map(w => w.replace(/^-+|-+$/g, ""))
      .filter(w => w.length > 3 && !STOP.has(w))
      .map(w => w.replace(/ies$/, "y").replace(/([^sui])s$/, "$1"));
  }
  const SHORT_CALL = 0.88;
  function matchCalls(calls, title, abstract) {
    const today = new Date().toLocaleDateString("en-CA");
    const live = calls.filter(c => !c.deadline || c.deadline >= today);
    const docs = live.map(c => {
      const v = new Map();
      for (const w of tokens(c.title)) v.set(w, (v.get(w) || 0) + 2);
      (c.terms || []).forEach((w, i) => { for (const t of tokens(w)) v.set(t, (v.get(t) || 0) + 1.2 - i * 0.025); });
      return v;
    });
    const df = new Map();
    for (const v of docs) for (const w of v.keys()) df.set(w, (df.get(w) || 0) + 1);
    const idf = w => Math.log((live.length + 1) / ((df.get(w) || 0) + 0.5));
    const q = new Map();
    for (const w of tokens(title)) q.set(w, (q.get(w) || 0) + 2);
    for (const w of tokens(abstract)) q.set(w, (q.get(w) || 0) + 1);
    const vec = v => new Map([...v].map(([w, n]) => [w, Math.log1p(n) * idf(w)]));
    const len = v => Math.sqrt([...v.values()].reduce((s, x) => s + x * x, 0)) || 1;
    // Some calls are known by their title only. Without a minimum length two shared words would lift them above calls described in full.
    const vecs = docs.map(vec), lens = vecs.map(len);
    const full = lens.filter((x, i) => (live[i].terms || []).length >= 20).sort((a, b) => a - b), least = SHORT_CALL * (full[full.length >> 1] || 0);
    const Q = vec(q), ql = len(new Map([...Q].filter(([w]) => df.has(w))));
    return live.map((c, i) => {
      const D = vecs[i];
      let dot = 0;
      const shared = [];
      for (const [w, x] of D) if (Q.has(w)) { dot += x * Q.get(w); shared.push([x * Q.get(w), w]); }
      // One shared word is not a match. Two are only if both stand in the title of the call.
      const inTitle = shared.length === 2 && (t => shared.every(s => t.includes(s[1])))(tokens(c.title));
      return { ...c, match: shared.length > 2 || inTitle ? dot / (Math.max(lens[i], least) * ql) : 0, shared: shared.sort((a, b) => b[0] - a[0]).slice(0, 4).map(s => s[1]) };
    }).sort((a, b) => b.match - a.match);
  }

  /* ---------- papers like this one ----------
   * The most telling words of the manuscript are looked up in PubMed records, through
   * Europe PMC. Only these single words are sent, never the text. */
  const FILLER = new Set(("additional again against although among analyses analyzed assess assessed associate assessment available being better both cohort " +
    "cohorts common compare compared comparison considered consistent contribute control controls current currently demonstrate demonstrated " +
    "describe despite develop developed developing development differ difference differences different distinct examine examined examines examining " +
    "early evaluate evaluated evidence explore explored following further furthermore future greater group groups higher highest however identified " +
    "identify impact implications important improve increase increased increasing independent indicate indicated individual individuals investigate " +
    "investigated investigates known large larger later less level levels like likely limited little long lower main major measure measured measures " +
    "model models multiple number observed obtained occur only overall participants particularly patients people performed population possible " +
    "potential predict predicted present previous primary probing promising promote provide provided provides question rates recently reduced " +
    "related relate relationship relationships relative relevant remain remains reported reports respectively samples sample score scores seven " +
    "several show showed shown significant significantly similar since single size small specific still strong stronger strongly studied support " +
    "suggested suggesting tested testing third three through thus time today together total toward trained treatment trial typically underlying " +
    "understand understanding unique unknown useful value values various versus well whereas whether while widely will work world year years yield").split(" "));
  let common = { size: 0, df: new Map() };
  /* The texts of the open calls show which words are common in research and which are telling.
   * Only Frontiers and Springer Nature are used: the search was tested with them, and lists of
   * bare titles from other publishers would tilt the counts. */
  function setCommon(calls) {
    const df = new Map();
    calls = calls.filter(c => (c.publisher === "Frontiers" || c.publisher === "Springer Nature") && !/^the McMaster/.test(c.via || ""));
    for (const c of calls)
      for (const w of new Set(fold([c.title, ...(c.terms || [])].join(" ")).split(/[^a-z0-9]+/))) df.set(w, (df.get(w) || 0) + 1);
    common = { size: calls.length, df };
  }
  function tellingWords(title, abstract) {
    const n = new Map();
    for (const w of fold(`${title || ""} ${title || ""} ${abstract || ""}`).split(/[^a-z0-9]+/))
      if (w.length > 3 && /[a-z]{3}/.test(w) && !STOP.has(w) && !FILLER.has(w)) n.set(w, (n.get(w) || 0) + 1);
    const score = ([w, c]) => Math.sqrt(c) * Math.log(1 + (common.size || 1) / (1 + (common.df.get(w) || 0)));
    return [...n].sort((a, b) => score(b) - score(a) || (a[0] < b[0] ? -1 : 1)).slice(0, WORDS).map(x => x[0]);
  }
  const anyOf = words => `(${words.map(w => `TITLE_ABS:"${w}"`).join(" OR ")})`;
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
    const own = norm(input.title).slice(0, 70), words = tellingWords(input.title, input.abstract);
    const content = contentMatch(input.title, input.abstract);
    if (words.length < 3 || !content.size) throw new ApiError("input", "This text is too short for a search. Please add the abstract.");
    onStep("content", "done", `${journals.size.toLocaleString("en-US")} journals compared by what they publish`);

    onStep("papers", "active", "Looking for papers like yours");
    const kind = input.kind === "review" ? ' AND PUB_TYPE:"Review"' : "";
    const main = europePmc(`${anyOf(words)} AND HAS_ABSTRACT:Y AND FIRST_PDATE:[${yearsAgo(PAPER_YEARS - 1)} TO ${today()}]${kind}`, PAPERS, signal);
    const authors = input.authors.length ? groupPapers(input.authors, words, own, signal) : null;
    const refs = input.dois.length ? citedJournals(input.dois, signal) : null;
    if (authors) { onStep("authors", "active", "Looking for papers by you and your coauthors"); authors.catch(() => {}); }
    if (refs) { onStep("cited", "active", "Checking the journals you cite"); refs.catch(() => {}); }

    const papers = ((await main) || []).filter(p => !sameTitle(p.title, own));
    const trust = pubMedTrust(content), answered = !!(await main), papersBy = new Map(), unlisted = new Map(), match = new Map();
    papers.forEach((p, i) => {
      if (!p.journal) return p.journalName && add(unlisted, p.journalName, 1);
      add(match, p.journal, 1 / Math.sqrt(1 + i));
      push(papersBy, p.journal, p);
    });
    onStep("papers", "done", answered ? `${papers.length} papers like yours in ${papersBy.size + unlisted.size} journals${trust < 0.3 ? ", which count little here because PubMed hardly covers your field" : ""}` : "Europe PMC did not answer, so papers like yours are missing");

    const cited = refs && await refs, group = authors && await authors;
    if (refs) onStep("cited", "done", cited ? `${[...cited.values()].reduce((a, b) => a + b, 0)} cited papers recognised` : "Crossref did not answer, so cited journals are missing");
    if (authors) onStep("authors", "done", group ? `Recent papers found for ${group.people.filter(p => p.papers).length} of ${group.people.length} authors` : "Europe PMC did not answer, so papers by your group are missing");
    return { input, content, trust, papersBy, match: scale(match, Math.sqrt), cited: cited || new Map(), count: papers.length,
      people: group ? group.people : [], groupPapers: group ? group.papers : [], missing: !answered || (refs && !cited) || (authors && !group),
      unlisted: [...unlisted].sort((a, b) => b[1] - a[1]).map(x => x[0]) };
  }

  /* Pure function: re-run whenever the slider, the filters or the authors change. */
  function rank(state, { aim = 0.65, minImpact = 0, calls = [] } = {}) {
    const callsBy = new Map(), group = new Map(), groupBy = new Map();
    for (const c of calls) for (const n of c.journals || []) push(callsBy, nameKey(n), c);
    for (const p of state.groupPapers) {
      const by = p.by.filter(x => x.on);
      if (!p.journal || !by.length) continue;
      const sure = by.length === 1 ? Math.min(p.sure, 0.7) : p.sure;
      add(group, p.journal, sure);
      if (sure > 0.5) push(groupBy, p.journal, { ...p, names: by.map(x => x.name) });
    }
    const f = { group: scale(group, Math.log1p), cited: scale(state.cited, Math.sqrt) };
    const papers = W.papers * state.trust, max = papers + W.content + (group.size ? W.group : 0) + (state.cited.size ? W.cited : 0);
    let rows = [];
    for (const id of new Set([...state.match.keys(), ...state.content.keys(), ...group.keys(), ...state.cited.keys()])) {
      const j = journals.get(id);
      if (!j || (state.input.kind !== "review" && REVIEW_ONLY.test(j.name))) continue;      // some journals take reviews only
      const content = state.content.get(id) || 0;
      if (content < CLOSE && !state.papersBy.has(id) && !groupBy.has(id) && !state.cited.has(id)) continue;      // nothing to show as a reason
      const fit = papers * (state.match.get(id) || 0) + W.content * content + W.group * (f.group.get(id) || 0) + W.cited * (f.cited.get(id) || 0);
      const open = (callsBy.get(nameKey(j.name)) || []).sort((a, b) => b.match - a.match);
      rows.push({
        id, name: j.name, publisher: j.publisher, impact: j.impact, fit: fit / max, close: content >= CLOSE,
        score: fit + IMPACT_MAX * aim * aim * Math.min(1, Math.log1p(j.impact) / Math.log(31)) + (open.length ? W.call * Math.min(1, open[0].match * 3) : 0),
        similar: state.papersBy.get(id) || [], group: groupBy.get(id) || [], citedCount: state.cited.get(id) || 0,
        topics: j.topics.map(t => topicNames[t]), calls: open, doaj: j.doaj, apc: j.apc, home: j.home
      });
    }
    const best = Math.max(...rows.map(r => r.fit), 0.0001);
    for (const r of rows) r.relative = r.fit / best;
    rows = rows.filter(r => r.relative >= 0.2);
    // "Typical" impact: the fit-weighted middle of the best matching journals.
    const byFit = [...rows].sort((a, b) => b.fit - a.fit).slice(0, 25).sort((a, b) => a.impact - b.impact);
    const half = byFit.reduce((s, r) => s + r.fit, 0) / 2;
    let run = 0, typical = byFit.length ? byFit[byFit.length - 1].impact : 0;
    for (const r of byFit) { run += r.fit; if (run >= half) { typical = r.impact; break; } }
    for (const r of rows) r.tier = r.impact >= typical * 1.35 ? "ambitious" : r.impact <= typical * 0.75 ? "safe" : "realistic";
    rows = rows.filter(r => r.impact >= minImpact).sort((a, b) => b.score - a.score);
    return { rows, typical };
  }

  return { search, rank, matchCalls, parseAuthors, setCommon, setJournals, setWords, contentMatch, tellingWords, ApiError, nameKey, journals };
})();
