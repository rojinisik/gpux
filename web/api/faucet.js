// POST /api/faucet { address } -> sends 1,000 test USDC (and a little devnet SOL for fees) from the service wallet.
const { PublicKey, SystemProgram, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
} = require("@solana/spl-token");
const { ctx, sendTx, json, readBody } = require("./_service");

const DRIP = 1_000_000_000n; // 1,000 USDC
const MAX_HOLDING = 2_000_000_000n; // no drip if the wallet already holds 2,000+
const SOL_TOPUP = 0.05 * LAMPORTS_PER_SOL;
const recent = new Map(); // per-instance cooldown

module.exports = async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "POST only" });
  try {
    const { conn, codec, service, addrs } = ctx();
    const body = await readBody(req);
    let to;
    try { to = new PublicKey(String(body.address || "")); } catch { return json(res, 400, { error: "Invalid wallet address" }); }

    const last = recent.get(to.toBase58()) || 0;
    const wait = Math.ceil((last + 60_000 - Date.now()) / 1000);
    if (wait > 0) return json(res, 429, { error: `Test USDC was just sent to this wallet. Try again in ${wait}s.` });

    const mi = await conn.getAccountInfo(addrs.market);
    if (!mi) return json(res, 503, { error: "Market not found" });
    const mint = codec.decodeAccount("Market", mi.data).collateral_mint;

    const toAta = getAssociatedTokenAddressSync(mint, to, true);
    const fromAta = getAssociatedTokenAddressSync(mint, service.publicKey);
    const [held, lamports] = await Promise.all([
      conn.getTokenAccountBalance(toAta).then((r) => BigInt(r.value.amount)).catch(() => 0n),
      conn.getBalance(to),
    ]);
    if (held >= MAX_HOLDING) return json(res, 429, { error: "This wallet already has enough test USDC (2,000+) to try every feature." });

    const ixs = [
      createAssociatedTokenAccountIdempotentInstruction(service.publicKey, toAta, to, mint),
      createTransferCheckedInstruction(fromAta, mint, toAta, service.publicKey, DRIP, 6),
    ];
    if (lamports < SOL_TOPUP) ixs.push(SystemProgram.transfer({ fromPubkey: service.publicKey, toPubkey: to, lamports: SOL_TOPUP }));
    const sig = await sendTx(conn, service, ixs);
    recent.set(to.toBase58(), Date.now());
    return json(res, 200, { ok: true, signature: sig, usdc: 1000, sol: lamports < SOL_TOPUP ? 0.05 : 0 });
  } catch (e) {
    return json(res, e.status || 500, { error: e.message || String(e) });
  }
};
