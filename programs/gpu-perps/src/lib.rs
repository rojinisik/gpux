//! GPU Compute Perps
//!
//! Perpetual futures on the hourly rental price of a GPU (USD per GPU-hour).
//! Traders go long or short against a USDC liquidity pool. Prices come from an
//! off-chain index service that publishes to a `PriceIndex` account.

use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer};

pub mod errors;
pub mod math;
pub mod state;

use errors::PerpError;
use state::*;

declare_id!("9Hh4qEWjCWQExzeuaPNFqkQgRRRrSG6Je8QujzdgEjbg");

/// Builds the market PDA signer seeds into caller-owned storage.
macro_rules! market_signer {
    ($market:expr, $sym:ident, $bump:ident) => {
        let $sym: Vec<u8> = $market.symbol_bytes().to_vec();
        let $bump = [$market.bump];
    };
}

#[program]
pub mod gpu_perps {
    use super::*;

    // ------------------------------------------------------------------
    // Admin
    // ------------------------------------------------------------------

    pub fn initialize_market(
        ctx: Context<InitializeMarket>,
        symbol: String,
        params: MarketParams,
        index_authority: Pubkey,
    ) -> Result<()> {
        require!(!symbol.is_empty() && symbol.len() <= MAX_SYMBOL_LEN, PerpError::SymbolTooLong);
        params.validate()?;

        let market = &mut ctx.accounts.market;
        let mut sym = [0u8; MAX_SYMBOL_LEN];
        sym[..symbol.len()].copy_from_slice(symbol.as_bytes());

        market.admin = ctx.accounts.admin.key();
        market.index_authority = index_authority;
        market.collateral_mint = ctx.accounts.collateral_mint.key();
        market.vault = ctx.accounts.vault.key();
        market.lp_mint = ctx.accounts.lp_mint.key();
        market.price_index = ctx.accounts.price_index.key();
        market.symbol = sym;
        market.symbol_len = symbol.len() as u8;
        market.bump = ctx.bumps.market;
        market.vault_bump = ctx.bumps.vault;
        market.lp_mint_bump = ctx.bumps.lp_mint;
        market.index_bump = ctx.bumps.price_index;
        market.paused = false;
        market.params = params;
        market.last_funding_ts = Clock::get()?.unix_timestamp;

        let index = &mut ctx.accounts.price_index;
        index.market = market.key();
        index.price = 0;
        index.dispersion_bps = 0;
        index.num_sources = 0;
        index.publish_ts = 0;
        index.update_count = 0;
        Ok(())
    }

    pub fn update_params(ctx: Context<AdminOnly>, params: MarketParams) -> Result<()> {
        params.validate()?;
        let market = &mut ctx.accounts.market;
        // settle funding under the old rate before switching
        market.accrue_funding(Clock::get()?.unix_timestamp);
        market.params = params;
        Ok(())
    }

    pub fn set_paused(ctx: Context<AdminOnly>, paused: bool) -> Result<()> {
        ctx.accounts.market.paused = paused;
        Ok(())
    }

    pub fn set_index_authority(ctx: Context<AdminOnly>, index_authority: Pubkey) -> Result<()> {
        ctx.accounts.market.index_authority = index_authority;
        Ok(())
    }

    // ------------------------------------------------------------------
    // Price index
    // ------------------------------------------------------------------

    pub fn update_index(
        ctx: Context<UpdateIndex>,
        price: u64,
        dispersion_bps: u16,
        num_sources: u8,
    ) -> Result<()> {
        require!(price > 0, PerpError::InvalidPrice);
        let market = &ctx.accounts.market;
        let index = &mut ctx.accounts.price_index;
        let now = Clock::get()?.unix_timestamp;

        // Step guard: only while the previous value is fresh. After a gap the
        // index may re-anchor to wherever the market moved.
        let prev_fresh = index.price > 0 && now - index.publish_ts <= market.params.max_staleness_secs as i64;
        if prev_fresh {
            require!(
                math::change_bps(index.price, price) <= market.params.max_index_step_bps as u128,
                PerpError::IndexStepTooLarge
            );
        }

        index.price = price;
        index.dispersion_bps = dispersion_bps;
        index.num_sources = num_sources;
        index.publish_ts = now;
        index.update_count = index.update_count.saturating_add(1);

        emit!(IndexUpdated { market: market.key(), price, dispersion_bps, num_sources, ts: now });
        Ok(())
    }

