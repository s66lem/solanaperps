import { Connection, PublicKey } from "@solana/web3.js";
import { POLICY_GUARDIAN_PROGRAM_ID } from "./instructions.js";

/** Anchor account discriminator for `ProtectionPolicy` (first 8 bytes of sha256("account:ProtectionPolicy")). */
const POLICY_DISC = Buffer.from([173, 186, 173, 87, 15, 78, 134, 154]);
const SPREAD_DISC = Buffer.from([198, 224, 132, 92, 161, 14, 48, 211]);

export interface DiscoveredPolicySleeve {
  kind: "ProtectionPolicy";
  address: PublicKey;
  owner: PublicKey;
  keeper: PublicKey;
  isPermissionless: boolean;
  pmAmmPool: PublicKey;
  driftSubAccountId: number;
  perpMarketIndex: number;
  trancheId: number;
  triggerDirection: "AboveOrEqual" | "BelowOrEqual";
  triggerProbBps: number;
  minExecutableDepthRaw: bigint;
  maxReduceBase: bigint;
  executed: boolean;
  armedSlot: bigint;
  crankBountyLamports: bigint;
  secondaryPmAmmPool: PublicKey | null;
  copulaCorrBps: number;
}

export interface DiscoveredSpreadSleeve {
  kind: "SpreadPolicy";
  address: PublicKey;
  owner: PublicKey;
  keeper: PublicKey;
  isPermissionless: boolean;
  pmAmmPool: PublicKey;
  driftSubAccountId: number;
  legAMarketIndex: number;
  legBMarketIndex: number;
  triggerProbBps: number;
  maxDeltaDriftUsdcRaw: bigint;
  executed: boolean;
}

export type DiscoveredSleeve = DiscoveredPolicySleeve | DiscoveredSpreadSleeve;

/**
 * Discovers all live Taper `ProtectionPolicy` and V3 `SpreadPolicy` PDAs on-chain
 * via `getProgramAccounts`. Searchers use this to find permissionless bounty sleeves.
 */
export async function discoverSleeves(
  connection: Connection,
  programId: PublicKey = POLICY_GUARDIAN_PROGRAM_ID
): Promise<DiscoveredSleeve[]> {
  const accounts = await connection.getProgramAccounts(programId);
  const out: DiscoveredSleeve[] = [];

  for (const { pubkey, account } of accounts) {
    const d = account.data;
    if (d.length < 8) continue;

    if (d.subarray(0, 8).equals(POLICY_DISC) && d.length >= 236) {
      const owner = new PublicKey(d.subarray(8, 40));
      const keeper = new PublicKey(d.subarray(40, 72));
      const driftSubAccountId = d.readUInt16LE(104);
      const perpMarketIndex = d.readUInt16LE(106);
      const trancheId = d[108];
      const pmAmmPool = new PublicKey(d.subarray(109, 141));
      const triggerDirection = d[141] === 0 ? "AboveOrEqual" : "BelowOrEqual";
      const triggerProbBps = d.readUInt16LE(142);
      const minExecutableDepthRaw = d.readBigUInt64LE(152);
      const maxReduceBase = d.readBigUInt64LE(162);
      const armedSlot = d.readBigUInt64LE(198);
      const executed = d[215] === 1;

      let crankBountyLamports = 0n;
      let secondaryPmAmmPool: PublicKey | null = null;
      let copulaCorrBps = 0;

      if (d.length >= 287) {
        crankBountyLamports = d.readBigUInt64LE(236);
        const secPk = new PublicKey(d.subarray(245, 277));
        secondaryPmAmmPool = secPk.equals(PublicKey.default) ? null : secPk;
        copulaCorrBps = d.readInt16LE(277);
      }

      out.push({
        kind: "ProtectionPolicy",
        address: pubkey,
        owner,
        keeper,
        isPermissionless: keeper.equals(PublicKey.default),
        pmAmmPool,
        driftSubAccountId,
        perpMarketIndex,
        trancheId,
        triggerDirection,
        triggerProbBps,
        minExecutableDepthRaw,
        maxReduceBase,
        executed,
        armedSlot,
        crankBountyLamports,
        secondaryPmAmmPool,
        copulaCorrBps,
      });
    } else if (d.subarray(0, 8).equals(SPREAD_DISC) && d.length >= 190) {
      const owner = new PublicKey(d.subarray(8, 40));
      const keeper = new PublicKey(d.subarray(40, 72));
      const driftSubAccountId = d.readUInt16LE(72);
      const legAMarketIndex = d.readUInt16LE(74);
      const legBMarketIndex = d.readUInt16LE(76);
      const pmAmmPool = new PublicKey(d.subarray(110, 142));
      const triggerProbBps = d.readUInt16LE(143);
      const maxDeltaDriftUsdcRaw = d.readBigUInt64LE(179);
      const executed = d[187] === 1;

      out.push({
        kind: "SpreadPolicy",
        address: pubkey,
        owner,
        keeper,
        isPermissionless: keeper.equals(PublicKey.default),
        pmAmmPool,
        driftSubAccountId,
        legAMarketIndex,
        legBMarketIndex,
        triggerProbBps,
        maxDeltaDriftUsdcRaw,
        executed,
      });
    }
  }

  return out;
}
