use anchor_lang::prelude::*;

declare_id!("5X4AZ5gpm6fCjngSxYFzizLrnbgRkyypejQwq1MKhpwW");

/// Exact Drift v2 `account:User` discriminator & byte offsets
pub const DRIFT_USER_DISC: [u8; 8] = [159, 117, 95, 227, 239, 151, 58, 236];
pub const DRIFT_USER_LEN: usize = 4376;
pub const USER_AUTHORITY_OFFSET: usize = 8;
pub const USER_DELEGATE_OFFSET: usize = 40;
pub const USER_PERP_POSITIONS_OFFSET: usize = 424;
pub const PERP_POS_BASE_ASSET_OFFSET: usize = 8;
pub const PERP_POS_MARKET_INDEX_OFFSET: usize = 92;

/// Exact Drift v2 `account:PerpMarket` discriminator & oracle offset
pub const DRIFT_PERP_MARKET_DISC: [u8; 8] = [10, 223, 12, 44, 107, 245, 55, 247];
pub const DRIFT_PERP_MARKET_LEN: usize = 128;
pub const PERP_MARKET_ORACLE_PRICE_OFFSET: usize = 72;

/// Exact PREDICT pm-AMM `account:Pool` discriminator & byte length
pub const PM_AMM_POOL_DISC: [u8; 8] = [241, 154, 109, 4, 17, 177, 109, 188];
pub const PM_AMM_POOL_LEN: usize = 228;

