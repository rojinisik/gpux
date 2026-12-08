// POST /api/tick -> keeps the H100 index fresh while people use the site, at most once a minute.
// Pulls live H100 SXM on-demand quotes from public marketplaces (api/_sources.js), aggregates them
// (MAD outlier filter -> median), smooths (0.35 per tick) and caps each step at 2%, then publishes
// update_index + crank_funding. If too few sources answer, it publishes nothing: no live data, no price.
const { ctx, sendTx, json } = require("./_service");
const { collectQuotes, aggregate } = require("./_sources");

const MIN_INTERVAL = 60; // seconds between publishes
const MIN_LIVE_SOURCES = 3; // our own floor, stricter than the on-chain min_sources
const SMOOTHING = 0.35;
const MAX_STEP = 0.02;

module.exports = async (req, res) => {
  try {
    const { conn, codec, service, addrs } = ctx();
    const [mi, ii] = await conn.getMultipleAccountsInfo([addrs.market, addrs.price_index]);
    if (!mi || !ii) return json(res, 503, { error: "Market not found" });
    const market = codec.decodeAccount("Market", mi.data);
    const index = codec.decodeAccount("PriceIndex", ii.data);
    const now = Math.floor(Date.now() / 1000);
    const age = index.price > 0n ? now - Number(index.publish_ts) : Infinity;
    if (age < MIN_INTERVAL) return json(res, 200, { skipped: true, age });
    if (!market.index_authority.equals(service.publicKey)) {
      return json(res, 409, { error: "The service wallet is not this market's index authority", indexAuthority: market.index_authority.toBase58() });
    }

    const quotes = await collectQuotes();
    const agg = aggregate(quotes);
    if (!agg || agg.sources < MIN_LIVE_SOURCES) {
      return json(res, 503, { error: `Only ${agg?.sources ?? 0} live sources answered (need ${MIN_LIVE_SOURCES}); not publishing`, quotes });
    }

    const prev = index.price > 0n ? Number(index.price) / 1e6 : agg.raw;
    let v = prev + SMOOTHING * (agg.raw - prev);
    v = Math.min(prev * (1 + MAX_STEP), Math.max(prev * (1 - MAX_STEP), v));
    const priceE6 = BigInt(Math.round(v * 1e6));
    const dispersionBps = Math.min(agg.dispersionBps, 65535);
    const sig = await sendTx(conn, service, [
      codec.ix("update_index", { index_authority: service.publicKey, market: addrs.market, price_index: addrs.price_index },
        { price: priceE6, dispersion_bps: dispersionBps, num_sources: agg.sources }),
      codec.ix("crank_funding", { market: addrs.market }),
    ]);
    return json(res, 200, { ok: true, price: v, target: agg.raw, dispersionBps, sources: agg.sources, quotes, signature: sig });
  } catch (e) {
    return json(res, e.status || 500, { error: e.message || String(e) });
  }
};
