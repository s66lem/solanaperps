import { NextRequest, NextResponse } from "next/server";
import { Connection, PublicKey } from "@solana/web3.js";

export const dynamic = "force-dynamic";

const DEVNET_RPC = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
const POLICY_GUARDIAN_PROGRAM_ID = new PublicKey("EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc");
const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
const DEFAULT_OWNER = "93enfoHfoKS8Ap8vkpd89Hv36q71ZdBo7yybwJ2zbVyu";

export interface DecodedOnChainPolicy {
  pubkey: string;
  owner: string;
  keeper: string;
  driftUser: string;
  subAccountId: number;
  perpMarketIndex: number;
  trancheId: number;
  pmAmmPool: string;
  triggerDirection: "AboveOrEqual" | "BelowOrEqual";
  triggerProbPct: number;
  minCollateralUsdg: number;
  minDepthUsdg: number;
  maxReduceBase: number;
  maxSlippageBps: number;
  minArmSlots: number;
  armedSlot: number;
  active: boolean;
  executed: boolean;
  permissionless: boolean;
  crankBountySol: number;
  cancelRestingOrders: boolean;
  isCopula: boolean;
  copulaCorrBps: number;
}

const POLICY_DISC = Buffer.from([162, 197, 49, 149, 67, 19, 145, 78]);

function decodePolicyAccount(pubkey: string, data: Buffer): DecodedOnChainPolicy | null {
  if (data.length < 236 || !data.subarray(0, 8).equals(POLICY_DISC)) return null;
  const owner = new PublicKey(data.subarray(8, 40)).toBase58();
  const keeper = new PublicKey(data.subarray(40, 72)).toBase58();
  const driftUser = new PublicKey(data.subarray(72, 104)).toBase58();
  const subAccountId = data.readUInt16LE(104);
  const perpMarketIndex = data.readUInt16LE(106);
  const trancheId = data[108];
  const pmAmmPool = new PublicKey(data.subarray(109, 141)).toBase58();
  const triggerDirection = data[141] === 0 ? "AboveOrEqual" : "BelowOrEqual";
  const triggerProbPct = data.readUInt16LE(142) / 100;
  const minCollateralUsdg = Number(data.readBigUInt64LE(144)) / 1e6;
  const minDepthUsdg = Number(data.readBigUInt64LE(152)) / 1e6;
  const maxReduceBase = Number(data.readBigUInt64LE(162)) / 1e9;
  const maxSlippageBps = data.readUInt16LE(172);
  const minArmSlots = Number(data.readBigUInt64LE(190));
  const armedSlot = Number(data.readBigUInt64LE(198));
  const active = data[214] !== 0;
  const executed = data[215] !== 0;

  // V2 fields appended at offsets 236..287 (backward-compatible with V1 236-byte PDAs)
  const hasV2 = data.length >= 287;
  const crankBountySol = hasV2 ? Number(data.readBigUInt64LE(236)) / 1e9 : 0;
  const cancelRestingOrders = hasV2 ? data[244] !== 0 : false;
  const secondaryPool = hasV2 ? new PublicKey(data.subarray(245, 277)).toBase58() : PublicKey.default.toBase58();
  const copulaCorrBps = hasV2 ? data.readInt16LE(277) : 0;

  return {
    pubkey,
    owner,
    keeper,
    driftUser,
    subAccountId,
    perpMarketIndex,
    trancheId,
    pmAmmPool,
    triggerDirection,
    triggerProbPct,
    minCollateralUsdg,
    minDepthUsdg,
    maxReduceBase,
    maxSlippageBps,
    minArmSlots,
    armedSlot,
    active,
    executed,
    permissionless: keeper === PublicKey.default.toBase58(),
    crankBountySol,
    cancelRestingOrders,
    isCopula: secondaryPool !== PublicKey.default.toBase58(),
    copulaCorrBps,
  };
}

let cachedPayload: { key: string; ts: number; data: unknown } | null = null;

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const ownerStr = searchParams.get("owner") || DEFAULT_OWNER;
    const ownerPk = new PublicKey(ownerStr);

    if (cachedPayload && cachedPayload.key === ownerStr && Date.now() - cachedPayload.ts < 15_000) {
      return NextResponse.json(cachedPayload.data);
    }

    const conn = new Connection(DEVNET_RPC, "confirmed");
    const subBuf = Buffer.alloc(2);
    subBuf.writeUInt16LE(0);
    const [driftUserPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("user"), ownerPk.toBuffer(), subBuf],
      DRIFT_PROGRAM_ID
    );
    const [expectedDelegatePda] = PublicKey.findProgramAddressSync(
      [Buffer.from("delegate"), ownerPk.toBuffer(), subBuf],
      POLICY_GUARDIAN_PROGRAM_ID
    );

    const [driftInfo, rawPolicies] = await Promise.all([
      conn.getAccountInfo(driftUserPda),
      conn.getProgramAccounts(POLICY_GUARDIAN_PROGRAM_ID, {
        filters: [{ memcmp: { offset: 8, bytes: ownerPk.toBase58() } }],
      }),
    ]);

    const onChainDelegate =
      driftInfo && driftInfo.data.length >= 72
        ? new PublicKey(driftInfo.data.subarray(40, 72)).toBase58()
        : null;

    const policies: DecodedOnChainPolicy[] = rawPolicies
      .map((a) => decodePolicyAccount(a.pubkey.toBase58(), a.account.data))
      .filter((p): p is DecodedOnChainPolicy => p !== null)
      .sort((a, b) => a.trancheId - b.trancheId);

    const payload = {
      cluster: "devnet",
      programId: POLICY_GUARDIAN_PROGRAM_ID.toBase58(),
      owner: ownerPk.toBase58(),
      driftUserPda: driftUserPda.toBase58(),
      driftUserInitialized: Boolean(driftInfo && driftInfo.data.length >= 4376),
      expectedDelegatePda: expectedDelegatePda.toBase58(),
      onChainDelegate,
      delegateBound: onChainDelegate === expectedDelegatePda.toBase58(),
      activePoliciesCount: policies.filter((p) => p.active && !p.executed).length,
      policies,
      fetchedAt: Date.now(),
    };

    cachedPayload = { key: ownerStr, ts: Date.now(), data: payload };
    return NextResponse.json(payload);
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to fetch live Devnet state" },
      { status: 400 }
    );
  }
}
