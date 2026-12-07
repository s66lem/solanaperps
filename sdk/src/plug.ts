import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  buildAtomicProtectBundleTx,
  buildDriftUpdateDelegateIx,
  deriveDelegatePda,
  derivePolicyPda,
  POLICY_GUARDIAN_PROGRAM_ID,
} from "./instructions.js";

/** Pluggable prediction/event signal adapter (PREDICT pm-AMM on-chain or external feed). */
export interface SignalAdapter {
  readonly id: string;
  readonly kind: "onchain-pm-amm" | "custom-feed";
  readonly pool: PublicKey;
  readonly secondaryPool?: PublicKey;
  readonly copulaCorrBps?: number;
  readonly secondaryMinDepthUsd?: number;
}

/** Pluggable perp venue adapter (Drift v2 built-in; extensible to any delegated subaccount venue). */
export interface PerpVenueAdapter {
  readonly id: string;
  resolveMarketIndex(symbol: string): number;
  buildDelegateIx(owner: PublicKey, subAccountId: number, delegate: PublicKey): TransactionInstruction;
}

const DRIFT_MARKETS: Record<string, number> = {
  "SOL-PERP": 0,
  "BTC-PERP": 1,
  "ETH-PERP": 2,
};

/** Built-in Drift Protocol v2 venue adapter (non-custodial subaccount delegate authority). */
export function driftPerpVenue(): PerpVenueAdapter {
  return {
    id: "drift-v2",
    resolveMarketIndex(symbol: string): number {
      const idx = DRIFT_MARKETS[symbol.toUpperCase()];
      if (idx === undefined) throw new Error(`Unsupported Drift market symbol: ${symbol}`);
      return idx;
    },
    buildDelegateIx: buildDriftUpdateDelegateIx,
  };
}

/** Built-in PREDICT Spark `pm-AMM` on-chain Gaussian depth-gated signal adapter. */
export function predictPmAmmSignal(
  pool: PublicKey | string,
  copula?: { secondaryPool: PublicKey | string; corrBps: number; secondaryMinDepthUsd: number }
): SignalAdapter {
  return {
    id: "predict-pm-amm",
    kind: "onchain-pm-amm",
    pool: typeof pool === "string" ? new PublicKey(pool) : pool,
    secondaryPool: copula
      ? typeof copula.secondaryPool === "string"
        ? new PublicKey(copula.secondaryPool)
        : copula.secondaryPool
      : undefined,
    copulaCorrBps: copula?.corrBps,
    secondaryMinDepthUsd: copula?.secondaryMinDepthUsd,
  };
}

export interface AttachRiskSleeveParams {
  owner: PublicKey | string;
  market: string;
  reduceSize: number;
  triggerYesPct: number;
  minDepthUsd: number;
  signal: SignalAdapter;
  venue?: PerpVenueAdapter;
  subAccountId?: number;
  trancheId?: number;
  maxSlippageBps?: number;
  direction?: "AboveOrEqual" | "BelowOrEqual";
  crankBountySol?: number;
  blinkOrigin?: string;
  programId?: PublicKey;
}

export interface AttachedRiskSleeve {
  tx: Transaction;
  delegatePda: PublicKey;
  policyPda: PublicKey;
  venueId: string;
  signalId: string;
  blinkUrl: string;
}

/**
 * Plug-and-play 1-call helper for wallets, trading bots, Blinks, and perp frontends:
 * delegates reduce-only authority + registers a depth-gated Taper risk sleeve in 1 transaction.
 */
export function attachRiskSleeve(params: AttachRiskSleeveParams): AttachedRiskSleeve {
  const owner = typeof params.owner === "string" ? new PublicKey(params.owner) : params.owner;
  const venue = params.venue ?? driftPerpVenue();
  const subAccountId = params.subAccountId ?? 0;
  const trancheId = params.trancheId ?? 0;
  const programId = params.programId ?? POLICY_GUARDIAN_PROGRAM_ID;
  const marketIndex = venue.resolveMarketIndex(params.market);

  if (params.minDepthUsd <= 0) {
    throw new Error("minDepthUsd must be > 0 (depth gate cannot be disabled)");
  }
  if (params.reduceSize <= 0) {
    throw new Error("reduceSize must be > 0");
  }

  const triggerProbBps = Math.max(100, Math.min(9900, Math.round(params.triggerYesPct * 100)));
  const minExecutableDepthRaw = BigInt(Math.round(params.minDepthUsd * 1_000_000));
  const minPoolCollateralRaw = minExecutableDepthRaw * 4n;
  const maxReduceBase = BigInt(Math.round(params.reduceSize * 1_000_000_000));
  const crankBountyLamports = BigInt(Math.round((params.crankBountySol ?? 0.005) * 1_000_000_000));

  const [delegatePda] = deriveDelegatePda(owner, subAccountId, programId);
  const [policyPda] = derivePolicyPda(owner, subAccountId, marketIndex, trancheId, programId);

  const tx = buildAtomicProtectBundleTx(
    owner,
    subAccountId,
    [
      {
        owner,
        driftSubAccountId: subAccountId,
        perpMarketIndex: marketIndex,
        trancheId,
        pmAmmPool: params.signal.pool,
        triggerDirection: params.direction ?? "AboveOrEqual",
        triggerProbBps,
        minPoolCollateralRaw,
        minExecutableDepthRaw,
        maxReduceBase,
        maxSlippageBps: params.maxSlippageBps ?? 200,
        crankBountyLamports,
        secondaryPmAmmPool: params.signal.secondaryPool,
        copulaCorrBps: params.signal.copulaCorrBps,
        secondaryMinDepthRaw: params.signal.secondaryMinDepthUsd
          ? BigInt(Math.round(params.signal.secondaryMinDepthUsd * 1_000_000))
          : 0n,
      },
    ],
    programId
  );

  const origin = (params.blinkOrigin ?? "https://taper.finance").replace(/\/$/, "");
  const blinkUrl =
    `${origin}/api/actions/protect?market=${encodeURIComponent(params.market.toUpperCase())}` +
    `&trigger=${Math.round(params.triggerYesPct)}&depth=${Math.round(params.minDepthUsd)}` +
    `&size=${params.reduceSize}`;

  return {
    tx,
    delegatePda,
    policyPda,
    venueId: venue.id,
    signalId: params.signal.id,
    blinkUrl,
  };
}
