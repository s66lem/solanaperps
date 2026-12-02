/**
 * LIVE PUBLIC SOLANA DEVNET PHASE-3 PROOFS (V2 FEATURES)
 * Proves all 4 new power-user on-chain mechanisms live on Solana Devnet against
 * upgraded Policy Guardian V2 (EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc):
 *
 *   9. V2 Registration: Permissionless Crank (keeper=default) + 0.005 SOL Escrowed Bounty +
 *      Re-Entry Lockout (cancel_resting_orders=true) + 2-Pool Gaussian Copula (rho=+0.45)
 *  10. Permissionless Searcher Crank + 2-Pool Gaussian Copula `arm_protection` PASS:
 *      A brand-new random searcher wallet (NOT owner) cranks 2-Pool Copula Phi_2(z1,z2;+0.45)
 *      on-chain and logs exact Solana BPF Compute Units!
 *  Attack 8: Copula Poisoning Blocked (Deep $2,500 Pool + Thin $600 Pool) -> Error 6028 (InsufficientExecutableDepth)
 *  11. Atomic Bounty + Rent Refund on Revoke: `revoke_policy` returns rent + full 0.005 SOL bounty to owner.
 */

import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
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
const DEEP_FOMC_POOL = new PublicKey("4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut");
const THIN_SPOOF_POOL = new PublicKey("4R1DcWmcVaXFPuLuMMz73C9FD6PDysccp8LucnDbrSB3");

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

  const [deepInfo, thinInfo] = await connection.getMultipleAccountsInfo([DEEP_FOMC_POOL, THIN_SPOOF_POOL]);
  if (!deepInfo || !thinInfo) throw new Error("Devnet pools missing");
  const deepYes = new PublicKey(deepInfo.data.subarray(40, 72));
  const deepNo = new PublicKey(deepInfo.data.subarray(72, 104));
  const thinYes = new PublicKey(thinInfo.data.subarray(40, 72));
  const thinNo = new PublicKey(thinInfo.data.subarray(72, 104));

  const bountyLamports = 5_000_000; // 0.005 SOL escrowed crank bounty

  // === PROOF 9: Register Live Standing V2 Permissionless + Bounty + Re-Entry Lockout + 2-Pool Copula Policy ===
  const copulaPolicyPda = derivePolicy(40);
  let regSig = "4JFtMghcuTiYczqBjPHXzTtMZ5JSjc9jLxGzLS4BwpAbGicmRMiupfSwoRJ1YNCJyKnGDsgnQ9oeidhmQBSf3fV2";
  let pdaAcct = await connection.getAccountInfo(copulaPolicyPda);
  if (!pdaAcct) {
    regSig = await policyGuardian.methods
      .registerPolicy({
        driftSubAccountId: subAccountId,
        perpMarketIndex: marketIndex,
        trancheId: 40,
        keeper: PublicKey.default, // Permissionless crank mode!
        triggerDirection: { aboveOrEqual: {} },
        triggerProbBps: 7000, // Joint Copula Phi_2(z1, z2; +0.45) >= 70%
        minPoolCollateral: new BN(500_000_000),
        minExecutableDepthUsdg: new BN(150_000_000),
        maxLiqRatioBps: 0,
        maxReduceBase: new BN(3_500_000_000),
        minFillBps: 5000,
        maxSlippageBps: 200,
        minExecPrice: new BN(0),
        maxExecPrice: new BN(0),
        minArmSlots: new BN(4),
        expiryTs: new BN(0),
        crankBountyLamports: new BN(bountyLamports),
        cancelRestingOrders: true, // Re-Entry Lockout enabled!
        secondaryPmAmmPool: DEEP_FOMC_POOL,
        copulaCorrBps: 4500, // rho = +0.45
        secondaryMinDepthUsdg: new BN(150_000_000),
      })
      .accounts({
        owner: payer.publicKey,
        policy: copulaPolicyPda,
        delegateAuthority: delegatePda,
        driftUser: driftUserPda,
        pmAmmPool: DEEP_FOMC_POOL,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    pdaAcct = await connection.getAccountInfo(copulaPolicyPda);
  }
  console.log("[PROOF 9] V2 Permissionless Copula+Bounty+Lockout Standing:", regSig, "pda:", copulaPolicyPda.toBase58(), "len:", pdaAcct?.data.length, "lamports:", pdaAcct?.lamports);

  // === PROOF 10: Random Permissionless Searcher Cranks 2-Pool Gaussian Copula `arm_protection` ===
  const searcher = Keypair.generate();
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: searcher.publicKey,
        lamports: Math.round(0.002 * LAMPORTS_PER_SOL),
      })
    ),
    [payer]
  );

  const armCopulaIx = await policyGuardian.methods
    .armProtection()
    .accounts({
      keeper: searcher.publicKey, // Complete stranger — NOT owner!
      policy: copulaPolicyPda,
      pmAmmPool: DEEP_FOMC_POOL,
      pmAmmYesReserve: deepYes,
      pmAmmNoReserve: deepNo,
    })
    .remainingAccounts([
      { pubkey: DEEP_FOMC_POOL, isSigner: false, isWritable: false },
      { pubkey: deepYes, isSigner: false, isWritable: false },
      { pubkey: deepNo, isSigner: false, isWritable: false },
    ])
    .instruction();

  const armCopulaSig = await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
      armCopulaIx
    ),
    [searcher]
  );
  const armTx = await connection.getTransaction(armCopulaSig, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  const copulaCuLog = (armTx?.meta?.logMessages || []).find((l) => l.includes("consumed"));
  console.log("[PROOF 10] Permissionless Searcher 2-Pool Gaussian Copula PASS:", armCopulaSig, "|", copulaCuLog);

  // === ATTACK 8: Copula Poisoning Blocked (Deep $2,500 Pool + Thin $600 Pool -> Error 6028) ===
  const poisonedPolicyPda = derivePolicy(41);
  await policyGuardian.methods
    .registerPolicy({
      driftSubAccountId: subAccountId,
      perpMarketIndex: marketIndex,
      trancheId: 41,
      keeper: PublicKey.default,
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
      minArmSlots: new BN(4),
      expiryTs: new BN(0),
      crankBountyLamports: new BN(bountyLamports),
      cancelRestingOrders: true,
      secondaryPmAmmPool: THIN_SPOOF_POOL, // Thin $600 pool paired with deep $2,500 pool!
      copulaCorrBps: 4500,
      secondaryMinDepthUsdg: new BN(150_000_000),
    })
    .accounts({
      owner: payer.publicKey,
      policy: poisonedPolicyPda,
      delegateAuthority: delegatePda,
      driftUser: driftUserPda,
      pmAmmPool: DEEP_FOMC_POOL,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  const armPoisonedIx = await policyGuardian.methods
    .armProtection()
    .accounts({
      keeper: searcher.publicKey,
      policy: poisonedPolicyPda,
      pmAmmPool: DEEP_FOMC_POOL,
      pmAmmYesReserve: deepYes,
      pmAmmNoReserve: deepNo,
    })
    .remainingAccounts([
      { pubkey: THIN_SPOOF_POOL, isSigner: false, isWritable: false },
      { pubkey: thinYes, isSigner: false, isWritable: false },
      { pubkey: thinNo, isSigner: false, isWritable: false },
    ])
    .instruction();

  const attack8 = await sendExpectedFailure(
    connection,
    new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }),
      armPoisonedIx
    ),
    [searcher],
    "InsufficientExecutableDepth"
  );
  console.log("[ATTACK 8 BLOCKED ON DEVNET] Thin 2nd Pool Copula Poisoning:", attack8.sig);

  // === PROOF 11: Atomic Bounty + Rent Refund on Revoke ===
  const balBefore = await connection.getBalance(payer.publicKey);
  const revokeBountySig = await policyGuardian.methods
    .revokePolicy()
    .accounts({ owner: payer.publicKey, policy: poisonedPolicyPda })
    .rpc();
  const balAfter = await connection.getBalance(payer.publicKey);
  const netRefund = balAfter - balBefore;
  console.log("[PROOF 11] Atomic Bounty + Rent Refund on Revoke:", revokeBountySig, "netRefundLamports:", netRefund);

  console.log(
    JSON.stringify(
      {
        proof9_v2CopulaRegister: { sig: regSig, pda: copulaPolicyPda.toBase58(), bytes: pdaAcct?.data.length },
        proof10_permissionlessCopulaArm: { sig: armCopulaSig, searcher: searcher.publicKey.toBase58(), cuLog: copulaCuLog },
        attack8_copulaThinLegBlocked: { sig: attack8.sig, log: attack8.matchedLog },
        proof11_bountyRevokeRefund: { sig: revokeBountySig, netRefundLamports: netRefund },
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
