/**
 * Registers standing live Devnet V4 simulation policy T61 (`min_arm_slots = 0`, 0.005 SOL bounty,
 * FOMC x CPI Copula) AND tops up Delegate PDA's USDG ATA to $25 USDG so ANY judge (zero wallet!)
 * can click "V4 Live pm-AMM CPI (PASS)" in the Zero-Wallet Devnet BPF Console at any time and
 * watch real Solana Devnet execute `PolicyGuardian -> EwanSpark/pmAMM::BuyOutcomeTokens + Swap + Bounty`.
 */
import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  TOKEN_PROGRAM_ID,
  getAccount,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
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

async function main() {
  const rpcUrl = process.env.SOLANA_DEVNET_RPC || "https://api.devnet.solana.com";
  const walletPath = process.env.ANCHOR_WALLET || path.join(process.env.HOME || "", ".config/solana/id.json");
  const owner = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(walletPath, "utf8"))));

  const connection = new anchor.web3.Connection(rpcUrl, "confirmed");
  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(owner), { commitment: "confirmed" });
  const idl = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../target/idl/policy_guardian.json"), "utf8"));
  const program = new Program(idl, provider);

  const subAccountId = 0;
  const marketIndex = 0;
  const trancheId = 61;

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

  const [fomcPoolInfo, cpiPoolInfo] = await connection.getMultipleAccountsInfo([DEEP_FOMC_POOL, CPI_POOL]);
  if (!fomcPoolInfo || !cpiPoolInfo) throw new Error("Missing Devnet pools");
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

  const delegateCollAta = await getOrCreateAssociatedTokenAccount(connection, owner, collateralMint, delegatePda, true);
  const delegateYesAta = await getOrCreateAssociatedTokenAccount(connection, owner, yesMint, delegatePda, true);
  const delegateNoAta = await getOrCreateAssociatedTokenAccount(connection, owner, noMint, delegatePda, true);

  // Ensure Delegate PDA ATA has >= $25 USDG for live zero-wallet CPI simulations forever
  if (delegateCollAta.amount < 25_000_000n) {
    const topup = Number(25_000_000n - delegateCollAta.amount);
    const mintSig = await mintTo(connection, owner, collateralMint, delegateCollAta.address, owner, topup);
    console.log(`[1/3] Funded Delegate PDA USDG ATA (${delegateCollAta.address.toBase58()}) to $25 USDG: tx=${mintSig}`);
  } else {
    console.log(`[1/3] Delegate PDA USDG ATA already funded: $${Number(delegateCollAta.amount) / 1e6}`);
  }

  if (await connection.getAccountInfo(policyPda)) {
    await program.methods.revokePolicy().accounts({ owner: owner.publicKey, policy: policyPda }).rpc();
  }

  // Register standing T61 (`min_arm_slots = 0` so zero-wallet simulation never hits ArmWindowExpired!)
  const regTx = await program.methods
    .registerPolicy({
      driftSubAccountId: subAccountId,
      perpMarketIndex: marketIndex,
      trancheId,
      keeper: PublicKey.default,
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
      minArmSlots: new BN(0),
      expiryTs: new BN(0),
      crankBountyLamports: new BN(5_000_000),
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
  console.log(`[2/3] Standing V4 Live-Sim Policy T61 (${policyPda.toBase58()}): tx=${regTx}`);

  // Dry-run simulate execute_pm_amm_auto_hedge right now to prove zero-wallet simulation passes!
  const execIx = await program.methods
    .executePmAmmAutoHedge({
      collateralAmount: new BN(20_000_000),
      minSwapOut: new BN(500_000),
      minTotalYesOut: new BN(20_500_000),
    })
    .accounts({
      keeper: owner.publicKey,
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

  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }), execIx);
  tx.feePayer = owner.publicKey;
  tx.recentBlockhash = (await connection.getLatestBlockhash("confirmed")).blockhash;
  const sim = await connection.simulateTransaction(tx);
  console.log(`[3/3] Live Zero-Wallet CPI Simulation: err=${JSON.stringify(sim.value.err)} | CU=${sim.value.unitsConsumed}`);
  if (sim.value.err) {
    console.error(sim.value.logs);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
