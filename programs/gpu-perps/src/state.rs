use anchor_lang::prelude::*;

use crate::errors::PerpError;
use crate::math::{self, Side};

pub const MAX_SYMBOL_LEN: usize = 16;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, InitSpace)]
pub struct MarketParams {
    /// Max leverage x100 (500 = 5x)
    pub max_leverage_x100: u32,
    pub maintenance_margin_bps: u16,
    pub open_fee_bps: u16,
    pub close_fee_bps: u16,
    /// Paid to the liquidator, capped by remaining equity
    pub liquidation_fee_bps: u16,
    /// Funding at full skew, per hour
    pub funding_k_bps_per_hour: u16,
    /// Max open notional per side as share of pool value
    pub max_oi_per_side_bps: u16,
    pub max_staleness_secs: u32,
    pub min_sources: u8,
    pub max_dispersion_bps: u16,
    /// Hard on-chain cap on a single index move
    pub max_index_step_bps: u16,
    /// Minimum collateral per position (USDC, 6 decimals)
    pub min_collateral: u64,
}

impl MarketParams {
    pub fn validate(&self) -> Result<()> {
        require!(self.max_leverage_x100 >= 100 && self.max_leverage_x100 <= 2_000, PerpError::InvalidParams);
        require!(self.maintenance_margin_bps > 0 && self.maintenance_margin_bps < 5_000, PerpError::InvalidParams);
        // initial margin (1/max_lev) must exceed maintenance
        let initial_bps = 1_000_000u64 / self.max_leverage_x100 as u64; // 10_000 * 100 / lev_x100
        require!(initial_bps > self.maintenance_margin_bps as u64, PerpError::InvalidParams);
        require!(self.open_fee_bps <= 100 && self.close_fee_bps <= 100, PerpError::InvalidParams);
        require!(self.liquidation_fee_bps <= 500, PerpError::InvalidParams);
        require!(self.funding_k_bps_per_hour <= 100, PerpError::InvalidParams);
        require!(self.max_oi_per_side_bps > 0 && self.max_oi_per_side_bps <= 10_000, PerpError::InvalidParams);
        require!(self.max_staleness_secs >= 60, PerpError::InvalidParams);
        require!(self.min_sources >= 1, PerpError::InvalidParams);
        require!(self.max_index_step_bps > 0 && self.max_index_step_bps <= 5_000, PerpError::InvalidParams);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub admin: Pubkey,
    pub index_authority: Pubkey,
    pub collateral_mint: Pubkey,
    pub vault: Pubkey,
    pub lp_mint: Pubkey,
    pub price_index: Pubkey,
    pub symbol: [u8; MAX_SYMBOL_LEN],
    pub symbol_len: u8,
    pub bump: u8,
    pub vault_bump: u8,
    pub lp_mint_bump: u8,
    pub index_bump: u8,
    pub paused: bool,
    pub params: MarketParams,

    // ---- open interest (sums over all open positions) ----
    pub long_units: u128,
    pub long_notional: u128,
    pub short_units: u128,
    pub short_notional: u128,
    /// sum(entry_notional_i * funding_snapshot_i) per side
    pub long_funding_weighted: i128,
    pub short_funding_weighted: i128,

    // ---- funding ----
    pub cum_funding_long: i128,
    pub cum_funding_short: i128,
    pub last_funding_ts: i64,

    /// Trader collateral currently held in the vault
    pub total_collateral: u64,
    pub num_positions: u32,
}

impl Market {
    pub fn symbol_bytes(&self) -> &[u8] {
        &self.symbol[..self.symbol_len as usize]
    }

    /// Accrue funding from last_funding_ts to `now` using the current skew.
    pub fn accrue_funding(&mut self, now: i64) {
        if self.last_funding_ts == 0 {
            self.last_funding_ts = now;
            return;
        }
        let dt = now - self.last_funding_ts;
        if dt <= 0 {
            return;
        }
        let skew = math::skew(self.long_notional, self.short_notional);
        let rate = math::funding_rate_per_sec(self.params.funding_k_bps_per_hour, skew);
        let delta = rate.saturating_mul(dt as i128);
        // longs pay +delta; shorts pay -delta (i.e. receive when delta > 0)
        self.cum_funding_long = self.cum_funding_long.saturating_add(delta);
        self.cum_funding_short = self.cum_funding_short.saturating_sub(delta);
        self.last_funding_ts = now;
    }

    pub fn cum_for(&self, side: Side) -> i128 {
        match side {
            Side::Long => self.cum_funding_long,
            Side::Short => self.cum_funding_short,
        }
    }

    pub fn side_notional(&self, side: Side) -> u128 {
        match side {
            Side::Long => self.long_notional,
            Side::Short => self.short_notional,
        }
    }

