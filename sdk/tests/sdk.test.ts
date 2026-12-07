import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  DISCRIMINATORS,
  DRIFT_PROGRAM_ID,
  PM_AMM_PROGRAM_ID,
  POLICY_GUARDIAN_PROGRAM_ID,
  attachRiskSleeve,
  buildArmProtectionIx,
  buildAtomicProtectBundleTx,
  buildAtomicRevokeTx,
  buildExecutePmAmmAutoHedgeIx,
  buildReclaimDelegateTokensIx,
  buildRegisterPolicyIx,
  computeNetSearcherProfit,
  computeSpoofAttackCost,
  deriveDelegatePda,
  deriveDriftUserPda,
  derivePolicyPda,
  deriveSpreadPolicyPda,
  evaluateGaussianCopula,
  evaluateGaussianPoolQuote,
  normalCdf,
  normalInvCdf,
  normalPdf,
  predictPmAmmSignal,
} from "../src/index.js";

describe("@taper/sdk — Gaussian pm-AMM & Copula math", () => {
  it("evaluates standard normal identities accurately", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalPdf(0)).toBeCloseTo(0.398942, 5);
    expect(normalInvCdf(0.5)).toBeCloseTo(0, 5);
    expect(normalCdf(normalInvCdf(0.73))).toBeCloseTo(0.73, 5);
  });

  it("computes Gaussian executable depth V(P) = L * phi(z) with Leaf-Drop decay", () => {
    const balanced = evaluateGaussianPoolQuote({
      yesReserveUsd: 1000,
      noReserveUsd: 1000,
      initialL: 2500,
    });
    expect(balanced.impliedProbBps).toBe(5000);
    expect(balanced.executableDepthUsd).toBeCloseTo(2500 * 0.398942, 1);

    const decayed = evaluateGaussianPoolQuote({
      yesReserveUsd: 1000,
      noReserveUsd: 1000,
      initialL: 2500,
      isDynamic: true,
      remainingSec: 250,
      totalDurationSec: 1000,
    });
    // sqrt(0.25) = 0.5 -> depth halves
    expect(decayed.effectiveL).toBeCloseTo(1250, 4);
    expect(decayed.executableDepthUsd).toBeCloseTo(balanced.executableDepthUsd * 0.5, 1);
  });

  it("evaluates 2-Pool Bivariate Gaussian Copula Phi_2(z1, z2; rho)", () => {
    const indep = evaluateGaussianCopula(0.7, 0.7, 0);
    expect(indep.jointProb).toBeCloseTo(0.49, 4);
    expect(indep.correlationLiftBps).toBe(0);

    const corr = evaluateGaussianCopula(0.7, 0.7, 0.5);
    expect(corr.jointProb).toBeCloseTo(0.5568, 3);
    expect(corr.correlationLiftBps).toBeGreaterThan(650);
    expect(corr.correlationLiftBps).toBeLessThan(700);
  });

  it("computes positive spoof attack cost for moving odds on deep pools", () => {
    const cost = computeSpoofAttackCost({ effectiveL: 2500, currentProb: 0.5, targetProb: 0.7 });
    expect(cost).toBeGreaterThan(500);
  });
});

