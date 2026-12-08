// TypeScript mirror of programs/gpu-perps/src/math.rs.
// Used by the keeper (health checks) and the frontend (PnL, liquidation price).
// All values are bigint in on-chain units: USDC 6 decimals, price 6 decimals, units 6 decimals.

export const PRICE_SCALE = 1_000_000n;
export const BPS = 10_000n;
export const FUNDING_SCALE = 1_000_000_000_000n;
export const SKEW_SCALE = 1_000_000n;

export type Side = "long" | "short";
export const sideToU8 = (s: Side): number => (s === "long" ? 0 : 1);
export const sideFromU8 = (v: number): Side => (v === 0 ? "long" : "short");

const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

export function unitsForNotional(notional: bigint, price: bigint): bigint {
  if (price === 0n) throw new Error("price is zero");
  return (notional * PRICE_SCALE) / price;
}

export function notionalAt(units: bigint, price: bigint): bigint {
  return (units * price) / PRICE_SCALE;
}

export function positionPnl(side: Side, units: bigint, entryNotional: bigint, price: bigint): bigint {
  const now = notionalAt(units, price);
  return side === "long" ? now - entryNotional : entryNotional - now;
}

export function fee(notional: bigint, feeBps: number): bigint {
  return (notional * BigInt(feeBps)) / BPS;
}

export function skew(longNotional: bigint, shortNotional: bigint): bigint {
  const total = longNotional + shortNotional;
  if (total === 0n) return 0n;
  return ((longNotional - shortNotional) * SKEW_SCALE) / total;
}

/** Funding per second at FUNDING_SCALE. Positive => longs pay. */
export function fundingRatePerSec(kBpsPerHour: number, skewE6: bigint): bigint {
  return (BigInt(kBpsPerHour) * skewE6 * 100n) / 3600n;
}

/** Hourly funding rate as a plain fraction (for display). Positive => longs pay. */
export function fundingRatePerHour(kBpsPerHour: number, longNotional: bigint, shortNotional: bigint): number {
  return (kBpsPerHour / 10_000) * (Number(skew(longNotional, shortNotional)) / 1_000_000);
}

export function fundingOwed(entryNotional: bigint, cumNow: bigint, snapshot: bigint): bigint {
  return (entryNotional * (cumNow - snapshot)) / FUNDING_SCALE;
}

/**
 * Projects the side's cumulative funding index to `nowSec` (the chain only updates it when
 * someone touches the market). Mirrors Market::accrue_funding.
 */
export function projectCumFunding(
  side: Side,
  cumLong: bigint,
  cumShort: bigint,
  lastFundingTs: bigint,
  nowSec: bigint,
  kBpsPerHour: number,
  longNotional: bigint,
  shortNotional: bigint,
): bigint {
  const dt = nowSec > lastFundingTs ? nowSec - lastFundingTs : 0n;
  const delta = fundingRatePerSec(kBpsPerHour, skew(longNotional, shortNotional)) * dt;
  return side === "long" ? cumLong + delta : cumShort - delta;
}

export interface PositionView {
  side: Side;
  units: bigint;
  entryNotional: bigint;
  collateral: bigint;
  fundingSnapshot: bigint;
}

export interface Health {
  notionalNow: bigint;
  pnl: bigint;
  funding: bigint;
  equity: bigint;
  maintenance: bigint;
  liquidatable: boolean;
  /** equity / maintenance; < 1 means liquidatable */
  healthRatio: number;
}

export function health(pos: PositionView, price: bigint, cumNow: bigint, mmBps: number): Health {
  const notionalNow = notionalAt(pos.units, price);
  const pnl = positionPnl(pos.side, pos.units, pos.entryNotional, price);
  const funding = fundingOwed(pos.entryNotional, cumNow, pos.fundingSnapshot);
  const equity = pos.collateral + pnl - funding;
  const maintenance = fee(notionalNow, mmBps);
  return {
    notionalNow,
    pnl,
    funding,
    equity,
    maintenance,
    liquidatable: equity < maintenance,
    healthRatio: maintenance === 0n ? Infinity : Number(equity) / Number(maintenance),
  };
}

/** Liquidation price ignoring funding and fees (same formula as on-chain helper). */
export function liquidationPrice(
  side: Side,
  units: bigint,
  entryNotional: bigint,
  collateral: bigint,
  mmBps: number,
): bigint {
  if (units === 0n) return 0n;
  const m = BigInt(mmBps);
  if (side === "long") {
    const num = (entryNotional - collateral) * PRICE_SCALE * BPS;
    if (num <= 0n) return 0n;
    return num / (units * (BPS - m));
  }
  return ((collateral + entryNotional) * PRICE_SCALE * BPS) / (units * (BPS + m));
}

/** What a trader gets if they open with `collateral` at `leverageX100`. */
export function previewOpen(
  collateral: bigint,
  leverageX100: number,
  price: bigint,
  openFeeBps: number,
  mmBps: number,
  side: Side,
) {
  const notional = (collateral * BigInt(leverageX100)) / 100n;
  const openFee = fee(notional, openFeeBps);
  const net = collateral - openFee;
  const units = unitsForNotional(notional, price);
  return {
    notional,
    openFee,
    netCollateral: net,
    units,
    liquidationPrice: liquidationPrice(side, units, notional, net, mmBps),
  };
}

export { max as bigMax, min as bigMin };
