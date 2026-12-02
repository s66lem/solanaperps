/**
 * ZERO-MOCK 100% PRODUCTION-BINARY END-TO-END PROOF:
 * Runs against solana-test-validator loaded with:
 *   1. REAL Drift Protocol v2 SBF binary (.fixtures/drift.so @ dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH)
 *   2. REAL PREDICT Spark pm-AMM SBF binary (.fixtures/pm_amm.so @ EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV)
 *   3. 100% PRODUCTION policy_guardian.so (EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc, NO custom-program-ids!)
 *   4. Cloned Devnet Drift State account (5zpq7DvB6UdFFvpmBPspGPNfUGoBRRCE2HHg5u3gxcsN)
 *
 * Proves zero-mock cross-program interoperability:
 *   - Real drift::initialize_user_stats + drift::initialize_user (creates 4,376-byte Drift User PDA)
 *   - Real pm_amm::initialize_registry + create_market + initialize_pool (dynamic Gaussian pool)
 *   - Atomic tx #1: drift::update_user_delegate(0, delegatePda) + production policy_guardian::register_policy
 *   - Verifies Drift User.delegate byte offset 40..72 equals Delegate PDA
 *   - Real pm_amm::buy_outcome_tokens + pm_amm::swap crossing trigger threshold on-chain
 *   - Production policy_guardian::arm_protection passing on-chain Gaussian depth + probability gates
 *   - Atomic tx #2 (1-click revoke): drift::update_user_delegate(0, default) + policy_guardian::revoke_policy
 *   - Verifies Drift User.delegate zeroed and Policy PDA closed with rent returned
 */

import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAccount,
  createAssociatedTokenAccount,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  mintTo,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
const DRIFT_STATE_PUBKEY = new PublicKey("5zpq7DvB6UdFFvpmBPspGPNfUGoBRRCE2HHg5u3gxcsN");
const PM_AMM_PROGRAM_ID = new PublicKey("EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV");

function anchorDisc(name: string): Buffer {
  return crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function u16LE(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}

function u64LE(n: bigint | number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

function i64LE(n: bigint | number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n));
  return b;
}

