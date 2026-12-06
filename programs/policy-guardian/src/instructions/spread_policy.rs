use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::invoke_signed;

use crate::constants::{
    BPS_DENOMINATOR, DELEGATE_SEED, DRIFT_PROGRAM_ID, MAX_SLIPPAGE_BPS, PM_AMM_POOL_ACCOUNT_DISC,
    PM_AMM_PROGRAM_ID, SPREAD_SEED,
};
use crate::drift::{
    build_place_and_take_reduce_only_ix, parse_drift_perp_market_oracle_price,
    parse_drift_user_position, validate_limit_price, DriftPositionDirection,
    DRIFT_SUCCESS_CONDITION_PARTIAL_FILL,
};
use crate::errors::PolicyGuardianError;
use crate::pm_amm::{parse_pm_amm_pool, parse_token_account_amount, PM_AMM_POOL_LEN};
use crate::state::{SpreadExecuted, SpreadPolicy, TriggerDirection};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct RegisterSpreadPolicyArgs {
    pub drift_sub_account_id: u16,
    pub leg_a_market_index: u16,
    pub leg_b_market_index: u16,
    pub keeper: Pubkey,
    pub trigger_direction: TriggerDirection,
    pub trigger_prob_bps: u16,
    pub min_pool_collateral: u64,
    pub min_executable_depth_usdg: u64,
    pub leg_a_max_reduce_base: u64,
    pub leg_b_max_reduce_base: u64,
    pub max_slippage_bps: u16,
    /// Maximum allowed residual USD delta mismatch |cut_a_usd - cut_b_usd| (6-dec USDC)
    pub max_delta_drift_usdc: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ExecuteSpreadProtectionArgs {
    pub leg_a_limit_price: u64,
    pub leg_b_limit_price: u64,
}

#[derive(Accounts)]
#[instruction(args: RegisterSpreadPolicyArgs)]
pub struct RegisterSpreadPolicy<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        init,
        payer = owner,
        space = 8 + SpreadPolicy::INIT_SPACE,
        seeds = [
            SPREAD_SEED,
            owner.key().as_ref(),
            &args.drift_sub_account_id.to_le_bytes(),
            &args.leg_a_market_index.to_le_bytes(),
            &args.leg_b_market_index.to_le_bytes(),
        ],
        bump,
    )]
    pub spread_policy: Account<'info, SpreadPolicy>,

    /// CHECK: Per-subaccount PDA appointed as Drift delegate
    #[account(
        seeds = [
            DELEGATE_SEED,
            owner.key().as_ref(),
            &args.drift_sub_account_id.to_le_bytes(),
        ],
        bump,
    )]
    pub delegate_authority: UncheckedAccount<'info>,

    /// CHECK: User Drift subaccount PDA
    pub drift_user: UncheckedAccount<'info>,

    /// CHECK: Bound PREDICT pm-AMM Pool account
    pub pm_amm_pool: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExecuteSpreadProtection<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,

    #[account(
        mut,
        seeds = [
            SPREAD_SEED,
            spread_policy.owner.as_ref(),
            &spread_policy.drift_sub_account_id.to_le_bytes(),
            &spread_policy.leg_a_market_index.to_le_bytes(),
            &spread_policy.leg_b_market_index.to_le_bytes(),
        ],
        bump = spread_policy.bump,
    )]
    pub spread_policy: Account<'info, SpreadPolicy>,

    /// CHECK: Per-subaccount Delegate PDA
    #[account(
        seeds = [
            DELEGATE_SEED,
            spread_policy.owner.as_ref(),
            &spread_policy.drift_sub_account_id.to_le_bytes(),
        ],
        bump = spread_policy.delegate_bump,
    )]
    pub delegate_authority: UncheckedAccount<'info>,

    /// CHECK: PREDICT pm-AMM Pool
    pub pm_amm_pool: UncheckedAccount<'info>,
    /// CHECK: PREDICT pm-AMM YES reserve
    pub pm_amm_yes_reserve: UncheckedAccount<'info>,
    /// CHECK: PREDICT pm-AMM NO reserve
    pub pm_amm_no_reserve: UncheckedAccount<'info>,

    /// CHECK: Drift Protocol v2 program
    pub drift_program: UncheckedAccount<'info>,
    /// CHECK: Drift State
    pub drift_state: UncheckedAccount<'info>,
    /// CHECK: Drift PerpMarket for Leg A
    pub drift_perp_market_a: UncheckedAccount<'info>,
    /// CHECK: Drift PerpMarket for Leg B
    pub drift_perp_market_b: UncheckedAccount<'info>,
    /// CHECK: Drift User subaccount
    #[account(mut)]
    pub drift_user: UncheckedAccount<'info>,
    /// CHECK: Drift UserStats
    #[account(mut)]
    pub drift_user_stats: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct RevokeSpreadPolicy<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        has_one = owner,
        close = owner,
        seeds = [
            SPREAD_SEED,
            owner.key().as_ref(),
            &spread_policy.drift_sub_account_id.to_le_bytes(),
            &spread_policy.leg_a_market_index.to_le_bytes(),
            &spread_policy.leg_b_market_index.to_le_bytes(),
        ],
        bump = spread_policy.bump,
    )]
    pub spread_policy: Account<'info, SpreadPolicy>,
}

