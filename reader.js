/* Ronda: reads a manuscript inside the browser.
 * The file itself never leaves the computer.
 */
"use strict";

const Reader = (() => {
  const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
  const PDFJS_HASH = "sha512-q+4liFwdPC/bNdhUpZx6aXDx/h77yEQtn4I1slHydcbZK34nLaR3cAeYSJshoxIOq3mjEf7xJE8YWIUHMn+oCQ==";
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const DOI = /10\.\d{4,9}\/[^\s"<>;,\\{}|]+/g;

  const cleanDois = text => [...new Set((text.match(DOI) || [])
    .map(d => d.replace(/[).\]]+$/, "").toLowerCase()))];

  /* Titles of the cited papers, from the hidden codes of Zotero, Mendeley and EndNote. */
  function citedTitles(codes) {
    const out = new Set();
    for (const m of codes.matchAll(/"title":"((?:[^"\\]|\\.)*)"/g)) { try { out.add(JSON.parse(`"${m[1]}"`)); } catch { /* damaged code */ } }
    for (const m of codes.matchAll(/<title>(.*?)<\/title>/g)) out.add(m[1]);
    return [...out].map(t => t.replace(/<[^>]+>/g, "")).filter(t => t.length > 15);
  }

  /* A .docx file is a zip archive. Unpack one entry with the browser's own decompressor. */
  async function unzip(buffer, wanted) {
    const v = new DataView(buffer), n = buffer.byteLength;
    let e = n - 22;
    while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error(say("This does not look like a Word .docx file.", "这似乎不是 Word .docx 文件。"));
    let p = v.getUint32(e + 16, true);
    const count = v.getUint16(e + 10, true), dec = new TextDecoder();
    for (let i = 0; i < count; i++) {
      const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
      const a = v.getUint16(p + 28, true), b = v.getUint16(p + 30, true), c = v.getUint16(p + 32, true), at = v.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(buffer, p + 46, a));
      if (name === wanted) {
        const start = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
        const raw = new Uint8Array(buffer, start, size);
        if (method === 0) return dec.decode(raw);
        return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
      }
      p += 46 + a + b + c;
    }
    throw new Error(say("No text was found in this Word file.", "这个 Word 文件中没有找到文字。"));
  }

  async function docx(buffer) {
    const xml = new DOMParser().parseFromString(await unzip(buffer, "word/document.xml"), "application/xml");
    const lines = [];
    for (const p of xml.getElementsByTagNameNS(W, "p")) {
      let text = "";
      for (const r of p.getElementsByTagNameNS(W, "r")) {
        const va = r.getElementsByTagNameNS(W, "vertAlign")[0];
        if (va && /superscript/.test(va.getAttributeNS(W, "val"))) continue; // affiliation and citation numbers
        for (const c of r.children) {
          if (c.localName === "t") text += c.textContent;
          else if (c.localName === "tab" || c.localName === "br") text += " ";
        }
      }
      const st = p.getElementsByTagNameNS(W, "pStyle")[0];
      text = text.replace(/\s+/g, " ").trim();
      if (text) lines.push({ text, style: st ? st.getAttributeNS(W, "val") : "" });
    }
    // Zotero and Mendeley keep each citation's details, DOI included, in hidden field codes.
    const codes = [...xml.getElementsByTagNameNS(W, "instrText")].map(x => x.textContent).join("");
    return { lines, dois: cleanDois(codes + " " + lines.map(l => l.text).join(" ")), cited: citedTitles(codes) };
  }

  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve();
    return new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = PDFJS + "pdf.min.js";
      s.integrity = PDFJS_HASH;
      s.crossOrigin = "anonymous";
      s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.js"; ok(); };
      s.onerror = () => fail(new Error(say("The PDF reader could not be loaded. Please paste the abstract instead.", "PDF 阅读组件未能加载，请直接粘贴摘要。")));
      document.head.append(s);
    });
  }

  async function pdf(buffer) {
    await loadPdfJs();
    const doc = await window.pdfjsLib.getDocument({ data: buffer, isEvalSupported: false }).promise;
    const lines = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const items = (await (await doc.getPage(i)).getTextContent()).items;
      let cur = "", y = null, size = 0;
      const push = () => { const t = cur.replace(/\s+/g, " ").trim(); if (t) lines.push({ text: t, size, page: i }); cur = ""; size = 0; };
      for (const it of items) {
        if (Math.abs(it.transform[1]) > Math.abs(it.transform[0])) continue; // text along the edge of the page
        const ny = it.transform[5], h = Math.abs(it.transform[3]) || it.height || 0;
        if (y !== null && Math.abs(ny - y) > Math.max(3, h * 0.6)) push();
        if (h && size && h < size * 0.75 && /^[\d,*†‡ ]+$/.test(it.str)) continue; // superscript numbers
        cur += it.str + (it.hasEOL ? " " : "");
        size = Math.max(size, h);
        y = ny;
      }
      push();
    }
    return { lines, dois: cleanDois(lines.map(l => l.text).join(" ")), isPdf: true };
  }

  const HEAD = /^(\d+\.?\s*)?(abstract|summary)\s*[:.]?\s*/i;
  const STOP = /^(\d+\.?\s*)?(key ?words?|introduction|main text|main|significance( statement)?|highlights|abbreviations|graphical abstract|plain language summary|statement of significance)\b\s*[:.]?/i;
  const NOISE = /^(title( page)?|running (head|title)|short title|manuscript|article|research article|original (article|research)|word count|corresponding author|draft|version|(last )?(updated|modified|edited|saved|revised)|date|(target )?journals?|submi(tted|ssion)|preprint|page \d+|\d+)\b/i;
  const PLACE = /universit|department|institut|school of|college|hospital|center for|centre for|@|affiliation|correspond|https?:|orcid/i;

  /* A line of names: every word is capitalised, an initial, or a particle such as "van". */
  const SURNAME_FIRST = /((?:(?:de|van|von|der|den|del|la|le|da|di|dos|el|al|bin|ter|ten)\s+)*\p{Lu}[\p{L}'\u2019-]+(?:\s\p{Lu}[\p{L}'\u2019-]+)?),\s*((?:\p{Lu}\.[\s-]?)+)/gu;
  function nameList(s) {
    if (PLACE.test(s)) return [];
    s = s.replace(/^authors?\s*:\s*/i, "");
    const turned = [...s.matchAll(SURNAME_FIRST)];      // "Schuurmans, I.K., Willems, Y.E."
    if (turned.length > 1 && turned.reduce((n, m) => n + m[0].length, 0) > 0.6 * s.length) return turned.map(m => `${m[2].replace(/\s/g, "")} ${m[1]}`);
    const names = Engine.parseAuthors(s);
    const ok = n => n.split(" ").length <= 5 && n.split(" ").every(w => /^(\p{Lu}|(de|van|von|der|den|del|la|le|da|di|dos|el|al|bin|ter|ten)$)/u.test(w));
    return names.length && names.every(ok) ? names : [];
  }

  /* ---------- the parts of a manuscript ----------
   * The introduction, the discussion, the keywords and the titles of the cited papers say what a paper is
   * about. Methods and results are left out: their words are shared by papers on very different subjects. */
  const SECTIONS = [
    ["discussion", /^(general |overall |results? (and|&) )?(discussions?|conclusions?|concluding remarks|interpretation|summary and conclusions?|limitations|implications|strengths and limitations)\b/i],
    ["introduction", /^(introduction|background|main text|main$|rationale)\b/i],
    ["", /^((the )?present study|(online |star\*? |patients?,? |subjects?,? |materials?,? |participants?,? |data,? |experimental )*(and |& )?(methods?|materials?|procedures?|methodology|measures?)|participants|(study )?(design|population|sample|setting)|statistical analys[ie]s|data (sources?|analys[ie]s|collection)|results?|findings|experimental (design|section))\b/i],
    ["references", /^(references?( list)?|bibliography|literature( cited)?|works cited|reference list)\s*[:.]?$/i],
    ["", /^(acknowledge?ments?|funding|financial support|(authors?.{0,3} )?contributions?|(conflicts?|declarations?|competing|disclosures?|statements?)\b.*|(data|code)\b.*(availability|sharing)|availability of|ethic\w*|consent|supplement\w*|supporting information|appendi(x|ces)|abbreviations|orcid|(tables?|figures?)( legends?| captions?| \d+)?|(figure|table) \d+.*)/i]
  ];
  const isHeading = l => l.text.length < 90 && !/[,;]$/.test(l.text) && l.text.split(" ").length <= 12;
  /* A list of references also holds names, journals and numbers. Keep what reads like a title: at least four longer words, with small words such as "of" or "in" among them. */
  const likeTitles = text => text.split(/[.?!]\s+|\n/).filter(x => (x.match(/\p{L}{4,}/gu) || []).length >= 4 && /\s(of|in|the|and|for|with|on|an?|to|by|from|among|between|as|is)\s/.test(x) && (x.match(/,/g) || []).length < 5).join(". ");
  function partsOf(lines, from, isPdf, cited) {
    const got = { keywords: "", references: "", introduction: "", discussion: "" };
    let part = "introduction", words = 0;
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i].text, key = /^key ?words?( and phrases)?\s*[:.\u2013-]?\s*/i.exec(text);
      if (key && !got.keywords && i < from + 40) {
        const next = (lines[i + 1] || { text: "" }).text;
        got.keywords = text.slice(key[0].length) || (/[,;]/.test(next) && next.length < 400 ? next : "");
        continue;
      }
      if (i < from) continue;
      if (isPdf && /^[\d\s]+$/.test(text)) continue;
      if (isHeading(lines[i])) {
        const name = text.replace(/^(\d+(\.\d+)*\.?|[ivx]+\.)\s+/i, ""), known = SECTIONS.find(x => x[1].test(name));
        // Inside a paragraph of a PDF, a short line can start with "results" by chance. A heading starts with a capital letter and has no full stop.
        if (known && /^[A-Z\u00c0-\u00de]/.test(name) && !/[a-z]\.$/.test(name) && (!isPdf || name.split(" ").length <= 5)) { if (part !== "references" || known[0] !== "") part = known[0]; else part = ""; continue; }
      }
      words += part === "references" ? 0 : text.split(" ").length;
      if (part) got[part] += text + (part === "references" && !isPdf ? "\n" : " ");
    }
    for (const k of ["introduction", "discussion", "references"]) got[k] = isPdf ? got[k].replace(/(\w)- (?=[a-z])/g, "$1") : got[k];
    got.references = cited && cited.length >= 5 ? cited.join(". ") : likeTitles(got.references);
    return words + got.introduction.length / 6 > 400 ? { parts: got, words } : null;
  }

  function interpret({ lines, dois, isPdf, cited }) {
    const out = { title: "", authors: "", abstract: "", dois };
    const a = lines.findIndex(l => HEAD.test(l.text) && (l.text.length < 30 || /^\S+\s*[:.]/.test(l.text) || isPdf && /^abstract/i.test(l.text)));
    const front = lines.slice(0, a < 0 ? 15 : Math.min(a, 40)).filter(l => !isPdf || l.page <= 2);

    let t = front.findIndex(l => /^title$/i.test(l.style || "") || /^title\s*:\s*\S.{10}/i.test(l.text));
    if (t < 0 && isPdf && front.length) {
      const big = Math.max(...front.filter(l => l.text.length > 8).map(l => l.size));
      t = front.findIndex(l => l.size >= big * 0.98 && l.text.length > 8);
    }
    if (t < 0) t = front.findIndex(l => l.text.replace(/^title\s*:\s*/i, "").length > 20 && !(NOISE.test(l.text) && !/^title\s*:/i.test(l.text)));
    let next = 0;
    if (t >= 0) {
      out.title = front[t].text.replace(/^title\s*:\s*/i, "");
      next = t + 1;
      while (isPdf && next < front.length && Math.abs(front[next].size - front[t].size) < 0.5 && out.title.length < 300 &&
        nameList(front[next].text).length < 2 && !PLACE.test(front[next].text)) out.title += " " + front[next++].text;
    }
    for (let i = next; i < Math.min(front.length, next + 6); i++) {
      const names = nameList(front[i].text);
      if (names.length > 1 || (names.length === 1 && front[i].text.length < 45)) {
        out.authors = names.join(", ");
        for (let k = i + 1; isPdf && k < front.length; k++) {
          const more = nameList(front[k].text);
          if (!more.length) break;
          out.authors += ", " + more.join(", ");
        }
        break;
      }
    }
    let end = a < 0 ? next : a + 1;      // the first line after the abstract
    if (a >= 0) {
      const parts = [lines[a].text.replace(HEAD, "")];
      for (let i = a + 1; i < lines.length && parts.join(" ").length < 3500; i++) {
        // Some abstracts have their own part called "Introduction", so the first lines never end the abstract.
        if (STOP.test(lines[i].text) && (parts.join(" ").length > 200 || !/introduction/i.test(lines[i].text)) && (lines[i].text.length < 45 || /^key ?words?/i.test(lines[i].text))) break;
        end = i + 1;
        if (isPdf && /^\d+$/.test(lines[i].text)) continue; // page and line numbers
        parts.push(lines[i].text);
      }
      out.abstract = parts.join(" ").replace(/(\w)- (?=[a-z])/g, isPdf ? "$1" : "$1- ").replace(/\s+/g, " ").trim();
    }
    return { ...out, whole: partsOf(lines, end, isPdf, cited) };
  }

  async function read(file) {
    const ext = file.name.toLowerCase().split(".").pop();
    if (ext === "docx") return interpret(await docx(await file.arrayBuffer()));
    if (ext === "pdf") return interpret(await pdf(await file.arrayBuffer()));
    if (ext === "txt") {
      const text = await file.text();
      return interpret({ lines: text.split(/\n+/).map(x => ({ text: x.trim() })).filter(x => x.text), dois: cleanDois(text) });
    }
    throw new Error(ext === "doc" ? say("Please save the old .doc file as .docx first.", "请先将旧的 .doc 文件另存为 .docx。") : say("Please choose a Word (.docx), PDF or text file.", "请选择 Word（.docx）、PDF 或文本文件。"));
  }
  return { read, cleanDois, interpret };
})();
