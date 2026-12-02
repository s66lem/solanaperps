import { PublicKey } from "@solana/web3.js";

export const PM_AMM_PROGRAM_ID = new PublicKey("EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV");
export const PM_AMM_POOL_DISC = Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]);
export const PM_AMM_SCALE = 1_000_000_000_000n; // 1e12
export const USDG_DECIMALS = 1_000_000; // 1e6

export interface PmAmmPoolAccount {
  market: PublicKey;
  yesReserve: PublicKey;
  noReserve: PublicKey;
  collateralReserve: PublicKey;
  lpMint: PublicKey;
  /** Raw liquidity parameter scaled by 1e12 (in raw 6-decimal token * 1e12 space) */
  liquidityParam: bigint;
  initialLiquidity: bigint;
  creationTime: number;
  maturityTime: number;
  isDynamic: boolean;
  /** Raw 6-decimal USDG collateral */
  totalCollateralRaw: bigint;
  feeBps: number;
  bump: number;
}

export interface PmAmmQuote {
  probYes: number;
  probBps: number;
  /** Effective liquidity L_eff in human USDG units */
  effectiveLiquidityUsdg: number;
  /** Paradigm Gaussian pool depth V(P) = L_eff * phi(z) in human USDG units */
  executableDepthUsdg: number;
  /** V(P) in raw 6-decimal USDG units (matches on-chain u64 gate) */
  executableDepthRaw: bigint;
  totalCollateralUsdg: number;
  totalCollateralRaw: bigint;
  yesReserveUsdg: number;
  noReserveUsdg: number;
  /** Max USDG trade size before moving implied probability by >200 bps */
  maxOrderWithin200BpsUsdg: number;
}

export interface SwapQuoteResult {
  amountInUsdg: number;
  amountOutTokens: number;
  effectiveAvgPrice: number;
  priceBefore: number;
  priceAfter: number;
  priceImpactBps: number;
}

export interface EventHedgePlan {
  perpNotionalUsd: number;
  estimatedAdverseLossUsd: number;
  hedgeSide: "YES" | "NO";
  /** Current pm-AMM implied probability for the adverse outcome */
  adverseProb: number;
  /** Optimal USDG spend to purchase binary hedge tokens */
  recommendedHedgeSpendUsdg: number;
  /** Outcome tokens received (each pays 1 USDG if adverse outcome resolves) */
  hedgePayoutIfEventHitsUsd: number;
  /** Effective avg fill price per outcome token including Gaussian impact */
  effectiveFillPrice: number;
  priceImpactBps: number;
  /** Residual unhedged loss after hedge payout (covered by Policy Guardian PDA reduce-only cut) */
  residualGapUsd: number;
  /** Recommended fraction of perp position (0..1) for Policy Guardian PDA to auto-deleverage */
  recommendedAutoReducePct: number;
  poolThinWarning: boolean;
}

function readU128LE(buf: Buffer, offset: number): bigint {
  return buf.readBigUInt64LE(offset) + (buf.readBigUInt64LE(offset + 8) << 64n);
}

/** Binary-exact parser matching `EwanSpark/pmAMM` `Pool` (228 bytes). */
export function parsePmAmmPool(data: Buffer): PmAmmPoolAccount {
  if (data.length < 228) {
    throw new Error(`Invalid pm-AMM Pool length: ${data.length} < 228`);
  }
  if (!data.subarray(0, 8).equals(PM_AMM_POOL_DISC)) {
    throw new Error("Invalid pm-AMM Pool discriminator");
  }
  return {
    market: new PublicKey(data.subarray(8, 40)),
    yesReserve: new PublicKey(data.subarray(40, 72)),
    noReserve: new PublicKey(data.subarray(72, 104)),
    collateralReserve: new PublicKey(data.subarray(104, 136)),
    lpMint: new PublicKey(data.subarray(136, 168)),
    liquidityParam: readU128LE(data, 168),
    initialLiquidity: readU128LE(data, 184),
    creationTime: Number(data.readBigInt64LE(200)),
    maturityTime: Number(data.readBigInt64LE(208)),
    isDynamic: data[216] !== 0,
    totalCollateralRaw: data.readBigUInt64LE(217),
    feeBps: data.readUInt16LE(225),
    bump: data[227],
  };
}

