import { test } from "node:test";
import assert from "node:assert/strict";
import * as m from "./math";

const USD = 1_000_000n;

test("units/notional roundtrip", () => {
  const u = m.unitsForNotional(1_000n * USD, 2n * USD);
  assert.equal(u, 500n * USD);
  assert.equal(m.notionalAt(u, 2n * USD), 1_000n * USD);
});

test("pnl long/short", () => {
  assert.equal(m.positionPnl("long", 500n * USD, 1_000n * USD, 2_200_000n), 100n * USD);
  assert.equal(m.positionPnl("short", 500n * USD, 1_000n * USD, 2_200_000n), -100n * USD);
});

test("liquidation price matches rust", () => {
  // same vectors as math.rs tests
  assert.equal(m.liquidationPrice("long", 500n * USD, 1_000n * USD, 200n * USD, 600), 1_702_127n);
  assert.equal(m.liquidationPrice("short", 500n * USD, 1_000n * USD, 200n * USD, 600), 2_264_150n);
});

test("health flips at liquidation price", () => {
  const pos: m.PositionView = { side: "long", units: 500n * USD, entryNotional: 1_000n * USD, collateral: 200n * USD, fundingSnapshot: 0n };
  assert.equal(m.health(pos, 1_710_000n, 0n, 600).liquidatable, false);
  assert.equal(m.health(pos, 1_690_000n, 0n, 600).liquidatable, true);
});

test("funding: full skew, 1 bps/h, $10k pays ~$1/h", () => {
  const cum = m.fundingRatePerSec(1, m.SKEW_SCALE) * 3600n;
  const owed = m.fundingOwed(10_000n * USD, cum, 0n);
  assert.ok(owed > 999_000n && owed <= 1_000_000n, `owed=${owed}`);
});

test("previewOpen", () => {
  const p = m.previewOpen(200n * USD, 500, 2n * USD, 8, 600, "long");
  assert.equal(p.notional, 1_000n * USD);
  assert.equal(p.openFee, 800_000n); // 8 bps of $1000 = $0.80
  assert.equal(p.netCollateral, 199_200_000n);
});
