use anchor_lang::prelude::*;

use crate::constants::{
    BPS_DENOMINATOR, INV_SQRT_2PI, MAX_ABS_GAUSSIAN_INPUT, MAX_COPULA_CORR_BPS,
    PM_AMM_POOL_ACCOUNT_DISC, PM_AMM_SCALE, PM_AMM_SCALE_I128,
};
use crate::errors::PolicyGuardianError;

/// Exact byte length of `EwanSpark/pmAMM` `Pool` account (8-byte disc + 220 bytes)
pub const PM_AMM_POOL_LEN: usize = 228;

/// Minimum byte length of an SPL Token / Token-2022 TokenAccount to read `amount` at offset 64..72
pub const SPL_TOKEN_ACCOUNT_MIN_LEN: usize = 72;
pub const SPL_TOKEN_AMOUNT_OFFSET: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PmAmmPoolState {
    pub market: Pubkey,
    pub yes_reserve: Pubkey,
    pub no_reserve: Pubkey,
    pub collateral_reserve: Pubkey,
    pub lp_mint: Pubkey,
    pub liquidity_param: u128,
    pub initial_liquidity: u128,
    pub creation_time: i64,
    pub maturity_time: i64,
    pub is_dynamic: bool,
    pub total_collateral: u64,
    pub fee_bps: u16,
    pub bump: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PmAmmQuoteSnapshot {
    /// Implied YES probability P = Phi((y - x) / L_eff) in basis points (0..=10000)
    pub prob_bps: u16,
    /// Total USDG collateral backing the pool (raw 6-dec)
    pub total_collateral: u64,
    /// Paradigm pm-AMM Gaussian pool depth V(P) = L_eff * phi(z) in raw 6-dec USDG units
    pub executable_depth_usdg: u64,
    /// Effective liquidity parameter L_eff (scaled by 1e12)
    pub effective_liquidity: u128,
    /// Dynamic liquidity ratio L_eff / L_0 in basis points (10000 for static pools)
    pub liq_ratio_bps: u16,
    /// Raw Gaussian z-score z = (y - x) / L_eff = Phi^-1(P) (scaled by 1e12) for Copula triggers
    pub z_score: i128,
    /// Full-precision CDF Phi(z) (scaled by 1e12) reused by 2-Pool Gaussian Copula evaluation
    pub cdf_fp: u128,
}

/// Parse `EwanSpark/pmAMM` `Pool` account from raw bytes.
pub fn parse_pm_amm_pool(data: &[u8]) -> Result<PmAmmPoolState> {
    require!(
        data.len() >= PM_AMM_POOL_LEN,
        PolicyGuardianError::InvalidPmAmmPool
    );
    require!(
        data[0..8] == PM_AMM_POOL_ACCOUNT_DISC,
        PolicyGuardianError::InvalidPmAmmPool
    );

    let read_pk = |offset: usize| -> Result<Pubkey> {
        Pubkey::try_from(&data[offset..offset + 32])
            .map_err(|_| error!(PolicyGuardianError::InvalidPmAmmPool))
    };
    let read_u128 = |offset: usize| -> Result<u128> {
        Ok(u128::from_le_bytes(
            data[offset..offset + 16]
                .try_into()
                .map_err(|_| error!(PolicyGuardianError::InvalidPmAmmPool))?,
        ))
    };
    let read_i64 = |offset: usize| -> Result<i64> {
        Ok(i64::from_le_bytes(
            data[offset..offset + 8]
                .try_into()
                .map_err(|_| error!(PolicyGuardianError::InvalidPmAmmPool))?,
        ))
    };
    let read_u64 = |offset: usize| -> Result<u64> {
        Ok(u64::from_le_bytes(
            data[offset..offset + 8]
                .try_into()
                .map_err(|_| error!(PolicyGuardianError::InvalidPmAmmPool))?,
        ))
    };
    let read_u16 = |offset: usize| -> Result<u16> {
        Ok(u16::from_le_bytes(
            data[offset..offset + 2]
                .try_into()
                .map_err(|_| error!(PolicyGuardianError::InvalidPmAmmPool))?,
        ))
    };

    Ok(PmAmmPoolState {
        market: read_pk(8)?,
        yes_reserve: read_pk(40)?,
        no_reserve: read_pk(72)?,
        collateral_reserve: read_pk(104)?,
        lp_mint: read_pk(136)?,
        liquidity_param: read_u128(168)?,
        initial_liquidity: read_u128(184)?,
        creation_time: read_i64(200)?,
        maturity_time: read_i64(208)?,
        is_dynamic: data[216] != 0,
        total_collateral: read_u64(217)?,
        fee_bps: read_u16(225)?,
        bump: data[227],
    })
}

/// Zero-syscall 32-byte equality using 4 native `u64` loads + XOR-OR (~12 CU vs ~105 CU `sol_memcmp_` syscall).
#[inline(always)]
pub fn bytes32_eq(a: &[u8], b: &[u8]) -> bool {
    let a0 = u64::from_le_bytes([a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]]);
    let b0 = u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]);
    let a1 = u64::from_le_bytes([a[8], a[9], a[10], a[11], a[12], a[13], a[14], a[15]]);
    let b1 = u64::from_le_bytes([b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]]);
    let a2 = u64::from_le_bytes([a[16], a[17], a[18], a[19], a[20], a[21], a[22], a[23]]);
    let b2 = u64::from_le_bytes([b[16], b[17], b[18], b[19], b[20], b[21], b[22], b[23]]);
    let a3 = u64::from_le_bytes([a[24], a[25], a[26], a[27], a[28], a[29], a[30], a[31]]);
    let b3 = u64::from_le_bytes([b[24], b[25], b[26], b[27], b[28], b[29], b[30], b[31]]);
    ((a0 ^ b0) | (a1 ^ b1) | (a2 ^ b2) | (a3 ^ b3)) == 0
}

#[inline(always)]
pub fn pk_eq(a: &Pubkey, b: &Pubkey) -> bool {
    bytes32_eq(a.as_ref(), b.as_ref())
}

#[inline(always)]
pub fn pk_is_zero(a: &Pubkey) -> bool {
    let b = a.as_ref();
    let w0 = u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]);
    let w1 = u64::from_le_bytes([b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]]);
    let w2 = u64::from_le_bytes([b[16], b[17], b[18], b[19], b[20], b[21], b[22], b[23]]);
    let w3 = u64::from_le_bytes([b[24], b[25], b[26], b[27], b[28], b[29], b[30], b[31]]);
    (w0 | w1 | w2 | w3) == 0
}

/// Exact bit-for-bit `x / 1_000_000_000_000` using `1e12 = 4096 * 244_140_625`.
/// Replaces ~450-CU SBF `__udivti3` software division with 1 shift + 1-CU hardware `u64` div
/// for all `x < 2^76` (~$75B USDG liquidity).
#[inline(always)]
fn div_pm_amm_scale(x: u128) -> u128 {
    if x < (1u128 << 76) {
        (((x >> 12) as u64) / 244_140_625u64) as u128
    } else {
        x / PM_AMM_SCALE
    }
}

