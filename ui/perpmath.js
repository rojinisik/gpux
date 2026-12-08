// Browser copy of client/math.ts (same formulas as the on-chain math.rs). BigInt everywhere.
(function (root) {
  const PRICE_SCALE = 1000000n;
  const BPS = 10000n;
  const FUNDING_SCALE = 1000000000000n;
  const SKEW_SCALE = 1000000n;

  const notionalAt = (units, price) => (units * price) / PRICE_SCALE;
  const unitsForNotional = (n, price) => (n * PRICE_SCALE) / price;
  const fee = (n, bps) => (n * BigInt(bps)) / BPS;
  const pnl = (side, units, entry, price) => {
    const now = notionalAt(units, price);
    return side === 0 ? now - entry : entry - now;
  };
  const skew = (L, S) => (L + S === 0n ? 0n : ((L - S) * SKEW_SCALE) / (L + S));
  const fundingRatePerSec = (k, sk) => (BigInt(k) * sk * 100n) / 3600n;
  const fundingOwed = (entry, cum, snap) => (entry * (cum - snap)) / FUNDING_SCALE;
  const aggSideFunding = (N, cum, weighted) => (N * cum - weighted) / FUNDING_SCALE;

  /** Mirrors Market::accrue_funding up to nowSec without mutating. */
  function projectedCums(m, nowSec) {
    const last = m.last_funding_ts;
    const dt = nowSec > last ? nowSec - last : 0n;
    const d = fundingRatePerSec(m.params.funding_k_bps_per_hour, skew(m.long_notional, m.short_notional)) * dt;
    return { long: m.cum_funding_long + d, short: m.cum_funding_short - d };
  }

  function poolValue(m, vaultBalance, price, nowSec) {
    const c = projectedCums(m, nowSec);
    const traderPnl =
      notionalAt(m.long_units, price) - m.long_notional + (m.short_notional - notionalAt(m.short_units, price));
    const fl = aggSideFunding(m.long_notional, c.long, m.long_funding_weighted);
    const fs = aggSideFunding(m.short_notional, c.short, m.short_funding_weighted);
    const v = vaultBalance - m.total_collateral - traderPnl + fl + fs;
    return v > 0n ? v : 0n;
  }

  function positionHealth(pos, m, price, nowSec) {
    const c = projectedCums(m, nowSec);
    const cum = pos.side === 0 ? c.long : c.short;
    const nNow = notionalAt(pos.units, price);
    const p = pnl(pos.side, pos.units, pos.entry_notional, price);
    const f = fundingOwed(pos.entry_notional, cum, pos.funding_snapshot);
    const equity = pos.collateral + p - f;
    const mm = fee(nNow, m.params.maintenance_margin_bps);
    return { notionalNow: nNow, pnl: p, funding: f, equity, maintenance: mm, liquidatable: equity < mm, ratio: mm === 0n ? Infinity : Number(equity) / Number(mm) };
  }

  function liquidationPrice(side, units, entry, collateral, mmBps) {
    if (units === 0n) return 0n;
    const m = BigInt(mmBps);
    if (side === 0) {
      const num = (entry - collateral) * PRICE_SCALE * BPS;
      return num <= 0n ? 0n : num / (units * (BPS - m));
    }
    return ((collateral + entry) * PRICE_SCALE * BPS) / (units * (BPS + m));
  }

  function previewOpen(collateral, levX100, price, openFeeBps, mmBps, side) {
    const notional = (collateral * BigInt(levX100)) / 100n;
    const openFee = fee(notional, openFeeBps);
    const net = collateral - openFee;
    const units = unitsForNotional(notional, price);
    return { notional, openFee, net, units, liq: liquidationPrice(side, units, notional, net, mmBps) };
  }

  function fundingPerHour(m) {
    // fraction per hour, + => longs pay
    return (m.params.funding_k_bps_per_hour / 1e4) * (Number(skew(m.long_notional, m.short_notional)) / 1e6);
  }

  const api = { notionalAt, unitsForNotional, fee, pnl, skew, fundingOwed, projectedCums, poolValue, positionHealth, liquidationPrice, previewOpen, fundingPerHour };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.perpmath = api;
})(typeof window !== "undefined" ? window : globalThis);
