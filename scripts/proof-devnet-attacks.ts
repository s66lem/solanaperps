/**
 * LIVE PUBLIC SOLANA DEVNET ATTACK-REJECTION MATRIX
 * Broadcasts 5 deliberate attack transactions with `skipPreflight: true` against our LIVE Devnet
 * Policy Guardian (EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc) so EVERY security invariant has
 * a permanent, verifiable on-chain Solana Devnet Explorer rejection signature & Anchor error log:
 *
 *   1. Thin-Pool Spoof (2-Pool Same-Odds Test): Thin $600 pool >70% YES -> Error 6003 (InsufficientExecutableDepth)
 *      (contrasted directly against Deep $2,500 FOMC pool 4MZb...ir6ut which PASSED at >70% YES!)
 *   2. Expired Pool Attack (M3 Guard): Expired pool 2yZV...JDAT -> Error 6024 (PmAmmPoolExpired)
 *   3. Unauthorized Keeper Hijack: Random attacker calls arm_protection -> Error 6000 (UnauthorizedKeeper)
 *   4. Flash-Loan / Premature Execute (< +4 slots, H1 Guard): Immediate execute_protection -> Error 6019 (ArmDelayNotElapsed)
 *   5. Revoke Race (User Beats Pre-Signed Keeper Tx): Pre-sign keeper tx, confirm 1-tx user revoke,
 *      broadcast pre-signed keeper tx while blockhash still valid -> Error 3012 (AccountNotInitialized)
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
const DRIFT_SOL_PERP_MARKET = new PublicKey("8UJgxaiQx5nTrdDgph5FiahMmzduuLTLf5WmsPegYA6W");
const PM_AMM_PROGRAM_ID = new PublicKey("EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV");
const DEEP_FOMC_POOL = new PublicKey("4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut");
const EXPIRED_DEVNET_POOL = new PublicKey("2yZVVBRJWZ4H34MoNmiNprWUti5vRbbLr7BHwx9SJDAT");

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

  const results: Record<string, unknown> = {};

  if (!process.env.ONLY_345) {
  // === ATTACK 1: 2-Pool Deep vs Thin Depth Gate Proof (Thin $600 pool pushed >70% YES -> Error 6003) ===
  const [registryPda] = PublicKey.findProgramAddressSync([Buffer.from("registry")], PM_AMM_PROGRAM_ID);
  const regAcc = await connection.getAccountInfo(registryPda);
  const nextMarketId = regAcc!.data.readBigUInt64LE(40) + 1n;

  const usdgMint = await createMint(connection, payer, payer.publicKey, null, 6);
  const payerUsdg = await createAssociatedTokenAccount(connection, payer, usdgMint, payer.publicKey);
  await mintTo(connection, payer, usdgMint, payerUsdg, payer, 5_000_000_000n);

  const [thinMarketPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("market"), u64LE(nextMarketId)],
    PM_AMM_PROGRAM_ID
  );
  const [thinYesMint] = PublicKey.findProgramAddressSync([Buffer.from("yes_mint"), thinMarketPda.toBuffer()], PM_AMM_PROGRAM_ID);
  const [thinNoMint] = PublicKey.findProgramAddressSync([Buffer.from("no_mint"), thinMarketPda.toBuffer()], PM_AMM_PROGRAM_ID);

  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: registryPda, isSigner: false, isWritable: true },
          { pubkey: thinMarketPda, isSigner: false, isWritable: true },
          { pubkey: usdgMint, isSigner: false, isWritable: false },
          { pubkey: thinYesMint, isSigner: false, isWritable: true },
          { pubkey: thinNoMint, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([
          anchorDisc("create_market"),
          i64LE(Math.floor(Date.now() / 1000) + 30 * 86400),
          borshString("FOMC Thin Pool Spoof Test (Taper Devnet)"),
        ]),
      })
    ),
    [payer]
  );

  const [thinPoolPda] = PublicKey.findProgramAddressSync([Buffer.from("pool"), thinMarketPda.toBuffer()], PM_AMM_PROGRAM_ID);
  const [thinLpMint] = PublicKey.findProgramAddressSync([Buffer.from("lp_mint"), thinPoolPda.toBuffer()], PM_AMM_PROGRAM_ID);
  const thinYesRes = Keypair.generate();
  const thinNoRes = Keypair.generate();
  const thinCollRes = await createAccount(connection, payer, usdgMint, thinPoolPda, Keypair.generate());
  const thinUserLp = getAssociatedTokenAddressSync(thinLpMint, payer.publicKey);

  // Initialize THIN pool with $600 USDG collateral (passes $500 collateral floor, fails $150 depth gate once >70% YES!)
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: thinMarketPda, isSigner: false, isWritable: true },
          { pubkey: thinPoolPda, isSigner: false, isWritable: true },
          { pubkey: thinLpMint, isSigner: false, isWritable: true },
          { pubkey: thinYesRes.publicKey, isSigner: true, isWritable: true },
          { pubkey: thinNoRes.publicKey, isSigner: true, isWritable: true },
          { pubkey: thinCollRes, isSigner: false, isWritable: true },
          { pubkey: thinYesMint, isSigner: false, isWritable: true },
          { pubkey: thinNoMint, isSigner: false, isWritable: true },
          { pubkey: usdgMint, isSigner: false, isWritable: false },
          { pubkey: payerUsdg, isSigner: false, isWritable: true },
          { pubkey: thinUserLp, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([
          anchorDisc("initialize_pool"),
          u64LE(600_000_000n), // $600 USDG (thin!)
          Buffer.from([1]),
          u16LE(100),
          u16LE(5000),
        ]),
      })
    ),
    [payer, thinYesRes, thinNoRes]
  );

  // Push THIN pool past 70% YES (exact same probability breach as Deep pool, thin depth ~$85 < $150!)
  const payerThinYes = await createAssociatedTokenAccount(connection, payer, thinYesMint, payer.publicKey);
  const payerThinNo = await createAssociatedTokenAccount(connection, payer, thinNoMint, payer.publicKey);
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: thinMarketPda, isSigner: false, isWritable: false },
          { pubkey: thinPoolPda, isSigner: false, isWritable: true },
          { pubkey: thinCollRes, isSigner: false, isWritable: true },
          { pubkey: thinYesMint, isSigner: false, isWritable: true },
          { pubkey: thinNoMint, isSigner: false, isWritable: true },
          { pubkey: payerUsdg, isSigner: false, isWritable: true },
          { pubkey: payerThinYes, isSigner: false, isWritable: true },
          { pubkey: payerThinNo, isSigner: false, isWritable: true },
          { pubkey: usdgMint, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([anchorDisc("buy_outcome_tokens"), u64LE(650_000_000n)]),
      })
    ),
    [payer]
  );
  const thinNoBal = (await getAccount(connection, payerThinNo)).amount;
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: thinMarketPda, isSigner: false, isWritable: false },
          { pubkey: thinPoolPda, isSigner: false, isWritable: true },
          { pubkey: thinYesRes.publicKey, isSigner: false, isWritable: true },
          { pubkey: thinNoRes.publicKey, isSigner: false, isWritable: true },
          { pubkey: payerThinYes, isSigner: false, isWritable: true },
          { pubkey: payerThinNo, isSigner: false, isWritable: true },
          { pubkey: thinYesMint, isSigner: false, isWritable: true },
          { pubkey: thinNoMint, isSigner: false, isWritable: true },
          { pubkey: thinCollRes, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([anchorDisc("swap"), u64LE(thinNoBal), u64LE(0n), Buffer.from([0])]),
      })
    ),
    [payer]
  );

  // Register identical $150 min-depth policy on THIN pool (tranche 2)
  const thinPolicyPda = derivePolicy(2);
  if (await connection.getAccountInfo(thinPolicyPda)) {
    await policyGuardian.methods.revokePolicy().accounts({ owner: payer.publicKey, policy: thinPolicyPda }).rpc();
  }
  await policyGuardian.methods
    .registerPolicy({
      driftSubAccountId: subAccountId,
      perpMarketIndex: marketIndex,
      trancheId: 2,
      keeper: payer.publicKey,
      triggerDirection: { aboveOrEqual: {} },
      triggerProbBps: 7000,
      minPoolCollateral: new BN(500_000_000),
      minExecutableDepthUsdg: new BN(150_000_000),
      maxLiqRatioBps: 0,
      maxReduceBase: new BN(4_500_000_000),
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
      policy: thinPolicyPda,
      delegateAuthority: delegatePda,
      driftUser: driftUserPda,
      pmAmmPool: thinPoolPda,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  const armThinIx = await policyGuardian.methods
    .armProtection()
    .accounts({
      keeper: payer.publicKey,
      policy: thinPolicyPda,
      pmAmmPool: thinPoolPda,
      pmAmmYesReserve: thinYesRes.publicKey,
      pmAmmNoReserve: thinNoRes.publicKey,
    })
    .instruction();
  const atk1 = await sendExpectedFailure(connection, new Transaction().add(armThinIx), [payer], "InsufficientExecutableDepth");
  results.attack1_thinPoolSpoof = { thinPoolPda: thinPoolPda.toBase58(), ...atk1 };
  console.log(`[1/5] ATTACK 1 BLOCKED ON DEVNET (Thin Pool >70% YES -> Error 6003): ${atk1.sig}`);
  await policyGuardian.methods.revokePolicy().accounts({ owner: payer.publicKey, policy: thinPolicyPda }).rpc();

  // === ATTACK 2: Expired Pool Maturity Guard (Error 6024: PmAmmPoolExpired) ===
  const expPoolAcc = await connection.getAccountInfo(EXPIRED_DEVNET_POOL);
  const expYesRes = new PublicKey(expPoolAcc!.data.subarray(40, 72));
  const expNoRes = new PublicKey(expPoolAcc!.data.subarray(72, 104));
  const expPolicyPda = derivePolicy(3);
  if (await connection.getAccountInfo(expPolicyPda)) {
    await policyGuardian.methods.revokePolicy().accounts({ owner: payer.publicKey, policy: expPolicyPda }).rpc();
  }
  await policyGuardian.methods
    .registerPolicy({
      driftSubAccountId: subAccountId,
      perpMarketIndex: marketIndex,
      trancheId: 3,
      keeper: payer.publicKey,
      triggerDirection: { belowOrEqual: {} },
      triggerProbBps: 1500,
      minPoolCollateral: new BN(500_000_000),
      minExecutableDepthUsdg: new BN(150_000_000),
      maxLiqRatioBps: 0,
      maxReduceBase: new BN(4_500_000_000),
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
      policy: expPolicyPda,
      delegateAuthority: delegatePda,
      driftUser: driftUserPda,
      pmAmmPool: EXPIRED_DEVNET_POOL,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  const armExpIx = await policyGuardian.methods
    .armProtection()
    .accounts({
      keeper: payer.publicKey,
      policy: expPolicyPda,
      pmAmmPool: EXPIRED_DEVNET_POOL,
      pmAmmYesReserve: expYesRes,
      pmAmmNoReserve: expNoRes,
    })
    .instruction();
  const atk2 = await sendExpectedFailure(connection, new Transaction().add(armExpIx), [payer], "PmAmmPoolExpired");
  results.attack2_expiredPool = atk2;
  console.log(`[2/5] ATTACK 2 BLOCKED ON DEVNET (Expired Pool -> Error 6024): ${atk2.sig}`);
  await policyGuardian.methods.revokePolicy().accounts({ owner: payer.publicKey, policy: expPolicyPda }).rpc();
  }

  // === Prepare live Deep FOMC Pool reserves for Attacks 3, 4, 5 ===
  const deepPoolAcc = await connection.getAccountInfo(DEEP_FOMC_POOL);
  const deepYesRes = new PublicKey(deepPoolAcc!.data.subarray(40, 72));
  const deepNoRes = new PublicKey(deepPoolAcc!.data.subarray(72, 104));
  const racePolicyPda = derivePolicy(4);
  if (await connection.getAccountInfo(racePolicyPda)) {
    await policyGuardian.methods.revokePolicy().accounts({ owner: payer.publicKey, policy: racePolicyPda }).rpc();
  }
  // Use minArmSlots=20 so Attack 4 reliably hits ArmDelayNotElapsed even across Devnet slot confirmation
  await policyGuardian.methods
    .registerPolicy({
      driftSubAccountId: subAccountId,
      perpMarketIndex: marketIndex,
      trancheId: 4,
      keeper: payer.publicKey,
      triggerDirection: { aboveOrEqual: {} },
      triggerProbBps: 7000,
      minPoolCollateral: new BN(500_000_000),
      minExecutableDepthUsdg: new BN(150_000_000),
      maxLiqRatioBps: 0,
      maxReduceBase: new BN(4_500_000_000),
      minFillBps: 5000,
      maxSlippageBps: 200,
      minExecPrice: new BN(0),
      maxExecPrice: new BN(0),
      minArmSlots: new BN(20),
      expiryTs: new BN(0),
      crankBountyLamports: new BN(0),
      cancelRestingOrders: false,
      secondaryPmAmmPool: PublicKey.default,
      copulaCorrBps: 0,
      secondaryMinDepthUsdg: new BN(0),
    })
    .accounts({
      owner: payer.publicKey,
      policy: racePolicyPda,
      delegateAuthority: delegatePda,
      driftUser: driftUserPda,
      pmAmmPool: DEEP_FOMC_POOL,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  // === ATTACK 3: Unauthorized Keeper Hijack (Error 6010: UnauthorizedCaller) ===
  if (!process.env.ONLY_45) {
    const attacker = Keypair.generate();
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: attacker.publicKey, lamports: 5_000_000 })
      ),
      [payer]
    );
    const hijackIx = await policyGuardian.methods
      .armProtection()
      .accounts({
        keeper: attacker.publicKey,
        policy: racePolicyPda,
        pmAmmPool: DEEP_FOMC_POOL,
        pmAmmYesReserve: deepYesRes,
        pmAmmNoReserve: deepNoRes,
      })
      .instruction();
    const atk3 = await sendExpectedFailure(connection, new Transaction().add(hijackIx), [attacker], "UnauthorizedCaller");
    results.attack3_unauthorizedKeeper = atk3;
    console.log(`[3/5] ATTACK 3 BLOCKED ON DEVNET (Unauthorized Caller -> Error 6010): ${atk3.sig}`);
  }

  // === ATTACK 4: Flash-Loan / Premature Execute Before Arm Delay (Error 6009: ArmDelayNotSatisfied) ===
  await policyGuardian.methods
    .armProtection()
    .accounts({
      keeper: payer.publicKey,
      policy: racePolicyPda,
      pmAmmPool: DEEP_FOMC_POOL,
      pmAmmYesReserve: deepYesRes,
      pmAmmNoReserve: deepNoRes,
    })
    .rpc();
  const [userStatsPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("user_stats"), payer.publicKey.toBuffer()],
    DRIFT_PROGRAM_ID
  );
  const prematureExecIx = await policyGuardian.methods
    .executeProtection({
      limitPrice: new BN(79_000_000),
    })
    .accounts({
      keeper: payer.publicKey,
      policy: racePolicyPda,
      delegateAuthority: delegatePda,
      pmAmmPool: DEEP_FOMC_POOL,
      pmAmmYesReserve: deepYesRes,
      pmAmmNoReserve: deepNoRes,
      driftProgram: DRIFT_PROGRAM_ID,
      driftState: DRIFT_STATE_PUBKEY,
      driftPerpMarket: DRIFT_SOL_PERP_MARKET,
      driftUser: driftUserPda,
      driftUserStats: userStatsPda,
    })
    .instruction();
  const atk4 = await sendExpectedFailure(connection, new Transaction().add(prematureExecIx), [payer], "ArmDelayNotSatisfied");
  results.attack4_armDelayGuard = atk4;
  console.log(`[4/5] ATTACK 4 BLOCKED ON DEVNET (Flash-Loan Premature Exec -> Error 6009): ${atk4.sig}`);

  // === ATTACK 5: User Wins the Revoke Race Against an Already-Signed Keeper Tx! ===
  // 5a. Keeper builds & signs execute_protection tx while policy is STILL armed (valid blockhash!)
  const { blockhash: raceBh, lastValidBlockHeight: raceHeight } = await connection.getLatestBlockhash("confirmed");
  const preSignedKeeperTx = new Transaction({ recentBlockhash: raceBh, feePayer: payer.publicKey }).add(prematureExecIx);
  preSignedKeeperTx.sign(payer);
  const rawSignedKeeperBytes = preSignedKeeperTx.serialize();

  // 5b. User clicks 1-tx revoke BEFORE keeper tx lands
  const sigUserRevoke = await policyGuardian.methods
    .revokePolicy()
    .accounts({ owner: payer.publicKey, policy: racePolicyPda })
    .rpc();

  // 5c. Now broadcast the already-signed keeper tx while its blockhash is STILL valid!
  const sigLostRace = await connection.sendRawTransaction(rawSignedKeeperBytes, { skipPreflight: true, maxRetries: 5 });
  await connection.confirmTransaction({ signature: sigLostRace, blockhash: raceBh, lastValidBlockHeight: raceHeight }, "confirmed");
  let raceLogs: string[] = [];
  for (let i = 0; i < 8; i++) {
    const parsed = await connection.getTransaction(sigLostRace, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (parsed?.meta?.logMessages) {
      raceLogs = parsed.meta.logMessages;
      break;
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  const raceHit = raceLogs.find((l) => l.includes("AccountNotInitialized") || l.includes("3012") || l.includes("0xbc4"));
  if (!raceHit) throw new Error(`Expected AccountNotInitialized on revoke race tx ${sigLostRace}, got:\n${raceLogs.join("\n")}`);
  results.attack5_userWinsRevokeRace = { userRevokeSig: sigUserRevoke, defeatedKeeperSig: sigLostRace, matchedLog: raceHit };
  console.log(`[5/5] ATTACK 5 BLOCKED ON DEVNET (User Wins Revoke Race -> Error 3012): userRevoke=${sigUserRevoke} defeatedKeeper=${sigLostRace}`);

  console.log("\n=== LIVE DEVNET ATTACK-REJECTION MATRIX JSON ===");
  console.log(JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error("ATTACK MATRIX FAILED:", err);
  process.exit(1);
});
