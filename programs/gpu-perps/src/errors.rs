use anchor_lang::prelude::*;

#[error_code]
pub enum PerpError {
    #[msg("Invalid market parameters")]
    InvalidParams,
    #[msg("Symbol too long")]
    SymbolTooLong,
    #[msg("Market is paused")]
    Paused,
    #[msg("Only the index authority can publish prices")]
    UnauthorizedIndexAuthority,
    #[msg("Price must be positive")]
    InvalidPrice,
    #[msg("Index moved more than the allowed step")]
    IndexStepTooLarge,
    #[msg("No price published yet")]
    NoPrice,
    #[msg("Price index is stale")]
    StalePrice,
    #[msg("Not enough index sources to open new risk")]
    NotEnoughSources,
    #[msg("Index sources disagree too much to open new risk")]
    DispersionTooHigh,
    #[msg("Invalid side (0 = long, 1 = short)")]
    InvalidSide,
    #[msg("Leverage out of range")]
    InvalidLeverage,
    #[msg("Collateral below minimum")]
    CollateralTooSmall,
    #[msg("Open interest cap reached for this side")]
    OpenInterestCap,
    #[msg("Position is healthy and cannot be liquidated")]
    PositionHealthy,
    #[msg("Position would be liquidatable; close it or add collateral")]
    PositionUnhealthy,
    #[msg("Amount must be positive")]
    ZeroAmount,
    #[msg("Withdrawal would leave the pool unable to back open interest")]
    InsufficientPoolLiquidity,
    #[msg("Math overflow")]
    MathOverflow,
}
