/**
 * Pure Gaussian `pm-AMM` (Paradigm / PREDICT Spark) & 2-Pool Gaussian Copula math.
 * Matches `programs/policy-guardian/src/math.rs` fixed-point invariants.
 */

const INV_SQRT_2PI = 0.3989422804014327;
const SQRT_2 = 1.4142135623730951;

/** Standard normal PDF phi(z). */
export function normalPdf(z: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * z * z);
}

/** Standard normal CDF Phi(z) via Abramowitz & Stegun 7.1.26 (max error < 1.5e-7). */
export function normalCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / SQRT_2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t) *
    Math.exp(-x * x);
  return 0.5 * (1 + sign * (1 - poly));
}

/** Inverse standard normal CDF Phi^{-1}(p) (Acklam rational approximation). */
export function normalInvCdf(pRaw: number): number {
  const p = Math.min(0.999999, Math.max(0.000001, pRaw));
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2,
    -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];

  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(
    (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  );
}

export interface GaussianPoolQuote {
  /** Implied YES probability P in (0, 1). */
  impliedProb: number;
  /** Implied YES probability in basis points (0..10000). */
  impliedProbBps: number;
  /** Effective Leaf-Drop liquidity L_eff = L0 * sqrt(remaining / duration) when dynamic. */
  effectiveL: number;
  /** Gaussian executable pool value V(P) = L_eff * phi(Phi^{-1}(P)) in USDG. */
  executableDepthUsd: number;
  /** Marginal YES/NO depth per 1% probability move in USDG. */
  marginalDepthPer1PctUsd: number;
}

/**
 * Evaluates a PREDICT Spark Gaussian `pm-AMM` pool directly from on-chain reserves.
 * Supports static and dynamic Leaf-Drop decay (`L_eff = L0 * sqrt(tau / T)`).
 */
export function evaluateGaussianPoolQuote(params: {
  yesReserveUsd: number;
  noReserveUsd: number;
  initialL: number;
  isDynamic?: boolean;
  remainingSec?: number;
  totalDurationSec?: number;
}): GaussianPoolQuote {
  let effectiveL = Math.max(1e-6, params.initialL);
  if (
    params.isDynamic &&
    params.totalDurationSec &&
    params.totalDurationSec > 0 &&
    params.remainingSec !== undefined
  ) {
    const frac = Math.min(1, Math.max(0.01, params.remainingSec / params.totalDurationSec));
    effectiveL = params.initialL * Math.sqrt(frac);
  }

  // Solve Gaussian pm-AMM reserve identity: (y - x) / L = z where P = Phi(z)
  // Note: pm-AMM invariant holds x = L*(phi(z) + z*(1-Phi(z))) and y = L*(phi(z) - z*Phi(z)), so x - y = L*z?
  // In EwanSpark/pmAMM: y_reserve - x_reserve = L * z where P = Phi((no - yes) / L)
  const z = (params.noReserveUsd - params.yesReserveUsd) / effectiveL;
  const impliedProb = normalCdf(z);
  const pdf = normalPdf(z);
  const executableDepthUsd = effectiveL * pdf;
  const marginalDepthPer1PctUsd = executableDepthUsd * 0.01;

  return {
    impliedProb,
    impliedProbBps: Math.round(impliedProb * 10_000),
    effectiveL,
    executableDepthUsd,
    marginalDepthPer1PctUsd,
  };
}

/**
 * Evaluates 2-Pool Bivariate Gaussian Copula joint probability Phi_2(z1, z2; rho)
 * via 6-point Gauss-Legendre quadrature (matches on-chain `math.rs::bivariate_normal_cdf_bps`).
 */
export function evaluateGaussianCopula(p1: number, p2: number, rho: number): {
  jointProb: number;
  jointProbBps: number;
  independentProb: number;
  correlationLiftBps: number;
} {
  const r = Math.min(0.95, Math.max(-0.95, rho));
  const z1 = normalInvCdf(p1);
  const z2 = normalInvCdf(p2);
  const independentProb = p1 * p2;

  if (Math.abs(r) < 1e-6) {
    return {
      jointProb: independentProb,
      jointProbBps: Math.round(independentProb * 10_000),
      independentProb,
      correlationLiftBps: 0,
    };
  }

  // 6-point Gauss-Legendre nodes/weights on [0, r] using Drezner-Wesolowsky identity
  const nodes = [0.03376524, 0.16939531, 0.38069041, 0.61930959, 0.83060469, 0.96623476];
  const weights = [0.08566225, 0.18038079, 0.23395697, 0.23395697, 0.18038079, 0.08566225];

  let integral = 0;
  for (let i = 0; i < nodes.length; i++) {
    const t = r * nodes[i];
    const denom = Math.sqrt(1 - t * t);
    const exponent = -(z1 * z1 - 2 * t * z1 * z2 + z2 * z2) / (2 * (1 - t * t));
    integral += (weights[i] * r * Math.exp(exponent)) / (2 * Math.PI * denom);
  }

  const jointProb = Math.min(1, Math.max(0, independentProb + integral));
  return {
    jointProb,
    jointProbBps: Math.round(jointProb * 10_000),
    independentProb,
    correlationLiftBps: Math.round((jointProb - independentProb) * 10_000),
  };
}

/**
 * Estimates capital required (USDG) to spoof a Gaussian pm-AMM pool from `currentProb` to `targetProb`.
 */
export function computeSpoofAttackCost(params: {
  effectiveL: number;
  currentProb: number;
  targetProb: number;
}): number {
  const z0 = normalInvCdf(params.currentProb);
  const z1 = normalInvCdf(params.targetProb);
  if (Math.abs(z1 - z0) < 1e-6) return 0;
  const v0 = params.effectiveL * normalPdf(z0);
  const v1 = params.effectiveL * normalPdf(z1);
  // Trapezoidal integral of executable depth across probability shift
  return Math.abs(params.targetProb - params.currentProb) * 0.5 * (v0 + v1) * 4;
}

/**
 * Computes net SOL profit for a permissionless searcher cranking a Taper Policy PDA.
 */
export function computeNetSearcherProfit(params: {
  crankBountyLamports: bigint;
  baseFeeLamports?: bigint;
  priorityFeeLamports?: bigint;
}): { profitable: boolean; netLamports: bigint; netSol: number } {
  const fee = (params.baseFeeLamports ?? 5_000n) + (params.priorityFeeLamports ?? 0n);
  const netLamports = params.crankBountyLamports - fee;
  return {
    profitable: netLamports > 0n,
    netLamports,
    netSol: Number(netLamports) / 1e9,
  };
}
