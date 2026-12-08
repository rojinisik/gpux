// Keeper: keeps funding current and liquidates unhealthy positions.
//
// Env:
//   RPC_URL, WALLET (keeper keypair, pays fees, receives liquidation rewards)
//   MARKET_SYMBOL        default H100-USD
//   SCAN_EVERY           seconds between position scans (default 15)
//   FUNDING_EVERY        seconds between funding cranks (default 600)
//   DRY_RUN=1            report what it would do without sending transactions

import "dotenv/config";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount } from "@solana/spl-token";
import { getProgram, fetchMarket, fetchIndex, fetchPositions, toBig } from "../client/program";
import { marketAddresses } from "../client/pda";
import { health, projectCumFunding, sideFromU8 } from "../client/math";

const SYMBOL = process.env.MARKET_SYMBOL ?? "H100-USD";
const SCAN_EVERY = Number(process.env.SCAN_EVERY ?? 15);
const FUNDING_EVERY = Number(process.env.FUNDING_EVERY ?? 600);
const DRY = process.env.DRY_RUN === "1";

async function main() {
  const { program, connection, wallet } = getProgram();
  const addrs = marketAddresses(program.programId, SYMBOL);
  const m0 = await fetchMarket(program, addrs.market);
  const collateralMint: PublicKey = m0.collateralMint;

  const liquidatorAta = DRY
    ? getAssociatedTokenAddressSync(collateralMint, wallet.publicKey)
    : (await getOrCreateAssociatedTokenAccount(connection, wallet, collateralMint, wallet.publicKey)).address;

  console.log(`[keeper] market ${SYMBOL} ${addrs.market.toBase58()} keeper ${wallet.publicKey.toBase58()}${DRY ? " (dry run)" : ""}`);

  let lastFunding = 0;

  const scan = async () => {
    const now = Math.floor(Date.now() / 1000);
    const [market, index, positions] = await Promise.all([
      fetchMarket(program, addrs.market),
      fetchIndex(program, addrs.priceIndex),
      fetchPositions(program, addrs.market),
    ]);
    const price = toBig(index.price);
    const stale = now - Number(index.publishTs) > Number(market.params.maxStalenessSecs);

    // 1) funding crank
    if (now - lastFunding >= FUNDING_EVERY) {
      if (!DRY) {
        const sig = await (program.methods as any).crankFunding().accountsPartial({ market: addrs.market }).rpc();
        console.log(`[keeper] funding cranked ${sig}`);
      } else console.log("[keeper] would crank funding");
      lastFunding = now;
    }

    if (price === 0n || stale) {
      console.log(`[keeper] price ${stale ? "stale" : "missing"}; skipping liquidations`);
      return;
    }

    // 2) liquidations
    const mm = Number(market.params.maintenanceMarginBps);
    const k = Number(market.params.fundingKBpsPerHour);
    let flagged = 0;
    for (const { publicKey, account: pos } of positions) {
      const side = sideFromU8(Number(pos.side));
      const cum = projectCumFunding(
        side,
        toBig(market.cumFundingLong),
        toBig(market.cumFundingShort),
        toBig(market.lastFundingTs),
        BigInt(now),
        k,
        toBig(market.longNotional),
        toBig(market.shortNotional),
      );
      const h = health(
        {
          side,
          units: toBig(pos.units),
          entryNotional: toBig(pos.entryNotional),
          collateral: toBig(pos.collateral),
          fundingSnapshot: toBig(pos.fundingSnapshot),
        },
        price,
        cum,
        mm,
      );
      if (!h.liquidatable) continue;
      flagged++;
      console.log(`[keeper] liquidatable ${publicKey.toBase58()} ${side} equity=${h.equity} mm=${h.maintenance}`);
      if (DRY) continue;
      try {
        const sig = await (program.methods as any)
          .liquidate()
          .accountsPartial({
            liquidator: wallet.publicKey,
            market: addrs.market,
            priceIndex: addrs.priceIndex,
            collateralMint,
            vault: addrs.vault,
            liquidatorCollateral: liquidatorAta,
            owner: pos.owner,
            position: publicKey,
          })
          .rpc();
        console.log(`[keeper] liquidated ${publicKey.toBase58()} ${sig}`);
      } catch (e: any) {
        // Someone else may have liquidated first, or funding/price moved; next scan will re-check.
        console.warn(`[keeper] liquidation failed for ${publicKey.toBase58()}: ${e.message ?? e}`);
      }
    }
    console.log(`[keeper] scanned ${positions.length} positions @ ${Number(price) / 1e6} USD/GPU-h, ${flagged} liquidatable`);
  };

  const loop = async () => {
    try {
      await scan();
    } catch (e: any) {
      console.error("[keeper] scan error:", e.message ?? e);
    }
    setTimeout(loop, SCAN_EVERY * 1000);
  };
  loop();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
