import { AccountMeta, PublicKey } from "@solana/web3.js";

export interface DlobMakerRoute {
  makerUser: PublicKey;
  makerUserStats: PublicKey;
  limitPriceUsd: number;
  baseSize: number;
}

const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");

/** Derive Drift v2 UserStats PDA for a maker authority pubkey. */
export function deriveDriftUserStatsPda(authority: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("user_stats"), authority.toBuffer()],
    DRIFT_PROGRAM_ID
  )[0];
}

/**
 * Fetches resting makers from Drift's DLOB API (`https://dlob.drift.trade/l2`)
 * and returns ordered `remaining_accounts` metas (maker User + UserStats) for
 * atomic maker-routed `place_and_take_perp_order` CPI fills.
 * Fails soft to `[]` (vAMM fallback) if DLOB is unavailable or empty.
 */
export async function fetchDlobMakerAccounts(params: {
  marketName: string;
  sideToHit: "bids" | "asks";
  maxMakers?: number;
  dlobBaseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ makers: DlobMakerRoute[]; remainingAccounts: AccountMeta[] }> {
  const {
    marketName,
    sideToHit,
    maxMakers = 2,
    dlobBaseUrl = "https://dlob.drift.trade",
    fetchImpl = fetch,
  } = params;

  try {
    const url = `${dlobBaseUrl}/l2?marketName=${encodeURIComponent(marketName)}&depth=10&includeVamm=false`;
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return { makers: [], remainingAccounts: [] };
    const json = (await res.json()) as Record<string, any>;
    const levels: any[] = Array.isArray(json?.[sideToHit]) ? json[sideToHit] : [];

    const makers: DlobMakerRoute[] = [];
    const seen = new Set<string>();

    for (const lvl of levels) {
      const sources: any[] = Array.isArray(lvl?.sources) ? lvl.sources : [lvl];
      for (const s of sources) {
        const userStr = s?.user || s?.maker || s?.userAccount;
        const authStr = s?.authority || s?.makerAuthority;
        if (!userStr || seen.has(userStr)) continue;
        try {
          const makerUser = new PublicKey(userStr);
          const makerUserStats = authStr
            ? deriveDriftUserStatsPda(new PublicKey(authStr))
            : s?.userStats
            ? new PublicKey(s.userStats)
            : deriveDriftUserStatsPda(makerUser);
          seen.add(userStr);
          makers.push({
            makerUser,
            makerUserStats,
            limitPriceUsd: Number(lvl?.price || 0) / 1e6,
            baseSize: Number(lvl?.size || 0) / 1e9,
          });
          if (makers.length >= maxMakers) break;
        } catch {
          // skip malformed pubkey
        }
      }
      if (makers.length >= maxMakers) break;
    }

    const remainingAccounts: AccountMeta[] = makers.flatMap((m) => [
      { pubkey: m.makerUser, isSigner: false, isWritable: true },
      { pubkey: m.makerUserStats, isSigner: false, isWritable: true },
    ]);

    return { makers, remainingAccounts };
  } catch {
    return { makers: [], remainingAccounts: [] };
  }
}
