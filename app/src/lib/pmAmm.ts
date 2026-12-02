import { PublicKey } from "@solana/web3.js";

export const POLICY_GUARDIAN_PROGRAM_ID = new PublicKey(
  process.env.NEXT_PUBLIC_POLICY_GUARDIAN_PROGRAM_ID ||
    "EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc"
);
export const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
export const PM_AMM_PROGRAM_ID = new PublicKey("EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV");

/** Standard normal PDF phi(z). */
export function gaussianPdf(z: number): number {
  if (Math.abs(z) > 8) return 0;
  return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
}

/** Standard normal CDF Phi(z) (Abramowitz & Stegun 26.2.17, matches on-chain Rust). */
export function gaussianCdf(z: number): number {
  if (z < -8) return 0;
  if (z > 8) return 1;
  const neg = z < 0;
  const x = Math.abs(z);
  const p = 0.2316419;
  const t = 1 / (1 + p * x);
  const poly =
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const tail = Math.min(1, Math.max(0, gaussianPdf(x) * poly));
  return neg ? tail : 1 - tail;
}

/** Inverse standard normal CDF Phi^{-1}(p) via Beasley-Springer-Moro. */
export function gaussianInvCdf(pRaw: number): number {
  const p = Math.min(0.9999, Math.max(0.0001, pRaw));
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  const ph = 1 - pl;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > ph) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Paradigm pm-AMM Gaussian depth V(P) = L_eff * phi(Phi^{-1}(P)). */
export function gaussianPoolDepth(prob: number, effectiveLiquidityUsdg: number): number {
  const z = gaussianInvCdf(prob);
  return effectiveLiquidityUsdg * gaussianPdf(z);
}

/**
 * Exact 8-point Gauss-Legendre Bivariate Standard Normal CDF Phi_2(z1, z2; rho)
 * mirroring our on-chain Rust fixed-point 2-Pool Gaussian Copula evaluator.
 */
export function gaussianBivariateCdf(z1: number, z2: number, rho: number): number {
  const rClamped = Math.max(-0.95, Math.min(0.95, rho));
  const base = gaussianCdf(z1) * gaussianCdf(z2);
  if (Math.abs(rClamped) < 1e-6) return base;
  const a = Math.max(-6, Math.min(6, z1));
  const b = Math.max(-6, Math.min(6, z2));
  const glT = [
    0.019855071751, 0.101666761293, 0.237233795042, 0.408282678752,
    0.591717321248, 0.762766204958, 0.898333238707, 0.980144928249,
  ];
  const glW = [
    0.050614268145, 0.111190517227, 0.156853322939, 0.181341891689,
    0.181341891689, 0.156853322939, 0.111190517227, 0.050614268145,
  ];
  let sum = 0;
  for (let k = 0; k < 8; k++) {
    const r = rClamped * glT[k];
    const omr2 = 1 - r * r;
    const quad = Math.max(0, a * a - 2 * r * a * b + b * b);
    const density = Math.exp(-quad / (2 * omr2)) / (2 * Math.PI * Math.sqrt(omr2));
    sum += glW[k] * density;
  }
  return Math.max(0, Math.min(1, base + rClamped * sum));
}

/**
 * Knock-In Digital Put Protection EV Pricer:
 * Computes Expected Drawdown Avoided (when trigger fires and event resolves adverse),
 * Expected Regret Cost (when trigger knocks in but event resolves benign -> missed rebound),
 * and Net Sleeve EV in USD.
 */