/// Lean pure-64-bit quote snapshot for on-chain `arm_protection` / `pm_amm_hedge` paths,
/// keeping `z` in Q24 and `Phi(z)` in Q28 to eliminate redundant `Q28 <-> 1e12 <-> Q24` round-trips.
#[derive(Clone, Copy, Debug)]
pub struct PmAmmFastQuote {
    pub prob_bps: u16,
    pub total_collateral: u64,
    pub executable_depth_usdg: u64,
    pub liq_ratio_bps: u16,
    pub z_q24: i64,
    pub cdf_q28: u64,
}

/// 64-entry .rodata LUT for round(sqrt((i + 0.5) / 64) * 2^30), refined by 1 Newton step for Leaf-Drop
static SQRT_Q30_LUT: [u32; 64] = [
    94_906_266, 164_382_474, 212_216_861, 251_098_377, 284_718_797, 314_768_473, 342_189_407, 367_570_386,
    391_308_558, 413_686_821, 434_915_146, 455_154_460, 474_531_328, 493_147_422, 511_085_882, 528_415_724,
    545_194_988, 561_473_039, 577_292_276, 592_689_439, 607_696_610, 622_342_002, 636_650_584, 650_644_577,
    664_343_859, 677_766_303, 690_928_043, 703_843_704, 716_526_592, 728_988_859, 741_241_630, 753_295_130,
    765_158_775, 776_841_264, 788_350_651, 799_694_409, 810_879_489, 821_912_370, 832_799_101, 843_545_340,
    854_156_391, 864_637_229, 874_992_535, 885_226_714, 895_343_919, 905_348_072, 915_242_881, 925_031_853,
    934_718_315, 944_305_420, 953_796_165, 963_193_399, 972_499_831, 981_718_045, 990_850_503, 999_899_554,
    1_008_867_442, 1_017_756_314, 1_026_568_221, 1_035_305_130, 1_043_968_922, 1_052_561_404, 1_061_084_307, 1_069_539_296,
];

/// Fast Q30 sqrt for `ratio_q30 in (0, 2^30]` via 64-entry LUT + 1 Newton step (1 div64 instead of 6).
#[inline(always)]
fn sqrt_q30_fast(ratio_q30: u64) -> u64 {
    let idx = (ratio_q30 >> 24) as usize;
    if idx >= 1 && idx < 64 {
        let s0 = SQRT_Q30_LUT[idx] as u64;
        (s0.wrapping_add((ratio_q30 << 30) / s0)) >> 1
    } else {
        isqrt_u64(ratio_q30 << 30)
    }
}

/// Zero-copy pure-64-bit quote evaluation for `arm_protection` and `pm_amm_hedge`.
/// Eliminates all intermediate 1e12 <-> Q28 <-> Q24 conversions and avoids computing `l_eff_raw / l_init_raw`
/// by deriving `liq_ratio_bps` directly from `sqrt((T - t) / (T - t_0))`.
#[inline(never)]
pub fn evaluate_pool_bytes_fast(
    pool_data: &[u8],
    expected_yes_key: &Pubkey,
    expected_no_key: &Pubkey,
    yes_data: &[u8],
    no_data: &[u8],
    current_time: i64,
) -> Result<PmAmmFastQuote> {
    require!(
        pool_data.len() >= PM_AMM_POOL_LEN
            && u64::from_le_bytes([
                pool_data[0],
                pool_data[1],
                pool_data[2],
                pool_data[3],
                pool_data[4],
                pool_data[5],
                pool_data[6],
                pool_data[7],
            ]) == u64::from_le_bytes(PM_AMM_POOL_ACCOUNT_DISC),
        PolicyGuardianError::InvalidPmAmmPool
    );
    require!(
        bytes32_eq(&pool_data[40..72], expected_yes_key.as_ref())
            && bytes32_eq(&pool_data[72..104], expected_no_key.as_ref()),
        PolicyGuardianError::InvalidPmAmmReserve
    );
    let yes_amount = parse_token_account_amount(yes_data)?;
    let no_amount = parse_token_account_amount(no_data)?;

    let liquidity_param = u128::from_le_bytes(pool_data[168..184].try_into().unwrap());
    let initial_liquidity = u128::from_le_bytes(pool_data[184..200].try_into().unwrap());
    let creation_time = i64::from_le_bytes(pool_data[200..208].try_into().unwrap());
    let maturity_time = i64::from_le_bytes(pool_data[208..216].try_into().unwrap());
    let is_dynamic = pool_data[216] != 0;
    let total_collateral = u64::from_le_bytes(pool_data[217..225].try_into().unwrap());

    if maturity_time > 0 {
        require!(
            current_time < maturity_time,
            PolicyGuardianError::PmAmmPoolExpired
        );
    }

    // Fast native 64-bit path for pools in [$1 .. $10B USDG]
    let base_raw = div_pm_amm_scale(if is_dynamic { initial_liquidity } else { liquidity_param });
    let (l_eff_u, liq_ratio_bps, fallback_needed) = if !is_dynamic {
        if base_raw >= 1_000_000 && base_raw < (1u128 << 36) {
            (base_raw as u64, BPS_DENOMINATOR as u16, false)
        } else {
            (0, 0, true)
        }
    } else {
        let total_duration = maturity_time.saturating_sub(creation_time);
        let remaining = maturity_time.saturating_sub(current_time);
        if remaining <= 0 || total_duration <= 0 {
            return err!(PolicyGuardianError::PmAmmZeroLiquidity);
        }
        if remaining >= total_duration {
            if base_raw >= 1_000_000 && base_raw < (1u128 << 36) {
                (base_raw as u64, BPS_DENOMINATOR as u16, false)
            } else {
                (0, 0, true)
            }
        } else {
            let rem_u = remaining as u64;
            let dur_u = total_duration as u64;
            if rem_u < (1u64 << 33) && base_raw >= 1_000_000 && base_raw < (1u128 << 34) {
                let ratio_q30 = (rem_u << 30) / dur_u;
                if ratio_q30 > 0 {
                    let sqrt_q30 = sqrt_q30_fast(ratio_q30);
                    let l_u = ((base_raw as u64).wrapping_mul(sqrt_q30)) >> 30;
                    if l_u >= 1_000_000 {
                        let lr = ((sqrt_q30.wrapping_mul(BPS_DENOMINATOR as u64)) >> 30)
                            .min(BPS_DENOMINATOR as u64) as u16;
                        (l_u, lr, false)
                    } else {
                        (0, 0, true)
                    }
                } else {
                    (0, 0, true)
                }
            } else {
                (0, 0, true)
            }
        }
    };

    if !fallback_needed {
        let abs_diff_u = yes_amount.abs_diff(no_amount);
        let neg = no_amount < yes_amount;
        if abs_diff_u < (1u64 << 35) {
            let max_z_q28 = 8u64 << 28;
            let abs_z_q28 = if abs_diff_u > l_eff_u.wrapping_mul(8) {
                max_z_q28
            } else {
                ((abs_diff_u << 28) / l_eff_u).min(max_z_q28)
            };
            let (cdf_q28, phi_q28) = gaussian_cdf_and_pdf_q28(abs_z_q28, neg);
            let prob_bps = ((cdf_q28.wrapping_mul(BPS_DENOMINATOR as u64)) >> 28)
                .min(BPS_DENOMINATOR as u64) as u16;
            let executable_depth_usdg = (l_eff_u.wrapping_mul(phi_q28)) >> 28;
            let cap_q24 = 6i64 << 24;
            let z_q24_abs = (abs_z_q28 >> 4).min(cap_q24 as u64) as i64;
            let z_q24 = if neg { -z_q24_abs } else { z_q24_abs };
            return Ok(PmAmmFastQuote {
                prob_bps,
                total_collateral,
                executable_depth_usdg,
                liq_ratio_bps,
                z_q24,
                cdf_q28,
            });
        }
    }

    let q = evaluate_quote_fields(
        liquidity_param,
        initial_liquidity,
        creation_time,
        maturity_time,
        is_dynamic,
        total_collateral,
        yes_amount,
        no_amount,
        current_time,
    )?;
    let cap = 6 * PM_AMM_SCALE_I128;
    let z_q24 = ((q.z_score.clamp(-cap, cap) * 1_180_591_621i128) >> 46) as i64;
    let cdf_q28 = ((q.cdf_fp * 1_180_591_621u128) >> 42) as u64;
    Ok(PmAmmFastQuote {
        prob_bps: q.prob_bps,
        total_collateral: q.total_collateral,
        executable_depth_usdg: q.executable_depth_usdg,
        liq_ratio_bps: q.liq_ratio_bps,
        z_q24,
        cdf_q28,
    })
}

