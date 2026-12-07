import { evaluatePoolQuote, PmAmmPoolAccount, PmAmmQuote } from "./pmAmmMath.js";

export type TriggerDirection = "AboveOrEqual" | "BelowOrEqual";

export interface WatchedPolicyConfig {
  policyKey: string;
  perpMarketIndex: number;
  trancheId?: number;
  triggerDirection: TriggerDirection;
  triggerProbBps: number;
  minPoolCollateralRaw: bigint;
  minExecutableDepthRaw: bigint;
  /** Optional Leaf Drop liquidity decay gate (0 = disabled; e.g. 7500 => L_eff / L_0 <= 75%) */
  maxLiqRatioBps?: number;
  /** Anti-flash-loan two-phase delay slots (0 = immediate execution) */
  minArmSlots?: number;
  /** Slot recorded by `arm_protection` (0 = not yet armed) */
  armedSlot?: number;
  maxReduceBase: bigint;
  maxSlippageBps: number;
  minExecPrice: bigint;
  maxExecPrice: bigint;
  expiryTs: number;
  active: boolean;
  executed: boolean;
}

export interface LiveMarketSnapshot {
  pool: PmAmmPoolAccount;
  yesReserveRaw: bigint;
  noReserveRaw: bigint;
  perpBaseAssetAmount: bigint;
  oraclePriceRaw: bigint;
  currentSlot?: number;
  feedUpdatedAtMs: number;
  nowMs: number;
}

export type EvaluationDecision =
  | {
      shouldTrigger: false;
      reason:
        | "POLICY_INACTIVE"
        | "POLICY_EXPIRED"
        | "POOL_MATURED"
        | "NO_OPEN_POSITION"
        | "STALE_FEED"
        | "THIN_COLLATERAL"
        | "THIN_EXECUTABLE_DEPTH"
        | "LIQUIDITY_DECAY_NOT_REACHED"
        | "THRESHOLD_NOT_CROSSED"
        | "ALREADY_IN_FLIGHT_OR_EXECUTED";
      quote?: PmAmmQuote;
    }
  | {
      shouldTrigger: true;
      quote: PmAmmQuote;
      requestedReduceBase: bigint;
      limitPrice: bigint;
    };

export interface ExecutionTelemetry {
  policyKey: string;
  signature: string;
  detectedAtMs: number;
  reverifiedAtMs: number;
  submittedAtMs: number;
  confirmedAtMs: number;
  totalLatencyMs: number;
  observedProbBps: number;
  executableDepthUsdg: number;
  reducedBase: bigint;
}

export interface KeeperExecutorDeps {
  maxFeedStalenessMs: number;
  /** Authoritative HTTP re-fetch right before signing & submitting */
  refetchAuthoritativeState: (policyKey: string) => Promise<{
    policy: WatchedPolicyConfig;
    snapshot: LiveMarketSnapshot;
  }>;
  /** Optional Phase-1 `arm_protection` submitter when `minArmSlots > 0` */
  submitArmProtection?: (args: {
    policy: WatchedPolicyConfig;
  }) => Promise<{ signature: string; armedSlot: number }>;
  /** Submits signed `execute_protection(limit_price)` tx and returns confirmed signature */
  submitExecuteProtection: (args: {
    policy: WatchedPolicyConfig;
    requestedReduceBase: bigint;
    limitPrice: bigint;
  }) => Promise<{ signature: string; confirmedAtMs: number }>;
}

export const MAX_ARM_WINDOW_SLOTS = 150;

export interface FundingCliffDecision {
  shouldTrimCarry: boolean;
  reason:
    | "TRIM_ADVERSE_CARRY"
    | "FUNDING_NOT_ADVERSE"
    | "OUTSIDE_SETTLEMENT_WINDOW"
    | "EVENT_CONFIRMED_KEEP_INVENTORY";
  trimBase: bigint;
}

/**
 * Event-Aware Funding-Cliff Guard (Grok 4.7 #2):
 * Trims carry in the final ~20 slots before Drift hourly funding settlement ONLY when
 * hourly funding is adverse for the trader's direction AND PREDICT pm-AMM odds are still
 * inside the uncertain dead band (`deadbandLowBps..=deadbandHighBps`, default 40%..60%).
 * Refuses to flatten if the prediction market already confirmed the directional squeeze.
 */
