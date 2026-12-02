/**
 * LIVE PUBLIC SOLANA DEVNET PHASE-2 PROOFS
 * Executes 3 additional permanent, judge-verifiable on-chain Devnet transactions against
 * upgraded Policy Guardian (EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc):
 *
 *   6. Leaf-Drop Dynamic Liquidity-Decay Gate: arm_protection with max_liq_ratio_bps=5000
 *      on live FOMC Dynamic Gaussian pool (~99.6% L_0) -> Error 6029 (LiquidityDecayClockNotReached)
 *   7. Non-Disableable Depth Gate (Audit M2): register_policy with min_executable_depth_usdg=0
 *      -> Error 6002 (InvalidDepthGate)
 *   8. Atomic 1-Tx 3-Step Gaussian Taper Ladder (1 Tx, 4 Ix):
 *      Ix0: drift::update_user_delegate(0, delegate_pda)
 *      Ix1: register_policy(tranche 10 @ 65% YES, -2.81 SOL)
 *      Ix2: register_policy(tranche 11 @ 72% YES, -2.56 SOL)
 *      Ix3: register_policy(tranche 12 @ 80% YES, -2.13 SOL)
 */

import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
const DEEP_FOMC_POOL = new PublicKey("4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut");

function anchorDisc(name: string): Buffer {
  return crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function u16LE(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}

async function sendExpectedFailure(
  connection: anchor.web3.Connection,
  tx: Transaction,
  signers: Keypair[],
  expectedCode: string
): Promise<{ sig: string; matchedLog: string }> {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);
  const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
  await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");

  let logs: string[] = [];
  for (let i = 0; i < 8; i++) {
    const parsed = await connection.getTransaction(sig, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (parsed?.meta?.logMessages) {
      logs = parsed.meta.logMessages;
      break;
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  const hit = logs.find((l) => l.includes(expectedCode));
  if (!hit) {
    throw new Error(`Expected log containing "${expectedCode}" in tx ${sig}, got:\n${logs.join("\n")}`);
  }
  return { sig, matchedLog: hit };
}

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const payer = (provider.wallet as anchor.Wallet).payer;

  const pgIdl = JSON.parse(fs.readFileSync(path.resolve("target/idl/policy_guardian.json"), "utf8"));
  const policyGuardian = new Program(pgIdl, provider) as any;

  const subAccountId = 0;
  const subBuf = u16LE(subAccountId);
  const marketIndex = 0;
  const [driftUserPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("user"), payer.publicKey.toBuffer(), subBuf],
    DRIFT_PROGRAM_ID
  );
  const [delegatePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("delegate"), payer.publicKey.toBuffer(), subBuf],
    policyGuardian.programId
  );

  const derivePolicy = (tranche: number) =>
    PublicKey.findProgramAddressSync(
      [Buffer.from("policy"), payer.publicKey.toBuffer(), subBuf, u16LE(marketIndex), Buffer.from([tranche])],
      policyGuardian.programId
    )[0];

  // Fetch live FOMC pool reserve pubkeys
  const poolInfo = await connection.getAccountInfo(DEEP_FOMC_POOL);
  if (!poolInfo) throw new Error("FOMC pool not found");
  const yesReserve = new PublicKey(poolInfo.data.subarray(40, 72));
  const noReserve = new PublicKey(poolInfo.data.subarray(72, 104));

  // === ATTACK 6: Leaf-Drop Dynamic Liquidity-Decay Gate (Error 6029: LiquidityDecayClockNotReached) ===
  const decayPolicyPda = derivePolicy(31);
  await policyGuardian.methods
    .registerPolicy({
      driftSubAccountId: subAccountId,
      perpMarketIndex: marketIndex,
      trancheId: 31,
      keeper: payer.publicKey,
      triggerDirection: { aboveOrEqual: {} },
      triggerProbBps: 7000,
      minPoolCollateral: new BN(500_000_000),
      minExecutableDepthUsdg: new BN(150_000_000),
      maxLiqRatioBps: 5000, // Requires L_eff / L_0 <= 50%, while pool is currently ~99.6%
      maxReduceBase: new BN(2_000_000_000),
      minFillBps: 5000,
      maxSlippageBps: 200,
      minExecPrice: new BN(0),
      maxExecPrice: new BN(0),
      minArmSlots: new BN(4),
      expiryTs: new BN(0),
      crankBountyLamports: new BN(0),
      cancelRestingOrders: false,
      secondaryPmAmmPool: PublicKey.default,
      copulaCorrBps: 0,
      secondaryMinDepthUsdg: new BN(0),
    })
    .accounts({
      owner: payer.publicKey,
      policy: decayPolicyPda,
      delegateAuthority: delegatePda,
      driftUser: driftUserPda,
      pmAmmPool: DEEP_FOMC_POOL,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  const armDecayIx = await policyGuardian.methods
    .armProtection()
    .accounts({
      keeper: payer.publicKey,
      policy: decayPolicyPda,
      pmAmmPool: DEEP_FOMC_POOL,
      pmAmmYesReserve: yesReserve,
      pmAmmNoReserve: noReserve,
    })
    .instruction();

  const attack6 = await sendExpectedFailure(
    connection,
    new Transaction().add(armDecayIx),
    [payer],
    "LiquidityDecayClockNotReached"
  );
  console.log("[ATTACK 6 BLOCKED ON DEVNET] Leaf-Drop Dynamic Decay Gate:", attack6.sig);

  // Clean up temporary tranche 31
  await policyGuardian.methods
    .revokePolicy()
    .accounts({ owner: payer.publicKey, policy: decayPolicyPda })
    .rpc();

  // === ATTACK 7: Non-Disableable Depth Gate (Audit M2 -> Error 6002: InvalidDepthGate) ===
  const zeroDepthPolicyPda = derivePolicy(32);
  const regZeroDepthIx = await policyGuardian.methods
    .registerPolicy({
      driftSubAccountId: subAccountId,
      perpMarketIndex: marketIndex,
      trancheId: 32,
      keeper: payer.publicKey,
      triggerDirection: { aboveOrEqual: {} },
      triggerProbBps: 7000,
      minPoolCollateral: new BN(500_000_000),
      minExecutableDepthUsdg: new BN(0), // Deliberately trying to disable depth gate!
      maxLiqRatioBps: 0,
      maxReduceBase: new BN(2_000_000_000),
      minFillBps: 5000,
      maxSlippageBps: 200,
      minExecPrice: new BN(0),
      maxExecPrice: new BN(0),
      minArmSlots: new BN(4),
      expiryTs: new BN(0),
      crankBountyLamports: new BN(0),
      cancelRestingOrders: false,
      secondaryPmAmmPool: PublicKey.default,
      copulaCorrBps: 0,
      secondaryMinDepthUsdg: new BN(0),
    })
    .accounts({
      owner: payer.publicKey,
      policy: zeroDepthPolicyPda,
      delegateAuthority: delegatePda,
      driftUser: driftUserPda,
      pmAmmPool: DEEP_FOMC_POOL,
      systemProgram: SystemProgram.programId,
    })
    .instruction();

  const attack7 = await sendExpectedFailure(
    connection,
    new Transaction().add(regZeroDepthIx),
    [payer],
    "InvalidDepthGate"
  );
  console.log("[ATTACK 7 BLOCKED ON DEVNET] Non-Disableable Depth Gate:", attack7.sig);

  // === PROOF 8: Atomic 1-Tx 3-Step Gaussian Taper Ladder (1 Tx · 4 Ix) ===
  const updateDelegateIx = new TransactionInstruction({
    programId: DRIFT_PROGRAM_ID,
    keys: [
      { pubkey: driftUserPda, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
    ],
    data: Buffer.concat([anchorDisc("update_user_delegate"), subBuf, delegatePda.toBuffer()]),
  });

  const rungs = [
    { trancheId: 10, probBps: 6500, reduceBase: 2_810_000_000 }, // T1: >=65% YES, -2.81 SOL (38% phi)
    { trancheId: 11, probBps: 7200, reduceBase: 2_560_000_000 }, // T2: >=72% YES, -2.56 SOL (34% phi)
    { trancheId: 12, probBps: 8000, reduceBase: 2_130_000_000 }, // T3: >=80% YES, -2.13 SOL (28% phi)
  ];

  const ladderTx = new Transaction().add(updateDelegateIx);
  const ladderPdas: string[] = [];
  for (const r of rungs) {
    const pda = derivePolicy(r.trancheId);
    ladderPdas.push(pda.toBase58());
    const ix = await policyGuardian.methods
      .registerPolicy({
        driftSubAccountId: subAccountId,
        perpMarketIndex: marketIndex,
        trancheId: r.trancheId,
        keeper: payer.publicKey,
        triggerDirection: { aboveOrEqual: {} },
        triggerProbBps: r.probBps,
        minPoolCollateral: new BN(500_000_000),
        minExecutableDepthUsdg: new BN(150_000_000),
        maxLiqRatioBps: 0,
        maxReduceBase: new BN(r.reduceBase),
        minFillBps: 5000,
        maxSlippageBps: 200,
        minExecPrice: new BN(0),
        maxExecPrice: new BN(0),
        minArmSlots: new BN(4),
        expiryTs: new BN(0),
        crankBountyLamports: new BN(0),
        cancelRestingOrders: false,
        secondaryPmAmmPool: PublicKey.default,
        copulaCorrBps: 0,
        secondaryMinDepthUsdg: new BN(0),
      })
      .accounts({
        owner: payer.publicKey,
        policy: pda,
        delegateAuthority: delegatePda,
        driftUser: driftUserPda,
        pmAmmPool: DEEP_FOMC_POOL,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    ladderTx.add(ix);
  }

  const ladderSig = await sendAndConfirmTransaction(connection, ladderTx, [payer]);
  console.log("[PROOF 8 CONFIRMED ON DEVNET] 1-Tx 3-Step Gaussian Taper Ladder (4 Ix):", ladderSig);
  console.log(
    JSON.stringify(
      {
        attack6_leafDropDecay: { sig: attack6.sig, log: attack6.matchedLog },
        attack7_zeroDepthGate: { sig: attack7.sig, log: attack7.matchedLog },
        proof8_atomic3StepLadder: { sig: ladderSig, pdas: ladderPdas },
      },
      null,
      2
    )
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
