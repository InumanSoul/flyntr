// Unit oracle for the measured renderer's pure range math
// (src/experiment/measured-core.js, embedded verbatim in the runtime).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./arms.mjs";

const src = readFileSync(join(ROOT, "src/experiment/measured-core.js"), "utf8");
const { clamp, upperBound, lowerBound, prefix, range, anchorAt, flowCap, mountCap } =
  new Function(src + "\nreturn { clamp, upperBound, lowerBound, prefix, range, anchorAt, flowCap, mountCap };")();
const P = hs => prefix(new Float64Array(hs.length + 1), hs.length, k => hs[k]);
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

test("brief example: prefix sums, range, gaps", () => {
  const p = P([80, 120, 60, 140]);
  assert.deepEqual([...p], [0, 80, 200, 260, 400]);
  const [first, end] = range(p, 4, 80, 260, 0);
  assert.deepEqual([first, end], [1, 3]);
  assert.equal(p[first], 80, "top gap");
  assert.equal(p[4] - p[end], 140, "bottom gap");
});

test("brief example: row 0 grows to 110, the anchored start moves 80 -> 110", () => {
  const before = P([80, 120, 60, 140]);
  const [pos, off] = anchorAt(before, 4, 80);
  assert.deepEqual([pos, off], [1, 0]);
  const after = P([110, 120, 60, 140]);
  assert.equal(after[pos] + off, 110);
  // A change inside or below the anchor does not move it.
  assert.equal(P([80, 150, 60, 140])[pos] + off, 80);
  assert.equal(P([80, 120, 60, 900])[pos] + off, 80);
});

test("end clamp and beyond-the-end viewports", () => {
  const p = P([80, 120, 60, 140]);
  assert.deepEqual(range(p, 4, 300, 10000, 0), [3, 4]);
  assert.deepEqual(range(p, 4, 400, 900, 0), [4, 4], "past the end mounts nothing");
  assert.deepEqual(range(p, 4, 5000, 6000, 1000), [4, 4]);
  assert.deepEqual(range(p, 4, -500, -10, 0), [0, 0], "above the list mounts nothing");
  assert.deepEqual(range(p, 4, -500, 50, 0), [0, 1]);
});

test("empty, one row, exact boundaries", () => {
  const e = P([]);
  assert.deepEqual(range(e, 0, 0, 500, 500), [0, 0]);
  assert.deepEqual(anchorAt(e, 0, 0), [0, 0]);
  const one = P([97]);
  assert.deepEqual(range(one, 1, 0, 844, 844), [0, 1]);
  assert.deepEqual(anchorAt(one, 1, 50), [0, 50]);
  const p = P([80, 120, 60, 140]);
  // [lo, hi) touching a boundary: a row ending exactly at lo is excluded,
  // a row starting exactly at hi is excluded.
  assert.deepEqual(range(p, 4, 200, 260, 0), [2, 3]);
  assert.deepEqual(range(p, 4, 199.5, 260.5, 0), [1, 4]);
  assert.equal(upperBound(p, 5, 80), 2);
  assert.equal(lowerBound(p, 5, 80), 1);
  assert.equal(clamp(-1, 0, 4), 0);
});

test("seeded random oracle vs brute force (range, anchor, cap)", () => {
  for (const seed of [1, 2, 3, 42, 2026]) {
    const r = rng(seed);
    for (let trial = 0; trial < 400; trial++) {
      const M = Math.floor(r() * 60), m = 40 + Math.floor(r() * 50);
      const hs = Array.from({ length: M }, () => m + r() * 200);
      const p = P(hs);
      const H = 100 + r() * 900, vs = -200 + r() * (p[M] + 400), over = r() < 0.5 ? 0 : H;
      const [f, e] = range(p, M, vs, vs + H, over);
      const lo = Math.max(0, vs - over), hi = Math.min(p[M], vs + H + over);
      const hits = hs.map((_, k) => k).filter(k => p[k] < hi && p[k + 1] > lo);
      if (hits.length) assert.deepEqual([f, e], [hits[0], hits.at(-1) + 1], `seed ${seed} trial ${trial}`);
      else assert.equal(e - f, 0, `seed ${seed} trial ${trial}: nothing intersects`);
      assert.ok(e - f <= flowCap(M, H, H, m), "in-flow rows fit the flow cap");
      assert.ok(flowCap(M, H, H, m) + 1 >= mountCap(M, H, H, m), "the pin adds at most one slot");
      if (M) {
        const [pos, off] = anchorAt(p, M, vs);
        const want = vs < 0 ? 0 : vs >= p[M] ? M - 1 : hs.findIndex((_, k) => p[k] <= vs && vs < p[k + 1]);
        assert.equal(pos, want);
        assert.ok(Math.abs(p[pos] + off - vs) < 1e-9);
      }
    }
  }
});

test("mount cap formula", () => {
  assert.equal(mountCap(10000, 844, 844, 80), Math.ceil((844 + 1688) / 80) + 3);
  assert.equal(mountCap(5, 844, 844, 80), 5);
  assert.equal(mountCap(0, 844, 844, 80), 0);
});
