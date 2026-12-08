import { BN } from "@coral-xyz/anchor";

// Default market parameters. See DESIGN.md §4 for the reasoning.
// Field names follow the IDL's camelCase conversion of MarketParams.
export const DEFAULT_PARAMS = {
  maxLeverageX100: 500, // 5x
  maintenanceMarginBps: 600, // 6%
  openFeeBps: 8,
  closeFeeBps: 8,
  liquidationFeeBps: 100, // 1% of notional to the liquidator
  fundingKBpsPerHour: 1, // 1 bps/hour at full skew
  maxOiPerSideBps: 5_000, // 50% of pool value per side
  maxStalenessSecs: 1_800, // 30 min
  minSources: 2,
  maxDispersionBps: 1_500, // 15%
  maxIndexStepBps: 500, // on-chain hard cap per update (service clamps tighter)
  minCollateral: new BN(5_000_000), // $5
};

export type MarketParamsArg = typeof DEFAULT_PARAMS;
