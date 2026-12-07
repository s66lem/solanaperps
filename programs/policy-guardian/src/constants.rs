use anchor_lang::prelude::*;

/// PDA seed for per-market, per-tranche protection policies:
/// `["policy", owner, drift_sub_account_id_le, perp_market_index_le, tranche_id]`
pub const POLICY_SEED: &[u8] = b"policy";

/// PDA seed for the Drift subaccount delegate authority:
/// `["delegate", owner, drift_sub_account_id_le]`
pub const DELEGATE_SEED: &[u8] = b"delegate";

/// PDA seed for atomic 2-leg ratio-locked spread policies:
/// `["spread", owner, drift_sub_account_id_le, leg_a_market_le, leg_b_market_le]`
pub const SPREAD_SEED: &[u8] = b"spread";

/// Drift Protocol v2 Program ID (identical on Devnet and Mainnet)
pub const DRIFT_PROGRAM_ID: Pubkey = pubkey!("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");

/// PREDICT Spark pm-AMM Program ID (`EwanSpark/pmAMM`, live on Devnet)
pub const PM_AMM_PROGRAM_ID: Pubkey = pubkey!("EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV");

/// Basis points denominator (100.00%)
pub const BPS_DENOMINATOR: u64 = 10_000;

/// Maximum configurable slippage cap (25.00%)
pub const MAX_SLIPPAGE_BPS: u16 = 2_500;

/// Anchor discriminator for Drift `place_and_take_perp_order`
/// = sha256("global:place_and_take_perp_order")[0..8]
pub const DRIFT_PLACE_AND_TAKE_PERP_ORDER_DISC: [u8; 8] = [213, 51, 1, 187, 108, 220, 230, 224];

/// Anchor discriminator for Drift `cancel_orders` (Re-Entry Lockout)
/// = sha256("global:cancel_orders")[0..8]
pub const DRIFT_CANCEL_ORDERS_DISC: [u8; 8] = [238, 225, 95, 158, 227, 103, 8, 194];

/// Anchor discriminator for Drift `PerpMarket` account
/// = sha256("account:PerpMarket")[0..8]
pub const DRIFT_PERP_MARKET_DISC: [u8; 8] = [10, 223, 12, 44, 107, 245, 55, 247];

/// Anchor discriminator for PREDICT pm-AMM `Pool` account
/// = sha256("account:Pool")[0..8]
pub const PM_AMM_POOL_ACCOUNT_DISC: [u8; 8] = [241, 154, 109, 4, 17, 177, 109, 188];

/// Anchor discriminator for PREDICT pm-AMM `buy_outcome_tokens`
/// = sha256("global:buy_outcome_tokens")[0..8]
pub const PM_AMM_BUY_OUTCOME_DISC: [u8; 8] = [115, 202, 117, 135, 242, 211, 9, 175];

/// Anchor discriminator for PREDICT pm-AMM `swap`
/// = sha256("global:swap")[0..8]
pub const PM_AMM_SWAP_DISC: [u8; 8] = [248, 198, 158, 145, 225, 117, 135, 200];

/// Classic SPL Token Program ID
pub const SPL_TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

/// Fixed-point scale used by `EwanSpark/pmAMM` (10^12)
pub const PM_AMM_SCALE: u128 = 1_000_000_000_000;
pub const PM_AMM_SCALE_I128: i128 = 1_000_000_000_000;

/// 1 / sqrt(2 * pi) scaled by 10^12
pub const INV_SQRT_2PI: u128 = 398_942_280_401;

/// 1 / (2 * pi) scaled by 10^12 (for bivariate Gaussian Copula density)
pub const INV_2PI: u128 = 159_154_943_092;

/// Maximum |rho| in basis points for 2-pool Gaussian Copula triggers (|rho| <= 0.95)
pub const MAX_COPULA_CORR_BPS: i16 = 9_500;

/// Maximum |z| evaluated in Gaussian PDF/CDF before saturating to 0 or 1
pub const MAX_ABS_GAUSSIAN_INPUT: i128 = 8 * PM_AMM_SCALE_I128;

/// Maximum slot window after `armed_slot + min_arm_slots` during which an armed policy
/// remains valid for execution (~60s on Solana). Prevents stale-arm flash-loan bypasses.
pub const MAX_ARM_WINDOW_SLOTS: u64 = 150;
