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
  const niceDate = (iso, place = "en-GB") => new Date(iso + "T12:00:00").toLocaleDateString(place, { day: "numeric", month: "long", year: "numeric" });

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
      ? say(`${d.calls.length.toLocaleString("en-US")} open calls on file, from ${from.slice(0, 4).join(", ")}${from.length > 4 ? ` and ${from.length - 4} other publishers` : ""}. Last updated ${niceDate(d.updated)}.`,
        `目前收录 ${d.calls.length.toLocaleString("en-US")} 条征稿，来自 ${from.slice(0, 4).join("、")}${from.length > 4 ? ` 等 ${from.length} 家出版社` : ""}。更新于 ${niceDate(d.updated, "zh-CN")}。`) : "";
  }).catch(() => { $("callStatus").textContent = say("The list of open calls could not be loaded, so special issues will not be shown.", "征稿列表未能加载，因此不会显示专刊。"); });
  const relatedReady = load("data/related.json").then(Engine.setRelated).catch(() => { /* open calls are then matched by shared words only */ });
  const recentReady = load("data/recent.json").then(Engine.setRecent).catch(() => { /* the topics of all years are shown instead */ });
  const about = x => x >= 20 ? "20+" : x >= 10 ? String(Math.round(x)) : x.toFixed(1);

  /* ---------- journal cards ---------- */
  load("data/covers.json").then(d => Cards.start($("fan"), d.covers, async card => {
    await Promise.allSettled([tableReady, callsReady]);
    const name = card.name || card.label, same = x => Engine.nameKey(x) === Engine.nameKey(name);
    const j = [...Engine.journals.values()].find(x => same(x.name)), calls = callData.calls.filter(c => j ? c.ids.includes(j.id) : c.journals.some(same));
    const box = $("about-journal"), cover = card.cover && el("div.cover", null, el("img", { referrerpolicy: "no-referrer", src: card.cover, alt: `Cover of ${card.label}, ${card.issue}`, onerror: e => e.target.parentNode.remove() }));
    const line = (name, value) => value ? [el("dt", null, name), el("dd", null, value)] : [];
    box.replaceChildren(cover || "", el("div.in", null, el("h2", { id: "dj-name" }, card.label),
      card.name && !same(card.label) ? el("p.hint", null, card.name) : null,
      el("dl", null, line("Scope", card.scope), line("Since", String(card.since)), line("Cover", card.cover && card.issue[0].toUpperCase() + card.issue.slice(1)), line("Impact index", j && el("span", null, link(j.impact >= 20 ? "20+" : `about ${about(j.impact)}`, new URL(say("impact.html", "impact-zh.html"), location.href).href), ", ", link("impact factor", official(j.id)))), line("Publisher", j && j.publisher),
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
    if (p) $("wholeName").textContent = say(`Use the whole manuscript, not only title and abstract (${p.name}, ${p.words.toLocaleString("en-US")} words)`,
      `使用整篇稿件，而不只是标题和摘要（${p.name}，${p.words.toLocaleString("en-US")} 词）`);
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
    note(say(`Reading ${file.name}.`, `正在读取 ${file.name}。`));
    setPaper(null);
    try {
      const m = await Reader.read(file);
      const got = [];
      for (const f of ["title", "abstract", "authors"]) if (m[f]) { $(f).value = m[f]; got.push(say(f, { title: "标题", abstract: "摘要", authors: "作者" }[f])); }
      if (m.dois.length) { $("refs").value = m.dois.join("\n"); got.push(say(plural(m.dois.length, "cited DOI"), `${m.dois.length} 个引用 DOI`)); }
      if (m.whole) setPaper({ name: file.name, ...m.whole });
      note(got.length ? say(`Found in ${file.name}: ${got.join(", ")}. Please check the text before you search.`, `已在 ${file.name} 中找到：${got.join("、")}。检索前请核对内容。`)
        : say(`No title or abstract was recognised in ${file.name}. Please paste them above.`, `未能在 ${file.name} 中识别出英文标题或摘要，请粘贴到上方。`));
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
    $("go").lastElementChild.textContent = on ? say("Searching", "正在查找") : say("Find journals", "查找期刊");
    document.body.classList.toggle("busy", on);
    if (!on) return;
    $("steps").replaceChildren();
    $("waitText").textContent = say("Finding journals for your paper", "正在为你的论文查找期刊");
    $("waitNote").textContent = say("This usually takes a few seconds.", "通常只需几秒。");
    slow = setTimeout(() => { $("waitNote").textContent = say("The paper database is answering slowly right now. Still searching, please keep this page open.", "论文数据库目前响应较慢，仍在查找，请不要关闭页面。"); }, SLOW);
    onStep("content", "active", say("Comparing your paper with what each journal publishes", "正在比较你的论文与各期刊发表的内容"));
    $("wait").scrollIntoView({ block: "nearest" });
  }
  function showError(e) {
    $("error").hidden = false;
    $("error").textContent = e.kind ? e.message : say("Something went wrong. Please reload the page and try again.", "出错了，请刷新页面后重试。");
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
      showError(new Engine.ApiError("input", say("Please enter a title or an abstract.", "请填写英文标题或摘要。")));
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
      await tableReady.catch(() => { throw new Engine.ApiError("network", say("The journal table could not be loaded. Please reload the page.", "期刊数据未能加载，请刷新页面。")); });
      await Promise.all([recentReady, relatedReady]);
      state = await Engine.search(input, { signal: mine.signal, onStep });
      everyCall = Engine.matchCalls(callData.calls, input);
      matched = everyCall.filter((c, i) => c.close || i < MOST_CALLS && c.match >= LOOSE_CALL);
      view = "special";
      wanted = "";
      limit = 10;
      if (state.count) onStep("near", "active", say("Looking for more papers in the best matching journals", "正在最匹配的期刊中查找更多论文"));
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
    special: [say("Specialized journals", "专业期刊"), say("Focused on fields like yours", "专注于与你相近的领域")],
    wide: [say("Interdisciplinary journals", "综合性期刊"), say("Open to many fields", "面向多个学科")]
  };
  /* Both kinds together, by impact. */
  const TIERS = {
    ambitious: [say("Ambitious", "冲刺"), () => say("Higher impact than most journals that publish work like yours.", "影响力高于大多数发表同类研究的期刊。")],
    realistic: [say("Realistic", "稳妥"), typical => say(`Typical impact for work like yours, here about ${typical.toFixed(1)}.`, `影响力处于同类研究的常见水平，此处约为 ${typical.toFixed(1)}。`)],
    safe: [say("Safe", "保底"), () => say("Lower impact, still a good match on topic.", "影响力较低，但主题仍然匹配。")]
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
    const slider = el("input", { type: "range", id: "aim", min: "0", max: "100", step: "5", value: String(aim), "aria-label": say("How much impact counts", "影响力的权重"), oninput: e => { aim = +e.target.value; draw(); } });
    const min = el("input", { type: "number", id: "min", min: "0", step: "0.5", value: String(minImpact), oninput: e => { minImpact = Math.max(0, +e.target.value || 0); draw(); } });
    $("results").hidden = false;
    $("results").replaceChildren(
      el("div.head", null,
        el("div", null, el("h2", null, say("Journals for your paper", "适合你论文的期刊")), el("p.sum", null, say(`${steps.get("content")}. ${steps.get("papers")}.${state.missing ? " Try again in a minute for a complete list." : ""}`,
          `${steps.get("content")}。${steps.get("papers")}。${state.missing ? "请稍后重试，以获得完整列表。" : ""}`))),
        el("div.aim", { id: "aimBox" }, el("span", null, say("Best fit", "匹配优先")), slider, el("span", null, say("Aim high", "影响力优先")))),
      group(), el("div.kinds", { id: "kinds", role: "group", "aria-label": say("Kind of journal", "期刊类型") }), el("div.tabs", { id: "tabs", role: "group", "aria-label": say("Both kinds of journals by impact, and open calls", "按影响力查看两类期刊，以及征稿") }),
      el("input.find", { type: "search", id: "find", autocomplete: "off", spellcheck: "false", oninput: e => { wanted = e.target.value.trim(); limit = 10; draw(); } }), el("div", { id: "list" }),
      el("div.tools", null,
        el("button.text", { type: "button", onclick: copy }, say("Copy list", "复制列表")),
        el("button.text", { type: "button", onclick: csv }, say("Download as spreadsheet", "下载表格")),
        el("button.text", { type: "button", onclick: () => print() }, say("Print", "打印")),
        el("label", null, say("Minimum impact", "最低影响力"), min)));
    draw();
  }

  /* Listed authors as switches: a name that belongs to somebody else can be left out. */
  function group() {
    if (!state.people.length) return el("div");
    const none = state.people.filter(p => !p.papers).map(p => p.name);
    return el("div.group", null, el("span", null, say("Your group:", "你的团队：")),
      state.people.filter(p => p.papers).map(p => el("button", { type: "button", "aria-pressed": String(p.on), title: say("Click to leave out or include", "点击可排除或加入"), onclick: e => {
        p.on = !p.on;
        e.currentTarget.setAttribute("aria-pressed", String(p.on));
        draw();
      } }, say(`${p.name}, ${plural(p.papers, "paper")}`, `${p.name}，${p.papers} 篇`))),
      none.length ? el("span", null, say(`No papers clearly by ${none.join(", ")}. Listing more coauthors helps.`, `未能确定 ${none.join("、")} 的论文，多填几位合作者会有帮助。`)) : null);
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
    $("kinds").replaceChildren(...Object.entries(KINDS).map(([id, k]) => tab(id, el("b", null, k[0]), el("small", null, say(`${k[1]}, ${found[id].length} found`, `${k[1]}，共 ${found[id].length} 种`)))));
    $("tabs").replaceChildren(el("span", null, say("Both kinds, by impact:", "两类合并，按影响力：")), ...Object.entries(TIERS).map(([id, t]) => tab(id, `${t[0]} ${tiers[id].length}`)), tab("calls", `${say("Open calls", "征稿")} ${matched.length}`));
    $("aimBox").classList.toggle("off", !KINDS[view]);      // the slider only changes the two main lists
    const hint = view === "calls" ? say("Search all open calls by topic or journal", "按主题或刊名搜索全部征稿") : say("Find a journal, such as Nature Communications, and see its place", "输入刊名，例如 Nature Communications，查看其排名");
    $("find").placeholder = hint;
    $("find").setAttribute("aria-label", hint);
    if (view === "calls") return drawCalls();
    if (wanted.length > 1) return drawFound(special, wide, rest);
    const all = KINDS[view] ? found[view] : tiers[view], some = all.slice(0, limit);
    $("list").replaceChildren(
      KINDS[view] ? bestCalls(found[view], view === "wide") : el("p.tip", null, TIERS[view][1](typical) + say(" Ranked mainly by impact, then by match. Each journal's match is measured against the best journal of its own kind, so that both kinds have the same chance.",
        "主要按影响力排名，其次看匹配度。每种期刊的匹配度都与同类中最匹配的期刊相比，因此两类期刊机会均等。")),
      view === "wide" ? el("p.tip", null, say("Ranked on their own, mainly by the papers closest to yours that they published in the last five years.", "综合性期刊单独排名，主要看其近五年发表的、与你的论文最接近的文章。")) : "",
      some.length ? el("div.list", null, some.map((r, i) => card(r, i))) : el("p.tip", null, say("No journal here with the current settings.", "当前设置下没有符合的期刊。")),
      all.length > some.length ? el("button.more", { type: "button", onclick: () => { limit += 10; draw(); } }, say(`Show more (${all.length - some.length})`, `显示更多（${all.length - some.length}）`)) : "",
      view === "special" && state.unlisted.length ? el("p.tip", { style: "margin-top:20px" }, say(`Also published papers like yours, but Ronda has no details on them yet: ${state.unlisted.slice(0, 6).join(", ")}.`, `以下期刊也发表过相似论文，但 Ronda 暂无其详细信息：${state.unlisted.slice(0, 6).join("、")}。`)) : "");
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
      found.length > some.length ? el("button.more", { type: "button", onclick: () => { limit += 10; draw(); } }, say(`Show more (${found.length - some.length})`, `显示更多（${found.length - some.length}）`)) : "",
      some.length ? "" : el("p.tip", null, other.length ? say(`${other[0]} published papers like yours, but Ronda has no details on it yet.`, `${other[0]} 发表过相似论文，但 Ronda 暂无其详细信息。`)
        : say(`No journal called \u201c${wanted}\u201d among the ${Engine.journals.size.toLocaleString("en-US")} journals Ronda knows. Try fewer letters or the full name.`,
          `Ronda 收录的 ${Engine.journals.size.toLocaleString("en-US")} 种期刊中没有\u201c${wanted}\u201d。请少输入几个字母，或输入完整的英文刊名。`)));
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
    return el("section.open", null, el("h3", null, say(`Open calls ${calls[0].close ? "that may fit" : "on related topics"}${wide ? " in interdisciplinary journals" : ""}`, `${wide ? "综合性期刊中" : ""}${calls[0].close ? "可能适合的征稿" : "相关主题的征稿"}`)),
      calls.slice(0, 3).map(c => el("p.call", { lang: "en" }, link(c.title, c.url), el("small", null, placed(c)))),
      el("button.text", { type: "button", onclick: () => show("calls") }, matched.length > 3 ? say(`All ${matched.length} open calls, close and loosely related`, `查看全部 ${matched.length} 条征稿，包括关联较弱的`) : say("Search all open calls", "搜索全部征稿")));
  }
  const callItem = c => el("li", { lang: "en" }, link(c.title, c.url), el("small", null, where(c, 3)),
    c.shared && c.shared.length ? el("small", null, `In common with your paper: ${c.shared.join(", ")}`) : null, el("small", null, source(c)));
  function drawCalls() {
    let calls = matched, tip = say("Special issues now accepting papers. Confirm the deadline on the journal's page.", "以下专刊正在征稿，截止日期请以期刊官网为准。");
    if (wanted.length > 1) {
      // Every open call can be found here, the ones closest to the paper first.
      const words = wanted.toLowerCase().split(/\s+/), rank = new Map(everyCall.map((c, i) => [c.id, i]));
      const text = c => ` ${[c.title, ...c.journals, ...c.called, ...(c.terms || [])].join(" ").toLowerCase().replace(/ageing/g, "aging").replace(/[^\p{L}\p{N}]+/gu, " ")}`;
      const at = c => rank.has(c.id) ? rank.get(c.id) : 1e6;
      calls = callData.calls.filter(c => { const t = text(c); return words.every(w => t.includes(" " + w.replace("ageing", "aging"))); }).sort((a, b) => at(a) - at(b)).map(c => rank.has(c.id) ? everyCall[rank.get(c.id)] : c);
      tip = say(`${plural(calls.length, "open call")} with \u201c${wanted}\u201d. The ones closest to your paper come first.`, `包含\u201c${wanted}\u201d的征稿共 ${calls.length.toLocaleString("en-US")} 条，与你的论文最接近的排在前面。`);
    }
    const some = calls.slice(0, limit), close = some.filter(c => c.close), loose = some.filter(c => !c.close), list = l => el("ul.calls", null, l.map(callItem));
    $("list").replaceChildren(
      el("p.tip", null, calls.length || wanted ? tip : say("No open call on file has much in common with this paper.", "目前收录的征稿与这篇论文关联都不大。")),
      ...(wanted.length > 1 ? [list(some)] : [
        close.length ? el("h3.part", null, say("Close to your paper", "与你的论文接近")) : "", close.length ? list(close) : "",
        loose.length ? el("h3.part", null, say("Loosely related", "关联较弱")) : "", loose.length ? el("p.tip", null, say("Your paper may fit after some reframing.", "调整角度后，你的论文也可能适合。")) : "", loose.length ? list(loose) : ""]),
      calls.length > some.length ? el("button.more", { type: "button", onclick: () => { limit += 20; drawCalls(); } }, say(`Show more (${(calls.length - some.length).toLocaleString("en-US")})`, `显示更多（${(calls.length - some.length).toLocaleString("en-US")}）`)) : "");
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
    const node = el("article", { lang: "en" }, el("div.no", null, i === null ? "" : String(i + 1)),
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
      el("div.num", null, el("b", null, about(r.impact)), el("small", null, link("recent impact index", new URL(say("impact.html", "impact-zh.html"), location.href).href)), el("small", null, el("a", { href: official(r.id), target: "_blank", rel: "noopener", title: "Opens the journal in Clarivate's Master Journal List. The official impact factor is on its profile page, after a free login.", "aria-label": `Official impact factor of ${r.name}` }, "check impact factor")),
        el("div.meter", { role: "img", "aria-label": `Match ${match} of 100` }, el("i", { style: `width:${match}%` })), el("small", null, `match ${match}`)));
    shown.set(r.id, { node, args: [i, place] });
    return node;
  }

  /* ---------- export ---------- */
  const listed = () => { const all = current(); return (all.tiers[view] || all[KINDS[view] ? view : "special"]).slice(0, Math.max(limit, 25)); };
  async function copy(e) {
    const b = e.target;
    const text = listed().map((r, i) => `${i + 1}. ${r.name} (${kindOf(r)}, impact ${about(r.impact)}, ${r.tier}): ${reasons(r).join("; ")}${r.calls[0] ? `; ${r.calls[0].close ? "" : "loosely related "}open call: ${r.calls[0].title}` : ""}`).join("\n");
    try { await navigator.clipboard.writeText(text); b.textContent = say("Copied", "已复制"); } catch { b.textContent = say("Copying is blocked in this browser", "此浏览器禁止复制"); }
    setTimeout(() => { b.textContent = say("Copy list", "复制列表"); }, 2000);
  }
  function csv() {
    // A leading apostrophe stops spreadsheet programs from running text as a formula.
    const q = v => `"${String(v ?? "").replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
    const head = ["Rank", "Journal", "Kind", "Impact group", "Recent impact index", "Match (0-100)", "Publisher", "Related papers", "Your group's papers", "Times cited", "Open call", "Deadline", "Website"];
    const body = listed().map((r, i) => [i + 1, r.name, r.wide ? "Interdisciplinary" : "Specialized", r.tier[0].toUpperCase() + r.tier.slice(1), about(r.impact), Math.round(r.relative * 100), r.publisher, r.similar.length, r.group.length, r.citedCount, r.calls[0]?.title, r.calls[0]?.deadline, r.home]);
    const url = URL.createObjectURL(new Blob(["\ufeff" + [head, ...body].map(x => x.map(q).join(",")).join("\r\n")], { type: "text/csv" }));
    el("a", { href: url, download: "ronda-journals.csv" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
