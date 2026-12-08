// Index computation pipeline. Pure functions; see DESIGN.md §3.
//
//   quotes -> normalize -> MAD outlier filter -> weighted median (raw)
//          -> EMA smoothing (half-life) -> step clamp -> publish
//   dispersion = (P75 - P25) / median, in bps

export interface Quote {
  source: string;
  gpu: string; // e.g. "H100"
  /** Price for the whole offer per hour, USD */
  pricePerHour: number;
  /** GPUs included in the offer (8 for an 8x node). Default 1. */
  gpusPerOffer?: number;
  /** Relative trust/volume weight. Default 1. */
  weight?: number;
  ts?: number; // unix seconds
}

export interface NormalizedQuote {
  source: string;
  price: number; // USD per single GPU-hour
  weight: number;
}

export interface PipelineConfig {
  gpu: string;
  madK: number; // drop |x - med| > madK * 1.4826 * MAD
  halfLifeSec: number; // EMA half-life
  maxStepBps: number; // max change per publish
  maxQuoteAgeSec: number; // drop quotes older than this
  minPrice: number; // sanity floor (USD/GPU-hour)
  maxPrice: number; // sanity ceiling
}

export const DEFAULT_PIPELINE: PipelineConfig = {
  gpu: "H100",
  madK: 3,
  halfLifeSec: 2 * 3600,
  maxStepBps: 200, // 2%
  maxQuoteAgeSec: 6 * 3600,
  minPrice: 0.05,
  maxPrice: 100,
};

export function normalize(quotes: Quote[], cfg: PipelineConfig, nowSec: number): NormalizedQuote[] {
  const out: NormalizedQuote[] = [];
  for (const q of quotes) {
    if (q.gpu.toUpperCase() !== cfg.gpu.toUpperCase()) continue;
    const n = q.gpusPerOffer ?? 1;
    if (!(n > 0) || !Number.isFinite(q.pricePerHour)) continue;
    if (q.ts !== undefined && nowSec - q.ts > cfg.maxQuoteAgeSec) continue;
    const price = q.pricePerHour / n;
    if (price < cfg.minPrice || price > cfg.maxPrice) continue;
    out.push({ source: q.source, price, weight: q.weight ?? 1 });
  }
  return out;
}

export function median(xs: number[]): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function quantile(xs: number[], q: number): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export function madFilter(qs: NormalizedQuote[], k: number): NormalizedQuote[] {
  if (qs.length < 3) return qs; // not enough points to call anything an outlier
  const prices = qs.map((q) => q.price);
  const med = median(prices);
  const mad = median(prices.map((p) => Math.abs(p - med)));
  if (mad === 0) return qs.filter((q) => q.price === med || Math.abs(q.price - med) / med < 0.5);
  const limit = k * 1.4826 * mad;
  return qs.filter((q) => Math.abs(q.price - med) <= limit);
}

export function weightedMedian(qs: NormalizedQuote[]): number {
  if (qs.length === 0) return NaN;
  const s = [...qs].sort((a, b) => a.price - b.price);
  const total = s.reduce((a, q) => a + q.weight, 0);
  let acc = 0;
  for (let i = 0; i < s.length; i++) {
    acc += s[i].weight;
    if (acc > total / 2) return s[i].price;
    if (acc === total / 2) return (s[i].price + s[i + 1].price) / 2;
  }
  return s[s.length - 1].price;
}

export function dispersionBps(qs: NormalizedQuote[]): number {
  if (qs.length < 2) return 0;
  const p = qs.map((q) => q.price);
  const med = median(p);
  return Math.round(((quantile(p, 0.75) - quantile(p, 0.25)) / med) * 10_000);
}

export function emaStep(prev: number | undefined, raw: number, dtSec: number, halfLifeSec: number): number {
  if (prev === undefined || !Number.isFinite(prev)) return raw;
  const alpha = 1 - Math.pow(2, -Math.max(dtSec, 0) / halfLifeSec);
  return prev + alpha * (raw - prev);
}

export function clampStep(prev: number | undefined, next: number, maxStepBps: number): number {
  if (prev === undefined) return next;
  const lim = (prev * maxStepBps) / 10_000;
  return Math.min(prev + lim, Math.max(prev - lim, next));
}

export interface IndexState {
  value?: number; // last published USD/GPU-hour
  ts?: number; // last publish time (unix sec)
}

export interface IndexResult {
  price: number; // USD per GPU-hour
  priceE6: bigint;
  raw: number;
  dispersionBps: number;
  numSources: number;
  kept: NormalizedQuote[];
  dropped: NormalizedQuote[];
}

export function computeIndex(quotes: Quote[], state: IndexState, cfg: PipelineConfig, nowSec: number): IndexResult {
  const norm = normalize(quotes, cfg, nowSec);
  const kept = madFilter(norm, cfg.madK);
  if (kept.length === 0) throw new Error("no usable quotes");
  const dropped = norm.filter((q) => !kept.includes(q));
  const raw = weightedMedian(kept);
  const dt = state.ts !== undefined ? nowSec - state.ts : 0;
  const smoothed = emaStep(state.value, raw, dt, cfg.halfLifeSec);
  const price = clampStep(state.value, smoothed, cfg.maxStepBps);
  const sources = new Set(kept.map((q) => q.source));
  return {
    price,
    priceE6: BigInt(Math.round(price * 1_000_000)),
    raw,
    dispersionBps: dispersionBps(kept),
    numSources: Math.min(sources.size, 255),
    kept,
    dropped,
  };
}
