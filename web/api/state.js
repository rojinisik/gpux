// GET /api/state -> market, index, pool balances, all open positions and a recent blockhash, in one response.
// Account data is returned raw (base64); the browser decodes it with the same IDL codec.
const { ctx, json } = require("./_service");
const { cachedJson, b64, u64At } = require("./_cache");

const POSITION_SIZE = 130;

module.exports = async (req, res) => {
  try {
    const { conn, codec, addrs } = ctx();
    const [accs, bh, positions] = await Promise.all([
      conn.getMultipleAccountsInfo([addrs.market, addrs.price_index, addrs.vault, addrs.lp_mint]),
      conn.getLatestBlockhash("confirmed"),
      conn.getProgramAccounts(codec.programId, { filters: [{ dataSize: POSITION_SIZE }, { memcmp: { offset: 40, bytes: addrs.market.toBase58() } }] }),
    ]);
    const [m, ix, vault, lp] = accs;
    return cachedJson(res, {
      at: Date.now(),
      market: m ? b64(m.data) : null,
      index: ix ? b64(ix.data) : null,
      vault: vault ? u64At(vault.data, 64) : "0", // SPL token account: amount at byte 64
      lpSupply: lp ? u64At(lp.data, 36) : "0", // SPL mint: supply at byte 36
      blockhash: bh.blockhash,
      positions: positions.map((p) => ({ pubkey: p.pubkey.toBase58(), data: b64(p.account.data) })),
    }, 3, 10);
  } catch (e) {
    return json(res, 502, { error: e.message || String(e) });
  }
};
