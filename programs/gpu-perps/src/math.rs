//! Pure math for the perp engine. No Solana types here, so everything is unit-testable on the host.
//!
//! Units:
//! - USDC amounts: 6 decimals (u64 / i128)
//! - Prices: USD per GPU-hour, 6 decimals
//! - Units (position size): GPU-hours, 6 decimals
//! - Funding indices: dimensionless rate scaled by FUNDING_SCALE

pub const PRICE_SCALE: u128 = 1_000_000;
pub const BPS: u128 = 10_000;
pub const FUNDING_SCALE: i128 = 1_000_000_000_000; // 1e12
pub const SKEW_SCALE: i128 = 1_000_000; // skew in [-1e6, 1e6]
pub const SECONDS_PER_HOUR: i128 = 3_600;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Long,
    Short,
}

/// GPU-hours bought/sold for a given USD notional at a price.
pub fn units_for_notional(notional: u64, price: u64) -> Option<u64> {
    if price == 0 {
        return None;
    }
    let u = (notional as u128).checked_mul(PRICE_SCALE)?.checked_div(price as u128)?;
    u64::try_from(u).ok()
}

/// Current USD value of `units` GPU-hours at `price`.
pub fn notional_at(units: u128, price: u64) -> Option<u128> {
    units.checked_mul(price as u128)?.checked_div(PRICE_SCALE)
}

/// Unrealized PnL of a position (positive = trader profit).
pub fn position_pnl(side: Side, units: u64, entry_notional: u64, price: u64) -> Option<i128> {
    let now = notional_at(units as u128, price)? as i128;
    let entry = entry_notional as i128;
    Some(match side {
        Side::Long => now - entry,
        Side::Short => entry - now,
    })
}

/// Fee on a notional amount in basis points.
pub fn fee(notional: u128, fee_bps: u16) -> Option<u128> {
    notional.checked_mul(fee_bps as u128)?.checked_div(BPS)
}

/// Long/short imbalance in [-SKEW_SCALE, SKEW_SCALE]. Zero when both sides are empty.
pub fn skew(long_notional: u128, short_notional: u128) -> i128 {
    let total = long_notional.saturating_add(short_notional);
    if total == 0 {
        return 0;
    }
    let diff = long_notional as i128 - short_notional as i128;
    diff.saturating_mul(SKEW_SCALE) / total as i128
}

/// Funding rate per second, scaled by FUNDING_SCALE.
/// Positive => longs pay, shorts receive.
/// rate_per_hour = k_bps/1e4 * skew
pub fn funding_rate_per_sec(funding_k_bps_per_hour: u16, skew_e6: i128) -> i128 {
    // k/1e4 * skew/1e6 / 3600 * 1e12 = k * skew * 1e2 / 3600
    (funding_k_bps_per_hour as i128) * skew_e6 * 100 / SECONDS_PER_HOUR
}

/// Funding owed by a position since its snapshot (positive = position pays).
/// `cum_now` / `snapshot` are the cumulative index of the position's own side.
pub fn funding_owed(entry_notional: u64, cum_now: i128, snapshot: i128) -> i128 {
    (entry_notional as i128).saturating_mul(cum_now - snapshot) / FUNDING_SCALE
}

/// Equity = collateral + pnl - funding owed.
pub fn equity(collateral: u64, pnl: i128, funding: i128) -> i128 {
    collateral as i128 + pnl - funding
}

/// Maintenance requirement on the current notional.
pub fn maintenance_requirement(units: u64, price: u64, mm_bps: u16) -> Option<i128> {
    let n = notional_at(units as u128, price)?;
    Some(fee(n, mm_bps)? as i128)
}

