import { NextRequest, NextResponse } from "next/server";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  buildRegisterPolicyIx,
  buildRegisterSpreadPolicyIx,
  deriveAssociatedTokenAddress,
  deriveDelegatePda,
  derivePolicyPda,
} from "@/lib/policyGuardianTx";
import { PM_AMM_PROGRAM_ID, POLICY_GUARDIAN_PROGRAM_ID } from "@/lib/pmAmm";

export const dynamic = "force-dynamic";

const DEVNET_RPC = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
const DEMO_OWNER = new PublicKey("93enfoHfoKS8Ap8vkpd89Hv36q71ZdBo7yybwJ2zbVyu");
const DEEP_FOMC_POOL = new PublicKey("4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut");
const CPI_POOL = new PublicKey("C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4");
const THIN_SPOOF_POOL = new PublicKey("4R1DcWmcVaXFPuLuMMz73C9FD6PDysccp8LucnDbrSB3");
const DUAL_COPULA_PDA = new PublicKey("13BJgdLxdFTnfPN1HPme3FQ6NdzVApQGtmXNrXMtXgBa");
const STANDING_POLICY_PDA = new PublicKey("FEFURCZ2JPJWST3UXnFb7YQJDGjbKK1rptmn9VPpwNmt");
const EXECUTED_V4_CPI_PDA = new PublicKey("BySxai5SfW9R2wQopShYb7MsZGTuwun4QyUVm4JZxHyT");
const LIVE_SIM_V4_CPI_PDA = new PublicKey("2jEYSKM5bsZSYHsYoKrLGAS9dJU9g2B9Dbne6UoqpSMM");
const SPL_TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ARM_PROTECTION_DISC = Uint8Array.from([45, 176, 193, 47, 192, 86, 35, 24]);
const EXEC_PM_AMM_AUTO_HEDGE_DISC = Uint8Array.from([35, 85, 172, 167, 18, 44, 230, 94]);

export type DevnetSimScenario =
  | "v4_cpi_live_hedge_pass"
  | "copula_pass"
  | "single_pass"
  | "thin_spoof_6028"
  | "zero_depth_6002"
  | "spread_legs_6036"
  | "copula_thin_leg_6028"
  | "v4_cpi_replay_6007";

async function readPoolReserves(conn: Connection, poolPk: PublicKey): Promise<{ yes: PublicKey; no: PublicKey }> {
  const info = await conn.getAccountInfo(poolPk);
  if (!info || info.data.length < 104) {
    throw new Error(`Pool account ${poolPk.toBase58()} not found on Devnet`);
  }
  return {
    yes: new PublicKey(info.data.subarray(40, 72)),
    no: new PublicKey(info.data.subarray(72, 104)),
  };
}

function buildArmIx(
  keeper: PublicKey,
  policy: PublicKey,
  pool: PublicKey,
  yes: PublicKey,
  no: PublicKey,
  extra: Array<{ pubkey: PublicKey; isSigner: boolean; isWritable: boolean }> = []
): TransactionInstruction {
  return new TransactionInstruction({
    programId: POLICY_GUARDIAN_PROGRAM_ID,
    keys: [
      { pubkey: keeper, isSigner: true, isWritable: false },
      { pubkey: policy, isSigner: false, isWritable: true },
      { pubkey: pool, isSigner: false, isWritable: false },
      { pubkey: yes, isSigner: false, isWritable: false },
      { pubkey: no, isSigner: false, isWritable: false },
      ...extra,
    ],
    data: Buffer.from(ARM_PROTECTION_DISC),
  });
}

