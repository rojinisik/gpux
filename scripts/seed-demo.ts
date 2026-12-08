// Seeds the devnet market with sample activity so the site is not empty when judges open it:
// a liquidity pool and a handful of long/short positions held by demo trader wallets.
// Run with YOUR wallet (market admin + test-USDC mint authority), after `npm run tune-params`:
//   RPC_URL=https://api.devnet.solana.com npm run seed-demo
// Demo trader keys are kept in .demo-bots.json (git-ignored) so a rerun reuses the same wallets
// and skips positions that already exist. Everything is devnet test money.
import "dotenv/config";
import * as fs from "fs";
import { BN } from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { getProgram, fetchMarket, fetchIndex, toBig } from "../client/program";
import { marketAddresses, positionPda } from "../client/pda";
import { Side, sideToU8 } from "../client/math";

const USD = 1_000_000n;
const BOTS_FILE = ".demo-bots.json";
const POOL_TARGET = BigInt(process.env.POOL_USDC ?? 20_000) * USD;
// side, collateral (USDC), leverage x100: a mix of sizes and risk, one of them close to its margin limit
const TRADES: [Side, number, number][] = [
  ["long", 300, 300],
  ["short", 200, 200],
  ["long", 150, 450],
  ["short", 250, 350],
  ["long", 120, 500],
];

async function main() {
  process.env.RPC_URL ??= "https://api.devnet.solana.com";
  const admin = getProgram();
  const { connection, wallet } = admin;
  const a = marketAddresses(admin.program.programId, process.env.MARKET_SYMBOL ?? "H100-USD");
  const market = await fetchMarket(admin.program, a.market);
  const mint: PublicKey = market.collateralMint;

  const idx = await fetchIndex(admin.program, a.priceIndex);
  const age = Math.floor(Date.now() / 1000) - Number(idx.publishTs);
  if (age > market.params.maxStalenessSecs) throw new Error(`Index is ${age}s old. Open the website once (it refreshes the index), then rerun.`);
  if (idx.dispersionBps > market.params.maxDispersionBps) throw new Error(`Index spread ${idx.dispersionBps} bps is above the limit ${market.params.maxDispersionBps}. Run \`npm run tune-params\` first.`);
  console.log(`index $${(Number(toBig(idx.price)) / 1e6).toFixed(4)}, ${idx.numSources} sources, spread ${idx.dispersionBps} bps`);

  // 1) pool liquidity from the admin wallet, topped up to POOL_TARGET
  const vault = BigInt((await connection.getTokenAccountBalance(a.vault)).value.amount);
  const poolNow = vault - toBig(market.totalCollateral);
  const adminAta = await getOrCreateAssociatedTokenAccount(connection, wallet, mint, wallet.publicKey);
  if (poolNow < POOL_TARGET) {
    const need = POOL_TARGET - poolNow;
    console.log(`1) Pool holds ${poolNow / USD} USDC; depositing ${need / USD} USDC`);
    await mintTo(connection, wallet, mint, adminAta.address, wallet, need);
    const userLp = (await getOrCreateAssociatedTokenAccount(connection, wallet, a.lpMint, wallet.publicKey)).address;
    console.log("  ", await (admin.program.methods as any).depositLiquidity(new BN(need.toString()))
      .accountsPartial({ user: wallet.publicKey, ...a, collateralMint: mint, userCollateral: adminAta.address, userLp }).rpc());
  } else console.log(`1) Pool already holds ${poolNow / USD} USDC`);

  // 2) demo traders
  const saved: number[][] = fs.existsSync(BOTS_FILE) ? JSON.parse(fs.readFileSync(BOTS_FILE, "utf8")) : [];
  const bots = TRADES.map((_, i) => (saved[i] ? Keypair.fromSecretKey(Uint8Array.from(saved[i])) : Keypair.generate()));
  fs.writeFileSync(BOTS_FILE, JSON.stringify(bots.map((k) => Array.from(k.secretKey))));

  for (const [i, [side, coll, lev]] of TRADES.entries()) {
    const bot = bots[i];
    const pos = positionPda(admin.program.programId, a.market, bot.publicKey, side);
    if (await connection.getAccountInfo(pos)) { console.log(`2.${i + 1}) ${bot.publicKey.toBase58().slice(0, 6)}… already has a ${side}`); continue; }
    console.log(`2.${i + 1}) ${bot.publicKey.toBase58().slice(0, 6)}… opens ${side} ${coll} USDC @ ${lev / 100}x`);
    if ((await connection.getBalance(bot.publicKey)) < 0.01 * LAMPORTS_PER_SOL) {
      await sendAndConfirmTransaction(connection, new Transaction().add(SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: bot.publicKey, lamports: 0.02 * LAMPORTS_PER_SOL })), [wallet]);
    }
    const botAta = await getOrCreateAssociatedTokenAccount(connection, wallet, mint, bot.publicKey);
    await mintTo(connection, wallet, mint, botAta.address, wallet, BigInt(coll) * USD + 50n * USD);
    const { program } = getProgram({ wallet: bot });
    console.log("  ", await (program.methods as any).openPosition(sideToU8(side), new BN((BigInt(coll) * USD).toString()), lev)
      .accountsPartial({ owner: bot.publicKey, market: a.market, priceIndex: a.priceIndex, collateralMint: mint, vault: a.vault, ownerCollateral: botAta.address, position: pos })
      .rpc());
  }
  console.log("\nDone. Open https://gpu-perps.vercel.app to see the pool, positions and tape.");
}

main().catch((e) => {
  console.error("FAILED:", e?.message ?? e);
  if (e?.logs) console.error(e.logs.join("\n"));
  process.exit(1);
});
