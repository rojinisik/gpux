// POST /api/rpc -> forwards the few JSON-RPC calls a wallet needs (balances, send, status) to the server's RPC_URL.
// Keeps any RPC key off the page and lets one paid/dedicated RPC serve every visitor.
const { RPC_URL, json, readBody } = require("./_service");

const ALLOWED = new Set([
  "getMultipleAccounts", "getAccountInfo", "getBalance", "getTokenAccountBalance", "getLatestBlockhash",
  "sendTransaction", "simulateTransaction", "getSignatureStatuses", "getMinimumBalanceForRentExemption",
  "getSlot", "getBlockHeight", "getEpochInfo", "getVersion", "getGenesisHash",
]);

module.exports = async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  try {
    const body = await readBody(req);
    const calls = Array.isArray(body) ? body : [body];
    if (!calls.length || calls.length > 20) return json(res, 400, { error: "1-20 calls per request" });
    const bad = calls.find((c) => !ALLOWED.has(c?.method));
    if (bad) return json(res, 403, { error: `Method not allowed: ${bad?.method}` });
    const r = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    res.statusCode = r.status;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.end(await r.text());
  } catch (e) {
    return json(res, 502, { error: e.message || String(e) });
  }
};
