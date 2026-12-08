import { test } from "node:test";
import assert from "node:assert/strict";
import * as p from "./pipeline";

const cfg = p.DEFAULT_PIPELINE;
const now = 1_800_000_000;

const q = (source: string, pricePerHour: number, extra: Partial<p.Quote> = {}): p.Quote => ({
  source,
  gpu: "H100",
  pricePerHour,
  ts: now,
  ...extra,
});

test("normalizes multi-GPU offers to per-GPU price", () => {
  const n = p.normalize([q("a", 16, { gpusPerOffer: 8 })], cfg, now);
  assert.equal(n[0].price, 2);
});

test("drops other GPUs, stale quotes and absurd prices", () => {
  const n = p.normalize(
    [q("a", 2), q("b", 2, { gpu: "A100" }), q("c", 2, { ts: now - 7 * 3600 }), q("d", 5000)],
    cfg,
    now,
  );
  assert.deepEqual(n.map((x) => x.source), ["a"]);
});

test("MAD filter removes a manipulated quote", () => {
  const n = p.normalize([q("a", 2.0), q("b", 2.1), q("c", 1.95), q("d", 2.05), q("evil", 9.0)], cfg, now);
  const kept = p.madFilter(n, cfg.madK);
  assert.ok(!kept.some((x) => x.source === "evil"));
  assert.equal(kept.length, 4);
});

test("weighted median respects weights", () => {
  const m = p.weightedMedian([
    { source: "a", price: 1, weight: 1 },
    { source: "b", price: 2, weight: 1 },
    { source: "c", price: 3, weight: 5 },
  ]);
  assert.equal(m, 3);
});

test("EMA moves half way after one half-life", () => {
  const v = p.emaStep(2, 3, cfg.halfLifeSec, cfg.halfLifeSec);
  assert.ok(Math.abs(v - 2.5) < 1e-9);
});

test("step clamp limits a jump to maxStepBps", () => {
  assert.ok(Math.abs(p.clampStep(2, 3, 200) - 2.04) < 1e-9);
  assert.ok(Math.abs(p.clampStep(2, 1, 200) - 1.96) < 1e-9);
});

test("computeIndex end to end", () => {
  const quotes = [q("a", 2.0), q("b", 2.2), q("c", 1.9), q("d", 16.8, { gpusPerOffer: 8 })];
  const first = p.computeIndex(quotes, {}, cfg, now);
  assert.equal(first.numSources, 4);
  assert.ok(first.price > 1.9 && first.price < 2.2);
  assert.equal(first.priceE6, BigInt(Math.round(first.price * 1e6)));

  // a sudden spike is smoothed and clamped
  const spike = [q("a", 4), q("b", 4.1), q("c", 3.9)];
  const next = p.computeIndex(spike, { value: first.price, ts: now - 300 }, cfg, now);
  assert.ok(next.price <= first.price * 1.02 + 1e-9);
});