/** Read SPL Token / Token-2022 `amount` (offset 64..72). */
export function parseSplTokenAmount(data: Buffer): bigint {
  if (data.length < 72) {
    throw new Error(`Invalid SPL Token account length: ${data.length}`);
  }
  return data.readBigUInt64LE(64);
}

/** Standard normal PDF phi(z). */
export function gaussianPdf(z: number): number {
  if (Math.abs(z) > 8) return 0;
  return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
}

/** Standard normal CDF Phi(z) using Abramowitz & Stegun 26.2.17 (matches on-chain Rust). */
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

/** Effective liquidity parameter L_eff in human USDG units. */
export function computeEffectiveLiquidityUsdg(pool: PmAmmPoolAccount, nowSec: number): number {
  const baseL = Number(pool.liquidityParam) / 1e18; // raw_6dec * 1e12 = 1e18
  if (!pool.isDynamic) return baseL;
  const initL = Number(pool.initialLiquidity) / 1e18;
  const total = pool.maturityTime - pool.creationTime;
  const rem = pool.maturityTime - nowSec;
  if (rem <= 0 || total <= 0) return 0;
  if (rem >= total) return initL;
  return initL * Math.sqrt(rem / total);
}

/** Solve Gaussian pm-AMM swap output via Newton-Raphson (matches `EwanSpark/pmAMM` invariant.rs). */
export function solvePmAmmSwap(
  yesReserveUsdg: number,
  noReserveUsdg: number,
  liquidityUsdg: number,
  amountInTokens: number,
  isYesToNo: boolean
): { amountOutTokens: number; newYes: number; newNo: number; priceAfter: number } {
  if (liquidityUsdg <= 0 || amountInTokens <= 0) {
    return {
      amountOutTokens: 0,
      newYes: yesReserveUsdg,
      newNo: noReserveUsdg,
      priceAfter: liquidityUsdg > 0 ? gaussianCdf((noReserveUsdg - yesReserveUsdg) / liquidityUsdg) : 0.5,
    };
  }

  const L = liquidityUsdg;
  if (isYesToNo) {
    const xFix = yesReserveUsdg + amountInTokens;
    let y = Math.max(1e-9, noReserveUsdg - amountInTokens * 0.5);
    for (let i = 0; i < 50; i++) {
      const d = y - xFix;
      const z = d / L;
      const f = d * gaussianCdf(z) + L * gaussianPdf(z) - y;
      if (Math.abs(f) <= 1e-10 * L) break;
      const df = gaussianCdf(z) - 1;
      if (Math.abs(df) < 1e-12) break;
      y = Math.max(1e-9, y - f / df);
    }
    const out = Math.max(0, noReserveUsdg - y);
    return {
      amountOutTokens: out,
      newYes: xFix,
      newNo: y,
      priceAfter: gaussianCdf((y - xFix) / L),
    };
  } else {
    const yFix = noReserveUsdg + amountInTokens;
    let x = Math.max(1e-9, yesReserveUsdg - amountInTokens * 0.5);
    for (let i = 0; i < 50; i++) {
      const d = yFix - x;
      const z = d / L;
      const f = d * gaussianCdf(z) + L * gaussianPdf(z) - yFix;
      if (Math.abs(f) <= 1e-10 * L) break;
      const df = -gaussianCdf(z);
      if (Math.abs(df) < 1e-12) break;
      x = Math.max(1e-9, x - f / df);
    }
    const out = Math.max(0, yesReserveUsdg - x);
    return {
      amountOutTokens: out,
      newYes: x,
      newNo: yFix,
      priceAfter: gaussianCdf((yFix - x) / L),
    };
  }
}

/**
 * Quote buying YES or NO with USDG via PREDICT's compound route:
 * 1) Mint complete set: `usdgIn * (1 - fee)` -> `m` YES + `m` NO
 * 2) Swap unwanted side into desired side on the Gaussian pm-AMM pool
 */