    // ------------------------------------------------------------------
    // Liquidity pool
    // ------------------------------------------------------------------

    pub fn deposit_liquidity(ctx: Context<DepositLiquidity>, amount: u64) -> Result<()> {
        require!(amount > 0, PerpError::ZeroAmount);
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        require!(!market.paused, PerpError::Paused);
        market.accrue_funding(now);

        let price = pool_price(market, &ctx.accounts.price_index, now)?;
        let pool_value = market.pool_value(ctx.accounts.vault.amount, price)?;
        let shares = math::shares_for_deposit(amount, pool_value, ctx.accounts.lp_mint.supply)
            .ok_or(PerpError::MathOverflow)?;
        require!(shares > 0, PerpError::ZeroAmount);

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_collateral.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            amount,
        )?;

        market_signer!(market, sym, bump);
        let seeds: &[&[u8]] = &[b"market", &sym, &bump];
        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: ctx.accounts.lp_mint.to_account_info(),
                    to: ctx.accounts.user_lp.to_account_info(),
                    authority: market.to_account_info(),
                },
                &[seeds],
            ),
            shares,
        )?;

        emit!(LiquidityChanged {
            market: market.key(),
            user: ctx.accounts.user.key(),
            deposit: true,
            amount,
            shares,
            pool_value: u64::try_from(pool_value).unwrap_or(u64::MAX),
        });
        Ok(())
    }

    pub fn withdraw_liquidity(ctx: Context<WithdrawLiquidity>, shares: u64) -> Result<()> {
        require!(shares > 0, PerpError::ZeroAmount);
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        market.accrue_funding(now);

        let price = pool_price(market, &ctx.accounts.price_index, now)?;
        let pool_value = market.pool_value(ctx.accounts.vault.amount, price)?;
        let amount = math::amount_for_shares(shares, pool_value, ctx.accounts.lp_mint.supply)
            .ok_or(PerpError::MathOverflow)?;
        require!(amount > 0, PerpError::ZeroAmount);

        // Remaining pool must still back the largest side under the OI cap.
        let remaining = pool_value.checked_sub(amount as u128).ok_or(PerpError::InsufficientPoolLiquidity)?;
        let largest_side = market.long_notional.max(market.short_notional);
        let required = largest_side
            .checked_mul(math::BPS)
            .ok_or(PerpError::MathOverflow)?
            / market.params.max_oi_per_side_bps as u128;
        require!(remaining >= required, PerpError::InsufficientPoolLiquidity);
        // Never touch trader collateral.
        let free_cash = ctx.accounts.vault.amount.saturating_sub(market.total_collateral);
        require!(amount <= free_cash, PerpError::InsufficientPoolLiquidity);

        token::burn(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Burn {
                    mint: ctx.accounts.lp_mint.to_account_info(),
                    from: ctx.accounts.user_lp.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            shares,
        )?;

        market_signer!(market, sym, bump);
        let seeds: &[&[u8]] = &[b"market", &sym, &bump];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.user_collateral.to_account_info(),
                    authority: market.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;

        emit!(LiquidityChanged {
            market: market.key(),
            user: ctx.accounts.user.key(),
            deposit: false,
            amount,
            shares,
            pool_value: u64::try_from(pool_value).unwrap_or(u64::MAX),
        });
        Ok(())
    }

    // ------------------------------------------------------------------
    // Trading
    // ------------------------------------------------------------------

    /// Opens a long (side = 0) or short (side = 1).
    /// `collateral` is pulled from the trader; the open fee is taken from it.
    pub fn open_position(
        ctx: Context<OpenPosition>,
        side: u8,
        collateral: u64,
        leverage_x100: u32,
    ) -> Result<()> {
        let side_e = side_from_u8(side)?;
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        let p = market.params;
        require!(!market.paused, PerpError::Paused);
        require!(collateral >= p.min_collateral && collateral > 0, PerpError::CollateralTooSmall);
        require!(
            leverage_x100 >= 100 && leverage_x100 <= p.max_leverage_x100,
            PerpError::InvalidLeverage
        );

        market.accrue_funding(now);
        let index = &ctx.accounts.price_index;
        let price = index.fresh_price(now, p.max_staleness_secs)?;
        index.check_quality(&p)?;

        let notional = u64::try_from(collateral as u128 * leverage_x100 as u128 / 100)
            .map_err(|_| PerpError::MathOverflow)?;
        let open_fee = math::fee(notional as u128, p.open_fee_bps).ok_or(PerpError::MathOverflow)? as u64;
        let net_collateral = collateral.checked_sub(open_fee).ok_or(PerpError::CollateralTooSmall)?;
        let units = math::units_for_notional(notional, price).ok_or(PerpError::MathOverflow)?;
        require!(units > 0, PerpError::CollateralTooSmall);

        // Open interest cap vs pool value (measured before this trade).
        let pool_value = market.pool_value(ctx.accounts.vault.amount, price)?;
        let cap = pool_value * p.max_oi_per_side_bps as u128 / math::BPS;
        let after = market.side_notional(side_e) + notional as u128;
        require!(after <= cap, PerpError::OpenInterestCap);

        // Must start healthy.
        let mm = math::maintenance_requirement(units, price, p.maintenance_margin_bps).ok_or(PerpError::MathOverflow)?;
        require!((net_collateral as i128) > mm, PerpError::PositionUnhealthy);

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.owner_collateral.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            collateral,
        )?;

        let snapshot = market.cum_for(side_e);
        market.add_open_interest(side_e, units, notional, snapshot)?;
        market.total_collateral = market
            .total_collateral
            .checked_add(net_collateral)
            .ok_or(PerpError::MathOverflow)?;

        let pos = &mut ctx.accounts.position;
        pos.owner = ctx.accounts.owner.key();
        pos.market = market.key();
        pos.side = side;
        pos.units = units;
        pos.entry_notional = notional;
        pos.entry_price = price;
        pos.collateral = net_collateral;
        pos.funding_snapshot = snapshot;
        pos.opened_at = now;
        pos.bump = ctx.bumps.position;

        emit!(PositionOpened {
            market: market.key(),
            owner: pos.owner,
            side,
            units,
            notional,
            collateral: net_collateral,
            price,
            fee: open_fee,
        });
        Ok(())
    }

    pub fn add_collateral(ctx: Context<AddCollateral>, amount: u64) -> Result<()> {
        require!(amount > 0, PerpError::ZeroAmount);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.owner_collateral.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
        )?;
        let pos = &mut ctx.accounts.position;
        pos.collateral = pos.collateral.checked_add(amount).ok_or(PerpError::MathOverflow)?;
        let market = &mut ctx.accounts.market;
        market.total_collateral = market.total_collateral.checked_add(amount).ok_or(PerpError::MathOverflow)?;
        Ok(())
    }

    pub fn close_position(ctx: Context<ClosePosition>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        market.accrue_funding(now);
        let price = ctx.accounts.price_index.fresh_price(now, market.params.max_staleness_secs)?;

        let pos = &ctx.accounts.position;
        let side = pos.side();
        let s = settle(market, pos, price)?;
        let close_fee = math::fee(s.notional_now, market.params.close_fee_bps).ok_or(PerpError::MathOverflow)?;
        let payout_i = s.equity - close_fee as i128;
        let payout = if payout_i > 0 { payout_i as u64 } else { 0 };

        market.remove_open_interest(side, pos.units, pos.entry_notional, pos.funding_snapshot)?;
        market.total_collateral = market.total_collateral.saturating_sub(pos.collateral);

        if payout > 0 {
            market_signer!(market, sym, bump);
            let seeds: &[&[u8]] = &[b"market", &sym, &bump];
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault.to_account_info(),
                        to: ctx.accounts.owner_collateral.to_account_info(),
                        authority: market.to_account_info(),
                    },
                    &[seeds],
                ),
                payout,
            )?;
        }

        emit!(PositionClosed {
            market: market.key(),
            owner: pos.owner,
            side: pos.side,
            price,
            pnl: clamp_i64(s.pnl),
            funding: clamp_i64(s.funding),
            fee: close_fee as u64,
            payout,
        });
        Ok(())
    }

    // ------------------------------------------------------------------
    // Keeper actions (permissionless)
    // ------------------------------------------------------------------

    pub fn crank_funding(ctx: Context<CrankFunding>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        ctx.accounts.market.accrue_funding(now);
        Ok(())
    }

    pub fn liquidate(ctx: Context<Liquidate>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let market = &mut ctx.accounts.market;
        market.accrue_funding(now);
        let price = ctx.accounts.price_index.fresh_price(now, market.params.max_staleness_secs)?;

        let pos = &ctx.accounts.position;
        let side = pos.side();
        let s = settle(market, pos, price)?;
        let mm = math::fee(s.notional_now, market.params.maintenance_margin_bps).ok_or(PerpError::MathOverflow)?;
        require!(s.equity < mm as i128, PerpError::PositionHealthy);

        let max_reward = math::fee(s.notional_now, market.params.liquidation_fee_bps).ok_or(PerpError::MathOverflow)?;
        let reward = (s.equity.max(0) as u128).min(max_reward) as u64;

        market.remove_open_interest(side, pos.units, pos.entry_notional, pos.funding_snapshot)?;
        market.total_collateral = market.total_collateral.saturating_sub(pos.collateral);
        // Any equity left after the reward stays in the pool.

        if reward > 0 {
            market_signer!(market, sym, bump);
            let seeds: &[&[u8]] = &[b"market", &sym, &bump];
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault.to_account_info(),
                        to: ctx.accounts.liquidator_collateral.to_account_info(),
                        authority: market.to_account_info(),
                    },
                    &[seeds],
                ),
                reward,
            )?;
        }

        emit!(PositionLiquidated {
            market: market.key(),
            owner: pos.owner,
            liquidator: ctx.accounts.liquidator.key(),
            side: pos.side,
            price,
            equity: clamp_i64(s.equity),
            reward,
        });
        Ok(())
    }
}

