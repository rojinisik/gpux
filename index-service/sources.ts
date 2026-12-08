// Quote sources for the index. Each adapter returns raw quotes; the pipeline does the rest.
//
// Included:
//  - ManualFileSource: reads a JSON file of quotes (team-maintained or written by your own scrapers)
//  - HttpJsonSource:   generic GET + JSON path extraction; configure it per provider after
//                      verifying that provider's public API and terms of use
//  - SimulatedSource:  several synthetic providers with a shared random walk (demo / localnet)

import * as fs from "fs";
import { Quote } from "./pipeline";

export interface QuoteSource {
  name: string;
  fetch(): Promise<Quote[]>;
}

export class ManualFileSource implements QuoteSource {
  name = "manual";
  constructor(private file: string) {}
  async fetch(): Promise<Quote[]> {
    if (!fs.existsSync(this.file)) return [];
    const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
    const arr: Quote[] = Array.isArray(data) ? data : data.quotes;
    return arr ?? [];
  }
}

export interface HttpJsonSourceConfig {
  name: string;
  url: string;
  gpu: string;
  /** Dot path to an array of offers in the response, e.g. "data.offers". Empty = root. */
  listPath?: string;
  /** Field holding the offer's hourly price (dot path inside each offer). */
  priceField: string;
  /** Optional field for GPU count per offer. */
  gpuCountField?: string;
  /** Optional filter: field + substring that identifies the GPU model, e.g. "gpu_name" / "H100". */
  modelField?: string;
  modelMatch?: string;
  /** Multiply the price field by this (e.g. 0.01 if the API reports cents). */
  priceMultiplier?: number;
  weight?: number;
  headers?: Record<string, string>;
}

const getPath = (obj: any, path?: string) =>
  !path ? obj : path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);

export class HttpJsonSource implements QuoteSource {
  name: string;
  constructor(private cfg: HttpJsonSourceConfig) {
    this.name = cfg.name;
  }
  async fetch(): Promise<Quote[]> {
    const res = await fetch(this.cfg.url, { headers: this.cfg.headers });
    if (!res.ok) throw new Error(`${this.name}: HTTP ${res.status}`);
    const body = await res.json();
    const list = getPath(body, this.cfg.listPath);
    if (!Array.isArray(list)) throw new Error(`${this.name}: listPath did not resolve to an array`);
    const now = Math.floor(Date.now() / 1000);
    const out: Quote[] = [];
    for (const offer of list) {
      if (this.cfg.modelField && this.cfg.modelMatch) {
        const model = String(getPath(offer, this.cfg.modelField) ?? "");
        if (!model.toUpperCase().includes(this.cfg.modelMatch.toUpperCase())) continue;
      }
      const price = Number(getPath(offer, this.cfg.priceField)) * (this.cfg.priceMultiplier ?? 1);
      if (!Number.isFinite(price)) continue;
      const gpus = this.cfg.gpuCountField ? Number(getPath(offer, this.cfg.gpuCountField)) : 1;
      out.push({ source: this.name, gpu: this.cfg.gpu, pricePerHour: price, gpusPerOffer: gpus || 1, weight: this.cfg.weight, ts: now });
    }
    return out;
  }
}

/**
 * Synthetic market for demos: one hidden "true" price doing a mean-reverting random walk,
 * and N providers quoting around it with their own premium and noise.
 */
export class SimulatedSource implements QuoteSource {
  name = "simulated";
  private truePrice: number;
  private premiums: number[];
  constructor(
    private gpu = "H100",
    start = 2.1,
    private providers = 5,
    private volPerTick = 0.004,
    private anchor = start,
  ) {
    this.truePrice = start;
    this.premiums = Array.from({ length: providers }, () => (Math.random() - 0.5) * 0.12);
  }
  /** Push the hidden price for demos ("GPU shortage!"). */
  shock(pct: number) {
    this.truePrice *= 1 + pct;
  }
  async fetch(): Promise<Quote[]> {
    const z = gaussian();
    const revert = 0.02 * (this.anchor - this.truePrice);
    this.truePrice = Math.max(0.2, this.truePrice * (1 + this.volPerTick * z) + revert);
    const now = Math.floor(Date.now() / 1000);
    return this.premiums.map((prem, i) => ({
      source: `sim-provider-${i + 1}`,
      gpu: this.gpu,
      pricePerHour: this.truePrice * (1 + prem + 0.01 * gaussian()),
      ts: now,
    }));
  }
}

function gaussian(): number {
  const u = 1 - Math.random();
  const v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
