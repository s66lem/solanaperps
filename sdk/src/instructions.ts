import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";

/** Deployed Taper Policy Guardian V4 program on Solana Devnet (sBPFv3). */
export const POLICY_GUARDIAN_PROGRAM_ID = new PublicKey(
  "EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc"
);
/** Drift Protocol v2 program ID (Mainnet & Devnet). */
export const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
/** PREDICT Spark Gaussian `pm-AMM` (`EwanSpark/pmAMM`) program ID on Devnet. */
export const PM_AMM_PROGRAM_ID = new PublicKey("EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV");
export const SPL_TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

/** Anchor instruction discriminators verified against `target/idl/policy_guardian.json`. */
export const DISCRIMINATORS = {
  registerPolicy: Uint8Array.from([62, 66, 167, 36, 252, 227, 38, 132]),
  armProtection: Uint8Array.from([45, 176, 193, 47, 192, 86, 35, 24]),
  executeProtection: Uint8Array.from([236, 135, 134, 214, 144, 192, 14, 138]),
  revokePolicy: Uint8Array.from([49, 221, 179, 43, 154, 148, 35, 4]),
  registerSpreadPolicy: Uint8Array.from([82, 158, 8, 150, 128, 124, 176, 37]),
  executeSpreadProtection: Uint8Array.from([44, 87, 91, 6, 196, 34, 213, 111]),
  revokeSpreadPolicy: Uint8Array.from([228, 33, 230, 198, 216, 162, 180, 148]),
  executePmAmmAutoHedge: Uint8Array.from([35, 85, 172, 167, 18, 44, 230, 94]),
  reclaimDelegateTokens: Uint8Array.from([55, 69, 58, 188, 109, 15, 99, 174]),
  driftUpdateUserDelegate: Uint8Array.from([139, 205, 141, 141, 113, 36, 94, 187]),
} as const;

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

export function deriveDelegatePda(
  owner: PublicKey,
  subAccountId = 0,
  programId: PublicKey = POLICY_GUARDIAN_PROGRAM_ID
): [PublicKey, number] {
  const sub = new Uint8Array(2);
  writeU16LE(sub, 0, subAccountId);
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("delegate"), owner.toBytes(), sub],
    programId
  );
}

export function derivePolicyPda(
  owner: PublicKey,
  subAccountId: number,
  perpMarketIndex: number,
  trancheId: number,
  programId: PublicKey = POLICY_GUARDIAN_PROGRAM_ID
): [PublicKey, number] {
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
    programId
  );
}

export function deriveSpreadPolicyPda(
  owner: PublicKey,
  subAccountId: number,
  legAMarketIndex: number,
  legBMarketIndex: number,
  programId: PublicKey = POLICY_GUARDIAN_PROGRAM_ID
): [PublicKey, number] {
  const sub = new Uint8Array(2);
  writeU16LE(sub, 0, subAccountId);
  const legA = new Uint8Array(2);
  writeU16LE(legA, 0, legAMarketIndex);
  const legB = new Uint8Array(2);
  writeU16LE(legB, 0, legBMarketIndex);
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("spread"), owner.toBytes(), sub, legA, legB],
    programId
  );
}

export function deriveDriftUserPda(owner: PublicKey, subAccountId = 0): [PublicKey, number] {
  const sub = new Uint8Array(2);
  writeU16LE(sub, 0, subAccountId);
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("user"), owner.toBytes(), sub],
    DRIFT_PROGRAM_ID
  );
}

export interface RegisterPolicyConfig {
  owner: PublicKey;
  /** Pass `PublicKey.default` for permissionless cranking with escrowed SOL bounty. */
  keeper?: PublicKey;
  pmAmmPool: PublicKey;
  driftSubAccountId?: number;
  perpMarketIndex: number;
  trancheId: number;
  triggerDirection: "AboveOrEqual" | "BelowOrEqual";
  triggerProbBps: number;
  minPoolCollateralRaw: bigint;
  minExecutableDepthRaw: bigint;
  maxLiqRatioBps?: number;
  maxReduceBase: bigint;
  minFillBps?: number;
  maxSlippageBps?: number;
  minExecPrice?: bigint;
  maxExecPrice?: bigint;
  minArmSlots?: bigint;
  expiryTs?: bigint;
  crankBountyLamports?: bigint;
  cancelRestingOrders?: boolean;
  secondaryPmAmmPool?: PublicKey;
  copulaCorrBps?: number;
  secondaryMinDepthRaw?: bigint;
  programId?: PublicKey;
}

