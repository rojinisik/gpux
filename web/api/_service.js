// Shared helpers for the serverless functions: RPC, the service keypair, codec and market addresses.
// SERVICE_SECRET_KEY: JSON array of a devnet-only keypair that funds the faucet and publishes the demo index.
const web3 = require("@solana/web3.js");
const { makeCodec } = require("../public/codec.js");
const idl = require("../public/idl.json");

const RPC_URL = process.env.RPC_URL || "https://api.devnet.solana.com";
const SYMBOL = process.env.MARKET_SYMBOL || "H100-USD";

let cached;
function ctx() {
  if (cached) return cached;
  if (!process.env.SERVICE_SECRET_KEY) throw Object.assign(new Error("Service wallet is not configured"), { status: 503 });
  const service = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.SERVICE_SECRET_KEY)));
  const conn = new web3.Connection(RPC_URL, "confirmed");
  const codec = makeCodec(web3, idl);
  const te = new TextEncoder();
  const pda = (...s) => web3.PublicKey.findProgramAddressSync(s, codec.programId)[0];
  const market = pda(te.encode("market"), te.encode(SYMBOL));
  const addrs = {
    market,
    price_index: pda(te.encode("index"), market.toBytes()),
    vault: pda(te.encode("vault"), market.toBytes()),
    lp_mint: pda(te.encode("lp_mint"), market.toBytes()),
  };
  cached = { web3, conn, codec, service, addrs };
  return cached;
}

async function sendTx(conn, payer, ixs) {
  const tx = new web3.Transaction();
  ixs.forEach((i) => tx.add(i));
  tx.feePayer = payer.publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.sign(payer);
  const sig = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  return sig;
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
}

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  let raw = "";
  for await (const c of req) raw += c;
  try { return JSON.parse(raw || "{}"); } catch { return {}; }
}

module.exports = { ctx, sendTx, json, readBody, RPC_URL };