/// Price at which a position hits the maintenance requirement (ignores funding and fees).
/// Useful for the UI and the keeper's pre-filter.
pub fn liquidation_price(
    side: Side,
    units: u64,
    entry_notional: u64,
    collateral: u64,
    mm_bps: u16,
) -> Option<u64> {
    if units == 0 {
        return None;
    }
    let u = units as i128;
    let e = entry_notional as i128;
    let c = collateral as i128;
    let m = mm_bps as i128;
    let ps = PRICE_SCALE as i128;
    let b = BPS as i128;
    // Long:  c + u*p/ps - e = u*p/ps * m/b  => p = (e - c) * ps * b / (u * (b - m))
    // Short: c + e - u*p/ps = u*p/ps * m/b  => p = (c + e) * ps * b / (u * (b + m))
    let p = match side {
        Side::Long => {
            let num = (e - c).checked_mul(ps)?.checked_mul(b)?;
            if num <= 0 {
                return Some(0);
            }
            num / (u * (b - m))
        }
        Side::Short => (c + e).checked_mul(ps)?.checked_mul(b)? / (u * (b + m)),
    };
    u64::try_from(p.max(0)).ok()
}

/// Aggregate trader PnL across all open positions, computed from side totals.
pub fn aggregate_trader_pnl(
    long_units: u128,
    long_notional: u128,
    short_units: u128,
    short_notional: u128,
    price: u64,
) -> Option<i128> {
    let long_now = notional_at(long_units, price)? as i128;
    let short_now = notional_at(short_units, price)? as i128;
    Some((long_now - long_notional as i128) + (short_notional as i128 - short_now))
}

/// Aggregate funding owed by one side: sum(n_i * (cum - snap_i)) = cum*N - sum(n_i*snap_i).
pub fn aggregate_side_funding(side_notional: u128, cum: i128, weighted_snapshots: i128) -> i128 {
    ((side_notional as i128).saturating_mul(cum) - weighted_snapshots) / FUNDING_SCALE
}

/// LP shares to mint for a deposit.
pub fn shares_for_deposit(amount: u64, pool_value: u128, supply: u64) -> Option<u64> {
    if supply == 0 || pool_value == 0 {
        return Some(amount);
    }
    let s = (amount as u128).checked_mul(supply as u128)?.checked_div(pool_value)?;
    u64::try_from(s).ok()
}

/// USDC returned for burning LP shares.
pub fn amount_for_shares(shares: u64, pool_value: u128, supply: u64) -> Option<u64> {
    if supply == 0 {
        return None;
    }
    let a = (shares as u128).checked_mul(pool_value)?.checked_div(supply as u128)?;
    u64::try_from(a).ok()
}

/// Relative change between two prices in bps.
pub fn change_bps(old: u64, new: u64) -> u128 {
    if old == 0 {
        return 0;
    }
    let diff = (old as i128 - new as i128).unsigned_abs();
    diff * BPS / old as u128
}

#[cfg(test)]
mod tests {
    use super::*;

    const USD: u64 = 1_000_000;

    #[test]
    fn units_and_notional_roundtrip() {
        // $1,000 at $2.00/GPU-hour => 500 GPU-hours
        let u = units_for_notional(1_000 * USD, 2 * USD).unwrap();
        assert_eq!(u, 500 * USD);
        assert_eq!(notional_at(u as u128, 2 * USD).unwrap(), (1_000 * USD) as u128);
    }

    #[test]
    fn long_and_short_pnl() {
        let units = 500 * USD; // 500 GPU-hours
        let entry = 1_000 * USD;
        // price +10% -> long +$100, short -$100
        assert_eq!(position_pnl(Side::Long, units, entry, 2_200_000).unwrap(), 100 * USD as i128);
        assert_eq!(position_pnl(Side::Short, units, entry, 2_200_000).unwrap(), -(100 * USD as i128));
        // price -10%
        assert_eq!(position_pnl(Side::Long, units, entry, 1_800_000).unwrap(), -(100 * USD as i128));
        assert_eq!(position_pnl(Side::Short, units, entry, 1_800_000).unwrap(), 100 * USD as i128);
    }

    #[test]
    fn skew_bounds() {
        assert_eq!(skew(0, 0), 0);
        assert_eq!(skew(100, 0), SKEW_SCALE);
        assert_eq!(skew(0, 100), -SKEW_SCALE);
        assert_eq!(skew(75, 25), SKEW_SCALE / 2);
    }

