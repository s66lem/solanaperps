use anchor_lang::prelude::*;

#[error_code]
pub enum PolicyGuardianError {
    #[msg("Trigger probability must be strictly between 1 and 9999 bps")]
    InvalidTriggerProbability,

    #[msg("Max reduce base asset amount must be greater than zero")]
    InvalidMaxReduceBase,

    #[msg("Depth and collateral gates must be non-zero (depth-gated invariant)")]
    InvalidDepthGate,

    #[msg("Max slippage bps exceeds safety limit (2500 bps)")]
    SlippageTooHigh,

    #[msg("Min fill bps must be between 1 and 10000")]
    InvalidMinFillBps,

    #[msg("Invalid execution price bounds (min_exec_price > max_exec_price)")]
    InvalidPriceBounds,

    #[msg("Policy is not active or has already been executed")]
    PolicyInactive,

    #[msg("Policy has already been consumed (replay rejected)")]
    PolicyAlreadyExecuted,

    #[msg("Policy has expired")]
    PolicyExpired,

    #[msg("Two-phase arming delay not satisfied (prevents same-slot flash-loan manipulation)")]
    ArmDelayNotSatisfied,

    #[msg("Caller is not authorized (must be policy keeper or owner)")]
    UnauthorizedCaller,

    #[msg("Drift program ID mismatch")]
    InvalidDriftProgram,

    #[msg("Drift user account does not match policy binding")]
    InvalidDriftUser,

    #[msg("Drift user account data is malformed or wrong owner")]
    InvalidDriftUserAccountData,

    #[msg("Drift PerpMarket account is invalid, mismatched, or has non-positive oracle price")]
    InvalidDriftPerpMarket,

    #[msg("Drift user authority does not match policy owner")]
    DriftUserAuthorityMismatch,

    #[msg("Drift user delegate is not set to this Policy Guardian delegate PDA")]
    DelegateNotConfigured,

    #[msg("No open perp position found for configured market index")]
    NoOpenPerpPosition,

    #[msg("Limit price violates on-chain oracle slippage cap or hard price bounds")]
    SlippageExceeded,

    #[msg("Post-CPI check failed: net perp exposure did not strictly decrease")]
    ExposureDidNotDecrease,

    #[msg("Post-CPI check failed: fill fell below policy min_fill_bps (dust-fill rejected)")]
    InsufficientFillRatio,

    #[msg("Post-CPI check failed: position flipped sign (non-reduce-only violation)")]
    PositionFlippedDirection,

    #[msg("Post-CPI check failed: actual reduction exceeded policy max_reduce_base")]
    ActualReductionExceededCap,

    #[msg("PREDICT pm-AMM pool account does not match policy binding, owner, or discriminator")]
    InvalidPmAmmPool,

    #[msg("PREDICT pm-AMM pool has passed maturity_time")]
    PmAmmPoolExpired,

    #[msg("PREDICT pm-AMM reserve token account mismatch or malformed")]
    InvalidPmAmmReserve,

    #[msg("PREDICT pm-AMM pool effective liquidity is zero (expired or empty)")]
    PmAmmZeroLiquidity,

    #[msg("PREDICT pm-AMM pool collateral is below policy min_pool_collateral")]
    InsufficientPoolCollateral,

    #[msg("PREDICT pm-AMM Gaussian quote depth V(P) is below policy min_executable_depth_usdg")]
    InsufficientExecutableDepth,

    #[msg("PREDICT pm-AMM dynamic liquidity ratio L_eff/L0 has not reached tranche clock")]
    LiquidityDecayClockNotReached,

    #[msg("PREDICT pm-AMM implied probability has not crossed the configured trigger threshold")]
    TriggerThresholdNotMet,

    #[msg("Arithmetic overflow")]
    MathOverflow,

    #[msg("Two-phase arm window expired (re-arm required to prevent stale-arm flash-loan bypass)")]
    ArmWindowExpired,

    #[msg("Gaussian Copula correlation must be within [-9500, +9500] bps")]
    InvalidCopulaCorrelation,

    #[msg("Missing secondary PREDICT pm-AMM pool/reserve accounts for 2-pool Gaussian Copula")]
    MissingSecondaryPoolAccounts,

    #[msg("2-Leg spread exit aborted atomically: post-fill residual USD delta exceeded max_delta_drift_usdc")]
    SpreadDeltaBreached,

    #[msg("Invalid spread legs: leg_a and leg_b markets must be distinct with non-zero caps")]
    InvalidSpreadLegs,
}
