import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

export const IDL_PATH = process.env.GPU_PERPS_IDL ?? path.join(__dirname, "..", "target", "idl", "gpu_perps.json");

export function loadIdl(): anchor.Idl {
  if (!fs.existsSync(IDL_PATH)) {
    throw new Error(`IDL not found at ${IDL_PATH}. Run \`anchor build\` first (or set GPU_PERPS_IDL).`);
  }
  return JSON.parse(fs.readFileSync(IDL_PATH, "utf8"));
}

export function loadKeypair(file?: string): Keypair {
  const p = (file ?? process.env.WALLET ?? "~/.config/solana/id.json").replace(/^~/, os.homedir());
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));
}

export function getProgram(opts?: { rpcUrl?: string; wallet?: Keypair }) {
  const rpcUrl = opts?.rpcUrl ?? process.env.RPC_URL ?? "http://127.0.0.1:8899";
  const wallet = opts?.wallet ?? loadKeypair();
  const connection = new Connection(rpcUrl, "confirmed");
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(wallet), {
    commitment: "confirmed",
  });
  const program = new anchor.Program(loadIdl(), provider);
  return { program, provider, connection, wallet };
}

export type PerpProgram = anchor.Program<anchor.Idl>;

/** Typed-ish accessors so callers don't depend on generated IDL types. */
export async function fetchMarket(program: PerpProgram, market: PublicKey): Promise<any> {
  return (program.account as any).market.fetch(market);
}

export async function fetchIndex(program: PerpProgram, index: PublicKey): Promise<any> {
  return (program.account as any).priceIndex.fetch(index);
}

export async function fetchPositions(program: PerpProgram, market: PublicKey): Promise<{ publicKey: PublicKey; account: any }[]> {
  // Position layout: 8 discriminator + owner (32) + market (32)
  return (program.account as any).position.all([{ memcmp: { offset: 8 + 32, bytes: market.toBase58() } }]);
}

export const toBig = (v: anchor.BN | number | bigint): bigint =>
  typeof v === "bigint" ? v : BigInt(v.toString());