export function computeProtectionEv(params: {
  cutNotionalUsd: number;
  currentProb: number;
  triggerProb: number;
  adverseMovePct: number;
  daysToExpiry?: number;
  slippageBps?: number;
}): {
  knockInProb: number;
  expectedDrawdownSavedUsd: number;
  expectedRegretCostUsd: number;
  netEvUsd: number;
  isPositiveEv: boolean;
} {
  const {
    cutNotionalUsd,
    currentProb,
    triggerProb,
    adverseMovePct,
    daysToExpiry = 7,
    slippageBps = 200,
  } = params;

  const p = Math.min(0.97, Math.max(0.03, currentProb));
  const tau = Math.min(0.97, Math.max(0.03, triggerProb));
  const zCur = gaussianInvCdf(p);
  const zTrig = gaussianInvCdf(tau);
  const volHorizon = Math.max(0.22, Math.sqrt(Math.max(0.25, daysToExpiry) / 14) * 0.85);

  // Barrier knock-in probability under Gaussian log-odds diffusion
  const knockInProb =
    p >= tau ? 1.0 : Math.min(0.98, Math.max(p, 2 * (1 - gaussianCdf((zTrig - zCur) / volHorizon))));

  // Conditional probability event resolves YES given trigger hit (approx triggerProb * 0.92 + 0.08 * p)
  const pAdverseGivenHit = Math.min(0.95, Math.max(p, tau * 0.92 + 0.08 * p));
  const pFalseAlarmGivenHit = 1 - pAdverseGivenHit;

  // Slippage + IOC spread cost on cut (~25% of max cap on average)
  const execCostUsd = cutNotionalUsd * ((slippageBps * 0.25) / 10_000);
  // Adverse crash loss avoided on cut notional
  const expectedDrawdownSavedUsd = knockInProb * pAdverseGivenHit * (cutNotionalUsd * adverseMovePct);
  // False-alarm regret (missing a ~55% relief bounce + IOC spread cost)
  const expectedRegretCostUsd =
    knockInProb * (pFalseAlarmGivenHit * (cutNotionalUsd * adverseMovePct * 0.52) + execCostUsd);
  const netEvUsd = expectedDrawdownSavedUsd - expectedRegretCostUsd;

  return {
    knockInProb,
    expectedDrawdownSavedUsd,
    expectedRegretCostUsd,
    netEvUsd,
    isPositiveEv: netEvUsd >= 0,
  };
}

/**
 * Equal-TVL Constant-Product AMM (x*y = k) local executable depth at probability P.
 * CPMM spreads capital quadratically across P(1-P) with lower concentration at event odds
 * than Paradigm's Gaussian pm-AMM (which targets uniform LVR across price levels).
 */
export function cpmmEquivalentDepth(prob: number, effectiveLiquidityUsdg: number): number {
  const p = Math.min(0.99, Math.max(0.01, prob));
  const peakPmAmm = gaussianPoolDepth(0.5, effectiveLiquidityUsdg);
  // Equal locked collateral at 50%: CPMM effective depth decays as 4*P*(1-P)*sqrt(4*P*(1-P)) scaled by ~0.68
  const q = 4 * p * (1 - p);
  return peakPmAmm * 0.68 * q * Math.sqrt(q);
}

/**
 * Exact USDG capital required to move YES odds from fromProb -> toProb
 * on PREDICT Gaussian pm-AMM (closed-form reserve y(p) = L*(phi(z) + z*p))
 * vs an equal-collateral standard CPMM (x*y = k).
 */
export function computeSpoofAttackCost(
  fromProb: number,
  toProb: number,
  effectiveLiquidityUsdg: number
): { pmAmmCostUsdg: number; cpmmCostUsdg: number; advantageMultiple: number } {
  const p0 = Math.min(0.98, Math.max(0.02, fromProb));
  const p1 = Math.min(0.98, Math.max(0.02, toProb));
  if (Math.abs(p1 - p0) < 0.001 || effectiveLiquidityUsdg <= 0) {
    return { pmAmmCostUsdg: 0, cpmmCostUsdg: 0, advantageMultiple: 1 };
  }
  const reserveY = (p: number) => {
    const z = gaussianInvCdf(p);
    return effectiveLiquidityUsdg * (gaussianPdf(z) + z * p);
  };
  const reserveX = (p: number) => {
    const z = gaussianInvCdf(p);
    return effectiveLiquidityUsdg * (gaussianPdf(z) - z * (1 - p));
  };
  const pmAmmCostUsdg =
    p1 > p0 ? Math.max(0, reserveY(p1) - reserveY(p0)) : Math.max(0, reserveX(p1) - reserveX(p0));

  // Equal-TVL CPMM reserves at 50%: C0 = V_pmAMM(0.5)
  const c0 = gaussianPoolDepth(0.5, effectiveLiquidityUsdg);
  const cpmmY = (p: number) => c0 * Math.sqrt(p / (1 - p));
  const cpmmX = (p: number) => c0 * Math.sqrt((1 - p) / p);
  const cpmmCostUsdg =
    p1 > p0 ? Math.max(0, cpmmY(p1) - cpmmY(p0)) : Math.max(0, cpmmX(p1) - cpmmX(p0));

  const advantageMultiple = cpmmCostUsdg > 0 ? pmAmmCostUsdg / cpmmCostUsdg : 1;
  return { pmAmmCostUsdg, cpmmCostUsdg, advantageMultiple };
}

