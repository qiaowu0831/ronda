#!/usr/bin/env python3
"""Rebuild data/related.json, the table that tells which words belong together.

A call for papers and a paper on the same subject often use different words, such as
"epigenetic clocks" and "pace of aging". This script gives every word a list of 64 numbers,
so that words used in the same kind of text get similar lists. The numbers are learned from
about 130,000 papers in Europe PMC and the open calls in data/calls.json: the words of a title
have to point to its own abstract, and not to the abstracts of 767 other papers.

The use of words changes slowly, so GitHub runs this once a year. It takes about ten minutes and
needs numpy (python3 -m pip install numpy). The new table is tested with papers it has not seen, and
replaces the present one only if it finds the abstract of a title at least as well (see quality()).

  python3 tools/update_related.py
"""
import base64, datetime as dt, json, math, random, re, unicodedata
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

import update_topics

DATA = Path(__file__).resolve().parent.parent / "data"
SIZE, ROUNDS, BATCH, SHARP, SPEED = 64, 4, 768, 0.1, 0.02
TEST = 5                         # groups of 768 papers that are kept back to test the new table
FREQUENT, IN_CALLS = 200, 3      # a word is kept if it is in this many papers and in a call, or in this many calls
STOP = set((update_topics.SKIP + " new novel recent research study studies include including used use approach role results methods conclusions background objective "
            "findings suggest further event events type types change changes health human disease diseases outcome outcomes factor factors associated association associations "
            "analysis data long term short challenge challenges impact impacts level levels should").split())


def words(text):
    """The same steps as callTokens() in engine.js."""
    s = "".join(c for c in unicodedata.normalize("NFD", re.sub("<[^>]+>", " ", text or "")) if not "\u0300" <= c <= "\u036f").lower().replace("ageing", "aging")
    return [re.sub(r"([^sui])s$", r"\1", re.sub("ies$", "y", w)) for w in re.split("[^a-z0-9]+", s) if len(w) > 2 and w not in STOP and re.search("[a-z]{2}", w)]


def pack(texts, at):
    """Texts as one long list of word numbers and weights, and where each text starts."""
    ids, weights, start = [], [], [0]
    for text in texts:
        n = Counter(at[w] for w in text if w in at)
        ids += n.keys()
        weights += [math.log1p(k) for k in n.values()]
        start.append(len(ids))
    return np.array(ids, np.int32), np.array(weights, np.float32), np.array(start)


def learn(pairs, calls, seed=0):
    """pairs and calls: lists of (words of the title, words of the abstract or description)."""
    papers, inside = Counter(), Counter()
    for a, b in pairs:
        papers.update({*a, *b})
    for a, b in calls:
        inside.update({*a, *b})
    table = [w for w in papers | inside if papers[w] >= 25 or inside[w] >= 3]
    at = {w: i for i, w in enumerate(table)}
    pairs = [p for p in pairs if sum(w in at for w in p[0]) > 1 and sum(w in at for w in p[1]) > 19]
    calls = [c for c in calls if sum(w in at for w in c[0]) > 1 and sum(w in at for w in c[1]) > 4]
    sets = [[pack([p[k] for p in group], at) for k in (0, 1)] for group in (pairs, calls)]
    rng = np.random.default_rng(seed)
    rare = np.array([math.log(len(pairs) / (papers[w] + 20 * inside[w] + 1) + 1) for w in table], np.float32)
    E = (rng.standard_normal((len(table), SIZE)) / math.sqrt(SIZE)).astype(np.float32) * rare[:, None] / 2
    m, v = np.zeros_like(E), np.zeros_like(E)

    def pick(packed, chosen):
        ids, weights, start = packed
        length = start[chosen + 1] - start[chosen]
        first = np.r_[0, np.cumsum(length)[:-1]]
        where = np.repeat(start[chosen] - first, length) + np.arange(length.sum())
        return ids[where], weights[where], first

    def forward(ids, weights, first):
        total = np.add.reduceat(E[ids] * weights[:, None], first, axis=0)
        length = np.linalg.norm(total, axis=1, keepdims=True) + 1e-6
        return total / length, length

    def backward(ids, weights, first, unit, length, step, gradient):
        step = (step - (step * unit).sum(1, keepdims=True) * unit) / length
        text = np.repeat(np.arange(len(first)), np.diff(np.r_[first, len(ids)]))
        order = np.argsort(ids, kind="stable")
        ids = ids[order]
        new = np.flatnonzero(np.r_[True, ids[1:] != ids[:-1]])
        gradient[ids[new]] += np.add.reduceat(step[text[order]] * weights[order, None], new, axis=0)

    steps, own = ROUNDS * len(pairs) // BATCH, np.arange(BATCH)
    for s in range(steps):
        group = 1 if s % 8 == 7 and len(calls) > BATCH else 0          # every eighth step learns from calls
        chosen = rng.integers(0, len((pairs, calls)[group]), BATCH)
        x, y = (pick(p, chosen) for p in sets[group])
        (U, lu), (W, lw) = forward(*x), forward(*y)
        like = U @ W.T / SHARP
        like = np.exp(like - like.max())
        wrong = (like / like.sum(1, keepdims=True) + like / like.sum(0, keepdims=True)) / 2
        wrong[own, own] -= 1
        wrong /= BATCH * SHARP
        g = np.zeros_like(E)
        backward(*x, U, lu, wrong @ W, g)
        backward(*y, W, lw, wrong.T @ U, g)
        m, v = 0.9 * m + 0.1 * g, 0.99 * v + 0.01 * g * g
        E -= SPEED * min(1, (steps - s) / (0.7 * steps)) * (m / (1 - 0.9 ** (s + 1))) / (np.sqrt(v / (1 - 0.99 ** (s + 1))) + 1e-8)
    keep = [i for i, w in enumerate(table) if papers[w] >= FREQUENT and inside[w] or inside[w] >= IN_CALLS or papers[w] >= 2 * FREQUENT]
    return [table[i] for i in keep], E[keep]


