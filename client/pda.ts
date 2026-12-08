import { PublicKey } from "@solana/web3.js";
import { Side, sideToU8 } from "./math";

const enc = (s: string) => Buffer.from(s, "utf8");

export function marketPda(programId: PublicKey, symbol: string): PublicKey {
  return PublicKey.findProgramAddressSync([enc("market"), enc(symbol)], programId)[0];
}

export function indexPda(programId: PublicKey, market: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([enc("index"), market.toBuffer()], programId)[0];
}

export function vaultPda(programId: PublicKey, market: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([enc("vault"), market.toBuffer()], programId)[0];
}

export function lpMintPda(programId: PublicKey, market: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([enc("lp_mint"), market.toBuffer()], programId)[0];
}

export function positionPda(programId: PublicKey, market: PublicKey, owner: PublicKey, side: Side): PublicKey {
  return PublicKey.findProgramAddressSync(
    [enc("position"), market.toBuffer(), owner.toBuffer(), Buffer.from([sideToU8(side)])],
    programId,
  )[0];
}

export function marketAddresses(programId: PublicKey, symbol: string) {
  const market = marketPda(programId, symbol);
  return {
    market,
    priceIndex: indexPda(programId, market),
    vault: vaultPda(programId, market),
    lpMint: lpMintPda(programId, market),
  };
}
