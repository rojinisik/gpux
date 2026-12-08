{
  const W = window.solanaWeb3;
  const { Connection, PublicKey, Keypair, Transaction, TransactionInstruction, SystemProgram, LAMPORTS_PER_SOL } = W;
  const pm = window.perpmath;
  const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  const ATA_PROG = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  const POSITION_SIZE = 130;
  const $ = (id) => document.getElementById(id);
  const te = new TextEncoder();
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const store = {
    get(k) { try { return localStorage.getItem("gpuperps." + k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem("gpuperps." + k, v); } catch {} },
  };

  const DEFAULT_PARAMS = {
    max_leverage_x100: 500, maintenance_margin_bps: 600, open_fee_bps: 8, close_fee_bps: 8,
    liquidation_fee_bps: 100, funding_k_bps_per_hour: 1, max_oi_per_side_bps: 5000,
    max_staleness_secs: 1800, min_sources: 2, max_dispersion_bps: 1500, max_index_step_bps: 500,
    min_collateral: 5000000,
  };

  // ---------------- state ----------------
  const S = {
    idl: null, codec: null, conn: null, rpc: "", wallet: null, side: 0,
    addrs: null, market: null, index: null, vault: 0n, lpSupply: 0n, myUsdc: null, myLp: 0n,
    mine: [null, null], all: [], busy: false, pricePrefilled: false,
  };

  // ---------------- formatting ----------------
  const num = (b, d = 2) => (Number(b) / 1e6).toLocaleString("tr-TR", { minimumFractionDigits: d, maximumFractionDigits: d });
  const usd = (b) => num(b) + " $";
  const sUsd = (b) => (b > 0n ? "+" : b < 0n ? "−" : "") + num(b < 0n ? -b : b) + " $";
  const price = (b) => num(b, 4) + " $";
  const pct = (x, d = 2) => (x * 100).toLocaleString("tr-TR", { minimumFractionDigits: d, maximumFractionDigits: d }) + "%";
  const short = (pk) => { const s = pk.toBase58(); return s.slice(0, 4) + "…" + s.slice(-4); };
  const toE6 = (v) => { const x = Number(String(v).replace(",", ".")); if (!Number.isFinite(x) || x < 0) throw new Error("Geçersiz miktar"); return BigInt(Math.round(x * 1e6)); };
  const nowSec = () => BigInt(Math.floor(Date.now() / 1000));
  const sym = () => $("symbol").value.trim();

  // ---------------- log ----------------
  function explorer(sig) {
    const c = S.rpc.includes("devnet") ? "?cluster=devnet" : `?cluster=custom&customUrl=${encodeURIComponent(S.rpc)}`;
    return `https://explorer.solana.com/tx/${sig}${c}`;
  }
  function log(kind, text, sig) {
    const ol = $("log");
    if (ol.firstElementChild && ol.firstElementChild.classList.contains("mute")) ol.innerHTML = "";
    const li = document.createElement("li");
    li.className = kind;
    const t = new Date().toLocaleTimeString("tr-TR");
    li.textContent = `${t}  ${text}`;
    if (sig) {
      const a = document.createElement("a");
      a.href = explorer(sig); a.target = "_blank"; a.rel = "noopener"; a.textContent = "  " + sig.slice(0, 16) + "…";
      li.appendChild(a);
    }
    ol.prepend(li);
  }

  // ---------------- program setup ----------------
  function setupCodec() {
    const id = $("programId").value.trim() || S.idl.address;
    try {
      S.codec = window.makeCodec(W, { ...S.idl, address: new PublicKey(id).toBase58() });
    } catch (e) {
      log("err", "Program ID geçersiz: " + e.message);
      return;
    }
    store.set("programId", id);
    const pid = S.codec.programId;
    const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, pid)[0];
    const market = pda(te.encode("market"), te.encode(sym()));
    S.addrs = {
      market,
      price_index: pda(te.encode("index"), market.toBytes()),
      vault: pda(te.encode("vault"), market.toBytes()),
      lp_mint: pda(te.encode("lp_mint"), market.toBytes()),
    };
    S.posPda = (owner, side) => pda(te.encode("position"), market.toBytes(), owner.toBytes(), Uint8Array.of(side));
    S.market = null; S.pricePrefilled = false;
  }

  function setupConn() {
    const sel = $("rpcSel").value;
    $("rpcCustomWrap").hidden = sel !== "custom";
    S.rpc = sel === "custom" ? $("rpcCustom").value.trim() : sel;
    if (!S.rpc) return;
    store.set("rpc", sel); store.set("rpcCustom", $("rpcCustom").value.trim());
    S.conn = new Connection(S.rpc, "confirmed");
    $("btnAirdrop").hidden = !S.wallet || !(S.rpc.includes("127.0.0.1") || S.rpc.includes("localhost") || S.rpc.includes("devnet"));
  }

  // ---------------- tokens ----------------
  const ata = (mint, owner) => PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN.toBytes(), mint.toBytes()], ATA_PROG)[0];
  const createAtaIx = (payer, owner, mint) => new TransactionInstruction({
    programId: ATA_PROG,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata(mint, owner), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN, isSigner: false, isWritable: false },
    ],
    data: Uint8Array.of(1), // CreateIdempotent
  });
  const u64le = (v) => { const b = new Uint8Array(8); let x = BigInt(v); for (let i = 0; i < 8; i++) { b[i] = Number(x & 255n); x >>= 8n; } return b; };
  const mintToIx = (mint, dest, auth, amount) => new TransactionInstruction({
    programId: TOKEN,
    keys: [{ pubkey: mint, isSigner: false, isWritable: true }, { pubkey: dest, isSigner: false, isWritable: true }, { pubkey: auth, isSigner: true, isWritable: false }],
    data: Uint8Array.from([7, ...u64le(amount)]),
  });
  function initMint2Ix(mint, authority, decimals) {
    const d = new Uint8Array(67);
    d[0] = 20; d[1] = decimals; d.set(authority.toBytes(), 2); // freeze authority: none
    return new TransactionInstruction({ programId: TOKEN, keys: [{ pubkey: mint, isSigner: false, isWritable: true }], data: d });
  }

  // ---------------- wallet ----------------
  function setWallet(w) {
    S.wallet = w;
    $("walletInfo").textContent = `${w.kind}: ${w.pk.toBase58()}`;
    $("walletInfo").classList.remove("mute");
    setupConn();
    refresh();
  }
  $("btnBurner").onclick = () => {
    let kp;
    const saved = store.get("burner");
    try { kp = saved ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(saved))) : null; } catch { kp = null; }
    if (!kp) { kp = Keypair.generate(); store.set("burner", JSON.stringify(Array.from(kp.secretKey))); }
    setWallet({ kind: "Test cüzdanı", pk: kp.publicKey, sign: async (tx) => { tx.partialSign(kp); return tx; } });
    log("", "Test cüzdanı bu tarayıcıda saklanır. Sadece localnet/devnet için kullan.");
  };
  $("btnPhantom").onclick = async () => {
    const p = window.phantom?.solana ?? window.solana;
    if (!p) return log("err", "Phantom bulunamadı. Eklentiyi kur veya Test cüzdanı kullan.");
    try {
      const r = await p.connect();
      setWallet({ kind: "Phantom", pk: new PublicKey((r?.publicKey ?? p.publicKey).toString()), sign: (tx) => p.signTransaction(tx) });
      log("", "Phantom bağlandı. Phantom ayarlarında ağın bu sayfayla aynı olduğundan emin ol.");
    } catch (e) { log("err", "Phantom bağlantısı reddedildi"); }
  };
  $("btnAirdrop").onclick = async () => {
    try {
      const sig = await S.conn.requestAirdrop(S.wallet.pk, 2 * LAMPORTS_PER_SOL);
      await waitConfirm(sig);
      log("ok", "2 SOL airdrop", sig);
    } catch (e) { log("err", "Airdrop başarısız: " + (e.message || e)); }
  };

  // ---------------- sending ----------------
  async function waitConfirm(sig) {
    for (let i = 0; i < 75; i++) {
      const { value } = await S.conn.getSignatureStatuses([sig]);
      const st = value[0];
      if (st?.err) throw Object.assign(new Error(JSON.stringify(st.err)), { txErr: st.err });
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return;
      await new Promise((r) => setTimeout(r, 800));
    }
    throw new Error("Onay zaman aşımı");
  }
  function explain(e) {
    const custom = e?.txErr?.InstructionError?.[1]?.Custom;
    if (custom !== undefined) {
      const er = S.idl.errors.find((x) => x.code === custom);
      if (er) return `${er.name}: ${er.msg}`;
    }
    const logs = e?.logs ?? e?.transactionLogs ?? [];
    return S.codec.explainError({ message: e?.message ?? String(e), logs });
  }
  async function send(label, ixs, signers = []) {
    if (!S.wallet) { log("err", "Önce cüzdan bağla"); return null; }
    try {
      const tx = new Transaction();
      ixs.forEach((i) => tx.add(i));
      tx.feePayer = S.wallet.pk;
      tx.recentBlockhash = (await S.conn.getLatestBlockhash("confirmed")).blockhash;
      if (signers.length) tx.partialSign(...signers);
      const signed = await S.wallet.sign(tx);
      const sig = await S.conn.sendRawTransaction(signed.serialize());
      await waitConfirm(sig);
      log("ok", label, sig);
      setTimeout(refresh, 300);
      return sig;
    } catch (e) {
      log("err", `${label} başarısız: ${explain(e)}`);
      return null;
    }
  }
  const accs = (extra) => ({ ...S.addrs, collateral_mint: S.market.collateral_mint, ...extra });

  // ---------------- reads ----------------
  async function tokenBal(pk) {
    try { return BigInt((await S.conn.getTokenAccountBalance(pk)).value.amount); } catch { return null; }
  }
  async function refresh() {
    if (S.busy || !S.conn || !S.codec) return;
    S.busy = true;
    try {
      const [mi, ii] = await S.conn.getMultipleAccountsInfo([S.addrs.market, S.addrs.price_index]);
      S.market = mi ? S.codec.decodeAccount("Market", mi.data) : null;
      S.index = ii ? S.codec.decodeAccount("PriceIndex", ii.data) : null;
      if (S.market) {
        const me = S.wallet?.pk;
        const [vault, supply, myUsdc, myLp, posInfos, all] = await Promise.all([
          tokenBal(S.addrs.vault),
          S.conn.getTokenSupply(S.addrs.lp_mint).then((r) => BigInt(r.value.amount)).catch(() => 0n),
          me ? tokenBal(ata(S.market.collateral_mint, me)) : null,
          me ? tokenBal(ata(S.addrs.lp_mint, me)) : null,
          me ? S.conn.getMultipleAccountsInfo([S.posPda(me, 0), S.posPda(me, 1)]) : [null, null],
          S.conn.getProgramAccounts(S.codec.programId, { filters: [{ dataSize: POSITION_SIZE }, { memcmp: { offset: 40, bytes: S.addrs.market.toBase58() } }] }),
        ]);
        S.vault = vault ?? 0n; S.lpSupply = supply; S.myUsdc = myUsdc; S.myLp = myLp ?? 0n;
        S.mine = posInfos.map((x) => (x ? S.codec.decodeAccount("Position", x.data) : null));
        S.all = all.map((x) => ({ pk: x.pubkey, p: S.codec.decodeAccount("Position", x.account.data) }));
      }
      render();
    } catch (e) {
      $("stats").innerHTML = `<div class="empty mute">RPC'ye ulaşılamadı: ${esc(e.message || e)}</div>`;
    } finally {
      S.busy = false;
    }
  }

  // ---------------- render ----------------
  function priceState() {
    const ix = S.index, m = S.market;
    if (!ix || ix.price === 0n) return { ok: false, p: 0n, why: "Henüz fiyat yayınlanmadı" };
    const age = Number(nowSec() - ix.publish_ts);
    const stale = age > m.params.max_staleness_secs;
    return { ok: !stale, p: ix.price, age, stale, why: stale ? "Fiyat bayat; yeni fiyat yayınlanmalı" : "" };
  }

  function render() {
    const m = S.market;
    $("setup").hidden = !!m || !S.conn;
    $("ops").hidden = !m;
    if (!m) {
      $("stats").innerHTML = `<div class="empty mute" id="noMarket">"${esc(sym())}" piyasası bu programda yok. Aşağıdaki Yönetim bölümünden kurabilirsin.</div>`;
      $("idxPrice").textContent = "–"; $("idxMeta").textContent = "Piyasa yok";
      $("myPos").innerHTML = ""; $("allPos").innerHTML = ""; $("lpInfo").innerHTML = "";
      renderTicket();
      return;
    }
    const ps = priceState();
    const now = nowSec();
    $("idxPrice").textContent = ps.p ? num(ps.p, 4) + " $" : "–";
    $("idxMeta").textContent = ps.p
      ? `${S.index.num_sources} kaynak · dağılım ${S.index.dispersion_bps} bps · ${ps.age} sn önce${ps.stale ? " · BAYAT" : ""}`
      : "Fiyat yok";
    if (!S.pricePrefilled && ps.p) { $("pubPrice").value = (Number(ps.p) / 1e6).toFixed(4); S.pricePrefilled = true; }

    const pool = ps.p ? pm.poolValue(m, S.vault, ps.p, now) : S.vault - m.total_collateral;
    S.pool = pool;
    const L = m.long_notional, Sh = m.short_notional, tot = L + Sh;
    const f = pm.fundingPerHour(m);
    const lpPrice = S.lpSupply > 0n ? Number(pool) / Number(S.lpSupply) : 1;
    const cap = (pool * BigInt(m.params.max_oi_per_side_bps)) / 10000n;
    const stats = [
      ["Long açık pozisyon", usd(L)],
      ["Short açık pozisyon", usd(Sh)],
      ["Funding / saat", f === 0 ? "0%" : `${pct(Math.abs(f), 4)} ${f > 0 ? "long öder" : "short öder"}`],
      ["Havuz değeri", usd(pool)],
      ["Yön başına limit", usd(cap)],
      ["LP token fiyatı", lpPrice.toLocaleString("tr-TR", { maximumFractionDigits: 4 }) + " $"],
      ["Açık pozisyon", String(m.num_positions)],
      ["Durum", m.paused ? "Durduruldu" : "Aktif"],
    ];
    const lw = tot ? Number((L * 1000n) / tot) / 10 : 50;
    $("stats").innerHTML =
      stats.map(([k, v]) => `<div class="stat"><div class="k">${esc(k)}</div><div class="v num">${esc(v)}</div></div>`).join("") +
      `<div class="oi"><div class="oibar" title="Long / short dengesi"><span style="width:${tot ? lw : 0}%;background:var(--long)"></span><span style="width:${tot ? 100 - lw : 0}%;background:var(--short)"></span></div></div>`;
    $("btnPause").textContent = m.paused ? "Devam ettir" : "Durdur";

    // LP
    const myVal = S.lpSupply > 0n ? (S.myLp * pool) / S.lpSupply : 0n;
    $("lpInfo").innerHTML = [
      ["USDC bakiyem", S.myUsdc === null ? "hesap yok" : usd(S.myUsdc)],
      ["LP token'ım", num(S.myLp)],
      ["LP değerim", usd(myVal)],
      ["Kasadaki USDC", usd(S.vault)],
    ].map(([k, v]) => `<div>${esc(k)}</div><div>${esc(v)}</div>`).join("");

    // my positions
    $("myPos").innerHTML = S.mine.map((p, side) => {
      if (!p) return "";
      const h = ps.p ? pm.positionHealth(p, m, ps.p, now) : null;
      const liq = pm.liquidationPrice(side, p.units, p.entry_notional, p.collateral, m.params.maintenance_margin_bps);
      const pnlPct = h ? Number(h.pnl) / Number(p.collateral) : 0;
      const cells = [
        ["Teminat", usd(p.collateral)],
        ["K/Z", h ? `<span class="${h.pnl >= 0n ? "pos" : "neg"}">${sUsd(h.pnl)} (${pct(pnlPct)})</span>` : "–"],
        ["Funding", h ? sUsd(-h.funding) : "–"],
        ["Özsermaye", h ? usd(h.equity) : "–"],
        ["Sağlık", h ? healthBar(h.ratio) : "–"],
        ["Likidasyon fiyatı", price(liq)],
      ];
      return `<div class="pcard ${side ? "s" : ""}">
        <div class="phead"><span class="tag ${side ? "s" : "l"}">${side ? "Short" : "Long"}</span>
          <span class="num">${usd(p.entry_notional)}</span><span class="mute num">${num(p.units)} GPU-saat @ ${price(p.entry_price)}</span></div>
        <div class="pgrid">${cells.map(([k, v]) => `<div><div class="k">${k}</div><div class="v">${v}</div></div>`).join("")}</div>
        <div class="pact"><button data-close="${side}">Kapat</button>
          <input type="number" min="0" placeholder="USDC" id="add${side}" aria-label="Eklenecek teminat"><button class="ghost" data-add="${side}">Teminat ekle</button></div>
      </div>`;
    }).join("") || `<p class="mute">Açık pozisyonun yok.</p>`;

    // all positions (keeper)
    $("allPos").innerHTML = S.all.map(({ pk, p }) => {
      const h = ps.p ? pm.positionHealth(p, m, ps.p, now) : null;
      return `<tr>
        <td>${esc(short(p.owner))}</td>
        <td><span class="tag ${p.side ? "s" : "l"}">${p.side ? "Short" : "Long"}</span></td>
        <td>${h ? usd(h.notionalNow) : "–"}</td>
        <td>${h ? usd(h.equity) : "–"}</td>
        <td>${h ? usd(h.maintenance) : "–"}</td>
        <td>${h ? healthBar(h.ratio) : "–"}</td>
        <td><button data-liq="${esc(pk.toBase58())}" ${h && h.liquidatable && ps.ok ? "" : "disabled"}>Likide et</button></td>
      </tr>`;
    }).join("") || `<tr><td colspan="7" class="mute" style="text-align:left">Bu piyasada açık pozisyon yok.</td></tr>`;

    renderTicket();
  }

  function healthBar(r) {
    const w = Math.max(0, Math.min(100, ((r - 1) / 3) * 100));
    const c = r < 1 ? "var(--short)" : r < 1.5 ? "#e0a100" : "var(--long)";
    const label = r === Infinity ? "∞" : r.toLocaleString("tr-TR", { maximumFractionDigits: 2 }) + "x";
    return `<span class="hbar"><i style="width:${w}%;background:${c}"></i></span> ${label}`;
  }

  function renderTicket() {
    const m = S.market;
    const side = S.side;
    $("sideLong").classList.toggle("on", side === 0);
    $("sideShort").classList.toggle("on", side === 1);
    const lev = Number($("lev").value);
    $("levLbl").textContent = lev.toLocaleString("tr-TR", { minimumFractionDigits: 2 }) + "x";
    const btn = $("btnOpen");
    btn.className = side ? "short" : "long";
    btn.textContent = side ? "Short aç" : "Long aç";
    let why = "";
    if (!m) { $("preview").innerHTML = ""; why = "Piyasa yok"; }
    else {
      $("lev").max = String(m.params.max_leverage_x100 / 100);
      const ps = priceState();
      let c = 0n;
      try { c = toE6($("collateral").value || 0); } catch {}
      if (ps.p && c > 0n) {
        const pv = pm.previewOpen(c, Math.round(lev * 100), ps.p, m.params.open_fee_bps, m.params.maintenance_margin_bps, side);
        const dist = Number(pv.liq - ps.p) / Number(ps.p);
        $("preview").innerHTML = [
          ["Pozisyon büyüklüğü", usd(pv.notional)],
          ["GPU-saat", num(pv.units)],
          ["Açılış ücreti", usd(pv.openFee)],
          ["Net teminat", usd(pv.net)],
          ["Likidasyon fiyatı", `${price(pv.liq)} (${pct(dist)})`],
        ].map(([k, v]) => `<div>${esc(k)}</div><div>${esc(v)}</div>`).join("");
      } else $("preview").innerHTML = "";
      if (!S.wallet) why = "Cüzdan bağla";
      else if (m.paused) why = "Piyasa durduruldu";
      else if (!ps.ok) why = ps.why;
      else if (S.mine[side]) why = "Bu yönde zaten açık pozisyonun var (önce kapat)";
      else if (S.myUsdc === null) why = "USDC hesabın yok; Yönetim bölümünden test USDC bas";
      else if (S.index.num_sources < m.params.min_sources) why = `Kaynak sayısı en az ${m.params.min_sources} olmalı`;
      else if (S.index.dispersion_bps > m.params.max_dispersion_bps) why = "Kaynaklar arası dağılım çok yüksek";
    }
    btn.disabled = !!why;
    $("ticketNote").textContent = why;
  }

  // ---------------- actions ----------------
  $("sideLong").onclick = () => { S.side = 0; renderTicket(); };
  $("sideShort").onclick = () => { S.side = 1; renderTicket(); };
  $("lev").oninput = renderTicket;
  $("collateral").oninput = renderTicket;

  $("btnOpen").onclick = () => {
    const me = S.wallet.pk, side = S.side;
    let c; try { c = toE6($("collateral").value); } catch (e) { return log("err", e.message); }
    send(`${side ? "Short" : "Long"} açıldı (${num(c)} USDC, ${$("lev").value}x)`, [
      S.codec.ix("open_position", accs({ owner: me, owner_collateral: ata(S.market.collateral_mint, me), position: S.posPda(me, side) }),
        { side, collateral: c, leverage_x100: Math.round(Number($("lev").value) * 100) }),
    ]);
  };

  document.addEventListener("click", (ev) => {
    const t = ev.target;
    if (!(t instanceof HTMLElement)) return;
    const me = S.wallet?.pk;
    if (t.dataset.close !== undefined) {
      const side = Number(t.dataset.close);
      send(`${side ? "Short" : "Long"} kapatıldı`, [
        S.codec.ix("close_position", accs({ owner: me, owner_collateral: ata(S.market.collateral_mint, me), position: S.posPda(me, side) })),
      ]);
    } else if (t.dataset.add !== undefined) {
      const side = Number(t.dataset.add);
      let a; try { a = toE6($("add" + side).value); } catch (e) { return log("err", e.message); }
      send(`Teminat eklendi (${num(a)} USDC)`, [
        S.codec.ix("add_collateral", { owner: me, market: S.addrs.market, collateral_mint: S.market.collateral_mint, vault: S.addrs.vault, owner_collateral: ata(S.market.collateral_mint, me), position: S.posPda(me, side) }, { amount: a }),
      ]);
    } else if (t.dataset.liq) {
      const pk = new PublicKey(t.dataset.liq);
      const p = S.all.find((x) => x.pk.equals(pk))?.p;
      if (!p || !me) return;
      send(`Pozisyon likide edildi (${short(p.owner)})`, [
        createAtaIx(me, me, S.market.collateral_mint),
        S.codec.ix("liquidate", accs({ liquidator: me, liquidator_collateral: ata(S.market.collateral_mint, me), owner: p.owner, position: pk })),
      ]);
    } else if (t.dataset.step) {
      const base = Number(S.index?.price ?? 0n) / 1e6 || Number($("pubPrice").value);
      $("pubPrice").value = (base * (1 + Number(t.dataset.step))).toFixed(4);
    }
  });

  $("btnDeposit").onclick = () => {
    const me = S.wallet?.pk; if (!me || !S.market) return log("err", "Cüzdan ve piyasa gerekli");
    let a; try { a = toE6($("lpDeposit").value); } catch (e) { return log("err", e.message); }
    send(`Havuza ${num(a)} USDC yatırıldı`, [
      S.codec.ix("deposit_liquidity", accs({ user: me, user_collateral: ata(S.market.collateral_mint, me), user_lp: ata(S.addrs.lp_mint, me) }), { amount: a }),
    ]);
  };
  $("btnWithdrawAll").onclick = () => { $("lpWithdraw").value = (Number(S.myLp) / 1e6).toString(); };
  $("btnWithdraw").onclick = () => {
    const me = S.wallet?.pk; if (!me || !S.market) return log("err", "Cüzdan ve piyasa gerekli");
    let s; try { s = toE6($("lpWithdraw").value); } catch (e) { return log("err", e.message); }
    if (s > S.myLp) s = S.myLp;
    send(`Havuzdan ${num(s)} LP çekildi`, [
      S.codec.ix("withdraw_liquidity", accs({ user: me, user_collateral: ata(S.market.collateral_mint, me), user_lp: ata(S.addrs.lp_mint, me) }), { shares: s }),
    ]);
  };
  $("btnCrank").onclick = () => send("Funding güncellendi", [S.codec.ix("crank_funding", { market: S.addrs.market })]);

  $("btnPublish").onclick = () => {
    const me = S.wallet?.pk; if (!me) return log("err", "Önce cüzdan bağla");
    let p; try { p = toE6($("pubPrice").value); } catch (e) { return log("err", e.message); }
    send(`Endeks yayınlandı: ${price(p)}`, [
      S.codec.ix("update_index", { index_authority: me, market: S.addrs.market, price_index: S.addrs.price_index },
        { price: p, dispersion_bps: Number($("pubDisp").value) || 0, num_sources: Number($("pubSrc").value) || 0 }),
    ]);
  };
  $("btnMint").onclick = () => {
    const me = S.wallet?.pk; if (!me || !S.market) return log("err", "Cüzdan ve piyasa gerekli");
    let to; try { to = $("mintTo").value.trim() ? new PublicKey($("mintTo").value.trim()) : me; } catch { return log("err", "Alıcı adresi geçersiz"); }
    let a; try { a = toE6($("mintAmt").value); } catch (e) { return log("err", e.message); }
    const mint = S.market.collateral_mint;
    send(`${num(a)} test USDC basıldı → ${short(to)}`, [createAtaIx(me, to, mint), mintToIx(mint, ata(mint, to), me, a)]);
  };
  $("btnPause").onclick = () => {
    const me = S.wallet?.pk; if (!me || !S.market) return;
    const paused = !S.market.paused;
    send(paused ? "Piyasa durduruldu" : "Piyasa devam ediyor", [S.codec.ix("set_paused", { admin: me, market: S.addrs.market }, { paused })]);
  };

  $("btnInit").onclick = async () => {
    const me = S.wallet?.pk; if (!me) return log("err", "Önce cüzdan bağla (ve SOL al)");
    let params;
    try {
      const raw = JSON.parse($("params").value);
      params = { ...raw, min_collateral: BigInt(raw.min_collateral) };
    } catch (e) { return log("err", "Parametre JSON'u okunamadı: " + e.message); }
    const mintKp = Keypair.generate();
    const lamports = await S.conn.getMinimumBalanceForRentExemption(82);
    const ok1 = await send("Test USDC oluşturuldu: " + mintKp.publicKey.toBase58(), [
      SystemProgram.createAccount({ fromPubkey: me, newAccountPubkey: mintKp.publicKey, lamports, space: 82, programId: TOKEN }),
      initMint2Ix(mintKp.publicKey, me, 6),
    ], [mintKp]);
    if (!ok1) return;
    const ok2 = await send(`Piyasa kuruldu: ${sym()}`, [
      S.codec.ix("initialize_market", { admin: me, ...S.addrs, collateral_mint: mintKp.publicKey }, { symbol: sym(), params, index_authority: me }),
    ]);
    if (!ok2) return;
    await send("100.000 test USDC basıldı", [createAtaIx(me, me, mintKp.publicKey), mintToIx(mintKp.publicKey, ata(mintKp.publicKey, me), me, 100000n * 1000000n)]);
  };

  // ---------------- boot ----------------
  async function boot() {
    $("params").value = JSON.stringify(DEFAULT_PARAMS, null, 2);
    const rpcSel = store.get("rpc");
    if (rpcSel) $("rpcSel").value = rpcSel;
    $("rpcCustom").value = store.get("rpcCustom") || "";
    $("symbol").value = store.get("symbol") || "H100-USD";
    try {
      S.idl = await (await fetch("/idl.json")).json();
    } catch {
      $("noMarket").textContent = "IDL yüklenemedi (/idl.json). `anchor build` çalıştırdın mı?";
      return;
    }
    $("programId").value = store.get("programId") || S.idl.address;
    setupConn();
    setupCodec();
    $("rpcSel").onchange = () => { setupConn(); refresh(); };
    $("rpcCustom").onchange = () => { setupConn(); refresh(); };
    $("symbol").onchange = () => { store.set("symbol", sym()); setupCodec(); refresh(); };
    $("programId").onchange = () => { setupCodec(); refresh(); };
    renderTicket();
    refresh();
    setInterval(refresh, 4000);
  }
  boot();
}
