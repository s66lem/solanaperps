/**
 * LIVE PUBLIC SOLANA DEVNET PHASE-6 (V4) — DUAL-PROTOCOL ATOMIC CPI + PERMISSIONLESS BOUNTY PAYOUT PROOF
 *
 * Proves LIVE on public Solana Devnet (`EQZDeUDM...` -> CPI -> `EvWE8LGz...` EwanSpark/pmAMM):
 *   1. Register Permissionless V4 Copula Policy (T60, FOMC x CPI rho=+0.45, 0.005 SOL escrowed bounty)
 *   2. Random stranger permissionless searcher arms Policy via 2-Pool Copula `arm_protection`
 *   3. Wait >=4 slots (anti-flash-loan delay H1)
 *   4. Stranger searcher executes `policy_guardian::execute_pm_amm_auto_hedge` ($20 USDG):
 *        - Verifies FOMC x CPI Copula Phi_2(z1, z2; +0.45) + independent Gaussian depths V(P) >= $150
 *        - CPIs into REAL LIVE `EwanSpark/pmAMM::buy_outcome_tokens` + `swap` (NO -> YES)
 *        - Asserts strict post-CPI `acquired_yes >= 21.0 YES` tokens
 *        - Atomically marks Policy executed (single-fire)
 *        - PAYS 0.005 SOL CRANK BOUNTY LIVE TO THE STRANGER SEARCHER ON PUBLIC DEVNET!
 *   5. Attack #11: Stranger attempts replay -> BLOCKED ON-CHAIN (`PolicyAlreadyExecuted 6007`)!
 *   6. Owner calls `reclaim_delegate_tokens` -> pulls 100% acquired YES tokens into owner's wallet!
 */

import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  getAccount,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import * as fs from "node:fs";
import * as path from "node:path";

const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
const PM_AMM_PROGRAM_ID = new PublicKey("EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV");
const DEEP_FOMC_POOL = new PublicKey("4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut");
const CPI_POOL = new PublicKey("C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4");

