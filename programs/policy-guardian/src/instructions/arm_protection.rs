use anchor_lang::prelude::*;

use crate::constants::{BPS_DENOMINATOR, PM_AMM_PROGRAM_ID, PM_AMM_SCALE, POLICY_SEED};
use crate::errors::PolicyGuardianError;
use crate::pm_amm::{gaussian_bivariate_cdf_with_marginals, parse_pm_amm_pool, parse_token_account_amount};
use crate::state::{PolicyArmed, ProtectionPolicy, TriggerDirection};

/// Two-phase anti-flash-loan arming instruction (Audit H1).
/// Verifies on-chain PREDICT pm-AMM odds + Gaussian depth + dynamic liquidity clock
/// and records `armed_slot = clock.slot`. `execute_protection` then requires at least
/// `min_arm_slots` to elapse before re-verifying and executing, preventing single-tx manipulation.
#[derive(Accounts)]
pub struct ArmProtection<'info> {
    pub keeper: Signer<'info>,

    #[account(
        mut,
        seeds = [
            POLICY_SEED,
            policy.owner.as_ref(),
            &policy.drift_sub_account_id.to_le_bytes(),
            &policy.perp_market_index.to_le_bytes(),
            &[policy.tranche_id],
        ],
        bump = policy.bump,
    )]
    pub policy: Account<'info, ProtectionPolicy>,

    /// CHECK: Verified against `policy.pm_amm_pool` and `PM_AMM_PROGRAM_ID`
    pub pm_amm_pool: UncheckedAccount<'info>,

    /// CHECK: Verified against `pool.yes_reserve`
    pub pm_amm_yes_reserve: UncheckedAccount<'info>,

    /// CHECK: Verified against `pool.no_reserve`
    pub pm_amm_no_reserve: UncheckedAccount<'info>,
}

