/**
 * LIVE PUBLIC SOLANA DEVNET PHASE-5 (V3) PROOFS:
 *   1) Register standing V3 Atomic 2-Leg SpreadPolicy PDA (`SOL-PERP` + `ETH-PERP`, max $25 delta drift)
 *   2) Attack #10: Identical legs (`leg_a == leg_b`) rejected on-chain (`InvalidSpreadLegs 6036`)
 *   3) Rent-reclaiming 1-click `revoke_spread_policy` on disposable `SOL-PERP / BTC-PERP` Spread PDA
 *   4) On-chain `fp_sqrt` CU Optimization Proof: Re-arm live 2-Market FOMC x CPI Gaussian Copula
 *      WITHOUT ComputeBudgetProgram (proving Phi_2(z1, z2; rho) now fits comfortably under default 200,000 CU!)
 */

import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import * as fs from "node:fs";
import * as path from "node:path";

const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
const DEEP_FOMC_POOL = new PublicKey("4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut");
const CPI_POOL = new PublicKey("C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4");
const DUAL_FOMC_CPI_PDA = new PublicKey("13BJgdLxdFTnfPN1HPme3FQ6NdzVApQGtmXNrXMtXgBa");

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
  const info = await connection.getTransaction(sig, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  const logs = info?.meta?.logMessages || [];
  const matchedLog = logs.find((l) => l.includes(expectedCode)) || "";
  if (!info?.meta?.err || !matchedLog) {
    throw new Error(`Expected on-chain error ${expectedCode}, got err=${JSON.stringify(info?.meta?.err)} logs=${logs.join(" | ")}`);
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
  const [delegatePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("delegate"), owner.publicKey.toBuffer(), u16LE(subAccountId)],
    program.programId
  );
  const [driftUserPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("user"), owner.publicKey.toBuffer(), u16LE(subAccountId)],
    DRIFT_PROGRAM_ID
  );

  console.log("=== TAPER LIVE DEVNET V3 PROOFS ===");
  console.log("Program :", program.programId.toBase58());
  console.log("Owner   :", owner.publicKey.toBase58());
  console.log("Delegate:", delegatePda.toBase58());
  console.log("DriftUsr:", driftUserPda.toBase58());

  // 1) Register Standing Live Devnet SpreadPolicy PDA (SOL-PERP=0 / ETH-PERP=2)
  const [spreadSolEthPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("spread"), owner.publicKey.toBuffer(), u16LE(subAccountId), u16LE(0), u16LE(2)],
    program.programId
  );
  const existing = await connection.getAccountInfo(spreadSolEthPda);
  if (!existing) {
    const regTx = await program.methods
      .registerSpreadPolicy({
        driftSubAccountId: subAccountId,
        legAMarketIndex: 0,
        legBMarketIndex: 2,
        keeper: PublicKey.default, // Permissionless!
        triggerDirection: { aboveOrEqual: {} },
        triggerProbBps: 7000,
        minPoolCollateral: new BN(500_000_000),
        minExecutableDepthUsdg: new BN(150_000_000),
        legAMaxReduceBase: new BN(2_000_000_000), // 2.0 SOL
        legBMaxReduceBase: new BN(100_000_000),   // 0.10 ETH
        maxSlippageBps: 200,
        maxDeltaDriftUsdc: new BN(25_000_000),    // $25 max residual dollar-delta drift
      })
      .accounts({
        owner: owner.publicKey,
        spreadPolicy: spreadSolEthPda,
        delegateAuthority: delegatePda,
        driftUser: driftUserPda,
        pmAmmPool: DEEP_FOMC_POOL,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    console.log(`[1/4 PASS] Standing SpreadPolicy PDA (SOL/ETH): ${spreadSolEthPda.toBase58()} | tx=${regTx}`);
  } else {
    console.log(`[1/4 PASS] Standing SpreadPolicy PDA already live: ${spreadSolEthPda.toBase58()} (${existing.data.length} bytes)`);
  }

  // 2) Attack #10: Identical legs (leg_a == leg_b == 0) rejected on-chain (InvalidSpreadLegs 6036)
  const [badSpreadPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("spread"), owner.publicKey.toBuffer(), u16LE(subAccountId), u16LE(0), u16LE(0)],
    program.programId
  );
  const badIx = await program.methods
    .registerSpreadPolicy({
      driftSubAccountId: subAccountId,
      legAMarketIndex: 0,
      legBMarketIndex: 0,
      keeper: PublicKey.default,
      triggerDirection: { aboveOrEqual: {} },
      triggerProbBps: 7000,
      minPoolCollateral: new BN(500_000_000),
      minExecutableDepthUsdg: new BN(150_000_000),
      legAMaxReduceBase: new BN(1_000_000_000),
      legBMaxReduceBase: new BN(1_000_000_000),
      maxSlippageBps: 200,
      maxDeltaDriftUsdc: new BN(25_000_000),
    })
    .accounts({
      owner: owner.publicKey,
      spreadPolicy: badSpreadPda,
      delegateAuthority: delegatePda,
      driftUser: driftUserPda,
      pmAmmPool: DEEP_FOMC_POOL,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
  const attack10 = await sendExpectedFailure(connection, new Transaction().add(badIx), [owner], "InvalidSpreadLegs");
  console.log(`[2/4 PASS] Attack #10 Rejected (InvalidSpreadLegs 6036): tx=${attack10.sig}`);

  // 3) Disposable SOL-PERP / BTC-PERP SpreadPolicy register + 1-click rent-reclaiming revoke
  const [spreadSolBtcPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("spread"), owner.publicKey.toBuffer(), u16LE(subAccountId), u16LE(0), u16LE(1)],
    program.programId
  );
  if (!(await connection.getAccountInfo(spreadSolBtcPda))) {
    await program.methods
      .registerSpreadPolicy({
        driftSubAccountId: subAccountId,
        legAMarketIndex: 0,
        legBMarketIndex: 1,
        keeper: PublicKey.default,
        triggerDirection: { aboveOrEqual: {} },
        triggerProbBps: 7000,
        minPoolCollateral: new BN(500_000_000),
        minExecutableDepthUsdg: new BN(150_000_000),
        legAMaxReduceBase: new BN(1_000_000_000),
        legBMaxReduceBase: new BN(10_000_000),
        maxSlippageBps: 200,
        maxDeltaDriftUsdc: new BN(25_000_000),
      })
      .accounts({
        owner: owner.publicKey,
        spreadPolicy: spreadSolBtcPda,
        delegateAuthority: delegatePda,
        driftUser: driftUserPda,
        pmAmmPool: DEEP_FOMC_POOL,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
  }
  const revokeSpreadTx = await program.methods
    .revokeSpreadPolicy()
    .accounts({
      owner: owner.publicKey,
      spreadPolicy: spreadSolBtcPda,
    })
    .rpc();
  console.log(`[3/4 PASS] SpreadPolicy 1-Click Rent-Reclaiming Revoke: tx=${revokeSpreadTx}`);

  // 4) Live Devnet CU Optimization Proof: Re-arm 2-Market FOMC x CPI Copula WITHOUT ComputeBudgetProgram (<200,000 CU!)
  const [fomcInfo, cpiInfo] = await connection.getMultipleAccountsInfo([DEEP_FOMC_POOL, CPI_POOL]);
  if (!fomcInfo || !cpiInfo) throw new Error("Failed to fetch live FOMC/CPI pools");
  const fomcYes = new PublicKey(fomcInfo.data.subarray(40, 72));
  const fomcNo = new PublicKey(fomcInfo.data.subarray(72, 104));
  const cpiYes = new PublicKey(cpiInfo.data.subarray(40, 72));
  const cpiNo = new PublicKey(cpiInfo.data.subarray(72, 104));

  const armIx = await program.methods
    .armProtection()
    .accounts({
      keeper: owner.publicKey,
      policy: DUAL_FOMC_CPI_PDA,
      pmAmmPool: DEEP_FOMC_POOL,
      pmAmmYesReserve: fomcYes,
      pmAmmNoReserve: fomcNo,
    })
    .remainingAccounts([
      { pubkey: CPI_POOL, isSigner: false, isWritable: false },
      { pubkey: cpiYes, isSigner: false, isWritable: false },
      { pubkey: cpiNo, isSigner: false, isWritable: false },
    ])
    .instruction();

  // NOTE: Intentionally NO ComputeBudgetProgram! Default 200,000 CU ceiling!
  const cuProofSig = await sendAndConfirmTransaction(connection, new Transaction().add(armIx), [owner], {
    commitment: "confirmed",
  });
  const cuTxInfo = await connection.getTransaction(cuProofSig, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  const consumedCu = cuTxInfo?.meta?.computeUnitsConsumed ?? -1;
  console.log(`[4/4 PASS] 2-Pool Copula arm_protection WITHOUT ComputeBudgetProgram: ${consumedCu} CU (<200,000 default!) | tx=${cuProofSig}`);
}

main().catch((err) => {
  console.error("PHASE-5 PROOF FAILED:", err);
  process.exit(1);
});
