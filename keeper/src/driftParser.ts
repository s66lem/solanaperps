import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import crypto from "crypto";

export const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
export const DRIFT_USER_DISC = Buffer.from([159, 117, 95, 227, 239, 151, 58, 236]);
export const DRIFT_BASE_PRECISION = 1_000_000_000; // 1e9
export const DRIFT_PRICE_PRECISION = 1_000_000; // 1e6

export interface DriftPerpPositionView {
  marketIndex: number;
  baseAssetAmount: bigint;
  quoteEntryAmount: bigint;
  baseAssetHuman: number;
}

export interface DriftUserView {
  authority: PublicKey;
  delegate: PublicKey;
  perpPositions: DriftPerpPositionView[];
}

export interface DriftPerpMarketOracleView {
  oracle: PublicKey;
  lastOraclePriceRaw: bigint;
  lastOraclePriceUsd: number;
  lastOracleTwapTs: number;
}

export function parseDriftUser(data: Buffer): DriftUserView {
  if (data.length < 4376) {
    throw new Error(`Invalid Drift User account length: ${data.length}`);
  }
  if (!data.subarray(0, 8).equals(DRIFT_USER_DISC)) {
    throw new Error("Invalid Drift User discriminator");
  }
  const authority = new PublicKey(data.subarray(8, 40));
  const delegate = new PublicKey(data.subarray(40, 72));
  const perpPositions: DriftPerpPositionView[] = [];

  for (let i = 0; i < 8; i++) {
    const start = 424 + i * 96;
    const baseAssetAmount = data.readBigInt64LE(start + 8);
    const quoteEntryAmount = data.readBigInt64LE(start + 32);
    const marketIndex = data.readUInt16LE(start + 92);
    if (baseAssetAmount !== 0n) {
      perpPositions.push({
        marketIndex,
        baseAssetAmount,
        quoteEntryAmount,
        baseAssetHuman: Number(baseAssetAmount) / DRIFT_BASE_PRECISION,
      });
    }
  }

  return { authority, delegate, perpPositions };
}

export function parseDriftPerpMarketOracle(data: Buffer): DriftPerpMarketOracleView {
  if (data.length < 120) {
    throw new Error(`Invalid Drift PerpMarket length: ${data.length}`);
  }
  const oracle = new PublicKey(data.subarray(40, 72));
  const lastOraclePriceRaw = data.readBigInt64LE(72);
  const lastOracleTwapTs = Number(data.readBigInt64LE(112));
  return {
    oracle,
    lastOraclePriceRaw,
    lastOraclePriceUsd: Number(lastOraclePriceRaw) / DRIFT_PRICE_PRECISION,
    lastOracleTwapTs,
  };
}

export function derivePolicyPda(
  policyProgramId: PublicKey,
  owner: PublicKey,
  driftSubAccountId: number,
  perpMarketIndex: number,
  trancheId = 0
): [PublicKey, number] {
  const sub = Buffer.alloc(2);
  sub.writeUInt16LE(driftSubAccountId);
  const mkt = Buffer.alloc(2);
  mkt.writeUInt16LE(perpMarketIndex);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("policy"), owner.toBuffer(), sub, mkt, Buffer.from([trancheId])],
    policyProgramId
  );
}

export function deriveDelegatePda(
  policyProgramId: PublicKey,
  owner: PublicKey,
  driftSubAccountId: number
): [PublicKey, number] {
  const sub = Buffer.alloc(2);
  sub.writeUInt16LE(driftSubAccountId);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("delegate"), owner.toBuffer(), sub],
    policyProgramId
  );
}

const EXECUTE_PROTECTION_DISC = crypto
  .createHash("sha256")
  .update("global:execute_protection")
  .digest()
  .subarray(0, 8);

/** Build raw audit-hardened `policy_guardian::execute_protection` instruction (C1 + M1). */
export function buildExecuteProtectionIx(params: {
  policyProgramId: PublicKey;
  keeper: PublicKey;
  policy: PublicKey;
  delegateAuthority: PublicKey;
  pmAmmPool: PublicKey;
  pmAmmYesReserve: PublicKey;
  pmAmmNoReserve: PublicKey;
  driftProgram: PublicKey;
  driftState: PublicKey;
  driftPerpMarket: PublicKey;
  driftUser: PublicKey;
  driftUserStats: PublicKey;
  remainingAccounts: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[];
  limitPrice: bigint;
}): TransactionInstruction {
  const data = Buffer.alloc(8 + 8);
  EXECUTE_PROTECTION_DISC.copy(data, 0);
  data.writeBigUInt64LE(params.limitPrice, 8);

  return new TransactionInstruction({
    programId: params.policyProgramId,
    keys: [
      { pubkey: params.keeper, isSigner: true, isWritable: false },
      { pubkey: params.policy, isSigner: false, isWritable: true },
      { pubkey: params.delegateAuthority, isSigner: false, isWritable: false },
      { pubkey: params.pmAmmPool, isSigner: false, isWritable: false },
      { pubkey: params.pmAmmYesReserve, isSigner: false, isWritable: false },
      { pubkey: params.pmAmmNoReserve, isSigner: false, isWritable: false },
      { pubkey: params.driftProgram, isSigner: false, isWritable: false },
      { pubkey: params.driftState, isSigner: false, isWritable: false },
      { pubkey: params.driftPerpMarket, isSigner: false, isWritable: false },
      { pubkey: params.driftUser, isSigner: false, isWritable: true },
      { pubkey: params.driftUserStats, isSigner: false, isWritable: true },
      ...params.remainingAccounts,
    ],
    data,
  });
}