function borshString(s: string): Buffer {
  const bytes = Buffer.from(s, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length);
  return Buffer.concat([len, bytes]);
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const payer = (provider.wallet as anchor.Wallet).payer;

  const pgIdl = JSON.parse(fs.readFileSync(path.resolve("target/idl/policy_guardian.json"), "utf8"));
  const policyGuardian = new Program(pgIdl, provider) as any;

  // 1. Verify ALL THREE REAL PRODUCTION BINARIES are executable
  const [driftInfo, pmInfo, pgInfo, stateInfo] = await Promise.all([
    connection.getAccountInfo(DRIFT_PROGRAM_ID),
    connection.getAccountInfo(PM_AMM_PROGRAM_ID),
    connection.getAccountInfo(policyGuardian.programId),
    connection.getAccountInfo(DRIFT_STATE_PUBKEY),
  ]);
  assert(driftInfo?.executable, "Real drift.so must be executable");
  assert(pmInfo?.executable, "Real pm_amm.so must be executable");
  assert(pgInfo?.executable, "Production policy_guardian.so must be executable");
  assert(stateInfo && stateInfo.owner.equals(DRIFT_PROGRAM_ID), "Drift State must be loaded");
  console.log("[1/8] Verified REAL drift.so + REAL pm_amm.so + PRODUCTION policy_guardian.so loaded");

  // 2. Call REAL drift.so::initialize_user_stats + drift.so::initialize_user(sub_account_id=0)
  const subAccountId = 0;
  const subBuf = u16LE(subAccountId);
  const [userStatsPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("user_stats"), payer.publicKey.toBuffer()],
    DRIFT_PROGRAM_ID
  );
  const [driftUserPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("user"), payer.publicKey.toBuffer(), subBuf],
    DRIFT_PROGRAM_ID
  );

  const initStatsIx = new TransactionInstruction({
    programId: DRIFT_PROGRAM_ID,
    keys: [
      { pubkey: userStatsPda, isSigner: false, isWritable: true },
      { pubkey: DRIFT_STATE_PUBKEY, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: anchorDisc("initialize_user_stats"),
  });

  const nameBuf = Buffer.alloc(32);
  nameBuf.write("SolanaPerps Sleeve");
  const initUserIx = new TransactionInstruction({
    programId: DRIFT_PROGRAM_ID,
    keys: [
      { pubkey: driftUserPda, isSigner: false, isWritable: true },
      { pubkey: userStatsPda, isSigner: false, isWritable: true },
      { pubkey: DRIFT_STATE_PUBKEY, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([anchorDisc("initialize_user"), subBuf, nameBuf]),
  });

  const sigDriftInit = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(initStatsIx, initUserIx),
    [payer]
  );
  const driftUserAcc = await connection.getAccountInfo(driftUserPda);
  assert(driftUserAcc && driftUserAcc.data.length === 4376, `Expected 4376-byte Drift User, got ${driftUserAcc?.data.length}`);
  console.log(`[2/8] REAL drift.so::initialize_user confirmed (4,376 bytes): ${sigDriftInit}`);

  // 3. Create REAL pm_amm.so market + dynamic Gaussian pool
  const [registryPda] = PublicKey.findProgramAddressSync([Buffer.from("registry")], PM_AMM_PROGRAM_ID);
  if (!(await connection.getAccountInfo(registryPda))) {
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        new TransactionInstruction({
          programId: PM_AMM_PROGRAM_ID,
          keys: [
            { pubkey: payer.publicKey, isSigner: true, isWritable: true },
            { pubkey: registryPda, isSigner: false, isWritable: true },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: Buffer.concat([anchorDisc("initialize_registry"), u64LE(0)]),
        })
      ),
      [payer]
    );
  }
  const regAcc = await connection.getAccountInfo(registryPda);
  const nextMarketId = regAcc!.data.readBigUInt64LE(40) + 1n;

  const usdgMint = await createMint(connection, payer, payer.publicKey, null, 6);
  const payerUsdg = await createAssociatedTokenAccount(connection, payer, usdgMint, payer.publicKey);
  await mintTo(connection, payer, usdgMint, payerUsdg, payer, 10_000_000_000n);

  const [marketPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("market"), u64LE(nextMarketId)],
    PM_AMM_PROGRAM_ID
  );
  const [yesMint] = PublicKey.findProgramAddressSync([Buffer.from("yes_mint"), marketPda.toBuffer()], PM_AMM_PROGRAM_ID);
  const [noMint] = PublicKey.findProgramAddressSync([Buffer.from("no_mint"), marketPda.toBuffer()], PM_AMM_PROGRAM_ID);

  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: registryPda, isSigner: false, isWritable: true },
          { pubkey: marketPda, isSigner: false, isWritable: true },
          { pubkey: usdgMint, isSigner: false, isWritable: false },
          { pubkey: yesMint, isSigner: false, isWritable: true },
          { pubkey: noMint, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([
          anchorDisc("create_market"),
          i64LE(Math.floor(Date.now() / 1000) + 86_400),
          borshString("FOMC holds rates steady (Production E2E)"),
        ]),
      })
    ),
    [payer]
  );

  const [poolPda] = PublicKey.findProgramAddressSync([Buffer.from("pool"), marketPda.toBuffer()], PM_AMM_PROGRAM_ID);
  const [lpMint] = PublicKey.findProgramAddressSync([Buffer.from("lp_mint"), poolPda.toBuffer()], PM_AMM_PROGRAM_ID);
  const yesReserveKp = Keypair.generate();
  const noReserveKp = Keypair.generate();
  const collateralReserve = await createAccount(connection, payer, usdgMint, poolPda, Keypair.generate());
  const payerLp = getAssociatedTokenAddressSync(lpMint, payer.publicKey);

  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: marketPda, isSigner: false, isWritable: true },
          { pubkey: poolPda, isSigner: false, isWritable: true },
          { pubkey: lpMint, isSigner: false, isWritable: true },
          { pubkey: yesReserveKp.publicKey, isSigner: true, isWritable: true },
          { pubkey: noReserveKp.publicKey, isSigner: true, isWritable: true },
          { pubkey: collateralReserve, isSigner: false, isWritable: true },
          { pubkey: yesMint, isSigner: false, isWritable: true },
          { pubkey: noMint, isSigner: false, isWritable: true },
          { pubkey: usdgMint, isSigner: false, isWritable: false },
          { pubkey: payerUsdg, isSigner: false, isWritable: true },
          { pubkey: payerLp, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([
          anchorDisc("initialize_pool"),
          u64LE(2_500_000_000n),
          Buffer.from([1]),
          u16LE(100),
          u16LE(5000),
        ]),
      })
    ),
    [payer, yesReserveKp, noReserveKp]
  );
  console.log(`[3/8] REAL pm_amm.so pool initialized at ${poolPda.toBase58()}`);

  // 4. ATOMIC TX #1: REAL drift.so::update_user_delegate(0, delegatePda) + PRODUCTION policy_guardian::register_policy
  const marketIndex = 0;
  const trancheId = 0;
  const [delegatePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("delegate"), payer.publicKey.toBuffer(), subBuf],
    policyGuardian.programId
  );
  const [policyPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("policy"), payer.publicKey.toBuffer(), subBuf, u16LE(marketIndex), Buffer.from([trancheId])],
    policyGuardian.programId
  );

  const setDelegateIx = new TransactionInstruction({
    programId: DRIFT_PROGRAM_ID,
    keys: [
      { pubkey: driftUserPda, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
    ],
    data: Buffer.concat([anchorDisc("update_user_delegate"), subBuf, delegatePda.toBuffer()]),
  });

  const registerPolicyIx = await policyGuardian.methods
    .registerPolicy({
      driftSubAccountId: subAccountId,
      perpMarketIndex: marketIndex,
      trancheId,
      keeper: payer.publicKey,
      triggerDirection: { aboveOrEqual: {} },
      triggerProbBps: 7000,
      minPoolCollateral: new BN(500_000_000),
      minExecutableDepthUsdg: new BN(150_000_000),
      maxLiqRatioBps: 0,
      maxReduceBase: new BN(2_000_000_000),
      minFillBps: 5000,
      maxSlippageBps: 200,
      minExecPrice: new BN(0),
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
      owner: payer.publicKey,
      policy: policyPda,
      delegateAuthority: delegatePda,
      driftUser: driftUserPda,
      pmAmmPool: poolPda,
      systemProgram: SystemProgram.programId,
    })
    .instruction();

  const sigAtomicBind = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(setDelegateIx, registerPolicyIx),
    [payer]
  );

  // Verify REAL Drift User.delegate byte offset 40..72 equals our Delegate PDA!
  const postBindDriftUser = await connection.getAccountInfo(driftUserPda);
  const storedDelegate = new PublicKey(postBindDriftUser!.data.subarray(40, 72));
  assert(storedDelegate.equals(delegatePda), "Drift User.delegate offset 40..72 must equal Delegate PDA");
  console.log(`[4/8] ATOMIC drift::update_user_delegate + PRODUCTION policy_guardian::register_policy confirmed: ${sigAtomicBind}`);
  console.log(`      Verified REAL Drift User.delegate @ offset 40..72 == ${storedDelegate.toBase58()}`);

  // 5. Execute REAL pm_amm.so buy_outcome_tokens + swap pushing odds > 70%
  const payerYes = await createAssociatedTokenAccount(connection, payer, yesMint, payer.publicKey);
  const payerNo = await createAssociatedTokenAccount(connection, payer, noMint, payer.publicKey);
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: marketPda, isSigner: false, isWritable: false },
          { pubkey: poolPda, isSigner: false, isWritable: true },
          { pubkey: collateralReserve, isSigner: false, isWritable: true },
          { pubkey: yesMint, isSigner: false, isWritable: true },
          { pubkey: noMint, isSigner: false, isWritable: true },
          { pubkey: payerUsdg, isSigner: false, isWritable: true },
          { pubkey: payerYes, isSigner: false, isWritable: true },
          { pubkey: payerNo, isSigner: false, isWritable: true },
          { pubkey: usdgMint, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([anchorDisc("buy_outcome_tokens"), u64LE(2_500_000_000n)]),
      })
    ),
    [payer]
  );
  const noBal = (await getAccount(connection, payerNo)).amount;
  const sigSwap = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: marketPda, isSigner: false, isWritable: false },
          { pubkey: poolPda, isSigner: false, isWritable: true },
          { pubkey: yesReserveKp.publicKey, isSigner: false, isWritable: true },
          { pubkey: noReserveKp.publicKey, isSigner: false, isWritable: true },
          { pubkey: payerYes, isSigner: false, isWritable: true },
          { pubkey: payerNo, isSigner: false, isWritable: true },
          { pubkey: yesMint, isSigner: false, isWritable: true },
          { pubkey: noMint, isSigner: false, isWritable: true },
          { pubkey: collateralReserve, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([anchorDisc("swap"), u64LE(noBal), u64LE(0n), Buffer.from([0])]),
      })
    ),
    [payer]
  );
  console.log(`[5/8] REAL pm_amm.so swap pushed pool odds > 70%: ${sigSwap}`);

  // 6. PRODUCTION policy_guardian::arm_protection verifies REAL pm_amm.so owner + Gaussian depth on-chain!
  const sigArm = await policyGuardian.methods
    .armProtection()
    .accounts({
      keeper: payer.publicKey,
      policy: policyPda,
      pmAmmPool: poolPda,
      pmAmmYesReserve: yesReserveKp.publicKey,
      pmAmmNoReserve: noReserveKp.publicKey,
    })
    .rpc();
  const armed = await policyGuardian.account.protectionPolicy.fetch(policyPda);
  assert(Number(armed.armedSlot.toString()) > 0, "armed_slot must be stamped");
  console.log(`[6/8] PRODUCTION policy_guardian::arm_protection confirmed at slot ${armed.armedSlot.toString()}: ${sigArm}`);

  // 7. ATOMIC TX #2 (1-Click User Revoke): REAL drift.so::update_user_delegate(0, default) + PRODUCTION policy_guardian::revoke_policy
  const clearDelegateIx = new TransactionInstruction({
    programId: DRIFT_PROGRAM_ID,
    keys: [
      { pubkey: driftUserPda, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
    ],
    data: Buffer.concat([anchorDisc("update_user_delegate"), subBuf, PublicKey.default.toBuffer()]),
  });
  const revokePolicyIx = await policyGuardian.methods
    .revokePolicy()
    .accounts({
      owner: payer.publicKey,
      policy: policyPda,
    })
    .instruction();

  const sigAtomicRevoke = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(clearDelegateIx, revokePolicyIx),
    [payer]
  );
  console.log(`[7/8] ATOMIC 1-click revoke (drift::update_user_delegate(default) + revoke_policy) confirmed: ${sigAtomicRevoke}`);

  // 8. Verify post-revoke invariants: Drift delegate zeroed AND Policy PDA closed
  const postRevokeDrift = await connection.getAccountInfo(driftUserPda);
  const clearedDelegate = new PublicKey(postRevokeDrift!.data.subarray(40, 72));
  const closedPolicy = await connection.getAccountInfo(policyPda);
  assert(clearedDelegate.equals(PublicKey.default), "Drift delegate must be zeroed after atomic revoke");
  assert(closedPolicy === null, "Policy PDA must be closed and rent reclaimed");
  console.log("[8/8] ZERO-MOCK PRODUCTION BINARY E2E PASSED! Drift delegate zeroed + Policy PDA closed.");
}

main().catch((err) => {
  console.error("PRODUCTION E2E FAILED:", err);
  process.exit(1);
});