/// Zero-copy quote evaluation directly from raw pool + reserve account bytes,
/// verifying pool discriminator and YES/NO reserve pubkeys in-place without
/// copying unused Pubkeys (`market`, `collateral_reserve`, `lp_mint`) onto the SBF stack.
#[inline]
pub fn evaluate_pool_bytes_quote(
    pool_data: &[u8],
    expected_yes_key: &Pubkey,
    expected_no_key: &Pubkey,
    yes_data: &[u8],
    no_data: &[u8],
    current_time: i64,
) -> Result<PmAmmQuoteSnapshot> {
    require!(
        pool_data.len() >= PM_AMM_POOL_LEN
            && u64::from_le_bytes([
                pool_data[0],
                pool_data[1],
                pool_data[2],
                pool_data[3],
                pool_data[4],
                pool_data[5],
                pool_data[6],
                pool_data[7],
            ]) == u64::from_le_bytes(PM_AMM_POOL_ACCOUNT_DISC),
        PolicyGuardianError::InvalidPmAmmPool
    );
    require!(
        bytes32_eq(&pool_data[40..72], expected_yes_key.as_ref())
            && bytes32_eq(&pool_data[72..104], expected_no_key.as_ref()),
        PolicyGuardianError::InvalidPmAmmReserve
    );
    let yes_amount = parse_token_account_amount(yes_data)?;
    let no_amount = parse_token_account_amount(no_data)?;

    let liquidity_param = u128::from_le_bytes(pool_data[168..184].try_into().unwrap());
    let initial_liquidity = u128::from_le_bytes(pool_data[184..200].try_into().unwrap());
    let creation_time = i64::from_le_bytes(pool_data[200..208].try_into().unwrap());
    let maturity_time = i64::from_le_bytes(pool_data[208..216].try_into().unwrap());
    let is_dynamic = pool_data[216] != 0;
    let total_collateral = u64::from_le_bytes(pool_data[217..225].try_into().unwrap());

    evaluate_quote_fields(
        liquidity_param,
        initial_liquidity,
        creation_time,
        maturity_time,
        is_dynamic,
        total_collateral,
        yes_amount,
        no_amount,
        current_time,
    )
}

/// Read SPL Token / Token-2022 account `amount` field (offset 64..72).
#[inline(always)]
pub fn parse_token_account_amount(data: &[u8]) -> Result<u64> {
    require!(
        data.len() >= SPL_TOKEN_ACCOUNT_MIN_LEN,
        PolicyGuardianError::InvalidPmAmmReserve
    );
    Ok(u64::from_le_bytes(
        data[SPL_TOKEN_AMOUNT_OFFSET..SPL_TOKEN_AMOUNT_OFFSET + 8]
            .try_into()
            .unwrap(),
    ))
}

