import { NextRequest, NextResponse } from "next/server";
import { Connection, PublicKey } from "@solana/web3.js";
import fs from "fs";
import path from "path";

export const dynamic = "force-dynamic";

const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
const USER_DISC = Buffer.from([159, 117, 95, 227, 239, 151, 58, 236]);
const DEFAULT_LIVE_MAINNET_TRADER = "2zgfKhpLV1YbBC9mRjwvduWnJ271aKamttc6xQgYcZkJ";

const MARKET_META: Record<number, { symbol: string; ticker: string }> = {
  0: { symbol: "SOL-PERP", ticker: "SOL" },
  1: { symbol: "BTC-PERP", ticker: "BTC" },
  2: { symbol: "ETH-PERP", ticker: "ETH" },
  3: { symbol: "APT-PERP", ticker: "APT" },
  4: { symbol: "1MBONK-PERP", ticker: "1MBONK" },
  5: { symbol: "POL-PERP", ticker: "POL" },
  6: { symbol: "ARB-PERP", ticker: "ARB" },
  7: { symbol: "DOGE-PERP", ticker: "DOGE" },
  8: { symbol: "BNB-PERP", ticker: "BNB" },
  9: { symbol: "SUI-PERP", ticker: "SUI" },
};

function readEnvLocal(): Record<string, string> {
  for (const p of [
    path.resolve(process.cwd(), "../.env.local"),
    path.resolve(process.cwd(), ".env.local"),
  ]) {
    if (fs.existsSync(p)) {
      const out: Record<string, string> = {};
      for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith("#")) continue;
        const eq = t.indexOf("=");
        if (eq > 0) out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
      }
      return out;
    }
  }
  return {};
}

export interface LiveMainnetDriftPosition {
  marketIndex: number;
  symbol: string;
  side: "Long" | "Short";
  baseSize: number;
  entryPrice: number;
  markPrice: number;
  notionalUsd: number;
  unrealizedPnlUsd: number;
  estLiqPrice: number;
  openOrders: number;
}

export interface LiveMainnetDriftPortfolio {
  cluster: "mainnet-beta";
  source: string;
  authority: string;
  userPda: string;
  accountName: string;
  delegate: string;
  hasCustomDelegate: boolean;
  collateralUsd: number;
  totalNotionalUsd: number;
  totalUnrealizedPnlUsd: number;
  effectiveLeverage: number;
  positions: LiveMainnetDriftPosition[];
  fetchedAt: number;
}

const cache = new Map<string, { at: number; data: LiveMainnetDriftPortfolio }>();