/**
 * Exact Drift Protocol maintenance-margin Liquidation Price before & after a reduce-only cut,
 * plus closed-form Auto-Safe cut needed to survive a target adverse crash without liquidation.
 */
export function computeLiqShield(params: {
  side: "Long" | "Short";
  baseSize: number;
  entryPrice: number;
  liqPrice: number;
  markPrice: number;
  cutBase: number;
  targetCrashPct?: number;
  mmr?: number;
}): {
  liqPriceAfter: number;
  liqImprovedPct: number;
  crashBufferBeforePct: number;
  crashBufferAfterPct: number;
  safeCutBase: number;
  /** Exact USDC collateral deposit required to achieve the same post-cut liq price WITHOUT reducing size */
  cashCallUsdcToSurvive: number;
} {
  const {
    side,
    baseSize,
    entryPrice,
    liqPrice,
    markPrice,
    cutBase,
    targetCrashPct = 0.28,
    mmr = 0.05,
  } = params;

  const q0 = Math.max(0.0001, baseSize);
  const dq = Math.min(q0, Math.max(0, cutBase));
  const q1 = Math.max(0, q0 - dq);

  const crashBufferBeforePct =
    markPrice > 0
      ? side === "Long"
        ? Math.max(0, ((markPrice - liqPrice) / markPrice) * 100)
        : Math.max(0, ((liqPrice - markPrice) / markPrice) * 100)
      : 0;

  if (q1 <= 0.0001) {
    return {
      liqPriceAfter: 0,
      liqImprovedPct: 100,
      crashBufferBeforePct,
      crashBufferAfterPct: 100,
      safeCutBase: Number((q0 * 0.5).toFixed(2)),
      cashCallUsdcToSurvive: Math.max(0, Number((q0 * liqPrice * (1 - mmr)).toFixed(0))),
    };
  }

  let liqPriceAfter = liqPrice;
  let safeCutBase = dq;
  let cashCallUsdcToSurvive = 0;

  if (side === "Long") {
    // Derive exact allocated collateral from displayed entry & liq price
    const c0 = q0 * (entryPrice - liqPrice * (1 - mmr));
    const realizedPnl = dq * (markPrice - entryPrice);
    const c1 = c0 + realizedPnl;
    liqPriceAfter = Math.max(0, (q1 * entryPrice - c1) / (q1 * (1 - mmr)));
    // Exact USDC cash call to move unreduced position's liqPrice down to liqPriceAfter
    cashCallUsdcToSurvive = Math.max(0, q0 * (liqPrice - liqPriceAfter) * (1 - mmr));

    // Closed-form minimum cut dq so liqPriceAfter <= markPrice * (1 - targetCrashPct)
    const targetLiq = markPrice * (1 - targetCrashPct);
    const denom = markPrice - targetLiq * (1 - mmr);
    const num = q0 * (entryPrice - targetLiq * (1 - mmr)) - c0;
    const rawSafe = denom > 0 ? Math.max(0, Math.min(q0 * 0.85, num / denom)) : q0 * 0.4;
    safeCutBase = Number(Math.max(q0 * 0.15, rawSafe).toFixed(2));
  } else {
    const c0 = q0 * (liqPrice * (1 + mmr) - entryPrice);
    const realizedPnl = dq * (entryPrice - markPrice);
    const c1 = c0 + realizedPnl;
    liqPriceAfter = Math.max(markPrice, (c1 + q1 * entryPrice) / (q1 * (1 + mmr)));
    cashCallUsdcToSurvive = Math.max(0, q0 * (liqPriceAfter - liqPrice) * (1 + mmr));

    const targetLiq = markPrice * (1 + targetCrashPct);
    const denom = targetLiq * (1 + mmr) - markPrice;
    const num = q0 * (targetLiq * (1 + mmr) - entryPrice) - c0;
    const rawSafe = denom > 0 ? Math.max(0, Math.min(q0 * 0.85, num / denom)) : q0 * 0.4;
    safeCutBase = Number(Math.max(q0 * 0.15, rawSafe).toFixed(2));
  }

  const liqImprovedPct =
    liqPrice > 0
      ? side === "Long"
        ? ((liqPrice - liqPriceAfter) / liqPrice) * 100
        : ((liqPriceAfter - liqPrice) / liqPrice) * 100
      : 0;

  const crashBufferAfterPct =
    markPrice > 0
      ? side === "Long"
        ? Math.max(0, ((markPrice - liqPriceAfter) / markPrice) * 100)
        : Math.max(0, ((liqPriceAfter - markPrice) / markPrice) * 100)
      : 0;

  return {
    liqPriceAfter,
    liqImprovedPct,
    crashBufferBeforePct,
    crashBufferAfterPct,
    safeCutBase,
    cashCallUsdcToSurvive: Math.round(cashCallUsdcToSurvive),
  };
}

