/* Ronda: the turning fan of journal covers on the start page.
 * The covers are not part of this site. Each one is loaded from its publisher; the
 * list in data/covers.json says which issues to ask for (tools/update_covers.py). */
"use strict";
const Cards = (() => {
  /* All addresses worth trying for one journal, newest issue first. If a cover cannot be loaded, the one before it is shown. */
  function sources(c) {
    if (c.fixed) return [...c.fixed.map(url => ({ url, issue: c.issue })), ...(c.older || [])];
    return c.issues.flatMap(([v, n]) => {
      const [v0, y0, per] = c.year || [v, 0, 1], fill = a => a.replace("{v}", v).replace("{n}", n).replace("{y}", y0 + Math.floor((v - v0) / per));
      const light = c.light && c.light[`${v}/${n}`];                      // a smaller picture, known for some issues
      return [...(light ? [light] : []), ...c.address.map(fill)].map(url => ({ url, issue: `volume ${v}, issue ${n}` }));
    });
  }
  const PATIENCE = 6000;      // milliseconds before the next address is tried
  /* Resolves with the first address that gives a real picture, or null. */
  function load(img, list) {
    return new Promise(done => {
      let i = -1, timer = 0;
      const next = () => {
        clearTimeout(timer);
        if (++i >= list.length) return done(null);
        img.src = list[i].url;
        if (i < list.length - 1) timer = setTimeout(next, PATIENCE);      // some servers never answer for an issue that is not out yet
      };
      img.addEventListener("load", () => { if (img.naturalWidth < 100) return next(); clearTimeout(timer); done(list[i]); });
      img.addEventListener("error", next);
      next();
    });
  }

  function start(fan, covers, onOpen) {
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    // The list starts with the most important journals: first in the middle, the next ones to its right and left in turn.
    const ring = [...covers.filter((c, i) => i === 0 || i % 2), ...covers.filter((c, i) => i && i % 2 === 0).reverse()];
    const cards = ring.map(c => {
      const b = document.createElement("button"), s = document.createElement("span"), img = new Image();
      b.type = "button";
      s.textContent = c.label;
      img.alt = "";
      img.draggable = false;
      img.referrerPolicy = "no-referrer";
      b.append(s, img);
      b.addEventListener("click", e => { if (e.detail) b.blur(); if (!moved) onOpen({ ...c, cover: b.cover && b.cover.url, issue: b.cover && b.cover.issue }); });
      b.addEventListener("focus", () => { if (b.matches(":focus-visible")) turnTo(cards.indexOf(b)); });
      b.fetchCover = () => {
        b.fetchCover = null;
        load(img, sources(c)).then(found => {
          if (found) { b.cover = found; b.classList.add("ready"); return; }
          cards.splice(cards.indexOf(b), 1);           // no cover, no card
          b.remove();
          front = -1;
          place();
        });
      };
      fan.append(b);
      return b;
    });
    let step = 8.6, radius = 1500, sight = 40, offset = 0, speed = 0, goal = null, held = null, moved = false, over = false, last = 0, front = -1;

    function measure() {
      const css = getComputedStyle(fan);
      radius = parseFloat(css.getPropertyValue("--r"));
      step = parseFloat(css.getPropertyValue("--w")) / radius * 180 / Math.PI * 1.07;
      sight = Math.asin(Math.min(1, fan.clientWidth / 2 / radius)) * 180 / Math.PI + step * 1.6;       // covers are loaded shortly before they come into view
    }
    const gap = () => Math.max(step, 90 / cards.length);      // with few covers they stand further apart, so the ring never shows an end
    function place() {
      const step = gap(), round = step * cards.length;
      let best = 0, near = 1e9;
      cards.forEach((b, i) => {
        const a = ((i * step + offset + round / 2) % round + round) % round - round / 2;
        const hidden = Math.abs(a) > 58;
        b.style.setProperty("--a", a.toFixed(3) + "deg");
        if (b.hidden !== hidden) b.hidden = hidden;
        if (b.fetchCover && Math.abs(a) < sight) b.fetchCover();
        if (Math.abs(a) < near) { near = Math.abs(a); best = i; }
      });
      if (best !== front) { cards.forEach((b, i) => { b.tabIndex = i === best ? 0 : -1; }); front = best; }
    }
    function turnTo(i) {
      const step = gap(), round = step * cards.length, a = i * step + offset;
      goal = offset - (((a + round / 2) % round + round) % round - round / 2);
      if (calm.matches) { offset = goal; goal = null; place(); }
    }
    function tick(now) {
      const dt = Math.min(0.05, (now - last) / 1000 || 0);
      last = now;
      if (fan.offsetParent && !document.hidden) {
        const resting = calm.matches || fan.querySelector(":focus-visible") || document.querySelector("dialog[open]");
        if (goal !== null) {
          offset += (goal - offset) * Math.min(1, dt * 7);
          if (Math.abs(goal - offset) < 0.02) { offset = goal; goal = null; }
          place();
        } else if (!held) {
          const wish = resting ? 0 : over ? -0.5 : -1.1;             // degrees per second, slower under the mouse
          speed += (wish - speed) * Math.min(1, dt * 2.5);
          if (Math.abs(speed) > 0.005) { offset += speed * dt; place(); }
        }
      }
      requestAnimationFrame(tick);
    }
    fan.addEventListener("pointerenter", e => { if (e.pointerType === "mouse") over = true; });
    fan.addEventListener("pointerleave", () => { over = false; });
    fan.addEventListener("pointerdown", e => { if (e.button) return; held = { x: e.clientX, from: offset, at: e.timeStamp, px: e.clientX }; moved = false; goal = null; speed = 0; });
    addEventListener("pointermove", e => {
      if (!held) return;
      const dx = e.clientX - held.x;
      if (Math.abs(dx) > 6 && !moved) { moved = true; fan.classList.add("held"); }
      if (!moved) return;
      const next = held.from + dx / radius * 180 / Math.PI, dt = (e.timeStamp - held.at) / 1000;
      if (dt > 0) speed = Math.max(-60, Math.min(60, (e.clientX - held.px) / radius * 180 / Math.PI / dt));
      held.at = e.timeStamp;
      held.px = e.clientX;
      offset = next;
      place();
    });
    const release = () => { if (held && fan.contains(document.activeElement)) document.activeElement.blur(); held = null; fan.classList.remove("held"); setTimeout(() => { moved = false; }); };
    addEventListener("pointerup", release);
    addEventListener("pointercancel", release);
    fan.addEventListener("wheel", e => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      offset -= e.deltaX / radius * 180 / Math.PI;
      place();
    }, { passive: false });
    fan.addEventListener("keydown", e => {
      const move = { ArrowRight: 1, ArrowLeft: -1 }[e.key], at = cards.indexOf(document.activeElement);
      if (!move || at < 0) return;
      e.preventDefault();
      const to = (at + move + cards.length) % cards.length;
      cards[to].hidden = false;
      cards[to].tabIndex = 0;
      cards[to].focus();
      turnTo(to);
    });
    addEventListener("resize", () => { measure(); place(); });
    measure();
    place();
    requestAnimationFrame(tick);
  }
  return { start };
})();