export function quoteBuyOutcome(
  yesReserveUsdg: number,
  noReserveUsdg: number,
  liquidityUsdg: number,
  feeBps: number,
  usdgIn: number,
  buyYes: boolean
): SwapQuoteResult {
  const priceBefore = liquidityUsdg > 0 ? gaussianCdf((noReserveUsdg - yesReserveUsdg) / liquidityUsdg) : 0.5;
  const sidePriceBefore = buyYes ? priceBefore : 1 - priceBefore;
  const minted = usdgIn * (1 - feeBps / 10_000);
  // Buying YES: keep minted YES, swap minted NO -> extra YES (isYesToNo = false)
  // Buying NO:  keep minted NO,  swap minted YES -> extra NO (isYesToNo = true)
  const swapRes = solvePmAmmSwap(yesReserveUsdg, noReserveUsdg, liquidityUsdg, minted, !buyYes);
  const totalOut = minted + swapRes.amountOutTokens;
  const effectiveAvgPrice = totalOut > 0 ? usdgIn / totalOut : 1;
  const sidePriceAfter = buyYes ? swapRes.priceAfter : 1 - swapRes.priceAfter;
  const priceImpactBps = Math.round(Math.abs(sidePriceAfter - sidePriceBefore) * 10_000);

  return {
    amountInUsdg: usdgIn,
    amountOutTokens: totalOut,
    effectiveAvgPrice,
    priceBefore: sidePriceBefore,
    priceAfter: sidePriceAfter,
    priceImpactBps,
  };
}

/** Evaluate full pool quote, Gaussian depth V(P), and 200bps executable depth. */
export function evaluatePoolQuote(
  pool: PmAmmPoolAccount,
  yesReserveRaw: bigint,
  noReserveRaw: bigint,
  nowSec: number
): PmAmmQuote {
  const lEffUsdg = computeEffectiveLiquidityUsdg(pool, nowSec);
  const yesUsdg = Number(yesReserveRaw) / USDG_DECIMALS;
  const noUsdg = Number(noReserveRaw) / USDG_DECIMALS;
  const collUsdg = Number(pool.totalCollateralRaw) / USDG_DECIMALS;

  if (lEffUsdg <= 0) {
    return {
      probYes: 0.5,
      probBps: 5000,
      effectiveLiquidityUsdg: 0,
      executableDepthUsdg: 0,
      executableDepthRaw: 0n,
      totalCollateralUsdg: collUsdg,
      totalCollateralRaw: pool.totalCollateralRaw,
      yesReserveUsdg: yesUsdg,
      noReserveUsdg: noUsdg,
      maxOrderWithin200BpsUsdg: 0,
    };
  }

  const z = (noUsdg - yesUsdg) / lEffUsdg;
  const probYes = gaussianCdf(z);
  const probBps = Math.min(10_000, Math.max(0, Math.floor(probYes * 10_000)));
  const depthUsdg = lEffUsdg * gaussianPdf(z);

  // First-order Gaussian depth for a 200 bps (0.02) probability move:
  // dP/dQ ~= phi(z) / L_eff => deltaQ_200bps ~= 0.02 * L_eff / phi(z) capped by pool depth
  // Actually in binary terms, moving z by deltaZ = 0.02 / phi(z) requires ~ 0.02 * L_eff * (1 / phi(z))?
  // Better: compute exact binary search on `quoteBuyOutcome` for <= 200 bps price impact!
  let lo = 0;
  let hi = Math.max(1, collUsdg * 2);
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    const q = quoteBuyOutcome(yesUsdg, noUsdg, lEffUsdg, pool.feeBps, mid, true);
    if (q.priceImpactBps <= 200) lo = mid;
    else hi = mid;
  }

  return {
    probYes,
    probBps,
    effectiveLiquidityUsdg: lEffUsdg,
    executableDepthUsdg: depthUsdg,
    executableDepthRaw: BigInt(Math.floor(depthUsdg * USDG_DECIMALS)),
    totalCollateralUsdg: collUsdg,
    totalCollateralRaw: pool.totalCollateralRaw,
    yesReserveUsdg: yesUsdg,
    noReserveUsdg: noUsdg,
    maxOrderWithin200BpsUsdg: Number(lo.toFixed(2)),
  };
}

/**
 * Size a PREDICT pm-AMM event-insurance leg against a Drift perp position
 * and compute the exact residual gap that Policy Guardian PDA should auto-deleverage.
 */