pub fn register_handler(
    ctx: Context<RegisterSpreadPolicy>,
    args: RegisterSpreadPolicyArgs,
) -> Result<()> {
    require!(
        args.leg_a_market_index != args.leg_b_market_index
            && args.leg_a_max_reduce_base > 0
            && args.leg_b_max_reduce_base > 0,
        PolicyGuardianError::InvalidSpreadLegs
    );
    require!(
        args.trigger_prob_bps > 0 && (args.trigger_prob_bps as u64) < BPS_DENOMINATOR,
        PolicyGuardianError::InvalidTriggerProbability
    );
    require!(
        args.min_pool_collateral > 0 && args.min_executable_depth_usdg > 0,
        PolicyGuardianError::InvalidDepthGate
    );
    require!(
        args.max_slippage_bps <= MAX_SLIPPAGE_BPS,
        PolicyGuardianError::SlippageTooHigh
    );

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

    let sp = &mut ctx.accounts.spread_policy;
    sp.owner = ctx.accounts.owner.key();
    sp.keeper = args.keeper;
    sp.drift_user = ctx.accounts.drift_user.key();
    sp.drift_sub_account_id = args.drift_sub_account_id;
    sp.leg_a_market_index = args.leg_a_market_index;
    sp.leg_b_market_index = args.leg_b_market_index;
    sp.pm_amm_pool = ctx.accounts.pm_amm_pool.key();
    sp.trigger_direction = args.trigger_direction;
    sp.trigger_prob_bps = args.trigger_prob_bps;
    sp.min_pool_collateral = args.min_pool_collateral;
    sp.min_executable_depth_usdg = args.min_executable_depth_usdg;
    sp.leg_a_max_reduce_base = args.leg_a_max_reduce_base;
    sp.leg_b_max_reduce_base = args.leg_b_max_reduce_base;
    sp.max_slippage_bps = args.max_slippage_bps;
    sp.max_delta_drift_usdc = args.max_delta_drift_usdc;
    sp.active = true;
    sp.executed = false;
    sp.executed_at = 0;
    sp.leg_a_reduced_base = 0;
    sp.leg_b_reduced_base = 0;
    sp.bump = ctx.bumps.spread_policy;
    sp.delegate_bump = ctx.bumps.delegate_authority;
    Ok(())
}