describe("@taper/sdk — PDAs & Borsh V4 Instruction Builders", () => {
  const owner = Keypair.generate().publicKey;
  const pool = new PublicKey("4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut");
  const secondaryPool = new PublicKey("C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4");

  it("derives deterministic off-curve PDAs for Delegate, Policy, SpreadPolicy, and Drift User", () => {
    const [delegate] = deriveDelegatePda(owner, 0);
    const [policy0] = derivePolicyPda(owner, 0, 0, 1);
    const [policy1] = derivePolicyPda(owner, 0, 0, 2);
    const [spread] = deriveSpreadPolicyPda(owner, 0, 0, 2);
    const [driftUser] = deriveDriftUserPda(owner, 0);

    expect(PublicKey.isOnCurve(delegate.toBytes())).toBe(false);
    expect(policy0.equals(policy1)).toBe(false);
    expect(spread.equals(policy0)).toBe(false);
    expect(driftUser.toBase58().length).toBeGreaterThan(32);
  });

  it("encodes 161-byte V2/V4 register_policy with exact Anchor discriminator & Copula fields", () => {
    const ix = buildRegisterPolicyIx({
      owner,
      pmAmmPool: pool,
      perpMarketIndex: 0,
      trancheId: 60,
      triggerDirection: "AboveOrEqual",
      triggerProbBps: 6500,
      minPoolCollateralRaw: 500_000_000n,
      minExecutableDepthRaw: 150_000_000n,
      maxReduceBase: 2_000_000_000n,
      crankBountyLamports: 5_000_000n,
      secondaryPmAmmPool: secondaryPool,
      copulaCorrBps: 4500,
      secondaryMinDepthRaw: 150_000_000n,
    });
    expect(ix.programId.equals(POLICY_GUARDIAN_PROGRAM_ID)).toBe(true);
    expect(ix.data.length).toBe(161);
    expect(Array.from(ix.data.subarray(0, 8))).toEqual(Array.from(DISCRIMINATORS.registerPolicy));
    expect(ix.data.readBigUInt64LE(110)).toBe(5_000_000n);
    expect(ix.data.readInt16LE(151)).toBe(4500);
  });

  it("builds 1-tx atomic protect bundle & atomic revoke tx", () => {
    const protectTx = buildAtomicProtectBundleTx(owner, 0, [
      {
        owner,
        pmAmmPool: pool,
        perpMarketIndex: 0,
        trancheId: 1,
        triggerDirection: "AboveOrEqual",
        triggerProbBps: 6500,
        minPoolCollateralRaw: 500_000_000n,
        minExecutableDepthRaw: 150_000_000n,
        maxReduceBase: 1_000_000_000n,
      },
      {
        owner,
        pmAmmPool: pool,
        perpMarketIndex: 0,
        trancheId: 2,
        triggerDirection: "AboveOrEqual",
        triggerProbBps: 7800,
        minPoolCollateralRaw: 500_000_000n,
        minExecutableDepthRaw: 150_000_000n,
        maxReduceBase: 2_000_000_000n,
      },
    ]);
    expect(protectTx.instructions.length).toBe(3);
    expect(protectTx.instructions[0].programId.equals(DRIFT_PROGRAM_ID)).toBe(true);

    const [p1] = derivePolicyPda(owner, 0, 0, 1);
    const [p2] = derivePolicyPda(owner, 0, 0, 2);
    const revokeTx = buildAtomicRevokeTx(owner, 0, [p1, p2]);
    expect(revokeTx.instructions.length).toBe(3);
  });

  it("builds V4 execute_pm_amm_auto_hedge & reclaim_delegate_tokens instructions", () => {
    const [delegatePda] = deriveDelegatePda(owner, 0);
    const [policyPda] = derivePolicyPda(owner, 0, 0, 60);
    const k = () => Keypair.generate().publicKey;

    const armIx = buildArmProtectionIx({
      keeper: k(),
      policyPda,
      pmAmmPool: pool,
      pmAmmYesReserve: k(),
      pmAmmNoReserve: k(),
      secondaryPoolAccounts: [secondaryPool, k(), k()],
    });
    expect(armIx.keys.length).toBe(8);

    const hedgeIx = buildExecutePmAmmAutoHedgeIx({
      keeper: k(),
      policyPda,
      delegatePda,
      pmAmmMarket: k(),
      pmAmmPool: pool,
      pmAmmYesReserve: k(),
      pmAmmNoReserve: k(),
      pmAmmCollateralReserve: k(),
      yesMint: k(),
      noMint: k(),
      collateralMint: k(),
      delegateCollateralAccount: k(),
      delegateYesAccount: k(),
      delegateNoAccount: k(),
      collateralAmount: 20_000_000n,
      minSwapOut: 500_000n,
      minTotalYesOut: 20_500_000n,
      secondaryPoolAccounts: [secondaryPool, k(), k()],
    });
    expect(hedgeIx.data.length).toBe(32);
    expect(Array.from(hedgeIx.data.subarray(0, 8))).toEqual(
      Array.from(DISCRIMINATORS.executePmAmmAutoHedge)
    );
    expect(hedgeIx.keys.length).toBe(20);
    expect(hedgeIx.keys[3].pubkey.equals(PM_AMM_PROGRAM_ID)).toBe(true);

    const reclaimIx = buildReclaimDelegateTokensIx({
      owner,
      subAccountId: 0,
      delegateTokenAccount: k(),
      ownerDestinationAccount: k(),
      amount: 21_500_000n,
    });
    expect(reclaimIx.data.length).toBe(18);
    expect(Array.from(reclaimIx.data.subarray(0, 8))).toEqual(
      Array.from(DISCRIMINATORS.reclaimDelegateTokens)
    );
    expect(reclaimIx.data.readBigUInt64LE(10)).toBe(21_500_000n);
  });

  it("computes permissionless searcher net crank profitability accurately", () => {
    const win = computeNetSearcherProfit({ crankBountyLamports: 5_000_000n });
    expect(win.profitable).toBe(true);
    expect(win.netLamports).toBe(4_995_000n);
    expect(win.netSol).toBeCloseTo(0.004995, 6);

    const lose = computeNetSearcherProfit({
      crankBountyLamports: 5_000_000n,
      priorityFeeLamports: 6_000_000n,
    });
    expect(lose.profitable).toBe(false);
    expect(lose.netLamports).toBe(-1_005_000n);
  });

  it("enforces Gaussian Copula Fréchet-Hoeffding bounds across positive and negative rho", () => {
    for (const [p1, p2, rho] of [
      [0.85, 0.85, 0.45],
      [0.85, 0.85, -0.45],
      [0.3, 0.7, 0.8],
      [0.9, 0.2, -0.8],
    ]) {
      const r = evaluateGaussianCopula(p1, p2, rho);
      expect(r.jointProb).toBeGreaterThanOrEqual(Math.max(0, p1 + p2 - 1) - 1e-4);
      expect(r.jointProb).toBeLessThanOrEqual(Math.min(p1, p2) + 1e-4);
    }
  });

  it("attaches a plug-and-play risk sleeve in 1 call and rejects zero-depth configs", () => {
    const sleeve = attachRiskSleeve({
      owner,
      market: "SOL-PERP",
      reduceSize: 18,
      triggerYesPct: 70,
      minDepthUsd: 150,
      signal: predictPmAmmSignal(pool, {
        secondaryPool,
        corrBps: 4500,
        secondaryMinDepthUsd: 150,
      }),
    });
    expect(sleeve.venueId).toBe("drift-v2");
    expect(sleeve.signalId).toBe("predict-pm-amm");
    expect(sleeve.tx.instructions.length).toBe(2);
    expect(sleeve.blinkUrl).toContain("market=SOL-PERP");
    expect(sleeve.blinkUrl).toContain("depth=150");

    expect(() =>
      attachRiskSleeve({
        owner,
        market: "SOL-PERP",
        reduceSize: 18,
        triggerYesPct: 70,
        minDepthUsd: 0,
        signal: predictPmAmmSignal(pool),
      })
    ).toThrow(/minDepthUsd/);
  });
});
