use anchor_lang::prelude::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum TriggerDirection {
    /// Fire when pm-AMM implied YES probability >= trigger_prob_bps
    AboveOrEqual,
    /// Fire when pm-AMM implied YES probability <= trigger_prob_bps
    BelowOrEqual,
}

#[account]
#[derive(InitSpace)]
pub struct ProtectionPolicy {
    /// Trader wallet that owns the Drift subaccount and this policy
    pub owner: Pubkey,
    /// Authorized off-chain keeper allowed to trigger protection (owner may also trigger)
    pub keeper: Pubkey,
    /// Bound Drift User subaccount PDA
    pub drift_user: Pubkey,
    /// Drift subaccount index
    pub drift_sub_account_id: u16,
    /// Drift perpetual market index (e.g. 0 = SOL-PERP)
    pub perp_market_index: u16,
    /// Staged tranche index (0, 1, 2, ...) enabling multi-tranche Leaf Drop policies per market
    pub tranche_id: u8,
    /// Bound PREDICT pm-AMM Pool PDA
    pub pm_amm_pool: Pubkey,
    /// Trigger direction on the pm-AMM YES probability
    pub trigger_direction: TriggerDirection,
    /// Probability threshold in basis points (1..=9999)
    pub trigger_prob_bps: u16,
    /// Minimum pool collateral (raw 6-dec USDG, strictly > 0) required to prevent thin-pool manipulation
    pub min_pool_collateral: u64,
    /// Minimum Gaussian pool depth V(P) = L_eff * phi(z) (raw 6-dec USDG, strictly > 0)
    pub min_executable_depth_usdg: u64,
    /// Optional dynamic pool clock: require L_eff / L_0 <= max_liq_ratio_bps (0 or 10000 = disabled)
    pub max_liq_ratio_bps: u16,
    /// Hard cap on base asset reduction (Drift BASE_PRECISION = 1e9)
    pub max_reduce_base: u64,
    /// Minimum fill ratio required to consume single-fire policy (e.g. 5000 = 50%, prevents dust-fill burn)
    pub min_fill_bps: u16,
    /// Max allowed slippage in basis points relative to on-chain Drift PerpMarket oracle price
    pub max_slippage_bps: u16,
    /// Optional hard floor fill price (Drift PRICE_PRECISION = 1e6) when reducing a Long (0 = disabled)
    pub min_exec_price: u64,
    /// Optional hard ceiling fill price (Drift PRICE_PRECISION = 1e6) when reducing a Short (0 = disabled)
    pub max_exec_price: u64,
    /// Minimum slot delay between `arm_protection` and `execute_protection` (prevents single-tx manipulation)
    pub min_arm_slots: u64,
    /// Slot when `arm_protection` observed valid crossing (0 = not yet armed)
    pub armed_slot: u64,
    /// Unix timestamp after which policy cannot fire (0 = no expiry)
    pub expiry_ts: i64,
    /// Single-fire armed flag; set to false atomically on execution
    pub active: bool,
    /// Permanently set to true on execution so double-trigger is impossible
    pub executed: bool,
    /// Execution timestamp (0 until executed)
    pub executed_at: i64,
    /// Verified base asset reduction filled during execution
    pub executed_base_delta: u64,
    /// Verified pm-AMM implied probability (bps) observed on-chain at execution
    pub executed_prob_bps: u16,
    /// PDA bump for this ProtectionPolicy account
    pub bump: u8,
    /// PDA bump for the per-subaccount DelegateAuthority PDA
    pub delegate_bump: u8,
    /// Optional SOL lamport bounty escrowed in the Policy PDA, paid atomically to whoever
    /// executes the valid cut (enables zero-SPOF permissionless cranking when `keeper == Pubkey::default()`).
    pub crank_bounty_lamports: u64,
    /// Re-Entry Lockout: when true, atomically cancels resting Drift perp orders in the rebuilding
    /// direction via CPI before executing the reduce-only IOC cut so resting bids cannot refill.
    pub cancel_resting_orders: bool,
    /// Optional secondary PREDICT pm-AMM pool for 2-Pool Gaussian Copula joint triggers
    /// (`Pubkey::default()` = single-pool mode; non-default = evaluate joint Phi_2(z1, z2; rho)).
    pub secondary_pm_amm_pool: Pubkey,
    /// Gaussian Copula correlation rho in basis points (-9500..=+9500) between primary and secondary pools
    pub copula_corr_bps: i16,
    /// Independent Gaussian quote depth floor V_2(P_2) (raw 6-dec USDG) required on secondary pool
    pub secondary_min_depth_usdg: u64,
}

