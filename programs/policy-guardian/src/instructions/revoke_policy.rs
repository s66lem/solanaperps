use anchor_lang::prelude::*;

use crate::constants::POLICY_SEED;
use crate::state::{PolicyRevoked, ProtectionPolicy};

#[derive(Accounts)]
pub struct RevokePolicy<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        mut,
        has_one = owner,
        close = owner,
        seeds = [
            POLICY_SEED,
            owner.key().as_ref(),
            &policy.drift_sub_account_id.to_le_bytes(),
            &policy.perp_market_index.to_le_bytes(),
            &[policy.tranche_id],
        ],
        bump = policy.bump,
    )]
    pub policy: Account<'info, ProtectionPolicy>,
}

pub fn handler(ctx: Context<RevokePolicy>) -> Result<()> {
    let clock = Clock::get()?;
    let policy = &ctx.accounts.policy;

    emit!(PolicyRevoked {
        policy: policy.key(),
        owner: policy.owner,
        drift_sub_account_id: policy.drift_sub_account_id,
        perp_market_index: policy.perp_market_index,
        tranche_id: policy.tranche_id,
        was_executed: policy.executed,
        revoked_at: clock.unix_timestamp,
    });

    Ok(())
}
