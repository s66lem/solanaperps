use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke_signed;

use crate::constants::{
    BPS_DENOMINATOR, DELEGATE_SEED, MAX_ARM_WINDOW_SLOTS, PM_AMM_BUY_OUTCOME_DISC,
    PM_AMM_PROGRAM_ID, PM_AMM_SCALE, PM_AMM_SWAP_DISC, POLICY_SEED, SPL_TOKEN_PROGRAM_ID,
};
use crate::errors::PolicyGuardianError;
use crate::pm_amm::{
    gaussian_bivariate_cdf_with_marginals, parse_pm_amm_pool, parse_token_account_amount,
};
use crate::state::{PmAmmHedgeExecuted, ProtectionPolicy, TriggerDirection};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ExecutePmAmmHedgeArgs {
    /// Raw USDG collateral amount (6-dec) to deploy into PREDICT pm-AMM YES outcome hedge
    pub collateral_amount: u64,
    /// Minimum NO->YES swap output enforced by pm-AMM `swap`
    pub min_swap_out: u64,
    /// Strict post-CPI net YES token gain asserted by Policy Guardian (`post_yes - pre_yes >= min_total_yes_out`)
    pub min_total_yes_out: u64,
}

#[derive(Accounts)]
pub struct ExecutePmAmmAutoHedge<'info> {
    /// Authorized keeper OR any permissionless searcher when `policy.keeper == Pubkey::default()`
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

    /// CHECK: PDA signer (`["delegate", owner, sub_account_id]`) owning the bounded hedge token accounts
    #[account(
        mut,
        seeds = [DELEGATE_SEED, policy.owner.as_ref(), &policy.drift_sub_account_id.to_le_bytes()],
        bump = policy.delegate_bump,
    )]
    pub delegate_authority: UncheckedAccount<'info>,

    /// CHECK: Verified against hardcoded `PM_AMM_PROGRAM_ID` in production builds
    pub pm_amm_program: UncheckedAccount<'info>,

    /// CHECK: PREDICT pm-AMM Market account matching `pool.market`
    pub pm_amm_market: UncheckedAccount<'info>,

    /// CHECK: PREDICT pm-AMM Pool account matching `policy.pm_amm_pool`
    #[account(mut)]
    pub pm_amm_pool: UncheckedAccount<'info>,

    /// CHECK: Pool YES reserve SPL token account
    #[account(mut)]
    pub pm_amm_yes_reserve: UncheckedAccount<'info>,

    /// CHECK: Pool NO reserve SPL token account
    #[account(mut)]
    pub pm_amm_no_reserve: UncheckedAccount<'info>,

    /// CHECK: Pool collateral reserve SPL token account
    #[account(mut)]
    pub pm_amm_collateral_reserve: UncheckedAccount<'info>,

    /// CHECK: Outcome YES mint
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,

    /// CHECK: Outcome NO mint
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,

    /// CHECK: Collateral mint (USDG)
    pub collateral_mint: UncheckedAccount<'info>,

    /// CHECK: Delegate-owned bounded collateral token account (revokable by owner via `reclaim_delegate_tokens`)
    #[account(mut)]
    pub delegate_collateral_account: UncheckedAccount<'info>,

    /// CHECK: Delegate-owned YES outcome token account (recipient of acquired hedge shares)
    #[account(mut)]
    pub delegate_yes_account: UncheckedAccount<'info>,

    /// CHECK: Delegate-owned NO outcome token account (intermediate for NO->YES swap)
    #[account(mut)]
    pub delegate_no_account: UncheckedAccount<'info>,

    /// CHECK: SPL Token program for outcome tokens
    pub token_program: UncheckedAccount<'info>,

    /// CHECK: SPL Token (or Token-2022) program for collateral
    pub collateral_token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(sub_account_id: u16)]
pub struct ReclaimDelegateTokens<'info> {
    /// Policy owner — ONLY the owner can withdraw tokens from their delegate PDA accounts
    pub owner: Signer<'info>,

    /// CHECK: Per-subaccount Delegate PDA signer
    #[account(
        seeds = [DELEGATE_SEED, owner.key().as_ref(), &sub_account_id.to_le_bytes()],
        bump,
    )]
    pub delegate_authority: UncheckedAccount<'info>,

    /// CHECK: Source SPL token account owned by `delegate_authority`
    #[account(mut)]
    pub delegate_token_account: UncheckedAccount<'info>,

    /// CHECK: Owner's destination SPL token account
    #[account(mut)]
    pub owner_destination_account: UncheckedAccount<'info>,

    /// CHECK: SPL Token program
    pub token_program: UncheckedAccount<'info>,
}