pub fn handler<'info>(ctx: Context<'_, '_, '_, 'info, ArmProtection<'info>>) -> Result<()> {
    let clock = Clock::get()?;
    let policy = &mut ctx.accounts.policy;

    require!(!policy.executed, PolicyGuardianError::PolicyAlreadyExecuted);
    require!(policy.active, PolicyGuardianError::PolicyInactive);
    // Permissionless crank mode when `policy.keeper == Pubkey::default()`
    require!(
        policy.keeper == Pubkey::default()
            || ctx.accounts.keeper.key() == policy.keeper
            || ctx.accounts.keeper.key() == policy.owner,
        PolicyGuardianError::UnauthorizedCaller
    );
    if policy.expiry_ts > 0 {
        require!(
            clock.unix_timestamp <= policy.expiry_ts,
            PolicyGuardianError::PolicyExpired
        );
    }

    #[cfg(not(feature = "custom-program-ids"))]
    require_keys_eq!(
        *ctx.accounts.pm_amm_pool.owner,
        PM_AMM_PROGRAM_ID,
        PolicyGuardianError::InvalidPmAmmPool
    );

    require_keys_eq!(
        ctx.accounts.pm_amm_pool.key(),
        policy.pm_amm_pool,
        PolicyGuardianError::InvalidPmAmmPool
    );

    let pm_quote = {
        let pool_data = ctx.accounts.pm_amm_pool.try_borrow_data()?;
        let pool = parse_pm_amm_pool(&pool_data)?;

        require_keys_eq!(
            ctx.accounts.pm_amm_yes_reserve.key(),
            pool.yes_reserve,
            PolicyGuardianError::InvalidPmAmmReserve
        );
        require_keys_eq!(
            ctx.accounts.pm_amm_no_reserve.key(),
            pool.no_reserve,
            PolicyGuardianError::InvalidPmAmmReserve
        );

        let yes_data = ctx.accounts.pm_amm_yes_reserve.try_borrow_data()?;
        let no_data = ctx.accounts.pm_amm_no_reserve.try_borrow_data()?;
        let yes_amount = parse_token_account_amount(&yes_data)?;
        let no_amount = parse_token_account_amount(&no_data)?;

        pool.evaluate_quote(yes_amount, no_amount, clock.unix_timestamp)?
    };

    require!(
        pm_quote.total_collateral >= policy.min_pool_collateral,
        PolicyGuardianError::InsufficientPoolCollateral
    );
    require!(
        pm_quote.executable_depth_usdg >= policy.min_executable_depth_usdg,
        PolicyGuardianError::InsufficientExecutableDepth
    );
    if policy.max_liq_ratio_bps > 0 && (policy.max_liq_ratio_bps as u64) < BPS_DENOMINATOR {
        require!(
            pm_quote.liq_ratio_bps <= policy.max_liq_ratio_bps,
            PolicyGuardianError::LiquidityDecayClockNotReached
        );
    }

    // Optional 2-Pool Gaussian Copula Composite Trigger:
    // Reads [secondary_pool, secondary_yes_reserve, secondary_no_reserve] from remaining_accounts[0..3],
    // enforces independent Gaussian depth gate V_2(P_2), and evaluates joint Phi_2(z1, z2; rho).
    let effective_prob_bps = if policy.secondary_pm_amm_pool != Pubkey::default() {
        require!(
            ctx.remaining_accounts.len() >= 3,
            PolicyGuardianError::MissingSecondaryPoolAccounts
        );
        let sec_pool_acc = &ctx.remaining_accounts[0];
        let sec_yes_acc = &ctx.remaining_accounts[1];
        let sec_no_acc = &ctx.remaining_accounts[2];

        #[cfg(not(feature = "custom-program-ids"))]
        require_keys_eq!(
            *sec_pool_acc.owner,
            PM_AMM_PROGRAM_ID,
            PolicyGuardianError::InvalidPmAmmPool
        );
        require_keys_eq!(
            sec_pool_acc.key(),
            policy.secondary_pm_amm_pool,
            PolicyGuardianError::InvalidPmAmmPool
        );

        let sec_quote = {
            let s_data = sec_pool_acc.try_borrow_data()?;
            let s_pool = parse_pm_amm_pool(&s_data)?;
            require_keys_eq!(
                sec_yes_acc.key(),
                s_pool.yes_reserve,
                PolicyGuardianError::InvalidPmAmmReserve
            );
            require_keys_eq!(
                sec_no_acc.key(),
                s_pool.no_reserve,
                PolicyGuardianError::InvalidPmAmmReserve
            );
            let sy_data = sec_yes_acc.try_borrow_data()?;
            let sn_data = sec_no_acc.try_borrow_data()?;
            s_pool.evaluate_quote(
                parse_token_account_amount(&sy_data)?,
                parse_token_account_amount(&sn_data)?,
                clock.unix_timestamp,
            )?
        };

        require!(
            sec_quote.executable_depth_usdg >= policy.secondary_min_depth_usdg,
            PolicyGuardianError::InsufficientExecutableDepth
        );

        let joint_fp = gaussian_bivariate_cdf_with_marginals(
            pm_quote.z_score,
            sec_quote.z_score,
            pm_quote.cdf_fp,
            sec_quote.cdf_fp,
            policy.copula_corr_bps,
        )?;
        ((joint_fp
            .checked_mul(BPS_DENOMINATOR as u128)
            .ok_or(PolicyGuardianError::MathOverflow)?)
            / PM_AMM_SCALE)
            .min(BPS_DENOMINATOR as u128) as u16
    } else {
        pm_quote.prob_bps
    };

    let threshold_crossed = match policy.trigger_direction {
        TriggerDirection::AboveOrEqual => effective_prob_bps >= policy.trigger_prob_bps,
        TriggerDirection::BelowOrEqual => effective_prob_bps <= policy.trigger_prob_bps,
    };
    require!(
        threshold_crossed,
        PolicyGuardianError::TriggerThresholdNotMet
    );

    policy.armed_slot = clock.slot;

    emit!(PolicyArmed {
        policy: policy.key(),
        keeper: ctx.accounts.keeper.key(),
        armed_slot: clock.slot,
        observed_prob_bps: effective_prob_bps,
        observed_depth_usdg: pm_quote.executable_depth_usdg,
    });

    Ok(())
}