    #[test]
    fn funding_full_skew_one_hour_is_k_bps() {
        let rate = funding_rate_per_sec(1, SKEW_SCALE);
        let cum = rate * 3_600;
        // 1 bps = 1e-4 => 1e8 at 1e12 scale (allow rounding)
        assert!((cum - 100_000_000).abs() < 3_600);
        // $10,000 position pays ~ $1 per hour at 1 bps/h
        let owed = funding_owed(10_000 * USD, cum, 0);
        assert!((owed - USD as i128).abs() < 100);
    }

    #[test]
    fn liquidation_price_matches_doc_example() {
        // 5x long: $1,000 notional, $200 collateral at $2.00, mm 6%
        let units = 500 * USD;
        let p = liquidation_price(Side::Long, units, 1_000 * USD, 200 * USD, 600).unwrap();
        // expected ~ 2.00 * 0.8 / 0.94 = 1.7021
        assert!((p as i64 - 1_702_127).abs() < 5, "p={p}");
        // at that price equity ~= maintenance
        let pnl = position_pnl(Side::Long, units, 1_000 * USD, p).unwrap();
        let eq = equity(200 * USD, pnl, 0);
        let mm = maintenance_requirement(units, p, 600).unwrap();
        assert!((eq - mm).abs() < 1_000);
    }

    #[test]
    fn short_liquidation_price() {
        let units = 500 * USD;
        let p = liquidation_price(Side::Short, units, 1_000 * USD, 200 * USD, 600).unwrap();
        // 1.2/1.06*2 = 2.2641
        assert!((p as i64 - 2_264_150).abs() < 5, "p={p}");
    }

    #[test]
    fn aggregate_pnl_equals_sum_of_positions() {
        let p = 2_300_000;
        let a = (500 * USD, 1_000 * USD); // long @2.00
        let b = (200 * USD, 500 * USD); // long @2.50
        let c = (400 * USD, 880 * USD); // short @2.20
        let sum = position_pnl(Side::Long, a.0, a.1, p).unwrap()
            + position_pnl(Side::Long, b.0, b.1, p).unwrap()
            + position_pnl(Side::Short, c.0, c.1, p).unwrap();
        let agg = aggregate_trader_pnl(
            (a.0 + b.0) as u128,
            (a.1 + b.1) as u128,
            c.0 as u128,
            c.1 as u128,
            p,
        )
        .unwrap();
        assert_eq!(sum, agg);
    }

    #[test]
    fn aggregate_funding_equals_sum() {
        let cum = 5 * FUNDING_SCALE / 1_000;
        let n1 = 1_000 * USD;
        let s1 = FUNDING_SCALE / 1_000;
        let n2 = 3_000 * USD;
        let s2 = 2 * FUNDING_SCALE / 1_000;
        let sum = funding_owed(n1, cum, s1) + funding_owed(n2, cum, s2);
        let weighted = n1 as i128 * s1 + n2 as i128 * s2;
        let agg = aggregate_side_funding((n1 + n2) as u128, cum, weighted);
        assert!((sum - agg).abs() <= 2);
    }

    #[test]
    fn lp_shares() {
        assert_eq!(shares_for_deposit(100 * USD, 0, 0).unwrap(), 100 * USD);
        // pool grew 10%: 1100 value, 1000 shares -> 110 deposit = 100 shares
        assert_eq!(shares_for_deposit(110 * USD, 1_100 * USD as u128, 1_000 * USD).unwrap(), 100 * USD);
        assert_eq!(amount_for_shares(100 * USD, 1_100 * USD as u128, 1_000 * USD).unwrap(), 110 * USD);
    }

    #[test]
    fn change_in_bps() {
        assert_eq!(change_bps(2_000_000, 2_100_000), 500);
        assert_eq!(change_bps(2_000_000, 1_900_000), 500);
        assert_eq!(change_bps(0, 5), 0);
    }
}
