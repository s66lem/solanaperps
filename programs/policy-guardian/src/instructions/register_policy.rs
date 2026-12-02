use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::constants::{
    BPS_DENOMINATOR, DELEGATE_SEED, DRIFT_PROGRAM_ID, MAX_COPULA_CORR_BPS, MAX_SLIPPAGE_BPS,
    PM_AMM_POOL_ACCOUNT_DISC, PM_AMM_PROGRAM_ID, POLICY_SEED,
};
use crate::errors::PolicyGuardianError;
use crate::pm_amm::PM_AMM_POOL_LEN;
use crate::state::{PolicyRegistered, ProtectionPolicy, TriggerDirection};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct RegisterPolicyArgs {
    pub drift_sub_account_id: u16,
    pub perp_market_index: u16,
    /// Staged tranche index (0, 1, 2, ...) allowing multi-tranche Leaf Drop policies per market
    pub tranche_id: u8,
    pub keeper: Pubkey,
    pub trigger_direction: TriggerDirection,
    pub trigger_prob_bps: u16,
    /// Must be > 0 (Audit M2: depth gate cannot be disabled)
    pub min_pool_collateral: u64,
    /// Must be > 0 (Audit M2: Gaussian depth gate V(P) cannot be disabled)
    pub min_executable_depth_usdg: u64,
    /// Optional dynamic pool decay gate: fire only when L_eff / L_0 <= max_liq_ratio_bps (0 or 10000 = disabled)
    pub max_liq_ratio_bps: u16,
    pub max_reduce_base: u64,
    /// Minimum fill ratio (1..=10000 bps) required to consume policy (Audit M1: prevents dust-fill burn)
    pub min_fill_bps: u16,
    pub max_slippage_bps: u16,
    pub min_exec_price: u64,
    pub max_exec_price: u64,
    /// Minimum slot delay between `arm_protection` and `execute_protection` (Audit H1: anti-flash-loan)
    pub min_arm_slots: u64,
    pub expiry_ts: i64,
    /// Optional SOL lamport bounty escrowed in the Policy PDA for permissionless cranking
    pub crank_bounty_lamports: u64,
    /// Re-Entry Lockout: cancel resting Drift perp orders in the rebuilding direction on execution
    pub cancel_resting_orders: bool,
    /// Optional 2nd PREDICT pm-AMM pool for 2-Pool Gaussian Copula joint trigger (`Pubkey::default()` = off)
    pub secondary_pm_amm_pool: Pubkey,
    /// Gaussian Copula correlation rho in bps (-9500..=+9500)
    pub copula_corr_bps: i16,
    /// Independent Gaussian depth floor V_2(P_2) (raw 6-dec USDG) on secondary pool when Copula enabled
    pub secondary_min_depth_usdg: u64,
}

