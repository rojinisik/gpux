// Adjusts the market's index-quality limits for live marketplace data. Run with YOUR wallet (market admin):
//   RPC_URL=https://api.devnet.solana.com npm run tune-params
// Live H100 quotes spread 30–45% (IQR/median) across providers and tiers (community vs secure cloud), so the
// 15% dispersion limit set for the simulated index would block every new position. Defaults below:
//   max_dispersion_bps 6000 (60%)  and  min_sources 3
// Override with MAX_DISPERSION_BPS=... MIN_SOURCES=...
import "dotenv/config";
import { getProgram, fetchMarket } from "../client/program";
import { marketAddresses } from "../client/pda";

async function main() {
  process.env.RPC_URL ??= "https://api.devnet.solana.com";
  const { program, wallet } = getProgram();
  const a = marketAddresses(program.programId, process.env.MARKET_SYMBOL ?? "H100-USD");
  const market: any = await fetchMarket(program, a.market);
  const params = {
    ...market.params,
    maxDispersionBps: Number(process.env.MAX_DISPERSION_BPS ?? 6000),
    minSources: Number(process.env.MIN_SOURCES ?? 3),
  };
  console.log("old:", { maxDispersionBps: market.params.maxDispersionBps, minSources: market.params.minSources });
  console.log("new:", { maxDispersionBps: params.maxDispersionBps, minSources: params.minSources });
  const sig = await (program.methods as any).updateParams(params).accountsPartial({ admin: wallet.publicKey, market: a.market }).rpc();
  console.log("done:", sig);
}

main().catch((e) => {
  console.error("FAILED:", e?.message ?? e);
  if (e?.logs) console.error(e.logs.join("\n"));
  process.exit(1);
});
