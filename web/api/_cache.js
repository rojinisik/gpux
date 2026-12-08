// Small helpers for the read endpoints the site polls. Responses are cached at Vercel's edge (s-maxage),
// so every visitor shares one upstream RPC read per window instead of each browser hitting the RPC.
function cachedJson(res, body, maxAge, swr) {
  res.statusCode = 200;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", `public, max-age=0, s-maxage=${maxAge}, stale-while-revalidate=${swr}`);
  res.end(JSON.stringify(body));
}
const b64 = (u8) => Buffer.from(u8).toString("base64");
const u64At = (u8, off) => Buffer.from(u8).readBigUInt64LE(off).toString();
module.exports = { cachedJson, b64, u64At };
