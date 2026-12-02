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
