// Checks the UI's hand-rolled codec against Anchor's coder, byte for byte.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import * as web3 from "@solana/web3.js";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { loadIdl } from "../client/program";
import { marketAddresses, positionPda } from "../client/pda";
import { DEFAULT_PARAMS } from "../client/params";
import * as tsMath from "../client/math";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { makeCodec } = require("./codec.js");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pm = require("./perpmath.js");

const idl = loadIdl();
const codec = makeCodec(web3, idl);
const kp = Keypair.generate();
const program: any = new anchor.Program(idl, new anchor.AnchorProvider(new Connection("http://127.0.0.1:1"), new anchor.Wallet(kp), {}));
const a = marketAddresses(program.programId, "H100-USD");
const r = () => Keypair.generate().publicKey;
const mint = r(), usdc = r(), lpAta = r(), other = r();
const pos = positionPda(program.programId, a.market, kp.publicKey, "short");

const snakeParams = {
  max_leverage_x100: 500, maintenance_margin_bps: 600, open_fee_bps: 8, close_fee_bps: 8, liquidation_fee_bps: 100,
  funding_k_bps_per_hour: 1, max_oi_per_side_bps: 5000, max_staleness_secs: 1800, min_sources: 2,
  max_dispersion_bps: 1500, max_index_step_bps: 500, min_collateral: 5_000_000n,
};

const cases: [string, () => Promise<web3.TransactionInstruction>, () => web3.TransactionInstruction][] = [
  ["initialize_market",
    () => program.methods.initializeMarket("H100-USD", DEFAULT_PARAMS, other).accountsPartial({ admin: kp.publicKey, ...a, collateralMint: mint }).instruction(),
    () => codec.ix("initialize_market", { admin: kp.publicKey, market: a.market, price_index: a.priceIndex, collateral_mint: mint, vault: a.vault, lp_mint: a.lpMint }, { symbol: "H100-USD", params: snakeParams, index_authority: other })],
  ["update_index",
    () => program.methods.updateIndex(new BN(2_123_456), 150, 4).accountsPartial({ indexAuthority: kp.publicKey, market: a.market, priceIndex: a.priceIndex }).instruction(),
    () => codec.ix("update_index", { index_authority: kp.publicKey, market: a.market, price_index: a.priceIndex }, { price: 2_123_456n, dispersion_bps: 150, num_sources: 4 })],
  ["deposit_liquidity",
    () => program.methods.depositLiquidity(new BN("123456789012")).accountsPartial({ user: kp.publicKey, ...a, collateralMint: mint, userCollateral: usdc, userLp: lpAta }).instruction(),
    () => codec.ix("deposit_liquidity", { user: kp.publicKey, market: a.market, price_index: a.priceIndex, collateral_mint: mint, vault: a.vault, lp_mint: a.lpMint, user_collateral: usdc, user_lp: lpAta }, { amount: 123456789012n })],
  ["withdraw_liquidity",
    () => program.methods.withdrawLiquidity(new BN(77)).accountsPartial({ user: kp.publicKey, ...a, collateralMint: mint, userCollateral: usdc, userLp: lpAta }).instruction(),
    () => codec.ix("withdraw_liquidity", { user: kp.publicKey, market: a.market, price_index: a.priceIndex, collateral_mint: mint, vault: a.vault, lp_mint: a.lpMint, user_collateral: usdc, user_lp: lpAta }, { shares: 77n })],
  ["open_position",
    () => program.methods.openPosition(1, new BN(250_000_000), 350).accountsPartial({ owner: kp.publicKey, market: a.market, priceIndex: a.priceIndex, collateralMint: mint, vault: a.vault, ownerCollateral: usdc, position: pos }).instruction(),
    () => codec.ix("open_position", { owner: kp.publicKey, market: a.market, price_index: a.priceIndex, collateral_mint: mint, vault: a.vault, owner_collateral: usdc, position: pos }, { side: 1, collateral: 250_000_000n, leverage_x100: 350 })],
  ["add_collateral",
    () => program.methods.addCollateral(new BN(9)).accountsPartial({ owner: kp.publicKey, market: a.market, collateralMint: mint, vault: a.vault, ownerCollateral: usdc, position: pos }).instruction(),
    () => codec.ix("add_collateral", { owner: kp.publicKey, market: a.market, collateral_mint: mint, vault: a.vault, owner_collateral: usdc, position: pos }, { amount: 9n })],
  ["close_position",
    () => program.methods.closePosition().accountsPartial({ owner: kp.publicKey, market: a.market, priceIndex: a.priceIndex, collateralMint: mint, vault: a.vault, ownerCollateral: usdc, position: pos }).instruction(),
    () => codec.ix("close_position", { owner: kp.publicKey, market: a.market, price_index: a.priceIndex, collateral_mint: mint, vault: a.vault, owner_collateral: usdc, position: pos })],
  ["crank_funding",
    () => program.methods.crankFunding().accountsPartial({ market: a.market }).instruction(),
    () => codec.ix("crank_funding", { market: a.market })],
  ["liquidate",
    () => program.methods.liquidate().accountsPartial({ liquidator: kp.publicKey, market: a.market, priceIndex: a.priceIndex, collateralMint: mint, vault: a.vault, liquidatorCollateral: usdc, owner: other, position: pos }).instruction(),
    () => codec.ix("liquidate", { liquidator: kp.publicKey, market: a.market, price_index: a.priceIndex, collateral_mint: mint, vault: a.vault, liquidator_collateral: usdc, owner: other, position: pos })],
  ["set_paused",
    () => program.methods.setPaused(true).accountsPartial({ admin: kp.publicKey, market: a.market }).instruction(),
    () => codec.ix("set_paused", { admin: kp.publicKey, market: a.market }, { paused: true })],
  ["update_params",
    () => program.methods.updateParams(DEFAULT_PARAMS).accountsPartial({ admin: kp.publicKey, market: a.market }).instruction(),
    () => codec.ix("update_params", { admin: kp.publicKey, market: a.market }, { params: snakeParams })],
  ["set_index_authority",
    () => program.methods.setIndexAuthority(other).accountsPartial({ admin: kp.publicKey, market: a.market }).instruction(),
    () => codec.ix("set_index_authority", { admin: kp.publicKey, market: a.market }, { index_authority: other })],
];