pub fn execute_handler<'info>(
    ctx: Context<'_, '_, '_, 'info, ExecuteSpreadProtection<'info>>,
    args: ExecuteSpreadProtectionArgs,
) -> Result<()> {
    let clock = Clock::get()?;
    let sp = &ctx.accounts.spread_policy;

    require!(!sp.executed, PolicyGuardianError::PolicyAlreadyExecuted);
    require!(sp.active, PolicyGuardianError::PolicyInactive);
    require!(
        sp.keeper == Pubkey::default()
            || ctx.accounts.keeper.key() == sp.keeper
            || ctx.accounts.keeper.key() == sp.owner,
        PolicyGuardianError::UnauthorizedCaller
    );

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
    }

    require_keys_eq!(
        ctx.accounts.drift_user.key(),
        sp.drift_user,
        PolicyGuardianError::InvalidDriftUser
    );
    require_keys_eq!(
        ctx.accounts.pm_amm_pool.key(),
        sp.pm_amm_pool,
        PolicyGuardianError::InvalidPmAmmPool
    );

    // 1. Evaluate depth-gated PREDICT pm-AMM quote on-chain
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
        let yd = ctx.accounts.pm_amm_yes_reserve.try_borrow_data()?;
        let nd = ctx.accounts.pm_amm_no_reserve.try_borrow_data()?;
        pool.evaluate_quote(
            parse_token_account_amount(&yd)?,
            parse_token_account_amount(&nd)?,
            clock.unix_timestamp,
        )?
    };
    require!(
        pm_quote.total_collateral >= sp.min_pool_collateral,
        PolicyGuardianError::InsufficientPoolCollateral
    );
    require!(
        pm_quote.executable_depth_usdg >= sp.min_executable_depth_usdg,
        PolicyGuardianError::InsufficientExecutableDepth
    );
    let crossed = match sp.trigger_direction {
        TriggerDirection::AboveOrEqual => pm_quote.prob_bps >= sp.trigger_prob_bps,
        TriggerDirection::BelowOrEqual => pm_quote.prob_bps <= sp.trigger_prob_bps,
    };
    require!(crossed, PolicyGuardianError::TriggerThresholdNotMet);

    // 2. Read BOTH Drift PerpMarket oracle prices and BOTH pre-CPI legs
    let oracle_a = {
        let d = ctx.accounts.drift_perp_market_a.try_borrow_data()?;
        parse_drift_perp_market_oracle_price(&d)?
    };
    let oracle_b = {
        let d = ctx.accounts.drift_perp_market_b.try_borrow_data()?;
        parse_drift_perp_market_oracle_price(&d)?
    };

    let (before_a, before_b) = {
        let ud = ctx.accounts.drift_user.try_borrow_data()?;
        (
            parse_drift_user_position(&ud, sp.leg_a_market_index)?,
            parse_drift_user_position(&ud, sp.leg_b_market_index)?,
        )
    };
    require_keys_eq!(
        before_a.authority,
        sp.owner,
        PolicyGuardianError::DriftUserAuthorityMismatch
    );
    require_keys_eq!(
        before_a.delegate,
        ctx.accounts.delegate_authority.key(),
        PolicyGuardianError::DelegateNotConfigured
    );
    require!(
        before_a.perp_base_asset_amount != 0 && before_b.perp_base_asset_amount != 0,
        PolicyGuardianError::NoOpenPerpPosition
    );

    let dir_a = if before_a.perp_base_asset_amount > 0 {
        DriftPositionDirection::Short
    } else {
        DriftPositionDirection::Long
    };
    let dir_b = if before_b.perp_base_asset_amount > 0 {
        DriftPositionDirection::Short
    } else {
        DriftPositionDirection::Long
    };

    let cut_a = sp
        .leg_a_max_reduce_base
        .min(before_a.perp_base_asset_amount.unsigned_abs());
    let cut_b = sp
        .leg_b_max_reduce_base
        .min(before_b.perp_base_asset_amount.unsigned_abs());

    validate_limit_price(dir_a, args.leg_a_limit_price, oracle_a, sp.max_slippage_bps, 0, 0)?;
    validate_limit_price(dir_b, args.leg_b_limit_price, oracle_b, sp.max_slippage_bps, 0, 0)?;

    // 3. Execute BOTH reduce-only IOC Drift CPIs atomically inside this single Solana tx
    let sub_le = sp.drift_sub_account_id.to_le_bytes();
    let del_bump = [sp.delegate_bump];
    let signer_seeds: &[&[u8]] = &[DELEGATE_SEED, sp.owner.as_ref(), &sub_le, &del_bump];

    let mut account_infos = Vec::with_capacity(5 + ctx.remaining_accounts.len());
    account_infos.push(ctx.accounts.drift_program.to_account_info());
    account_infos.push(ctx.accounts.drift_state.to_account_info());
    account_infos.push(ctx.accounts.drift_user.to_account_info());
    account_infos.push(ctx.accounts.drift_user_stats.to_account_info());
    account_infos.push(ctx.accounts.delegate_authority.to_account_info());
    for acc in ctx.remaining_accounts.iter() {
        account_infos.push(acc.to_account_info());
    }

    let ix_a = build_place_and_take_reduce_only_ix(
        ctx.accounts.drift_program.key(),
        ctx.accounts.drift_state.key(),
        ctx.accounts.drift_user.key(),
        ctx.accounts.drift_user_stats.key(),
        ctx.accounts.delegate_authority.key(),
        ctx.remaining_accounts,
        sp.leg_a_market_index,
        dir_a,
        cut_a,
        args.leg_a_limit_price,
        Some(DRIFT_SUCCESS_CONDITION_PARTIAL_FILL),
    )?;
    invoke_signed(&ix_a, &account_infos, &[signer_seeds])?;

    let ix_b = build_place_and_take_reduce_only_ix(
        ctx.accounts.drift_program.key(),
        ctx.accounts.drift_state.key(),
        ctx.accounts.drift_user.key(),
        ctx.accounts.drift_user_stats.key(),
        ctx.accounts.delegate_authority.key(),
        ctx.remaining_accounts,
        sp.leg_b_market_index,
        dir_b,
        cut_b,
        args.leg_b_limit_price,
        Some(DRIFT_SUCCESS_CONDITION_PARTIAL_FILL),
    )?;
    invoke_signed(&ix_b, &account_infos, &[signer_seeds])?;

    // 4. Post-CPI ratio-locked assertion: BOTH legs reduced cleanly AND residual USD delta <= max_delta_drift_usdc
    let (after_a, after_b) = {
        let ud = ctx.accounts.drift_user.try_borrow_data()?;
        (
            parse_drift_user_position(&ud, sp.leg_a_market_index)?,
            parse_drift_user_position(&ud, sp.leg_b_market_index)?,
        )
    };

    let before_a_abs = before_a.perp_base_asset_amount.unsigned_abs();
    let after_a_abs = after_a.perp_base_asset_amount.unsigned_abs();
    let before_b_abs = before_b.perp_base_asset_amount.unsigned_abs();
    let after_b_abs = after_b.perp_base_asset_amount.unsigned_abs();

    require!(
        after_a_abs < before_a_abs && after_b_abs < before_b_abs,
        PolicyGuardianError::ExposureDidNotDecrease
    );
    if after_a.perp_base_asset_amount != 0 {
        require!(
            after_a.perp_base_asset_amount.signum() == before_a.perp_base_asset_amount.signum(),
            PolicyGuardianError::PositionFlippedDirection
        );
    }
    if after_b.perp_base_asset_amount != 0 {
        require!(
            after_b.perp_base_asset_amount.signum() == before_b.perp_base_asset_amount.signum(),
            PolicyGuardianError::PositionFlippedDirection
        );
    }

    let reduced_a = before_a_abs - after_a_abs;
    let reduced_b = before_b_abs - after_b_abs;
    require!(
        reduced_a <= sp.leg_a_max_reduce_base && reduced_b <= sp.leg_b_max_reduce_base,
        PolicyGuardianError::ActualReductionExceededCap
    );

    // Residual dollar-delta check (BASE_PRECISION = 1e9, PRICE_PRECISION = 1e6 -> result in 1e6 USDC)
    let residual_delta_usdc =
        compute_spread_delta_drift_usdc(reduced_a, oracle_a, reduced_b, oracle_b)?;

    require!(
        residual_delta_usdc <= sp.max_delta_drift_usdc,
        PolicyGuardianError::SpreadDeltaBreached
    );

    let sp_mut = &mut ctx.accounts.spread_policy;
    sp_mut.active = false;
    sp_mut.executed = true;
    sp_mut.executed_at = clock.unix_timestamp;
    sp_mut.leg_a_reduced_base = reduced_a;
    sp_mut.leg_b_reduced_base = reduced_b;

    emit!(SpreadExecuted {
        spread_policy: sp_mut.key(),
        owner: sp_mut.owner,
        keeper: ctx.accounts.keeper.key(),
        leg_a_market_index: sp_mut.leg_a_market_index,
        leg_b_market_index: sp_mut.leg_b_market_index,
        leg_a_reduced_base: reduced_a,
        leg_b_reduced_base: reduced_b,
        residual_delta_usdc,
        observed_prob_bps: pm_quote.prob_bps,
        executed_at: clock.unix_timestamp,
    });

    Ok(())
}

