// Tiny static server for the test UI. No dependencies.
//   npm run ui          -> http://127.0.0.1:5173
// Serves ui/*, the web3.js browser build from node_modules, and the current IDL from target/idl.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.UI_PORT ?? 5173);
const routes = {
  "/": path.join(root, "ui", "index.html"),
  "/app.js": path.join(root, "ui", "app.js"),
  "/codec.js": path.join(root, "ui", "codec.js"),
  "/perpmath.js": path.join(root, "ui", "perpmath.js"),
  "/vendor/web3.js": path.join(root, "node_modules", "@solana", "web3.js", "lib", "index.iife.min.js"),
  "/idl.json": process.env.GPU_PERPS_IDL ?? path.join(root, "target", "idl", "gpu_perps.json"),
};
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json" };

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://x").pathname;
    const file = routes[url];
    if (!file || !fs.existsSync(file)) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end(file ? `missing ${path.relative(root, file)} (run npm install / anchor build)` : "not found");
      return;
    }
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    fs.createReadStream(file).pipe(res);
  })
  .listen(PORT, "127.0.0.1", () => console.log(`GPU perps test UI: http://127.0.0.1:${PORT}`));
