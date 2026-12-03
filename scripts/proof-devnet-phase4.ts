/**
 * LIVE PUBLIC SOLANA DEVNET PHASE-4 PROOFS:
 *   1) Genuine 2-Distinct-Market Gaussian Copula (FOMC pool 4MZb...ir6ut AND brand-new CPI pool)
 *      - Creates unexpired Market ("US CPI YoY >= 3.1% (Dec)") + $2,500 Dynamic Gaussian pm-AMM pool
 *      - Registers Permissionless V2 Copula Policy (tranche 50, rho=+0.45, bounty=0.005 SOL, lockout=true)
 *      - Proves fail-closed TriggerThresholdNotMet (6030) while CPI is still at 50% YES
 *   2) Live Autonomous Devnet Keeper Watch-and-Arm Latency Proof:
 *      - Subscribes via WebSocket (`onAccountChange`) to the live CPI pool reserve
 *      - Broadcasts real `pm_amm::buy_outcome_tokens` + `swap` pushing CPI >80% YES
 *      - Autonomous stranger searcher detects WS reserve change -> HTTP re-verifies BOTH pools ->
 *        submits `arm_protection` (2-pool Copula) -> confirms on Devnet with measured latency!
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
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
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
const PM_AMM_PROGRAM_ID = new PublicKey("EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV");
const DEEP_FOMC_POOL = new PublicKey("4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut");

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
  const [copulaFomcCpiPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("policy"), payer.publicKey.toBuffer(), subBuf, u16LE(marketIndex), Buffer.from([50])],
    policyGuardian.programId
  );

  // 1. Create a brand-new 2nd distinct unexpired PREDICT pm-AMM market: "US CPI YoY >= 3.1% (Dec)"
  const [registryPda] = PublicKey.findProgramAddressSync([Buffer.from("registry")], PM_AMM_PROGRAM_ID);
  const regAcc = await connection.getAccountInfo(registryPda);
  const nextMarketId = regAcc!.data.readBigUInt64LE(40) + 1n;

  const usdgMint = await createMint(connection, payer, payer.publicKey, null, 6);
  const payerUsdg = await createAssociatedTokenAccount(connection, payer, usdgMint, payer.publicKey);
  await mintTo(connection, payer, usdgMint, payerUsdg, payer, 10_000_000_000n); // $10,000 test USDG

  const [cpiMarketPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("market"), u64LE(nextMarketId)],
    PM_AMM_PROGRAM_ID
  );
  const [cpiYesMint] = PublicKey.findProgramAddressSync([Buffer.from("yes_mint"), cpiMarketPda.toBuffer()], PM_AMM_PROGRAM_ID);
  const [cpiNoMint] = PublicKey.findProgramAddressSync([Buffer.from("no_mint"), cpiMarketPda.toBuffer()], PM_AMM_PROGRAM_ID);

  const createCpiMktSig = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: registryPda, isSigner: false, isWritable: true },
          { pubkey: cpiMarketPda, isSigner: false, isWritable: true },
          { pubkey: usdgMint, isSigner: false, isWritable: false },
          { pubkey: cpiYesMint, isSigner: false, isWritable: true },
          { pubkey: cpiNoMint, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([
          anchorDisc("create_market"),
          i64LE(Math.floor(Date.now() / 1000) + 30 * 86400),
          borshString("US CPI YoY >= 3.1% (Dec) — Taper Copula Leg 2"),
        ]),
      })
    ),
    [payer]
  );

  const [cpiPoolPda] = PublicKey.findProgramAddressSync([Buffer.from("pool"), cpiMarketPda.toBuffer()], PM_AMM_PROGRAM_ID);
  const [cpiLpMint] = PublicKey.findProgramAddressSync([Buffer.from("lp_mint"), cpiPoolPda.toBuffer()], PM_AMM_PROGRAM_ID);
  const cpiYesRes = Keypair.generate();
  const cpiNoRes = Keypair.generate();
  const cpiCollRes = await createAccount(connection, payer, usdgMint, cpiPoolPda, Keypair.generate());
  const cpiUserLp = getAssociatedTokenAddressSync(cpiLpMint, payer.publicKey);

  const initCpiPoolSig = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: cpiMarketPda, isSigner: false, isWritable: true },
          { pubkey: cpiPoolPda, isSigner: false, isWritable: true },
          { pubkey: cpiLpMint, isSigner: false, isWritable: true },
          { pubkey: cpiYesRes.publicKey, isSigner: true, isWritable: true },
          { pubkey: cpiNoRes.publicKey, isSigner: true, isWritable: true },
          { pubkey: cpiCollRes, isSigner: false, isWritable: true },
          { pubkey: cpiYesMint, isSigner: false, isWritable: true },
          { pubkey: cpiNoMint, isSigner: false, isWritable: true },
          { pubkey: usdgMint, isSigner: false, isWritable: false },
          { pubkey: payerUsdg, isSigner: false, isWritable: true },
          { pubkey: cpiUserLp, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([
          anchorDisc("initialize_pool"),
          u64LE(2_500_000_000n), // $2,500 USDG deep dynamic Gaussian pool (starts at 50% YES)
          Buffer.from([1]),
          u16LE(100),
          u16LE(5000),
        ]),
      })
    ),
    [payer, cpiYesRes, cpiNoRes]
  );
  console.log("[CPI POOL CREATED]", cpiPoolPda.toBase58(), "mktTx:", createCpiMktSig, "poolTx:", initCpiPoolSig);

  // 2. Register Genuine 2-Distinct-Market Copula Policy (FOMC 4MZb... AND CPI cpiPoolPda, rho=+0.45)
  const fomcInfo = await connection.getAccountInfo(DEEP_FOMC_POOL);
  const fomcYes = new PublicKey(fomcInfo!.data.subarray(40, 72));
  const fomcNo = new PublicKey(fomcInfo!.data.subarray(72, 104));

  const regDualCopulaSig = await policyGuardian.methods
    .registerPolicy({
      driftSubAccountId: subAccountId,
      perpMarketIndex: marketIndex,
      trancheId: 50,
      keeper: PublicKey.default, // Permissionless crank!
      triggerDirection: { aboveOrEqual: {} },
      triggerProbBps: 6500, // Joint FOMC AND CPI Phi_2(z1, z2; +0.45) >= 65%
      minPoolCollateral: new BN(500_000_000),
      minExecutableDepthUsdg: new BN(150_000_000),
      maxLiqRatioBps: 0,
      maxReduceBase: new BN(3_000_000_000),
      minFillBps: 5000,
      maxSlippageBps: 200,
      minExecPrice: new BN(0),
      maxExecPrice: new BN(0),
      minArmSlots: new BN(4),
      expiryTs: new BN(0),
      crankBountyLamports: new BN(5_000_000), // 0.005 SOL bounty
      cancelRestingOrders: true,
      secondaryPmAmmPool: cpiPoolPda, // DISTINCT 2nd market!
      copulaCorrBps: 4500, // rho = +0.45
      secondaryMinDepthUsdg: new BN(150_000_000),
    })
    .accounts({
      owner: payer.publicKey,
      policy: copulaFomcCpiPda,
      delegateAuthority: delegatePda,
      driftUser: driftUserPda,
      pmAmmPool: DEEP_FOMC_POOL,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  console.log("[DUAL FOMCxCPI COPULA REGISTERED]", regDualCopulaSig, "pda:", copulaFomcCpiPda.toBase58());

  // Fund autonomous stranger keeper keypair
  const autonomousSearcher = Keypair.generate();
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: autonomousSearcher.publicKey,
        lamports: Math.round(0.003 * LAMPORTS_PER_SOL),
      })
    ),
    [payer]
  );

  // 3. Prove fail-closed TriggerThresholdNotMet while CPI is still 50% YES (joint Phi_2 ~= 47.7% < 65%)
  const buildArmDualIx = async () =>
    policyGuardian.methods
      .armProtection()
      .accounts({
        keeper: autonomousSearcher.publicKey,
        policy: copulaFomcCpiPda,
        pmAmmPool: DEEP_FOMC_POOL,
        pmAmmYesReserve: fomcYes,
        pmAmmNoReserve: fomcNo,
      })
      .remainingAccounts([
        { pubkey: cpiPoolPda, isSigner: false, isWritable: false },
        { pubkey: cpiYesRes.publicKey, isSigner: false, isWritable: false },
        { pubkey: cpiNoRes.publicKey, isSigner: false, isWritable: false },
      ])
      .instruction();

  const attack9 = await sendExpectedFailure(
    connection,
    new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
      await buildArmDualIx()
    ),
    [autonomousSearcher],
    "TriggerThresholdNotMet"
  );
  console.log("[ATTACK 9 BLOCKED] Dual FOMCxCPI Copula below 65% while CPI=50%:", attack9.sig);

  // 4. LIVE AUTONOMOUS KEEPER WS-WATCH -> REAL CPI SWAP -> AUTO-ARM ON DEVNET
  const payerCpiYes = await createAssociatedTokenAccount(connection, payer, cpiYesMint, payer.publicKey);
  const payerCpiNo = await createAssociatedTokenAccount(connection, payer, cpiNoMint, payer.publicKey);
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: cpiMarketPda, isSigner: false, isWritable: false },
          { pubkey: cpiPoolPda, isSigner: false, isWritable: true },
          { pubkey: cpiCollRes, isSigner: false, isWritable: true },
          { pubkey: cpiYesMint, isSigner: false, isWritable: true },
          { pubkey: cpiNoMint, isSigner: false, isWritable: true },
          { pubkey: payerUsdg, isSigner: false, isWritable: true },
          { pubkey: payerCpiYes, isSigner: false, isWritable: true },
          { pubkey: payerCpiNo, isSigner: false, isWritable: true },
          { pubkey: usdgMint, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([anchorDisc("buy_outcome_tokens"), u64LE(2_200_000_000n)]),
      })
    ),
    [payer]
  );
  const cpiNoBal = (await getAccount(connection, payerCpiNo)).amount;

  // Start live autonomous WS listener on cpiYesRes BEFORE broadcasting the swap!
  let swapSentAtMs = 0;
  let detectedAtMs = 0;
  let reverifiedAtMs = 0;
  let autoArmSig = "";
  let armConfirmedAtMs = 0;

  let resolveAutoArm!: () => void;
  const autoArmDone = new Promise<void>((res) => (resolveAutoArm = res));
  let triggered = false;

  const subId = connection.onAccountChange(
    cpiYesRes.publicKey,
    async () => {
      if (triggered) return;
      triggered = true;
      detectedAtMs = Date.now();
      // Mandatory pre-submit HTTP state re-fetch of both reserves
      const [fy, fn, cy, cn] = await connection.getMultipleAccountsInfo([
        fomcYes,
        fomcNo,
        cpiYesRes.publicKey,
        cpiNoRes.publicKey,
      ]);
      reverifiedAtMs = Date.now();
      if (!fy || !fn || !cy || !cn) return;
      // Autonomous permissionless searcher submits 2-pool Copula arm_protection!
      const ix = await buildArmDualIx();
      autoArmSig = await sendAndConfirmTransaction(
        connection,
        new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }), ix),
        [autonomousSearcher]
      );
      armConfirmedAtMs = Date.now();
      resolveAutoArm();
    },
    "confirmed"
  );

  // Execute real on-chain CPI swap pushing CPI YES 50% -> ~85% (joint FOMCxCPI Phi_2 > 75% >= 65%)!
  swapSentAtMs = Date.now();
  const cpiSwapSig = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      new TransactionInstruction({
        programId: PM_AMM_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: cpiMarketPda, isSigner: false, isWritable: false },
          { pubkey: cpiPoolPda, isSigner: false, isWritable: true },
          { pubkey: cpiYesRes.publicKey, isSigner: false, isWritable: true },
          { pubkey: cpiNoRes.publicKey, isSigner: false, isWritable: true },
          { pubkey: payerCpiYes, isSigner: false, isWritable: true },
          { pubkey: payerCpiNo, isSigner: false, isWritable: true },
          { pubkey: cpiYesMint, isSigner: false, isWritable: true },
          { pubkey: cpiNoMint, isSigner: false, isWritable: true },
          { pubkey: cpiCollRes, isSigner: false, isWritable: false },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([anchorDisc("swap"), u64LE(cpiNoBal), u64LE(0n), Buffer.from([0])]),
      })
    ),
    [payer]
  );

  await Promise.race([
    autoArmDone,
    new Promise((_, rej) => setTimeout(() => rej(new Error("WS auto-arm timeout")), 30_000)),
  ]);
  await connection.removeAccountChangeListener(subId);

  console.log(
    JSON.stringify(
      {
        cpiMarketPda: cpiMarketPda.toBase58(),
        cpiPoolPda: cpiPoolPda.toBase58(),
        createCpiMktSig,
        initCpiPoolSig,
        copulaFomcCpiPda: copulaFomcCpiPda.toBase58(),
        regDualCopulaSig,
        attack9_dualCopulaBelowThreshold: { sig: attack9.sig, log: attack9.matchedLog },
        cpiSwapSig,
        autonomousSearcher: autonomousSearcher.publicKey.toBase58(),
        autonomousAutoArmSig: autoArmSig,
        latency: {
          wsDetectToReverifyMs: Math.max(0, reverifiedAtMs - detectedAtMs),
          wsDetectToArmConfirmedMs: Math.max(0, armConfirmedAtMs - detectedAtMs),
          totalSwapToArmConfirmedMs: Math.max(0, armConfirmedAtMs - swapSentAtMs),
        },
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
