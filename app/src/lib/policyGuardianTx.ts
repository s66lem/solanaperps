import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { DRIFT_PROGRAM_ID, PM_AMM_PROGRAM_ID, POLICY_GUARDIAN_PROGRAM_ID } from "./pmAmm";

const REGISTER_POLICY_DISC = Uint8Array.from([62, 66, 167, 36, 252, 227, 38, 132]);
const ARM_PROTECTION_DISC = Uint8Array.from([45, 176, 193, 47, 192, 86, 35, 24]);
const REVOKE_POLICY_DISC = Uint8Array.from([49, 221, 179, 43, 154, 148, 35, 4]);
const DRIFT_UPDATE_USER_DELEGATE_DISC = Uint8Array.from([139, 205, 141, 141, 113, 36, 94, 187]);
// Verified sha256("global:buy_outcome_tokens")[0..8] and sha256("global:swap")[0..8] for EwanSpark/pmAMM
const PM_AMM_BUY_OUTCOME_DISC = Uint8Array.from([115, 202, 117, 135, 242, 211, 9, 175]);
const PM_AMM_SWAP_DISC = Uint8Array.from([248, 198, 158, 145, 225, 117, 135, 200]);
const SPL_TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

export function deriveAssociatedTokenAddress(
  owner: PublicKey,
  mint: PublicKey,
  tokenProgram: PublicKey = SPL_TOKEN_PROGRAM_ID
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [owner.toBytes(), tokenProgram.toBytes(), mint.toBytes()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  )[0];
}

function writeU16LE(out: Uint8Array, offset: number, val: number): number {
  out[offset] = val & 0xff;
  out[offset + 1] = (val >> 8) & 0xff;
  return offset + 2;
}

function writeU64LE(out: Uint8Array, offset: number, val: bigint): number {
  let v = BigInt.asUintN(64, val);
  for (let i = 0; i < 8; i++) {
    out[offset + i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return offset + 8;
}

function writeI64LE(out: Uint8Array, offset: number, val: bigint): number {
  return writeU64LE(out, offset, BigInt.asUintN(64, val));
}

export function derivePolicyPda(
  owner: PublicKey,
  subAccountId: number,
  perpMarketIndex: number,
  trancheId: number
): PublicKey {
  const sub = new Uint8Array(2);
  writeU16LE(sub, 0, subAccountId);
  const mkt = new Uint8Array(2);
  writeU16LE(mkt, 0, perpMarketIndex);
  return PublicKey.findProgramAddressSync(
    [
      new TextEncoder().encode("policy"),
      owner.toBytes(),
      sub,
      mkt,
      Uint8Array.from([trancheId & 0xff]),
    ],
    POLICY_GUARDIAN_PROGRAM_ID
  )[0];
}

export function deriveDelegatePda(owner: PublicKey, subAccountId: number): PublicKey {
  const sub = new Uint8Array(2);
  writeU16LE(sub, 0, subAccountId);
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("delegate"), owner.toBytes(), sub],
    POLICY_GUARDIAN_PROGRAM_ID
  )[0];
}

export function deriveDriftUserPda(owner: PublicKey, subAccountId: number): PublicKey {
  const sub = new Uint8Array(2);
  writeU16LE(sub, 0, subAccountId);
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("user"), owner.toBytes(), sub],
    DRIFT_PROGRAM_ID
  )[0];
}

export interface RegisterPolicyParams {
  owner: PublicKey;
  keeper: PublicKey;
  pmAmmPool: PublicKey;
  driftSubAccountId: number;
  perpMarketIndex: number;
  trancheId: number;
  triggerDirection: "AboveOrEqual" | "BelowOrEqual";
  triggerProbBps: number;
  minPoolCollateralRaw: bigint;
  minExecutableDepthRaw: bigint;
  maxLiqRatioBps: number;
  maxReduceBase: bigint;
  minFillBps: number;
  maxSlippageBps: number;
  minExecPrice: bigint;
  maxExecPrice: bigint;
  minArmSlots: bigint;
  expiryTs: bigint;
}

/**
 * Builds an exact Borsh-serialized `policy_guardian::register_policy` instruction
 * matching `target/idl/policy_guardian.json` (`EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc`).
 */