export function evaluateFundingCliffGuard(params: {
  perpBaseAssetAmount: bigint;
  /** Drift hourly funding rate in bps (positive => longs pay shorts; negative => shorts pay longs) */
  predictedHourlyFundingBps: number;
  slotsUntilFunding: number;
  pmAmmProbBps: number;
  maxReduceBase: bigint;
  minAdverseFundingBps?: number;
  fundingCapBps?: number;
  deadbandLowBps?: number;
  deadbandHighBps?: number;
}): FundingCliffDecision {
  const {
    perpBaseAssetAmount,
    predictedHourlyFundingBps,
    slotsUntilFunding,
    pmAmmProbBps,
    maxReduceBase,
    minAdverseFundingBps = 2.0,
    fundingCapBps = 15.0,
    deadbandLowBps = 4000,
    deadbandHighBps = 6000,
  } = params;

  if (slotsUntilFunding > 20 || slotsUntilFunding < 0) {
    return { shouldTrimCarry: false, reason: "OUTSIDE_SETTLEMENT_WINDOW", trimBase: 0n };
  }

  const isLong = perpBaseAssetAmount > 0n;
  const adverseRate = isLong ? predictedHourlyFundingBps : -predictedHourlyFundingBps;
  if (adverseRate < minAdverseFundingBps) {
    return { shouldTrimCarry: false, reason: "FUNDING_NOT_ADVERSE", trimBase: 0n };
  }

  // If pm-AMM odds have broken outside the uncertain dead band, the event thesis is confirming — do NOT blindly flatten!
  if (pmAmmProbBps < deadbandLowBps || pmAmmProbBps > deadbandHighBps) {
    return { shouldTrimCarry: false, reason: "EVENT_CONFIRMED_KEEP_INVENTORY", trimBase: 0n };
  }

  const absPos = perpBaseAssetAmount >= 0n ? perpBaseAssetAmount : -perpBaseAssetAmount;
  const frac = Math.min(1, adverseRate / Math.max(0.1, fundingCapBps));
  const scaled = BigInt(Math.max(1, Math.floor(Number(absPos) * frac)));
  const trimBase = scaled < maxReduceBase ? scaled : maxReduceBase;

  return { shouldTrimCarry: true, reason: "TRIM_ADVERSE_CARRY", trimBase };
}

/** Pure fail-closed trigger evaluator matching on-chain Policy Guardian PDA invariants. */
export function evaluateTrigger(
  policy: WatchedPolicyConfig,
  snapshot: LiveMarketSnapshot,
  maxFeedStalenessMs: number
): EvaluationDecision {
  if (!policy.active || policy.executed) {
    return { shouldTrigger: false, reason: "POLICY_INACTIVE" };
  }

  const nowSec = Math.floor(snapshot.nowMs / 1000);
  if (policy.expiryTs > 0 && nowSec > policy.expiryTs) {
    return { shouldTrigger: false, reason: "POLICY_EXPIRED" };
  }

  // M3: reject matured pm-AMM pools for both static and dynamic pools
  if (snapshot.pool.maturityTime > 0 && nowSec >= snapshot.pool.maturityTime) {
    return { shouldTrigger: false, reason: "POOL_MATURED" };
  }

  if (snapshot.nowMs - snapshot.feedUpdatedAtMs > maxFeedStalenessMs) {
    return { shouldTrigger: false, reason: "STALE_FEED" };
  }

  if (snapshot.perpBaseAssetAmount === 0n) {
    return { shouldTrigger: false, reason: "NO_OPEN_POSITION" };
  }

  const quote = evaluatePoolQuote(
    snapshot.pool,
    snapshot.yesReserveRaw,
    snapshot.noReserveRaw,
    nowSec
  );

  if (quote.totalCollateralRaw < policy.minPoolCollateralRaw) {
    return { shouldTrigger: false, reason: "THIN_COLLATERAL", quote };
  }

  if (quote.executableDepthRaw < policy.minExecutableDepthRaw) {
    return { shouldTrigger: false, reason: "THIN_EXECUTABLE_DEPTH", quote };
  }

  // Leaf Drop dynamic pool liquidity-decay clock gate: L_eff / L_0 <= maxLiqRatioBps
  const maxLiqRatioBps = policy.maxLiqRatioBps ?? 0;
  if (maxLiqRatioBps > 0 && snapshot.pool.initialLiquidity > 0n) {
    const initUsdg = Number(snapshot.pool.initialLiquidity) / 1e18;
    const ratioBps = initUsdg > 0 ? Math.floor((quote.effectiveLiquidityUsdg / initUsdg) * 10_000) : 10_000;
    if (ratioBps > maxLiqRatioBps) {
      return { shouldTrigger: false, reason: "LIQUIDITY_DECAY_NOT_REACHED", quote };
    }
  }

  const crossed =
    policy.triggerDirection === "AboveOrEqual"
      ? quote.probBps >= policy.triggerProbBps
      : quote.probBps <= policy.triggerProbBps;

  if (!crossed) {
    return { shouldTrigger: false, reason: "THRESHOLD_NOT_CROSSED", quote };
  }

  const absPos =
    snapshot.perpBaseAssetAmount >= 0n
      ? snapshot.perpBaseAssetAmount
      : -snapshot.perpBaseAssetAmount;
  const requestedReduceBase = absPos < policy.maxReduceBase ? absPos : policy.maxReduceBase;

  // Compute bounded IOC limit price strictly inside maxSlippageBps and hard min/max bounds
  const isLong = snapshot.perpBaseAssetAmount > 0n;
  const slippageFactor = isLong
    ? BigInt(10_000 - policy.maxSlippageBps)
    : BigInt(10_000 + policy.maxSlippageBps);
  let limitPrice = (snapshot.oraclePriceRaw * slippageFactor) / 10_000n;
  if (isLong && policy.minExecPrice > 0n && limitPrice < policy.minExecPrice) {
    limitPrice = policy.minExecPrice;
  }
  if (!isLong && policy.maxExecPrice > 0n && limitPrice > policy.maxExecPrice) {
    limitPrice = policy.maxExecPrice;
  }

  return {
    shouldTrigger: true,
    quote,
    requestedReduceBase,
    limitPrice,
  };
}

