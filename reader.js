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

  /* A .docx file is a zip archive. Unpack one entry with the browser's own decompressor. */
  async function unzip(buffer, wanted) {
    const v = new DataView(buffer), n = buffer.byteLength;
    let e = n - 22;
    while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error("This does not look like a Word .docx file.");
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
    throw new Error("No text was found in this Word file.");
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
    return { lines, dois: cleanDois(codes + " " + lines.map(l => l.text).join(" ")) };
  }

  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve();
    return new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = PDFJS + "pdf.min.js";
      s.integrity = PDFJS_HASH;
      s.crossOrigin = "anonymous";
      s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.js"; ok(); };
      s.onerror = () => fail(new Error("The PDF reader could not be loaded. Please paste the abstract instead."));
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
  const NOISE = /^(title( page)?|running (head|title)|short title|manuscript|article|research article|original (article|research)|word count|corresponding author|draft|version|page \d+|\d+)\b/i;
  const PLACE = /universit|department|institut|school of|college|hospital|center for|centre for|@|affiliation|correspond|https?:|orcid/i;

  /* A line of names: every word is capitalised, an initial, or a particle such as "van". */
  function nameList(s) {
    if (PLACE.test(s)) return [];
    const names = Engine.parseAuthors(s.replace(/^authors?\s*:\s*/i, ""));
    const ok = n => n.split(" ").length <= 5 && n.split(" ").every(w => /^(\p{Lu}|(de|van|von|der|den|del|la|le|da|di|dos|el|al|bin|ter|ten)$)/u.test(w));
    return names.length && names.every(ok) ? names : [];
  }

  function interpret({ lines, dois, isPdf }) {
    const out = { title: "", authors: "", abstract: "", dois };
    const a = lines.findIndex(l => HEAD.test(l.text) && (l.text.length < 30 || /^\S+\s*[:.]/.test(l.text) || isPdf && /^abstract/i.test(l.text)));
    const front = lines.slice(0, a < 0 ? 15 : Math.min(a, 40)).filter(l => !isPdf || l.page <= 2);

    let t = front.findIndex(l => /^title$/i.test(l.style || ""));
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
    if (a >= 0) {
      const parts = [lines[a].text.replace(HEAD, "")];
      for (let i = a + 1; i < lines.length && parts.join(" ").length < 3500; i++) {
        if (STOP.test(lines[i].text) && (lines[i].text.length < 45 || /^key ?words?/i.test(lines[i].text))) break;
        if (isPdf && /^\d+$/.test(lines[i].text)) continue; // page and line numbers
        parts.push(lines[i].text);
      }
      out.abstract = parts.join(" ").replace(/(\w)- (?=[a-z])/g, isPdf ? "$1" : "$1- ").replace(/\s+/g, " ").trim();
    }
    return out;
  }

  async function read(file) {
    const ext = file.name.toLowerCase().split(".").pop();
    if (ext === "docx") return interpret(await docx(await file.arrayBuffer()));
    if (ext === "pdf") return interpret(await pdf(await file.arrayBuffer()));
    if (ext === "txt") {
      const text = await file.text();
      return interpret({ lines: text.split(/\n+/).map(x => ({ text: x.trim() })).filter(x => x.text), dois: cleanDois(text) });
    }
    throw new Error(ext === "doc" ? "Please save the old .doc file as .docx first." : "Please choose a Word (.docx), PDF or text file.");
  }
  return { read, cleanDois };
})();