export function sizeEventHedge(params: {
  perpNotionalUsd: number;
  adverseMovePct: number; // e.g. 0.15 for -15% shock
  targetCoveragePct: number; // e.g. 0.50 to insure 50% of shock with pm-AMM
  adverseOutcomeIsYes: boolean;
  pool: PmAmmPoolAccount;
  yesReserveRaw: bigint;
  noReserveRaw: bigint;
  nowSec: number;
  maxHedgeImpactBps?: number;
}): EventHedgePlan {
  const {
    perpNotionalUsd,
    adverseMovePct,
    targetCoveragePct,
    adverseOutcomeIsYes,
    pool,
    yesReserveRaw,
    noReserveRaw,
    nowSec,
    maxHedgeImpactBps = 400,
  } = params;

  const quote = evaluatePoolQuote(pool, yesReserveRaw, noReserveRaw, nowSec);
  const adverseProb = adverseOutcomeIsYes ? quote.probYes : 1 - quote.probYes;
  const estimatedAdverseLossUsd = Math.max(0, perpNotionalUsd * adverseMovePct);
  const desiredPayoutUsd = estimatedAdverseLossUsd * Math.min(1, Math.max(0, targetCoveragePct));

  // Initial USDG spend estimate: desiredPayout * adverseProb, capped by pool depth impact
  const rawSpend = desiredPayoutUsd * Math.max(0.05, Math.min(0.95, adverseProb));

  // Cap spend so price impact stays <= maxHedgeImpactBps (never overpay on thin pm-AMM book)
  let cappedSpend = rawSpend;
  let fill = quoteBuyOutcome(
    quote.yesReserveUsdg,
    quote.noReserveUsdg,
    quote.effectiveLiquidityUsdg,
    pool.feeBps,
    Math.max(0.01, cappedSpend),
    adverseOutcomeIsYes
  );

  let poolThinWarning = false;
  if (fill.priceImpactBps > maxHedgeImpactBps || quote.executableDepthUsdg < 50) {
    poolThinWarning = true;
    // Binary search max spend within maxHedgeImpactBps
    let lo = 0;
    let hi = cappedSpend;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      const test = quoteBuyOutcome(
        quote.yesReserveUsdg,
        quote.noReserveUsdg,
        quote.effectiveLiquidityUsdg,
        pool.feeBps,
        Math.max(0.01, mid),
        adverseOutcomeIsYes
      );
      if (test.priceImpactBps <= maxHedgeImpactBps) lo = mid;
      else hi = mid;
    }
    cappedSpend = lo;
    fill =
      cappedSpend > 0.01
        ? quoteBuyOutcome(
            quote.yesReserveUsdg,
            quote.noReserveUsdg,
            quote.effectiveLiquidityUsdg,
            pool.feeBps,
            cappedSpend,
            adverseOutcomeIsYes
          )
        : {
            amountInUsdg: 0,
            amountOutTokens: 0,
            effectiveAvgPrice: adverseProb,
            priceBefore: adverseProb,
            priceAfter: adverseProb,
            priceImpactBps: 0,
          };
  }

  // Net protection from pm-AMM if event hits = payout - premium spent
  const netHedgeGainIfHit = Math.max(0, fill.amountOutTokens - cappedSpend);
  const residualGapUsd = Math.max(0, estimatedAdverseLossUsd - netHedgeGainIfHit);
  const recommendedAutoReducePct =
    estimatedAdverseLossUsd > 0
      ? Math.min(1, Math.max(0, residualGapUsd / estimatedAdverseLossUsd))
      : 0;

  return {
    perpNotionalUsd,
    estimatedAdverseLossUsd: Number(estimatedAdverseLossUsd.toFixed(2)),
    hedgeSide: adverseOutcomeIsYes ? "YES" : "NO",
    adverseProb: Number(adverseProb.toFixed(4)),
    recommendedHedgeSpendUsdg: Number(cappedSpend.toFixed(2)),
    hedgePayoutIfEventHitsUsd: Number(fill.amountOutTokens.toFixed(2)),
    effectiveFillPrice: Number(fill.effectiveAvgPrice.toFixed(4)),
    priceImpactBps: fill.priceImpactBps,
    residualGapUsd: Number(residualGapUsd.toFixed(2)),
    recommendedAutoReducePct: Number(recommendedAutoReducePct.toFixed(4)),
    poolThinWarning,
  };
}