// ----------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------

struct Settlement {
    notional_now: u128,
    pnl: i128,
    funding: i128,
    equity: i128,
}

fn settle(market: &Market, pos: &Position, price: u64) -> Result<Settlement> {
    let side = pos.side();
    let notional_now = math::notional_at(pos.units as u128, price).ok_or(PerpError::MathOverflow)?;
    let pnl = math::position_pnl(side, pos.units, pos.entry_notional, price).ok_or(PerpError::MathOverflow)?;
    let funding = math::funding_owed(pos.entry_notional, market.cum_for(side), pos.funding_snapshot);
    let equity = math::equity(pos.collateral, pnl, funding);
    Ok(Settlement { notional_now, pnl, funding, equity })
}

/// Price used for pool accounting. With no open positions the pool value
/// does not depend on price, so LPs can bootstrap before the first publish.
fn pool_price(market: &Market, index: &PriceIndex, now: i64) -> Result<u64> {
    if market.num_positions == 0 {
        Ok(index.price)
    } else {
        index.fresh_price(now, market.params.max_staleness_secs)
    }
}

fn clamp_i64(v: i128) -> i64 {
    v.clamp(i64::MIN as i128, i64::MAX as i128) as i64
}

// ----------------------------------------------------------------------
// Accounts
// ----------------------------------------------------------------------