#[event]
pub struct PolicyRegistered {
    pub policy: Pubkey,
    pub owner: Pubkey,
    pub keeper: Pubkey,
    pub drift_user: Pubkey,
    pub drift_sub_account_id: u16,
    pub perp_market_index: u16,
    pub tranche_id: u8,
    pub pm_amm_pool: Pubkey,
    pub trigger_direction: TriggerDirection,
    pub trigger_prob_bps: u16,
    pub min_pool_collateral: u64,
    pub min_executable_depth_usdg: u64,
    pub max_liq_ratio_bps: u16,
    pub max_reduce_base: u64,
    pub max_slippage_bps: u16,
    pub min_arm_slots: u64,
    pub expiry_ts: i64,
}

#[event]
pub struct PolicyArmed {
    pub policy: Pubkey,
    pub keeper: Pubkey,
    pub armed_slot: u64,
    pub observed_prob_bps: u16,
    pub observed_depth_usdg: u64,
}

#[event]
pub struct PolicyExecuted {
    pub policy: Pubkey,
    pub owner: Pubkey,
    pub keeper: Pubkey,
    pub drift_user: Pubkey,
    pub perp_market_index: u16,
    pub tranche_id: u8,
    pub pm_amm_pool: Pubkey,
    pub observed_prob_bps: u16,
    pub observed_pool_collateral: u64,
    pub observed_depth_usdg: u64,
    pub onchain_oracle_price: u64,
    pub before_base_amount: i64,
    pub after_base_amount: i64,
    pub reduced_base_amount: u64,
    pub limit_price: u64,
    pub executed_at: i64,
}

#[event]
pub struct PolicyRevoked {
    pub policy: Pubkey,
    pub owner: Pubkey,
    pub drift_sub_account_id: u16,
    pub perp_market_index: u16,
    pub tranche_id: u8,
    pub was_executed: bool,
    pub revoked_at: i64,
}

/// Additive V3 PDA: Atomic 2-Leg Ratio-Locked Spread Exit Policy.
/// Cuts BOTH `leg_a_market_index` and `leg_b_market_index` inside one Solana transaction
/// and atomically reverts BOTH fills if partial fills breach `max_delta_drift_usdc`.
#[account]
#[derive(InitSpace)]
pub struct SpreadPolicy {
    pub owner: Pubkey,
    /// Designated keeper or `Pubkey::default()` for permissionless cranking
    pub keeper: Pubkey,
    pub drift_user: Pubkey,
    pub drift_sub_account_id: u16,
    pub leg_a_market_index: u16,
    pub leg_b_market_index: u16,
    pub pm_amm_pool: Pubkey,
    pub trigger_direction: TriggerDirection,
    pub trigger_prob_bps: u16,
    pub min_pool_collateral: u64,
    pub min_executable_depth_usdg: u64,
    pub leg_a_max_reduce_base: u64,
    pub leg_b_max_reduce_base: u64,
    pub max_slippage_bps: u16,
    /// Max allowed residual USD imbalance `|leg_a_cut_usd - leg_b_cut_usd|` (6-dec USDC precision)
    pub max_delta_drift_usdc: u64,
    pub active: bool,
    pub executed: bool,
    pub executed_at: i64,
    pub leg_a_reduced_base: u64,
    pub leg_b_reduced_base: u64,
    pub bump: u8,
    pub delegate_bump: u8,
}

#[event]
pub struct SpreadExecuted {
    pub spread_policy: Pubkey,
    pub owner: Pubkey,
    pub keeper: Pubkey,
    pub leg_a_market_index: u16,
    pub leg_b_market_index: u16,
    pub leg_a_reduced_base: u64,
    pub leg_b_reduced_base: u64,
    pub residual_delta_usdc: u64,
    pub observed_prob_bps: u16,
    pub executed_at: i64,
}

#[event]
pub struct PmAmmHedgeExecuted {
    pub policy: Pubkey,
    pub owner: Pubkey,
    pub keeper: Pubkey,
    pub pm_amm_pool: Pubkey,
    pub collateral_spent: u64,
    pub acquired_yes_tokens: u64,
    pub observed_prob_bps: u16,
    pub bounty_paid_lamports: u64,
    pub executed_at: i64,
}
