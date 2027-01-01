/* Ronda: page logic. All outside text is inserted as text, never as HTML. */
"use strict";
{
  const $ = id => document.getElementById(id);
  const FIELDS = ["title", "abstract", "authors", "data", "refs", "kind"];
  const store = (area, key, value) => {
    try {
      if (value === undefined) return JSON.parse(area.getItem(key));
      area.setItem(key, JSON.stringify(value));
    } catch { /* storage may be switched off */ }
    return null;
  };

  /* Tiny element builder: el("a.badge", {href}, "text", child) */
  function el(spec, props, ...kids) {
    const [tag, ...cls] = spec.split(".");
    const n = document.createElement(tag || "div");
    if (cls.length) n.className = cls.join(" ");
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "style") n.style.cssText = v;
      else if (k in n && typeof v !== "string") n[k] = v;
      else n.setAttribute(k, v);
    }
    n.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false && k !== ""));
    return n;
  }
  const safeUrl = u => (/^https?:\/\//i.test(u || "") ? u : null);
  const link = (text, url, spec = "a") => safeUrl(url) ? el(spec, { href: url, target: "_blank", rel: "noopener" }, text) : el("span", null, text);
  const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
  const official = id => { const [issn] = Engine.journals.get(id).issns; return "https://mjl.clarivate.com" + (issn ? `/search-results?issn=${issn}` : ""); };   // Clarivate's free journal list
  const webSearch = q => "https://www.google.com/search?q=" + encodeURIComponent(q);
  const niceDate = iso => new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

  let state = null, run = null, matched = [], everyCall = [], view = "special", wanted = "", limit = 10, aim = 65, minImpact = 0;
  let callData = { calls: [], status: {} };
  const load = f => fetch(f).then(r => r.ok ? r.json() : Promise.reject(r.status));
  const tableReady = Promise.all([load("data/journals.json").then(Engine.setJournals), load("data/words.json").then(Engine.setWords), load("data/topics.json").then(Engine.setTopics),
    load("data/first.json").then(Engine.setPriority).catch(() => { /* the full handicap is then used */ })]);
  tableReady.catch(() => { /* reported when a search starts */ });
  const callsReady = load("data/calls.json").then(async d => {
    await tableReady.catch(() => {});
    // Calls confirmed on the day their publisher was last read carry no date of their own.
    for (const c of d.calls) c.checked = c.checked || d.status[c.publisher] || d.updated;
    d.calls = Engine.openCalls(d.calls);
    Engine.linkCalls(d.calls, d.names);
    callData = d;
    const by = {};
    for (const c of d.calls) by[c.publisher] = (by[c.publisher] || 0) + 1;
    const from = Object.keys(by).sort((a, b) => by[b] - by[a]);
    $("callStatus").textContent = d.calls.length
      ? `${d.calls.length.toLocaleString("en-US")} open calls on file, from ${from.slice(0, 4).join(", ")}${from.length > 4 ? ` and ${from.length - 4} other publishers` : ""}. Last updated ${niceDate(d.updated)}.` : "";
  }).catch(() => { $("callStatus").textContent = "The list of open calls could not be loaded, so special issues will not be shown."; });
  const relatedReady = load("data/related.json").then(Engine.setRelated).catch(() => { /* open calls are then matched by shared words only */ });
  const recentReady = load("data/recent.json").then(Engine.setRecent).catch(() => { /* the topics of all years are shown instead */ });
  const about = x => x >= 20 ? "20+" : x >= 10 ? String(Math.round(x)) : x.toFixed(1);

  /* ---------- journal cards ---------- */
  load("data/covers.json").then(d => Cards.start($("fan"), d.covers, async card => {
    await Promise.allSettled([tableReady, callsReady]);
    const name = card.name || card.label, same = x => Engine.nameKey(x) === Engine.nameKey(name);
    const j = [...Engine.journals.values()].find(x => same(x.name)), calls = callData.calls.filter(c => j ? c.ids.includes(j.id) : c.journals.some(same));
    const box = $("about-journal"), cover = card.cover && el("div.cover", null, el("img", { referrerpolicy: "no-referrer", src: card.cover, alt: `Cover of ${card.label}, ${card.issue}` }));
    const line = (name, value) => value ? [el("dt", null, name), el("dd", null, value)] : [];
    box.replaceChildren(cover || "", el("div.in", null, el("h2", { id: "dj-name" }, card.label),
      card.name && !same(card.label) ? el("p.hint", null, card.name) : null,
      el("dl", null, line("Scope", card.scope), line("Since", String(card.since)), line("Cover", card.cover && card.issue[0].toUpperCase() + card.issue.slice(1)), line("Impact index", j && el("span", null, link(j.impact >= 20 ? "20+" : `about ${about(j.impact)}`, new URL("impact.html", location.href).href), ", ", link("impact factor", official(j.id)))), line("Publisher", j && j.publisher),
        line("Fee", j && j.apc ? `up to $${j.apc.toLocaleString("en-US")} for open access` : ""), line("Open calls", calls.length ? el("span", null, calls.slice(0, 3).flatMap((c, i) => [i ? el("br") : null, link(c.title, c.url)])) : "")),
      el("div.row", null, j && safeUrl(j.home) ? link("Journal website", j.home, "a.solid") : el("span"), el("button.text", { type: "button", onclick: () => box.close() }, "Close"))));
    box.showModal();
  })).catch(() => { $("fan").hidden = true; });
  $("about-journal").addEventListener("click", e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  /* ---------- form ---------- */
  const openField = (id, open) => {
    $(id).hidden = !open;
    document.querySelector(`[aria-controls=${id}]`).setAttribute("aria-expanded", String(open));
  };
  const showFilled = () => { for (const [f, id] of [["authors", "f-authors"], ["refs", "f-refs"], ["data", "f-more"]]) if ($(f).value) openField(id, true); };
  const saved = store(sessionStorage, "jf-form");
  if (saved) for (const f of FIELDS) if (saved[f]) $(f).value = saved[f];
  showFilled();
  const remember = () => {
    store(sessionStorage, "jf-form", Object.fromEntries(FIELDS.map(f => [f, $(f).value])));
    $("clear").hidden = !FIELDS.some(f => f !== "kind" && $(f).value);
  };
  /* The whole manuscript, if one was uploaded. It stays in this tab, like the rest of the form. */
  let paper = store(sessionStorage, "jf-paper");
  function setPaper(p) {
    paper = p;
    store(sessionStorage, "jf-paper", p);
    $("whole").hidden = !p;
    if (p) $("wholeName").textContent = `Use the whole manuscript, not only title and abstract (${p.name}, ${p.words.toLocaleString("en-US")} words)`;
    $("useWhole").checked = !!p;
  }
  setPaper(paper);
  remember();
  $("form").addEventListener("input", remember);
  for (const b of document.querySelectorAll("button.add[aria-controls]")) b.addEventListener("click", () => {
    const id = b.getAttribute("aria-controls"), open = $(id).hidden;
    openField(id, open);
    if (open) $(id).querySelector("textarea,input").focus();
  });
  $("title").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); $("abstract").focus(); } });   // titles have no line breaks

  const note = text => $("fileNote").firstChild.data = text + " ";
  const NOTE = $("fileNote").firstChild.data;
  $("clear").addEventListener("click", () => {
    if (run) run.abort();
    for (const f of FIELDS) if (f !== "kind") $(f).value = "";
    setPaper(null);
    for (const id of ["f-authors", "f-refs", "f-more"]) openField(id, false);
    remember();
    state = null;
    note(NOTE.trim());
    for (const x of ["error", "results"]) $(x).hidden = true;
    document.body.classList.remove("found");
    waiting(false);
    $("title").focus();
  });
  const EXAMPLE = "Neighborhood disadvantage in childhood and the pace of epigenetic aging in midlife";
  $("example").addEventListener("click", () => {
    $("title").value = EXAMPLE;
    $("abstract").value = "Growing up in a disadvantaged neighborhood is linked to poorer health decades later, but the biological pathways are unclear. We examined whether childhood neighborhood conditions are associated with DNA methylation measures of biological aging in midlife. Using a population-based longitudinal cohort, we linked childhood addresses to census data and measured epigenetic clocks in blood. Participants from more disadvantaged neighborhoods showed a faster pace of aging, and this difference was only partly explained by family socioeconomic status, smoking and body mass index. Social inequality in early life may leave a lasting molecular signature that contributes to health disparities in later life.";
    $("authors").value = "";
    setPaper(null);
    remember();
    $("go").focus();
  });

  async function useFile(file) {
    if (!file) return;
    note(`Reading ${file.name}.`);
    setPaper(null);
    try {
      const m = await Reader.read(file);
      const got = [];
      for (const f of ["title", "abstract", "authors"]) if (m[f]) { $(f).value = m[f]; got.push(f); }
      if (m.dois.length) { $("refs").value = m.dois.join("\n"); got.push(plural(m.dois.length, "cited DOI")); }
      if (m.whole) setPaper({ name: file.name, ...m.whole });
      note(got.length ? `Found in ${file.name}: ${got.join(", ")}. Please check the text before you search.`
        : `No title or abstract was recognised in ${file.name}. Please paste them above.`);
      showFilled();
      remember();
    } catch (e) { note(e.message); }
  }
  $("file").addEventListener("change", e => { useFile(e.target.files[0]); e.target.value = ""; });
  const form = $("form");
  for (const t of ["dragenter", "dragover"]) form.addEventListener(t, e => { e.preventDefault(); form.classList.add("over"); });
  for (const t of ["dragleave", "drop"]) form.addEventListener(t, e => { e.preventDefault(); form.classList.remove("over"); });
  form.addEventListener("drop", e => useFile(e.dataTransfer.files[0]));

  /* ---------- progress and errors ---------- */
  const steps = new Map();
  function onStep(id, status, text) {
    steps.set(id, text);
    let li = $("step-" + id);
    if (!li) $("steps").append(li = el("li", { id: "step-" + id }));
    li.className = status;
    li.textContent = text;
  }
  /* Shown from the click until the results are there. */
  const SLOW = 8000;
  let slow;
  function waiting(on) {
    clearTimeout(slow);
    $("wait").hidden = !on;
    $("go").disabled = on;
    $("go").lastElementChild.textContent = on ? "Searching" : "Find journals";
    document.body.classList.toggle("busy", on);
    if (!on) return;
    $("steps").replaceChildren();
    $("waitText").textContent = "Finding journals for your paper";
    $("waitNote").textContent = "This usually takes a few seconds.";
    slow = setTimeout(() => { $("waitNote").textContent = "The paper database is answering slowly right now. Still searching, please keep this page open."; }, SLOW);
    onStep("content", "active", "Comparing your paper with what each journal publishes");
    $("wait").scrollIntoView({ block: "nearest" });
  }
  function showError(e) {
    $("error").hidden = false;
    $("error").textContent = e.kind ? e.message : "Something went wrong. Please reload the page and try again.";
    $("error").scrollIntoView({ block: "nearest" });
    if (!e.kind) console.error(e);
  }

  /* ---------- counting ---------- */
  /* Tells GoatCounter that something was used, never what was entered. Without "every", one visitor counts once in eight hours. */
  function tally(path, title, every) {
    try {
      const g = window.goatcounter;
      if (g && g.url && !g.filter()) navigator.sendBeacon(g.url({ path, title, event: true }) + (every ? "&ns=true" : ""));
    } catch { /* the counter may be blocked */ }
  }

  /* ---------- search ---------- */
  form.addEventListener("submit", async ev => {
    ev.preventDefault();
    const title = $("title").value.trim(), abstract = $("abstract").value.trim(), body = document.body.classList;
    $("error").hidden = true;
    if ((title + abstract).length < 15) {
      showError(new Engine.ApiError("input", "Please enter a title or an abstract."));
      $("title").focus();
      return;
    }
    if (run) run.abort();
    const mine = run = new AbortController();
    const extra = $("data").value.trim();
    const input = {
      title, abstract: extra ? `${extra}. ${abstract}` : abstract, kind: $("kind").value,
      authors: Engine.parseAuthors($("authors").value), dois: Reader.cleanDois($("refs").value),
      parts: paper && $("useWhole").checked ? paper.parts : null
    };
    $("results").hidden = true;
    waiting(true);
    try {
      await new Promise(r => setTimeout(r, 40));   // lets the browser draw the waiting state before the work starts
      await callsReady;
      await tableReady.catch(() => { throw new Engine.ApiError("network", "The journal table could not be loaded. Please reload the page."); });
      await Promise.all([recentReady, relatedReady]);
      state = await Engine.search(input, { signal: mine.signal, onStep });
      everyCall = Engine.matchCalls(callData.calls, input);
      matched = everyCall.filter((c, i) => c.close || i < MOST_CALLS && c.match >= LOOSE_CALL);
      view = "special";
      wanted = "";
      limit = 10;
      if (state.count) onStep("near", "active", "Looking for more papers in the best matching journals");
      if (state.count) await Promise.race([Engine.closest(state, current().special.slice(0, limit).map(r => r.id), mine.signal), new Promise(r => setTimeout(r, 1500))]);
      if (mine.signal.aborted) return;
      body.add("found");
      build();
      if (innerWidth <= 640) $("results").scrollIntoView();
      if (title === EXAMPLE) tally("ronda-example", "Ronda: visitors who tried the example");
      else {
        tally("ronda-searchers", "Ronda: visitors who searched");
        tally("ronda-searches", "Ronda: all searches", true);
      }
    } catch (e) {
      if (e.name !== "AbortError") { body.remove("found"); showError(e); }
    } finally {
      if (run === mine) {
        waiting(false);
      }
    }
  });

  /* ---------- results ---------- */
  const MOST_CALLS = 60, LOOSE_CALL = 0.15;   // loosely related calls are listed too, because a paper can often be adapted to a call
  /* The two main lists. Each kind of journal is searched and ranked on its own. */
  const KINDS = {
    special: ["Specialized journals", "Focused on fields like yours"],
    wide: ["Interdisciplinary journals", "Open to many fields"]
  };
  /* Both kinds together, by impact. */
  const TIERS = {
    ambitious: ["Ambitious", () => "Higher impact than most journals that publish work like yours."],
    realistic: ["Realistic", typical => `Typical impact for work like yours, here about ${typical.toFixed(1)}.`],
    safe: ["Safe", () => "Lower impact, still a good match on topic."]
  };
  const kindOf = r => r.wide ? "interdisciplinary" : "specialized";
  const current = () => Engine.rank(state, { aim: aim / 100, minImpact, calls: matched });
  /* Journals that were not looked at closely yet get their complete list of similar papers a moment after they are shown. */
  const shown = new Map();
  async function lookCloser() {
    const now = state, ids = [...shown.keys()];
    if (!now.count || now.tired || ids.every(id => now.near.has(id))) return;
    const before = new Map(ids.map(id => [id, (now.similar.get(id) || []).length]));
    await Engine.closest(now, ids);
    if (now !== state) return;
    const { special, wide, rest } = current(), all = new Map([...rest, ...special, ...wide].map(r => [r.id, r]));
    for (const [id, { node, args }] of shown) {
      const r = all.get(id);
      if (!r || !node.isConnected || r.similar.length === before.get(id)) continue;
      const open = node.querySelector("details").open, focus = node.contains(document.activeElement);
      const fresh = card(r, args[0], args[1], open);
      node.replaceWith(fresh);
      if (focus) fresh.querySelector("summary").focus();
    }
  }

  function build() {
    const slider = el("input", { type: "range", id: "aim", min: "0", max: "100", step: "5", value: String(aim), "aria-label": "How much impact counts", oninput: e => { aim = +e.target.value; draw(); } });
    const min = el("input", { type: "number", id: "min", min: "0", step: "0.5", value: String(minImpact), oninput: e => { minImpact = Math.max(0, +e.target.value || 0); draw(); } });
    $("results").hidden = false;
    $("results").replaceChildren(
      el("div.head", null,
        el("div", null, el("h2", null, "Journals for your paper"), el("p.sum", null, `${steps.get("content")}. ${steps.get("papers")}.${state.missing ? " Try again in a minute for a complete list." : ""}`)),
        el("div.aim", { id: "aimBox" }, el("span", null, "Best fit"), slider, el("span", null, "Aim high"))),
      group(), el("div.kinds", { id: "kinds", role: "group", "aria-label": "Kind of journal" }), el("div.tabs", { id: "tabs", role: "group", "aria-label": "Both kinds of journals by impact, and open calls" }),
      el("input.find", { type: "search", id: "find", autocomplete: "off", spellcheck: "false", oninput: e => { wanted = e.target.value.trim(); limit = 10; draw(); } }), el("div", { id: "list" }),
      el("div.tools", null,
        el("button.text", { type: "button", onclick: copy }, "Copy list"),
        el("button.text", { type: "button", onclick: csv }, "Download as spreadsheet"),
        el("button.text", { type: "button", onclick: () => print() }, "Print"),
        el("label", null, "Minimum impact", min)));
    draw();
  }

  /* Listed authors as switches: a name that belongs to somebody else can be left out. */
  function group() {
    if (!state.people.length) return el("div");
    const none = state.people.filter(p => !p.papers).map(p => p.name);
    return el("div.group", null, el("span", null, "Your group:"),
      state.people.filter(p => p.papers).map(p => el("button", { type: "button", "aria-pressed": String(p.on), title: "Click to leave out or include", onclick: e => {
        p.on = !p.on;
        e.currentTarget.setAttribute("aria-pressed", String(p.on));
        draw();
      } }, `${p.name}, ${plural(p.papers, "paper")}`)),
      none.length ? el("span", null, `No papers clearly by ${none.join(", ")}. Listing more coauthors helps.`) : null);
  }

  function show(id) {
    if ((view === "calls") !== (id === "calls")) $("find").value = wanted = "";
    view = id;
    limit = 10;
    const onTab = document.activeElement && document.activeElement.closest("#kinds, #tabs");
    draw();
    if (onTab) document.querySelector("#kinds [aria-pressed=true], #tabs [aria-pressed=true]").focus({ preventScroll: true });      // the tabs were drawn anew
  }
  function draw() {
    shown.clear();
    drawList();
    if (shown.size) lookCloser();
  }
  function drawList() {
    const found = current(), { special, wide, tiers, rest, typical } = found;
    const tab = (id, ...content) => el("button", { type: "button", "aria-pressed": String(view === id), onclick: () => show(id) }, ...content);
    $("kinds").replaceChildren(...Object.entries(KINDS).map(([id, k]) => tab(id, el("b", null, k[0]), el("small", null, `${k[1]}, ${found[id].length} found`))));
    $("tabs").replaceChildren(el("span", null, "Both kinds, by impact:"), ...Object.entries(TIERS).map(([id, t]) => tab(id, `${t[0]} ${tiers[id].length}`)), tab("calls", `Open calls ${matched.length}`));
    $("aimBox").classList.toggle("off", !KINDS[view]);      // the slider only changes the two main lists
    const hint = view === "calls" ? "Search all open calls by topic or journal" : "Find a journal, such as Nature Communications, and see its place";
    $("find").placeholder = hint;
    $("find").setAttribute("aria-label", hint);
    if (view === "calls") return drawCalls();
    if (wanted.length > 1) return drawFound(special, wide, rest);
    const all = KINDS[view] ? found[view] : tiers[view], some = all.slice(0, limit);
    $("list").replaceChildren(
      KINDS[view] ? bestCalls(found[view], view === "wide") : el("p.tip", null, `${TIERS[view][1](typical)} Ranked mainly by impact, then by match. Each journal's match is measured against the best journal of its own kind, so that both kinds have the same chance.`),
      view === "wide" ? el("p.tip", null, "Ranked on their own, mainly by the papers closest to yours that they published in the last five years.") : "",
      some.length ? el("div.list", null, some.map((r, i) => card(r, i))) : el("p.tip", null, "No journal here with the current settings."),
      all.length > some.length ? el("button.more", { type: "button", onclick: () => { limit += 10; draw(); } }, `Show more (${all.length - some.length})`) : "",
      view === "special" && state.unlisted.length ? el("p.tip", { style: "margin-top:20px" }, `Also published papers like yours, but Ronda has no details on them yet: ${state.unlisted.slice(0, 6).join(", ")}.`) : "");
  }
  const deadline = c => c.deadline ? `${c.due || "deadline"} ${niceDate(c.deadline)}` : c.soon ? "closing soon" : "no deadline given";
  const source = c => c.manual && !c.confirmed ? "Found by web search, not yet confirmed on the publisher's page."
    : c.via ? `Listed by ${c.via} on ${niceDate(c.checked)}.` : `Confirmed open on ${niceDate(c.checked)}.`;
  /* The place of the journals that were searched for, with the current slider, also when they match too weakly to be suggested. */
  function drawFound(special, wide, rest) {
    const found = Engine.findJournals(wanted), some = found.slice(0, limit), weak = new Map(rest.map(r => [r.id, r]));
    const one = j => {
      const list = j.wide ? wide : special, i = list.findIndex(r => r.id === j.id), r = i < 0 ? weak.get(j.id) : list[i];
      if (i >= 0) return card(r, i, `Place ${i + 1} of ${list.length} ${kindOf(r)} journals. Without impact, it would be at place ${1 + list.filter(x => x.fit - x.late > r.fit - r.late).length}.`, some.length === 1);
      return card(r, null, r.reviews ? "Not in your list, because it publishes reviews only." : !r.weak ? "Not in your list, because its impact is below your minimum."
        : `Not among the ${special.length} suggested specialized journals, because little of the work closest to yours appeared there and its usual topics are different.`, some.length === 1);
    };
    const other = state.unlisted.filter(x => Engine.nameKey(x).includes(Engine.nameKey(wanted)));
    $("list").replaceChildren(
      some.length ? el("div.list", null, some.map(one)) : "",
      found.length > some.length ? el("button.more", { type: "button", onclick: () => { limit += 10; draw(); } }, `Show more (${found.length - some.length})`) : "",
      some.length ? "" : el("p.tip", null, other.length ? `${other[0]} published papers like yours, but Ronda has no details on it yet.`
        : `No journal called \u201c${wanted}\u201d among the ${Engine.journals.size.toLocaleString("en-US")} journals Ronda knows. Try fewer letters or the full name.`));
  }

  const isWide = id => !!id && !!Engine.journals.get(id).wide;
  const several = (names, most) => `${names.slice(0, most).join(", ")}${names.length > most ? " and others" : ""}`;
  const where = (c, most) => `${several(c.journals, most)}, ${deadline(c)}`;
  /* The best matching calls of the same kind of journal stand above the journals, also when their journal is further down or not
   * on the list. The place of the journal is given, so that everybody can see how the calls and the list belong together. */
  function bestCalls(rows, wide) {
    const calls = matched.filter(c => c.ids.some(id => isWide(id) === wide)), place = new Map(rows.map((r, i) => [r.id, i + 1]));
    const placed = c => {
      const list = c.journals.map((name, i) => ({ name, at: place.get(c.ids[i]) || Infinity, kind: isWide(c.ids[i]) === wide })).sort((a, b) => a.at === b.at ? b.kind - a.kind : a.at - b.at);
      return `${several(list.map(x => x.at < Infinity ? `${x.name} (place ${x.at})` : x.name), 2)}${list[0].at < Infinity ? "" : " (not in your list)"}, ${deadline(c)}`;
    };
    if (!calls.length) return "";
    return el("section.open", null, el("h3", null, `Open calls ${calls[0].close ? "that may fit" : "on related topics"}${wide ? " in interdisciplinary journals" : ""}`),
      calls.slice(0, 3).map(c => el("p.call", null, link(c.title, c.url), el("small", null, placed(c)))),
      el("button.text", { type: "button", onclick: () => show("calls") }, matched.length > 3 ? `All ${matched.length} open calls, close and loosely related` : "Search all open calls"));
  }
  const callItem = c => el("li", null, link(c.title, c.url), el("small", null, where(c, 3)),
    c.shared && c.shared.length ? el("small", null, `In common with your paper: ${c.shared.join(", ")}`) : null, el("small", null, source(c)));
  function drawCalls() {
    let calls = matched, tip = "Special issues now accepting papers. Confirm the deadline on the journal's page.";
    if (wanted.length > 1) {
      // Every open call can be found here, the ones closest to the paper first.
      const words = wanted.toLowerCase().split(/\s+/), rank = new Map(everyCall.map((c, i) => [c.id, i]));
      const text = c => ` ${[c.title, ...c.journals, ...c.called, ...(c.terms || [])].join(" ").toLowerCase().replace(/ageing/g, "aging").replace(/[^\p{L}\p{N}]+/gu, " ")}`;
      const at = c => rank.has(c.id) ? rank.get(c.id) : 1e6;
      calls = callData.calls.filter(c => { const t = text(c); return words.every(w => t.includes(" " + w.replace("ageing", "aging"))); }).sort((a, b) => at(a) - at(b)).map(c => rank.has(c.id) ? everyCall[rank.get(c.id)] : c);
      tip = `${plural(calls.length, "open call")} with \u201c${wanted}\u201d. The ones closest to your paper come first.`;
    }
    const some = calls.slice(0, limit), close = some.filter(c => c.close), loose = some.filter(c => !c.close), list = l => el("ul.calls", null, l.map(callItem));
    $("list").replaceChildren(
      el("p.tip", null, calls.length || wanted ? tip : "No open call on file has much in common with this paper."),
      ...(wanted.length > 1 ? [list(some)] : [
        close.length ? el("h3.part", null, "Close to your paper") : "", close.length ? list(close) : "",
        loose.length ? el("h3.part", null, "Loosely related") : "", loose.length ? el("p.tip", null, "Your paper may fit after some reframing.") : "", loose.length ? list(loose) : ""]),
      calls.length > some.length ? el("button.more", { type: "button", onclick: () => { limit += 20; drawCalls(); } }, `Show more (${(calls.length - some.length).toLocaleString("en-US")})`) : "");
  }

  const SOME = 10;   // similar papers listed before "Show all"
  function reasons(r) {
    const out = [];
    const close = r.similar.filter(p => p.close).length;
    if (r.similar.length) out.push(close === r.similar.length ? `${plural(close, "paper")} very close to yours` : `${plural(r.similar.length, "related paper")}${close ? `, ${close} very close to yours` : ""}`);
    if (r.close) out.push("content close to yours");
    if (r.group.length) {
      const names = [...new Set(r.group.flatMap(p => p.names))];
      out.push(`${plural(r.group.length, "recent paper")} by ${names.slice(0, 3).join(", ")}${names.length > 3 ? " and others" : ""}`);
    }
    if (r.citedCount) out.push(`you cite it ${r.citedCount === 1 ? "once" : r.citedCount + " times"}`);
    if (r.few) out.push("few of its papers are in PubMed, so its match may be too low");
    if (!out.length && r.wide && state.count) out.push("no related papers found in the last five years");
    return out;
  }
  const sentence = s => s ? s[0].toUpperCase() + s.slice(1) + "." : "";
  /* "place" is shown when a journal was searched for. Without a number i it is not among the suggestions. */
  function card(r, i, place, open) {
    const paper = (p, tail) => el("li", null, link(p.title || "Untitled", p.url), ` (${tail})`), match = Math.round(r.relative * 100);
    const similar = el("ul", null, r.similar.slice(0, SOME).map(p => paper(p, p.year)));
    const more = r.similar.length > SOME ? el("button.text", { type: "button", onclick: e => { similar.append(...r.similar.slice(SOME).map(p => paper(p, p.year))); similar.children[SOME].querySelector("a, span").focus(); e.currentTarget.remove(); } }, `Show all ${r.similar.length}`) : null;
    const node = el("article", null, el("div.no", null, i === null ? "" : String(i + 1)),
      el("div", null,
        el("h3", null, r.name, "\u2002", r.wide && (TIERS[view] || wanted.length > 1) ? el("span.kind", null, "Interdisciplinary") : null),
        el("small", null, [r.publisher, r.doaj ? "open access" : "", r.apc ? `fee up to $${r.apc.toLocaleString("en-US")}` : ""].filter(Boolean).join(", ")),
        place ? el("p.place", null, place) : null,
        el("p.why", null, sentence(reasons(r).join("; "))),
        r.calls.slice(0, 3).map(c => link(`${c.close ? "Open call" : "Loosely related open call"}: ${c.title}, ${deadline(c)}`, c.url, "a.call")),
        el("details", { open },  el("summary", null, "Details"),
          r.similar.length ? [el("h4", null, "Related papers of the last five years"), similar, more] : null,
          r.group.length ? [el("h4", null, "From your group"), el("ul", null, r.group.slice(0, 5).map(p => paper(p, [p.names.join(", "), p.year].filter(Boolean).join(", "))))] : null,
          r.recent.length ? [el("h4", null, "What it publishes most recently"), el("div", null, r.recent.join(", "))]
            : r.topics.length ? [el("h4", null, "What it publishes most, all years"), el("div", null, r.topics.join(", "))] : null,
          el("div.links", null,
            safeUrl(r.home) ? link("Journal website", r.home) : null,
            link("Aims and scope", webSearch(`"${r.name}" journal aims and scope`)),
            link("Search open calls", webSearch(`"${r.name}" call for papers special issue ${new Date().getFullYear()} ${new Date().getFullYear() + 1}`))))),
      el("div.num", null, el("b", null, about(r.impact)), el("small", null, link("recent impact index", new URL("impact.html", location.href).href)), el("small", null, el("a", { href: official(r.id), target: "_blank", rel: "noopener", title: "Opens the journal in Clarivate's Master Journal List. The official impact factor is on its profile page, after a free login.", "aria-label": `Official impact factor of ${r.name}` }, "check impact factor")),
        el("div.meter", { role: "img", "aria-label": `Match ${match} of 100` }, el("i", { style: `width:${match}%` })), el("small", null, `match ${match}`)));
    shown.set(r.id, { node, args: [i, place] });
    return node;
  }

  /* ---------- export ---------- */
  const listed = () => { const all = current(); return (all.tiers[view] || all[KINDS[view] ? view : "special"]).slice(0, Math.max(limit, 25)); };
  async function copy(e) {
    const b = e.target;
    const text = listed().map((r, i) => `${i + 1}. ${r.name} (${kindOf(r)}, impact ${about(r.impact)}, ${r.tier}): ${reasons(r).join("; ")}${r.calls[0] ? `; ${r.calls[0].close ? "" : "loosely related "}open call: ${r.calls[0].title}` : ""}`).join("\n");
    try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; } catch { b.textContent = "Copying is blocked in this browser"; }
    setTimeout(() => { b.textContent = "Copy list"; }, 2000);
  }
  function csv() {
    // A leading apostrophe stops spreadsheet programs from running text as a formula.
    const q = v => `"${String(v ?? "").replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
    const head = ["Rank", "Journal", "Kind", "Impact group", "Recent impact index", "Match (0-100)", "Publisher", "Related papers", "Your group's papers", "Times cited", "Open call", "Deadline", "Website"];
    const body = listed().map((r, i) => [i + 1, r.name, r.wide ? "Interdisciplinary" : "Specialized", TIERS[r.tier][0], about(r.impact), Math.round(r.relative * 100), r.publisher, r.similar.length, r.group.length, r.citedCount, r.calls[0]?.title, r.calls[0]?.deadline, r.home]);
    const url = URL.createObjectURL(new Blob(["\ufeff" + [head, ...body].map(x => x.map(q).join(",")).join("\r\n")], { type: "text/csv" }));
    el("a", { href: url, download: "ronda-journals.csv" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