export async function POST(req: NextRequest) {
  const t0 = performance.now();
  try {
    const body = await req.json().catch(() => ({}));
    const scenario = (body?.scenario || "copula_pass") as DevnetSimScenario;
    const conn = new Connection(DEVNET_RPC, "confirmed");

    const tx = new Transaction();
    let title = "";
    let expectedOutcome: "PASS" | "REJECT" = "PASS";

    if (scenario === "v4_cpi_live_hedge_pass") {
      title =
        "Live Devnet V4 Dual-Protocol CPI: PolicyGuardian -> EwanSpark/pmAMM (BuyOutcomeTokens + Swap NO->YES + 0.005 SOL Bounty)";
      expectedOutcome = "PASS";
      const [fomcInfo, cpiInfo] = await conn.getMultipleAccountsInfo([DEEP_FOMC_POOL, CPI_POOL]);
      if (!fomcInfo || !cpiInfo) throw new Error("Missing Devnet pm-AMM pools");
      const fomcMarket = new PublicKey(fomcInfo.data.subarray(8, 40));
      const fomcYes = new PublicKey(fomcInfo.data.subarray(40, 72));
      const fomcNo = new PublicKey(fomcInfo.data.subarray(72, 104));
      const fomcColl = new PublicKey(fomcInfo.data.subarray(104, 136));
      const cpiYes = new PublicKey(cpiInfo.data.subarray(40, 72));
      const cpiNo = new PublicKey(cpiInfo.data.subarray(72, 104));

      const [yesInfo, noInfo, collInfo] = await conn.getMultipleAccountsInfo([
        fomcYes,
        fomcNo,
        fomcColl,
      ]);
      if (!yesInfo || !noInfo || !collInfo) throw new Error("Missing Devnet reserve accounts");
      const yesMint = new PublicKey(yesInfo.data.subarray(0, 32));
      const noMint = new PublicKey(noInfo.data.subarray(0, 32));
      const collMint = new PublicKey(collInfo.data.subarray(0, 32));
      const delegatePda = deriveDelegatePda(DEMO_OWNER, 0);

      const data = Buffer.alloc(32);
      data.set(EXEC_PM_AMM_AUTO_HEDGE_DISC, 0);
      data.writeBigUInt64LE(20_000_000n, 8);
      data.writeBigUInt64LE(500_000n, 16);
      data.writeBigUInt64LE(20_500_000n, 24);

      tx.add(
        ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
        new TransactionInstruction({
          programId: POLICY_GUARDIAN_PROGRAM_ID,
          keys: [
            { pubkey: DEMO_OWNER, isSigner: true, isWritable: true },
            { pubkey: LIVE_SIM_V4_CPI_PDA, isSigner: false, isWritable: true },
            { pubkey: delegatePda, isSigner: false, isWritable: true },
            { pubkey: PM_AMM_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: fomcMarket, isSigner: false, isWritable: false },
            { pubkey: DEEP_FOMC_POOL, isSigner: false, isWritable: true },
            { pubkey: fomcYes, isSigner: false, isWritable: true },
            { pubkey: fomcNo, isSigner: false, isWritable: true },
            { pubkey: fomcColl, isSigner: false, isWritable: true },
            { pubkey: yesMint, isSigner: false, isWritable: true },
            { pubkey: noMint, isSigner: false, isWritable: true },
            { pubkey: collMint, isSigner: false, isWritable: false },
            { pubkey: deriveAssociatedTokenAddress(delegatePda, collMint), isSigner: false, isWritable: true },
            { pubkey: deriveAssociatedTokenAddress(delegatePda, yesMint), isSigner: false, isWritable: true },
            { pubkey: deriveAssociatedTokenAddress(delegatePda, noMint), isSigner: false, isWritable: true },
            { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: CPI_POOL, isSigner: false, isWritable: false },
            { pubkey: cpiYes, isSigner: false, isWritable: false },
            { pubkey: cpiNo, isSigner: false, isWritable: false },
          ],
          data,
        })
      );
    } else if (scenario === "copula_pass") {
      title = "Live Devnet sBPFv3: 2-Pool FOMC × CPI Gaussian Copula arm_protection (Unbudgeted <200k CU)";
      expectedOutcome = "PASS";
      const [fomcRes, cpiRes] = await Promise.all([
        readPoolReserves(conn, DEEP_FOMC_POOL),
        readPoolReserves(conn, CPI_POOL),
      ]);
      tx.add(
        buildArmIx(DEMO_OWNER, DUAL_COPULA_PDA, DEEP_FOMC_POOL, fomcRes.yes, fomcRes.no, [
          { pubkey: CPI_POOL, isSigner: false, isWritable: false },
          { pubkey: cpiRes.yes, isSigner: false, isWritable: false },
          { pubkey: cpiRes.no, isSigner: false, isWritable: false },
        ])
      );
    } else if (scenario === "single_pass") {
      title = "Live Devnet sBPFv3: Single-Pool Deep FOMC ($4,500) register_policy + arm_protection";
      expectedOutcome = "PASS";
      const fomcRes = await readPoolReserves(conn, DEEP_FOMC_POOL);
      tx.add(
        buildRegisterPolicyIx({
          owner: DEMO_OWNER,
          keeper: DEMO_OWNER,
          pmAmmPool: DEEP_FOMC_POOL,
          driftSubAccountId: 0,
          perpMarketIndex: 0,
          trancheId: 240,
          triggerDirection: "AboveOrEqual",
          triggerProbBps: 7000,
          minPoolCollateralRaw: 500_000_000n,
          minExecutableDepthRaw: 150_000_000n,
          maxLiqRatioBps: 0,
          maxReduceBase: 1_000_000_000n,
          minFillBps: 5000,
          maxSlippageBps: 200,
          minExecPrice: 0n,
          maxExecPrice: 0n,
          minArmSlots: 4n,
          expiryTs: 0n,
        }),
        buildArmIx(
          DEMO_OWNER,
          derivePolicyPda(DEMO_OWNER, 0, 0, 240),
          DEEP_FOMC_POOL,
          fomcRes.yes,
          fomcRes.no
        )
      );
    } else if (scenario === "thin_spoof_6028") {
      title = "Live Devnet Attack Test: Thin $600 Pool Spoof (>70% YES) -> Expect Error 6028";
      expectedOutcome = "REJECT";
      const [thinRes, cpiRes] = await Promise.all([
        readPoolReserves(conn, THIN_SPOOF_POOL),
        readPoolReserves(conn, CPI_POOL),
      ]);
      // Register ephemeral policy on thin pool + immediately attempt arm_protection inside one simulated tx!
      tx.add(
        buildRegisterPolicyIx({
          owner: DEMO_OWNER,
          keeper: DEMO_OWNER,
          pmAmmPool: THIN_SPOOF_POOL,
          driftSubAccountId: 0,
          perpMarketIndex: 0,
          trancheId: 241,
          triggerDirection: "AboveOrEqual",
          triggerProbBps: 7000,
          minPoolCollateralRaw: 100_000_000n,
          minExecutableDepthRaw: 150_000_000n,
          maxLiqRatioBps: 0,
          maxReduceBase: 1_000_000_000n,
          minFillBps: 5000,
          maxSlippageBps: 200,
          minExecPrice: 0n,
          maxExecPrice: 0n,
          minArmSlots: 4n,
          expiryTs: 0n,
        }),
        buildArmIx(
          DEMO_OWNER,
          derivePolicyPda(DEMO_OWNER, 0, 0, 241),
          THIN_SPOOF_POOL,
          thinRes.yes,
          thinRes.no
        )
      );
      void cpiRes;
    } else if (scenario === "copula_thin_leg_6028") {
      title = "Live Devnet Attack Test: 2-Pool Copula Poisoned w/ Thin $600 Leg -> Expect Error 6028";
      expectedOutcome = "REJECT";
      const [fomcRes, thinRes] = await Promise.all([
        readPoolReserves(conn, DEEP_FOMC_POOL),
        readPoolReserves(conn, THIN_SPOOF_POOL),
      ]);
      tx.add(
        buildRegisterPolicyIx({
          owner: DEMO_OWNER,
          keeper: PublicKey.default,
          pmAmmPool: DEEP_FOMC_POOL,
          driftSubAccountId: 0,
          perpMarketIndex: 0,
          trancheId: 242,
          triggerDirection: "AboveOrEqual",
          triggerProbBps: 6500,
          minPoolCollateralRaw: 500_000_000n,
          minExecutableDepthRaw: 150_000_000n,
          maxLiqRatioBps: 0,
          maxReduceBase: 1_000_000_000n,
          minFillBps: 5000,
          maxSlippageBps: 200,
          minExecPrice: 0n,
          maxExecPrice: 0n,
          minArmSlots: 4n,
          expiryTs: 0n,
          secondaryPmAmmPool: THIN_SPOOF_POOL,
          copulaCorrBps: 4500,
          secondaryMinDepthRaw: 150_000_000n,
        }),
        buildArmIx(
          DEMO_OWNER,
          derivePolicyPda(DEMO_OWNER, 0, 0, 242),
          DEEP_FOMC_POOL,
          fomcRes.yes,
          fomcRes.no,
          [
            { pubkey: THIN_SPOOF_POOL, isSigner: false, isWritable: false },
            { pubkey: thinRes.yes, isSigner: false, isWritable: false },
            { pubkey: thinRes.no, isSigner: false, isWritable: false },
          ]
        )
      );
    } else if (scenario === "zero_depth_6002") {
      title = "Live Devnet Attack Test: Register Policy w/ min_depth=0 (Audit M2) -> Expect Error 6002";
      expectedOutcome = "REJECT";
      tx.add(
        buildRegisterPolicyIx({
          owner: DEMO_OWNER,
          keeper: DEMO_OWNER,
          pmAmmPool: DEEP_FOMC_POOL,
          driftSubAccountId: 0,
          perpMarketIndex: 0,
          trancheId: 243,
          triggerDirection: "AboveOrEqual",
          triggerProbBps: 7000,
          minPoolCollateralRaw: 500_000_000n,
          minExecutableDepthRaw: 0n, // Forbidden!
          maxLiqRatioBps: 0,
          maxReduceBase: 1_000_000_000n,
          minFillBps: 5000,
          maxSlippageBps: 200,
          minExecPrice: 0n,
          maxExecPrice: 0n,
          minArmSlots: 4n,
          expiryTs: 0n,
        })
      );
    } else if (scenario === "spread_legs_6036") {
      title = "Live Devnet Attack Test: V3 SpreadPolicy w/ Identical Legs (SOL/SOL) -> Expect Error 6036";
      expectedOutcome = "REJECT";
      tx.add(
        buildRegisterSpreadPolicyIx({
          owner: DEMO_OWNER,
          keeper: PublicKey.default,
          pmAmmPool: DEEP_FOMC_POOL,
          driftSubAccountId: 0,
          legAMarketIndex: 0,
          legBMarketIndex: 0, // Forbidden!
          triggerDirection: "AboveOrEqual",
          triggerProbBps: 7000,
          minPoolCollateralRaw: 500_000_000n,
          minExecutableDepthRaw: 150_000_000n,
          legAMaxReduceBase: 1_000_000_000n,
          legBMaxReduceBase: 1_000_000_000n,
          maxSlippageBps: 200,
          maxDeltaDriftUsdcRaw: 25_000_000n,
        })
      );
    } else if (scenario === "v4_cpi_replay_6007") {
      title = "Live Devnet Attack Test: Replay Consumed V4 pm-AMM CPI Policy (T60) -> Expect Error 6007";
      expectedOutcome = "REJECT";
      const [fomcRes, cpiRes] = await Promise.all([
        readPoolReserves(conn, DEEP_FOMC_POOL),
        readPoolReserves(conn, CPI_POOL),
      ]);
      tx.add(
        buildArmIx(DEMO_OWNER, EXECUTED_V4_CPI_PDA, DEEP_FOMC_POOL, fomcRes.yes, fomcRes.no, [
          { pubkey: CPI_POOL, isSigner: false, isWritable: false },
          { pubkey: cpiRes.yes, isSigner: false, isWritable: false },
          { pubkey: cpiRes.no, isSigner: false, isWritable: false },
        ])
      );
    } else {
      return NextResponse.json({ error: "Unknown simulation scenario" }, { status: 400 });
    }

    const { blockhash } = await conn.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = DEMO_OWNER;

    const sim = await conn.simulateTransaction(tx);
    const logs = sim.value.logs || [];
    const anchorErrLine = logs.find((l) => l.includes("AnchorError")) || null;
    const cuConsumed = sim.value.unitsConsumed ?? 0;
    const succeeded = sim.value.err === null;
    const verifiedAsExpected = expectedOutcome === "PASS" ? succeeded : !succeeded;
    const rpcMs = Math.round(performance.now() - t0);

    return NextResponse.json({
      cluster: "devnet",
      programId: POLICY_GUARDIAN_PROGRAM_ID.toBase58(),
      delegatePda: deriveDelegatePda(DEMO_OWNER, 0).toBase58(),
      scenario,
      title,
      expectedOutcome,
      succeeded,
      verifiedAsExpected,
      computeUnitsConsumed: cuConsumed,
      anchorError: anchorErrLine,
      err: sim.value.err,
      logs,
      rpcMs,
      timestamp: Date.now(),
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Devnet BPF simulation failed" },
      { status: 500 }
    );
  }
}