export function buildRegisterPolicyIx(cfg: RegisterPolicyConfig): TransactionInstruction {
  const programId = cfg.programId ?? POLICY_GUARDIAN_PROGRAM_ID;
  const sub = cfg.driftSubAccountId ?? 0;
  const [policyPda] = derivePolicyPda(cfg.owner, sub, cfg.perpMarketIndex, cfg.trancheId, programId);
  const [delegatePda] = deriveDelegatePda(cfg.owner, sub, programId);
  const [driftUserPda] = deriveDriftUserPda(cfg.owner, sub);

  const data = new Uint8Array(161);
  data.set(DISCRIMINATORS.registerPolicy, 0);
  let o = 8;
  o = writeU16LE(data, o, sub);
  o = writeU16LE(data, o, cfg.perpMarketIndex);
  data[o++] = cfg.trancheId & 0xff;
  data.set((cfg.keeper ?? PublicKey.default).toBytes(), o);
  o += 32;
  data[o++] = cfg.triggerDirection === "AboveOrEqual" ? 0 : 1;
  o = writeU16LE(data, o, cfg.triggerProbBps);
  o = writeU64LE(data, o, cfg.minPoolCollateralRaw);
  o = writeU64LE(data, o, cfg.minExecutableDepthRaw);
  o = writeU16LE(data, o, cfg.maxLiqRatioBps ?? 0);
  o = writeU64LE(data, o, cfg.maxReduceBase);
  o = writeU16LE(data, o, cfg.minFillBps ?? 5000);
  o = writeU16LE(data, o, cfg.maxSlippageBps ?? 200);
  o = writeU64LE(data, o, cfg.minExecPrice ?? 0n);
  o = writeU64LE(data, o, cfg.maxExecPrice ?? 0n);
  o = writeU64LE(data, o, cfg.minArmSlots ?? 4n);
  o = writeU64LE(data, o, BigInt.asUintN(64, cfg.expiryTs ?? 0n));
  o = writeU64LE(data, o, cfg.crankBountyLamports ?? 0n);
  data[o++] = cfg.cancelRestingOrders === false ? 0 : 1;
  data.set((cfg.secondaryPmAmmPool ?? PublicKey.default).toBytes(), o);
  o += 32;
  const corr = Math.max(-9500, Math.min(9500, Math.round(cfg.copulaCorrBps ?? 0)));
  o = writeU16LE(data, o, corr & 0xffff);
  writeU64LE(data, o, cfg.secondaryMinDepthRaw ?? 0n);

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: cfg.owner, isSigner: true, isWritable: true },
      { pubkey: policyPda, isSigner: false, isWritable: true },
      { pubkey: delegatePda, isSigner: false, isWritable: false },
      { pubkey: driftUserPda, isSigner: false, isWritable: false },
      { pubkey: cfg.pmAmmPool, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

export function buildDriftUpdateDelegateIx(
  owner: PublicKey,
  subAccountId: number,
  delegate: PublicKey
): TransactionInstruction {
  const [userPda] = deriveDriftUserPda(owner, subAccountId);
  const data = new Uint8Array(42);
  data.set(DISCRIMINATORS.driftUpdateUserDelegate, 0);
  writeU16LE(data, 8, subAccountId);
  data.set(delegate.toBytes(), 10);
  return new TransactionInstruction({
    programId: DRIFT_PROGRAM_ID,
    keys: [
      { pubkey: userPda, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

/**
 * 1-Transaction Atomic Non-Custodial Protect Bundle:
 * Delegates Drift subaccount authority to Policy Guardian PDA + registers 1..N policy tranches.
 */
export function buildAtomicProtectBundleTx(
  owner: PublicKey,
  subAccountId: number,
  tranches: RegisterPolicyConfig[],
  programId: PublicKey = POLICY_GUARDIAN_PROGRAM_ID
): Transaction {
  const [delegatePda] = deriveDelegatePda(owner, subAccountId, programId);
  const tx = new Transaction().add(buildDriftUpdateDelegateIx(owner, subAccountId, delegatePda));
  for (const tranche of tranches) {
    tx.add(buildRegisterPolicyIx({ ...tranche, owner, driftSubAccountId: subAccountId, programId }));
  }
  return tx;
}

export function buildArmProtectionIx(params: {
  keeper: PublicKey;
  policyPda: PublicKey;
  pmAmmPool: PublicKey;
  pmAmmYesReserve: PublicKey;
  pmAmmNoReserve: PublicKey;
  secondaryPoolAccounts?: [PublicKey, PublicKey, PublicKey];
  programId?: PublicKey;
}): TransactionInstruction {
  const keys = [
    { pubkey: params.keeper, isSigner: true, isWritable: false },
    { pubkey: params.policyPda, isSigner: false, isWritable: true },
    { pubkey: params.pmAmmPool, isSigner: false, isWritable: false },
    { pubkey: params.pmAmmYesReserve, isSigner: false, isWritable: false },
    { pubkey: params.pmAmmNoReserve, isSigner: false, isWritable: false },
  ];
  if (params.secondaryPoolAccounts) {
    for (const pk of params.secondaryPoolAccounts) {
      keys.push({ pubkey: pk, isSigner: false, isWritable: false });
    }
  }
  return new TransactionInstruction({
    programId: params.programId ?? POLICY_GUARDIAN_PROGRAM_ID,
    keys,
    data: Buffer.from(DISCRIMINATORS.armProtection),
  });
}

export interface ExecutePmAmmAutoHedgeParams {
  keeper: PublicKey;
  policyPda: PublicKey;
  delegatePda: PublicKey;
  pmAmmMarket: PublicKey;
  pmAmmPool: PublicKey;
  pmAmmYesReserve: PublicKey;
  pmAmmNoReserve: PublicKey;
  pmAmmCollateralReserve: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  collateralMint: PublicKey;
  delegateCollateralAccount: PublicKey;
  delegateYesAccount: PublicKey;
  delegateNoAccount: PublicKey;
  collateralAmount: bigint;
  minSwapOut: bigint;
  minTotalYesOut: bigint;
  collateralTokenProgram?: PublicKey;
  secondaryPoolAccounts?: [PublicKey, PublicKey, PublicKey];
  programId?: PublicKey;
}

/**
 * Builds V4 `policy_guardian::execute_pm_amm_auto_hedge` instruction:
 * Verifies armed Gaussian depth (+ optional 2-Pool Copula), CPIs into `EwanSpark/pmAMM`
 * (`buy_outcome_tokens` + `swap` NO->YES), enforces post-CPI `minTotalYesOut`, and pays escrowed SOL bounty.
 */
export function buildExecutePmAmmAutoHedgeIx(
  params: ExecutePmAmmAutoHedgeParams
): TransactionInstruction {
  const data = new Uint8Array(32);
  data.set(DISCRIMINATORS.executePmAmmAutoHedge, 0);
  writeU64LE(data, 8, params.collateralAmount);
  writeU64LE(data, 16, params.minSwapOut);
  writeU64LE(data, 24, params.minTotalYesOut);

  const keys = [
    { pubkey: params.keeper, isSigner: true, isWritable: true },
    { pubkey: params.policyPda, isSigner: false, isWritable: true },
    { pubkey: params.delegatePda, isSigner: false, isWritable: false },
    { pubkey: PM_AMM_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: params.pmAmmMarket, isSigner: false, isWritable: false },
    { pubkey: params.pmAmmPool, isSigner: false, isWritable: true },
    { pubkey: params.pmAmmYesReserve, isSigner: false, isWritable: true },
    { pubkey: params.pmAmmNoReserve, isSigner: false, isWritable: true },
    { pubkey: params.pmAmmCollateralReserve, isSigner: false, isWritable: true },
    { pubkey: params.yesMint, isSigner: false, isWritable: true },
    { pubkey: params.noMint, isSigner: false, isWritable: true },
    { pubkey: params.collateralMint, isSigner: false, isWritable: false },
    { pubkey: params.delegateCollateralAccount, isSigner: false, isWritable: true },
    { pubkey: params.delegateYesAccount, isSigner: false, isWritable: true },
    { pubkey: params.delegateNoAccount, isSigner: false, isWritable: true },
    { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    {
      pubkey: params.collateralTokenProgram ?? SPL_TOKEN_PROGRAM_ID,
      isSigner: false,
      isWritable: false,
    },
  ];
  if (params.secondaryPoolAccounts) {
    for (const pk of params.secondaryPoolAccounts) {
      keys.push({ pubkey: pk, isSigner: false, isWritable: false });
    }
  }

  return new TransactionInstruction({
    programId: params.programId ?? POLICY_GUARDIAN_PROGRAM_ID,
    keys,
    data: Buffer.from(data),
  });
}

/** Owner-only 1-click non-custodial withdrawal of YES/collateral tokens from Delegate PDA ATA. */
export function buildReclaimDelegateTokensIx(params: {
  owner: PublicKey;
  subAccountId: number;
  delegateTokenAccount: PublicKey;
  ownerDestinationAccount: PublicKey;
  amount: bigint;
  tokenProgram?: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? POLICY_GUARDIAN_PROGRAM_ID;
  const [delegatePda] = deriveDelegatePda(params.owner, params.subAccountId, programId);
  const data = new Uint8Array(18);
  data.set(DISCRIMINATORS.reclaimDelegateTokens, 0);
  writeU16LE(data, 8, params.subAccountId);
  writeU64LE(data, 10, params.amount);

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: false },
      { pubkey: delegatePda, isSigner: false, isWritable: false },
      { pubkey: params.delegateTokenAccount, isSigner: false, isWritable: true },
      { pubkey: params.ownerDestinationAccount, isSigner: false, isWritable: true },
      { pubkey: params.tokenProgram ?? SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

export function buildRevokePolicyIx(
  owner: PublicKey,
  policyPda: PublicKey,
  programId: PublicKey = POLICY_GUARDIAN_PROGRAM_ID
): TransactionInstruction {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: policyPda, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(DISCRIMINATORS.revokePolicy),
  });
}

/** Atomic 1-click revoke: clears Drift delegate + closes all Policy PDAs (reclaims SOL rent & bounty). */
export function buildAtomicRevokeTx(
  owner: PublicKey,
  subAccountId: number,
  policyPdas: PublicKey[],
  programId: PublicKey = POLICY_GUARDIAN_PROGRAM_ID
): Transaction {
  const tx = new Transaction().add(
    buildDriftUpdateDelegateIx(owner, subAccountId, PublicKey.default)
  );
  for (const pda of policyPdas) {
    tx.add(buildRevokePolicyIx(owner, pda, programId));
  }
  return tx;
}