#[derive(Accounts)]
#[instruction(symbol: String)]
pub struct InitializeMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        init,
        payer = admin,
        space = 8 + Market::INIT_SPACE,
        seeds = [b"market", symbol.as_bytes()],
        bump
    )]
    pub market: Box<Account<'info, Market>>,

    #[account(
        init,
        payer = admin,
        space = 8 + PriceIndex::INIT_SPACE,
        seeds = [b"index", market.key().as_ref()],
        bump
    )]
    pub price_index: Box<Account<'info, PriceIndex>>,

    pub collateral_mint: Box<Account<'info, Mint>>,

    #[account(
        init,
        payer = admin,
        seeds = [b"vault", market.key().as_ref()],
        bump,
        token::mint = collateral_mint,
        token::authority = market
    )]
    pub vault: Box<Account<'info, TokenAccount>>,

    #[account(
        init,
        payer = admin,
        seeds = [b"lp_mint", market.key().as_ref()],
        bump,
        mint::decimals = collateral_mint.decimals,
        mint::authority = market
    )]
    pub lp_mint: Box<Account<'info, Mint>>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin)]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
pub struct UpdateIndex<'info> {
    #[account(address = market.index_authority @ PerpError::UnauthorizedIndexAuthority)]
    pub index_authority: Signer<'info>,
    #[account(has_one = price_index)]
    pub market: Account<'info, Market>,
    #[account(mut)]
    pub price_index: Account<'info, PriceIndex>,
}

