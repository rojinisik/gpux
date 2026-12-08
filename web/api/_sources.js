// Live H100 (SXM, 80GB) on-demand rental quotes from public marketplace APIs, normalized to USD per GPU-hour.
// Every adapter returns { name, price, count, detail } or throws. One bad source never blocks the others.
const TIMEOUT_MS = 7000;
const UA = { "user-agent": "gpu-perps-index/0.1 (+https://gpu-perps.vercel.app)", accept: "application/json" };

async function getJson(url, init = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { ...init, headers: { ...UA, ...(init.headers || {}) }, signal: ctl.signal });
    const text = await r.text();
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 160)}`);
    try { return JSON.parse(text); } catch { throw new Error(`not JSON: ${text.slice(0, 160)}`); }
  } finally { clearTimeout(t); }
}

const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const sane = (p) => Number.isFinite(p) && p > 0.3 && p < 30; // a per-GPU-hour H100 price outside this is a data error

// Vast.ai marketplace: verified, rentable, on-demand H100 SXM offers. Hosts list whole machines, so divide by GPU count.
// Provider value = median per-GPU ask of the cheapest-ordered offers (median resists one odd listing).
async function vast() {
  const q = { gpu_name: { eq: "H100 SXM" }, rentable: { eq: true }, verified: { eq: true }, type: "on-demand", order: [["dph_total", "asc"]], limit: 100 };
  const j = await getJson(`https://console.vast.ai/api/v0/bundles/?q=${encodeURIComponent(JSON.stringify(q))}`);
  const per = (j.offers || []).map((o) => o.dph_total / Math.max(1, o.num_gpus || 1)).filter(sane);
  if (per.length < 3) throw new Error(`only ${per.length} usable offers`);
  return { name: "vast.ai", price: median(per), count: per.length, detail: `median of ${per.length} verified on-demand offers` };
}

// RunPod catalog: secure-cloud and community-cloud on-demand list prices for the H100 SXM (80GB HBM3).
async function runpodQuery() {
  const query = `{ gpuTypes(input: { id: "NVIDIA H100 80GB HBM3" }) { id securePrice communityPrice } }`;
  const j = await getJson("https://api.runpod.io/graphql", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query }) });
  const g = j?.data?.gpuTypes?.[0];
  if (!g) throw new Error(j?.errors?.[0]?.message || "no H100 entry");
  return g;
}
async function runpodTier(rp, tier) {
  const g = await rp; // both tiers share one request
  const p = Number(tier === "secure" ? g.securePrice : g.communityPrice);
  if (!sane(p)) throw new Error(`no ${tier} price`);
  return { name: `runpod-${tier}`, price: p, count: 1, detail: `${tier} cloud list price` };
}

// Akash Network: provider-level H100 pricing published by its console API (stats over live providers).
async function akash() {
  const j = await getJson("https://console-api.akash.network/v1/gpu-prices");
  const models = j.models || j.gpus || [];
  const hits = models.filter((m) => /h100/i.test(m.model || m.name || "") && !/nvl|pcie/i.test(`${m.model} ${m.interface || ""}`));
  const vals = hits.map((m) => Number(m.price?.med ?? m.price?.weightedAverage ?? m.price?.avg ?? m.priceUsd)).filter(sane);
  if (!vals.length) throw new Error("no H100 SXM price in response");
  return { name: "akash", price: median(vals), count: vals.length, detail: "median provider price" };
}

const ADAPTERS = [
  ["vast.ai", vast],
  ["runpod-secure", (rp) => runpodTier(rp, "secure")],
  ["runpod-community", (rp) => runpodTier(rp, "community")],
  ["akash", akash],
];

async function collectQuotes() {
  const rp = runpodQuery();
  rp.catch(() => {}); // each tier reports the failure itself
  const settled = await Promise.allSettled(ADAPTERS.map(([, f]) => f(rp)));
  return settled.map((s, i) => s.status === "fulfilled"
    ? { ok: true, ...s.value }
    : { ok: false, name: ADAPTERS[i][0], error: String(s.reason?.message || s.reason) });
}

// Our aggregation: MAD outlier filter -> median -> IQR/median dispersion (same rules as index-service/pipeline.ts).
function aggregate(quotes) {
  const xs = quotes.filter((q) => q.ok).map((q) => q.price);
  if (!xs.length) return null;
  const med = median(xs);
  const mad = median(xs.map((x) => Math.abs(x - med)));
  const keep = (x) => mad === 0 || Math.abs(x - med) <= 3 * 1.4826 * mad;
  for (const q of quotes) if (q.ok) q.used = keep(q.price);
  const kept = xs.filter(keep).sort((a, b) => a - b);
  const qt = (p) => { const i = (kept.length - 1) * p, lo = Math.floor(i); return kept[lo] + (kept[Math.ceil(i)] - kept[lo]) * (i - lo); };
  const raw = median(kept);
  return { raw, sources: kept.length, dispersionBps: Math.round(((qt(0.75) - qt(0.25)) / raw) * 10_000) };
}

module.exports = { collectQuotes, aggregate, getJson };