#[derive(Accounts)]
#[instruction(args: RegisterPolicyArgs)]
pub struct RegisterPolicy<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        init,
        payer = owner,
        space = 8 + ProtectionPolicy::INIT_SPACE,
        seeds = [
            POLICY_SEED,
            owner.key().as_ref(),
            &args.drift_sub_account_id.to_le_bytes(),
            &args.perp_market_index.to_le_bytes(),
            &[args.tranche_id],
        ],
        bump,
    )]
    pub policy: Account<'info, ProtectionPolicy>,

    /// CHECK: Per-subaccount PDA that the owner appoints as `delegate` on Drift.
    /// Verified strictly by seeds; never stores funds.
    #[account(
        seeds = [
            DELEGATE_SEED,
            owner.key().as_ref(),
            &args.drift_sub_account_id.to_le_bytes(),
        ],
        bump,
    )]
    pub delegate_authority: UncheckedAccount<'info>,

    /// CHECK: User's Drift subaccount PDA (`["user", owner, sub_account_id]`).
    /// Validated against Drift PDA derivation in production builds.
    pub drift_user: UncheckedAccount<'info>,

    /// CHECK: Target PREDICT pm-AMM Pool account.
    /// Verified for owner (in production builds), length, and Pool discriminator at registration.
    pub pm_amm_pool: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<RegisterPolicy>, args: RegisterPolicyArgs) -> Result<()> {
    require!(
        args.trigger_prob_bps > 0 && (args.trigger_prob_bps as u64) < BPS_DENOMINATOR,
        PolicyGuardianError::InvalidTriggerProbability
    );
    require!(
        args.max_reduce_base > 0,
        PolicyGuardianError::InvalidMaxReduceBase
    );
    // Audit M2: depth & collateral gates can never be turned off
    require!(
        args.min_pool_collateral > 0 && args.min_executable_depth_usdg > 0,
        PolicyGuardianError::InvalidDepthGate
    );
    require!(
        args.min_fill_bps > 0 && (args.min_fill_bps as u64) <= BPS_DENOMINATOR,
        PolicyGuardianError::InvalidMinFillBps
    );
    require!(
        args.max_slippage_bps <= MAX_SLIPPAGE_BPS,
        PolicyGuardianError::SlippageTooHigh
    );
    if args.min_exec_price > 0 && args.max_exec_price > 0 {
        require!(
            args.min_exec_price <= args.max_exec_price,
            PolicyGuardianError::InvalidPriceBounds
        );
    }

    require!(
        args.copula_corr_bps.abs() <= MAX_COPULA_CORR_BPS,
        PolicyGuardianError::InvalidCopulaCorrelation
    );
    if args.secondary_pm_amm_pool != Pubkey::default() {
        require!(
            args.secondary_min_depth_usdg > 0,
            PolicyGuardianError::InvalidDepthGate
        );
    }

    if args.expiry_ts > 0 {
        let clock = Clock::get()?;
        require!(
            args.expiry_ts > clock.unix_timestamp,
            PolicyGuardianError::PolicyExpired
        );
    }

    // Audit Low #3: verify pm_amm_pool discriminator at registration time
    {
        let pool_data = ctx.accounts.pm_amm_pool.try_borrow_data()?;
        require!(
            pool_data.len() >= PM_AMM_POOL_LEN && pool_data[0..8] == PM_AMM_POOL_ACCOUNT_DISC,
            PolicyGuardianError::InvalidPmAmmPool
        );
    }

    #[cfg(not(feature = "custom-program-ids"))]
    {
        let (expected_drift_user, _) = Pubkey::find_program_address(
            &[
                b"user",
                ctx.accounts.owner.key().as_ref(),
                &args.drift_sub_account_id.to_le_bytes(),
            ],
            &DRIFT_PROGRAM_ID,
        );
        require_keys_eq!(
            ctx.accounts.drift_user.key(),
            expected_drift_user,
            PolicyGuardianError::InvalidDriftUser
        );
        require_keys_eq!(
            *ctx.accounts.pm_amm_pool.owner,
            PM_AMM_PROGRAM_ID,
            PolicyGuardianError::InvalidPmAmmPool
        );
    }

    let policy = &mut ctx.accounts.policy;
    policy.owner = ctx.accounts.owner.key();
    policy.keeper = args.keeper;
    policy.drift_user = ctx.accounts.drift_user.key();
    policy.drift_sub_account_id = args.drift_sub_account_id;
    policy.perp_market_index = args.perp_market_index;
    policy.tranche_id = args.tranche_id;
    policy.pm_amm_pool = ctx.accounts.pm_amm_pool.key();
    policy.trigger_direction = args.trigger_direction;
    policy.trigger_prob_bps = args.trigger_prob_bps;
    policy.min_pool_collateral = args.min_pool_collateral;
    policy.min_executable_depth_usdg = args.min_executable_depth_usdg;
    policy.max_liq_ratio_bps = args.max_liq_ratio_bps;
    policy.max_reduce_base = args.max_reduce_base;
    policy.min_fill_bps = args.min_fill_bps;
    policy.max_slippage_bps = args.max_slippage_bps;
    policy.min_exec_price = args.min_exec_price;
    policy.max_exec_price = args.max_exec_price;
    policy.min_arm_slots = args.min_arm_slots;
    policy.armed_slot = 0;
    policy.expiry_ts = args.expiry_ts;
    policy.active = true;
    policy.executed = false;
    policy.executed_at = 0;
    policy.executed_base_delta = 0;
    policy.executed_prob_bps = 0;
    policy.bump = ctx.bumps.policy;
    policy.delegate_bump = ctx.bumps.delegate_authority;
    policy.crank_bounty_lamports = args.crank_bounty_lamports;
    policy.cancel_resting_orders = args.cancel_resting_orders;
    policy.secondary_pm_amm_pool = args.secondary_pm_amm_pool;
    policy.copula_corr_bps = args.copula_corr_bps;
    policy.secondary_min_depth_usdg = args.secondary_min_depth_usdg;

    // Escrow optional SOL crank bounty into Policy PDA (refunded automatically on `revoke_policy`)
    if args.crank_bounty_lamports > 0 {
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.owner.to_account_info(),
                    to: ctx.accounts.policy.to_account_info(),
                },
            ),
            args.crank_bounty_lamports,
        )?;
    }

    let policy = &ctx.accounts.policy;

    emit!(PolicyRegistered {
        policy: policy.key(),
        owner: policy.owner,
        keeper: policy.keeper,
        drift_user: policy.drift_user,
        drift_sub_account_id: policy.drift_sub_account_id,
        perp_market_index: policy.perp_market_index,
        tranche_id: policy.tranche_id,
        pm_amm_pool: policy.pm_amm_pool,
        trigger_direction: policy.trigger_direction,
        trigger_prob_bps: policy.trigger_prob_bps,
        min_pool_collateral: policy.min_pool_collateral,
        min_executable_depth_usdg: policy.min_executable_depth_usdg,
        max_liq_ratio_bps: policy.max_liq_ratio_bps,
        max_reduce_base: policy.max_reduce_base,
        max_slippage_bps: policy.max_slippage_bps,
        min_arm_slots: policy.min_arm_slots,
        expiry_ts: policy.expiry_ts,
    });

    Ok(())
}