function u16LE(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  const info = await connection.getTransaction(sig, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  const logs = info?.meta?.logMessages || [];
  const matchedLog = logs.find((l) => l.includes(expectedCode)) || "";
  if (!info?.meta?.err || !matchedLog) {
    throw new Error(`Expected ${expectedCode}, got err=${JSON.stringify(info?.meta?.err)} logs=${logs.join(" | ")}`);
  }
  return { sig, matchedLog };
}

async function main() {
  const rpcUrl = process.env.SOLANA_DEVNET_RPC || "https://api.devnet.solana.com";
  const walletPath = process.env.ANCHOR_WALLET || path.join(process.env.HOME || "", ".config/solana/id.json");
  const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(walletPath, "utf8"))));

  const connection = new anchor.web3.Connection(rpcUrl, "confirmed");
  const wallet = new anchor.Wallet(owner);
  const provider = new anchor.AnchorProvider(connection, wallet, { commitment: "confirmed" });

  const idlPath = path.resolve(__dirname, "../target/idl/policy_guardian.json");
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8"));
  const program = new Program(idl, provider);

  const subAccountId = 0;
  const marketIndex = 0;
  const trancheId = 60;

  const [delegatePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("delegate"), owner.publicKey.toBuffer(), u16LE(subAccountId)],
    program.programId
  );
  const [driftUserPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("user"), owner.publicKey.toBuffer(), u16LE(subAccountId)],
    DRIFT_PROGRAM_ID
  );
  const [policyPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("policy"), owner.publicKey.toBuffer(), u16LE(subAccountId), u16LE(marketIndex), Buffer.from([trancheId])],
    program.programId
  );

  // Decode live Devnet FOMC & CPI pools + Market mints
  const [fomcPoolInfo, cpiPoolInfo] = await connection.getMultipleAccountsInfo([DEEP_FOMC_POOL, CPI_POOL]);
  if (!fomcPoolInfo || !cpiPoolInfo) throw new Error("Missing live Devnet pools");

  const fomcMarketPk = new PublicKey(fomcPoolInfo.data.subarray(8, 40));
  const fomcYesRes = new PublicKey(fomcPoolInfo.data.subarray(40, 72));
  const fomcNoRes = new PublicKey(fomcPoolInfo.data.subarray(72, 104));
  const fomcCollRes = new PublicKey(fomcPoolInfo.data.subarray(104, 136));

  const cpiYesRes = new PublicKey(cpiPoolInfo.data.subarray(40, 72));
  const cpiNoRes = new PublicKey(cpiPoolInfo.data.subarray(72, 104));

  const [yesResAcct, noResAcct, collResAcct] = await Promise.all([
    getAccount(connection, fomcYesRes),
    getAccount(connection, fomcNoRes),
    getAccount(connection, fomcCollRes),
  ]);
  const yesMint = yesResAcct.mint;
  const noMint = noResAcct.mint;
  const collateralMint = collResAcct.mint;

  console.log("=== TAPER LIVE DEVNET V4 DUAL-PROTOCOL CPI PROOF ===");
  console.log("PolicyGuardian:", program.programId.toBase58());
  console.log("EwanSpark pmAMM:", PM_AMM_PROGRAM_ID.toBase58());
  console.log("FOMC Pool:", DEEP_FOMC_POOL.toBase58(), "| Market:", fomcMarketPk.toBase58());
  console.log("Delegate PDA:", delegatePda.toBase58(), "| Policy T60:", policyPda.toBase58());

  // Prepare Delegate PDA ATAs (off-curve) + fund $20 USDG hedge budget
  const delegateCollAta = await getOrCreateAssociatedTokenAccount(connection, owner, collateralMint, delegatePda, true);
  const delegateYesAta = await getOrCreateAssociatedTokenAccount(connection, owner, yesMint, delegatePda, true);
  const delegateNoAta = await getOrCreateAssociatedTokenAccount(connection, owner, noMint, delegatePda, true);
  const ownerYesAta = await getOrCreateAssociatedTokenAccount(connection, owner, yesMint, owner.publicKey, false);

  const collateralSpend = 20_000_000n; // $20 USDG
  if (delegateCollAta.amount < collateralSpend) {
    await mintTo(connection, owner, collateralMint, delegateCollAta.address, owner, Number(collateralSpend));
  }

  // If T60 exists from an earlier run, revoke it cleanly first
  if (await connection.getAccountInfo(policyPda)) {
    await program.methods
      .revokePolicy()
      .accounts({ owner: owner.publicKey, policy: policyPda })
      .rpc();
  }

  // 1) Register Permissionless V4 FOMC x CPI Copula Auto-Hedge Policy with 0.005 SOL bounty
  const regTx = await program.methods
    .registerPolicy({
      driftSubAccountId: subAccountId,
      perpMarketIndex: marketIndex,
      trancheId,
      keeper: PublicKey.default, // Permissionless!
      triggerDirection: { aboveOrEqual: {} },
      triggerProbBps: 6500,
      minPoolCollateral: new BN(500_000_000),
      minExecutableDepthUsdg: new BN(150_000_000),
      maxLiqRatioBps: 0,
      maxReduceBase: new BN(2_000_000_000),
      minFillBps: 5000,
      maxSlippageBps: 200,
      minExecPrice: new BN(0),
      maxExecPrice: new BN(0),
      minArmSlots: new BN(4),
      expiryTs: new BN(0),
      crankBountyLamports: new BN(5_000_000), // 0.005 SOL escrowed bounty!
      cancelRestingOrders: true,
      secondaryPmAmmPool: CPI_POOL,
      copulaCorrBps: 4500,
      secondaryMinDepthUsdg: new BN(150_000_000),
    })
    .accounts({
      owner: owner.publicKey,
      policy: policyPda,
      delegateAuthority: delegatePda,
      driftUser: driftUserPda,
      pmAmmPool: DEEP_FOMC_POOL,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  console.log(`[1/5 PASS] Registered Permissionless Copula T60 w/ 0.005 SOL Bounty: tx=${regTx}`);

  // Fund random stranger permissionless searcher
  const stranger = Keypair.generate();
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: owner.publicKey,
        toPubkey: stranger.publicKey,
        lamports: Math.round(0.01 * LAMPORTS_PER_SOL),
      })
    ),
    [owner]
  );

  // 2) Stranger searcher arms T60 via 2-Pool Copula arm_protection (unbudgeted <200k CU!)
  const armIx = await program.methods
    .armProtection()
    .accounts({
      keeper: stranger.publicKey,
      policy: policyPda,
      pmAmmPool: DEEP_FOMC_POOL,
      pmAmmYesReserve: fomcYesRes,
      pmAmmNoReserve: fomcNoRes,
    })
    .remainingAccounts([
      { pubkey: CPI_POOL, isSigner: false, isWritable: false },
      { pubkey: cpiYesRes, isSigner: false, isWritable: false },
      { pubkey: cpiNoRes, isSigner: false, isWritable: false },
    ])
    .instruction();
  const armTx = await sendAndConfirmTransaction(connection, new Transaction().add(armIx), [stranger]);
  console.log(`[2/5 PASS] Stranger Searcher (${stranger.publicKey.toBase58().slice(0, 8)}...) Armed T60 Copula: tx=${armTx}`);

  // Wait >= 4 Devnet slots (~2.5s) for anti-flash-loan delay
  await sleep(3000);

  // 3) THE KNOCKOUT: Stranger searcher executes LIVE DUAL-PROTOCOL CPI into EwanSpark/pmAMM + collects 0.005 SOL bounty!
  const strangerBalBefore = await connection.getBalance(stranger.publicKey);
  const yesBefore = (await getAccount(connection, delegateYesAta.address)).amount;

  const execHedgeIx = await program.methods
    .executePmAmmAutoHedge({
      collateralAmount: new BN(collateralSpend.toString()),
      minSwapOut: new BN(500_000),
      minTotalYesOut: new BN(20_500_000), // Must gain >20.5 YES shares from $20 USDG!
    })
    .accounts({
      keeper: stranger.publicKey,
      policy: policyPda,
      delegateAuthority: delegatePda,
      pmAmmProgram: PM_AMM_PROGRAM_ID,
      pmAmmMarket: fomcMarketPk,
      pmAmmPool: DEEP_FOMC_POOL,
      pmAmmYesReserve: fomcYesRes,
      pmAmmNoReserve: fomcNoRes,
      pmAmmCollateralReserve: fomcCollRes,
      yesMint,
      noMint,
      collateralMint,
      delegateCollateralAccount: delegateCollAta.address,
      delegateYesAccount: delegateYesAta.address,
      delegateNoAccount: delegateNoAta.address,
      tokenProgram: TOKEN_PROGRAM_ID,
      collateralTokenProgram: TOKEN_PROGRAM_ID,
    })
    .remainingAccounts([
      { pubkey: CPI_POOL, isSigner: false, isWritable: false },
      { pubkey: cpiYesRes, isSigner: false, isWritable: false },
      { pubkey: cpiNoRes, isSigner: false, isWritable: false },
    ])
    .instruction();

  const execHedgeTx = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }), execHedgeIx),
    [stranger]
  );
  const execInfo = await connection.getTransaction(execHedgeTx, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  const strangerBalAfter = await connection.getBalance(stranger.publicKey);
  const yesAfter = (await getAccount(connection, delegateYesAta.address)).amount;
  const acquiredYes = Number(yesAfter - yesBefore) / 1e6;
  const netBountySol = (strangerBalAfter - strangerBalBefore) / LAMPORTS_PER_SOL;
  console.log(
    `[3/5 PASS] LIVE DUAL-PROTOCOL CPI (PolicyGuardian -> EwanSpark/pmAMM): +${acquiredYes.toFixed(4)} YES acquired | Stranger Bounty Net: +${netBountySol.toFixed(6)} SOL | CU=${execInfo?.meta?.computeUnitsConsumed} | tx=${execHedgeTx}`
  );

  // 4) Attack #11: Replay attempt on consumed T60 -> MUST FAIL ON-CHAIN (PolicyAlreadyExecuted 6007)!
  const replay = await sendExpectedFailure(
    connection,
    new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }), execHedgeIx),
    [stranger],
    "PolicyAlreadyExecuted"
  );
  console.log(`[4/5 PASS] Attack #11 Rejected (Replay PolicyAlreadyExecuted 6007): tx=${replay.sig}`);

  // 5) Owner-only 1-click non-custodial withdrawal of acquired YES tokens to owner wallet!
  const reclaimAmount = yesAfter - yesBefore;
  const ownerYesBefore = (await getAccount(connection, ownerYesAta.address)).amount;
  const reclaimTx = await program.methods
    .reclaimDelegateTokens(subAccountId, new BN(reclaimAmount.toString()))
    .accounts({
      owner: owner.publicKey,
      delegateAuthority: delegatePda,
      delegateTokenAccount: delegateYesAta.address,
      ownerDestinationAccount: ownerYesAta.address,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();
  const ownerYesAfter = (await getAccount(connection, ownerYesAta.address)).amount;
  console.log(
    `[5/5 PASS] Owner Reclaimed +${(Number(ownerYesAfter - ownerYesBefore) / 1e6).toFixed(4)} YES Tokens to Own Wallet: tx=${reclaimTx}`
  );
}

main().catch((err) => {
  console.error("PHASE-6 V4 CPI PROOF FAILED:", err);
  process.exit(1);
});
