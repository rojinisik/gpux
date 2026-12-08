// GET /api/sources -> the live provider quotes behind the index and how they aggregate right now.
// GET /api/sources?raw=1 -> also the first bytes of each upstream response (for debugging adapters).
const { collectQuotes, aggregate } = require("./_sources");
const { json } = require("./_service");

const RAW_URLS = {
  akash: "https://console-api.akash.network/v1/gpu-prices",
};

module.exports = async (req, res) => {
  try {
    const quotes = await collectQuotes();
    const out = { at: new Date().toISOString(), quotes, aggregate: aggregate(quotes) };
    if (/[?&]raw=1/.test(req.url || "")) {
      out.raw = {};
      await Promise.all(Object.entries(RAW_URLS).map(async ([k, u]) => {
        try { const r = await fetch(u, { headers: { accept: "application/json" } }); const t = await r.text(); out.raw[k] = { status: r.status, len: t.length, head: t.slice(0, 1500), h100: (t.match(/.{0,300}H100.{0,300}/i) || [""])[0] }; }
        catch (e) { out.raw[k] = { error: String(e.message || e) }; }
      }));
    }
    return json(res, 200, out);
  } catch (e) {
    return json(res, 500, { error: e.message || String(e) });
  }
};