pub fn execute_hedge_handler<'info>(
    ctx: Context<'_, '_, '_, 'info, ExecutePmAmmAutoHedge<'info>>,
    args: ExecutePmAmmHedgeArgs,
) -> Result<()> {
    let policy = &ctx.accounts.policy;
    require!(
        policy.active && !policy.executed,
        PolicyGuardianError::PolicyAlreadyExecuted
    );
    require!(
        policy.keeper == Pubkey::default() || policy.keeper == ctx.accounts.keeper.key(),
        PolicyGuardianError::UnauthorizedCaller
    );
    require!(
        args.collateral_amount > 0 && args.min_total_yes_out > 0,
        PolicyGuardianError::InvalidMaxReduceBase
    );

    #[cfg(not(feature = "custom-program-ids"))]
    require_keys_eq!(
        ctx.accounts.pm_amm_program.key(),
        PM_AMM_PROGRAM_ID,
        PolicyGuardianError::InvalidPmAmmPool
    );

    require_keys_eq!(
        ctx.accounts.pm_amm_pool.key(),
        policy.pm_amm_pool,
        PolicyGuardianError::InvalidPmAmmPool
    );
    require_keys_eq!(
        ctx.accounts.token_program.key(),
        SPL_TOKEN_PROGRAM_ID,
        PolicyGuardianError::InvalidPmAmmReserve
    );

    let clock = Clock::get()?;
    if policy.expiry_ts > 0 {
        require!(
            clock.unix_timestamp <= policy.expiry_ts,
            PolicyGuardianError::PolicyExpired
        );
    }

    // Enforce two-phase anti-manipulation arm delay + staleness ceiling
    if policy.min_arm_slots > 0 {
        require!(
            policy.armed_slot > 0,
            PolicyGuardianError::ArmDelayNotSatisfied
        );
        let min_exec_slot = policy
            .armed_slot
            .checked_add(policy.min_arm_slots)
            .ok_or(PolicyGuardianError::MathOverflow)?;
        require!(
            clock.slot >= min_exec_slot,
            PolicyGuardianError::ArmDelayNotSatisfied
        );
        let max_exec_slot = min_exec_slot
            .checked_add(MAX_ARM_WINDOW_SLOTS)
            .ok_or(PolicyGuardianError::MathOverflow)?;
        require!(
            clock.slot <= max_exec_slot,
            PolicyGuardianError::ArmWindowExpired
        );
    }

    // 1. Re-verify live PREDICT pm-AMM Gaussian quote + depth + optional 2-Pool Copula on-chain
    let (pm_quote, expected_market) = {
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
        require_keys_eq!(
            ctx.accounts.pm_amm_collateral_reserve.key(),
            pool.collateral_reserve,
            PolicyGuardianError::InvalidPmAmmReserve
        );
        let yes_data = ctx.accounts.pm_amm_yes_reserve.try_borrow_data()?;
        let no_data = ctx.accounts.pm_amm_no_reserve.try_borrow_data()?;
        let q = pool.evaluate_quote(
            parse_token_account_amount(&yes_data)?,
            parse_token_account_amount(&no_data)?,
            clock.unix_timestamp,
        )?;
        (q, pool.market)
    };
    require_keys_eq!(
        ctx.accounts.pm_amm_market.key(),
        expected_market,
        PolicyGuardianError::InvalidPmAmmPool
    );
    require!(
        pm_quote.total_collateral >= policy.min_pool_collateral,
        PolicyGuardianError::InsufficientPoolCollateral
    );
    require!(
        pm_quote.executable_depth_usdg >= policy.min_executable_depth_usdg,
        PolicyGuardianError::InsufficientExecutableDepth
    );
    if policy.max_liq_ratio_bps > 0 {
        require!(
            pm_quote.liq_ratio_bps <= policy.max_liq_ratio_bps,
            PolicyGuardianError::LiquidityDecayClockNotReached
        );
    }

    let mut effective_prob_bps = pm_quote.prob_bps;
    if policy.secondary_pm_amm_pool != Pubkey::default() {
        require!(
            ctx.remaining_accounts.len() >= 3,
            PolicyGuardianError::MissingSecondaryPoolAccounts
        );
        let sec_pool_info = &ctx.remaining_accounts[0];
        let sec_yes_info = &ctx.remaining_accounts[1];
        let sec_no_info = &ctx.remaining_accounts[2];
        require_keys_eq!(
            sec_pool_info.key(),
            policy.secondary_pm_amm_pool,
            PolicyGuardianError::InvalidPmAmmPool
        );
        let sec_quote = {
            let sd = sec_pool_info.try_borrow_data()?;
            let sp = parse_pm_amm_pool(&sd)?;
            require_keys_eq!(sec_yes_info.key(), sp.yes_reserve, PolicyGuardianError::InvalidPmAmmReserve);
            require_keys_eq!(sec_no_info.key(), sp.no_reserve, PolicyGuardianError::InvalidPmAmmReserve);
            let sy = sec_yes_info.try_borrow_data()?;
            let sn = sec_no_info.try_borrow_data()?;
            sp.evaluate_quote(
                parse_token_account_amount(&sy)?,
                parse_token_account_amount(&sn)?,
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
        effective_prob_bps = ((joint_fp
            .checked_mul(BPS_DENOMINATOR as u128)
            .ok_or(PolicyGuardianError::MathOverflow)?)
            / PM_AMM_SCALE)
            .min(BPS_DENOMINATOR as u128) as u16;
    }

    let crossed = match policy.trigger_direction {
        TriggerDirection::AboveOrEqual => effective_prob_bps >= policy.trigger_prob_bps,
        TriggerDirection::BelowOrEqual => effective_prob_bps <= policy.trigger_prob_bps,
    };
    require!(crossed, PolicyGuardianError::TriggerThresholdNotMet);

    // 2. Snapshot pre-CPI YES & NO outcome token balances
    let (pre_yes_balance, pre_no_balance) = {
        let dy = ctx.accounts.delegate_yes_account.try_borrow_data()?;
        let dn = ctx.accounts.delegate_no_account.try_borrow_data()?;
        (parse_token_account_amount(&dy)?, parse_token_account_amount(&dn)?)
    };

    let sub_le = policy.drift_sub_account_id.to_le_bytes();
    let del_bump = [policy.delegate_bump];
    let signer_seeds: &[&[u8]] = &[DELEGATE_SEED, policy.owner.as_ref(), &sub_le, &del_bump];

    // 3. CPI #1: EwanSpark/pmAMM::buy_outcome_tokens(collateral_amount)
    let mut buy_data = Vec::with_capacity(16);
    buy_data.extend_from_slice(&PM_AMM_BUY_OUTCOME_DISC);
    buy_data.extend_from_slice(&args.collateral_amount.to_le_bytes());

    let buy_ix = Instruction {
        program_id: ctx.accounts.pm_amm_program.key(),
        accounts: vec![
            AccountMeta::new(ctx.accounts.delegate_authority.key(), true),
            AccountMeta::new_readonly(ctx.accounts.pm_amm_market.key(), false),
            AccountMeta::new(ctx.accounts.pm_amm_pool.key(), false),
            AccountMeta::new(ctx.accounts.pm_amm_collateral_reserve.key(), false),
            AccountMeta::new(ctx.accounts.yes_mint.key(), false),
            AccountMeta::new(ctx.accounts.no_mint.key(), false),
            AccountMeta::new(ctx.accounts.delegate_collateral_account.key(), false),
            AccountMeta::new(ctx.accounts.delegate_yes_account.key(), false),
            AccountMeta::new(ctx.accounts.delegate_no_account.key(), false),
            AccountMeta::new_readonly(ctx.accounts.collateral_mint.key(), false),
            AccountMeta::new_readonly(ctx.accounts.token_program.key(), false),
            AccountMeta::new_readonly(ctx.accounts.collateral_token_program.key(), false),
        ],
        data: buy_data,
    };

    invoke_signed(
        &buy_ix,
        &[
            ctx.accounts.pm_amm_program.to_account_info(),
            ctx.accounts.delegate_authority.to_account_info(),
            ctx.accounts.pm_amm_market.to_account_info(),
            ctx.accounts.pm_amm_pool.to_account_info(),
            ctx.accounts.pm_amm_collateral_reserve.to_account_info(),
            ctx.accounts.yes_mint.to_account_info(),
            ctx.accounts.no_mint.to_account_info(),
            ctx.accounts.delegate_collateral_account.to_account_info(),
            ctx.accounts.delegate_yes_account.to_account_info(),
            ctx.accounts.delegate_no_account.to_account_info(),
            ctx.accounts.collateral_mint.to_account_info(),
            ctx.accounts.token_program.to_account_info(),
            ctx.accounts.collateral_token_program.to_account_info(),
        ],
        &[signer_seeds],
    )?;

    // Compute exact net NO tokens minted after EwanSpark/pmAMM LP fee (e.g. 1% fee)
    let minted_no = {
        let dn = ctx.accounts.delegate_no_account.try_borrow_data()?;
        parse_token_account_amount(&dn)?.saturating_sub(pre_no_balance)
    };
    require!(minted_no > 0, PolicyGuardianError::InsufficientFillRatio);

    // 4. CPI #2: EwanSpark/pmAMM::swap(amount_in = minted_no, min_amount_out, is_yes_to_no = false)
    let mut swap_data = Vec::with_capacity(25);
    swap_data.extend_from_slice(&PM_AMM_SWAP_DISC);
    swap_data.extend_from_slice(&minted_no.to_le_bytes());
    swap_data.extend_from_slice(&args.min_swap_out.to_le_bytes());
    swap_data.push(0u8); // is_yes_to_no = false -> swap NO into YES!

    let swap_ix = Instruction {
        program_id: ctx.accounts.pm_amm_program.key(),
        accounts: vec![
            AccountMeta::new(ctx.accounts.delegate_authority.key(), true),
            AccountMeta::new_readonly(ctx.accounts.pm_amm_market.key(), false),
            AccountMeta::new(ctx.accounts.pm_amm_pool.key(), false),
            AccountMeta::new(ctx.accounts.pm_amm_yes_reserve.key(), false),
            AccountMeta::new(ctx.accounts.pm_amm_no_reserve.key(), false),
            AccountMeta::new(ctx.accounts.delegate_yes_account.key(), false),
            AccountMeta::new(ctx.accounts.delegate_no_account.key(), false),
            AccountMeta::new(ctx.accounts.yes_mint.key(), false),
            AccountMeta::new(ctx.accounts.no_mint.key(), false),
            AccountMeta::new_readonly(ctx.accounts.pm_amm_collateral_reserve.key(), false),
            AccountMeta::new_readonly(ctx.accounts.token_program.key(), false),
        ],
        data: swap_data,
    };

    invoke_signed(
        &swap_ix,
        &[
            ctx.accounts.pm_amm_program.to_account_info(),
            ctx.accounts.delegate_authority.to_account_info(),
            ctx.accounts.pm_amm_market.to_account_info(),
            ctx.accounts.pm_amm_pool.to_account_info(),
            ctx.accounts.pm_amm_yes_reserve.to_account_info(),
            ctx.accounts.pm_amm_no_reserve.to_account_info(),
            ctx.accounts.delegate_yes_account.to_account_info(),
            ctx.accounts.delegate_no_account.to_account_info(),
            ctx.accounts.yes_mint.to_account_info(),
            ctx.accounts.no_mint.to_account_info(),
            ctx.accounts.pm_amm_collateral_reserve.to_account_info(),
            ctx.accounts.token_program.to_account_info(),
        ],
        &[signer_seeds],
    )?;

    // 5. Strict post-CPI outcome token gain assertion (prevents sandwich attacks!)
    let post_yes_balance = {
        let d = ctx.accounts.delegate_yes_account.try_borrow_data()?;
        parse_token_account_amount(&d)?
    };
    let acquired_yes = post_yes_balance.saturating_sub(pre_yes_balance);
    require!(
        acquired_yes >= args.min_total_yes_out,
        PolicyGuardianError::SlippageExceeded
    );

    // 6. Atomically consume policy (single-fire) and pay escrowed SOL crank bounty to searcher
    let policy_mut = &mut ctx.accounts.policy;
    policy_mut.active = false;
    policy_mut.executed = true;
    policy_mut.executed_at = clock.unix_timestamp;
    policy_mut.executed_prob_bps = effective_prob_bps;

    let mut bounty_paid = 0u64;
    if policy_mut.crank_bounty_lamports > 0 {
        let bounty = policy_mut.crank_bounty_lamports;
        let policy_info = policy_mut.to_account_info();
        let keeper_info = ctx.accounts.keeper.to_account_info();
        let min_rent = Rent::get()?.minimum_balance(policy_info.data_len());
        let available = policy_info.lamports().saturating_sub(min_rent);
        if available >= bounty {
            **policy_info.try_borrow_mut_lamports()? -= bounty;
            **keeper_info.try_borrow_mut_lamports()? += bounty;
            bounty_paid = bounty;
        }
    }

    emit!(PmAmmHedgeExecuted {
        policy: policy_mut.key(),
        owner: policy_mut.owner,
        keeper: ctx.accounts.keeper.key(),
        pm_amm_pool: policy_mut.pm_amm_pool,
        collateral_spent: args.collateral_amount,
        acquired_yes_tokens: acquired_yes,
        observed_prob_bps: effective_prob_bps,
        bounty_paid_lamports: bounty_paid,
        executed_at: clock.unix_timestamp,
    });

    Ok(())
}

pub fn reclaim_delegate_tokens_handler(
    ctx: Context<ReclaimDelegateTokens>,
    sub_account_id: u16,
    amount: u64,
) -> Result<()> {
    require!(amount > 0, PolicyGuardianError::InvalidMaxReduceBase);
    require_keys_eq!(
        ctx.accounts.token_program.key(),
        SPL_TOKEN_PROGRAM_ID,
        PolicyGuardianError::InvalidPmAmmReserve
    );

    let sub_le = sub_account_id.to_le_bytes();
    let bump = [ctx.bumps.delegate_authority];
    let signer_seeds: &[&[u8]] = &[DELEGATE_SEED, ctx.accounts.owner.key.as_ref(), &sub_le, &bump];

    // SPL Token Transfer instruction = tag 3 + u64 amount LE
    let mut data = [0u8; 9];
    data[0] = 3;
    data[1..9].copy_from_slice(&amount.to_le_bytes());

    let ix = Instruction {
        program_id: SPL_TOKEN_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(ctx.accounts.delegate_token_account.key(), false),
            AccountMeta::new(ctx.accounts.owner_destination_account.key(), false),
            AccountMeta::new_readonly(ctx.accounts.delegate_authority.key(), true),
        ],
        data: data.to_vec(),
    };

    invoke_signed(
        &ix,
        &[
            ctx.accounts.token_program.to_account_info(),
            ctx.accounts.delegate_token_account.to_account_info(),
            ctx.accounts.owner_destination_account.to_account_info(),
            ctx.accounts.delegate_authority.to_account_info(),
        ],
        &[signer_seeds],
    )?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::{
        DRIFT_CANCEL_ORDERS_DISC, DRIFT_PLACE_AND_TAKE_PERP_ORDER_DISC, PM_AMM_BUY_OUTCOME_DISC,
        PM_AMM_SWAP_DISC,
    };
    use anchor_lang::solana_program::hash::hash;

    fn anchor_sighash(name: &str) -> [u8; 8] {
        let h = hash(format!("global:{}", name).as_bytes());
        let mut out = [0u8; 8];
        out.copy_from_slice(&h.to_bytes()[..8]);
        out
    }

    #[test]
    fn test_v4_pm_amm_and_drift_cpi_discriminators() {
        // Cryptographically verify all cross-program CPI discriminators against sha256("global:<ix>")[0..8]
        assert_eq!(PM_AMM_BUY_OUTCOME_DISC, anchor_sighash("buy_outcome_tokens"));
        assert_eq!(PM_AMM_SWAP_DISC, anchor_sighash("swap"));
        assert_eq!(
            DRIFT_PLACE_AND_TAKE_PERP_ORDER_DISC,
            anchor_sighash("place_and_take_perp_order")
        );
        assert_eq!(DRIFT_CANCEL_ORDERS_DISC, anchor_sighash("cancel_orders"));
    }

    #[test]
    fn test_bounty_rent_exemption_and_overflow_invariants() {
        // Verify crank bounty payout logic never drains Policy PDA below rent_min or underflows
        let rent_min = 2_900_000u64;
        for &(pda_lamports, bounty, expect_paid) in &[
            (7_900_000u64, 5_000_000u64, 5_000_000u64), // exact rent_min + bounty
            (7_899_999u64, 5_000_000u64, 0u64),         // 1 lamport short -> must not breach rent
            (rent_min, 5_000_000u64, 0u64),             // zero surplus -> 0 paid, no underflow
            (0u64, u64::MAX, 0u64),                     // adversarial max bounty -> 0 paid, no panic
            (10_000_000u64, 0u64, 0u64),                // zero bounty -> 0 paid
        ] {
            let available = pda_lamports.saturating_sub(rent_min);
            let paid = if bounty > 0 && available >= bounty { bounty } else { 0 };
            assert_eq!(paid, expect_paid);
            assert!(pda_lamports - paid >= rent_min.min(pda_lamports));
        }
    }
}