pub fn revoke_handler(_ctx: Context<RevokeSpreadPolicy>) -> Result<()> {
    Ok(())
}

/// Computes `|reduced_a * oracle_a - reduced_b * oracle_b| / 1e9` in 6-dec USDC precision,
/// failing closed on overflow.
pub fn compute_spread_delta_drift_usdc(
    reduced_a: u64,
    oracle_a: u64,
    reduced_b: u64,
    oracle_b: u64,
) -> Result<u64> {
    let cut_a_usd = ((reduced_a as u128)
        .checked_mul(oracle_a as u128)
        .ok_or(PolicyGuardianError::MathOverflow)?)
        / 1_000_000_000u128;
    let cut_b_usd = ((reduced_b as u128)
        .checked_mul(oracle_b as u128)
        .ok_or(PolicyGuardianError::MathOverflow)?)
        / 1_000_000_000u128;
    u64::try_from(cut_a_usd.abs_diff(cut_b_usd)).map_err(|_| error!(PolicyGuardianError::MathOverflow))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_spread_delta_drift_5k_property_invariants() {
        let mut s: u64 = 0x5EED_CAFE_1234_5678;
        let next_u64 = |st: &mut u64| -> u64 {
            *st = st.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            *st
        };

        // Exact dollar-neutral +2.0 SOL ($150) vs -0.10 ETH ($3000) -> 0 USDC drift
        assert_eq!(
            compute_spread_delta_drift_usdc(2_000_000_000, 150_000_000, 100_000_000, 3_000_000_000).unwrap(),
            0
        );
        // 20% partial fill on ETH leg -> $300 vs $60 = $240 USDC drift
        assert_eq!(
            compute_spread_delta_drift_usdc(2_000_000_000, 150_000_000, 20_000_000, 3_000_000_000).unwrap(),
            240_000_000
        );

        for _ in 0..5_000 {
            let ra = (next_u64(&mut s) % 50_000_000_000) + 1; // up to 50 units
            let oa = (next_u64(&mut s) % 100_000_000_000) + 1_000_000; // $1..$100,000
            let rb = (next_u64(&mut s) % 50_000_000_000) + 1;
            let ob = (next_u64(&mut s) % 100_000_000_000) + 1_000_000;

            let d_ab = compute_spread_delta_drift_usdc(ra, oa, rb, ob).unwrap();
            let d_ba = compute_spread_delta_drift_usdc(rb, ob, ra, oa).unwrap();
            assert_eq!(d_ab, d_ba, "Spread delta drift must be symmetric");
        }
    }
}