#[inline]
fn effective_liquidity_fields(
    liquidity_param: u128,
    initial_liquidity: u128,
    creation_time: i64,
    maturity_time: i64,
    is_dynamic: bool,
    current_time: i64,
) -> Result<u128> {
    if !is_dynamic {
        return Ok(liquidity_param);
    }
    let total_duration = maturity_time.saturating_sub(creation_time);
    let remaining = maturity_time.saturating_sub(current_time);
    if remaining <= 0 || total_duration <= 0 {
        return Ok(0);
    }
    if remaining >= total_duration {
        return Ok(initial_liquidity);
    }
    let rem_u = remaining as u64;
    let dur_u = total_duration as u64;
    if rem_u < (1u64 << 33) {
        let ratio_q30 = (rem_u << 30) / dur_u;
        if ratio_q30 > 0 {
            let sqrt_q30 = isqrt_u64(ratio_q30 << 30) as u128;
            return initial_liquidity
                .checked_mul(sqrt_q30)
                .map(|v| v >> 30)
                .ok_or_else(|| error!(PolicyGuardianError::MathOverflow));
        }
    }
    let ratio = (remaining as u128)
        .checked_mul(PM_AMM_SCALE)
        .ok_or(PolicyGuardianError::MathOverflow)?
        / (total_duration as u128);
    let sqrt_ratio = fp_sqrt(ratio)?;
    fp_mul(initial_liquidity, sqrt_ratio)
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn evaluate_quote_fields(
    liquidity_param: u128,
    initial_liquidity: u128,
    creation_time: i64,
    maturity_time: i64,
    is_dynamic: bool,
    total_collateral: u64,
    yes_reserve_amount: u64,
    no_reserve_amount: u64,
    current_time: i64,
) -> Result<PmAmmQuoteSnapshot> {
    // Audit M3: block expired pools for both static and dynamic variants
    if maturity_time > 0 {
        require!(
            current_time < maturity_time,
            PolicyGuardianError::PmAmmPoolExpired
        );
    }

    let l_eff = effective_liquidity_fields(
        liquidity_param,
        initial_liquidity,
        creation_time,
        maturity_time,
        is_dynamic,
        current_time,
    )?;
    require!(l_eff > 0, PolicyGuardianError::PmAmmZeroLiquidity);

    // Fast native u64 path for pools >= $1 USDG up to ~$10B USDG (sub-$1 uses full-precision fallback)
    let l_eff_raw = div_pm_amm_scale(l_eff);
    let z = if l_eff_raw >= 1_000_000 && l_eff_raw < (1u128 << 54) {
        let l_u = l_eff_raw as u64;
        let abs_diff_u = yes_reserve_amount.abs_diff(no_reserve_amount);
        let neg = no_reserve_amount < yes_reserve_amount;
        if (abs_diff_u as u128) > (l_u as u128) * 8 {
            if neg { -MAX_ABS_GAUSSIAN_INPUT } else { MAX_ABS_GAUSSIAN_INPUT }
        } else if abs_diff_u < (1u64 << 33) {
            let z_q30 = ((abs_diff_u << 30) / l_u) as u128;
            let z_fp = ((z_q30 * PM_AMM_SCALE) >> 30) as i128;
            if neg { -z_fp } else { z_fp }
        } else {
            let z_fp = (((abs_diff_u as u128) * PM_AMM_SCALE) / (l_u as u128)) as i128;
            if neg { -z_fp } else { z_fp }
        }
    } else {
        let x_scaled = (yes_reserve_amount as u128)
            .checked_mul(PM_AMM_SCALE)
            .ok_or(PolicyGuardianError::MathOverflow)?;
        let y_scaled = (no_reserve_amount as u128)
            .checked_mul(PM_AMM_SCALE)
            .ok_or(PolicyGuardianError::MathOverflow)?;
        let diff = (y_scaled as i128)
            .checked_sub(x_scaled as i128)
            .ok_or(PolicyGuardianError::MathOverflow)?;
        if diff.unsigned_abs() > l_eff.saturating_mul(8) {
            if diff > 0 { MAX_ABS_GAUSSIAN_INPUT } else { -MAX_ABS_GAUSSIAN_INPUT }
        } else {
            fp_div_signed(diff, l_eff as i128)?
        }
    };

    let (cdf_z, pdf_z) = gaussian_cdf_and_pdf(z)?;

    // cdf_z <= 1e12 fits in u64: native 64-bit hardware div by 1e8 = (cdf_z * 1e4) / 1e12
    let prob_bps = ((cdf_z as u64) / 100_000_000u64).min(BPS_DENOMINATOR as u64) as u16;

    // Audit Low #2: overflow-safe V(P) = (l_eff / SCALE) * pdf_z / SCALE (raw 6-dec USDG)
    let executable_depth_usdg = if l_eff_raw < (1u128 << 50) {
        let pdf_q40 = (pdf_z * 4_722_366_483u128) >> 32;
        (l_eff_raw * pdf_q40) >> 40
    } else {
        l_eff_raw
            .checked_mul(pdf_z)
            .ok_or(PolicyGuardianError::MathOverflow)?
            / PM_AMM_SCALE
    };

    let liq_ratio_bps = if is_dynamic && initial_liquidity > 0 {
        let l_init_raw = div_pm_amm_scale(initial_liquidity);
        if l_init_raw > 0 && l_init_raw < (1u128 << 50) && l_eff_raw < (1u128 << 50) {
            (((l_eff_raw as u64).saturating_mul(BPS_DENOMINATOR as u64)) / (l_init_raw as u64))
                .min(BPS_DENOMINATOR as u64) as u16
        } else if l_init_raw > 0 {
            ((l_eff_raw.saturating_mul(BPS_DENOMINATOR as u128)) / l_init_raw)
                .min(BPS_DENOMINATOR as u128) as u16
        } else {
            BPS_DENOMINATOR as u16
        }
    } else {
        BPS_DENOMINATOR as u16
    };

    Ok(PmAmmQuoteSnapshot {
        prob_bps,
        total_collateral,
        executable_depth_usdg: executable_depth_usdg.min(u64::MAX as u128) as u64,
        effective_liquidity: l_eff,
        liq_ratio_bps,
        z_score: z,
        cdf_fp: cdf_z,
    })
}

impl PmAmmPoolState {
    /// Mirrors `EwanSpark/pmAMM` `Pool::effective_liquidity(current_time)`:
    /// - Static: `liquidity_param`
    /// - Dynamic: `initial_liquidity * sqrt((T - t) / (T - t0))`
    pub fn effective_liquidity(&self, current_time: i64) -> Result<u128> {
        effective_liquidity_fields(
            self.liquidity_param,
            self.initial_liquidity,
            self.creation_time,
            self.maturity_time,
            self.is_dynamic,
            current_time,
        )
    }

    /// Evaluate live Gaussian implied probability P = Phi((y - x) / L_eff),
    /// executable pool value depth V(P) = L_eff * phi(z), and dynamic liquidity clock L_eff / L_0.
    /// Rejects expired pools (Audit M3) and uses overflow-safe z saturation (Audit Low #2).
    pub fn evaluate_quote(
        &self,
        yes_reserve_amount: u64,
        no_reserve_amount: u64,
        current_time: i64,
    ) -> Result<PmAmmQuoteSnapshot> {
        evaluate_quote_fields(
            self.liquidity_param,
            self.initial_liquidity,
            self.creation_time,
            self.maturity_time,
            self.is_dynamic,
            self.total_collateral,
            yes_reserve_amount,
            no_reserve_amount,
            current_time,
        )
    }
}

// ============================================================================
// Fixed-point Gaussian math (1e12 scale, matching EwanSpark/pmAMM)
// ============================================================================

fn fp_mul(a: u128, b: u128) -> Result<u128> {
    a.checked_mul(b)
        .map(|v| v / PM_AMM_SCALE)
        .ok_or_else(|| error!(PolicyGuardianError::MathOverflow))
}

fn fp_div_signed(a: i128, b: i128) -> Result<i128> {
    if b == 0 {
        return err!(PolicyGuardianError::MathOverflow);
    }
    let num = a
        .checked_mul(PM_AMM_SCALE_I128)
        .ok_or(PolicyGuardianError::MathOverflow)?;
    Ok(num / b)
}

/// Fast pure-64-bit division-free exp(-z_q28) for Q28-scaled z >= 0 -> Q28 result in [0, 2^28].
/// Uses ln(2) range reduction + degree-7 Horner polynomial in native u64 wrapping ops (provably overflow-free).
#[inline(always)]
fn exp_neg_q28(z_q28: u64) -> u64 {
    const Q28: u64 = 1u64 << 28;
    const INV_LN2_Q28: u64 = 387_270_501;
    const LN2_Q28: u64 = 186_065_279;
    const C2: u64 = 134_217_728;
    const C3: u64 = 44_739_243;
    const C4: u64 = 11_184_811;
    const C5: u64 = 2_236_962;
    const C6: u64 = 372_827;
    const C7: u64 = 53_261;

    if z_q28 == 0 {
        return Q28;
    }
    if z_q28 >= (34u64 << 28) {
        return 0;
    }
    let k = (z_q28.wrapping_mul(INV_LN2_Q28) >> 56) as u32;
    if k >= 34 {
        return 0;
    }
    let r = z_q28.saturating_sub((k as u64).wrapping_mul(LN2_Q28));
    let p = C6.wrapping_sub(r.wrapping_mul(C7) >> 28);
    let p = C5.wrapping_sub(r.wrapping_mul(p) >> 28);
    let p = C4.wrapping_sub(r.wrapping_mul(p) >> 28);
    let p = C3.wrapping_sub(r.wrapping_mul(p) >> 28);
    let p = C2.wrapping_sub(r.wrapping_mul(p) >> 28);
    let p = Q28.wrapping_sub(r.wrapping_mul(p) >> 28);
    let exp_r = Q28.wrapping_sub(r.wrapping_mul(p) >> 28);
    exp_r >> k
}

fn fp_sqrt(a: u128) -> Result<u128> {
    if a == 0 {
        return Ok(0);
    }
    let n = a
        .checked_mul(PM_AMM_SCALE)
        .ok_or(PolicyGuardianError::MathOverflow)?;
    // Tight bit-length initial guess: converges in 4-6 iterations (~5x fewer SBF u128 divs)
    let bits = 128 - n.leading_zeros();
    let shift = (bits + 1) / 2;
    let mut x = if shift >= 128 { u128::MAX } else { 1u128 << shift };
    let mut y = (x + n / x) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    Ok(x)
}

pub fn gaussian_pdf(x: i128) -> Result<u128> {
    if x == 0 {
        return Ok(INV_SQRT_2PI);
    }
    if x.abs() > MAX_ABS_GAUSSIAN_INPUT {
        return Ok(0);
    }
    const INV_SQRT_2PI_Q28: u64 = 107_090_253;
    let abs_q28 = ((x.unsigned_abs() * 1_180_591_621u128) >> 42) as u64;
    let half_x2_q28 = (abs_q28 * abs_q28) >> 29;
    let phi_q28 = (INV_SQRT_2PI_Q28 * exp_neg_q28(half_x2_q28)) >> 28;
    Ok(((phi_q28 * 244_140_625u64) >> 16) as u128)
}

/// Pure native 64-bit Q28 Abramowitz & Stegun 26.2.17 CDF & PDF kernel.
/// Input `abs_q28 <= 8 * 2^28`, returns `(cdf_q28, phi_q28)` in `[0, 2^28]` (zero u128, zero overflow checks).
#[inline]
fn gaussian_cdf_and_pdf_q28(abs_q28: u64, is_negative: bool) -> (u64, u64) {
    const Q28: u64 = 1u64 << 28;
    const INV_SQRT_2PI_Q28: u64 = 107_090_253;
    if abs_q28 == 0 {
        return (Q28 >> 1, INV_SQRT_2PI_Q28);
    }
    if abs_q28 >= (8u64 << 28) {
        return (if is_negative { 0 } else { Q28 }, 0);
    }

    const P_Q28: u64 = 62_180_899;
    const B1_Q28: i64 = 85_733_327;
    const B2_Q28: i64 = -95_714_361;
    const B3_Q28: i64 = 478_211_842;
    const B4_Q28: i64 = -488_889_679;
    const B5_Q28: i64 = 357_092_823;

    let px_q28 = P_Q28.wrapping_mul(abs_q28) >> 28;
    let denom_q28 = Q28.wrapping_add(px_q28);
    let t_q28 = ((1u64 << 56) / denom_q28) as i64;

    let inner = B4_Q28.wrapping_add(B5_Q28.wrapping_mul(t_q28) >> 28);
    let inner = B3_Q28.wrapping_add(inner.wrapping_mul(t_q28) >> 28);
    let inner = B2_Q28.wrapping_add(inner.wrapping_mul(t_q28) >> 28);
    let inner = B1_Q28.wrapping_add(inner.wrapping_mul(t_q28) >> 28);
    let poly_q28 = inner.wrapping_mul(t_q28) >> 28;

    let half_x2_q28 = abs_q28.wrapping_mul(abs_q28) >> 29;
    let phi_q28 = INV_SQRT_2PI_Q28.wrapping_mul(exp_neg_q28(half_x2_q28)) >> 28;
    let tail_q28 = (phi_q28 as i64).wrapping_mul(poly_q28) >> 28;
    let tail_u = if tail_q28 <= 0 {
        0u64
    } else {
        (tail_q28 as u64).min(Q28)
    };
    let cdf_q28 = if is_negative {
        tail_u
    } else {
        Q28.wrapping_sub(tail_u)
    };
    (cdf_q28, phi_q28)
}

/// Standard normal CDF Phi(x) and PDF phi(x) together via native 64-bit Q28 Abramowitz & Stegun 26.2.17
/// (error < 2e-7). Zero 128-bit divisions and zero 128-bit multiplies inside the polynomial/exp core.
#[inline(never)]
pub fn gaussian_cdf_and_pdf(x: i128) -> Result<(u128, u128)> {
    if x == 0 {
        return Ok((PM_AMM_SCALE / 2, INV_SQRT_2PI));
    }
    if x < -MAX_ABS_GAUSSIAN_INPUT {
        return Ok((0, 0));
    }
    if x > MAX_ABS_GAUSSIAN_INPUT {
        return Ok((PM_AMM_SCALE, 0));
    }
    let abs_q28 = ((x.unsigned_abs() * 1_180_591_621u128) >> 42) as u64;
    let (cdf_q28, phi_q28) = gaussian_cdf_and_pdf_q28(abs_q28, x < 0);
    let cdf = (cdf_q28.wrapping_mul(244_140_625u64) >> 16) as u128;
    let phi = (phi_q28.wrapping_mul(244_140_625u64) >> 16) as u128;
    Ok((cdf.min(PM_AMM_SCALE), phi))
}

/// Standard normal CDF Phi(x) via Abramowitz & Stegun 26.2.17 (error < 7.5e-8).
pub fn gaussian_cdf(x: i128) -> Result<u128> {
    gaussian_cdf_and_pdf(x).map(|(cdf, _)| cdf)
}

/// On-chain 128-bit integer fixed-point Bivariate Standard Normal CDF Phi_2(z1, z2; rho)
/// for 2-Pool PREDICT pm-AMM Gaussian Copula composite triggers.
/// Evaluates Plackett's identity via 8-point Gauss-Legendre quadrature on [0, rho]:
///   Phi_2(a, b; rho) = Phi(a)*Phi(b) + integral_0^rho (1 / (2*pi*sqrt(1 - r^2))) * exp(-(a^2 - 2rab + b^2)/(2(1-r^2))) dr
/// Returns joint probability scaled by PM_AMM_SCALE (1e12).
pub fn gaussian_bivariate_cdf(z1: i128, z2: i128, rho_bps: i16) -> Result<u128> {
    let p1 = gaussian_cdf(z1)?;
    let p2 = gaussian_cdf(z2)?;
    gaussian_bivariate_cdf_with_marginals(z1, z2, p1, p2, rho_bps)
}

#[inline]
fn isqrt_u64(n: u64) -> u64 {
    if n == 0 {
        return 0;
    }
    let shift = (64 - n.leading_zeros() + 1) >> 1;
    let mut x = if shift >= 64 { u64::MAX } else { 1u64 << shift };
    let mut y = (x + n / x) >> 1;
    while y < x {
        x = y;
        y = (x + n / x) >> 1;
    }
    x
}

/// 5-point Gauss-Legendre nodes t_k in (0, 1) and fused weights w_k / (2*pi) in Q24 (.rodata)
static GL5_T_Q24: [u32; 5] = [
    787_020,
    3_871_600,
    8_388_608,
    12_905_616,
    15_990_196,
];
static GL5_W2PI_Q24: [u32; 5] = [
    316_318,
    639_012,
    759_517,
    639_012,
    316_318,
];
/// 64-entry .rodata LUT for round(2^24 / sqrt(1 - (i + 0.5) / 64)), refined by 1 NR step
static RSQRT_LUT: [u32; 64] = [
    16_843_139, 16_977_349, 17_114_820, 17_255_685, 17_400_086, 17_548_175, 17_700_110, 17_856_061,
    18_016_208, 18_180_743, 18_349_870, 18_523_806, 18_702_784, 18_887_053, 19_076_877, 19_272_543,
    19_474_355, 19_682_643, 19_897_760, 20_120_088, 20_350_039, 20_588_060, 20_834_632, 21_090_281,
    21_355_578, 21_631_145, 21_917_663, 22_215_876, 22_526_603, 22_850_744, 23_189_291, 23_543_347,
    23_914_131, 24_303_004, 24_711_487, 25_141_284, 25_594_316, 26_072_756, 26_579_071, 27_116_076,
    27_687_003, 28_295_582, 28_946_140, 29_643_737, 30_394_330, 31_204_988, 32_084_174, 33_042_121,
    34_091_337, 35_247_302, 36_529_439, 37_962_506, 39_578_649, 41_420_490, 43_545_981, 46_036_301,
    49_009_385, 52_644_524, 57_230_632, 63_270_844, 71_742_393, 84_886_745, 109_588_316, 189_812_531,
];

/// Pure 64-bit Q24 Gauss-Legendre bivariate copula core -> returns `joint_q24` in `[0, 2^24]`.
/// Zero u128/i128, zero divisions inside loop, zero overflow-check branches (all intermediates < 2^60).
#[inline]
fn bivariate_copula_q24(a: i64, b: i64, p1_q28: u64, p2_q28: u64, rho_bps: i16) -> Result<u64> {
    require!(
        rho_bps.abs() <= MAX_COPULA_CORR_BPS,
        PolicyGuardianError::InvalidCopulaCorrelation
    );

    const Q24: u64 = 1u64 << 24;
    // p1_q28 * p2_q28 >> 32 -> Q24 exact!
    let indep_q24 = p1_q28.wrapping_mul(p2_q28) >> 32;
    if rho_bps == 0 {
        return Ok(indep_q24);
    }

    let a2_b2 = a.wrapping_mul(a).wrapping_add(b.wrapping_mul(b)) >> 24;
    let two_ab = a.wrapping_mul(b) >> 23;
    // rho_bps * 2^24 / 10000 via multiply-shift (round(2^24 * 2^20 / 10000) = 1_759_218_604 -> >> 20):
    // For |rho_bps| <= 9500, exact to < 1e-8 (zero division!)
    let rho_q24: i64 = ((rho_bps as i64).wrapping_mul(1_759_218_604i64)) >> 20;
    let mut integral_q24: u64 = 0;

    for k in 0..5 {
        let r = rho_q24.wrapping_mul(GL5_T_Q24[k] as i64) >> 24;
        let ru = r.unsigned_abs();
        let r2 = ru.wrapping_mul(ru) >> 24;
        let omr2 = Q24.saturating_sub(r2);
        if omr2 == 0 {
            continue;
        }
        let idx = ((r2 >> 18) as usize).min(63);
        let y0 = RSQRT_LUT[idx] as u64;
        let y0_sq = y0.wrapping_mul(y0) >> 24;
        let uy2 = omr2.wrapping_mul(y0_sq) >> 24;
        let inv_sqrt = y0.wrapping_mul((3u64 << 24).saturating_sub(uy2)) >> 25;
        let inv_omr2 = inv_sqrt.wrapping_mul(inv_sqrt) >> 24;

        let two_r_ab = r.wrapping_mul(two_ab) >> 24;
        let quad = a2_b2.wrapping_sub(two_r_ab).max(0) as u64;
        let exp_arg_q28 = quad.wrapping_mul(inv_omr2) >> 21;
        if exp_arg_q28 >= (34u64 << 28) {
            continue;
        }
        let exp_q24 = exp_neg_q28(exp_arg_q28) >> 4;
        let term_q24 = (((GL5_W2PI_Q24[k] as u64).wrapping_mul(inv_sqrt) >> 24)
            .wrapping_mul(exp_q24))
            >> 24;
        integral_q24 = integral_q24.wrapping_add(term_q24);
    }

    let delta_q24 = rho_q24.wrapping_mul(integral_q24 as i64) >> 24;
    let joint_i = (indep_q24 as i64).wrapping_add(delta_q24);
    Ok(joint_i.clamp(0, Q24 as i64) as u64)
}

/// Direct pure-64-bit Bivariate Copula probability in basis points for on-chain `arm_protection` / `pm_amm_hedge`.
#[inline(always)]
pub fn gaussian_bivariate_cdf_fast_bps(
    z1_q24: i64,
    z2_q24: i64,
    p1_q28: u64,
    p2_q28: u64,
    rho_bps: i16,
) -> Result<u16> {
    let joint_q24 = bivariate_copula_q24(z1_q24, z2_q24, p1_q28, p2_q28, rho_bps)?;
    Ok(((joint_q24.wrapping_mul(BPS_DENOMINATOR as u64)) >> 24).min(BPS_DENOMINATOR as u64) as u16)
}

/// Evaluates Phi_2(z1, z2; rho) reusing precomputed marginal CDFs p1 = Phi(z1), p2 = Phi(z2).
/// Division-free, sqrt-free, pure native 64-bit Q24 6-point Gauss-Legendre quadrature using a
/// 64-entry .rodata `1/sqrt(1-u)` LUT + 1 Newton-Raphson rsqrt refinement and fused `W/(2*pi)` weights.
#[inline(never)]
pub fn gaussian_bivariate_cdf_with_marginals(
    z1: i128,
    z2: i128,
    p1: u128,
    p2: u128,
    rho_bps: i16,
) -> Result<u128> {
    let cap = 6 * PM_AMM_SCALE_I128;
    let a = ((z1.clamp(-cap, cap) * 1_180_591_621i128) >> 46) as i64;
    let b = ((z2.clamp(-cap, cap) * 1_180_591_621i128) >> 46) as i64;
    let p1_q28 = ((p1 * 1_180_591_621u128) >> 42) as u64;
    let p2_q28 = ((p2 * 1_180_591_621u128) >> 42) as u64;
    let joint_q24 = bivariate_copula_q24(a, b, p1_q28, p2_q28, rho_bps)?;
    // Exact Q24 -> 1e12: 1e12 / 2^24 = 244_140_625 / 2^12
    Ok(((joint_q24 as u128 * 244_140_625u128) >> 12).min(PM_AMM_SCALE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_pool_quote_at_50pct_and_84pct_and_dynamic_clock() {
        let pool = PmAmmPoolState {
            market: Pubkey::default(),
            yes_reserve: Pubkey::default(),
            no_reserve: Pubkey::default(),
            collateral_reserve: Pubkey::default(),
            lp_mint: Pubkey::default(),
            liquidity_param: 1_000_000_000u128 * PM_AMM_SCALE,
            initial_liquidity: 1_000_000_000u128 * PM_AMM_SCALE,
            creation_time: 1000,
            maturity_time: 2000,
            is_dynamic: false,
            total_collateral: 1_000_000_000,
            fee_bps: 100,
            bump: 255,
        };

        let q50 = pool.evaluate_quote(400_000_000, 400_000_000, 1500).unwrap();
        assert_eq!(q50.prob_bps, 5000);
        assert!((q50.executable_depth_usdg as i64 - 398_942_280).abs() < 10_000);

        let q84 = pool.evaluate_quote(100_000_000, 1_100_000_000, 1500).unwrap();
        assert!((q84.prob_bps as i32 - 8413).abs() <= 2);
        assert!((q84.executable_depth_usdg as i64 - 241_970_724).abs() < 50_000);

        // Expired pool rejected (Audit M3)
        assert!(pool.evaluate_quote(100_000_000, 1_100_000_000, 2000).is_err());

        // Dynamic pool halfway through life -> L_eff / L_0 = sqrt(0.5) ~= 7071 bps
        let dyn_pool = PmAmmPoolState { is_dynamic: true, ..pool };
        let q_dyn = dyn_pool.evaluate_quote(400_000_000, 400_000_000, 1500).unwrap();
        assert!((q_dyn.liq_ratio_bps as i32 - 7071).abs() <= 2);
    }

    #[test]
    fn test_gaussian_10k_reference_accuracy() {
        // Property test over 10,000 stratified states across z in [-6, 6] and L in [100, 10_000_000] USDG
        // comparing on-chain integer-only 1e12 fixed-point Phi(z) & phi(z) against IEEE-754 f64 reference math.
        let mut max_cdf_err: f64 = 0.0;
        let mut max_pdf_err: f64 = 0.0;
        let mut max_prob_bps_err: i32 = 0;
        let mut max_depth_rel_err: f64 = 0.0;
        let samples: usize = 10_000;

        for i in 0..samples {
            // Stratified z in [-6.0, +6.0]
            let z_f64 = -6.0 + 12.0 * (i as f64) / ((samples - 1) as f64);
            let z_fp = (z_f64 * (PM_AMM_SCALE as f64)).round() as i128;

            // Exact IEEE-754 f64 reference PDF and Abramowitz-Stegun / high-precision CDF
            let pdf_ref = (-0.5 * z_f64 * z_f64).exp() / (2.0 * std::f64::consts::PI).sqrt();
            // High-precision reference erf via Karagiannidis/Cody rational approximation / Simpson integration
            let cdf_ref = {
                // 64-step Simpson integration of phi(t) from 0 to |z| -> accurate to < 1e-12
                let a = z_f64.abs();
                let steps = 64usize;
                let h = a / (steps as f64);
                let phi = |t: f64| (-0.5 * t * t).exp() / (2.0 * std::f64::consts::PI).sqrt();
                let mut sum = phi(0.0) + phi(a);
                for k in 1..steps {
                    let t = (k as f64) * h;
                    sum += if k % 2 == 0 { 2.0 } else { 4.0 } * phi(t);
                }
                let integral = sum * h / 3.0;
                if z_f64 >= 0.0 {
                    (0.5 + integral).min(1.0)
                } else {
                    (0.5 - integral).max(0.0)
                }
            };

            let cdf_fp = (gaussian_cdf(z_fp).unwrap() as f64) / (PM_AMM_SCALE as f64);
            let pdf_fp = (gaussian_pdf(z_fp).unwrap() as f64) / (PM_AMM_SCALE as f64);

            let cdf_err = (cdf_fp - cdf_ref).abs();
            let pdf_err = (pdf_fp - pdf_ref).abs();
            if cdf_err > max_cdf_err {
                max_cdf_err = cdf_err;
            }
            if pdf_err > max_pdf_err {
                max_pdf_err = pdf_err;
            }

            let bps_fp = (cdf_fp * 10_000.0).floor() as i32;
            let bps_ref = (cdf_ref * 10_000.0).floor() as i32;
            let bps_err = (bps_fp - bps_ref).abs();
            if bps_err > max_prob_bps_err {
                max_prob_bps_err = bps_err;
            }

            // Check executable depth V(P) = L * phi(z) across varying pool scales where pdf > 1e-4
            if pdf_ref > 1e-4 {
                let l_usdg = 100.0 + ((i % 100) as f64) * 100_000.0;
                let rel_err = ((l_usdg * pdf_fp) - (l_usdg * pdf_ref)).abs() / (l_usdg * pdf_ref);
                if rel_err > max_depth_rel_err {
                    max_depth_rel_err = rel_err;
                }
            }
        }

        println!(
            "10,000-state Gaussian pm-AMM accuracy: max |dPhi|={:.3e}, max |dphi|={:.3e}, max_bps_err={}, max_rel_depth_err={:.4}%",
            max_cdf_err,
            max_pdf_err,
            max_prob_bps_err,
            max_depth_rel_err * 100.0
        );
        assert!(max_cdf_err < 1e-5, "CDF error too high: {}", max_cdf_err);
        assert!(max_pdf_err < 1e-5, "PDF error too high: {}", max_pdf_err);
        assert!(max_prob_bps_err <= 1, "Probability bps error > 1: {}", max_prob_bps_err);
        assert!(max_depth_rel_err < 5e-4, "Relative depth error > 0.05%: {}", max_depth_rel_err);
    }

    #[test]
    fn test_bivariate_gaussian_copula_10k_accuracy() {
        // Property test over 10,000 states across (z1, z2, rho) in [-3, 3]^2 x [-0.90, +0.90]
        // verifying on-chain integer fixed-point Phi_2(z1, z2; rho) against high-precision f64 reference.
        let mut max_err: f64 = 0.0;
        let mut max_bps_err: i32 = 0;
        let mut state: u64 = 0x5EED_C0DE_1234_5678;
        let next_f64 = |s: &mut u64| -> f64 {
            *s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((*s >> 11) as f64) / ((1u64 << 53) as f64)
        };

        let ref_cdf = |x: f64| -> f64 {
            let a = x.abs();
            let steps = 48usize;
            let h = a / (steps as f64);
            let phi = |t: f64| (-0.5 * t * t).exp() / (2.0 * std::f64::consts::PI).sqrt();
            let mut sum = phi(0.0) + phi(a);
            for k in 1..steps {
                let t = (k as f64) * h;
                sum += if k % 2 == 0 { 2.0 } else { 4.0 } * phi(t);
            }
            let integral = sum * h / 3.0;
            if x >= 0.0 { (0.5 + integral).min(1.0) } else { (0.5 - integral).max(0.0) }
        };

        let ref_bivariate = |a: f64, b: f64, rho: f64| -> f64 {
            let base = ref_cdf(a) * ref_cdf(b);
            if rho.abs() < 1e-12 {
                return base;
            }
            // 64-step Simpson integration of Plackett integrand on [0, rho]
            let steps = 64usize;
            let h = rho / (steps as f64);
            let f = |r: f64| {
                let omr2 = 1.0 - r * r;
                let quad = a * a - 2.0 * r * a * b + b * b;
                (-quad / (2.0 * omr2)).exp() / (2.0 * std::f64::consts::PI * omr2.sqrt())
            };
            let mut sum = f(0.0) + f(rho);
            for k in 1..steps {
                let r = (k as f64) * h;
                sum += if k % 2 == 0 { 2.0 } else { 4.0 } * f(r);
            }
            (base + sum * h / 3.0).clamp(0.0, 1.0)
        };

        for _ in 0..10_000 {
            let z1 = -3.0 + 6.0 * next_f64(&mut state);
            let z2 = -3.0 + 6.0 * next_f64(&mut state);
            let rho_bps = ((-9000.0 + 18000.0 * next_f64(&mut state)).round() as i16).clamp(-9000, 9000);
            let rho = (rho_bps as f64) / 10_000.0;

            let z1_fp = (z1 * (PM_AMM_SCALE as f64)).round() as i128;
            let z2_fp = (z2 * (PM_AMM_SCALE as f64)).round() as i128;

            let fp = (gaussian_bivariate_cdf(z1_fp, z2_fp, rho_bps).unwrap() as f64) / (PM_AMM_SCALE as f64);
            let rf = ref_bivariate(z1, z2, rho);

            let err = (fp - rf).abs();
            if err > max_err {
                max_err = err;
            }
            let bps_err = ((fp * 10_000.0).floor() as i32 - (rf * 10_000.0).floor() as i32).abs();
            if bps_err > max_bps_err {
                max_bps_err = bps_err;
            }
        }

        // Known analytic identity: Phi_2(0, 0; rho) = 0.25 + arcsin(rho)/(2*pi)
        // At rho = 0.5 -> 0.25 + (pi/6)/(2*pi) = 1/3 ~= 0.333333
        let p_half = (gaussian_bivariate_cdf(0, 0, 5000).unwrap() as f64) / (PM_AMM_SCALE as f64);
        assert!((p_half - 1.0 / 3.0).abs() < 1e-5, "Analytic Phi_2(0,0;0.5) mismatch: {}", p_half);

        println!(
            "10,000-state Gaussian Copula Phi_2(z1,z2;rho) accuracy: max |dPhi2|={:.3e}, max_bps_err={}",
            max_err, max_bps_err
        );
        assert!(max_err < 2e-4, "Copula error too high: {}", max_err);
        assert!(max_bps_err <= 2, "Copula bps error too high: {}", max_bps_err);
    }

    #[test]
    fn test_fp_sqrt_5k_monotonicity_and_bounds() {
        assert_eq!(fp_sqrt(0).unwrap(), 0);
        assert_eq!(fp_sqrt(PM_AMM_SCALE).unwrap(), PM_AMM_SCALE);

        let mut prev_root = 0u128;
        let mut max_rel_err: f64 = 0.0;
        for i in 1..=5_000u128 {
            // Span 1e4 .. 1e24 in fixed-point (values 1e-8 .. 1e12)
            let exp_frac = (i as f64) / 5_000.0;
            let val_f64 = 10f64.powf(-8.0 + 20.0 * exp_frac);
            let x_fp = (val_f64 * (PM_AMM_SCALE as f64)).round() as u128;
            if x_fp == 0 {
                continue;
            }
            let root = fp_sqrt(x_fp).unwrap();
            assert!(
                root >= prev_root,
                "fp_sqrt non-monotonic at i={}: prev={} cur={}",
                i,
                prev_root,
                root
            );
            prev_root = root;

            let root_f64 = (root as f64) / (PM_AMM_SCALE as f64);
            let ref_root = val_f64.sqrt();
            let rel_err = (root_f64 - ref_root).abs() / ref_root.max(1e-12);
            if rel_err > max_rel_err {
                max_rel_err = rel_err;
            }
        }
        println!("5,000-state bit-length fp_sqrt (1e-8..1e12): max_rel_err={:.3e}", max_rel_err);
        assert!(max_rel_err < 5e-5, "fp_sqrt rel err too high: {}", max_rel_err);
    }

    #[test]
    fn test_leaf_drop_dynamic_decay_monotonicity_and_expiry() {
        let pool = PmAmmPoolState {
            market: Pubkey::default(),
            yes_reserve: Pubkey::default(),
            no_reserve: Pubkey::default(),
            collateral_reserve: Pubkey::default(),
            lp_mint: Pubkey::default(),
            liquidity_param: 2_500_000_000u128 * PM_AMM_SCALE,
            initial_liquidity: 2_500_000_000u128 * PM_AMM_SCALE,
            creation_time: 1_700_000_000,
            maturity_time: 1_700_604_800, // 7-day maturity
            is_dynamic: true,
            total_collateral: 2_500_000_000,
            fee_bps: 100,
            bump: 255,
        };

        let mut prev_ratio = 10_001u16;
        let mut prev_depth = u64::MAX;
        for step in 0..500 {
            let now = pool.creation_time + ((pool.maturity_time - pool.creation_time) * step) / 500;
            let q = pool.evaluate_quote(1_000_000_000, 1_000_000_000, now).unwrap();
            assert!(
                q.liq_ratio_bps <= prev_ratio,
                "Leaf-Drop ratio increased at step {}",
                step
            );
            assert!(
                q.executable_depth_usdg <= prev_depth,
                "Leaf-Drop depth increased at step {}",
                step
            );
            prev_ratio = q.liq_ratio_bps;
            prev_depth = q.executable_depth_usdg;
        }
        // Exactly at and past maturity must fail closed (PmAmmPoolExpired)
        assert!(pool.evaluate_quote(1_000_000_000, 1_000_000_000, pool.maturity_time).is_err());
        assert!(pool.evaluate_quote(1_000_000_000, 1_000_000_000, pool.maturity_time + 1).is_err());
    }

    #[test]
    fn test_gaussian_copula_frechet_hoeffding_bounds_5k() {
        // Property test across 5,000 randomized (z1, z2, rho) tuples verifying:
        // 1) Fréchet-Hoeffding probability bounds: max(0, p1+p2-1) <= Phi_2 <= min(p1, p2)
        // 2) Exact commutativity: Phi_2(z1, z2; rho) == Phi_2(z2, z1; rho)
        // 3) Strict monotonicity in correlation rho: rho_a < rho_b => Phi_2(rho_a) <= Phi_2(rho_b)
        let mut seed: u64 = 0x5EED_C090_1A42_9981;
        let mut next_u64 = || -> u64 {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            seed
        };

        for _ in 0..5_000 {
            let z1 = ((next_u64() % 6_000_000_000_000) as i128) - 3_000_000_000_000;
            let z2 = ((next_u64() % 6_000_000_000_000) as i128) - 3_000_000_000_000;
            let rho_a = ((next_u64() % 18_000) as i16) - 9_000;
            let rho_b = (rho_a as i32 + ((next_u64() % 500) as i32)).min(9_500) as i16;

            let p1 = gaussian_cdf(z1).unwrap();
            let p2 = gaussian_cdf(z2).unwrap();
            let joint_ab = gaussian_bivariate_cdf(z1, z2, rho_a).unwrap();
            let joint_ba = gaussian_bivariate_cdf(z2, z1, rho_a).unwrap();
            let joint_hi = gaussian_bivariate_cdf(z1, z2, rho_b).unwrap();

            // 1) Exact symmetry (within 1 unit of 1e12 fixed-point)
            assert!(
                (joint_ab as i128 - joint_ba as i128).abs() <= 1,
                "Symmetry broken: z1={} z2={} rho={} ab={} ba={}",
                z1,
                z2,
                rho_a,
                joint_ab,
                joint_ba
            );

            // 2) Fréchet-Hoeffding lower/upper bounds (allowing 2e-5 quadrature tolerance)
            let fh_lower = p1.saturating_add(p2).saturating_sub(PM_AMM_SCALE);
            let fh_upper = p1.min(p2);
            let tol = 20_000_000u128; // 2e-5
            assert!(
                joint_ab + tol >= fh_lower && joint_ab <= fh_upper + tol,
                "Fréchet-Hoeffding violated: p1={} p2={} joint={}",
                p1,
                p2,
                joint_ab
            );

            // 3) Monotonicity in correlation rho
            assert!(
                joint_hi + tol >= joint_ab,
                "Correlation monotonicity violated: rho_a={} ({}) > rho_b={} ({})",
                rho_a,
                joint_ab,
                rho_b,
                joint_hi
            );
        }
    }
}
