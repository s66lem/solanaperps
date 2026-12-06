use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};

use crate::constants::{
    BPS_DENOMINATOR, DRIFT_CANCEL_ORDERS_DISC, DRIFT_PERP_MARKET_DISC,
    DRIFT_PLACE_AND_TAKE_PERP_ORDER_DISC,
};
use crate::errors::PolicyGuardianError;

/// Anchor discriminator for Drift `User` account: `sha256("account:User")[0..8]`
pub const DRIFT_USER_DISC: [u8; 8] = [159, 117, 95, 227, 239, 151, 58, 236];

/// Byte layout offsets inside Drift v2 `#[repr(C)] User` (4376 bytes total including 8-byte disc)
pub const USER_MIN_LEN: usize = 4376;
pub const USER_AUTHORITY_OFFSET: usize = 8;
pub const USER_DELEGATE_OFFSET: usize = 40;
/// 8 (disc) + 32 (authority) + 32 (delegate) + 32 (name) + 8 * 40 (spot_positions) = 424
pub const USER_PERP_POSITIONS_OFFSET: usize = 424;
pub const PERP_POSITIONS_COUNT: usize = 8;
pub const PERP_POSITION_SIZE: usize = 96;
pub const PERP_POS_BASE_ASSET_OFFSET: usize = 8;
pub const PERP_POS_MARKET_INDEX_OFFSET: usize = 92;

/// Byte layout offsets inside Drift v2 `#[repr(C)] PerpMarket`:
/// 0..8: disc, 8..40: pubkey, 40..72: amm.oracle, 72..80: amm.historical_oracle_data.last_oracle_price (i64)
pub const PERP_MARKET_MIN_LEN: usize = 120;
pub const PERP_MARKET_ORACLE_PRICE_OFFSET: usize = 72;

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

