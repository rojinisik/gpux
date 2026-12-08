// Connects the website's service wallet to the market. Run once with YOUR wallet (admin + test-USDC mint authority):
//   SERVICE=<service pubkey> RPC_URL=https://api.devnet.solana.com npm run service-setup
// 1) sends SOL to the service wallet (faucet SOL top-ups + publish fees)
// 2) mints test USDC to it (the faucet hands this out)
// 3) makes it the market's index authority (the site keeps the demo index fresh)
import "dotenv/config";
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { getProgram, fetchMarket } from "../client/program";
import { marketAddresses } from "../client/pda";

async function main() {
  process.env.RPC_URL ??= "https://api.devnet.solana.com";
  const service = new PublicKey(process.env.SERVICE!);
  const sol = Number(process.env.SOL ?? 1);
  const usdc = BigInt(process.env.USDC ?? 1_000_000);
  const { program, connection, wallet } = getProgram();
  const a = marketAddresses(program.programId, process.env.MARKET_SYMBOL ?? "H100-USD");
  const market = await fetchMarket(program, a.market);

  console.log(`1) Sending ${sol} SOL to ${service.toBase58()}`);
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: service, lamports: Math.round(sol * LAMPORTS_PER_SOL) }));
  console.log("  ", await sendAndConfirmTransaction(connection, tx, [wallet]));

  console.log(`2) Minting ${usdc} test USDC to the service wallet`);
  const ata = await getOrCreateAssociatedTokenAccount(connection, wallet, market.collateralMint, service);
  console.log("  ", await mintTo(connection, wallet, market.collateralMint, ata.address, wallet, usdc * 1_000_000n));

  console.log("3) Setting the service wallet as index authority");
  console.log("  ", await (program.methods as any).setIndexAuthority(service).accountsPartial({ admin: wallet.publicKey, market: a.market }).rpc());

  console.log("\nDone. The website now publishes the demo index and runs the faucet.");
  console.log("Note: your local `npm run index-service` can no longer publish for this market (authority moved).");
}

main().catch((e) => {
  console.error("FAILED:", e?.message ?? e);
  if (e?.logs) console.error(e.logs.join("\n"));
  process.exit(1);
});