for (const [name, viaAnchor, viaCodec] of cases) {
  test(`instruction ${name} matches Anchor`, async () => {
    const x = await viaAnchor();
    const y = viaCodec();
    assert.ok(y.programId.equals(x.programId));
    assert.deepEqual(Buffer.from(y.data).toString("hex"), Buffer.from(x.data).toString("hex"));
    assert.deepEqual(
      y.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
      x.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
    );
  });
}

test("every IDL instruction is covered", () => {
  assert.deepEqual(new Set(cases.map((c) => c[0])), new Set(idl.instructions.map((i) => i.name)));
});

test("Market account: codec -> Anchor decode", () => {
  const m = {
    admin: r(), index_authority: r(), collateral_mint: mint, vault: a.vault, lp_mint: a.lpMint, price_index: a.priceIndex,
    symbol: Array.from({ length: 16 }, (_, i) => (i < 8 ? "H100-USD".charCodeAt(i) : 0)), symbol_len: 8,
    bump: 254, vault_bump: 253, lp_mint_bump: 252, index_bump: 251, paused: false, params: snakeParams,
    long_units: 123_000_000_000n, long_notional: (1n << 100n) + 5n, short_units: 7n, short_notional: 8n,
    long_funding_weighted: -(10n ** 30n), short_funding_weighted: 10n ** 29n,
    cum_funding_long: 123456789n, cum_funding_short: -123456789n, last_funding_ts: 1_765_000_000n,
    total_collateral: 99_000_000n, num_positions: 3,
  };
  const bytes = codec.encodeAccount("Market", m);
  const d = program.coder.accounts.decode("market", Buffer.from(bytes));
  assert.equal(d.indexAuthority.toBase58(), m.index_authority.toBase58());
  assert.equal(d.params.maxLeverageX100, 500);
  assert.equal(d.params.minCollateral.toString(), "5000000");
  assert.equal(d.longNotional.toString(), m.long_notional.toString());
  assert.equal(d.longFundingWeighted.toString(), m.long_funding_weighted.toString());
  assert.equal(d.cumFundingShort.toString(), "-123456789");
  assert.equal(d.numPositions, 3);
  // and back
  const back = codec.decodeAccount("Market", bytes);
  assert.equal(back.long_notional, m.long_notional);
  assert.equal(back.cum_funding_short, -123456789n);
  assert.equal(back.params.min_collateral, 5_000_000n);
});

test("PriceIndex and Position: Anchor encode -> codec decode", async () => {
  const idx = await program.coder.accounts.encode("priceIndex", { market: a.market, price: new BN(2_150_000), dispersionBps: 321, numSources: 5, publishTs: new BN(1_765_000_123), updateCount: new BN(42) });
  const di = codec.decodeAccount("PriceIndex", new Uint8Array(idx));
  assert.equal(di.price, 2_150_000n);
  assert.equal(di.dispersion_bps, 321);
  assert.equal(di.num_sources, 5);
  assert.equal(di.publish_ts, 1_765_000_123n);

  const p = await program.coder.accounts.encode("position", { owner: kp.publicKey, market: a.market, side: 1, units: new BN(500_000_000), entryNotional: new BN(1_000_000_000), entryPrice: new BN(2_000_000), collateral: new BN(199_200_000), fundingSnapshot: new BN("-5000000000"), openedAt: new BN(1_765_000_000), bump: 255 });
  const dp = codec.decodeAccount("Position", new Uint8Array(p));
  assert.equal(dp.owner.toBase58(), kp.publicKey.toBase58());
  assert.equal(dp.side, 1);
  assert.equal(dp.funding_snapshot, -5_000_000_000n);
  // owner is at offset 8, market at 40 (used by the UI's getProgramAccounts filters)
  assert.equal(new PublicKey(new Uint8Array(p).slice(8, 40)).toBase58(), kp.publicKey.toBase58());
  assert.equal(new PublicKey(new Uint8Array(p).slice(40, 72)).toBase58(), a.market.toBase58());
});

test("browser math matches client/math.ts", () => {
  const U = 1_000_000n;
  for (const side of [0, 1]) {
    for (const [c, lev, price] of [[200n * U, 500, 2_000_000n], [57n * U, 230, 1_873_000n], [10_000n * U, 100, 3_210_000n]] as const) {
      const a1 = pm.previewOpen(c, lev, price, 8, 600, side);
      const b1 = tsMath.previewOpen(c, lev, price, 8, 600, side === 0 ? "long" : "short");
      assert.equal(a1.notional, b1.notional);
      assert.equal(a1.units, b1.units);
      assert.equal(a1.liq, b1.liquidationPrice);
    }
  }
});
