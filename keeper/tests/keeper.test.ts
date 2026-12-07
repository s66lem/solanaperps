import { describe, it, expect, vi } from "vitest";
import { EventEmitter } from "events";
import { PublicKey } from "@solana/web3.js";
import {
  evaluatePoolQuote,
  gaussianCdf,
  gaussianPdf,
  PmAmmPoolAccount,
  quoteBuyOutcome,
  sizeEventHedge,
} from "../src/pmAmmMath.js";
import {
  evaluateFundingCliffGuard,
  evaluateTrigger,
  evaluateV4AutoHedgeCrank,
  LiveMarketSnapshot,
  ProtectionKeeperEngine,
  WatchedPolicyConfig,
} from "../src/triggerEngine.js";
import { fetchDlobMakerAccounts } from "../src/dlobRouter.js";
import { dispatchKeeperAlert } from "../src/alerts.js";
import { OrbitFlareWsStream } from "../src/wsStream.js";

const SCALE = 1_000_000_000_000n;

function makePool(overrides?: Partial<PmAmmPoolAccount>): PmAmmPoolAccount {
  return {
    market: PublicKey.default,
    yesReserve: PublicKey.default,
    noReserve: PublicKey.default,
    collateralReserve: PublicKey.default,
    lpMint: PublicKey.default,
    liquidityParam: 1_000_000_000n * SCALE, // L = 1,000 USDG
    initialLiquidity: 1_000_000_000n * SCALE,
    creationTime: 1_000_000,
    maturityTime: 2_000_000,
    isDynamic: false,
    totalCollateralRaw: 1_000_000_000n, // 1,000 USDG
    feeBps: 100,
    bump: 255,
    ...overrides,
  };
}

function makePolicy(overrides?: Partial<WatchedPolicyConfig>): WatchedPolicyConfig {
  return {
    policyKey: "PolicyPDA11111111111111111111111111111111111",
    perpMarketIndex: 0,
    triggerDirection: "AboveOrEqual",
    triggerProbBps: 7000,
    minPoolCollateralRaw: 500_000_000n, // 500 USDG
    minExecutableDepthRaw: 150_000_000n, // 150 USDG Gaussian depth V(P)
    maxReduceBase: 2_000_000_000n, // 2.0 SOL
    maxSlippageBps: 200,
    minExecPrice: 140_000_000n,
    maxExecPrice: 0n,
    expiryTs: 0,
    active: true,
    executed: false,
    ...overrides,
  };
}

function makeSnapshot(overrides?: Partial<LiveMarketSnapshot>): LiveMarketSnapshot {
  const nowMs = 1_500_000_000;
  return {
    pool: makePool(),
    // y - x = +1000 USDG = +L => z = +1.0 => P = Phi(1) ~= 84.13% (8413 bps), V(P) ~= 241.97 USDG
    yesReserveRaw: 100_000_000n,
    noReserveRaw: 1_100_000_000n,
    perpBaseAssetAmount: 5_000_000_000n, // +5.0 SOL long
    oraclePriceRaw: 150_000_000n, // $150
    feedUpdatedAtMs: nowMs - 200,
    nowMs,
    ...overrides,
  };
}

describe("PREDICT pm-AMM Gaussian math & hedge sizing", () => {
  it("matches on-chain Phi/phi at P=50% and P=84.13%", () => {
    expect(gaussianCdf(0)).toBeCloseTo(0.5, 5);
    expect(gaussianPdf(0)).toBeCloseTo(0.398942, 5);
    expect(gaussianCdf(1)).toBeCloseTo(0.841345, 4);

    const q = evaluatePoolQuote(makePool(), 100_000_000n, 1_100_000_000n, 1_500_000);
    expect(q.probBps).toBeGreaterThanOrEqual(8411);
    expect(q.probBps).toBeLessThanOrEqual(8415);
    expect(q.executableDepthUsdg).toBeCloseTo(241.97, 0);
  });

  it("computes realistic hedge spend, Gaussian slippage, and residual gap", () => {
    const plan = sizeEventHedge({
      perpNotionalUsd: 10_000,
      adverseMovePct: 0.15, // $1,500 adverse loss
      targetCoveragePct: 0.5,
      adverseOutcomeIsYes: true,
      pool: makePool({ liquidityParam: 5_000_000_000n * SCALE, totalCollateralRaw: 5_000_000_000n }),
      yesReserveRaw: 2_000_000_000n,
      noReserveRaw: 2_000_000_000n, // P = 50%
      nowSec: 1_500_000,
    });

    expect(plan.estimatedAdverseLossUsd).toBe(1500);
    expect(plan.recommendedHedgeSpendUsdg).toBeGreaterThan(100);
    expect(plan.hedgePayoutIfEventHitsUsd).toBeGreaterThan(plan.recommendedHedgeSpendUsdg);
    expect(plan.residualGapUsd).toBeGreaterThan(0);
    expect(plan.residualGapUsd).toBeLessThan(1500);
    expect(plan.recommendedAutoReducePct).toBeGreaterThan(0);
    expect(plan.recommendedAutoReducePct).toBeLessThanOrEqual(1);

    // Sanity check quote monotonicity
    const small = quoteBuyOutcome(2000, 2000, 5000, 100, 50, true);
    const large = quoteBuyOutcome(2000, 2000, 5000, 100, 500, true);
    expect(large.priceImpactBps).toBeGreaterThan(small.priceImpactBps);
  });
});

