// Creates the market. On localnet/devnet it can also create a test USDC mint.
//
//   MARKET_SYMBOL=H100-USD COLLATERAL_MINT=<mint or empty> INDEX_AUTHORITY=<pubkey or empty> npm run init-market
//
// Without COLLATERAL_MINT a fresh 6-decimal test mint is created (wallet = mint authority).
// Without INDEX_AUTHORITY the wallet itself publishes the index.

import "dotenv/config";
import { PublicKey } from "@solana/web3.js";
import { createMint } from "@solana/spl-token";
import { getProgram } from "../client/program";
import { marketAddresses } from "../client/pda";
import { DEFAULT_PARAMS } from "../client/params";

async function main() {
  const symbol = process.env.MARKET_SYMBOL ?? "H100-USD";
  const { program, connection, wallet } = getProgram();

  const collateralMint = process.env.COLLATERAL_MINT
    ? new PublicKey(process.env.COLLATERAL_MINT)
    : await createMint(connection, wallet, wallet.publicKey, null, 6);
  const indexAuthority = process.env.INDEX_AUTHORITY ? new PublicKey(process.env.INDEX_AUTHORITY) : wallet.publicKey;

  const addrs = marketAddresses(program.programId, symbol);
  const sig = await (program.methods as any)
    .initializeMarket(symbol, DEFAULT_PARAMS, indexAuthority)
    .accountsPartial({
      admin: wallet.publicKey,
      market: addrs.market,
      priceIndex: addrs.priceIndex,
      collateralMint,
      vault: addrs.vault,
      lpMint: addrs.lpMint,
    })
    .rpc();

  console.log("market initialized:", sig);
  console.log(JSON.stringify({ symbol, programId: program.programId.toBase58(), collateralMint: collateralMint.toBase58(), indexAuthority: indexAuthority.toBase58(), ...Object.fromEntries(Object.entries(addrs).map(([k, v]) => [k, v.toBase58()])) }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
