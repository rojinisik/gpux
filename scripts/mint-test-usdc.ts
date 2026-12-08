// Mints test collateral to a wallet (only works if your WALLET is the mint authority,
// i.e. the mint was created by init-market).
//
//   COLLATERAL_MINT=<mint> TO=<pubkey> AMOUNT=10000 npm run mint-test-usdc

import "dotenv/config";
import { PublicKey } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { getProgram } from "../client/program";

async function main() {
  const { connection, wallet } = getProgram();
  const mint = new PublicKey(process.env.COLLATERAL_MINT!);
  const to = process.env.TO ? new PublicKey(process.env.TO) : wallet.publicKey;
  const amount = BigInt(Math.round(Number(process.env.AMOUNT ?? 10_000) * 1e6));
  const ata = await getOrCreateAssociatedTokenAccount(connection, wallet, mint, to);
  const sig = await mintTo(connection, wallet, mint, ata.address, wallet, amount);
  console.log(`minted ${Number(amount) / 1e6} to ${to.toBase58()} (${ata.address.toBase58()}): ${sig}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
