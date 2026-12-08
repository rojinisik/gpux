<p align="center"><img src="docs/img/logo-wordmark.png" alt="GPUX" width="420"></p>

<h3 align="center">Perpetual futures on the hourly rental price of an NVIDIA H100, on Solana.</h3>

<p align="center">
  <a href="https://gpu-perps.vercel.app"><b>Live demo</b></a> ·
  <a href="#3-minute-jury-walkthrough">Jury walkthrough</a> ·
  <a href="#live-on-chain-proofs">On-chain proofs</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#türkçe-özet">Türkçe</a>
</p>

<p align="center">
  <img alt="Solana devnet" src="https://img.shields.io/badge/Solana-devnet-9945FF">
  <img alt="Anchor 0.32.3" src="https://img.shields.io/badge/Anchor-0.32.3-0b5cff">
  <img alt="Rust" src="https://img.shields.io/badge/program-Rust-b7410e">
  <img alt="SBPF v3" src="https://img.shields.io/badge/SBPF-v3-222">
  <img alt="Tests" src="https://img.shields.io/badge/tests-11%20integration%20%2B%20unit-0a7a4a">
  <img alt="Vercel" src="https://img.shields.io/badge/deployed-Vercel-000">
</p>

---

## Executive summary

GPU rent is one of the largest and most volatile costs in AI, and today nobody can hedge it. **GPUX turns the price of one H100 GPU-hour into a tradable perpetual market.**

| Who | Why they trade |
|---|---|
| **AI teams → long** | Lock in compute costs. If rent rises, the position gains and offsets the bigger cloud bill. |
| **GPU owners / clouds → short** | Protect rental income. If rent falls, the position gains. |
| **Liquidity providers** | Take the other side and earn trading fees, funding and trader losses. |
| **Traders** | A new macro asset: the price of AI compute. |

Nothing is delivered. Profit and loss settle in USDC.

### Evaluation matrix

| Track criterion | What GPUX ships |
|---|---|
| **Perps** | Full perpetual engine on-chain: leverage up to 5x, maintenance margin, imbalance-based hourly funding, open-interest caps, permissionless liquidations |
| **Infra / oracle** | A live H100 rental-price index built from 4 public marketplace feeds, outlier-filtered and published on-chain every minute with source count and spread |
| **Trading UX** | One-click **Try it now** demo wallet with test USDC, trade ticket with liquidation preview, live tape, liquidation table |
| **Built on Solana** | Anchor program on devnet (SBPF v3), every action is a real transaction with an explorer link |

## Interface preview

| | |
|---|---|
| ![Live H100 index](docs/img/index-chart.jpg) | ![Trade ticket and open position](docs/img/trade-position.jpg) |
| **Live H100 index** with real marketplace data, chart tooltip, pool stats and long/short split | **Trade ticket** with size, GPU-hours, fee and liquidation preview; open position with PnL, funding and health |
| ![Market tape](docs/img/market-tape.jpg) | ![Liquidations and how it works](docs/img/liquidations-how.jpg) |
| **Market tape** decoded from program events (opens, closes with PnL, LP deposits, index updates) | **Liquidation table** (anyone can liquidate for a 1% reward) and on-chain market parameters |

## Architecture

```mermaid
flowchart LR
  subgraph Feeds["Public GPU marketplaces"]
    V[Vast.ai]:::f
    RS[RunPod secure]:::f
    RC[RunPod community]:::f
    A[Akash]:::f
  end
  Feeds --> P["Index publisher<br/>MAD filter → median →<br/>smoothing → 2% step cap"]
  P -- update_index + crank_funding --> PROG[("GPUX program<br/>Anchor / Solana")]
  U[Traders & LPs<br/>website / wallets] -- open · close · add collateral<br/>deposit · withdraw --> PROG
  K[Anyone / keeper] -- liquidate --> PROG
  PROG --- M[(Market + params)]
  PROG --- I[(PriceIndex)]
  PROG --- VLT[(USDC vault + LP mint)]
  PROG --- POS[(Positions)]
  classDef f fill:#ffd84a,stroke:#101418,color:#101418
```

```mermaid
sequenceDiagram
  participant T as Trader
  participant W as Website
  participant S as Solana program
  participant X as Index publisher
  X->>S: update_index(price, spread, sources)
  T->>W: Try it now (demo wallet)
  W->>T: 1,000 test USDC + devnet SOL
  T->>S: open_position(long, 100 USDC, 3x)
  S-->>T: Position (units in GPU-hours, entry price)
  X->>S: update_index(new price) + crank_funding
  T->>S: close_position
  S-->>T: USDC back ± PnL − fees − funding
```