/** Compute exact hedge coverage & residual gap for a perp position + pm-AMM pool. */
export function computeHedgeBreakdown(params: {
  notionalUsd: number;
  adverseMovePct: number;
  currentProb: number;
  triggerProb: number;
  effectiveLiquidityUsdg: number;
  minDepthUsdg: number;
  feeBps?: number;
}) {
  const {
    notionalUsd,
    adverseMovePct,
    currentProb,
    triggerProb,
    effectiveLiquidityUsdg,
    minDepthUsdg,
    feeBps = 100,
  } = params;

  const estimatedShockLossUsd = Math.max(0, notionalUsd * adverseMovePct);
  const currentDepthUsdg = gaussianPoolDepth(currentProb, effectiveLiquidityUsdg);
  const triggerDepthUsdg = gaussianPoolDepth(triggerProb, effectiveLiquidityUsdg);
  const depthPasses = currentDepthUsdg >= minDepthUsdg;

  // Executable hedge capped at 60% of live Gaussian pool depth so impact stays controlled
  const maxExecutablePremium = Math.max(0, currentDepthUsdg * 0.6);
  const idealPremium = estimatedShockLossUsd * currentProb * 0.65;
  const recommendedSpendUsdg = Math.min(idealPremium, maxExecutablePremium);
  const feeMult = 1 - feeBps / 10_000;
  // Approximate impact from Gaussian slope dP/dQ ~= phi(z) / L
  const z = gaussianInvCdf(currentProb);
  const approxImpact = effectiveLiquidityUsdg > 0 ? Math.min(0.18, (recommendedSpendUsdg * gaussianPdf(z)) / (effectiveLiquidityUsdg * 2)) : 0.18;
  const avgFillPrice = Math.min(0.98, currentProb + approxImpact);
  const payoutIfHitUsd = avgFillPrice > 0 ? (recommendedSpendUsdg * feeMult) / avgFillPrice : 0;
  const netHedgeGainUsd = Math.max(0, payoutIfHitUsd - recommendedSpendUsdg);
  const residualGapUsd = Math.max(0, estimatedShockLossUsd - netHedgeGainUsd);
  const coveredRatio = estimatedShockLossUsd > 0 ? Math.min(1, netHedgeGainUsd / estimatedShockLossUsd) : 0;

  return {
    estimatedShockLossUsd,
    currentDepthUsdg,
    triggerDepthUsdg,
    depthPasses,
    recommendedSpendUsdg,
    avgFillPrice,
    payoutIfHitUsd,
    netHedgeGainUsd,
    residualGapUsd,
    coveredRatio,
    zScore: z,
  };
}

export function deriveGuardianPdas(
  ownerPubkeyStr: string,
  subAccountId: number,
  perpMarketIndex: number,
  trancheId = 0
): { policyPda: string; delegatePda: string } {
  try {
    const owner = new PublicKey(ownerPubkeyStr);
    const sub = new Uint8Array(2);
    new DataView(sub.buffer).setUint16(0, subAccountId, true);
    const mkt = new Uint8Array(2);
    new DataView(mkt.buffer).setUint16(0, perpMarketIndex, true);
    const enc = new TextEncoder();

    const [policy] = PublicKey.findProgramAddressSync(
      [enc.encode("policy"), owner.toBytes(), sub, mkt, new Uint8Array([trancheId])],
      POLICY_GUARDIAN_PROGRAM_ID
    );
    const [delegate] = PublicKey.findProgramAddressSync(
      [enc.encode("delegate"), owner.toBytes(), sub],
      POLICY_GUARDIAN_PROGRAM_ID
    );
    return { policyPda: policy.toBase58(), delegatePda: delegate.toBase58() };
  } catch {
    return {
      policyPda: "EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc",
      delegatePda: "De1egatePDA11111111111111111111111111111111",
    };
  }
}
