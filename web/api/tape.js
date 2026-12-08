// GET /api/tape -> the market's recent transactions as { sig, time, logs }; the browser decodes the events.
// Public devnet RPC limits getTransaction hard, so logs are fetched one at a time, only for signatures this
// instance has not seen, and kept in memory (a transaction's logs never change). A partial answer is fine:
// the next poll fills in the rest.
const { ctx, json, RPC_URL } = require("./_service");
const { cachedJson } = require("./_cache");

const LIMIT = 40; // signatures to show
const NEW_PER_CALL = 8; // getTransaction calls per request at most
let fast; // a connection that fails fast on 429 instead of retrying for seconds
const seen = new Map(); // sig -> { sig, time, logs } | null (failed tx / no logs)

module.exports = async (req, res) => {
  try {
    const { web3, addrs } = ctx();
    const conn = (fast ??= new web3.Connection(RPC_URL, { commitment: "confirmed", disableRetryOnRateLimit: true }));
    const sigs = (await conn.getSignaturesForAddress(addrs.market, { limit: LIMIT })).filter((s) => !s.err);
    let fetched = 0;
    for (const s of sigs) {
      if (seen.has(s.signature) || fetched >= NEW_PER_CALL) continue;
      fetched++;
      try {
        const tx = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
        seen.set(s.signature, tx?.meta?.logMessages ? { sig: s.signature, time: tx.blockTime || s.blockTime || 0, logs: tx.meta.logMessages } : null);
      } catch { break; } // rate limited: stop here, serve what we have
    }
    if (seen.size > 500) for (const k of [...seen.keys()].slice(0, seen.size - 300)) seen.delete(k);
    const txs = sigs.map((s) => seen.get(s.signature)).filter(Boolean);
    return cachedJson(res, { at: Date.now(), txs, pending: sigs.filter((s) => !seen.has(s.signature)).length }, 10, 60);
  } catch (e) {
    return json(res, 502, { error: e.message || String(e) });
  }
};
