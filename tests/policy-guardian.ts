import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { expect } from "chai";

const POLICY_SEED = Buffer.from("policy");
const DELEGATE_SEED = Buffer.from("delegate");
const MOCK_STATE_SEED = Buffer.from("mock_state");

const DRIFT_USER_LEN = 4376;
const DRIFT_PERP_MARKET_LEN = 128;
const PM_AMM_POOL_LEN = 228;
const SPL_TOKEN_LEN = 72;
const PM_AMM_SCALE = new BN("1000000000000"); // 1e12

const BASE_1_SOL = new BN(1_000_000_000); // 1e9
const ORACLE_150_USD = new BN(150_000_000); // 1e6

function u16Le(val: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(val);
  return b;
}

function readDriftBaseAssetAmount(data: Buffer): BN {
  return new BN(data.readBigInt64LE(432).toString());
}

async function expectError(promise: Promise<unknown>, expectedSubstring: string) {
  try {
    await promise;
    expect.fail(`Expected transaction to fail with "${expectedSubstring}", but it succeeded`);
  } catch (err: any) {
    const msg = err?.error?.errorCode?.code || err?.message || String(err);
    expect(msg).to.include(expectedSubstring);
  }
}

describe("policy-guardian (Audit-hardened Drift v2 delegate CPI + PREDICT pm-AMM Leaf Drop)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const guardian = anchor.workspace.PolicyGuardian as Program;
  const mockVenue = anchor.workspace.MockVenue as Program;
  const payer = provider.wallet as anchor.Wallet;

  let mockStatePda: PublicKey;
  let owner: Keypair;
  let keeper: Keypair;
  let stranger: Keypair;

  let driftUserAcct: Keypair;
  let driftUserStatsAcct: Keypair;
  let driftPerpMarketAcct: Keypair;
  let pmPoolAcct: Keypair;
  let yesReserveAcct: Keypair;
  let noReserveAcct: Keypair;

  const subAccountId = 0;
  const solPerpMarketIndex = 0;
  let delegatePda: PublicKey;

  function policyPdaFor(trancheId: number): PublicKey {
    return PublicKey.findProgramAddressSync(
      [
        POLICY_SEED,
        owner.publicKey.toBuffer(),
        u16Le(subAccountId),
        u16Le(solPerpMarketIndex),
        Buffer.from([trancheId]),
      ],
      guardian.programId
    )[0];
  }

  async function allocateOwnedAccount(kp: Keypair, space: number, ownerProgram: PublicKey) {
    const lamports = await provider.connection.getMinimumBalanceForRentExemption(space);
    const tx = new anchor.web3.Transaction().add(
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: kp.publicKey,
        lamports,
        space,
        programId: ownerProgram,
      })
    );
    await provider.sendAndConfirm(tx, [kp]);
  }

  async function airdrop(pubkey: PublicKey, sol = 5) {
    const sig = await provider.connection.requestAirdrop(pubkey, sol * LAMPORTS_PER_SOL);
    const latest = await provider.connection.getLatestBlockhash();
    await provider.connection.confirmTransaction({ signature: sig, ...latest }, "confirmed");
  }

  async function waitSlots(minDelta: number) {
    const start = await provider.connection.getSlot("confirmed");
    while ((await provider.connection.getSlot("confirmed")) < start + minDelta) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  before(async () => {
    owner = Keypair.generate();
    keeper = Keypair.generate();
    stranger = Keypair.generate();
    await Promise.all([airdrop(owner.publicKey), airdrop(keeper.publicKey), airdrop(stranger.publicKey)]);

    [mockStatePda] = PublicKey.findProgramAddressSync([MOCK_STATE_SEED], mockVenue.programId);
    await mockVenue.methods
      .initMockState()
      .accounts({
        admin: payer.publicKey,
        state: mockStatePda,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    [delegatePda] = PublicKey.findProgramAddressSync(
      [DELEGATE_SEED, owner.publicKey.toBuffer(), u16Le(subAccountId)],
      guardian.programId
    );

    driftUserAcct = Keypair.generate();
    driftUserStatsAcct = Keypair.generate();
    driftPerpMarketAcct = Keypair.generate();
    pmPoolAcct = Keypair.generate();
    yesReserveAcct = Keypair.generate();
    noReserveAcct = Keypair.generate();

    await allocateOwnedAccount(driftUserAcct, DRIFT_USER_LEN, mockVenue.programId);
    await allocateOwnedAccount(driftUserStatsAcct, 256, mockVenue.programId);
    await allocateOwnedAccount(driftPerpMarketAcct, DRIFT_PERP_MARKET_LEN, mockVenue.programId);
    await allocateOwnedAccount(pmPoolAcct, PM_AMM_POOL_LEN, mockVenue.programId);
    await allocateOwnedAccount(yesReserveAcct, SPL_TOKEN_LEN, mockVenue.programId);
    await allocateOwnedAccount(noReserveAcct, SPL_TOKEN_LEN, mockVenue.programId);

    // Owner holds +5.0 SOL long, delegate = delegatePda; Drift PerpMarket oracle = $150.00
    await mockVenue.methods
      .writeMockDriftUser(owner.publicKey, delegatePda, solPerpMarketIndex, BASE_1_SOL.muln(5))
      .accounts({ admin: payer.publicKey, target: driftUserAcct.publicKey })
      .rpc();
    await mockVenue.methods
      .writeMockDriftPerpMarket(ORACLE_150_USD)
      .accounts({ admin: payer.publicKey, target: driftPerpMarketAcct.publicKey })
      .rpc();

    // Deep pm-AMM pool: L = 1,000 USDG, total_collateral = 1,000 USDG, unexpired
    const L = new BN(1_000_000_000).mul(PM_AMM_SCALE);
    const now = Math.floor(Date.now() / 1000);
    await mockVenue.methods
      .writeMockPmAmmPool(
        yesReserveAcct.publicKey,
        noReserveAcct.publicKey,
        L,
        L,
        new BN(now - 3600),
        new BN(now + 86400),
        false,
        new BN(1_000_000_000),
        100
      )
      .accounts({ admin: payer.publicKey, target: pmPoolAcct.publicKey })
      .rpc();

    // Start at P = 50% (equal reserves)
    await mockVenue.methods
      .writeMockTokenReserve(new BN(400_000_000))
      .accounts({ admin: payer.publicKey, target: yesReserveAcct.publicKey })
      .rpc();
    await mockVenue.methods
      .writeMockTokenReserve(new BN(400_000_000))
      .accounts({ admin: payer.publicKey, target: noReserveAcct.publicKey })
      .rpc();
  });

  it("1. enforces non-zero depth/collateral gates at registration (Audit M2) and registers multi-tranche Leaf Drop policies", async () => {
    const p0 = policyPdaFor(0);
    // Audit M2: zero depth gate MUST be rejected
    await expectError(
      guardian.methods
        .registerPolicy({
          driftSubAccountId: subAccountId,
          perpMarketIndex: solPerpMarketIndex,
          trancheId: 0,
          keeper: keeper.publicKey,
          triggerDirection: { aboveOrEqual: {} },
          triggerProbBps: 7000,
          minPoolCollateral: new BN(0),
          minExecutableDepthUsdg: new BN(0),
          maxLiqRatioBps: 10000,
          maxReduceBase: BASE_1_SOL.muln(2),
          minFillBps: 5000,
          maxSlippageBps: 200,
          minExecPrice: new BN(140_000_000),
          maxExecPrice: new BN(0),
          minArmSlots: new BN(2),
          expiryTs: new BN(0),
          crankBountyLamports: new BN(0),
          cancelRestingOrders: false,
          secondaryPmAmmPool: PublicKey.default,
          copulaCorrBps: 0,
          secondaryMinDepthUsdg: new BN(0),
        })
        .accounts({
          owner: owner.publicKey,
          policy: p0,
          delegateAuthority: delegatePda,
          driftUser: driftUserAcct.publicKey,
          pmAmmPool: pmPoolAcct.publicKey,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc(),
      "InvalidDepthGate"
    );

    // Valid Tranche 0 (with 2-slot anti-flash-loan arm delay)
    const expiryTs = Math.floor(Date.now() / 1000) + 86400;
    await guardian.methods
      .registerPolicy({
        driftSubAccountId: subAccountId,
        perpMarketIndex: solPerpMarketIndex,
        trancheId: 0,
        keeper: keeper.publicKey,
        triggerDirection: { aboveOrEqual: {} },
        triggerProbBps: 7000,
        minPoolCollateral: new BN(500_000_000),
        minExecutableDepthUsdg: new BN(150_000_000),
        maxLiqRatioBps: 10000,
        maxReduceBase: BASE_1_SOL.muln(2),
        minFillBps: 5000,
        maxSlippageBps: 200,
        minExecPrice: new BN(140_000_000),
        maxExecPrice: new BN(0),
        minArmSlots: new BN(2),
        expiryTs: new BN(expiryTs),
        crankBountyLamports: new BN(0),
        cancelRestingOrders: false,
        secondaryPmAmmPool: PublicKey.default,
        copulaCorrBps: 0,
        secondaryMinDepthUsdg: new BN(0),
      })
      .accounts({
        owner: owner.publicKey,
        policy: p0,
        delegateAuthority: delegatePda,
        driftUser: driftUserAcct.publicKey,
        pmAmmPool: pmPoolAcct.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    // Valid Tranche 1 on the SAME market (Leaf Drop multi-tranche!)
    const p1 = policyPdaFor(1);
    await guardian.methods
      .registerPolicy({
        driftSubAccountId: subAccountId,
        perpMarketIndex: solPerpMarketIndex,
        trancheId: 1,
        keeper: keeper.publicKey,
        triggerDirection: { aboveOrEqual: {} },
        triggerProbBps: 8000,
        minPoolCollateral: new BN(500_000_000),
        minExecutableDepthUsdg: new BN(150_000_000),
        maxLiqRatioBps: 10000,
        maxReduceBase: BASE_1_SOL.muln(1),
        minFillBps: 5000,
        maxSlippageBps: 200,
        minExecPrice: new BN(140_000_000),
        maxExecPrice: new BN(0),
        minArmSlots: new BN(0),
        expiryTs: new BN(expiryTs),
        crankBountyLamports: new BN(0),
        cancelRestingOrders: false,
        secondaryPmAmmPool: PublicKey.default,
        copulaCorrBps: 0,
        secondaryMinDepthUsdg: new BN(0),
      })
      .accounts({
        owner: owner.publicKey,
        policy: p1,
        delegateAuthority: delegatePda,
        driftUser: driftUserAcct.publicKey,
        pmAmmPool: pmPoolAcct.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    const policy0 = await (guardian.account as any).protectionPolicy.fetch(p0);
    const policy1 = await (guardian.account as any).protectionPolicy.fetch(p1);
    expect(policy0.trancheId).to.equal(0);
    expect(policy1.trancheId).to.equal(1);
  });

  it("2. enforces two-phase arm_protection delay (Audit H1) and rejects uncrossed / thin / expired pools (Audit M3)", async () => {
    const p0 = policyPdaFor(0);

    // Cannot arm when probability is 50% < 70%
    await expectError(
      guardian.methods
        .armProtection()
        .accounts({
          keeper: keeper.publicKey,
          policy: p0,
          pmAmmPool: pmPoolAcct.publicKey,
          pmAmmYesReserve: yesReserveAcct.publicKey,
          pmAmmNoReserve: noReserveAcct.publicKey,
        })
        .signers([keeper])
        .rpc(),
      "TriggerThresholdNotMet"
    );

    // Cannot execute before arming (Audit H1)
    await expectError(
      guardian.methods
        .executeProtection({ limitPrice: new BN(147_500_000) })
        .accounts({
          keeper: keeper.publicKey,
          policy: p0,
          delegateAuthority: delegatePda,
          pmAmmPool: pmPoolAcct.publicKey,
          pmAmmYesReserve: yesReserveAcct.publicKey,
          pmAmmNoReserve: noReserveAcct.publicKey,
          driftProgram: mockVenue.programId,
          driftState: mockStatePda,
          driftPerpMarket: driftPerpMarketAcct.publicKey,
          driftUser: driftUserAcct.publicKey,
          driftUserStats: driftUserStatsAcct.publicKey,
        })
        .signers([keeper])
        .rpc(),
      "ArmDelayNotSatisfied"
    );

    // Audit M3: Expired static pool rejected
    const L = new BN(1_000_000_000).mul(PM_AMM_SCALE);
    const now = Math.floor(Date.now() / 1000);
    await mockVenue.methods
      .writeMockPmAmmPool(
        yesReserveAcct.publicKey,
        noReserveAcct.publicKey,
        L,
        L,
        new BN(now - 7200),
        new BN(now - 60), // expired!
        false,
        new BN(1_000_000_000),
        100
      )
      .accounts({ admin: payer.publicKey, target: pmPoolAcct.publicKey })
      .rpc();

    await expectError(
      guardian.methods
        .armProtection()
        .accounts({
          keeper: keeper.publicKey,
          policy: p0,
          pmAmmPool: pmPoolAcct.publicKey,
          pmAmmYesReserve: yesReserveAcct.publicKey,
          pmAmmNoReserve: noReserveAcct.publicKey,
        })
        .signers([keeper])
        .rpc(),
      "PmAmmPoolExpired"
    );

    // Thin Gaussian depth V(P) ~= 72 USDG < 150 USDG rejected
    const shallowL = new BN(300_000_000).mul(PM_AMM_SCALE);
    await mockVenue.methods
      .writeMockPmAmmPool(
        yesReserveAcct.publicKey,
        noReserveAcct.publicKey,
        shallowL,
        shallowL,
        new BN(now - 3600),
        new BN(now + 86400),
        false,
        new BN(1_000_000_000),
        100
      )
      .accounts({ admin: payer.publicKey, target: pmPoolAcct.publicKey })
      .rpc();
    await mockVenue.methods
      .writeMockTokenReserve(new BN(50_000_000))
      .accounts({ admin: payer.publicKey, target: yesReserveAcct.publicKey })
      .rpc();
    await mockVenue.methods
      .writeMockTokenReserve(new BN(350_000_000))
      .accounts({ admin: payer.publicKey, target: noReserveAcct.publicKey })
      .rpc();

    await expectError(
      guardian.methods
        .armProtection()
        .accounts({
          keeper: keeper.publicKey,
          policy: p0,
          pmAmmPool: pmPoolAcct.publicKey,
          pmAmmYesReserve: yesReserveAcct.publicKey,
          pmAmmNoReserve: noReserveAcct.publicKey,
        })
        .signers([keeper])
        .rpc(),
      "InsufficientExecutableDepth"
    );

    // Restore deep pool: L = 1,000 USDG, P = Phi(+1.0) ~= 84.13%, V(P) ~= 241.97 USDG
    await mockVenue.methods
      .writeMockPmAmmPool(
        yesReserveAcct.publicKey,
        noReserveAcct.publicKey,
        L,
        L,
        new BN(now - 3600),
        new BN(now + 86400),
        false,
        new BN(1_000_000_000),
        100
      )
      .accounts({ admin: payer.publicKey, target: pmPoolAcct.publicKey })
      .rpc();
    await mockVenue.methods
      .writeMockTokenReserve(new BN(100_000_000))
      .accounts({ admin: payer.publicKey, target: yesReserveAcct.publicKey })
      .rpc();
    await mockVenue.methods
      .writeMockTokenReserve(new BN(1_100_000_000))
      .accounts({ admin: payer.publicKey, target: noReserveAcct.publicKey })
      .rpc();

    // Arm Tranche 0 cleanly
    await guardian.methods
      .armProtection()
      .accounts({
        keeper: keeper.publicKey,
        policy: p0,
        pmAmmPool: pmPoolAcct.publicKey,
        pmAmmYesReserve: yesReserveAcct.publicKey,
        pmAmmNoReserve: noReserveAcct.publicKey,
      })
      .signers([keeper])
      .rpc();

    await waitSlots(3);
  });

  it("3. enforces on-chain Drift PerpMarket oracle slippage cap (Audit C1) and unauthorized caller rejection", async () => {
    const p0 = policyPdaFor(0);

    // Unauthorized caller
    await expectError(
      guardian.methods
        .executeProtection({ limitPrice: new BN(147_500_000) })
        .accounts({
          keeper: stranger.publicKey,
          policy: p0,
          delegateAuthority: delegatePda,
          pmAmmPool: pmPoolAcct.publicKey,
          pmAmmYesReserve: yesReserveAcct.publicKey,
          pmAmmNoReserve: noReserveAcct.publicKey,
          driftProgram: mockVenue.programId,
          driftState: mockStatePda,
          driftPerpMarket: driftPerpMarketAcct.publicKey,
          driftUser: driftUserAcct.publicKey,
          driftUserStats: driftUserStatsAcct.publicKey,
        })
        .signers([stranger])
        .rpc(),
      "UnauthorizedCaller"
    );

    // Audit C1: limit_price $146.50 violates 2% cap below on-chain $150 PerpMarket oracle ($147 floor)
    await expectError(
      guardian.methods
        .executeProtection({ limitPrice: new BN(146_500_000) })
        .accounts({
          keeper: keeper.publicKey,
          policy: p0,
          delegateAuthority: delegatePda,
          pmAmmPool: pmPoolAcct.publicKey,
          pmAmmYesReserve: yesReserveAcct.publicKey,
          pmAmmNoReserve: noReserveAcct.publicKey,
          driftProgram: mockVenue.programId,
          driftState: mockStatePda,
          driftPerpMarket: driftPerpMarketAcct.publicKey,
          driftUser: driftUserAcct.publicKey,
          driftUserStats: driftUserStatsAcct.publicKey,
        })
        .signers([keeper])
        .rpc(),
      "SlippageExceeded"
    );
  });

  it("4. rejects adversarial zero-fill, direction-flip, over-reduce, and dust-fill (Audit M1) CPI outcomes", async () => {
    const p0 = policyPdaFor(0);
    const cases: [number, string][] = [
      [1, "ExposureDidNotDecrease"],
      [2, "PositionFlippedDirection"],
      [3, "ActualReductionExceededCap"],
      [4, "InsufficientFillRatio"],
    ];

    for (const [mode, errCode] of cases) {
      await mockVenue.methods
        .setMockMode(mode)
        .accounts({ admin: payer.publicKey, state: mockStatePda })
        .rpc();

      await expectError(
        guardian.methods
          .executeProtection({ limitPrice: new BN(147_500_000) })
          .accounts({
            keeper: keeper.publicKey,
            policy: p0,
            delegateAuthority: delegatePda,
            pmAmmPool: pmPoolAcct.publicKey,
            pmAmmYesReserve: yesReserveAcct.publicKey,
            pmAmmNoReserve: noReserveAcct.publicKey,
            driftProgram: mockVenue.programId,
            driftState: mockStatePda,
            driftPerpMarket: driftPerpMarketAcct.publicKey,
            driftUser: driftUserAcct.publicKey,
            driftUserStats: driftUserStatsAcct.publicKey,
          })
          .signers([keeper])
          .rpc(),
        errCode
      );
    }

    await mockVenue.methods
      .setMockMode(0)
      .accounts({ admin: payer.publicKey, state: mockStatePda })
      .rpc();
  });

  it("5. executes staged Leaf Drop tranches (+5.0 -> +3.0 -> +2.0 SOL) via PDA-signed CPI and rejects replay", async () => {
    const p0 = policyPdaFor(0);
    const p1 = policyPdaFor(1);

    // Execute Tranche 0 (-2.0 SOL: +5.0 -> +3.0 SOL)
    await guardian.methods
      .executeProtection({ limitPrice: new BN(147_500_000) })
      .accounts({
        keeper: keeper.publicKey,
        policy: p0,
        delegateAuthority: delegatePda,
        pmAmmPool: pmPoolAcct.publicKey,
        pmAmmYesReserve: yesReserveAcct.publicKey,
        pmAmmNoReserve: noReserveAcct.publicKey,
        driftProgram: mockVenue.programId,
        driftState: mockStatePda,
        driftPerpMarket: driftPerpMarketAcct.publicKey,
        driftUser: driftUserAcct.publicKey,
        driftUserStats: driftUserStatsAcct.publicKey,
      })
      .signers([keeper])
      .rpc();

    let userInfo = await provider.connection.getAccountInfo(driftUserAcct.publicKey);
    expect(readDriftBaseAssetAmount(userInfo!.data).toString()).to.equal(BASE_1_SOL.muln(3).toString());

    // Double-trigger on Tranche 0 MUST fail
    await expectError(
      guardian.methods
        .executeProtection({ limitPrice: new BN(147_500_000) })
        .accounts({
          keeper: keeper.publicKey,
          policy: p0,
          delegateAuthority: delegatePda,
          pmAmmPool: pmPoolAcct.publicKey,
          pmAmmYesReserve: yesReserveAcct.publicKey,
          pmAmmNoReserve: noReserveAcct.publicKey,
          driftProgram: mockVenue.programId,
          driftState: mockStatePda,
          driftPerpMarket: driftPerpMarketAcct.publicKey,
          driftUser: driftUserAcct.publicKey,
          driftUserStats: driftUserStatsAcct.publicKey,
        })
        .signers([keeper])
        .rpc(),
      "PolicyAlreadyExecuted"
    );

    // Execute Tranche 1 (-1.0 SOL: +3.0 -> +2.0 SOL) — proves multi-tranche Leaf Drop works cleanly!
    await guardian.methods
      .executeProtection({ limitPrice: new BN(147_500_000) })
      .accounts({
        keeper: keeper.publicKey,
        policy: p1,
        delegateAuthority: delegatePda,
        pmAmmPool: pmPoolAcct.publicKey,
        pmAmmYesReserve: yesReserveAcct.publicKey,
        pmAmmNoReserve: noReserveAcct.publicKey,
        driftProgram: mockVenue.programId,
        driftState: mockStatePda,
        driftPerpMarket: driftPerpMarketAcct.publicKey,
        driftUser: driftUserAcct.publicKey,
        driftUserStats: driftUserStatsAcct.publicKey,
      })
      .signers([keeper])
      .rpc();

    userInfo = await provider.connection.getAccountInfo(driftUserAcct.publicKey);
    expect(readDriftBaseAssetAmount(userInfo!.data).toString()).to.equal(BASE_1_SOL.muln(2).toString());
  });

  it("6. allows single-tx user revoke (closes PDA, returns rent) and blocks post-revoke execution", async () => {
    const p2 = policyPdaFor(2);
    const balBefore = await provider.connection.getBalance(owner.publicKey);

    await guardian.methods
      .registerPolicy({
        driftSubAccountId: subAccountId,
        perpMarketIndex: solPerpMarketIndex,
        trancheId: 2,
        keeper: keeper.publicKey,
        triggerDirection: { aboveOrEqual: {} },
        triggerProbBps: 7500,
        minPoolCollateral: new BN(500_000_000),
        minExecutableDepthUsdg: new BN(150_000_000),
        maxLiqRatioBps: 10000,
        maxReduceBase: BASE_1_SOL,
        minFillBps: 5000,
        maxSlippageBps: 200,
        minExecPrice: new BN(140_000_000),
        maxExecPrice: new BN(0),
        minArmSlots: new BN(0),
        expiryTs: new BN(0),
        crankBountyLamports: new BN(0),
        cancelRestingOrders: false,
        secondaryPmAmmPool: PublicKey.default,
        copulaCorrBps: 0,
        secondaryMinDepthUsdg: new BN(0),
      })
      .accounts({
        owner: owner.publicKey,
        policy: p2,
        delegateAuthority: delegatePda,
        driftUser: driftUserAcct.publicKey,
        pmAmmPool: pmPoolAcct.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    // Non-owner cannot revoke
    await expectError(
      guardian.methods
        .revokePolicy()
        .accounts({ owner: stranger.publicKey, policy: p2 })
        .signers([stranger])
        .rpc(),
      "ConstraintSeeds"
    );

    // Owner revokes -> PDA closed & rent returned
    await guardian.methods
      .revokePolicy()
      .accounts({ owner: owner.publicKey, policy: p2 })
      .signers([owner])
      .rpc();

    const balAfter = await provider.connection.getBalance(owner.publicKey);
    expect(await provider.connection.getAccountInfo(p2)).to.equal(null);
    expect(balBefore - balAfter).to.be.lessThan(100_000);

    await expectError(
      guardian.methods
        .executeProtection({ limitPrice: new BN(147_500_000) })
        .accounts({
          keeper: keeper.publicKey,
          policy: p2,
          delegateAuthority: delegatePda,
          pmAmmPool: pmPoolAcct.publicKey,
          pmAmmYesReserve: yesReserveAcct.publicKey,
          pmAmmNoReserve: noReserveAcct.publicKey,
          driftProgram: mockVenue.programId,
          driftState: mockStatePda,
          driftPerpMarket: driftPerpMarketAcct.publicKey,
          driftUser: driftUserAcct.publicKey,
          driftUserStats: driftUserStatsAcct.publicKey,
        })
        .signers([keeper])
        .rpc(),
      "AccountNotInitialized"
    );
  });

  it("7. pays escrowed SOL crank bounty atomically to permissionless searcher on verified cut", async () => {
    const p3 = policyPdaFor(3);
    const bountyLamports = 5_000_000; // 0.005 SOL

    await guardian.methods
      .registerPolicy({
        driftSubAccountId: subAccountId,
        perpMarketIndex: solPerpMarketIndex,
        trancheId: 3,
        keeper: PublicKey.default, // Permissionless crank mode!
        triggerDirection: { aboveOrEqual: {} },
        triggerProbBps: 7000,
        minPoolCollateral: new BN(500_000_000),
        minExecutableDepthUsdg: new BN(150_000_000),
        maxLiqRatioBps: 10000,
        maxReduceBase: BASE_1_SOL.divn(2), // -0.5 SOL (+2.0 -> +1.5 SOL)
        minFillBps: 5000,
        maxSlippageBps: 200,
        minExecPrice: new BN(140_000_000),
        maxExecPrice: new BN(0),
        minArmSlots: new BN(0),
        expiryTs: new BN(0),
        crankBountyLamports: new BN(bountyLamports),
        cancelRestingOrders: false,
        secondaryPmAmmPool: PublicKey.default,
        copulaCorrBps: 0,
        secondaryMinDepthUsdg: new BN(0),
      })
      .accounts({
        owner: owner.publicKey,
        policy: p3,
        delegateAuthority: delegatePda,
        driftUser: driftUserAcct.publicKey,
        pmAmmPool: pmPoolAcct.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    const searcherBefore = await provider.connection.getBalance(stranger.publicKey);

    // Total stranger (NOT owner, NOT designated keeper) executes cut and collects SOL bounty!
    await guardian.methods
      .executeProtection({ limitPrice: new BN(147_500_000) })
      .accounts({
        keeper: stranger.publicKey,
        policy: p3,
        delegateAuthority: delegatePda,
        pmAmmPool: pmPoolAcct.publicKey,
        pmAmmYesReserve: yesReserveAcct.publicKey,
        pmAmmNoReserve: noReserveAcct.publicKey,
        driftProgram: mockVenue.programId,
        driftState: mockStatePda,
        driftPerpMarket: driftPerpMarketAcct.publicKey,
        driftUser: driftUserAcct.publicKey,
        driftUserStats: driftUserStatsAcct.publicKey,
      })
      .signers([stranger])
      .rpc();

    const searcherAfter = await provider.connection.getBalance(stranger.publicKey);
    const userInfo = await provider.connection.getAccountInfo(driftUserAcct.publicKey);
    expect(readDriftBaseAssetAmount(userInfo!.data).toString()).to.equal("1500000000"); // +1.5 SOL
    // Searcher net balance increased by ~0.005 SOL bounty (minus ~5000 lamport tx fee)
    expect(searcherAfter - searcherBefore).to.be.greaterThan(bountyLamports - 50_000);
    const p3State = await (guardian.account as any).protectionPolicy.fetch(p3);
    expect(p3State.executed).to.equal(true);
    expect(p3State.crankBountyLamports.toNumber()).to.equal(0);
  });

  it("8. enforces 2-Pool Gaussian Copula Phi_2(z1,z2;rho) end-to-end fill and rejects missing secondary pool", async () => {
    const p4 = policyPdaFor(4);

    await guardian.methods
      .registerPolicy({
        driftSubAccountId: subAccountId,
        perpMarketIndex: solPerpMarketIndex,
        trancheId: 4,
        keeper: PublicKey.default,
        triggerDirection: { aboveOrEqual: {} },
        triggerProbBps: 7000, // Joint Phi_2(1.0, 1.0; +0.45) ~= 74.6% >= 70%
        minPoolCollateral: new BN(500_000_000),
        minExecutableDepthUsdg: new BN(150_000_000),
        maxLiqRatioBps: 10000,
        maxReduceBase: BASE_1_SOL.divn(2), // -0.5 SOL (+1.5 -> +1.0 SOL)
        minFillBps: 5000,
        maxSlippageBps: 200,
        minExecPrice: new BN(140_000_000),
        maxExecPrice: new BN(0),
        minArmSlots: new BN(0),
        expiryTs: new BN(0),
        crankBountyLamports: new BN(0),
        cancelRestingOrders: false,
        secondaryPmAmmPool: pmPoolAcct.publicKey,
        copulaCorrBps: 4500, // rho = +0.45
        secondaryMinDepthUsdg: new BN(150_000_000),
      })
      .accounts({
        owner: owner.publicKey,
        policy: p4,
        delegateAuthority: delegatePda,
        driftUser: driftUserAcct.publicKey,
        pmAmmPool: pmPoolAcct.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    // Missing secondary pool accounts -> rejected fail-closed
    await expectError(
      guardian.methods
        .executeProtection({ limitPrice: new BN(147_500_000) })
        .accounts({
          keeper: stranger.publicKey,
          policy: p4,
          delegateAuthority: delegatePda,
          pmAmmPool: pmPoolAcct.publicKey,
          pmAmmYesReserve: yesReserveAcct.publicKey,
          pmAmmNoReserve: noReserveAcct.publicKey,
          driftProgram: mockVenue.programId,
          driftState: mockStatePda,
          driftPerpMarket: driftPerpMarketAcct.publicKey,
          driftUser: driftUserAcct.publicKey,
          driftUserStats: driftUserStatsAcct.publicKey,
        })
        .signers([stranger])
        .rpc(),
      "MissingSecondaryPoolAccounts"
    );

    // Valid 2-pool Copula execution with secondary pool in remaining_accounts[0..3]
    await guardian.methods
      .executeProtection({ limitPrice: new BN(147_500_000) })
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 })])
      .accounts({
        keeper: stranger.publicKey,
        policy: p4,
        delegateAuthority: delegatePda,
        pmAmmPool: pmPoolAcct.publicKey,
        pmAmmYesReserve: yesReserveAcct.publicKey,
        pmAmmNoReserve: noReserveAcct.publicKey,
        driftProgram: mockVenue.programId,
        driftState: mockStatePda,
        driftPerpMarket: driftPerpMarketAcct.publicKey,
        driftUser: driftUserAcct.publicKey,
        driftUserStats: driftUserStatsAcct.publicKey,
      })
      .remainingAccounts([
        { pubkey: pmPoolAcct.publicKey, isSigner: false, isWritable: false },
        { pubkey: yesReserveAcct.publicKey, isSigner: false, isWritable: false },
        { pubkey: noReserveAcct.publicKey, isSigner: false, isWritable: false },
      ])
      .signers([stranger])
      .rpc();

    const userInfo = await provider.connection.getAccountInfo(driftUserAcct.publicKey);
    expect(readDriftBaseAssetAmount(userInfo!.data).toString()).to.equal(BASE_1_SOL.toString()); // +1.0 SOL
    const p4State = await (guardian.account as any).protectionPolicy.fetch(p4);
    expect(p4State.executed).to.equal(true);
    expect(p4State.executedProbBps).to.be.greaterThan(7400); // Joint Phi_2(1,1;+0.45) ~= 74.6%
  });

  it("9. enforces atomic 2-leg ratio-locked Spread Exit (+SOL / -ETH) and reverts BOTH legs on SpreadDeltaBreached", async () => {
    const ethPerpMarketIndex = 2;
    // Write second open leg in Drift User slot 1: -0.10 ETH-PERP (@ $3000/ETH = $300 notional, matching +2.0 SOL @ $150 = $300!)
    const driftPerpMarketB = Keypair.generate();
    await allocateOwnedAccount(driftPerpMarketB, DRIFT_PERP_MARKET_LEN, mockVenue.programId);
    await mockVenue.methods
      .writeMockDriftPerpMarket(new BN(3_000_000_000)) // $3,000 ETH oracle
      .accounts({ admin: payer.publicKey, target: driftPerpMarketB.publicKey })
      .rpc();

    // Reset slot 0 to +4.0 SOL ($600) and slot 1 to -0.20 ETH ($600)
    await mockVenue.methods
      .writeMockDriftUserSlot(0, solPerpMarketIndex, new BN(4_000_000_000))
      .accounts({ admin: payer.publicKey, target: driftUserAcct.publicKey })
      .rpc();
    await mockVenue.methods
      .writeMockDriftUserSlot(1, ethPerpMarketIndex, new BN(-200_000_000))
      .accounts({ admin: payer.publicKey, target: driftUserAcct.publicKey })
      .rpc();

    const [spreadPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("spread"),
        owner.publicKey.toBuffer(),
        u16Le(subAccountId),
        u16Le(solPerpMarketIndex),
        u16Le(ethPerpMarketIndex),
      ],
      guardian.programId
    );

    await guardian.methods
      .registerSpreadPolicy({
        driftSubAccountId: subAccountId,
        legAMarketIndex: solPerpMarketIndex,
        legBMarketIndex: ethPerpMarketIndex,
        keeper: PublicKey.default,
        triggerDirection: { aboveOrEqual: {} },
        triggerProbBps: 7000,
        minPoolCollateral: new BN(500_000_000),
        minExecutableDepthUsdg: new BN(150_000_000),
        legAMaxReduceBase: new BN(2_000_000_000), // Cut 2.0 SOL ($300)
        legBMaxReduceBase: new BN(100_000_000), // Cut 0.10 ETH ($300)
        maxSlippageBps: 200,
        maxDeltaDriftUsdc: new BN(25_000_000), // Max $25 residual dollar-delta drift!
      })
      .accounts({
        owner: owner.publicKey,
        spreadPolicy: spreadPda,
        delegateAuthority: delegatePda,
        driftUser: driftUserAcct.publicKey,
        pmAmmPool: pmPoolAcct.publicKey,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    // Adversarial mode 5: SOL fills 100% ($300) while ETH only fills 20% ($60) -> $240 drift > $25 cap!
    // MUST revert BOTH fills atomically so SOL stays untouched at +4.0 SOL!
    await mockVenue.methods
      .setMockMode(5)
      .accounts({ admin: payer.publicKey, state: mockStatePda })
      .rpc();

    await expectError(
      guardian.methods
        .executeSpreadProtection({
          legALimitPrice: new BN(147_500_000), // Sell SOL >= $147.50
          legBLimitPrice: new BN(3_050_000_000), // Buy ETH <= $3,050
        })
        .accounts({
          keeper: stranger.publicKey,
          spreadPolicy: spreadPda,
          delegateAuthority: delegatePda,
          pmAmmPool: pmPoolAcct.publicKey,
          pmAmmYesReserve: yesReserveAcct.publicKey,
          pmAmmNoReserve: noReserveAcct.publicKey,
          driftProgram: mockVenue.programId,
          driftState: mockStatePda,
          driftPerpMarketA: driftPerpMarketAcct.publicKey,
          driftPerpMarketB: driftPerpMarketB.publicKey,
          driftUser: driftUserAcct.publicKey,
          driftUserStats: driftUserStatsAcct.publicKey,
        })
        .signers([stranger])
        .rpc(),
      "SpreadDeltaBreached"
    );

    // Verify BOTH legs were atomically reverted (SOL still +4.0, ETH still -0.20)
    let uInfo = await provider.connection.getAccountInfo(driftUserAcct.publicKey);
    expect(readDriftBaseAssetAmount(uInfo!.data).toString()).to.equal("4000000000");

    // Now switch back to mode 0 (balanced fills: $300 SOL & $300 ETH -> $0 delta drift <= $25!)
    await mockVenue.methods
      .setMockMode(0)
      .accounts({ admin: payer.publicKey, state: mockStatePda })
      .rpc();

    await guardian.methods
      .executeSpreadProtection({
        legALimitPrice: new BN(147_500_000),
        legBLimitPrice: new BN(3_050_000_000),
      })
      .accounts({
        keeper: stranger.publicKey,
        spreadPolicy: spreadPda,
        delegateAuthority: delegatePda,
        pmAmmPool: pmPoolAcct.publicKey,
        pmAmmYesReserve: yesReserveAcct.publicKey,
        pmAmmNoReserve: noReserveAcct.publicKey,
        driftProgram: mockVenue.programId,
        driftState: mockStatePda,
        driftPerpMarketA: driftPerpMarketAcct.publicKey,
        driftPerpMarketB: driftPerpMarketB.publicKey,
        driftUser: driftUserAcct.publicKey,
        driftUserStats: driftUserStatsAcct.publicKey,
      })
      .signers([stranger])
      .rpc();

    uInfo = await provider.connection.getAccountInfo(driftUserAcct.publicKey);
    expect(readDriftBaseAssetAmount(uInfo!.data).toString()).to.equal("2000000000"); // +2.0 SOL
    const ethAfter = uInfo!.data.readBigInt64LE(424 + 96 + 8);
    expect(ethAfter.toString()).to.equal("-100000000"); // -0.10 ETH

    // Revoke / close SpreadPolicy PDA and reclaim rent
    await guardian.methods
      .revokeSpreadPolicy()
      .accounts({ owner: owner.publicKey, spreadPolicy: spreadPda })
      .signers([owner])
      .rpc();
    expect(await provider.connection.getAccountInfo(spreadPda)).to.equal(null);
  });
});
