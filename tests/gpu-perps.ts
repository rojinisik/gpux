// Integration tests. Run with `anchor test` (spins up a local validator).
import * as anchor from "@coral-xyz/anchor";
import { BN } from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { createMint, getAccount, getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { expect } from "chai";
import { loadIdl } from "../client/program";
import { marketAddresses, positionPda } from "../client/pda";
import { DEFAULT_PARAMS } from "../client/params";
import * as m from "../client/math";

const USD = 1_000_000;
const SYMBOL = "H100-TEST";

describe("gpu-perps", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = new anchor.Program(loadIdl(), provider) as any;
  const conn = provider.connection;
  const admin = (provider.wallet as anchor.Wallet).payer;

  const lp = Keypair.generate();
  const trader = Keypair.generate();
  const keeper = Keypair.generate();
  const stranger = Keypair.generate();

  let mint: PublicKey;
  const addrs = marketAddresses(program.programId, SYMBOL);
  let lpUsdc: PublicKey, traderUsdc: PublicKey, keeperUsdc: PublicKey;

  const bal = async (a: PublicKey) => Number((await getAccount(conn, a)).amount);
  const market = () => program.account.market.fetch(addrs.market);
  const index = () => program.account.priceIndex.fetch(addrs.priceIndex);

  const publish = (price: number, disp = 100, n = 3, signer: Keypair = admin) =>
    program.methods
      .updateIndex(new BN(price), disp, n)
      .accountsPartial({ indexAuthority: signer.publicKey, market: addrs.market, priceIndex: addrs.priceIndex })
      .signers(signer === admin ? [] : [signer])
      .rpc();

  const open = (side: m.Side, collateral: number, levX100: number) =>
    program.methods
      .openPosition(m.sideToU8(side), new BN(collateral), levX100)
      .accountsPartial({
        owner: trader.publicKey,
        market: addrs.market,
        priceIndex: addrs.priceIndex,
        collateralMint: mint,
        vault: addrs.vault,
        ownerCollateral: traderUsdc,
        position: positionPda(program.programId, addrs.market, trader.publicKey, side),
      })
      .signers([trader])
      .rpc();

  const close = (side: m.Side) =>
    program.methods
      .closePosition()
      .accountsPartial({
        owner: trader.publicKey,
        market: addrs.market,
        priceIndex: addrs.priceIndex,
        collateralMint: mint,
        vault: addrs.vault,
        ownerCollateral: traderUsdc,
        position: positionPda(program.programId, addrs.market, trader.publicKey, side),
      })
      .signers([trader])
      .rpc();

  const expectErr = async (p: Promise<unknown>, code: string) => {
    try {
      await p;
      expect.fail(`expected ${code}`);
    } catch (e: any) {
      expect(String(e)).to.contain(code);
    }
  };

  before(async () => {
    for (const k of [lp, trader, keeper, stranger]) {
      const sig = await conn.requestAirdrop(k.publicKey, 5 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, "confirmed");
    }
    mint = await createMint(conn, admin, admin.publicKey, null, 6);
    lpUsdc = (await getOrCreateAssociatedTokenAccount(conn, admin, mint, lp.publicKey)).address;
    traderUsdc = (await getOrCreateAssociatedTokenAccount(conn, admin, mint, trader.publicKey)).address;
    keeperUsdc = (await getOrCreateAssociatedTokenAccount(conn, admin, mint, keeper.publicKey)).address;
    await mintTo(conn, admin, mint, lpUsdc, admin, 100_000 * USD);
    await mintTo(conn, admin, mint, traderUsdc, admin, 10_000 * USD);
  });

  it("initializes the market", async () => {
    await program.methods
      .initializeMarket(SYMBOL, DEFAULT_PARAMS, admin.publicKey)
      .accountsPartial({ admin: admin.publicKey, ...addrs, collateralMint: mint })
      .rpc();
    const mk = await market();
    expect(mk.params.maxLeverageX100).to.eq(500);
    expect(mk.indexAuthority.toBase58()).to.eq(admin.publicKey.toBase58());
  });

  it("rejects trading before any price", async () => {
    await expectErr(open("long", 200 * USD, 500), "NoPrice");
  });

  it("only the index authority can publish", async () => {
    await expectErr(publish(2 * USD, 100, 3, stranger), "UnauthorizedIndexAuthority");
    await publish(2 * USD);
    expect((await index()).price.toNumber()).to.eq(2 * USD);
  });

  it("caps a single index move", async () => {
    await expectErr(publish(2.2 * USD), "IndexStepTooLarge"); // +10% > 5%
  });

  it("LP deposits", async () => {
    const userLp = getAssociatedTokenAddressSync(addrs.lpMint, lp.publicKey);
    await program.methods
      .depositLiquidity(new BN(50_000 * USD))
      .accountsPartial({ user: lp.publicKey, ...addrs, collateralMint: mint, userCollateral: lpUsdc, userLp })
      .signers([lp])
      .rpc();
    expect(await bal(userLp)).to.eq(50_000 * USD);
    expect(await bal(addrs.vault)).to.eq(50_000 * USD);
  });

  it("opens a 5x long and closes it in profit", async () => {
    const before = await bal(traderUsdc);
    await open("long", 200 * USD, 500);
    const pos = await program.account.position.fetch(positionPda(program.programId, addrs.market, trader.publicKey, "long"));
    expect(pos.entryNotional.toNumber()).to.eq(1_000 * USD);
    expect(pos.units.toNumber()).to.eq(500 * USD); // 500 GPU-hours at $2
    expect(pos.collateral.toNumber()).to.eq(200 * USD - 800_000); // minus 8 bps open fee

    await publish(2.08 * USD); // +4%
    await close("long");
    const after = await bal(traderUsdc);
    // +$40 pnl, -$0.80 open fee, -~$0.83 close fee, ~0 funding
    expect(after - before).to.be.greaterThan(38 * USD).and.lessThan(40 * USD);
    const mk = await market();
    expect(mk.longNotional.toString()).to.eq("0");
    expect(mk.totalCollateral.toNumber()).to.eq(0);
  });

  it("blocks new positions when sources disagree", async () => {
    await publish(2.08 * USD, 2_000, 3); // 20% dispersion > 15%
    await expectErr(open("short", 100 * USD, 200), "DispersionTooHigh");
    await publish(2.08 * USD, 100, 1); // only one source < min 2
    await expectErr(open("short", 100 * USD, 200), "NotEnoughSources");
    await publish(2.08 * USD, 100, 3);
  });

  it("enforces leverage limits", async () => {
    await expectErr(open("long", 100 * USD, 600), "InvalidLeverage");
  });

  it("charges funding to the crowded side", async () => {
    await open("long", 500 * USD, 300); // only longs => skew = +1, longs pay
    const m1 = await market();
    await new Promise((r) => setTimeout(r, 3_000));
    await program.methods.crankFunding().accountsPartial({ market: addrs.market }).rpc();
    const m2 = await market();
    expect(m2.cumFundingLong.gt(m1.cumFundingLong)).to.eq(true);
    expect(m2.cumFundingShort.lt(m1.cumFundingShort)).to.eq(true);
    await close("long");
  });

  it("liquidates an underwater long and pays the keeper", async () => {
    await open("long", 200 * USD, 500);
    const posKey = positionPda(program.programId, addrs.market, trader.publicKey, "long");
    const pos = await program.account.position.fetch(posKey);

    // healthy positions cannot be liquidated
    const liq = () =>
      program.methods
        .liquidate()
        .accountsPartial({
          liquidator: keeper.publicKey,
          market: addrs.market,
          priceIndex: addrs.priceIndex,
          collateralMint: mint,
          vault: addrs.vault,
          liquidatorCollateral: keeperUsdc,
          owner: trader.publicKey,
          position: posKey,
        })
        .signers([keeper])
        .rpc();
    await expectErr(liq(), "PositionHealthy");

    // walk the price down in allowed steps until the position is liquidatable
    let price = (await index()).price.toNumber();
    for (let i = 0; i < 10; i++) {
      price = Math.floor(price * 0.96);
      await publish(price);
      const h = m.health(
        { side: "long", units: BigInt(pos.units.toString()), entryNotional: BigInt(pos.entryNotional.toString()), collateral: BigInt(pos.collateral.toString()), fundingSnapshot: BigInt(pos.fundingSnapshot.toString()) },
        BigInt(price),
        BigInt((await market()).cumFundingLong.toString()),
        DEFAULT_PARAMS.maintenanceMarginBps,
      );
      if (h.liquidatable) break;
    }

    const keeperBefore = await bal(keeperUsdc);
    await liq();
    expect(await bal(keeperUsdc)).to.be.greaterThan(keeperBefore);
    expect(await conn.getAccountInfo(posKey)).to.eq(null);
  });

  it("LP withdraws with the pool's gains", async () => {
    const userLp = getAssociatedTokenAddressSync(addrs.lpMint, lp.publicKey);
    const shares = await bal(userLp);
    const before = await bal(lpUsdc);
    await program.methods
      .withdrawLiquidity(new BN(shares))
      .accountsPartial({ user: lp.publicKey, ...addrs, collateralMint: mint, userCollateral: lpUsdc, userLp })
      .signers([lp])
      .rpc();
    // pool earned fees + the liquidated trader's loss, minus the first trader's profit
    const got = (await bal(lpUsdc)) - before;
    expect(got).to.be.greaterThan(49_900 * USD);
    expect(await bal(userLp)).to.eq(0);
  });
});
