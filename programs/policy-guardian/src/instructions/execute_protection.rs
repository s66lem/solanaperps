use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::invoke_signed;

use crate::constants::{
    BPS_DENOMINATOR, DELEGATE_SEED, DRIFT_PROGRAM_ID, MAX_ARM_WINDOW_SLOTS, PM_AMM_PROGRAM_ID,
    PM_AMM_SCALE, POLICY_SEED,
};
use crate::drift::{
    build_cancel_perp_orders_ix, build_place_and_take_reduce_only_ix,
    parse_drift_perp_market_oracle_price, parse_drift_user_position, validate_limit_price,
    DriftPositionDirection, DRIFT_SUCCESS_CONDITION_PARTIAL_FILL,
};
use crate::errors::PolicyGuardianError;
use crate::pm_amm::{gaussian_bivariate_cdf_with_marginals, parse_pm_amm_pool, parse_token_account_amount};
use crate::state::{PolicyExecuted, ProtectionPolicy, TriggerDirection};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ExecuteProtectionArgs {
    /// IOC limit price (Drift PRICE_PRECISION = 1e6).
    /// Validated strictly on-chain against Drift PerpMarket's oracle price and policy bounds (Audit C1).
    /// Base reduction size is computed deterministically on-chain as min(max_reduce_base, |position|) (Audit M1).
    pub limit_price: u64,
}

#[derive(Accounts)]
pub struct ExecuteProtection<'info> {
    /// Authorized keeper, policy owner, or any permissionless searcher (receives optional SOL crank bounty)
    #[account(mut)]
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

    /// CHECK: PDA delegate appointed on the user's Drift subaccount.
    /// Signs the Drift reduce-only CPI via `invoke_signed`.
    #[account(
        seeds = [
            DELEGATE_SEED,
            policy.owner.as_ref(),
            &policy.drift_sub_account_id.to_le_bytes(),
        ],
        bump = policy.delegate_bump,
    )]
    pub delegate_authority: UncheckedAccount<'info>,

    /// CHECK: PREDICT pm-AMM Pool account verified against `policy.pm_amm_pool` and `PM_AMM_PROGRAM_ID`.
    pub pm_amm_pool: UncheckedAccount<'info>,

    /// CHECK: PREDICT pm-AMM YES token reserve account verified against `pool.yes_reserve`.
    pub pm_amm_yes_reserve: UncheckedAccount<'info>,

    /// CHECK: PREDICT pm-AMM NO token reserve account verified against `pool.no_reserve`.
    pub pm_amm_no_reserve: UncheckedAccount<'info>,

    /// CHECK: Drift Protocol v2 program verified against `DRIFT_PROGRAM_ID`.
    pub drift_program: UncheckedAccount<'info>,

    /// CHECK: Drift global State account forwarded to Drift CPI.
    pub drift_state: UncheckedAccount<'info>,

    /// CHECK: Drift PerpMarket account for `policy.perp_market_index`; supplies on-chain oracle price (Audit C1).
    pub drift_perp_market: UncheckedAccount<'info>,

    /// CHECK: Bound Drift User subaccount; verified pre- and post-CPI.
    #[account(mut)]
    pub drift_user: UncheckedAccount<'info>,

    /// CHECK: Bound Drift UserStats account forwarded to Drift CPI.
    #[account(mut)]
    pub drift_user_stats: UncheckedAccount<'info>,
}