    pub fn add_open_interest(&mut self, side: Side, units: u64, notional: u64, snapshot: i128) -> Result<()> {
        let weighted = (notional as i128).checked_mul(snapshot).ok_or(PerpError::MathOverflow)?;
        match side {
            Side::Long => {
                self.long_units = self.long_units.checked_add(units as u128).ok_or(PerpError::MathOverflow)?;
                self.long_notional = self.long_notional.checked_add(notional as u128).ok_or(PerpError::MathOverflow)?;
                self.long_funding_weighted = self.long_funding_weighted.checked_add(weighted).ok_or(PerpError::MathOverflow)?;
            }
            Side::Short => {
                self.short_units = self.short_units.checked_add(units as u128).ok_or(PerpError::MathOverflow)?;
                self.short_notional = self.short_notional.checked_add(notional as u128).ok_or(PerpError::MathOverflow)?;
                self.short_funding_weighted = self.short_funding_weighted.checked_add(weighted).ok_or(PerpError::MathOverflow)?;
            }
        }
        self.num_positions = self.num_positions.saturating_add(1);
        Ok(())
    }

    pub fn remove_open_interest(&mut self, side: Side, units: u64, notional: u64, snapshot: i128) -> Result<()> {
        let weighted = (notional as i128).checked_mul(snapshot).ok_or(PerpError::MathOverflow)?;
        match side {
            Side::Long => {
                self.long_units = self.long_units.checked_sub(units as u128).ok_or(PerpError::MathOverflow)?;
                self.long_notional = self.long_notional.checked_sub(notional as u128).ok_or(PerpError::MathOverflow)?;
                self.long_funding_weighted = self.long_funding_weighted.checked_sub(weighted).ok_or(PerpError::MathOverflow)?;
            }
            Side::Short => {
                self.short_units = self.short_units.checked_sub(units as u128).ok_or(PerpError::MathOverflow)?;
                self.short_notional = self.short_notional.checked_sub(notional as u128).ok_or(PerpError::MathOverflow)?;
                self.short_funding_weighted = self.short_funding_weighted.checked_sub(weighted).ok_or(PerpError::MathOverflow)?;
            }
        }
        self.num_positions = self.num_positions.saturating_sub(1);
        Ok(())
    }

    /// Pool value = vault - trader collateral - trader unrealized PnL + funding owed by traders.
    /// Clamped at zero.
    pub fn pool_value(&self, vault_balance: u64, price: u64) -> Result<u128> {
        let pnl = math::aggregate_trader_pnl(
            self.long_units,
            self.long_notional,
            self.short_units,
            self.short_notional,
            price,
        )
        .ok_or(PerpError::MathOverflow)?;
        let funding_long = math::aggregate_side_funding(self.long_notional, self.cum_funding_long, self.long_funding_weighted);
        let funding_short = math::aggregate_side_funding(self.short_notional, self.cum_funding_short, self.short_funding_weighted);
        let v = vault_balance as i128 - self.total_collateral as i128 - pnl + funding_long + funding_short;
        Ok(v.max(0) as u128)
    }
}

#[account]
#[derive(InitSpace)]
pub struct PriceIndex {
    pub market: Pubkey,
    /// USD per GPU-hour, 6 decimals
    pub price: u64,
    pub dispersion_bps: u16,
    pub num_sources: u8,
    pub publish_ts: i64,
    pub update_count: u64,
}

impl PriceIndex {
    /// Fresh price or error. Used by every price-dependent instruction.
    pub fn fresh_price(&self, now: i64, max_staleness_secs: u32) -> Result<u64> {
        require!(self.price > 0, PerpError::NoPrice);
        require!(now - self.publish_ts <= max_staleness_secs as i64, PerpError::StalePrice);
        Ok(self.price)
    }

    /// Extra checks for opening new risk.
    pub fn check_quality(&self, params: &MarketParams) -> Result<()> {
        require!(self.num_sources >= params.min_sources, PerpError::NotEnoughSources);
        require!(self.dispersion_bps <= params.max_dispersion_bps, PerpError::DispersionTooHigh);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,
    pub market: Pubkey,
    /// 0 = long, 1 = short
    pub side: u8,
    /// GPU-hours, 6 decimals
    pub units: u64,
    pub entry_notional: u64,
    pub entry_price: u64,
    pub collateral: u64,
    pub funding_snapshot: i128,
    pub opened_at: i64,
    pub bump: u8,
}

impl Position {
    pub fn side(&self) -> Side {
        if self.side == 0 {
            Side::Long
        } else {
            Side::Short
        }
    }
}

pub fn side_from_u8(v: u8) -> Result<Side> {
    match v {
        0 => Ok(Side::Long),
        1 => Ok(Side::Short),
        _ => err!(PerpError::InvalidSide),
    }
}

#[event]
pub struct IndexUpdated {
    pub market: Pubkey,
    pub price: u64,
    pub dispersion_bps: u16,
    pub num_sources: u8,
    pub ts: i64,
}

#[event]
pub struct PositionOpened {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub side: u8,
    pub units: u64,
    pub notional: u64,
    pub collateral: u64,
    pub price: u64,
    pub fee: u64,
}

#[event]
pub struct PositionClosed {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub side: u8,
    pub price: u64,
    pub pnl: i64,
    pub funding: i64,
    pub fee: u64,
    pub payout: u64,
}

#[event]
pub struct PositionLiquidated {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub liquidator: Pubkey,
    pub side: u8,
    pub price: u64,
    pub equity: i64,
    pub reward: u64,
}

#[event]
pub struct LiquidityChanged {
    pub market: Pubkey,
    pub user: Pubkey,
    pub deposit: bool,
    pub amount: u64,
    pub shares: u64,
    pub pool_value: u64,
}