export async function GET(req: NextRequest) {
  try {
    const env = readEnvLocal();
    const rpcUrl =
      process.env.ORBITFLARE_RPC_URL ||
      env.ORBITFLARE_RPC_URL ||
      "https://api.mainnet-beta.solana.com";
    const usingOrbitFlare = Boolean(process.env.ORBITFLARE_RPC_URL || env.ORBITFLARE_RPC_URL);

    const { searchParams } = new URL(req.url);
    const ownerStr = (searchParams.get("owner") || DEFAULT_LIVE_MAINNET_TRADER).trim();
    const subAccountId = Math.max(0, Math.min(7, Number(searchParams.get("sub") || 0)));
    const cacheKey = `${ownerStr}:${subAccountId}`;
    const cacheHeaders = {
      "Cache-Control": "public, s-maxage=10, stale-while-revalidate=30",
    };

    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < 12_000) {
      return NextResponse.json(hit.data, { headers: cacheHeaders });
    }

    const ownerPk = new PublicKey(ownerStr);
    const subBuf = Buffer.alloc(2);
    subBuf.writeUInt16LE(subAccountId);
    const [derivedUserPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("user"), ownerPk.toBuffer(), subBuf],
      DRIFT_PROGRAM_ID
    );

    const conn = new Connection(rpcUrl, "confirmed");
    // Allow pasting EITHER an owner authority wallet OR a direct Drift User PDA!
    const [derivedInfo, directInfo, solMkt, btcMkt, ethMkt] = await conn.getMultipleAccountsInfo([
      derivedUserPda,
      ownerPk,
      PublicKey.findProgramAddressSync([Buffer.from("perp_market"), Buffer.from([0, 0])], DRIFT_PROGRAM_ID)[0],
      PublicKey.findProgramAddressSync([Buffer.from("perp_market"), Buffer.from([1, 0])], DRIFT_PROGRAM_ID)[0],
      PublicKey.findProgramAddressSync([Buffer.from("perp_market"), Buffer.from([2, 0])], DRIFT_PROGRAM_ID)[0],
    ]);

    const isDriftUser = (a: typeof derivedInfo) =>
      Boolean(a && a.owner.equals(DRIFT_PROGRAM_ID) && a.data.length >= 4376 && a.data.subarray(0, 8).equals(USER_DISC));

    const userAcct = isDriftUser(derivedInfo) ? derivedInfo : isDriftUser(directInfo) ? directInfo : null;
    const userPda = isDriftUser(derivedInfo) ? derivedUserPda.toBase58() : ownerPk.toBase58();

    const oraclePrices: Record<number, number> = {
      0: solMkt && solMkt.data.length >= 80 ? Number(solMkt.data.readBigInt64LE(72)) / 1e6 : 80,
      1: btcMkt && btcMkt.data.length >= 80 ? Number(btcMkt.data.readBigInt64LE(72)) / 1e6 : 69000,
      2: ethMkt && ethMkt.data.length >= 80 ? Number(ethMkt.data.readBigInt64LE(72)) / 1e6 : 2100,
    };

    if (!userAcct) {
      return NextResponse.json(
        { error: `No active Drift Protocol v2 Mainnet subaccount found for ${ownerStr.slice(0, 8)}…` },
        { status: 404 }
      );
    }

    const d = userAcct.data;
    const authority = new PublicKey(d.subarray(8, 40)).toBase58();
    const delegate = new PublicKey(d.subarray(40, 72)).toBase58();
    const accountName = d.subarray(72, 104).toString("utf8").replace(/\0/g, "").trim() || "Main Account";

    // Decode Spot Deposits/Borrows for collateral estimate
    let collateralUsd = 0;
    for (let i = 0; i < 8; i++) {
      const off = 104 + i * 40;
      const scaled = Number(d.readBigUInt64LE(off)) / 1e9;
      if (scaled <= 0) continue;
      const mkt = d.readUInt16LE(off + 32);
      const isDeposit = d[off + 34] === 0;
      // Spot 0 = USDC ($1), Spot 1 = SOL, Spot 19 = USDe/USD stable ($1)
      const spotPrice = mkt === 1 ? oraclePrices[0] : mkt === 3 ? oraclePrices[1] : mkt === 4 ? oraclePrices[2] : 1;
      collateralUsd += (isDeposit ? 1 : -1) * scaled * spotPrice;
    }
    collateralUsd = Math.max(0, Number(collateralUsd.toFixed(2)));

    const rawPositions: Array<{
      marketIndex: number;
      base: number;
      entryUsdAbs: number;
      quoteUsd: number;
      openOrders: number;
    }> = [];
    for (let i = 0; i < 8; i++) {
      const off = 424 + i * 96;
      const base = Number(d.readBigInt64LE(off + 8)) / 1e9;
      if (Math.abs(base) < 1e-6) continue;
      const quoteUsd = Number(d.readBigInt64LE(off + 16)) / 1e6;
      const entryUsdAbs = Math.abs(Number(d.readBigInt64LE(off + 24)) / 1e6);
      const marketIndex = d.readUInt16LE(off + 92);
      const openOrders = d[off + 94];
      rawPositions.push({ marketIndex, base, entryUsdAbs, quoteUsd, openOrders });
    }

    const totalNotionalPre = rawPositions.reduce((s, p) => {
      const px = oraclePrices[p.marketIndex] || (Math.abs(p.base) > 0 ? p.entryUsdAbs / Math.abs(p.base) : 0);
      return s + Math.abs(p.base) * px;
    }, 0);

    const positions: LiveMainnetDriftPosition[] = rawPositions.map((p) => {
      const absBase = Math.abs(p.base);
      const side: "Long" | "Short" = p.base > 0 ? "Long" : "Short";
      const entryPrice = absBase > 0 ? p.entryUsdAbs / absBase : 0;
      const markPrice = oraclePrices[p.marketIndex] || entryPrice;
      const notionalUsd = absBase * markPrice;
      const unrealizedPnlUsd = (markPrice - entryPrice) * p.base;
      const equityShare =
        totalNotionalPre > 0 ? Math.max(notionalUsd * 0.12, (collateralUsd + unrealizedPnlUsd) * (notionalUsd / totalNotionalPre)) : 0;
      const maintMargin = notionalUsd * 0.05;
      const bufferPerUnit = absBase > 0 ? Math.max(0, equityShare - maintMargin) / absBase : 0;
      const estLiqPrice =
        side === "Long"
          ? Math.max(0.01, markPrice - bufferPerUnit)
          : markPrice + bufferPerUnit;

      return {
        marketIndex: p.marketIndex,
        symbol: MARKET_META[p.marketIndex]?.symbol ?? `PERP-#${p.marketIndex}`,
        side,
        baseSize: Number(absBase.toFixed(4)),
        entryPrice: Number(entryPrice.toFixed(entryPrice > 100 ? 2 : 4)),
        markPrice: Number(markPrice.toFixed(markPrice > 100 ? 2 : 4)),
        notionalUsd: Number(notionalUsd.toFixed(2)),
        unrealizedPnlUsd: Number(unrealizedPnlUsd.toFixed(2)),
        estLiqPrice: Number(estLiqPrice.toFixed(estLiqPrice > 100 ? 2 : 4)),
        openOrders: p.openOrders,
      };
    });

    const totalNotionalUsd = Number(positions.reduce((s, p) => s + p.notionalUsd, 0).toFixed(2));
    const totalUnrealizedPnlUsd = Number(positions.reduce((s, p) => s + p.unrealizedPnlUsd, 0).toFixed(2));
    const equity = Math.max(1, collateralUsd + totalUnrealizedPnlUsd);

    const payload: LiveMainnetDriftPortfolio = {
      cluster: "mainnet-beta",
      source: usingOrbitFlare ? "OrbitFlare Mainnet RPC (Drift v2 Live)" : "Solana Mainnet RPC (Drift v2 Live)",
      authority,
      userPda,
      accountName,
      delegate,
      hasCustomDelegate: delegate !== PublicKey.default.toBase58(),
      collateralUsd,
      totalNotionalUsd,
      totalUnrealizedPnlUsd,
      effectiveLeverage: Number((totalNotionalUsd / equity).toFixed(2)),
      positions,
      fetchedAt: Date.now(),
    };

    cache.set(cacheKey, { at: Date.now(), data: payload });
    return NextResponse.json(payload, { headers: cacheHeaders });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to read live Drift Mainnet portfolio" },
      { status: 400 }
    );
  }
}
