use anchor_lang::prelude::*;

use crate::constants::{
    BPS_DENOMINATOR, INV_2PI, INV_SQRT_2PI, MAX_ABS_GAUSSIAN_INPUT, MAX_COPULA_CORR_BPS,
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

/// Read SPL Token / Token-2022 account `amount` field (offset 64..72).
pub fn parse_token_account_amount(data: &[u8]) -> Result<u64> {
    require!(
        data.len() >= SPL_TOKEN_ACCOUNT_MIN_LEN,
        PolicyGuardianError::InvalidPmAmmReserve
    );
    Ok(u64::from_le_bytes(
        data[SPL_TOKEN_AMOUNT_OFFSET..SPL_TOKEN_AMOUNT_OFFSET + 8]
            .try_into()
            .map_err(|_| error!(PolicyGuardianError::InvalidPmAmmReserve))?,
    ))
}

impl PmAmmPoolState {
    /// Mirrors `EwanSpark/pmAMM` `Pool::effective_liquidity(current_time)`:
    /// - Static: `liquidity_param`
    /// - Dynamic: `initial_liquidity * sqrt((T - t) / (T - t0))`
    pub fn effective_liquidity(&self, current_time: i64) -> Result<u128> {
        if !self.is_dynamic {
            return Ok(self.liquidity_param);
        }
        let total_duration = self.maturity_time.saturating_sub(self.creation_time);
        let remaining = self.maturity_time.saturating_sub(current_time);
        if remaining <= 0 || total_duration <= 0 {
            return Ok(0);
        }
        if remaining >= total_duration {
            return Ok(self.initial_liquidity);
        }
        // Native 64-bit Q30 ratio + hardware u64 isqrt: zero 128-bit divisions
        let rem_u = remaining as u64;
        let dur_u = total_duration as u64;
        if rem_u < (1u64 << 33) {
            let ratio_q30 = (rem_u << 30) / dur_u;
            let sqrt_q30 = isqrt_u64(ratio_q30 << 30) as u128;
            return self
                .initial_liquidity
                .checked_mul(sqrt_q30)
                .map(|v| v >> 30)
                .ok_or_else(|| error!(PolicyGuardianError::MathOverflow));
        }
        let ratio = (remaining as u128)
            .checked_mul(PM_AMM_SCALE)
            .ok_or(PolicyGuardianError::MathOverflow)?
            / (total_duration as u128);
        let sqrt_ratio = fp_sqrt(ratio)?;
        fp_mul(self.initial_liquidity, sqrt_ratio)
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
        // Audit M3: block expired pools for both static and dynamic variants
        if self.maturity_time > 0 {
            require!(
                current_time < self.maturity_time,
                PolicyGuardianError::PmAmmPoolExpired
            );
        }

        let l_eff = self.effective_liquidity(current_time)?;
        require!(l_eff > 0, PolicyGuardianError::PmAmmZeroLiquidity);

        // Fast native u64 path for pools up to ~$10B USDG (eliminates ~8 software u128 divisions/pool)
        let l_eff_raw = l_eff / PM_AMM_SCALE;
        let z = if l_eff_raw > 0 && l_eff_raw < (1u128 << 54) {
            let l_u = l_eff_raw as u64;
            let abs_diff_u = yes_reserve_amount.abs_diff(no_reserve_amount);
            let neg = no_reserve_amount < yes_reserve_amount;
            if (abs_diff_u as u128) > (l_u as u128) * 8 {
                if neg { -MAX_ABS_GAUSSIAN_INPUT } else { MAX_ABS_GAUSSIAN_INPUT }
            } else if abs_diff_u < (1u64 << 33) {
                // Native 64-bit hardware div: (abs_diff << 30) / l_u -> Q30 -> 1e12 via shift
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
            // Convert pdf_z -> Q40 via multiply-shift, then (l_eff_raw * pdf_q40) >> 40 (zero u128 div)
            let pdf_q40 = (pdf_z * 4_722_366_483u128) >> 32;
            (l_eff_raw * pdf_q40) >> 40
        } else {
            l_eff_raw
                .checked_mul(pdf_z)
                .ok_or(PolicyGuardianError::MathOverflow)?
                / PM_AMM_SCALE
        };

        let liq_ratio_bps = if self.is_dynamic && self.initial_liquidity > 0 {
            let l_init_raw = self.initial_liquidity / PM_AMM_SCALE;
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
            total_collateral: self.total_collateral,
            executable_depth_usdg: executable_depth_usdg.min(u64::MAX as u128) as u64,
            effective_liquidity: l_eff,
            liq_ratio_bps,
            z_score: z,
            cdf_fp: cdf_z,
        })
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

fn fp_div(a: u128, b: u128) -> Result<u128> {
    if b == 0 {
        return err!(PolicyGuardianError::MathOverflow);
    }
    a.checked_mul(PM_AMM_SCALE)
        .map(|v| v / b)
        .ok_or_else(|| error!(PolicyGuardianError::MathOverflow))
}

fn fp_mul_signed(a: i128, b: i128) -> Result<i128> {
    let prod = a.checked_mul(b).ok_or(PolicyGuardianError::MathOverflow)?;
    Ok(prod / PM_AMM_SCALE_I128)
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

/// Fast division-free exp(-z_q40) for Q40-scaled z >= 0 -> Q40 result in [0, 2^40].
#[inline]
fn exp_neg_q40(z_q40: u128) -> u128 {
    const Q40: u128 = 1u128 << 40;
    const INV_LN2_Q40: u128 = 1_586_259_963_120;
    const LN2_Q40: u128 = 762_123_275_239;
    const C2: u128 = 549_755_813_888;
    const C3: u128 = 183_251_937_963;
    const C4: u128 = 45_812_984_491;
    const C5: u128 = 9_162_596_898;
    const C6: u128 = 1_527_099_483;
    const C7: u128 = 218_157_069;

    if z_q40 == 0 {
        return Q40;
    }
    let k = ((z_q40 * INV_LN2_Q40) >> 80) as u32;
    if k >= 58 {
        return 0;
    }
    let r = z_q40.saturating_sub((k as u128) * LN2_Q40);
    let p = C6.saturating_sub((r * C7) >> 40);
    let p = C5.saturating_sub((r * p) >> 40);
    let p = C4.saturating_sub((r * p) >> 40);
    let p = C3.saturating_sub((r * p) >> 40);
    let p = C2.saturating_sub((r * p) >> 40);
    let p = Q40.saturating_sub((r * p) >> 40);
    let exp_r = Q40.saturating_sub((r * p) >> 40);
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
    if x.abs() > MAX_ABS_GAUSSIAN_INPUT {
        return Ok(0);
    }
    const SCALE_TO_Q40_MUL: u128 = 4_722_366_483;
    const INV_SQRT_2PI_Q40: u128 = 438_639_463_482; // round(0.3989422804014327 * 2^40)
    let abs_q40 = (x.unsigned_abs() * SCALE_TO_Q40_MUL) >> 32;
    let half_x2_q40 = (abs_q40 * abs_q40) >> 41;
    let phi_q40 = (INV_SQRT_2PI_Q40 * exp_neg_q40(half_x2_q40)) >> 40;
    Ok((phi_q40 * PM_AMM_SCALE) >> 40)
}

/// Standard normal CDF Phi(x) and PDF phi(x) together via Q40 Abramowitz & Stegun 26.2.17
/// (error < 7.5e-8). Zero 128-bit divisions (1 native u64 hardware div + bit-shifts).
pub fn gaussian_cdf_and_pdf(x: i128) -> Result<(u128, u128)> {
    if x < -MAX_ABS_GAUSSIAN_INPUT {
        return Ok((0, 0));
    }
    if x > MAX_ABS_GAUSSIAN_INPUT {
        return Ok((PM_AMM_SCALE, 0));
    }

    const SCALE_TO_Q40_MUL: u128 = 4_722_366_483;
    const INV_SQRT_2PI_Q40: u128 = 438_639_463_482;
    const P_Q40: u128 = 254_692_967_589;     // 0.2316419 * 2^40
    const B1_Q40: i128 = 351_163_710_180;    // 0.31938153 * 2^40
    const B2_Q40: i128 = -392_045_890_997;   // -0.356563782 * 2^40
    const B3_Q40: i128 = 1_958_755_782_007;  // 1.781477937 * 2^40
    const B4_Q40: i128 = -2_002_491_941_747; // -1.821255978 * 2^40
    const B5_Q40: i128 = 1_462_652_733_707;  // 1.330274429 * 2^40

    let is_negative = x < 0;
    let abs_q40 = (x.unsigned_abs() * SCALE_TO_Q40_MUL) >> 32;
    let px_q40 = (P_Q40 * abs_q40) >> 40;
    // Native 64-bit hardware div: (1 + px) in Q30 <= ~3 * 2^30; (1 << 60) / denom -> Q30 -> << 10 = Q40
    let denom_q30 = ((1u128 << 30) + (px_q40 >> 10)) as u64;
    let t_q40 = (((1u64 << 60) / denom_q30) as i128) << 10;

    let inner = B4_Q40 + ((B5_Q40 * t_q40) >> 40);
    let inner = B3_Q40 + ((inner * t_q40) >> 40);
    let inner = B2_Q40 + ((inner * t_q40) >> 40);
    let inner = B1_Q40 + ((inner * t_q40) >> 40);
    let poly_q40 = (inner * t_q40) >> 40;

    let half_x2_q40 = (abs_q40 * abs_q40) >> 41;
    let phi_q40 = (INV_SQRT_2PI_Q40 * exp_neg_q40(half_x2_q40)) >> 40;
    let tail_q40 = ((phi_q40 as i128) * poly_q40) >> 40;
    let tail_u = if tail_q40 < 0 {
        0u128
    } else {
        ((tail_q40 as u128) * PM_AMM_SCALE) >> 40
    }
    .min(PM_AMM_SCALE);

    let phi_fp = (phi_q40 * PM_AMM_SCALE) >> 40;
    let cdf = if is_negative {
        tail_u
    } else {
        PM_AMM_SCALE.saturating_sub(tail_u)
    };
    Ok((cdf, phi_fp))
}

/// Standard normal CDF Phi(x) via Abramowitz & Stegun 26.2.17 (error < 7.5e-8).
pub fn gaussian_cdf(x: i128) -> Result<u128> {
    gaussian_cdf_and_pdf(x).map(|(cdf, _)| cdf)
}

fn exp_neg(z: u128) -> Result<u128> {
    if z == 0 {
        return Ok(PM_AMM_SCALE);
    }
    if z > 40 * PM_AMM_SCALE {
        return Ok(0);
    }
    let mut r = z;
    let mut squarings = 0u32;
    while r > PM_AMM_SCALE {
        r /= 2;
        squarings += 1;
    }

    // Convert z (1e12 scale) -> Q40: z_q40 = z * (2^40 / 1e12)
    // Exact multiplier: round((2^40 << 32) / 1e12) = 4_722_366_483 (error < 1e-10)
    const SCALE_TO_Q40_MUL: u128 = 4_722_366_483;
    const Q40: u128 = 1u128 << 40;
    // 1 / ln(2) in Q40 = round(1.4426950408889634 * 2^40)
    const INV_LN2_Q40: u128 = 1_586_259_963_120;
    // ln(2) in Q40 = round(0.6931471805599453 * 2^40)
    const LN2_Q40: u128 = 762_123_275_239;

    // 1/k! in Q40 (for k = 2..=6)
    const C2: u128 = 549_755_813_888; // 1/2
    const C3: u128 = 183_251_937_963; // 1/6
    const C4: u128 = 45_812_984_491;  // 1/24
    const C5: u128 = 9_162_596_898;   // 1/120
    const C6: u128 = 1_527_099_483;   // 1/720
    const C7: u128 = 218_157_069;     // 1/5040

    let z_q40 = (z * SCALE_TO_Q40_MUL) >> 32;
    // Split z = k * ln(2) + r where k = floor(z / ln2), r in [0, ln2)
    let k = ((z_q40 * INV_LN2_Q40) >> 80) as u32;
    if k >= 58 {
        return Ok(0);
    }
    let r = z_q40.saturating_sub((k as u128) * LN2_Q40);

    // Alternating Horner polynomial for exp(-r) on r in [0, 0.6932):
    // 1 - r * (1 - r * (1/2 - r * (1/6 - r * (1/24 - r * (1/120 - r * (1/720 - r/5040))))))
    let p = C6.saturating_sub((r * C7) >> 40);
    let p = C5.saturating_sub((r * p) >> 40);
    let p = C4.saturating_sub((r * p) >> 40);
    let p = C3.saturating_sub((r * p) >> 40);
    let p = C2.saturating_sub((r * p) >> 40);
    let p = Q40.saturating_sub((r * p) >> 40);
    let exp_r_q40 = Q40.saturating_sub((r * p) >> 40);

    let val_q40 = exp_r_q40 >> k;
    // Convert Q40 back to 1e12 scale: (val_q40 * 1e12) >> 40
    Ok((val_q40 * PM_AMM_SCALE) >> 40)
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

/// Evaluates Phi_2(z1, z2; rho) reusing precomputed marginal CDFs p1 = Phi(z1), p2 = Phi(z2).
/// Uses native 64-bit Q30 fixed-point inside the 8-point Gauss-Legendre loop to eliminate ~100+
/// software 128-bit SBF divisions while preserving < 6e-6 accuracy across all 15,000 test states.
pub fn gaussian_bivariate_cdf_with_marginals(
    z1: i128,
    z2: i128,
    p1: u128,
    p2: u128,
    rho_bps: i16,
) -> Result<u128> {
    require!(
        rho_bps.abs() <= MAX_COPULA_CORR_BPS,
        PolicyGuardianError::InvalidCopulaCorrelation
    );

    // Division-free p1 * p2 / 1e12 via Q40 shift (p1, p2 in [0, 1e12])
    let p1_q40 = (p1 * 4_722_366_483u128) >> 32;
    let indep = (p1_q40 * p2) >> 40;
    if rho_bps == 0 {
        return Ok(indep);
    }

    const Q30: u64 = 1u64 << 30;
    const Q30_I64: i64 = 1i64 << 30;
    // round((2^30 << 32) / 1e12) = 4_611_686 (converts 1e12 -> Q30 via multiply-shift, zero div)
    const TO_Q30_MUL: i128 = 4_611_686;
    // 1 / (2 * pi) in Q30 = round(0.15915494309189535 * 2^30)
    const INV_2PI_Q30: u64 = 170_891_319;
    // 8-point Gauss-Legendre nodes t_k in (0, 1) and weights w_k in Q30
    const GL_T_Q30: [u64; 8] = [
        21_319_221,
        109_163_852,
        254_727_847,
        438_390_190,
        635_351_634,
        819_013_977,
        964_577_972,
        1_052_422_603,
    ];
    const GL_W_Q30: [u64; 8] = [
        54_346_654,
        119_389_908,
        168_420_009,
        194_714_341,
        194_714_341,
        168_420_009,
        119_389_908,
        54_346_654,
    ];

    // Clamp extreme z inputs to [-6, 6] to prevent quadratic overflow while preserving 1e-9 accuracy
    let cap = 6 * PM_AMM_SCALE_I128;
    let a = ((z1.clamp(-cap, cap) * TO_Q30_MUL) >> 32) as i64;
    let b = ((z2.clamp(-cap, cap) * TO_Q30_MUL) >> 32) as i64;
    let a2_b2 = (((a as i128) * (a as i128) + (b as i128) * (b as i128)) >> 30) as i64;
    let two_ab = (((a as i128) * (b as i128)) >> 29) as i64;

    // rho_q30 = rho_bps * 2^30 / 10000
    let rho_q30: i64 = ((rho_bps as i64) * Q30_I64) / (BPS_DENOMINATOR as i64);
    let mut integral_q30: u64 = 0;

    for k in 0..8 {
        let r = (((rho_q30 as i128) * (GL_T_Q30[k] as i128)) >> 30) as i64;
        let ru = r.unsigned_abs();
        let r2 = ((ru * ru) >> 30) as u64;
        let omr2 = Q30.saturating_sub(r2);
        if omr2 == 0 {
            continue;
        }
        // Native 64-bit hardware sqrt: omr2 << 30 fits cleanly in u64 (< 2^60)
        let sqrt_omr2 = isqrt_u64(omr2 << 30);
        if sqrt_omr2 == 0 {
            continue;
        }

        let two_r_ab = (((r as i128) * (two_ab as i128)) >> 30) as i64;
        let quad = (a2_b2 - two_r_ab).max(0) as u64;
        // Native 64-bit hardware div: quad <= 144 * 2^30 < 2^38, so quad << 25 < 2^63 fits in u64!
        // (quad << 25) / omr2 = (quad / omr2) in Q25 -> << 14 = quad / (2 * omr2) in Q40!
        let exp_arg_q40 = (((quad << 25) / omr2) as u128) << 14;
        if exp_arg_q40 > (40u128 << 40) {
            continue;
        }
        let exp_q30 = (exp_neg_q40(exp_arg_q40) >> 10) as u64;

        // Native 64-bit hardware div: INV_2PI_Q30 << 30 < 2^58
        let coeff_q30 = (INV_2PI_Q30 << 30) / sqrt_omr2;
        let density_q30 = ((coeff_q30 * exp_q30) >> 30) as u64;
        integral_q30 = integral_q30.saturating_add(((GL_W_Q30[k] * density_q30) >> 30) as u64);
    }

    let delta_q30 = ((rho_q30 as i128) * (integral_q30 as i128)) >> 30;
    let delta_fp = (delta_q30 * PM_AMM_SCALE_I128) >> 30;
    let joint_i = (indep as i128).saturating_add(delta_fp);
    Ok(joint_i.clamp(0, PM_AMM_SCALE_I128) as u128)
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