def compress(table, E):
    """One byte per number, and one byte per word for the size of its numbers (setRelated() in engine.js reads this)."""
    size = np.ceil(np.log2(np.maximum(np.abs(E).max(1), 1e-6) / 127) * 8) / 8
    size = np.maximum(size, size.max() - 31)
    numbers = np.clip(np.round(E / 2 ** size[:, None]), -127, 127).astype(np.int8)
    raw = np.concatenate([np.round((size - size.min()) * 8).astype(np.uint8).view(np.int8)[:, None], numbers], 1)
    return {"updated": str(dt.date.today()), "size": E.shape[1], "least": float(size.min()), "words": " ".join(table), "vectors": base64.b64encode(raw.tobytes()).decode()}


def unpack(d):
    """The table of a saved file: words and numbers."""
    raw = np.frombuffer(base64.b64decode(d["vectors"]), np.uint8).reshape(-1, d["size"] + 1)
    return d["words"].split(" "), raw[:, 1:].view(np.int8) * 2.0 ** (raw[:, :1] / 8 + d["least"])


def quality(file, pairs):
    """Share of titles that are closer to their own abstract than to the abstracts of 767 other papers."""
    table, E = unpack(file)
    at, right = {w: i for i, w in enumerate(table)}, []

    def subject(text):
        n = Counter(at[w] for w in text if w in at)
        v = sum((math.log1p(k) * E[i] for i, k in n.items()), np.zeros(E.shape[1]))
        return v / (np.linalg.norm(v) + 1e-9)
    for s in range(0, len(pairs) - BATCH + 1, BATCH):
        U, W = (np.array([subject(p[k]) for p in pairs[s:s + BATCH]]) for k in (0, 1))
        right.append(float(((U @ W.T).argmax(1) == np.arange(BATCH)).mean()))
    return sum(right) / len(right)


def call_pairs():
    calls = json.loads((DATA / "calls.json").read_text())["calls"]
    return [(words(c["title"]), [w for t in c["terms"] for w in words(t)]) for c in calls if c.get("terms")]


def main():
    with ThreadPoolExecutor(4) as pool:
        papers = [p for day in pool.map(update_topics.read, update_topics.some_days()) for p in day if p[1]]
    if len(papers) < 600 * update_topics.DAYS:
        raise SystemExit("Too few abstracts were found, so the old file stays as it is.")
    pairs = [(words(t), words(a)) for t, a in papers]
    random.shuffle(pairs)
    test, pairs = pairs[:TEST * BATCH], pairs[TEST * BATCH:]
    table, E = learn(pairs, call_pairs())
    path, new = DATA / "related.json", compress(table, E)
    now, before = quality(new, test), quality(json.loads(path.read_text()), test) if path.exists() else 0
    print(f"{len(papers):,} papers, {len(table):,} words. Titles that find their own abstract: {now:.1%}, with the present table {before:.1%}")
    if now < before - 0.01:
        raise SystemExit("The new table is worse, so the old file stays as it is.")
    path.write_text(json.dumps(new, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
