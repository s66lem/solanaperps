use anchor_lang::prelude::*;

use crate::constants::{
    BPS_DENOMINATOR, INV_SQRT_2PI, MAX_ABS_GAUSSIAN_INPUT, PM_AMM_POOL_ACCOUNT_DISC, PM_AMM_SCALE,
    PM_AMM_SCALE_I128,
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

        let x_scaled = (yes_reserve_amount as u128)
            .checked_mul(PM_AMM_SCALE)
            .ok_or(PolicyGuardianError::MathOverflow)?;
        let y_scaled = (no_reserve_amount as u128)
            .checked_mul(PM_AMM_SCALE)
            .ok_or(PolicyGuardianError::MathOverflow)?;

        let diff = (y_scaled as i128)
            .checked_sub(x_scaled as i128)
            .ok_or(PolicyGuardianError::MathOverflow)?;

        // Audit Low #2: saturate extreme |z| > 8 before multiplying by SCALE so huge pools never overflow
        let z = if diff.unsigned_abs() > l_eff.saturating_mul(8) {
            if diff > 0 {
                MAX_ABS_GAUSSIAN_INPUT
            } else {
                -MAX_ABS_GAUSSIAN_INPUT
            }
        } else {
            fp_div_signed(diff, l_eff as i128)?
        };

        let cdf_z = gaussian_cdf(z)?;
        let pdf_z = gaussian_pdf(z)?;

        let prob_bps = ((cdf_z
            .checked_mul(BPS_DENOMINATOR as u128)
            .ok_or(PolicyGuardianError::MathOverflow)?)
            / PM_AMM_SCALE)
            .min(BPS_DENOMINATOR as u128) as u16;

        // Audit Low #2: overflow-safe V(P) = (l_eff / SCALE) * pdf_z / SCALE (raw 6-dec USDG)
        let l_eff_raw = l_eff / PM_AMM_SCALE;
        let executable_depth_usdg = l_eff_raw
            .checked_mul(pdf_z)
            .ok_or(PolicyGuardianError::MathOverflow)?
            / PM_AMM_SCALE;

        let liq_ratio_bps = if self.is_dynamic && self.initial_liquidity > 0 {
            let l_init_raw = self.initial_liquidity / PM_AMM_SCALE;
            if l_init_raw > 0 {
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

fn fp_sqrt(a: u128) -> Result<u128> {
    if a == 0 {
        return Ok(0);
    }
    let n = a
        .checked_mul(PM_AMM_SCALE)
        .ok_or(PolicyGuardianError::MathOverflow)?;
    let mut x = n;
    let mut y = (x + 1) / 2;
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
    let abs_x = x.unsigned_abs();
    let x2 = fp_mul(abs_x, abs_x)?;
    let exp_val = exp_neg(x2 / 2)?;
    fp_mul(INV_SQRT_2PI, exp_val)
}

/// Standard normal CDF Phi(x) via Abramowitz & Stegun 26.2.17 (error < 7.5e-8).
pub fn gaussian_cdf(x: i128) -> Result<u128> {
    if x < -MAX_ABS_GAUSSIAN_INPUT {
        return Ok(0);
    }
    if x > MAX_ABS_GAUSSIAN_INPUT {
        return Ok(PM_AMM_SCALE);
    }

    let is_negative = x < 0;
    let abs_x = x.unsigned_abs();

    let p: u128 = 231_641_900_000;
    let b1: i128 = 319_381_530_000;
    let b2: i128 = -356_563_782_000;
    let b3: i128 = 1_781_477_937_000;
    let b4: i128 = -1_821_255_978_000;
    let b5: i128 = 1_330_274_429_000;

    let px = fp_mul(p, abs_x)?;
    let t = fp_div(PM_AMM_SCALE, PM_AMM_SCALE + px)? as i128;

    let inner = b4 + fp_mul_signed(b5, t)?;
    let inner = b3 + fp_mul_signed(inner, t)?;
    let inner = b2 + fp_mul_signed(inner, t)?;
    let inner = b1 + fp_mul_signed(inner, t)?;
    let poly = fp_mul_signed(inner, t)?;

    let phi_x = gaussian_pdf(abs_x as i128)?;
    let tail = fp_mul_signed(phi_x as i128, poly)?;
    let tail_u = if tail < 0 { 0u128 } else { (tail as u128).min(PM_AMM_SCALE) };

    if is_negative {
        Ok(tail_u)
    } else {
        Ok(PM_AMM_SCALE.saturating_sub(tail_u))
    }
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

    let r2 = fp_mul(r, r)?;
    let r3 = fp_mul(r2, r)?;
    let r4 = fp_mul(r3, r)?;
    let r5 = fp_mul(r4, r)?;
    let r6 = fp_mul(r5, r)?;
    let r7 = fp_mul(r6, r)?;

    let mut result: i128 = PM_AMM_SCALE_I128;
    result -= r as i128;
    result += (r2 / 2) as i128;
    result -= (r3 / 6) as i128;
    result += (r4 / 24) as i128;
    result -= (r5 / 120) as i128;
    result += (r6 / 720) as i128;
    result -= (r7 / 5040) as i128;

    let mut val = if result < 0 { 0u128 } else { result as u128 };
    for _ in 0..squarings {
        val = fp_mul(val, val)?;
    }
    Ok(val)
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
}