describe("ProtectionKeeperEngine safety invariants", () => {
  it("rejects stale feeds (> maxFeedStalenessMs)", () => {
    const nowMs = 1_500_000_000;
    const res = evaluateTrigger(
      makePolicy(),
      makeSnapshot({ nowMs, feedUpdatedAtMs: nowMs - 6_500 }),
      5_000
    );
    expect(res.shouldTrigger).toBe(false);
    if (!res.shouldTrigger) expect(res.reason).toBe("STALE_FEED");
  });

  it("rejects thin pool collateral and thin Gaussian executable depth", () => {
    const thinColl = evaluateTrigger(
      makePolicy(),
      makeSnapshot({ pool: makePool({ totalCollateralRaw: 200_000_000n }) }),
      5_000
    );
    expect(thinColl.shouldTrigger).toBe(false);
    if (!thinColl.shouldTrigger) expect(thinColl.reason).toBe("THIN_COLLATERAL");

    const thinDepth = evaluateTrigger(
      makePolicy(),
      makeSnapshot({
        pool: makePool({ liquidityParam: 300_000_000n * SCALE, totalCollateralRaw: 1_000_000_000n }),
        yesReserveRaw: 50_000_000n,
        noReserveRaw: 350_000_000n, // z = +1.0, V(P) ~= 72.6 USDG < 150 USDG
      }),
      5_000
    );
    expect(thinDepth.shouldTrigger).toBe(false);
    if (!thinDepth.shouldTrigger) expect(thinDepth.reason).toBe("THIN_EXECUTABLE_DEPTH");
  });

  it("aborts submission if pre-submit HTTP state re-fetch shows odds reverted", async () => {
    const submitSpy = vi.fn();
    const engine = new ProtectionKeeperEngine({
      maxFeedStalenessMs: 5_000,
      refetchAuthoritativeState: async () => ({
        policy: makePolicy(),
        // Odds reverted back to 50% (< 70% threshold) before submit!
        snapshot: makeSnapshot({ yesReserveRaw: 400_000_000n, noReserveRaw: 400_000_000n }),
      }),
      submitExecuteProtection: submitSpy,
    });

    const out = await engine.handleCandidateTick(makePolicy(), makeSnapshot());
    expect(out.executed).toBe(false);
    expect(out.reason).toBe("PRE_SUBMIT_ABORT:THRESHOLD_NOT_CROSSED");
    expect(submitSpy).not.toHaveBeenCalled();
  });

  it("enforces idempotency across concurrent WS notifications (submits exactly once)", async () => {
    let resolveSubmit!: (v: { signature: string; confirmedAtMs: number }) => void;
    const submitSpy = vi.fn(
      () =>
        new Promise<{ signature: string; confirmedAtMs: number }>((resolve) => {
          resolveSubmit = resolve;
        })
    );

    const engine = new ProtectionKeeperEngine({
      maxFeedStalenessMs: 5_000,
      refetchAuthoritativeState: async () => ({
        policy: makePolicy(),
        snapshot: makeSnapshot(),
      }),
      submitExecuteProtection: submitSpy,
    });

    const p1 = engine.handleCandidateTick(makePolicy(), makeSnapshot());
    const p2 = engine.handleCandidateTick(makePolicy(), makeSnapshot());

    await vi.waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1));
    resolveSubmit({ signature: "5SigProof111111111111", confirmedAtMs: Date.now() + 180 });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.executed).toBe(true);
    expect(r2.executed).toBe(false);
    expect(r2.reason).toBe("ALREADY_IN_FLIGHT_OR_EXECUTED");

    // Subsequent tick after completion is also rejected idempotently
    const r3 = await engine.handleCandidateTick(makePolicy(), makeSnapshot());
    expect(r3.executed).toBe(false);
    expect(r3.reason).toBe("ALREADY_IN_FLIGHT_OR_EXECUTED");
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(engine.telemetryLog).toHaveLength(1);
  });

  it("triggers mandatory HTTP state resync on OrbitFlare WebSocket reconnect", async () => {
    const sockets: FakeWs[] = [];
    class FakeWs extends EventEmitter {
      sent: string[] = [];
      constructor(_url: string) {
        super();
        sockets.push(this);
        queueMicrotask(() => this.emit("open"));
      }
      send(payload: string) {
        this.sent.push(payload);
      }
      close() {
        this.emit("close");
      }
    }

    const resyncSpy = vi.fn(async () => {});
    const stream = new OrbitFlareWsStream({
      wsUrl: "ws://fake.orbitflare.test",
      accountPubkeys: ["PoolPubkey111", "UserPubkey111"],
      onAccountUpdate: () => {},
      onReconnectResync: resyncSpy,
      WebSocketImpl: FakeWs as any,
      baseBackoffMs: 10,
      maxBackoffMs: 20,
    });

    stream.start();
    await vi.waitFor(() => expect(sockets.length).toBe(1));
    expect(resyncSpy).toHaveBeenCalledTimes(0);

    // Simulate drop -> automatic reconnect -> mandatory resync
    sockets[0].emit("close");
    await vi.waitFor(() => expect(sockets.length).toBe(2));
    await vi.waitFor(() => expect(resyncSpy).toHaveBeenCalledTimes(1));
    expect(stream.reconnectCount).toBe(1);
    // Re-subscribed to slot + 2 accounts on reconnect
    expect(sockets[1].sent.length).toBe(3);

    stream.stop();
  });

  it("enforces two-phase arm_protection -> min_arm_slots delay -> execute_protection and Leaf Drop liquidity decay", async () => {
    // 1. M3: reject matured pool
    const matured = evaluateTrigger(
      makePolicy(),
      makeSnapshot({ pool: makePool({ maturityTime: 1_400_000 }) }), // nowSec = 1_500_000 >= maturity
      5_000
    );
    expect(matured.shouldTrigger).toBe(false);
    if (!matured.shouldTrigger) expect(matured.reason).toBe("POOL_MATURED");

    // 2. Leaf Drop dynamic liquidity-decay gate (L_eff / L_0 <= maxLiqRatioBps)
    // Dynamic pool at midpoint: rem/total = 0.5 => L_eff = 2000 * sqrt(0.5) = 1414.2 (70.71% of L_0)
    // z = (1100 - 100)/1414.2 = 0.707 => P = 76.0% >= 70%, V(P) = 1414.2 * 0.3107 = $439 > $150
    const dynPool = makePool({
      isDynamic: true,
      liquidityParam: 2_000_000_000n * SCALE,
      initialLiquidity: 2_000_000_000n * SCALE,
    });
    const tooEarly = evaluateTrigger(
      makePolicy({ maxLiqRatioBps: 6000 }), // needs <= 60% L_0
      makeSnapshot({ pool: dynPool }),
      5_000
    );
    expect(tooEarly.shouldTrigger).toBe(false);
    if (!tooEarly.shouldTrigger) expect(tooEarly.reason).toBe("LIQUIDITY_DECAY_NOT_REACHED");

    const decayedEnough = evaluateTrigger(
      makePolicy({ maxLiqRatioBps: 7500 }), // 70.71% <= 75% passes!
      makeSnapshot({ pool: dynPool }),
      5_000
    );
    expect(decayedEnough.shouldTrigger).toBe(true);

    // 3. Two-phase H1 anti-manipulation arming slot delay
    let onChainArmedSlot = 0;
    let currentSlot = 100;
    const armSpy = vi.fn(async () => {
      onChainArmedSlot = currentSlot;
      return { signature: "ArmSig111111111", armedSlot: onChainArmedSlot };
    });
    const execSpy = vi.fn(async () => ({
      signature: "ExecSig22222222",
      confirmedAtMs: Date.now() + 140,
    }));

    const engine = new ProtectionKeeperEngine({
      maxFeedStalenessMs: 5_000,
      refetchAuthoritativeState: async () => ({
        policy: makePolicy({ minArmSlots: 4, armedSlot: onChainArmedSlot }),
        snapshot: makeSnapshot({ currentSlot }),
      }),
      submitArmProtection: armSpy,
      submitExecuteProtection: execSpy,
    });

    // Tick 1 (slot 100): arms policy, does NOT execute yet
    const t1 = await engine.handleCandidateTick(
      makePolicy({ minArmSlots: 4, armedSlot: 0 }),
      makeSnapshot({ currentSlot: 100 })
    );
    expect(t1.executed).toBe(false);
    expect(t1.armed).toBe(true);
    expect(t1.reason).toBe("ARMED_WAITING_DELAY");
    expect(armSpy).toHaveBeenCalledTimes(1);
    expect(execSpy).toHaveBeenCalledTimes(0);

    // Tick 2 (slot 102): delay still pending (< 100 + 4)
    currentSlot = 102;
    const t2 = await engine.handleCandidateTick(
      makePolicy({ minArmSlots: 4, armedSlot: 100 }),
      makeSnapshot({ currentSlot: 102 })
    );
    expect(t2.executed).toBe(false);
    expect(t2.reason).toBe("ARM_DELAY_PENDING");
    expect(execSpy).toHaveBeenCalledTimes(0);

    // Tick 3 (slot 104): delay satisfied (>= 100 + 4), executes reduce-only cut
    currentSlot = 104;
    const t3 = await engine.handleCandidateTick(
      makePolicy({ minArmSlots: 4, armedSlot: 100 }),
      makeSnapshot({ currentSlot: 104 })
    );
    expect(t3.executed).toBe(true);
    expect(t3.telemetry?.signature).toBe("ExecSig22222222");
    expect(execSpy).toHaveBeenCalledTimes(1);
  });

  it("forces fresh re-arm when armed_slot expires past MAX_ARM_WINDOW_SLOTS (blocks stale-arm flash-loan bypass)", async () => {
    const armSpy = vi.fn(async () => ({ signature: "RearmSig33333333", armedSlot: 500 }));
    const execSpy = vi.fn(async () => ({ signature: "ShouldNotFire", confirmedAtMs: Date.now() }));

    const engine = new ProtectionKeeperEngine({
      maxFeedStalenessMs: 5_000,
      refetchAuthoritativeState: async () => ({
        // Policy armed long ago at slot 100, current slot is 500 (> 100 + 4 + 150 = 254)
        policy: makePolicy({ minArmSlots: 4, armedSlot: 100 }),
        snapshot: makeSnapshot({ currentSlot: 500 }),
      }),
      submitArmProtection: armSpy,
      submitExecuteProtection: execSpy,
    });

    const out = await engine.handleCandidateTick(
      makePolicy({ minArmSlots: 4, armedSlot: 100 }),
      makeSnapshot({ currentSlot: 500 })
    );
    expect(out.executed).toBe(false);
    expect(out.armed).toBe(true);
    expect(out.reason).toBe("STALE_ARM_REARMED_WAITING_DELAY");
    expect(armSpy).toHaveBeenCalledTimes(1);
    expect(execSpy).toHaveBeenCalledTimes(0);
  });

  it("trims adverse hourly Drift funding ONLY in pm-AMM dead band and refuses to flatten confirmed squeezes", () => {
    // Long paying +7.5 bps/hr with 12 slots to settlement and pm-AMM stuck at 52% -> trims 50% carry
    const trim = evaluateFundingCliffGuard({
      perpBaseAssetAmount: 10_000_000_000n,
      predictedHourlyFundingBps: 7.5,
      slotsUntilFunding: 12,
      pmAmmProbBps: 5200,
      maxReduceBase: 6_000_000_000n,
    });
    expect(trim.shouldTrimCarry).toBe(true);
    expect(trim.reason).toBe("TRIM_ADVERSE_CARRY");
    expect(trim.trimBase).toBe(5_000_000_000n);

    // Same adverse funding, but pm-AMM broke out to 82% YES -> refuse to flatten winning directional squeeze!
    const keep = evaluateFundingCliffGuard({
      perpBaseAssetAmount: 10_000_000_000n,
      predictedHourlyFundingBps: 7.5,
      slotsUntilFunding: 12,
      pmAmmProbBps: 8200,
      maxReduceBase: 6_000_000_000n,
    });
    expect(keep.shouldTrimCarry).toBe(false);
    expect(keep.reason).toBe("EVENT_CONFIRMED_KEEP_INVENTORY");
  });

  it("extracts resting DLOB maker User/UserStats accounts and fails soft to vAMM on error", async () => {
    const makerPk = PublicKey.unique().toBase58();
    const authPk = PublicKey.unique().toBase58();
    const mockFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        bids: [{ price: "72000000", size: "5000000000", sources: [{ user: makerPk, authority: authPk }] }],
      }),
    })) as any;

    const routed = await fetchDlobMakerAccounts({
      marketName: "SOL-PERP",
      sideToHit: "bids",
      fetchImpl: mockFetch,
    });
    expect(routed.makers).toHaveLength(1);
    expect(routed.remainingAccounts).toHaveLength(2);
    expect(routed.remainingAccounts[0].pubkey.toBase58()).toBe(makerPk);

    // Fails soft when DLOB unreachable
    const empty = await fetchDlobMakerAccounts({
      marketName: "SOL-PERP",
      sideToHit: "bids",
      fetchImpl: vi.fn(async () => {
        throw new Error("timeout");
      }) as any,
    });
    expect(empty.remainingAccounts).toHaveLength(0);
  });

  it("dispatches formatted Discord/JSON keeper alerts without blocking execution on failure", async () => {
    const sentBodies: string[] = [];
    const okFetch = vi.fn(async (_url: string, init?: any) => {
      sentBodies.push(String(init?.body || ""));
      return { ok: true, status: 204 };
    }) as any;

    const res = await dispatchKeeperAlert({
      webhookUrl: "https://discord.com/api/webhooks/123/abc",
      payload: {
        kind: "SPREAD_EXECUTED",
        market: "SOL/ETH",
        policyPda: "7B3Qez2pYvwoeczUhb5rQb1RRRntPMGyocxKgUcWajSw",
        observedProbPct: 78.5,
        depthUsdg: 435,
        txSig: "3Z2XNzvdJaEY",
        detail: "Ratio-locked 2-leg exit (-2 SOL / +0.10 ETH)",
      },
      fetchImpl: okFetch,
    });
    expect(res.delivered).toBe(true);
    expect(sentBodies[0]).toContain("2-Leg Ratio-Locked Spread Cut");
    expect(sentBodies[0]).toContain("explorer.solana.com/tx/3Z2XNzvdJaEY");
  });

  it("V4 auto-hedge crank gate approves profitable 0.005 SOL bounty and sizes post-LP-fee minTotalYesOut", () => {
    const ev = evaluateV4AutoHedgeCrank({
      crankBountyLamports: 5_000_000n,
      baseTxFeeLamports: 5_000n,
      priorityFeeLamports: 10_000n,
      collateralAmountRaw: 20_000_000n,
      poolFeeBps: 100, // 1% EwanSpark/pmAMM LP fee
      expectedSwapYesOutRaw: 49_000_000n,
      maxSlippageBps: 200,
    });
    expect(ev.profitable).toBe(true);
    expect(ev.reason).toBe("PROFITABLE");
    expect(ev.netProfitLamports).toBe(4_985_000n);
    expect(ev.expectedPostFeeMintedRaw).toBe(19_800_000n);
    expect(ev.minTotalYesOutRaw).toBe((68_800_000n * 9800n) / 10000n);
  });

  it("V4 auto-hedge crank gate rejects unprofitable cranks when priority fees exceed escrowed bounty", () => {
    const ev = evaluateV4AutoHedgeCrank({
      crankBountyLamports: 5_000_000n,
      baseTxFeeLamports: 5_000n,
      priorityFeeLamports: 6_000_000n,
      collateralAmountRaw: 20_000_000n,
      expectedSwapYesOutRaw: 49_000_000n,
    });
    expect(ev.profitable).toBe(false);
    expect(ev.reason).toBe("UNPROFITABLE_BOUNTY");
    expect(ev.netProfitLamports).toBeLessThan(0n);
  });

  it("V4 auto-hedge crank gate rejects zero collateral spend", () => {
    const ev = evaluateV4AutoHedgeCrank({
      crankBountyLamports: 5_000_000n,
      collateralAmountRaw: 0n,
      expectedSwapYesOutRaw: 0n,
    });
    expect(ev.profitable).toBe(false);
    expect(ev.reason).toBe("ZERO_COLLATERAL");
  });

  it("V4 auto-hedge crank gate rejects excessive slippage tolerance > 50%", () => {
    const ev = evaluateV4AutoHedgeCrank({
      crankBountyLamports: 5_000_000n,
      collateralAmountRaw: 20_000_000n,
      expectedSwapYesOutRaw: 49_000_000n,
      maxSlippageBps: 6000,
    });
    expect(ev.profitable).toBe(false);
    expect(ev.reason).toBe("INVALID_SLIPPAGE");
  });
});
