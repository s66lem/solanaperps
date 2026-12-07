use anchor_lang::prelude::*;

pub mod constants;
pub mod drift;
pub mod errors;
pub mod instructions;
pub mod pm_amm;
pub mod state;

use instructions::*;

declare_id!("EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc");

#[program]
pub mod policy_guardian {
    use super::*;

    /// Register a bounded, single-fire protection policy tranche for a Drift subaccount + perp market,
    /// bound to an on-chain PREDICT pm-AMM pool with non-zero probability, collateral, and Gaussian depth gates.
    pub fn register_policy(
        ctx: Context<RegisterPolicy>,
        args: RegisterPolicyArgs,
    ) -> Result<()> {
        instructions::register_policy::handler(ctx, args)
    }

    /// Two-phase anti-flash-loan arming step: verifies live PREDICT pm-AMM odds + Gaussian depth
    /// (and optional 2-pool Gaussian Copula Phi_2(z1, z2; rho) via remaining_accounts)
    /// and stamps `armed_slot` so single-tx reserve manipulation cannot fire `execute_protection`.
    pub fn arm_protection<'info>(
        ctx: Context<'_, '_, '_, 'info, ArmProtection<'info>>,
    ) -> Result<()> {
        instructions::arm_protection::handler(ctx)
    }

    /// Execute delegated reduce-only exposure reduction on Drift after re-verifying on-chain
    /// PREDICT pm-AMM probability, Gaussian quote depth V(P), dynamic liquidity clock, and on-chain
    /// Drift PerpMarket oracle slippage cap; asserts exposure strictly decreased and consumes policy atomically.
    pub fn execute_protection<'info>(
        ctx: Context<'_, '_, '_, 'info, ExecuteProtection<'info>>,
        args: ExecuteProtectionArgs,
    ) -> Result<()> {
        instructions::execute_protection::handler(ctx, args)
    }

    /// Single-transaction user revoke: disables and closes the policy PDA, returning rent to owner.
    /// Pair in the same tx with Drift `update_user_delegate(sub_account_id, Pubkey::default())`.
    pub fn revoke_policy(ctx: Context<RevokePolicy>) -> Result<()> {
        instructions::revoke_policy::handler(ctx)
    }

    /// Additive V3: Register an atomic 2-leg ratio-locked spread exit policy (e.g. +SOL / -ETH).
    pub fn register_spread_policy(
        ctx: Context<RegisterSpreadPolicy>,
        args: RegisterSpreadPolicyArgs,
    ) -> Result<()> {
        instructions::spread_policy::register_handler(ctx, args)
    }

    /// Additive V3: Execute both reduce-only IOC legs in one Solana tx, reverting BOTH fills
    /// atomically (`SpreadDeltaBreached`) if partial fills break residual dollar-delta tolerance.
    pub fn execute_spread_protection<'info>(
        ctx: Context<'_, '_, '_, 'info, ExecuteSpreadProtection<'info>>,
        args: ExecuteSpreadProtectionArgs,
    ) -> Result<()> {
        instructions::spread_policy::execute_handler(ctx, args)
    }

    /// Additive V3: Close SpreadPolicy PDA and reclaim rent to owner.
    pub fn revoke_spread_policy(ctx: Context<RevokeSpreadPolicy>) -> Result<()> {
        instructions::spread_policy::revoke_handler(ctx)
    }

    /// Additive V4: Permissionless atomic CPI directly into PREDICT Spark `EwanSpark/pmAMM`
    /// (`buy_outcome_tokens` + `swap` NO->YES) gated by on-chain Gaussian depth + 2-Pool Copula +
    /// post-CPI `min_total_yes_out` assertion + atomic escrowed SOL crank bounty payout.
    pub fn execute_pm_amm_auto_hedge<'info>(
        ctx: Context<'_, '_, '_, 'info, ExecutePmAmmAutoHedge<'info>>,
        args: ExecutePmAmmHedgeArgs,
    ) -> Result<()> {
        instructions::pm_amm_hedge::execute_hedge_handler(ctx, args)
    }

    /// Additive V4: Owner-only 1-click withdrawal of any acquired YES outcome tokens or unspent
    /// collateral from their Delegate PDA token accounts back to owner's wallet.
    pub fn reclaim_delegate_tokens(
        ctx: Context<ReclaimDelegateTokens>,
        sub_account_id: u16,
        amount: u64,
    ) -> Result<()> {
        instructions::pm_amm_hedge::reclaim_delegate_tokens_handler(ctx, sub_account_id, amount)
    }
}