### The H100 index

| Source | What we take |
|---|---|
| Vast.ai marketplace | Median per-GPU ask of verified, rentable on-demand H100 SXM offers |
| RunPod secure cloud | H100 80GB HBM3 list price |
| RunPod community cloud | H100 80GB HBM3 list price |
| Akash Network | Median provider price for H100 SXM |

Every minute: normalize to USD per GPU-hour → drop outliers (3 × scaled MAD) → median → smoothing → at most 2% move per update → publish on-chain with the number of sources and their spread (IQR / median). **If fewer than 3 sources answer, nothing is published.** Live view: [`/api/sources`](https://gpu-perps.vercel.app/api/sources).

### Market mechanics

| Rule | Value / formula |
|---|---|
| Position size | in GPU-hours; long PnL = `units × price − entry notional`, short is the opposite |
| Max leverage / maintenance margin | 5x / 6% |
| Open / close fee | 8 bps / 8 bps |
| Funding (hourly) | `k × (L − S) / (L + S)`, crowded side pays, difference goes to the pool |
| Open-interest cap | 50% of pool value per side |
| Liquidation reward | 1% of position size, anyone can call |
| Index safety | stale price blocks trading; on-chain step cap; min sources and max spread gate new positions |

### Program safety invariants

| Invariant | Enforced by |
|---|---|
| Only the index authority can publish prices | `update_index` signer check |
| A single update cannot move the index more than the on-chain cap | `max_index_step_bps` in `update_index` |
| No new risk on a stale or low-quality index | `fresh_price` + `check_quality` in `open_position` |
| Positions under maintenance margin can always be liquidated | `liquidate` health check, permissionless |
| LPs cannot withdraw collateral that backs open positions | pool-value and vault checks in `withdraw_liquidity` |
| Funding is settled before every state change | `accrue_funding` on each instruction |

## Live on-chain proofs

| Item | Address (Solana devnet) |
|---|---|
| Program | [`9Hh4qEWjCWQExzeuaPNFqkQgRRRrSG6Je8QujzdgEjbg`](https://explorer.solana.com/address/9Hh4qEWjCWQExzeuaPNFqkQgRRRrSG6Je8QujzdgEjbg?cluster=devnet) |
| Market `H100-USD` | [`8rxuwv7xx1rFEjRmWg5wUL2SjCDdy1AtFFVBfu1hKaST`](https://explorer.solana.com/address/8rxuwv7xx1rFEjRmWg5wUL2SjCDdy1AtFFVBfu1hKaST?cluster=devnet) |
| Price index | [`9TQRcziRozCwywgJL3iHBfedxbD2kS2iR1GSg481NLP2`](https://explorer.solana.com/address/9TQRcziRozCwywgJL3iHBfedxbD2kS2iR1GSg481NLP2?cluster=devnet) |
| USDC vault | [`26UoQG42MqxW3PtLXimZs662LGQ9b2KYkFJT35J9G3Xq`](https://explorer.solana.com/address/26UoQG42MqxW3PtLXimZs662LGQ9b2KYkFJT35J9G3Xq?cluster=devnet) |
| LP mint | [`EcsQHBUEbg8tCmW7vPjzoFs1er326aSXstUCbzaR2Gid`](https://explorer.solana.com/address/EcsQHBUEbg8tCmW7vPjzoFs1er326aSXstUCbzaR2Gid?cluster=devnet) |
| Test USDC mint | [`HwRRABbRY3kHPQamCixEFo3AxMtx3TWvtGF8db6pKXi4`](https://explorer.solana.com/address/HwRRABbRY3kHPQamCixEFo3AxMtx3TWvtGF8db6pKXi4?cluster=devnet) |

Every index update, trade, LP deposit and liquidation shows up in the market account's transaction history on the explorer and in the site's **Market tape**, each with a `tx` link.

## 3-minute jury walkthrough

| Time | Do this | What you see |
|---|---|---|
| 0:00 | Open **https://gpu-perps.vercel.app** | Live H100 index (USD / GPU-hour), source count and spread, pool stats |
| 0:20 | Scroll to the bottom | The 4 live sources and their current prices |
| 0:40 | Press **Try it now** | A devnet demo wallet is created and receives 1,000 test USDC (no install, no real money) |
| 1:00 | Trade ticket: Long, 100 USDC, 3x → **Open long** | Preview of size, GPU-hours, fee, liquidation price; then the position card with live PnL, funding, health |
| 1:40 | Click a `tx` link in the Market tape | The transaction on Solana Explorer (devnet) |
| 2:00 | **Close** the position | USDC back with PnL; a `Long closed … PnL` line in the tape |
| 2:30 | Liquidity pool → **Deposit**; Liquidations table | LP tokens minted; anyone can liquidate an unhealthy position for 1% |

Phantom / Solflare / Backpack on **devnet** also work via **Connect wallet**.

## Repository structure

```
programs/gpu-perps/   Anchor program (Rust): market, index, LP pool, positions, funding, liquidations
  src/lib.rs          instructions
  src/state.rs        accounts, params, events
  src/math.rs         PnL / health / funding math + unit tests
tests/                integration tests on a local validator (anchor test)
web/                  website: static frontend + Vercel functions
  api/tick.js         live index publisher (pulls sources, publishes on-chain)
  api/_sources.js     marketplace adapters + aggregation
  api/faucet.js       test USDC + devnet SOL faucet
  api/state.js        cached market snapshot (one RPC read for all visitors)
  api/tape.js         recent program transactions for the tape
  api/rpc.js          RPC proxy for wallet calls
  public/             UI (app.js, IDL codec, perp math)
index-service/        standalone index publisher with pluggable sources
keeper/               funding crank + liquidation bot
client/               TypeScript: PDAs, default params, 1:1 port of on-chain math
scripts/              build (SBPF v3), devnet deploy, smoke test, service setup, demo seeding
ui/                   IDL-driven instruction/event codec (tested byte-for-byte against Anchor)
DESIGN.md             design notes and parameter choices
```

## Quickstart

Requires Rust, Agave/Solana CLI ≥ 4.3 and Anchor 0.32.3.

```bash
npm install
bash scripts/build-v3.sh          # cargo build-sbf --arch v3 + IDL
cargo test -p gpu-perps --lib     # on-chain math unit tests
npm run test:unit                 # TS math, index pipeline and codec tests
bash scripts/test-local.sh        # 11 integration tests on a local validator
```

Devnet:

```bash
bash scripts/deploy-devnet.sh                                       # deploy + create the market
RPC_URL=https://api.devnet.solana.com npm run smoke                 # end-to-end smoke test
SERVICE=<website wallet> RPC_URL=https://api.devnet.solana.com npm run service-setup
RPC_URL=https://api.devnet.solana.com npm run tune-params           # index quality limits for live data
RPC_URL=https://api.devnet.solana.com npm run seed-demo             # sample pool + positions
```

Website: deploy `web/` to Vercel. Env: `SERVICE_SECRET_KEY` (devnet-only keypair, JSON array), optional `RPC_URL`.

## Current scope vs. production

| Today (hackathon build) | Next |
|---|---|
| Solana devnet, test USDC | Mainnet with real USDC after an audit |
| One market: H100 SXM | H200, B200, A100 as separate markets |
| 4 public price sources, one publisher | More sources and a multi-publisher index with on-chain aggregation |
| Pool-based counterparty | Pool + order book hybrid for deeper liquidity |

## Türkçe özet

**GPUX**, bir NVIDIA H100'ün saatlik kira fiyatı üzerine Solana'da çalışan perpetual futures piyasasıdır.

- **Yapay zekâ ekipleri long** açarak compute maliyetini sabitler; **GPU sahipleri short** açarak kira gelirini korur; **likidite sağlayıcılar** karşı tarafı alıp ücret ve funding kazanır.
- Fiyat endeksi her dakika Vast.ai, RunPod (secure / community) ve Akash'tan gerçek H100 fiyatlarını çeker, aykırı değerleri ayıklar, medyanını alır ve zincire yazar.
- Kaldıraç, teminat, funding, açık pozisyon limiti ve likidasyon tamamen zincir üstünde (Anchor programı, Solana devnet).
- Siteyi denemek için cüzdan gerekmez: **Try it now** devnet demo cüzdanı açar ve 1.000 test USDC gönderir.

## Verifier checklist

- [ ] Site loads and the index shows `4 sources` and a recent update time
- [ ] `/api/sources` returns live quotes from the marketplaces
- [ ] **Try it now** funds a demo wallet with test USDC
- [ ] Opening and closing a position produces explorer-verifiable transactions
- [ ] The program and market accounts above exist on devnet

## Team

| Name | GitHub | Focus |
|---|---|---|
| Rojin Işık | [@rojinisik](https://github.com/rojinisik) | Product, Solana program, index, website |

<sub>Hackathon build on Solana devnet with test USDC. Not audited. Not financial advice.</sub>