export function buildRegisterPolicyIx(params: RegisterPolicyParams): TransactionInstruction {
  const policyPda = derivePolicyPda(
    params.owner,
    params.driftSubAccountId,
    params.perpMarketIndex,
    params.trancheId
  );
  const delegatePda = deriveDelegatePda(params.owner, params.driftSubAccountId);
  const driftUserPda = deriveDriftUserPda(params.owner, params.driftSubAccountId);

  // 8 (disc) + 2+2+1+32+1+2+8+8+2+8+2+2+8+8+8+8 = 110 bytes
  const data = new Uint8Array(110);
  data.set(REGISTER_POLICY_DISC, 0);
  let o = 8;
  o = writeU16LE(data, o, params.driftSubAccountId);
  o = writeU16LE(data, o, params.perpMarketIndex);
  data[o++] = params.trancheId & 0xff;
  data.set(params.keeper.toBytes(), o);
  o += 32;
  data[o++] = params.triggerDirection === "AboveOrEqual" ? 0 : 1;
  o = writeU16LE(data, o, params.triggerProbBps);
  o = writeU64LE(data, o, params.minPoolCollateralRaw);
  o = writeU64LE(data, o, params.minExecutableDepthRaw);
  o = writeU16LE(data, o, params.maxLiqRatioBps);
  o = writeU64LE(data, o, params.maxReduceBase);
  o = writeU16LE(data, o, params.minFillBps);
  o = writeU16LE(data, o, params.maxSlippageBps);
  o = writeU64LE(data, o, params.minExecPrice);
  o = writeU64LE(data, o, params.maxExecPrice);
  o = writeU64LE(data, o, params.minArmSlots);
  writeI64LE(data, o, params.expiryTs);

  return new TransactionInstruction({
    programId: POLICY_GUARDIAN_PROGRAM_ID,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: policyPda, isSigner: false, isWritable: true },
      { pubkey: delegatePda, isSigner: false, isWritable: false },
      { pubkey: driftUserPda, isSigner: false, isWritable: false },
      { pubkey: params.pmAmmPool, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

/** Builds Drift v2 `update_user_delegate(sub_account_id, delegate)` instruction. */
export function buildDriftUpdateUserDelegateIx(
  authority: PublicKey,
  subAccountId: number,
  delegate: PublicKey
): TransactionInstruction {
  const userPda = deriveDriftUserPda(authority, subAccountId);
  const data = new Uint8Array(8 + 2 + 32);
  data.set(DRIFT_UPDATE_USER_DELEGATE_DISC, 0);
  writeU16LE(data, 8, subAccountId);
  data.set(delegate.toBytes(), 10);

  return new TransactionInstruction({
    programId: DRIFT_PROGRAM_ID,
    keys: [
      { pubkey: userPda, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

/** Builds `policy_guardian::revoke_policy` (closes Policy PDA and reclaims rent to owner). */
export function buildRevokePolicyIx(owner: PublicKey, policyPda: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: POLICY_GUARDIAN_PROGRAM_ID,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: policyPda, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(REVOKE_POLICY_DISC),
  });
}

/** Builds `policy_guardian::arm_protection` Phase-1 anti-manipulation arming instruction. */
export function buildArmProtectionIx(
  keeper: PublicKey,
  policyPda: PublicKey,
  pmAmmPool: PublicKey,
  yesReserve: PublicKey,
  noReserve: PublicKey
): TransactionInstruction {
  return new TransactionInstruction({
    programId: POLICY_GUARDIAN_PROGRAM_ID,
    keys: [
      { pubkey: keeper, isSigner: true, isWritable: false },
      { pubkey: policyPda, isSigner: false, isWritable: true },
      { pubkey: pmAmmPool, isSigner: false, isWritable: false },
      { pubkey: yesReserve, isSigner: false, isWritable: false },
      { pubkey: noReserve, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(ARM_PROTECTION_DISC),
  });
}

/**
 * Atomic 1-click user revoke transaction:
 * 1) Clears Drift subaccount delegate (`Pubkey::default()`)
 * 2) Closes the Policy Guardian PDA and returns SOL rent to the user
 */
export function buildAtomicRevokeTransaction(
  owner: PublicKey,
  subAccountId: number,
  policyPda: PublicKey
): Transaction {
  return new Transaction().add(
    buildDriftUpdateUserDelegateIx(owner, subAccountId, PublicKey.default),
    buildRevokePolicyIx(owner, policyPda)
  );
}

/**
 * Atomic 1-click multi-tranche revoke:
 * Clears Drift subaccount delegate AND closes all armed Policy PDAs in a single Solana tx.
 */
export function buildMultiRevokeTransaction(
  owner: PublicKey,
  subAccountId: number,
  policyPdas: PublicKey[]
): Transaction {
  const tx = new Transaction().add(
    buildDriftUpdateUserDelegateIx(owner, subAccountId, PublicKey.default)
  );
  for (const pda of policyPdas) {
    tx.add(buildRevokePolicyIx(owner, pda));
  }
  return tx;
}

export interface PmAmmHedgeTxParams {
  user: PublicKey;
  market: PublicKey;
  pool: PublicKey;
  collateralReserve: PublicKey;
  yesReserve: PublicKey;
  noReserve: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  collateralMint: PublicKey;
  collateralTokenProgram: PublicKey;
  userCollateral: PublicKey;
  userYes: PublicKey;
  userNo: PublicKey;
  collateralAmountRaw: bigint;
  swapAmountInRaw: bigint;
  minAmountOutRaw: bigint;
  buyYes: boolean;
}

/**
 * Atomic PREDICT Spark `pm-AMM` event-insurance leg transaction:
 * 1) `buy_outcome_tokens(collateralAmountRaw)` — mints complete YES+NO set
 * 2) `swap(swapAmountInRaw, minAmountOutRaw, !buyYes)` — converts unwanted side into hedge side
 */
export function buildPmAmmBuyOutcomeHedgeTx(params: PmAmmHedgeTxParams): Transaction {
  const buyData = new Uint8Array(16);
  buyData.set(PM_AMM_BUY_OUTCOME_DISC, 0);
  writeU64LE(buyData, 8, params.collateralAmountRaw);

  const buyIx = new TransactionInstruction({
    programId: PM_AMM_PROGRAM_ID,
    keys: [
      { pubkey: params.user, isSigner: true, isWritable: true },
      { pubkey: params.market, isSigner: false, isWritable: false },
      { pubkey: params.pool, isSigner: false, isWritable: true },
      { pubkey: params.collateralReserve, isSigner: false, isWritable: true },
      { pubkey: params.yesMint, isSigner: false, isWritable: true },
      { pubkey: params.noMint, isSigner: false, isWritable: true },
      { pubkey: params.userCollateral, isSigner: false, isWritable: true },
      { pubkey: params.userYes, isSigner: false, isWritable: true },
      { pubkey: params.userNo, isSigner: false, isWritable: true },
      { pubkey: params.collateralMint, isSigner: false, isWritable: false },
      { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: params.collateralTokenProgram, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(buyData),
  });

  const swapData = new Uint8Array(25);
  swapData.set(PM_AMM_SWAP_DISC, 0);
  writeU64LE(swapData, 8, params.swapAmountInRaw);
  writeU64LE(swapData, 16, params.minAmountOutRaw);
  swapData[24] = params.buyYes ? 0 : 1; // is_yes_to_no = false when buying YES (NO -> YES)

  const swapIx = new TransactionInstruction({
    programId: PM_AMM_PROGRAM_ID,
    keys: [
      { pubkey: params.user, isSigner: true, isWritable: true },
      { pubkey: params.market, isSigner: false, isWritable: false },
      { pubkey: params.pool, isSigner: false, isWritable: true },
      { pubkey: params.yesReserve, isSigner: false, isWritable: true },
      { pubkey: params.noReserve, isSigner: false, isWritable: true },
      { pubkey: params.userYes, isSigner: false, isWritable: true },
      { pubkey: params.userNo, isSigner: false, isWritable: true },
      { pubkey: params.yesMint, isSigner: false, isWritable: true },
      { pubkey: params.noMint, isSigner: false, isWritable: true },
      { pubkey: params.collateralReserve, isSigner: false, isWritable: false },
      { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(swapData),
  });

  return new Transaction().add(buyIx, swapIx);
}