/**
 * Idempotent trigger coordinator with pre-submit HTTP state re-verification,
 * two-phase `arm_protection` -> `min_arm_slots` delay enforcement, and latency telemetry.
 */
export class ProtectionKeeperEngine {
  private readonly inFlight = new Set<string>();
  private readonly completed = new Set<string>();
  public readonly telemetryLog: ExecutionTelemetry[] = [];

  constructor(private readonly deps: KeeperExecutorDeps) {}

  async handleCandidateTick(
    policy: WatchedPolicyConfig,
    wsSnapshot: LiveMarketSnapshot
  ): Promise<{
    executed: boolean;
    armed?: boolean;
    armSignature?: string;
    reason?: string;
    telemetry?: ExecutionTelemetry;
  }> {
    const detectedAtMs = Date.now();

    if (this.inFlight.has(policy.policyKey) || this.completed.has(policy.policyKey)) {
      return { executed: false, reason: "ALREADY_IN_FLIGHT_OR_EXECUTED" };
    }

    // Fast-path check on WS snapshot
    const preCheck = evaluateTrigger(policy, wsSnapshot, this.deps.maxFeedStalenessMs);
    if (!preCheck.shouldTrigger) {
      return { executed: false, reason: preCheck.reason };
    }

    this.inFlight.add(policy.policyKey);
    try {
      // Mandatory pre-submit authoritative HTTP state re-verification
      const fresh = await this.deps.refetchAuthoritativeState(policy.policyKey);
      const reverifiedAtMs = Date.now();

      const freshCheck = evaluateTrigger(
        fresh.policy,
        fresh.snapshot,
        this.deps.maxFeedStalenessMs
      );
      if (!freshCheck.shouldTrigger) {
        return { executed: false, reason: `PRE_SUBMIT_ABORT:${freshCheck.reason}` };
      }

      // H1 + Stale-Arm Fix: Two-phase anti-manipulation arming slot window
      // Mirrors on-chain `execute_protection`: [armedSlot + minArmSlots, armedSlot + minArmSlots + MAX_ARM_WINDOW_SLOTS]
      const minArmSlots = fresh.policy.minArmSlots ?? 0;
      const armedSlot = fresh.policy.armedSlot ?? 0;
      const currentSlot = fresh.snapshot.currentSlot ?? 0;
      if (minArmSlots > 0) {
        const armExpired =
          armedSlot > 0 && currentSlot > armedSlot + minArmSlots + MAX_ARM_WINDOW_SLOTS;
        if (armedSlot === 0 || armExpired) {
          if (!this.deps.submitArmProtection) {
            return { executed: false, reason: "MISSING_ARM_SUBMITTER" };
          }
          const armRes = await this.deps.submitArmProtection({ policy: fresh.policy });
          return {
            executed: false,
            armed: true,
            armSignature: armRes.signature,
            reason: armExpired ? "STALE_ARM_REARMED_WAITING_DELAY" : "ARMED_WAITING_DELAY",
          };
        }
        if (currentSlot < armedSlot + minArmSlots) {
          return { executed: false, reason: "ARM_DELAY_PENDING" };
        }
      }

      const submittedAtMs = Date.now();
      const res = await this.deps.submitExecuteProtection({
        policy: fresh.policy,
        requestedReduceBase: freshCheck.requestedReduceBase,
        limitPrice: freshCheck.limitPrice,
      });

      this.completed.add(policy.policyKey);
      const telemetry: ExecutionTelemetry = {
        policyKey: policy.policyKey,
        signature: res.signature,
        detectedAtMs,
        reverifiedAtMs,
        submittedAtMs,
        confirmedAtMs: res.confirmedAtMs,
        totalLatencyMs: Math.max(0, res.confirmedAtMs - detectedAtMs),
        observedProbBps: freshCheck.quote.probBps,
        executableDepthUsdg: Number(freshCheck.quote.executableDepthUsdg.toFixed(2)),
        reducedBase: freshCheck.requestedReduceBase,
      };
      this.telemetryLog.push(telemetry);
      return { executed: true, telemetry };
    } finally {
      this.inFlight.delete(policy.policyKey);
    }
  }
}