#[derive(Accounts)]
pub struct DepositLiquidity<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut, has_one = vault, has_one = lp_mint, has_one = price_index, has_one = collateral_mint)]
    pub market: Box<Account<'info, Market>>,
    pub price_index: Box<Account<'info, PriceIndex>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = collateral_mint, token::authority = user)]
    pub user_collateral: Box<Account<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = user,
        associated_token::mint = lp_mint,
        associated_token::authority = user
    )]
    pub user_lp: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct WithdrawLiquidity<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut, has_one = vault, has_one = lp_mint, has_one = price_index, has_one = collateral_mint)]
    pub market: Box<Account<'info, Market>>,
    pub price_index: Box<Account<'info, PriceIndex>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = collateral_mint, token::authority = user)]
    pub user_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = lp_mint, token::authority = user)]
    pub user_lp: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(side: u8)]
pub struct OpenPosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = vault, has_one = price_index, has_one = collateral_mint)]
    pub market: Box<Account<'info, Market>>,
    pub price_index: Box<Account<'info, PriceIndex>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = collateral_mint, token::authority = owner)]
    pub owner_collateral: Box<Account<'info, TokenAccount>>,
    #[account(
        init,
        payer = owner,
        space = 8 + Position::INIT_SPACE,
        seeds = [b"position", market.key().as_ref(), owner.key().as_ref(), side.to_le_bytes().as_ref()],
        bump
    )]
    pub position: Box<Account<'info, Position>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AddCollateral<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = vault, has_one = collateral_mint)]
    pub market: Account<'info, Market>,
    pub collateral_mint: Account<'info, Mint>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = collateral_mint, token::authority = owner)]
    pub owner_collateral: Account<'info, TokenAccount>,
    #[account(mut, has_one = owner, has_one = market)]
    pub position: Account<'info, Position>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = vault, has_one = price_index, has_one = collateral_mint)]
    pub market: Box<Account<'info, Market>>,
    pub price_index: Box<Account<'info, PriceIndex>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = collateral_mint, token::authority = owner)]
    pub owner_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = owner, has_one = market, close = owner)]
    pub position: Box<Account<'info, Position>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct CrankFunding<'info> {
    #[account(mut)]
    pub market: Account<'info, Market>,
}

#[derive(Accounts)]
pub struct Liquidate<'info> {
    pub liquidator: Signer<'info>,
    #[account(mut, has_one = vault, has_one = price_index, has_one = collateral_mint)]
    pub market: Box<Account<'info, Market>>,
    pub price_index: Box<Account<'info, PriceIndex>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = collateral_mint)]
    pub liquidator_collateral: Box<Account<'info, TokenAccount>>,
    /// CHECK: receives the position's rent; must be the position owner.
    #[account(mut, address = position.owner)]
    pub owner: UncheckedAccount<'info>,
    #[account(mut, has_one = market, close = owner)]
    pub position: Box<Account<'info, Position>>,
    pub token_program: Program<'info, Token>,
}