/// Exact Borsh mirror of Drift v2 `state::order_params::OrderParams`
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub struct DriftOrderParams {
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

/// Immediate-or-Cancel bit flag in Drift `OrderParams.bit_flags`
pub const DRIFT_IOC_BIT_FLAG: u8 = 0b0000_0001;

/// `PlaceAndTakeOrderSuccessCondition::PartialFill = 1`
pub const DRIFT_SUCCESS_CONDITION_PARTIAL_FILL: u32 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DriftUserSnapshot {
    pub authority: Pubkey,
    pub delegate: Pubkey,
    pub perp_base_asset_amount: i64,
}

/// Parse authority, delegate, and target market's `base_asset_amount` from raw Drift `User` bytes.
pub fn parse_drift_user_position(
    data: &[u8],
    perp_market_index: u16,
) -> Result<DriftUserSnapshot> {
    require!(
        data.len() >= USER_MIN_LEN,
        PolicyGuardianError::InvalidDriftUserAccountData
    );
    require!(
        data[0..8] == DRIFT_USER_DISC,
        PolicyGuardianError::InvalidDriftUserAccountData
    );

    let authority = Pubkey::try_from(&data[USER_AUTHORITY_OFFSET..USER_AUTHORITY_OFFSET + 32])
        .map_err(|_| error!(PolicyGuardianError::InvalidDriftUserAccountData))?;
    let delegate = Pubkey::try_from(&data[USER_DELEGATE_OFFSET..USER_DELEGATE_OFFSET + 32])
        .map_err(|_| error!(PolicyGuardianError::InvalidDriftUserAccountData))?;

    let mut base_asset_amount: i64 = 0;
    for i in 0..PERP_POSITIONS_COUNT {
        let pos_start = USER_PERP_POSITIONS_OFFSET + i * PERP_POSITION_SIZE;
        let mkt_idx = u16::from_le_bytes(
            data[pos_start + PERP_POS_MARKET_INDEX_OFFSET
                ..pos_start + PERP_POS_MARKET_INDEX_OFFSET + 2]
                .try_into()
                .map_err(|_| error!(PolicyGuardianError::InvalidDriftUserAccountData))?,
        );
        let base = i64::from_le_bytes(
            data[pos_start + PERP_POS_BASE_ASSET_OFFSET
                ..pos_start + PERP_POS_BASE_ASSET_OFFSET + 8]
                .try_into()
                .map_err(|_| error!(PolicyGuardianError::InvalidDriftUserAccountData))?,
        );
        if mkt_idx == perp_market_index && base != 0 {
            base_asset_amount = base;
            break;
        }
    }

    Ok(DriftUserSnapshot {
        authority,
        delegate,
        perp_base_asset_amount: base_asset_amount,
    })
}

/// Read on-chain `amm.historical_oracle_data.last_oracle_price` (PRICE_PRECISION = 1e6)
/// from Drift v2 `PerpMarket` account bytes. Eliminates keeper-spoofable oracle hints (Audit C1).
pub fn parse_drift_perp_market_oracle_price(data: &[u8]) -> Result<u64> {
    require!(
        data.len() >= PERP_MARKET_MIN_LEN,
        PolicyGuardianError::InvalidDriftPerpMarket
    );
    require!(
        data[0..8] == DRIFT_PERP_MARKET_DISC,
        PolicyGuardianError::InvalidDriftPerpMarket
    );
    let raw_price = i64::from_le_bytes(
        data[PERP_MARKET_ORACLE_PRICE_OFFSET..PERP_MARKET_ORACLE_PRICE_OFFSET + 8]
            .try_into()
            .map_err(|_| error!(PolicyGuardianError::InvalidDriftPerpMarket))?,
    );
    require!(raw_price > 0, PolicyGuardianError::InvalidDriftPerpMarket);
    Ok(raw_price as u64)
}

/// Validate `limit_price` strictly against the ON-CHAIN Drift PerpMarket oracle price
/// (`reference_price > 0` mandatory!) and policy hard price bounds.
pub fn validate_limit_price(
    direction: DriftPositionDirection,
    limit_price: u64,
    onchain_oracle_price: u64,
    max_slippage_bps: u16,
    min_exec_price: u64,
    max_exec_price: u64,
) -> Result<()> {
    require!(
        limit_price > 0 && onchain_oracle_price > 0,
        PolicyGuardianError::SlippageExceeded
    );

    match direction {
        DriftPositionDirection::Short => {
            if min_exec_price > 0 {
                require!(
                    limit_price >= min_exec_price,
                    PolicyGuardianError::SlippageExceeded
                );
            }
            let min_allowed = (onchain_oracle_price as u128)
                .checked_mul((BPS_DENOMINATOR - max_slippage_bps as u64) as u128)
                .ok_or(PolicyGuardianError::MathOverflow)?
                / (BPS_DENOMINATOR as u128);
            require!(
                (limit_price as u128) >= min_allowed,
                PolicyGuardianError::SlippageExceeded
            );
        }
        DriftPositionDirection::Long => {
            if max_exec_price > 0 {
                require!(
                    limit_price <= max_exec_price,
                    PolicyGuardianError::SlippageExceeded
                );
            }
            let max_allowed = (onchain_oracle_price as u128)
                .checked_mul((BPS_DENOMINATOR + max_slippage_bps as u64) as u128)
                .ok_or(PolicyGuardianError::MathOverflow)?
                / (BPS_DENOMINATOR as u128);
            require!(
                (limit_price as u128) <= max_allowed,
                PolicyGuardianError::SlippageExceeded
            );
        }
    }

    Ok(())
}

/// Build the raw Solana CPI `Instruction` for Drift v2 `place_and_take_perp_order`.
/// Hardcodes `reduce_only = true`, `post_only = None`, and `IOC` bit flag.
pub fn build_place_and_take_reduce_only_ix(
    drift_program_id: Pubkey,
    drift_state: Pubkey,
    drift_user: Pubkey,
    drift_user_stats: Pubkey,
    delegate_authority: Pubkey,
    remaining_accounts: &[AccountInfo],
    perp_market_index: u16,
    direction: DriftPositionDirection,
    base_asset_amount: u64,
    limit_price: u64,
    success_condition: Option<u32>,
) -> Result<Instruction> {
    let params = DriftOrderParams {
        order_type: DriftOrderType::Limit,
        market_type: DriftMarketType::Perp,
        direction,
        user_order_id: 0,
        base_asset_amount,
        price: limit_price,
        market_index: perp_market_index,
        reduce_only: true,
        post_only: DriftPostOnlyParam::None,
        bit_flags: DRIFT_IOC_BIT_FLAG,
        max_ts: None,
        trigger_price: None,
        trigger_condition: DriftOrderTriggerCondition::Above,
        oracle_price_offset: None,
        auction_duration: None,
        auction_start_price: None,
        auction_end_price: None,
    };

    let mut data = Vec::with_capacity(64);
    data.extend_from_slice(&DRIFT_PLACE_AND_TAKE_PERP_ORDER_DISC);
    params
        .serialize(&mut data)
        .map_err(|_| error!(PolicyGuardianError::InvalidDriftUserAccountData))?;
    success_condition
        .serialize(&mut data)
        .map_err(|_| error!(PolicyGuardianError::InvalidDriftUserAccountData))?;

    let mut metas = Vec::with_capacity(4 + remaining_accounts.len());
    metas.push(AccountMeta::new_readonly(drift_state, false));
    metas.push(AccountMeta::new(drift_user, false));
    metas.push(AccountMeta::new(drift_user_stats, false));
    metas.push(AccountMeta::new_readonly(delegate_authority, true));

    for acc in remaining_accounts {
        metas.push(AccountMeta {
            pubkey: *acc.key,
            is_signer: acc.is_signer,
            is_writable: acc.is_writable,
        });
    }

    Ok(Instruction {
        program_id: drift_program_id,
        accounts: metas,
        data,
    })
}

/// Build Drift v2 `cancel_orders(Some(Perp), Some(market_index), Some(rebuilding_direction))`
/// for atomic Re-Entry Lockout: cancels resting bids/asks that would refill exposure after a cut.
pub fn build_cancel_perp_orders_ix(
    drift_program_id: Pubkey,
    drift_state: Pubkey,
    drift_user: Pubkey,
    delegate_authority: Pubkey,
    remaining_accounts: &[AccountInfo],
    perp_market_index: u16,
    rebuilding_direction: DriftPositionDirection,
) -> Result<Instruction> {
    let mut data = Vec::with_capacity(16);
    data.extend_from_slice(&DRIFT_CANCEL_ORDERS_DISC);
    Some(DriftMarketType::Perp)
        .serialize(&mut data)
        .map_err(|_| error!(PolicyGuardianError::InvalidDriftUserAccountData))?;
    Some(perp_market_index)
        .serialize(&mut data)
        .map_err(|_| error!(PolicyGuardianError::InvalidDriftUserAccountData))?;
    Some(rebuilding_direction)
        .serialize(&mut data)
        .map_err(|_| error!(PolicyGuardianError::InvalidDriftUserAccountData))?;

    let mut metas = Vec::with_capacity(3 + remaining_accounts.len());
    metas.push(AccountMeta::new_readonly(drift_state, false));
    metas.push(AccountMeta::new(drift_user, false));
    metas.push(AccountMeta::new_readonly(delegate_authority, true));
    for acc in remaining_accounts {
        metas.push(AccountMeta {
            pubkey: *acc.key,
            is_signer: acc.is_signer,
            is_writable: acc.is_writable,
        });
    }

    Ok(Instruction {
        program_id: drift_program_id,
        accounts: metas,
        data,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_drift_user_position_roundtrip() {
        let mut buf = vec![0u8; USER_MIN_LEN];
        buf[0..8].copy_from_slice(&DRIFT_USER_DISC);

        let owner = Pubkey::new_unique();
        let delegate = Pubkey::new_unique();
        buf[USER_AUTHORITY_OFFSET..USER_AUTHORITY_OFFSET + 32].copy_from_slice(owner.as_ref());
        buf[USER_DELEGATE_OFFSET..USER_DELEGATE_OFFSET + 32].copy_from_slice(delegate.as_ref());

        let pos2 = USER_PERP_POSITIONS_OFFSET + 2 * PERP_POSITION_SIZE;
        buf[pos2 + PERP_POS_BASE_ASSET_OFFSET..pos2 + PERP_POS_BASE_ASSET_OFFSET + 8]
            .copy_from_slice(&5_000_000_000i64.to_le_bytes());
        buf[pos2 + PERP_POS_MARKET_INDEX_OFFSET..pos2 + PERP_POS_MARKET_INDEX_OFFSET + 2]
            .copy_from_slice(&0u16.to_le_bytes());

        let snap = parse_drift_user_position(&buf, 0).unwrap();
        assert_eq!(snap.authority, owner);
        assert_eq!(snap.delegate, delegate);
        assert_eq!(snap.perp_base_asset_amount, 5_000_000_000);
    }

    #[test]
    fn test_parse_perp_market_oracle_and_reject_zero() {
        let mut buf = vec![0u8; PERP_MARKET_MIN_LEN];
        buf[0..8].copy_from_slice(&DRIFT_PERP_MARKET_DISC);
        buf[PERP_MARKET_ORACLE_PRICE_OFFSET..PERP_MARKET_ORACLE_PRICE_OFFSET + 8]
            .copy_from_slice(&150_000_000i64.to_le_bytes());
        assert_eq!(parse_drift_perp_market_oracle_price(&buf).unwrap(), 150_000_000);

        // Zero oracle rejected
        buf[PERP_MARKET_ORACLE_PRICE_OFFSET..PERP_MARKET_ORACLE_PRICE_OFFSET + 8]
            .copy_from_slice(&0i64.to_le_bytes());
        assert!(parse_drift_perp_market_oracle_price(&buf).is_err());
    }

    #[test]
    fn test_validate_limit_price_rejects_zero_oracle() {
        assert!(validate_limit_price(
            DriftPositionDirection::Short,
            147_000_000,
            0,
            200,
            0,
            0,
        )
        .is_err());
        assert!(validate_limit_price(
            DriftPositionDirection::Short,
            147_000_000,
            150_000_000,
            200,
            140_000_000,
            0,
        )
        .is_ok());
        assert!(validate_limit_price(
            DriftPositionDirection::Short,
            146_990_000,
            150_000_000,
            200,
            140_000_000,
            0,
        )
        .is_err());
    }

    #[test]
    fn test_validate_limit_price_adversarial_long_and_bounds() {
        // Closing a Short (buying Long) at oracle $150 with 2% max slippage -> max_allowed = $153.00
        assert!(validate_limit_price(
            DriftPositionDirection::Long,
            153_000_000,
            150_000_000,
            200,
            0,
            155_000_000,
        )
        .is_ok());
        // Exceeding 2% slippage rejected
        assert!(validate_limit_price(
            DriftPositionDirection::Long,
            153_000_001,
            150_000_000,
            200,
            0,
            155_000_000,
        )
        .is_err());
        // Exceeding hard max_exec_price ceiling rejected even if within slippage
        assert!(validate_limit_price(
            DriftPositionDirection::Long,
            152_000_000,
            150_000_000,
            200,
            0,
            151_500_000,
        )
        .is_err());
        // Short hard floor rejected even if within slippage
        assert!(validate_limit_price(
            DriftPositionDirection::Short,
            148_000_000,
            150_000_000,
            200,
            149_000_000,
            0,
        )
        .is_err());
    }
}