pub fn handler<'info>(
    ctx: Context<'_, '_, '_, 'info, ExecuteProtection<'info>>,
    args: ExecuteProtectionArgs,
) -> Result<()> {
    let clock = Clock::get()?;
    let policy = &ctx.accounts.policy;

    // 1. Atomic single-fire & authorization guards
    require!(
        !policy.executed,
        PolicyGuardianError::PolicyAlreadyExecuted
    );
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

    // 2. Audit H1 + Stale-Arm Fix: Two-phase slot-delay anti-flash-loan window
    // Requires BOTH `clock.slot >= armed_slot + min_arm_slots` (blocks same-slot flash loans)
    // AND `clock.slot <= armed_slot + min_arm_slots + MAX_ARM_WINDOW_SLOTS` (blocks stale-arm bypass).
    if policy.min_arm_slots > 0 {
        let ready_slot = policy.armed_slot.saturating_add(policy.min_arm_slots);
        require!(
            policy.armed_slot > 0 && clock.slot >= ready_slot,
            PolicyGuardianError::ArmDelayNotSatisfied
        );
        require!(
            clock.slot <= ready_slot.saturating_add(MAX_ARM_WINDOW_SLOTS),
            PolicyGuardianError::ArmWindowExpired
        );
    }

    // 3. Program & account binding checks
    #[cfg(not(feature = "custom-program-ids"))]
    {
        require_keys_eq!(
            ctx.accounts.drift_program.key(),
            DRIFT_PROGRAM_ID,
            PolicyGuardianError::InvalidDriftProgram
        );
        require_keys_eq!(
            *ctx.accounts.pm_amm_pool.owner,
            PM_AMM_PROGRAM_ID,
            PolicyGuardianError::InvalidPmAmmPool
        );
        let (expected_perp_market, _) = Pubkey::find_program_address(
            &[b"perp_market", &policy.perp_market_index.to_le_bytes()],
            &DRIFT_PROGRAM_ID,
        );
        require_keys_eq!(
            ctx.accounts.drift_perp_market.key(),
            expected_perp_market,
            PolicyGuardianError::InvalidDriftPerpMarket
        );
    }

    require_keys_eq!(
        ctx.accounts.drift_user.key(),
        policy.drift_user,
        PolicyGuardianError::InvalidDriftUser
    );
    require_keys_eq!(
        *ctx.accounts.drift_user.owner,
        ctx.accounts.drift_program.key(),
        PolicyGuardianError::InvalidDriftUserAccountData
    );
    require_keys_eq!(
        *ctx.accounts.drift_perp_market.owner,
        ctx.accounts.drift_program.key(),
        PolicyGuardianError::InvalidDriftPerpMarket
    );
    require_keys_eq!(
        ctx.accounts.pm_amm_pool.key(),
        policy.pm_amm_pool,
        PolicyGuardianError::InvalidPmAmmPool
    );

    // 4. Audit C1: Read authoritative on-chain oracle price directly from Drift PerpMarket
    let onchain_oracle_price = {
        let pm_data = ctx.accounts.drift_perp_market.try_borrow_data()?;
        parse_drift_perp_market_oracle_price(&pm_data)?
    };

    // 5. On-chain PREDICT pm-AMM Gaussian probability + executable depth + dynamic clock gate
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
    // Consumes remaining_accounts[0..3] as [secondary_pool, secondary_yes, secondary_no];
    // remaining_accounts[3..] are forwarded to Drift CPI.
    let (effective_prob_bps, drift_remaining_accounts) =
        if policy.secondary_pm_amm_pool != Pubkey::default() {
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
            let joint_bps = ((joint_fp
                .checked_mul(BPS_DENOMINATOR as u128)
                .ok_or(PolicyGuardianError::MathOverflow)?)
                / PM_AMM_SCALE)
                .min(BPS_DENOMINATOR as u128) as u16;
            (joint_bps, &ctx.remaining_accounts[3..])
        } else {
            (pm_quote.prob_bps, ctx.remaining_accounts)
        };

    let threshold_crossed = match policy.trigger_direction {
        TriggerDirection::AboveOrEqual => effective_prob_bps >= policy.trigger_prob_bps,
        TriggerDirection::BelowOrEqual => effective_prob_bps <= policy.trigger_prob_bps,
    };
    require!(
        threshold_crossed,
        PolicyGuardianError::TriggerThresholdNotMet
    );

    // 6. Read pre-CPI Drift User state (drop borrow before CPI)
    let before = {
        let user_data = ctx.accounts.drift_user.try_borrow_data()?;
        parse_drift_user_position(&user_data, policy.perp_market_index)?
    };

    require_keys_eq!(
        before.authority,
        policy.owner,
        PolicyGuardianError::DriftUserAuthorityMismatch
    );
    require_keys_eq!(
        before.delegate,
        ctx.accounts.delegate_authority.key(),
        PolicyGuardianError::DelegateNotConfigured
    );
    require!(
        before.perp_base_asset_amount != 0,
        PolicyGuardianError::NoOpenPerpPosition
    );

    // Direction forced strictly opposite current position
    let reduce_direction = if before.perp_base_asset_amount > 0 {
        DriftPositionDirection::Short
    } else {
        DriftPositionDirection::Long
    };

    // Audit M1: deterministic on-chain sizing (keeper cannot shrink order to burn single-fire policy)
    let effective_reduce_base = policy
        .max_reduce_base
        .min(before.perp_base_asset_amount.unsigned_abs());

    // Audit C1: validate limit_price strictly against ON-CHAIN Drift PerpMarket oracle price
    validate_limit_price(
        reduce_direction,
        args.limit_price,
        onchain_oracle_price,
        policy.max_slippage_bps,
        policy.min_exec_price,
        policy.max_exec_price,
    )?;

    let sub_account_le = policy.drift_sub_account_id.to_le_bytes();
    let delegate_bump = [policy.delegate_bump];
    let signer_seeds: &[&[u8]] = &[
        DELEGATE_SEED,
        policy.owner.as_ref(),
        &sub_account_le,
        &delegate_bump,
    ];

    // 7a. Re-Entry Lockout: atomically cancel resting Drift orders in the position-rebuilding direction
    // so resting bids/asks cannot refill the exposure right after the event cut fires.
    if policy.cancel_resting_orders {
        let rebuilding_direction = if before.perp_base_asset_amount > 0 {
            DriftPositionDirection::Long
        } else {
            DriftPositionDirection::Short
        };
        let cancel_ix = build_cancel_perp_orders_ix(
            ctx.accounts.drift_program.key(),
            ctx.accounts.drift_state.key(),
            ctx.accounts.drift_user.key(),
            ctx.accounts.delegate_authority.key(),
            drift_remaining_accounts,
            policy.perp_market_index,
            rebuilding_direction,
        )?;
        let mut cancel_infos = Vec::with_capacity(4 + drift_remaining_accounts.len());
        cancel_infos.push(ctx.accounts.drift_program.to_account_info());
        cancel_infos.push(ctx.accounts.drift_state.to_account_info());
        cancel_infos.push(ctx.accounts.drift_user.to_account_info());
        cancel_infos.push(ctx.accounts.delegate_authority.to_account_info());
        for acc in drift_remaining_accounts.iter() {
            cancel_infos.push(acc.to_account_info());
        }
        invoke_signed(&cancel_ix, &cancel_infos, &[signer_seeds])?;
    }

    // 7b. Execute PDA-signed Drift reduce-only IOC place_and_take_perp_order CPI
    let cpi_ix = build_place_and_take_reduce_only_ix(
        ctx.accounts.drift_program.key(),
        ctx.accounts.drift_state.key(),
        ctx.accounts.drift_user.key(),
        ctx.accounts.drift_user_stats.key(),
        ctx.accounts.delegate_authority.key(),
        drift_remaining_accounts,
        policy.perp_market_index,
        reduce_direction,
        effective_reduce_base,
        args.limit_price,
        Some(DRIFT_SUCCESS_CONDITION_PARTIAL_FILL),
    )?;

    let mut account_infos = Vec::with_capacity(5 + drift_remaining_accounts.len());
    account_infos.push(ctx.accounts.drift_program.to_account_info());
    account_infos.push(ctx.accounts.drift_state.to_account_info());
    account_infos.push(ctx.accounts.drift_user.to_account_info());
    account_infos.push(ctx.accounts.drift_user_stats.to_account_info());
    account_infos.push(ctx.accounts.delegate_authority.to_account_info());
    for acc in drift_remaining_accounts.iter() {
        account_infos.push(acc.to_account_info());
    }

    invoke_signed(&cpi_ix, &account_infos, &[signer_seeds])?;

    // 8. Post-CPI exposure-decrease + min-fill assertion (fail-closed)
    let after = {
        let user_data = ctx.accounts.drift_user.try_borrow_data()?;
        parse_drift_user_position(&user_data, policy.perp_market_index)?
    };

    let before_abs = before.perp_base_asset_amount.unsigned_abs();
    let after_abs = after.perp_base_asset_amount.unsigned_abs();

    require!(
        after_abs < before_abs,
        PolicyGuardianError::ExposureDidNotDecrease
    );
    if after.perp_base_asset_amount != 0 {
        require!(
            after.perp_base_asset_amount.signum() == before.perp_base_asset_amount.signum(),
            PolicyGuardianError::PositionFlippedDirection
        );
    }

    let actual_reduced = before_abs - after_abs;
    require!(
        actual_reduced <= policy.max_reduce_base,
        PolicyGuardianError::ActualReductionExceededCap
    );

    // Audit M1: prevent dust fills from consuming the single-fire policy
    let min_required_fill = ((effective_reduce_base as u128)
        .checked_mul(policy.min_fill_bps as u128)
        .ok_or(PolicyGuardianError::MathOverflow)?
        / (BPS_DENOMINATOR as u128))
        .max(1) as u64;
    require!(
        actual_reduced >= min_required_fill,
        PolicyGuardianError::InsufficientFillRatio
    );

    // 9. Consume policy atomically so double-trigger is impossible & pay optional crank bounty
    let bounty = ctx.accounts.policy.crank_bounty_lamports;
    {
        let policy_mut = &mut ctx.accounts.policy;
        policy_mut.active = false;
        policy_mut.executed = true;
        policy_mut.executed_at = clock.unix_timestamp;
        policy_mut.executed_base_delta = actual_reduced;
        policy_mut.executed_prob_bps = effective_prob_bps;
        policy_mut.crank_bounty_lamports = 0;
    }

    if bounty > 0 {
        let policy_info = ctx.accounts.policy.to_account_info();
        let keeper_info = ctx.accounts.keeper.to_account_info();
        let min_rent = Rent::get()?.minimum_balance(policy_info.data_len());
        let available = policy_info.lamports().saturating_sub(min_rent);
        let payout = bounty.min(available);
        if payout > 0 {
            **policy_info.try_borrow_mut_lamports()? -= payout;
            **keeper_info.try_borrow_mut_lamports()? += payout;
        }
    }

    let policy_mut = &ctx.accounts.policy;
    emit!(PolicyExecuted {
        policy: policy_mut.key(),
        owner: policy_mut.owner,
        keeper: ctx.accounts.keeper.key(),
        drift_user: policy_mut.drift_user,
        perp_market_index: policy_mut.perp_market_index,
        tranche_id: policy_mut.tranche_id,
        pm_amm_pool: policy_mut.pm_amm_pool,
        observed_prob_bps: effective_prob_bps,
        observed_pool_collateral: pm_quote.total_collateral,
        observed_depth_usdg: pm_quote.executable_depth_usdg,
        onchain_oracle_price,
        before_base_amount: before.perp_base_asset_amount,
        after_base_amount: after.perp_base_asset_amount,
        reduced_base_amount: actual_reduced,
        limit_price: args.limit_price,
        executed_at: clock.unix_timestamp,
    });

    Ok(())
}
