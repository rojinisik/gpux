{
  const CFG = window.GPU_PERPS || {};
  const W = window.solanaWeb3;
  const { Connection, PublicKey, Transaction, TransactionInstruction, SystemProgram } = W;
  const pm = window.perpmath;
  const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  const ATA_PROG = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  const POSITION_SIZE = 130;
  const $ = (id) => document.getElementById(id);
  const te = new TextEncoder();
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const store = { get(k) { try { return localStorage.getItem("gpuperps." + k); } catch { return null; } }, set(k, v) { try { localStorage.setItem("gpuperps." + k, v); } catch {} } };
  // Wallet calls go through /api/rpc and reads come from the edge-cached /api/state and /api/tape,
  // so many visitors at once do not trip the public devnet RPC's rate limits. ?rpc=<url> overrides.
  const RPC = new URLSearchParams(location.search).get("rpc") || location.origin + "/api/rpc";
  const CLUSTER = CFG.cluster || "devnet";
  const conn = new Connection(RPC, "confirmed");

  const S = { codec: null, idl: null, addrs: null, market: null, index: null, vault: 0n, lpSupply: 0n, myUsdc: null, myLp: 0n, mine: [null, null], all: [], wallet: null, side: 0, events: [], seen: new Set(), lastTick: 0, busy: false };

  // ---------- format ----------
  const fmt = (b, d = 2) => (Number(b) / 1e6).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const usd = (b) => (b < 0n ? "−$" + fmt(-b) : "$" + fmt(b));
  const sUsd = (b) => (b > 0n ? "+$" : b < 0n ? "−$" : "$") + fmt(b < 0n ? -b : b);
  const px = (b) => "$" + fmt(b, 4);
  const pct = (x, d = 2) => (x >= 0 ? "" : "−") + Math.abs(x * 100).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) + "%";
  const short = (pk) => { const s = pk.toBase58(); return s.slice(0, 4) + "…" + s.slice(-4); };
  const nowSec = () => BigInt(Math.floor(Date.now() / 1000));
  const toE6 = (v) => { const x = Number(String(v).replace(",", ".")); if (!Number.isFinite(x) || x < 0) throw new Error("Enter a valid amount"); return BigInt(Math.round(x * 1e6)); };
  const explorer = (kind, id) => `https://explorer.solana.com/${kind}/${id}?cluster=${CLUSTER}`;
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const u64 = (u8, off) => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(u8[off + i]); return v; };
  const ago = (t) => { const s = Math.max(0, Math.floor(Date.now() / 1000) - Number(t)); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`; };

  let toastTimer;
  function toast(msg, kind = "", link) {
    const t = $("toast");
    t.className = kind; t.textContent = msg;
    if (link) { const a = document.createElement("a"); a.href = link; a.target = "_blank"; a.rel = "noopener"; a.textContent = " View transaction"; t.append(" ", a); }
    t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), kind === "err" ? 9000 : 6000);
  }

  // ---------- tokens ----------
  const ata = (mint, owner) => PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN.toBytes(), mint.toBytes()], ATA_PROG)[0];
  const createAtaIx = (payer, owner, mint) => new TransactionInstruction({
    programId: ATA_PROG,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true }, { pubkey: ata(mint, owner), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: TOKEN, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(1),
  });

  // ---------- wallet ----------
  const providers = () => [["Phantom", window.phantom?.solana], ["Solflare", window.solflare], ["Backpack", window.backpack]].filter(([, p]) => p);
  async function connect(name, p, silent) {
    try {
      const r = silent ? await p.connect({ onlyIfTrusted: true }) : await p.connect();
      const key = r?.publicKey ?? p.publicKey;
      if (!key) return;
      S.wallet = { name, pk: new PublicKey(key.toString()), sign: (tx) => p.signTransaction(tx), p };
      store.set("wallet", name);
      p.on?.("accountChanged", (k) => { if (k) { S.wallet.pk = new PublicKey(k.toString()); refresh(); } else disconnect(); });
      $("walletDrop").hidden = true;
      renderWallet(); refresh();
    } catch (e) { if (!silent) toast("Wallet connection was rejected", "err"); }
  }
  // Demo wallet: a devnet-only keypair kept in this browser, so anyone can try the market without installing a wallet.
  function demoKeypair() {
    const saved = store.get("demoKey");
    if (saved) { try { return W.Keypair.fromSecretKey(Uint8Array.from(atob(saved), (c) => c.charCodeAt(0))); } catch {} }
    const kp = W.Keypair.generate();
    store.set("demoKey", btoa(String.fromCharCode(...kp.secretKey)));
    return kp;
  }
  async function connectDemo(silent) {
    const kp = demoKeypair();
    S.wallet = { name: "Demo", pk: kp.publicKey, sign: async (tx) => { tx.partialSign(kp); return tx; }, p: null, demo: true };
    store.set("wallet", "Demo");
    $("walletDrop").hidden = true;
    renderWallet();
    await refresh();
    if (silent) return;
    // read the balance directly: refresh() may have been skipped while another refresh was running
    try {
      if (!S.market) return;
      const [u] = await conn.getMultipleAccountsInfo([ata(S.market.collateral_mint, kp.publicKey)]);
      if ((u ? u64(u.data, 64) : 0n) < 100_000_000n) await drip(true);
    } catch {}
  }
  function disconnect() { try { S.wallet?.p?.disconnect?.(); } catch {} S.wallet = null; store.set("wallet", ""); S.mine = [null, null]; S.myUsdc = null; renderWallet(); render(); }
  function renderWallet() {
    const w = S.wallet;
    $("btnWallet").textContent = w ? (w.demo ? "Demo · " : "") + short(w.pk) : "Connect wallet";
    $("btnDemo").hidden = !!w;
    $("btnFaucet").hidden = !w;
    $("usdcBal").hidden = !w;
    dripCooldown();
  }
  $("btnWallet").onclick = () => {
    const d = $("walletDrop");
    if (!d.hidden) { d.hidden = true; return; }
    if (S.wallet) {
      d.innerHTML = `<button class="ghost" id="wCopy">Copy address</button><button class="ghost" id="wOut">Disconnect</button>`;
      $("wCopy").onclick = () => { navigator.clipboard?.writeText(S.wallet.pk.toBase58()).catch(() => {}); d.hidden = true; toast("Address copied"); };
      $("wOut").onclick = () => { d.hidden = true; disconnect(); };
    } else {
      const ps = providers();
      d.innerHTML = `<button class="ghost" data-demo>Demo wallet <span class="mute">· no install</span></button>` + (ps.length
        ? ps.map(([n]) => `<button class="ghost" data-w="${n}">${n}</button>`).join("") + `<span class="note" style="padding:4px 6px">Set your wallet to Devnet.</span>`
        : `<span class="note" style="padding:4px 6px">No Solana wallet extension found. <a href="https://phantom.app/download" target="_blank" rel="noopener">Get Phantom</a></span>`);
      d.querySelector("[data-demo]").onclick = () => connectDemo(false);
      d.querySelectorAll("[data-w]").forEach((b) => (b.onclick = () => { const p = ps.find(([n]) => n === b.dataset.w); connect(p[0], p[1]); }));
    }
    d.hidden = false;
  };
  document.addEventListener("click", (e) => { if (!e.target.closest?.(".menu")) $("walletDrop").hidden = true; });

  // ---------- send ----------
  async function waitConfirm(sig) {
    for (let i = 0; i < 45; i++) {
      const st = (await conn.getSignatureStatuses([sig])).value[0];
      if (st?.err) throw Object.assign(new Error(JSON.stringify(st.err)), { txErr: st.err });
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return;
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error("Confirmation timed out");
  }
  const FRIENDLY = {
    StalePrice: "The index is stale. It is being refreshed now; try again in a few seconds.",
    OpenInterestCap: "This side has reached its open-interest cap for the current pool size.",
    PositionHealthy: "That position is healthy and cannot be liquidated.",
    InsufficientPoolLiquidity: "The pool cannot release that much while positions are open.",
    DispersionTooHigh: "Index sources disagree too much right now; new positions are paused.",
    NotEnoughSources: "Not enough index sources right now; new positions are paused.",
  };
  function explain(e) {
    const custom = e?.txErr?.InstructionError?.[1]?.Custom;
    let er = custom !== undefined ? S.idl.errors.find((x) => x.code === custom) : null;
    const msg = er ? `${er.name}: ${er.msg}` : S.codec.explainError({ message: e?.message ?? String(e), logs: e?.logs ?? e?.transactionLogs ?? [] });
    const name = (er?.name) || (msg.match(/^(\w+):/) || [])[1];
    if (name === "StalePrice") requestTick(true);
    if (/insufficient (funds|lamports)|0x1\b/i.test(msg)) return "Not enough balance. Use “Get test USDC”, which also tops up devnet SOL for fees.";
    if (/User rejected|rejected the request/i.test(msg)) return "Transaction cancelled in wallet.";
    return FRIENDLY[name] || msg;
  }
  async function send(label, ixs) {
    if (!S.wallet) { toast("Connect a wallet first", "err"); return null; }
    try {
      const tx = new Transaction();
      ixs.forEach((i) => tx.add(i));
      tx.feePayer = S.wallet.pk;
      tx.recentBlockhash = S.blockhash && Date.now() - S.blockhashAt < 20_000 ? S.blockhash : (await conn.getLatestBlockhash("confirmed")).blockhash;
      const signed = await S.wallet.sign(tx);
      const sig = await conn.sendRawTransaction(signed.serialize());
      toast(`${label}: confirming…`);
      await waitConfirm(sig);
      toast(label, "", explorer("tx", sig));
      setTimeout(() => { refresh(); loadTape(); }, 400);
      return sig;
    } catch (e) {
      toast(explain(e), "err");
      return null;
    }
  }
  const accs = (extra) => ({ ...S.addrs, collateral_mint: S.market.collateral_mint, ...extra });

  // ---------- demo index keeper + faucet ----------
  async function requestTick(force) {
    const age = S.index ? Number(nowSec() - S.index.publish_ts) : Infinity;
    if (!force && age < 90) return;
    if (Date.now() - S.lastTick < 30_000) return;
    S.lastTick = Date.now();
    try { const r = await fetch("/api/tick", { method: "POST" }); if (r.ok) setTimeout(() => { refresh(); loadTape(); }, 1500); } catch {}
  }
  // header shortcut for the demo wallet
  const btnDemo = document.createElement("button");
  btnDemo.id = "btnDemo"; btnDemo.textContent = "Try it now"; btnDemo.title = "Trade with a devnet demo wallet: no install, test money only";
  btnDemo.style.cssText = "background:#ffd84a;color:#101418;border-color:#101418";
  btnDemo.onclick = () => connectDemo(false);
  $("btnWallet").parentElement.before(btnDemo);
  // One faucet drip per wallet per minute (the server enforces it too); the button shows the wait.
  let dripTimer;
  function dripCooldown() {
    const left = Math.ceil((Number(store.get("drip." + S.wallet?.pk?.toBase58()) || 0) + 60_000 - Date.now()) / 1000);
    clearTimeout(dripTimer);
    if (left > 0 && S.wallet) {
      $("btnFaucet").disabled = true; $("btnFaucet").textContent = `Test USDC sent · ${left}s`;
      dripTimer = setTimeout(dripCooldown, 1000);
    } else { $("btnFaucet").disabled = false; $("btnFaucet").textContent = "Get test USDC"; }
    return left;
  }
  async function drip(auto) {
    if (!S.wallet) return;
    if (dripCooldown() > 0) { if (!auto) toast("Test USDC was just sent to this wallet. You can ask again in a minute."); return; }
    $("btnFaucet").disabled = true;
    toast("Sending 1,000 test USDC to your wallet…");
    try {
      const r = await fetch("/api/faucet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: S.wallet.pk.toBase58() }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Faucet error ${r.status}`);
      toast(`Sent 1,000 test USDC${j.sol ? " and 0.05 devnet SOL" : ""}`, "", explorer("tx", j.signature));
      store.set("drip." + S.wallet.pk.toBase58(), String(Date.now()));
      setTimeout(refresh, 1200);
    } catch (e) { toast(e.message, r429(e) ? "" : "err"); }
    if (dripCooldown() <= 0) $("btnFaucet").disabled = false;
  }
  const r429 = (e) => /just sent|enough test USDC/i.test(e?.message || "");
  $("btnFaucet").onclick = () => drip(false);

  // ---------- reads ----------
  async function refresh() {
    if (S.busy || !S.codec) return;
    S.busy = true;
    try {
      const r = await fetch("/api/state");
      const st = await r.json();
      if (!r.ok) throw new Error(st.error || "state " + r.status);
      S.market = st.market ? S.codec.decodeAccount("Market", b64(st.market)) : null;
      S.index = st.index ? S.codec.decodeAccount("PriceIndex", b64(st.index)) : null;
      S.vault = BigInt(st.vault); S.lpSupply = BigInt(st.lpSupply);
      S.blockhash = st.blockhash; S.blockhashAt = Date.now();
      S.all = st.positions.map((x) => ({ pk: new PublicKey(x.pubkey), p: S.codec.decodeAccount("Position", b64(x.data)) }));
      const me = S.wallet?.pk;
      if (S.market && me) {
        S.mine = [0, 1].map((side) => S.all.find((x) => x.p.side === side && x.p.owner.equals(me))?.p ?? null);
        const [u, l] = await conn.getMultipleAccountsInfo([ata(S.market.collateral_mint, me), ata(S.addrs.lp_mint, me)]).catch(() => [undefined, undefined]);
        if (u !== undefined) { S.myUsdc = u ? u64(u.data, 64) : 0n; S.myLp = l ? u64(l.data, 64) : 0n; }
      }
      render();
      requestTick(false);
    } catch (e) {
      $("idxMeta").textContent = "Network busy, retrying…";
    } finally { S.busy = false; }
  }

  async function loadTape() {
    if (!S.codec) return;
    try {
      const r = await fetch("/api/tape");
      if (!r.ok) return;
      for (const tx of (await r.json()).txs) {
        if (S.seen.has(tx.sig)) continue;
        S.seen.add(tx.sig);
        for (const ev of S.codec.decodeEventsFromLogs(tx.logs)) S.events.push({ ...ev, sig: tx.sig, time: tx.time });
      }
      S.events.sort((a, b) => b.time - a.time);
      renderTape(); drawChart();
    } catch (e) { /* try again next round */ }
  }

  // ---------- render ----------
  function priceState() {
    const ix = S.index, m = S.market;
    if (!ix || ix.price === 0n) return { ok: false, p: 0n, why: "No index price yet" };
    const age = Number(nowSec() - ix.publish_ts);
    const stale = age > m.params.max_staleness_secs;
    return { ok: !stale, p: ix.price, age, stale, why: stale ? "Index is stale; refreshing…" : "" };
  }

  function render() {
    const m = S.market;
    if (S.wallet) $("usdcBal").textContent = S.myUsdc === null ? "0 USDC" : `${fmt(S.myUsdc)} USDC`;
    if (!m) { $("idxMeta").textContent = "Market not found on this cluster"; return; }
    const ps = priceState(), now = nowSec();
    $("idxPrice").textContent = ps.p ? px(ps.p) : "–";
    $("idxMeta").textContent = ps.p ? `${S.index.num_sources} sources · ${S.index.dispersion_bps} bps spread · ${ps.age}s ago${ps.stale ? " · stale" : ""}` : "No price yet";

    const pool = ps.p ? pm.poolValue(m, S.vault, ps.p, now) : S.vault - m.total_collateral;
    S.pool = pool;
    const L = m.long_notional, Sh = m.short_notional, tot = L + Sh;
    const f = pm.fundingPerHour(m);
    const cap = (pool * BigInt(m.params.max_oi_per_side_bps)) / 10000n;
    const lw = tot ? Number((L * 1000n) / tot) / 10 : 50;
    $("stats").innerHTML = [
      ["Pool value", usd(pool)], ["Open positions", String(m.num_positions)],
      ["Long open interest", usd(L)], ["Short open interest", usd(Sh)],
      ["Funding per hour", f === 0 ? "0%" : `${pct(Math.abs(f), 4)} ${f > 0 ? "longs pay" : "shorts pay"}`],
      ["Cap per side", usd(cap)],
    ].map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v num">${v}</div></div>`).join("") +
      `<div class="oi"><div class="oibar"><span style="width:${tot ? lw : 0}%;background:var(--long)"></span><span style="width:${tot ? 100 - lw : 0}%;background:var(--short)"></span></div><div class="oilbl"><span class="tag l">Long ${tot ? lw.toFixed(0) : 0}%</span><span class="tag s">Short ${tot ? (100 - lw).toFixed(0) : 0}%</span></div></div>` +
      (m.paused ? `<div class="oi tag s">Market paused by admin</div>` : "");

    const P = m.params;
    $("specs").innerHTML = [
      ["Max leverage", `${P.max_leverage_x100 / 100}x`], ["Maintenance margin", `${P.maintenance_margin_bps / 100}%`],
      ["Open / close fee", `${P.open_fee_bps / 100}% / ${P.close_fee_bps / 100}%`], ["Liquidation reward", `${P.liquidation_fee_bps / 100}% of size`],
      ["Funding at full imbalance", `${P.funding_k_bps_per_hour / 100}% per hour`], ["Index stale after", `${P.max_staleness_secs / 60} min`],
      ["Min index sources", String(P.min_sources)], ["Max move per update", `${P.max_index_step_bps / 100}%`],
    ].map(([k, v]) => `<div><span class="mute">${k}</span><b>${v}</b></div>`).join("");

    const myVal = S.lpSupply > 0n ? (S.myLp * pool) / S.lpSupply : 0n;
    $("lpInfo").innerHTML = [["Pool value", usd(pool)], ["LP token price", "$" + (S.lpSupply ? Number(pool) / Number(S.lpSupply) : 1).toFixed(4)], ["Your LP tokens", fmt(S.myLp)], ["Your share", usd(myVal)]]
      .map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join("");

    if (!S.wallet) $("myPos").innerHTML = `<p class="mute">Connect a wallet to see your positions.</p>`;
    else $("myPos").innerHTML = S.mine.map((p, side) => {
      if (!p) return "";
      const h = ps.p ? pm.positionHealth(p, m, ps.p, now) : null;
      const liq = pm.liquidationPrice(side, p.units, p.entry_notional, p.collateral, P.maintenance_margin_bps);
      const cells = [
        ["Collateral", usd(p.collateral)],
        ["PnL", h ? `<span class="${h.pnl >= 0n ? "pos" : "neg"}">${sUsd(h.pnl)} (${pct(Number(h.pnl) / Number(p.collateral))})</span>` : "–"],
        ["Funding", h ? sUsd(-h.funding) : "–"], ["Equity", h ? usd(h.equity) : "–"],
        ["Health", h ? healthBar(h.ratio) : "–"], ["Liquidation price", px(liq)],
      ];
      return `<div class="pcard ${side ? "s" : ""}"><div class="phead"><span class="tag ${side ? "s" : "l"}">${side ? "Short" : "Long"}</span><span class="num">${usd(p.entry_notional)}</span><span class="mute num">${fmt(p.units)} GPU-hours @ ${px(p.entry_price)}</span></div>
        <div class="pgrid">${cells.map(([k, v]) => `<div><div class="k">${k}</div><div class="v">${v}</div></div>`).join("")}</div>
        <div class="pact"><button data-close="${side}">Close</button><input type="number" min="0" placeholder="USDC" id="add${side}" aria-label="Collateral to add"><button class="ghost" data-add="${side}">Add collateral</button></div></div>`;
    }).join("") || `<p class="mute">No open positions. Open one from the trade ticket.</p>`;

    $("allPos").innerHTML = S.all.map(({ pk, p }) => {
      const h = ps.p ? pm.positionHealth(p, m, ps.p, now) : null;
      return `<tr><td><a href="${explorer("address", p.owner.toBase58())}" target="_blank" rel="noopener">${esc(short(p.owner))}</a></td><td><span class="tag ${p.side ? "s" : "l"}">${p.side ? "Short" : "Long"}</span></td>
        <td>${h ? usd(h.notionalNow) : "–"}</td><td>${h ? usd(h.equity) : "–"}</td><td>${h ? usd(h.maintenance) : "–"}</td><td>${h ? healthBar(h.ratio) : "–"}</td>
        <td><button data-liq="${esc(pk.toBase58())}" ${h && h.liquidatable && ps.ok && S.wallet ? "" : "disabled"}>Liquidate</button></td></tr>`;
    }).join("") || `<tr><td colspan="7" class="mute" style="text-align:left">No open positions.</td></tr>`;

    renderTicket();
  }

  function healthBar(r) {
    const w = Math.max(0, Math.min(100, ((r - 1) / 3) * 100));
    const c = r < 1 ? "var(--short)" : r < 1.5 ? "#e0a100" : "var(--long)";
    return `<span class="hbar"><i style="width:${w}%;background:${c}"></i></span> ${r === Infinity ? "∞" : r.toFixed(2) + "x"}`;
  }

  function renderTicket() {
    const m = S.market, side = S.side;
    $("sideLong").classList.toggle("on", side === 0);
    $("sideShort").classList.toggle("on", side === 1);
    const lev = Number($("lev").value);
    $("levLbl").textContent = lev.toFixed(2) + "x";
    const btn = $("btnOpen");
    btn.className = side ? "short" : "long";
    btn.textContent = side ? "Open short" : "Open long";
    let why = "";
    if (!m) { $("preview").innerHTML = ""; btn.disabled = true; return; }
    $("lev").max = String(m.params.max_leverage_x100 / 100);
    const ps = priceState();
    let c = 0n; try { c = toE6($("collateral").value || 0); } catch {}
    if (ps.p && c > 0n) {
      const pv = pm.previewOpen(c, Math.round(lev * 100), ps.p, m.params.open_fee_bps, m.params.maintenance_margin_bps, side);
      const dist = Number(pv.liq - ps.p) / Number(ps.p);
      $("preview").innerHTML = [["Position size", usd(pv.notional)], ["GPU-hours", fmt(pv.units)], ["Entry (index)", px(ps.p)], ["Open fee", usd(pv.openFee)], ["Liquidation price", `${px(pv.liq)} (${pct(dist)})`]]
        .map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join("");
      const cap = ((S.pool ?? 0n) * BigInt(m.params.max_oi_per_side_bps)) / 10000n;
      const used = side ? m.short_notional : m.long_notional;
      if (used + pv.notional > cap) why = `Above the ${side ? "short" : "long"} cap (${usd(cap > used ? cap - used : 0n)} left)`;
    } else $("preview").innerHTML = "";
    if (!S.wallet) why = "Connect a wallet, or press “Try it now” for a demo wallet with test USDC";
    else if (m.paused) why = "Market is paused";
    else if (!ps.ok) why = ps.why;
    else if (S.mine[side]) why = `You already have a ${side ? "short" : "long"}; close it first`;
    else if (!S.myUsdc || c > S.myUsdc) why = "Not enough USDC. Use “Get test USDC” at the top.";
    else if (c < m.params.min_collateral) why = `Minimum collateral is ${usd(m.params.min_collateral)}`;
    btn.disabled = !!why;
    $("ticketNote").textContent = why;
  }

  function renderTape() {
    const label = (e) => {
      const d = e.data;
      switch (e.name) {
        case "PositionOpened": return `<span class="tag ${d.side ? "s" : "l"}">${d.side ? "Short" : "Long"}</span> opened ${usd(d.notional)} at ${px(d.price)}`;
        case "PositionClosed": return `<span class="tag ${d.side ? "s" : "l"}">${d.side ? "Short" : "Long"}</span> closed at ${px(d.price)}, PnL <span class="${d.pnl >= 0n ? "pos" : "neg"}">${sUsd(d.pnl)}</span>`;
        case "PositionLiquidated": return `<span class="tag s">Liquidation</span> ${d.side ? "short" : "long"} at ${px(d.price)}, reward ${usd(d.reward)}`;
        case "LiquidityChanged": return `${d.deposit ? "LP deposit" : "LP withdrawal"} ${usd(d.amount)}`;
        case "IndexUpdated": return `Index ${px(d.price)} <span class="mute">(${d.num_sources} sources)</span>`;
        default: return esc(e.name);
      }
    };
    const list = S.events.filter((e) => e.name !== "IndexUpdated").slice(0, 25);
    const idx = S.events.filter((e) => e.name === "IndexUpdated").slice(0, 5);
    const rows = [...list, ...idx].sort((a, b) => b.time - a.time).slice(0, 30);
    $("tape").innerHTML = rows.map((e) => `<li><span class="t">${ago(e.time)}</span><span>${label(e)}</span><a href="${explorer("tx", e.sig)}" target="_blank" rel="noopener">tx</a></li>`).join("")
      || `<li><span class="t"></span><span class="mute">No activity yet.</span><span></span></li>`;
  }

  // Index chart: smooth line, dotted area, dashed grid on nice ticks, draw-in reveal on first paint,
  // pulsing last point, crosshair + tooltip on hover or arrow keys.
  const CH = { revealed: false, active: null, pts: [], geo: null };
  const niceStep = (span, n) => { const raw = span / Math.max(1, n), p = 10 ** Math.floor(Math.log10(raw)), f = raw / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; };
  function smoothPath(P) { // monotone cubic: never overshoots between publishes
    if (P.length < 3) return P.map((p, i) => `${i ? "L" : "M"}${p[0]},${p[1]}`).join("");
    const n = P.length, d = [], m = new Array(n);
    for (let i = 0; i < n - 1; i++) d.push((P[i + 1][1] - P[i][1]) / ((P[i + 1][0] - P[i][0]) || 1));
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : 2 / (1 / d[i - 1] + 1 / d[i]);
    let out = `M${P[0][0]},${P[0][1]}`;
    for (let i = 0; i < n - 1; i++) {
      const h = (P[i + 1][0] - P[i][0]) / 3;
      out += `C${(P[i][0] + h).toFixed(2)},${(P[i][1] + m[i] * h).toFixed(2)} ${(P[i + 1][0] - h).toFixed(2)},${(P[i + 1][1] - m[i + 1] * h).toFixed(2)} ${P[i + 1][0]},${P[i + 1][1]}`;
    }
    return out;
  }
  function drawChart() {
    const svg = $("chart"), box = $("chartBox");
    const W_ = box.clientWidth, H_ = box.clientHeight;
    if (!W_ || !H_) return;
    const pts = S.events.filter((e) => e.name === "IndexUpdated").map((e) => [Number(e.data.ts), Number(e.data.price) / 1e6]).sort((a, b) => a[0] - b[0]);
    if (S.index && S.index.price > 0n) pts.push([Number(S.index.publish_ts), Number(S.index.price) / 1e6]);
    const uniq = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0]);
    CH.pts = uniq;
    if (uniq.length < 2) { svg.innerHTML = `<text x="8" y="${H_ / 2}">Index history appears after a few updates</text>`; $("idxChg").textContent = ""; CH.geo = null; return; }

    let lo = Math.min(...uniq.map((p) => p[1])), hi = Math.max(...uniq.map((p) => p[1]));
    const pad = Math.max(hi - lo, hi * 0.01) * 0.12; lo -= pad; hi += pad;
    const step = niceStep(hi - lo, 4);
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const ticks = []; for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(6));
    const dec = step < 0.01 ? 3 : 2;
    const yl = (v) => `$${v.toFixed(dec)}`;
    const padT = 10, padR = 12, padB = 24, padL = Math.max(...ticks.map((v) => yl(v).length)) * 6.6 + 12;
    const t0 = uniq[0][0], t1 = uniq[uniq.length - 1][0];
    const X = (t) => +(padL + ((t - t0) / Math.max(1, t1 - t0)) * (W_ - padL - padR)).toFixed(2);
    const Y = (v) => +(padT + (1 - (v - lo) / (hi - lo)) * (H_ - padT - padB)).toFixed(2);
    const P = uniq.map((p) => [X(p[0]), Y(p[1])]);
    const line = smoothPath(P), baseY = H_ - padB;
    const area = `${line}L${P[P.length - 1][0]},${baseY}L${P[0][0]},${baseY}Z`;
    const tfmt = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const nX = Math.max(2, Math.floor((W_ - padL - padR) / 80));
    const xt = Array.from({ length: nX }, (_, i) => t0 + ((t1 - t0) * i) / (nX - 1));
    const last = P[P.length - 1], ink = "#101418";
    const anim = !CH.revealed && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    CH.geo = { X, Y, padL, padR, padT, baseY, W_, H_, P };

    svg.setAttribute("tabindex", "0");
    svg.innerHTML =
      `<defs><pattern id="chDots" width="5" height="5" patternUnits="userSpaceOnUse"><circle cx="1.25" cy="1.25" r="1.05" fill="${ink}"/><circle cx="3.75" cy="3.75" r="1.05" fill="${ink}"/></pattern>` +
      `<clipPath id="chReveal"><rect x="0" y="-20" height="${H_ + 40}" width="${anim ? 0 : W_ + 20}">${anim ? `<animate attributeName="width" from="0" to="${W_ + 20}" dur="1.3s" fill="freeze" calcMode="spline" keySplines=".65 0 .35 1"/>` : ""}</rect></clipPath></defs>` +
      ticks.map((v) => `<line x1="${padL}" x2="${W_ - padR + 4}" y1="${Y(v)}" y2="${Y(v)}" stroke="${ink}" stroke-opacity=".18" stroke-dasharray="3 4"/><text x="${padL - 10}" y="${Y(v)}" text-anchor="end" dominant-baseline="middle" font-size="11" fill-opacity=".7">${yl(v)}</text>`).join("") +
      xt.map((t, i) => `<text x="${X(t)}" y="${H_ - 6}" text-anchor="${i === 0 ? "start" : i === nX - 1 ? "end" : "middle"}" font-size="11" fill-opacity=".7">${tfmt(t)}</text>`).join("") +
      `<g clip-path="url(#chReveal)"><path d="${area}" fill="url(#chDots)" opacity=".22"/></g>` +
      `<path d="${line}" fill="none" stroke="${ink}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" pathLength="1" ${anim ? `stroke-dasharray="1" stroke-dashoffset="1"><animate attributeName="stroke-dashoffset" from="1" to="0" dur="1.2s" fill="freeze" calcMode="spline" keySplines=".65 0 .35 1"/></path>` : "/>"}` +
      `<g transform="translate(${last[0]},${last[1]})">` +
        `<circle r="7" fill="${ink}" opacity="0"><animate attributeName="r" values="7;17" dur="1.8s" begin="${anim ? 1.3 : 0}s" repeatCount="indefinite"/><animate attributeName="opacity" values=".35;0" dur="1.8s" begin="${anim ? 1.3 : 0}s" repeatCount="indefinite"/></circle>` +
        `<circle r="7.5" fill="#ffd84a"/><circle r="4.5" fill="${ink}"/></g>` +
      `<g id="chHover" pointer-events="none" style="display:none"><line id="chCross" y1="${padT - 4}" y2="${baseY}" stroke="${ink}" stroke-opacity=".3" stroke-dasharray="3 3"/><circle id="chDot" r="5" fill="${ink}" stroke="#ffd84a" stroke-width="2.5"/></g>`;
    CH.revealed = true;
    const ch = (uniq[uniq.length - 1][1] - uniq[0][1]) / uniq[0][1];
    $("idxChg").textContent = `${ch >= 0 ? "▲" : "▼"} ${pct(ch)}`;
    $("idxChg").style.cssText = `color:#fff;background:${ch >= 0 ? "#0a6b41" : "#a3141b"};padding:2px 10px;border-radius:999px;display:inline-block`;
    paintHover();
  }
  function paintHover() {
    const g = CH.geo, hv = document.getElementById("chHover"), tip = $("chTip");
    if (!g || !hv || CH.active === null || CH.active >= CH.pts.length) { if (hv) hv.style.display = "none"; tip.hidden = true; return; }
    const i = CH.active, [x, y] = g.P[i], [t, v] = CH.pts[i];
    hv.style.display = "";
    document.getElementById("chCross").setAttribute("x1", x); document.getElementById("chCross").setAttribute("x2", x);
    document.getElementById("chDot").setAttribute("cx", x); document.getElementById("chDot").setAttribute("cy", y);
    tip.innerHTML = `<div class="mute">${new Date(t * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</div><b>$${v.toFixed(4)}</b> <span class="mute">/ GPU-hr</span>`;
    tip.hidden = false;
    const left = x + 14 + tip.offsetWidth > g.W_ ? x - 14 - tip.offsetWidth : x + 14;
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${Math.min(Math.max(y - tip.offsetHeight / 2, 0), g.H_ - tip.offsetHeight)}px`;
  }
  (function wireChart() {
    const svg = $("chart");
    svg.setAttribute("aria-label", "H100 index history. Use arrow keys to read values.");
    const st = document.createElement("style");
    st.textContent = ".fig svg text{font-variant-numeric:tabular-nums}.fig svg:focus-visible{outline:2px solid #101418;outline-offset:4px;border-radius:6px}" +
      ".chtip{position:absolute;pointer-events:none;background:#101418;color:#fff;border-radius:8px;padding:6px 10px;font-size:13px;line-height:1.35;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,.18)}.chtip .mute{color:#c9ced4}";
    document.head.append(st);
    const tip = document.createElement("div");
    tip.id = "chTip"; tip.className = "chtip"; tip.hidden = true;
    $("chartBox").append(tip);
    svg.addEventListener("pointermove", (e) => {
      const g = CH.geo; if (!g) return;
      const px_ = e.clientX - svg.getBoundingClientRect().left;
      let best = 0, bd = Infinity;
      g.P.forEach((p, i) => { const d = Math.abs(p[0] - px_); if (d < bd) { bd = d; best = i; } });
      CH.active = best; paintHover();
    });
    svg.addEventListener("pointerleave", () => { CH.active = null; paintHover(); });
    svg.addEventListener("blur", () => { CH.active = null; paintHover(); });
    svg.addEventListener("keydown", (e) => {
      const n = CH.pts.length; if (!n) return;
      const mv = { ArrowRight: (a) => (a === null ? 0 : Math.min(n - 1, a + 1)), ArrowLeft: (a) => (a === null ? n - 1 : Math.max(0, a - 1)), Home: () => 0, End: () => n - 1, Escape: () => null }[e.key];
      if (!mv) return; e.preventDefault(); CH.active = mv(CH.active); paintHover();
    });
  })();
  const ro = new ResizeObserver(() => drawChart());
  ro.observe($("chartBox"));

  // ---------- actions ----------
  $("sideLong").onclick = () => { S.side = 0; renderTicket(); };
  $("sideShort").onclick = () => { S.side = 1; renderTicket(); };
  $("lev").oninput = renderTicket;
  $("collateral").oninput = renderTicket;
  $("presets").onclick = (e) => {
    const c = e.target.dataset?.c; if (!c) return;
    $("collateral").value = c === "max" ? String(Math.floor(Number(S.myUsdc ?? 0n) / 1e6)) : c;
    renderTicket();
  };
  $("btnOpen").onclick = () => {
    const me = S.wallet.pk, side = S.side;
    let c; try { c = toE6($("collateral").value); } catch (e) { return toast(e.message, "err"); }
    send(`${side ? "Short" : "Long"} opened`, [
      S.codec.ix("open_position", accs({ owner: me, owner_collateral: ata(S.market.collateral_mint, me), position: S.posPda(me, side) }),
        { side, collateral: c, leverage_x100: Math.round(Number($("lev").value) * 100) }),
    ]);
  };
  document.addEventListener("click", (ev) => {
    const t = ev.target; if (!(t instanceof HTMLElement) || !S.market) return;
    const me = S.wallet?.pk;
    if (t.dataset.close !== undefined) {
      const side = Number(t.dataset.close);
      send(`${side ? "Short" : "Long"} closed`, [S.codec.ix("close_position", accs({ owner: me, owner_collateral: ata(S.market.collateral_mint, me), position: S.posPda(me, side) }))]);
    } else if (t.dataset.add !== undefined) {
      const side = Number(t.dataset.add);
      let a; try { a = toE6($("add" + side).value); } catch (e) { return toast(e.message, "err"); }
      send("Collateral added", [S.codec.ix("add_collateral", { owner: me, market: S.addrs.market, collateral_mint: S.market.collateral_mint, vault: S.addrs.vault, owner_collateral: ata(S.market.collateral_mint, me), position: S.posPda(me, side) }, { amount: a })]);
    } else if (t.dataset.liq) {
      const pk = new PublicKey(t.dataset.liq);
      const p = S.all.find((x) => x.pk.equals(pk))?.p; if (!p || !me) return;
      send("Position liquidated", [createAtaIx(me, me, S.market.collateral_mint), S.codec.ix("liquidate", accs({ liquidator: me, liquidator_collateral: ata(S.market.collateral_mint, me), owner: p.owner, position: pk }))]);
    }
  });
  $("btnDeposit").onclick = () => {
    const me = S.wallet?.pk; if (!me) return toast("Connect a wallet first", "err");
    let a; try { a = toE6($("lpDeposit").value); } catch (e) { return toast(e.message, "err"); }
    send(`Deposited ${usd(a)}`, [S.codec.ix("deposit_liquidity", accs({ user: me, user_collateral: ata(S.market.collateral_mint, me), user_lp: ata(S.addrs.lp_mint, me) }), { amount: a })]);
  };
  $("btnWithdrawAll").onclick = () => { $("lpWithdraw").value = (Number(S.myLp) / 1e6).toString(); };
  $("btnWithdraw").onclick = () => {
    const me = S.wallet?.pk; if (!me) return toast("Connect a wallet first", "err");
    let s; try { s = toE6($("lpWithdraw").value); } catch (e) { return toast(e.message, "err"); }
    if (s > S.myLp) s = S.myLp;
    send("Liquidity withdrawn", [S.codec.ix("withdraw_liquidity", accs({ user: me, user_collateral: ata(S.market.collateral_mint, me), user_lp: ata(S.addrs.lp_mint, me) }), { shares: s })]);
  };

  // ---------- boot ----------
  (async () => {
    try { S.idl = await (await fetch("/idl.json")).json(); } catch { $("idxMeta").textContent = "Could not load program interface"; return; }
    S.codec = window.makeCodec(W, S.idl);
    const pid = S.codec.programId;
    const pda = (...s) => PublicKey.findProgramAddressSync(s, pid)[0];
    const market = pda(te.encode("market"), te.encode(CFG.symbol || "H100-USD"));
    S.addrs = { market, price_index: pda(te.encode("index"), market.toBytes()), vault: pda(te.encode("vault"), market.toBytes()), lp_mint: pda(te.encode("lp_mint"), market.toBytes()) };
    S.posPda = (owner, side) => pda(te.encode("position"), market.toBytes(), owner.toBytes(), Uint8Array.of(side));
    $("progId").textContent = pid.toBase58();
    $("progLink").href = explorer("address", pid.toBase58());
    const last = store.get("wallet");
    const p = providers().find(([n]) => n === last);
    if (last === "Demo") connectDemo(true);
    else if (p) connect(p[0], p[1], true);
    renderTicket();
    await refresh();
    loadTape();
    setInterval(refresh, 6000);
    setInterval(loadTape, 20000);
  })();
}