/// SPL Token account amount offset
pub const SPL_TOKEN_LEN: usize = 72;
pub const SPL_TOKEN_AMOUNT_OFFSET: usize = 64;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum DriftOrderType {
    Market,
    Limit,
    TriggerMarket,
    TriggerLimit,
    Oracle,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum DriftMarketType {
    Spot,
    Perp,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum DriftPositionDirection {
    Long,
    Short,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum DriftPostOnlyParam {
    None,
    MustPostOnly,
    TryPostOnly,
    Slide,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum DriftOrderTriggerCondition {
    Above,
    Below,
    TriggeredAbove,
    TriggeredBelow,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub struct OrderParams {
    pub order_type: DriftOrderType,
    pub market_type: DriftMarketType,
    pub direction: DriftPositionDirection,
    pub user_order_id: u8,
    pub base_asset_amount: u64,
    pub price: u64,
    pub market_index: u16,
    pub reduce_only: bool,
    pub post_only: DriftPostOnlyParam,
    pub bit_flags: u8,
    pub max_ts: Option<i64>,
    pub trigger_price: Option<u64>,
    pub trigger_condition: DriftOrderTriggerCondition,
    pub oracle_price_offset: Option<i32>,
    pub auction_duration: Option<u8>,
    pub auction_start_price: Option<i64>,
    pub auction_end_price: Option<i64>,
}

#[account]
#[derive(InitSpace)]
pub struct MockDriftState {
    pub admin: Pubkey,
    /// 0 = normal fill, 1 = zero fill, 2 = flip direction, 3 = over-reduce (2x)
    pub mode: u8,
    pub last_fill_price: u64,
    pub last_fill_base: u64,
    pub last_reduce_only: bool,
    pub fill_count: u64,
}

#[program]
pub mod mock_venue {
    use super::*;

    pub fn init_mock_state(ctx: Context<InitMockState>) -> Result<()> {
        let state = &mut ctx.accounts.state;
        state.admin = ctx.accounts.admin.key();
        state.mode = 0;
        state.last_fill_price = 0;
        state.last_fill_base = 0;
        state.last_reduce_only = false;
        state.fill_count = 0;
        Ok(())
    }

    pub fn set_mock_mode(ctx: Context<SetMockMode>, mode: u8) -> Result<()> {
        ctx.accounts.state.mode = mode;
        Ok(())
    }

    pub fn write_mock_drift_user(
        ctx: Context<WriteRawAccount>,
        authority: Pubkey,
        delegate: Pubkey,
        market_index: u16,
        base_asset_amount: i64,
    ) -> Result<()> {
        let mut data = ctx.accounts.target.try_borrow_mut_data()?;
        require!(data.len() >= DRIFT_USER_LEN, MockVenueError::AccountTooSmall);
        data[0..8].copy_from_slice(&DRIFT_USER_DISC);
        data[USER_AUTHORITY_OFFSET..USER_AUTHORITY_OFFSET + 32].copy_from_slice(authority.as_ref());
        data[USER_DELEGATE_OFFSET..USER_DELEGATE_OFFSET + 32].copy_from_slice(delegate.as_ref());
        let pos0 = USER_PERP_POSITIONS_OFFSET;
        data[pos0 + PERP_POS_BASE_ASSET_OFFSET..pos0 + PERP_POS_BASE_ASSET_OFFSET + 8]
            .copy_from_slice(&base_asset_amount.to_le_bytes());
        data[pos0 + PERP_POS_MARKET_INDEX_OFFSET..pos0 + PERP_POS_MARKET_INDEX_OFFSET + 2]
            .copy_from_slice(&market_index.to_le_bytes());
        Ok(())
    }

    pub fn write_mock_drift_user_slot(
        ctx: Context<WriteRawAccount>,
        slot_index: u8,
        market_index: u16,
        base_asset_amount: i64,
    ) -> Result<()> {
        require!(slot_index < 8, MockVenueError::InvalidUserAccount);
        let mut data = ctx.accounts.target.try_borrow_mut_data()?;
        require!(data.len() >= DRIFT_USER_LEN, MockVenueError::AccountTooSmall);
        let pos = USER_PERP_POSITIONS_OFFSET + (slot_index as usize) * 96;
        data[pos + PERP_POS_BASE_ASSET_OFFSET..pos + PERP_POS_BASE_ASSET_OFFSET + 8]
            .copy_from_slice(&base_asset_amount.to_le_bytes());
        data[pos + PERP_POS_MARKET_INDEX_OFFSET..pos + PERP_POS_MARKET_INDEX_OFFSET + 2]
            .copy_from_slice(&market_index.to_le_bytes());
        Ok(())
    }

    pub fn write_mock_pm_amm_pool(
        ctx: Context<WriteRawAccount>,
        yes_reserve: Pubkey,
        no_reserve: Pubkey,
        liquidity_param: u128,
        initial_liquidity: u128,
        creation_time: i64,
        maturity_time: i64,
        is_dynamic: bool,
        total_collateral: u64,
        fee_bps: u16,
    ) -> Result<()> {
        let mut data = ctx.accounts.target.try_borrow_mut_data()?;
        require!(data.len() >= PM_AMM_POOL_LEN, MockVenueError::AccountTooSmall);
        data[0..8].copy_from_slice(&PM_AMM_POOL_DISC);
        data[40..72].copy_from_slice(yes_reserve.as_ref());
        data[72..104].copy_from_slice(no_reserve.as_ref());
        data[168..184].copy_from_slice(&liquidity_param.to_le_bytes());
        data[184..200].copy_from_slice(&initial_liquidity.to_le_bytes());
        data[200..208].copy_from_slice(&creation_time.to_le_bytes());
        data[208..216].copy_from_slice(&maturity_time.to_le_bytes());
        data[216] = if is_dynamic { 1 } else { 0 };
        data[217..225].copy_from_slice(&total_collateral.to_le_bytes());
        data[225..227].copy_from_slice(&fee_bps.to_le_bytes());
        data[227] = 255;
        Ok(())
    }

    pub fn write_mock_token_reserve(ctx: Context<WriteRawAccount>, amount: u64) -> Result<()> {
        let mut data = ctx.accounts.target.try_borrow_mut_data()?;
        require!(data.len() >= SPL_TOKEN_LEN, MockVenueError::AccountTooSmall);
        data[SPL_TOKEN_AMOUNT_OFFSET..SPL_TOKEN_AMOUNT_OFFSET + 8]
            .copy_from_slice(&amount.to_le_bytes());
        Ok(())
    }

    pub fn write_mock_drift_perp_market(
        ctx: Context<WriteRawAccount>,
        last_oracle_price: i64,
    ) -> Result<()> {
        let mut data = ctx.accounts.target.try_borrow_mut_data()?;
        require!(
            data.len() >= DRIFT_PERP_MARKET_LEN,
            MockVenueError::AccountTooSmall
        );
        data[0..8].copy_from_slice(&DRIFT_PERP_MARKET_DISC);
        data[PERP_MARKET_ORACLE_PRICE_OFFSET..PERP_MARKET_ORACLE_PRICE_OFFSET + 8]
            .copy_from_slice(&last_oracle_price.to_le_bytes());
        Ok(())
    }

    /// Mirrors exact Drift v2 `place_and_take_perp_order` discriminator, accounts, and args.
    pub fn place_and_take_perp_order(
        ctx: Context<PlaceAndTake>,
        params: OrderParams,
        _success_condition: Option<u32>,
    ) -> Result<()> {
        require!(params.reduce_only, MockVenueError::NonReduceOnlyOrder);
        require!(
            (params.bit_flags & 0b0000_0001) != 0,
            MockVenueError::ExpectedIocOrder
        );

        let mut user_data = ctx.accounts.user.try_borrow_mut_data()?;
        require!(
            user_data.len() >= DRIFT_USER_LEN && user_data[0..8] == DRIFT_USER_DISC,
            MockVenueError::InvalidUserAccount
        );

        let authority = Pubkey::try_from(&user_data[USER_AUTHORITY_OFFSET..USER_AUTHORITY_OFFSET + 32])
            .map_err(|_| error!(MockVenueError::InvalidUserAccount))?;
        let delegate = Pubkey::try_from(&user_data[USER_DELEGATE_OFFSET..USER_DELEGATE_OFFSET + 32])
            .map_err(|_| error!(MockVenueError::InvalidUserAccount))?;

        let signer_key = ctx.accounts.authority.key();
        require!(
            signer_key == authority || (signer_key == delegate && delegate != Pubkey::default()),
            MockVenueError::UnauthorizedDelegate
        );

        // Find matching perp position slot by params.market_index (supports multi-leg spread CPIs!)
        let mut target_pos = USER_PERP_POSITIONS_OFFSET;
        for i in 0..8usize {
            let p = USER_PERP_POSITIONS_OFFSET + i * 96;
            let idx = u16::from_le_bytes(
                user_data[p + PERP_POS_MARKET_INDEX_OFFSET..p + PERP_POS_MARKET_INDEX_OFFSET + 2]
                    .try_into()
                    .unwrap(),
            );
            let b = i64::from_le_bytes(
                user_data[p + PERP_POS_BASE_ASSET_OFFSET..p + PERP_POS_BASE_ASSET_OFFSET + 8]
                    .try_into()
                    .unwrap(),
            );
            if idx == params.market_index && b != 0 {
                target_pos = p;
                break;
            }
        }
        let current_base = i64::from_le_bytes(
            user_data[target_pos + PERP_POS_BASE_ASSET_OFFSET..target_pos + PERP_POS_BASE_ASSET_OFFSET + 8]
                .try_into()
                .unwrap(),
        );

        let mode = ctx.accounts.state.mode;
        let new_base = match mode {
            0 => {
                // Normal reduce-only fill
                let delta = params.base_asset_amount as i64;
                match params.direction {
                    DriftPositionDirection::Short => (current_base - delta).max(0),
                    DriftPositionDirection::Long => (current_base + delta).min(0),
                }
            }
            1 => current_base,
            2 => -current_base / 2,
            3 => {
                let delta = (params.base_asset_amount as i64).saturating_mul(2);
                match params.direction {
                    DriftPositionDirection::Short => (current_base - delta).max(0),
                    DriftPositionDirection::Long => (current_base + delta).min(0),
                }
            }
            4 => {
                let delta = ((params.base_asset_amount as i64) / 100).max(1);
                match params.direction {
                    DriftPositionDirection::Short => (current_base - delta).max(0),
                    DriftPositionDirection::Long => (current_base + delta).min(0),
                }
            }
            5 => {
                // Adversarial mode 5: partial 20% fill on market_index != 0 (tests SpreadDeltaBreached!)
                let delta = if params.market_index == 0 {
                    params.base_asset_amount as i64
                } else {
                    ((params.base_asset_amount as i64) / 5).max(1)
                };
                match params.direction {
                    DriftPositionDirection::Short => (current_base - delta).max(0),
                    DriftPositionDirection::Long => (current_base + delta).min(0),
                }
            }
            _ => current_base,
        };

        user_data[target_pos + PERP_POS_BASE_ASSET_OFFSET..target_pos + PERP_POS_BASE_ASSET_OFFSET + 8]
            .copy_from_slice(&new_base.to_le_bytes());

        msg!(
            "mock_drift place_and_take_perp_order: mode={} dir={:?} base={} price={} reduce_only={} before={} after={}",
            mode,
            params.direction,
            params.base_asset_amount,
            params.price,
            params.reduce_only,
            current_base,
            new_base
        );

        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitMockState<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + MockDriftState::INIT_SPACE,
        seeds = [b"mock_state"],
        bump,
    )]
    pub state: Account<'info, MockDriftState>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetMockMode<'info> {
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin)]
    pub state: Account<'info, MockDriftState>,
}

#[derive(Accounts)]
pub struct WriteRawAccount<'info> {
    pub admin: Signer<'info>,
    /// CHECK: Raw program-owned test account allocated by the test suite
    #[account(mut, owner = crate::ID)]
    pub target: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct PlaceAndTake<'info> {
    /// Read-only state (matches real Drift v2 `PlaceAndTake.state` read-only meta)
    pub state: Account<'info, MockDriftState>,
    /// CHECK: Binary-exact Drift User test account
    #[account(mut)]
    pub user: UncheckedAccount<'info>,
    /// CHECK: Mock UserStats account
    #[account(mut)]
    pub user_stats: UncheckedAccount<'info>,
    pub authority: Signer<'info>,
}

#[error_code]
pub enum MockVenueError {
    #[msg("Target account too small")]
    AccountTooSmall,
    #[msg("Invalid Drift User account")]
    InvalidUserAccount,
    #[msg("Signer is neither authority nor delegate")]
    UnauthorizedDelegate,
    #[msg("Order must be reduce_only")]
    NonReduceOnlyOrder,
    #[msg("Order must be IOC")]
    ExpectedIocOrder,
}
