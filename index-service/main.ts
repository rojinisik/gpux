// Index service: gathers quotes, computes the index and publishes it on-chain.
//
// Env:
//   RPC_URL, WALLET (index authority keypair), MARKET_SYMBOL (default H100-USD)
//   INDEX_SOURCES   comma list: simulated,manual,http   (default: simulated)
//   MANUAL_QUOTES   path to quotes JSON (for "manual")
//   HTTP_SOURCES    path to JSON array of HttpJsonSourceConfig (for "http")
//   PUBLISH_EVERY   seconds between publishes (default 300)
//   STATE_FILE      where the EMA state is kept (default index-service/.state.json)
//   DRY_RUN=1       compute and print, don't send transactions
//   ONCE=1          publish a single time and exit
//   SHOCK_FILE      demo: if this file exists with {"pct":0.1}, simulated price jumps 10% once

import "dotenv/config";
import * as fs from "fs";
import * as path from "path";
import { computeIndex, DEFAULT_PIPELINE, IndexState, Quote } from "./pipeline";
import { HttpJsonSource, HttpJsonSourceConfig, ManualFileSource, QuoteSource, SimulatedSource } from "./sources";

const SYMBOL = process.env.MARKET_SYMBOL ?? "H100-USD";
const EVERY = Number(process.env.PUBLISH_EVERY ?? 300);
const STATE_FILE = process.env.STATE_FILE ?? path.join(__dirname, ".state.json");
const DRY = process.env.DRY_RUN === "1";
const ONCE = process.env.ONCE === "1";
const GPU = SYMBOL.split("-")[0];

function buildSources(): { sources: QuoteSource[]; sim?: SimulatedSource } {
  const names = (process.env.INDEX_SOURCES ?? "simulated").split(",").map((s) => s.trim());
  const sources: QuoteSource[] = [];
  let sim: SimulatedSource | undefined;
  for (const n of names) {
    if (n === "simulated") sources.push((sim = new SimulatedSource(GPU)));
    else if (n === "manual") sources.push(new ManualFileSource(process.env.MANUAL_QUOTES ?? path.join(__dirname, "quotes.json")));
    else if (n === "http") {
      const file = process.env.HTTP_SOURCES ?? path.join(__dirname, "http-sources.json");
      const cfgs: HttpJsonSourceConfig[] = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const c of cfgs) sources.push(new HttpJsonSource(c));
    } else throw new Error(`unknown source: ${n}`);
  }
  return { sources, sim };
}

function loadState(): IndexState {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}

function saveState(s: IndexState) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(s));
}

async function gather(sources: QuoteSource[]): Promise<Quote[]> {
  const results = await Promise.allSettled(sources.map((s) => s.fetch()));
  const quotes: Quote[] = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") quotes.push(...r.value);
    else console.warn(`[index] source ${sources[i].name} failed: ${r.reason}`);
  });
  return quotes;
}

async function main() {
  const { sources, sim } = buildSources();
  let publish: ((priceE6: bigint, disp: number, n: number) => Promise<string>) | undefined;
  let chainPrice: number | undefined;

  if (!DRY) {
    const anchor = await import("@coral-xyz/anchor");
    const { getProgram, fetchIndex, toBig } = await import("../client/program");
    const { marketAddresses } = await import("../client/pda");
    const { program, wallet } = getProgram();
    const addrs = marketAddresses(program.programId, SYMBOL);
    const idx = await fetchIndex(program, addrs.priceIndex);
    if (toBig(idx.price) > 0n) chainPrice = Number(toBig(idx.price)) / 1e6;
    publish = (priceE6, disp, n) =>
      (program.methods as any)
        .updateIndex(new anchor.BN(priceE6.toString()), disp, n)
        .accountsPartial({ indexAuthority: wallet.publicKey, market: addrs.market, priceIndex: addrs.priceIndex })
        .rpc();
    console.log(`[index] publishing ${SYMBOL} to ${addrs.priceIndex.toBase58()} as ${wallet.publicKey.toBase58()}`);
  }

  const state = loadState();
  // If the chain already has a value and our local state is missing, start from the chain.
  if (state.value === undefined && chainPrice !== undefined) state.value = chainPrice;

  const tick = async () => {
    if (sim && process.env.SHOCK_FILE && fs.existsSync(process.env.SHOCK_FILE)) {
      const { pct } = JSON.parse(fs.readFileSync(process.env.SHOCK_FILE, "utf8"));
      sim.shock(Number(pct));
      fs.unlinkSync(process.env.SHOCK_FILE);
      console.log(`[index] demo shock applied: ${pct}`);
    }
    const now = Math.floor(Date.now() / 1000);
    const quotes = await gather(sources);
    const r = computeIndex(quotes, state, { ...DEFAULT_PIPELINE, gpu: GPU }, now);
    console.log(
      `[index] raw=${r.raw.toFixed(4)} index=${r.price.toFixed(4)} disp=${r.dispersionBps}bps sources=${r.numSources} dropped=${r.dropped.length}`,
    );
    if (publish) {
      const sig = await publish(r.priceE6, Math.min(r.dispersionBps, 65_535), r.numSources);
      console.log(`[index] published ${sig}`);
    }
    state.value = r.price;
    state.ts = now;
    saveState(state);
  };

  await tick().catch((e) => console.error("[index] tick failed:", e.message ?? e));
  if (ONCE) return;
  setInterval(() => tick().catch((e) => console.error("[index] tick failed:", e.message ?? e)), EVERY * 1000);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