export interface V4AutoHedgeCrankEvaluation {
  profitable: boolean;
  reason: "PROFITABLE" | "UNPROFITABLE_BOUNTY" | "ZERO_COLLATERAL" | "INVALID_SLIPPAGE";
  netProfitLamports: bigint;
  netProfitSol: number;
  expectedPostFeeMintedRaw: bigint;
  minTotalYesOutRaw: bigint;
}

/**
 * Evaluates permissionless V4 `execute_pm_amm_auto_hedge` searcher profitability & slippage bounds:
 * - Rejects unprofitable cranks where base tx fee + priority fee exceed escrowed SOL bounty
 * - Accounts for `EwanSpark/pmAMM` LP fee (e.g. 100 bps = 1%) when sizing `minTotalYesOut`
 */
export function evaluateV4AutoHedgeCrank(params: {
  crankBountyLamports: bigint;
  baseTxFeeLamports?: bigint;
  priorityFeeLamports?: bigint;
  collateralAmountRaw: bigint;
  poolFeeBps?: number;
  expectedSwapYesOutRaw: bigint;
  maxSlippageBps?: number;
}): V4AutoHedgeCrankEvaluation {
  const baseFee = params.baseTxFeeLamports ?? 5_000n;
  const prioFee = params.priorityFeeLamports ?? 0n;
  const totalFee = baseFee + prioFee;
  const netProfitLamports = params.crankBountyLamports - totalFee;
  const netProfitSol = Number(netProfitLamports) / 1e9;

  if (params.collateralAmountRaw <= 0n) {
    return {
      profitable: false,
      reason: "ZERO_COLLATERAL",
      netProfitLamports,
      netProfitSol,
      expectedPostFeeMintedRaw: 0n,
      minTotalYesOutRaw: 0n,
    };
  }

  const maxSlip = params.maxSlippageBps ?? 200;
  if (maxSlip < 0 || maxSlip > 5_000) {
    return {
      profitable: false,
      reason: "INVALID_SLIPPAGE",
      netProfitLamports,
      netProfitSol,
      expectedPostFeeMintedRaw: 0n,
      minTotalYesOutRaw: 0n,
    };
  }

  const feeBps = BigInt(params.poolFeeBps ?? 100);
  const expectedPostFeeMintedRaw = (params.collateralAmountRaw * (10_000n - feeBps)) / 10_000n;
  const expectedTotalYes = expectedPostFeeMintedRaw + params.expectedSwapYesOutRaw;
  const minTotalYesOutRaw = (expectedTotalYes * BigInt(10_000 - maxSlip)) / 10_000n;

  if (netProfitLamports <= 0n) {
    return {
      profitable: false,
      reason: "UNPROFITABLE_BOUNTY",
      netProfitLamports,
      netProfitSol,
      expectedPostFeeMintedRaw,
      minTotalYesOutRaw,
    };
  }

  return {
    profitable: true,
    reason: "PROFITABLE",
    netProfitLamports,
    netProfitSol,
    expectedPostFeeMintedRaw,
    minTotalYesOutRaw,
  };
}
