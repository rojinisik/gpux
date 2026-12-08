// End-to-end smoke test against a deployed market (devnet by default).
// Runs one full round: publish index -> mint test USDC -> LP deposit -> open long + short
// -> crank funding -> close both -> print results. Your WALLET must be the index authority
// and the test-USDC mint authority (true when you ran deploy-devnet.sh / init-market).
//
//   RPC_URL=https://api.devnet.solana.com npm run smoke

import "dotenv/config";
import { BN } from "@coral-xyz/anchor";
import { getAccount, getOrCreateAssociatedTokenAccount, getAssociatedTokenAddressSync, mintTo } from "@solana/spl-token";
import { getProgram, fetchMarket, fetchIndex, toBig } from "../client/program";
import { marketAddresses, positionPda } from "../client/pda";
import * as m from "../client/math";

const SYMBOL = process.env.MARKET_SYMBOL ?? "H100-USD";
const USD = 1_000_000n;
const fmt = (v: bigint) => (Number(v) / 1e6).toFixed(2);

async function main() {
  process.env.RPC_URL ??= "https://api.devnet.solana.com";
  const { program, connection, wallet } = getProgram();
  const p: any = program.methods;
  const a = marketAddresses(program.programId, SYMBOL);
  const me = wallet.publicKey;
  const step = (s: string) => console.log(`\n== ${s}`);

  const market = await fetchMarket(program, a.market);
  const mint = market.collateralMint;
  console.log(`program ${program.programId.toBase58()}\nmarket  ${a.market.toBase58()}\nwallet  ${me.toBase58()}`);

  step("1) Publish index");
  const idx = await fetchIndex(program, a.priceIndex);
  const price = toBig(idx.price) > 0n ? toBig(idx.price) : 2_100_000n;
  const sig1 = await p.updateIndex(new BN(price.toString()), 150, 4)
    .accountsPartial({ indexAuthority: me, market: a.market, priceIndex: a.priceIndex }).rpc();
  console.log(`price ${fmt(price)} USD/GPU-h  ${sig1}`);

  step("2) Mint 20,000 test USDC to wallet");
  const ata = (await getOrCreateAssociatedTokenAccount(connection, wallet, mint, me)).address;
  await mintTo(connection, wallet, mint, ata, wallet, 20_000n * USD);
  console.log(`USDC balance ${fmt((await getAccount(connection, ata)).amount)}`);

  step("3) LP deposit 10,000");
  const userLp = getAssociatedTokenAddressSync(a.lpMint, me);
  console.log(await p.depositLiquidity(new BN((10_000n * USD).toString()))
    .accountsPartial({ user: me, ...a, collateralMint: mint, userCollateral: ata, userLp }).rpc());

  const open = (side: m.Side, coll: bigint, lev: number) =>
    p.openPosition(m.sideToU8(side), new BN(coll.toString()), lev)
      .accountsPartial({ owner: me, market: a.market, priceIndex: a.priceIndex, collateralMint: mint, vault: a.vault, ownerCollateral: ata, position: positionPda(program.programId, a.market, me, side) })
      .rpc();
  const close = (side: m.Side) =>
    p.closePosition()
      .accountsPartial({ owner: me, market: a.market, priceIndex: a.priceIndex, collateralMint: mint, vault: a.vault, ownerCollateral: ata, position: positionPda(program.programId, a.market, me, side) })
      .rpc();

  step("4) Open long 100 USDC @3x and short 50 USDC @2x");
  console.log("long ", await open("long", 100n * USD, 300));
  console.log("short", await open("short", 50n * USD, 200));
  const pl: any = await (program.account as any).position.fetch(positionPda(program.programId, a.market, me, "long"));
  console.log(`long: ${fmt(toBig(pl.entryNotional))} USD, ${fmt(toBig(pl.units))} GPU-h @ ${fmt(toBig(pl.entryPrice))}, collateral ${fmt(toBig(pl.collateral))}, liq ~${fmt(m.liquidationPrice("long", toBig(pl.units), toBig(pl.entryNotional), toBig(pl.collateral), 600))}`);

  step("5) Crank funding");
  await new Promise((r) => setTimeout(r, 5_000));
  console.log(await p.crankFunding().accountsPartial({ market: a.market }).rpc());
  const mk = await fetchMarket(program, a.market);
  console.log(`OI long ${fmt(toBig(mk.longNotional))} / short ${fmt(toBig(mk.shortNotional))}; cumFundingLong ${mk.cumFundingLong.toString()}`);

  step("6) Close both");
  const before = (await getAccount(connection, ata)).amount;
  console.log("long ", await close("long"));
  console.log("short", await close("short"));
  const after = (await getAccount(connection, ata)).amount;
  console.log(`received back ${fmt(after - before)} USDC (paid in 150; difference = fees + funding at an unchanged price)`);

  step("7) Pool");
  const vault = (await getAccount(connection, a.vault)).amount;
  const mk2 = await fetchMarket(program, a.market);
  console.log(`vault ${fmt(vault)} USDC, open positions ${mk2.numPositions}, trader collateral ${fmt(toBig(mk2.totalCollateral))}`);
  console.log("\nSMOKE TEST PASSED");
}

main().catch((e) => {
  console.error("\nSMOKE TEST FAILED:", e?.message ?? e);
  if (e?.logs) console.error(e.logs.join("\n"));
  process.exit(1);
});
