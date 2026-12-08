import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

interface LiveDevnetPoolEntry {
  pubkey: string;
  market: string;
  title: string;
  probYes: number;
  executableDepthUsdg: number;
  totalCollateralUsdg: number;
  isDynamic: boolean;
}

let cachedPools: { at: number; items: LiveDevnetPoolEntry[] } | null = null;
let cachedPolymarket: { at: number; probYes: number; title: string; live: boolean } | null = null;
let cachedPrimaryReserves: { yesPk: string; noPk: string } | null = null;
let cachedTelemetry: { at: number; payload: Record<string, unknown> } | null = null;
let inflightTelemetry: Promise<Record<string, unknown>> | null = null;

function readEnvLocal(): Record<string, string> {
  try {
    const candidates = [
      path.resolve(process.cwd(), "../.env.local"),
      path.resolve(process.cwd(), ".env.local"),
    ];
    for (const p of candidates) {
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
  } catch {
    // Serverless / Cloudflare Workers runtime uses process.env directly
  }
  return {};
}

async function rpcCall(url: string, method: string, params: unknown[] = []) {
  const t0 = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(4000),
    cache: "no-store",
  });
  const json = await res.json();
  return { result: json.result, latencyMs: Math.round(performance.now() - t0) };
}

function readU128LE(buf: Buffer, offset: number): bigint {
  return buf.readBigUInt64LE(offset) + (buf.readBigUInt64LE(offset + 8) << 64n);
}

function gaussianCdf(z: number): number {
  if (z < -8) return 0;
  if (z > 8) return 1;
  const neg = z < 0;
  const x = Math.abs(z);
  const t = 1 / (1 + 0.2316419 * x);
  const poly =
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const pdf = Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  const tail = Math.min(1, Math.max(0, pdf * poly));
  return neg ? tail : 1 - tail;
}

export async function GET() {
  const headers = {
    "Cache-Control": "public, s-maxage=10, stale-while-revalidate=30",
  };
  if (cachedTelemetry && Date.now() - cachedTelemetry.at < 3_000) {
    return NextResponse.json(cachedTelemetry.payload, { headers });
  }
  if (!inflightTelemetry) {
    inflightTelemetry = buildTelemetryPayload().finally(() => {
      inflightTelemetry = null;
    });
  }
  const payload = await inflightTelemetry;
  cachedTelemetry = { at: Date.now(), payload };
  return NextResponse.json(payload, { headers });
}

async function buildTelemetryPayload(): Promise<Record<string, unknown>> {
  const env = readEnvLocal();
  const orbitflareUrl =
    process.env.ORBITFLARE_RPC_URL ||
    env.ORBITFLARE_RPC_URL ||
    process.env.MAINNET_READONLY_RPC_URL ||
    env.MAINNET_READONLY_RPC_URL ||
    "https://solana-rpc.publicnode.com";
  const devnetUrl = process.env.SOLANA_RPC_URL || env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
  const usingOrbitFlare = /orbitflare/i.test(orbitflareUrl);

  const mainnetAccounts = [
    "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE", // Pyth SOL/USD
    "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo", // Pyth BTC/USD
    "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC", // Pyth ETH/USD
    "8UJgxaiQx5nTrdDgph5FiahMmzduuLTLf5WmsPegYA6W", // Drift SOL-PERP
    "2UZMvVTBQR9yWxrEdzEQzXWE61bUjqQ5VpJAGqVb3B19", // Drift BTC-PERP
    "25Eax9W8SA3wpCQFhJEGyHhQ2NDHEshZEDzyMNtthR8D", // Drift ETH-PERP
  ];

  const fetchMainnet = async () => {
    let slot = 0;
    let feedLatencyMs = 45;
    let solPriceUsd = 72.14;
    let btcPriceUsd = 59751.82;
    let ethPriceUsd = 1700.64;
    let orbitflareOk = false;
    const driftFunding: Record<
      "SOL" | "BTC" | "ETH",
      { funding1hPct: number; fundingAprPct: number; basisBps: number; live: boolean }
    > = {
      SOL: { funding1hPct: 0.0042, fundingAprPct: 3.7, basisBps: 10, live: false },
      BTC: { funding1hPct: 0.0031, fundingAprPct: 2.7, basisBps: 7, live: false },
      ETH: { funding1hPct: 0.0025, fundingAprPct: 2.2, basisBps: 6, live: false },
    };
    try {
      const acctResp = await rpcCall(orbitflareUrl, "getMultipleAccounts", [
        mainnetAccounts,
        { encoding: "base64", commitment: "confirmed" },
      ]);
      const ctxSlot = acctResp.result?.context?.slot;
      if (typeof ctxSlot === "number") {
        slot = ctxSlot;
        feedLatencyMs = acctResp.latencyMs;
        orbitflareOk = true;
      }
      const vals = acctResp.result?.value || [];
      const parsePythPrice = (entry: any, fallback: number) => {
        if (!entry?.data?.[0]) return fallback;
        const buf = Buffer.from(entry.data[0], "base64");
        if (buf.length < 96) return fallback;
        const raw = Number(buf.readBigInt64LE(73));
        const expo = buf.readInt32LE(89);
        const p = raw * Math.pow(10, expo);
        return Number.isFinite(p) && p > 0 ? Number(p.toFixed(2)) : fallback;
      };
      const parseDriftFunding = (
        entry: any,
        fallback: { funding1hPct: number; fundingAprPct: number; basisBps: number; live: boolean }
      ) => {
        if (!entry?.data?.[0]) return fallback;
        const buf = Buffer.from(entry.data[0], "base64");
        if (buf.length < 808) return fallback;
        const oracleTwap = Number(buf.readBigInt64LE(720)) / 1e6;
        const markTwap = Number(buf.readBigInt64LE(752)) / 1e6;
        if (!(oracleTwap > 0 && markTwap > 0)) return fallback;
        const premium = (markTwap - oracleTwap) / oracleTwap;
        const funding1hPct = (premium / 24) * 100;
        const fundingAprPct = funding1hPct * 24 * 365;
        const basisBps = Math.round(premium * 10_000);
        return {
          funding1hPct: Number(funding1hPct.toFixed(4)),
          fundingAprPct: Number(fundingAprPct.toFixed(1)),
          basisBps,
          live: true,
        };
      };
      solPriceUsd = parsePythPrice(vals[0], solPriceUsd);
      btcPriceUsd = parsePythPrice(vals[1], btcPriceUsd);
      ethPriceUsd = parsePythPrice(vals[2], ethPriceUsd);
      driftFunding.SOL = parseDriftFunding(vals[3], driftFunding.SOL);
      driftFunding.BTC = parseDriftFunding(vals[4], driftFunding.BTC);
      driftFunding.ETH = parseDriftFunding(vals[5], driftFunding.ETH);
    } catch {
      // non-fatal
    }
    if (!orbitflareOk) {
      try {
        const fetchCb = async (pair: string, fb: number) => {
          const r = await fetch(`https://api.exchange.coinbase.com/products/${pair}/ticker`, {
            headers: { "User-Agent": "taper-terminal/1.0" },
            signal: AbortSignal.timeout(3500),
          });
          if (!r.ok) return fb;
          const j = (await r.json()) as { price?: string };
          const p = Number(j.price);
          return Number.isFinite(p) && p > 0 ? Number(p.toFixed(2)) : fb;
        };
        [solPriceUsd, btcPriceUsd, ethPriceUsd] = await Promise.all([
          fetchCb("SOL-USD", solPriceUsd),
          fetchCb("BTC-USD", btcPriceUsd),
          fetchCb("ETH-USD", ethPriceUsd),
        ]);
      } catch {
        // non-fatal
      }
    }
    return { slot, feedLatencyMs, solPriceUsd, btcPriceUsd, ethPriceUsd, orbitflareOk, driftFunding };
  };

  const fetchPrimaryPool = async () => {
    const fallback = {
      pubkey: "4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut",
      probYes: 0.785,
      executableDepthUsdg: 435.0,
      totalCollateralUsdg: 2500,
      live: false,
    };
    try {
      if (cachedPrimaryReserves) {
        const resp = await rpcCall(devnetUrl, "getMultipleAccounts", [
          [fallback.pubkey, cachedPrimaryReserves.yesPk, cachedPrimaryReserves.noPk],
          { encoding: "base64" },
        ]);
        const vals = resp.result?.value || [];
        if (vals[0]?.data?.[0] && vals[1]?.data?.[0] && vals[2]?.data?.[0]) {
          const buf = Buffer.from(vals[0].data[0], "base64");
          const L = Number(readU128LE(buf, 168)) / 1e18;
          const totalColl = Number(buf.readBigUInt64LE(217)) / 1e6;
          if (L > 0) {
            const x = Number(Buffer.from(vals[1].data[0], "base64").readBigUInt64LE(64)) / 1e6;
            const y = Number(Buffer.from(vals[2].data[0], "base64").readBigUInt64LE(64)) / 1e6;
            const z = (y - x) / L;
            const p = gaussianCdf(z);
            const depth = L * (Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI));
            return {
              pubkey: fallback.pubkey,
              probYes: Number(p.toFixed(4)),
              executableDepthUsdg: Number(depth.toFixed(2)),
              totalCollateralUsdg: totalColl,
              live: true,
            };
          }
        }
      }
      const poolResp = await rpcCall(devnetUrl, "getAccountInfo", [
        fallback.pubkey,
        { encoding: "base64" },
      ]);
      if (poolResp.result?.value?.data?.[0]) {
        const buf = Buffer.from(poolResp.result.value.data[0], "base64");
        if (buf.length >= 228) {
          const L = Number(readU128LE(buf, 168)) / 1e18;
          const totalColl = Number(buf.readBigUInt64LE(217)) / 1e6;
          const { PublicKey } = await import("@solana/web3.js");
          const yesPk = new PublicKey(buf.subarray(40, 72)).toBase58();
          const noPk = new PublicKey(buf.subarray(72, 104)).toBase58();
          cachedPrimaryReserves = { yesPk, noPk };
          const resResp = await rpcCall(devnetUrl, "getMultipleAccounts", [
            [yesPk, noPk],
            { encoding: "base64" },
          ]);
          const rVals = resResp.result?.value || [];
          if (rVals[0]?.data?.[0] && rVals[1]?.data?.[0] && L > 0) {
            const x = Number(Buffer.from(rVals[0].data[0], "base64").readBigUInt64LE(64)) / 1e6;
            const y = Number(Buffer.from(rVals[1].data[0], "base64").readBigUInt64LE(64)) / 1e6;
            const z = (y - x) / L;
            const p = gaussianCdf(z);
            const depth = L * (Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI));
            return {
              pubkey: fallback.pubkey,
              probYes: Number(p.toFixed(4)),
              executableDepthUsdg: Number(depth.toFixed(2)),
              totalCollateralUsdg: totalColl,
              live: true,
            };
          }
        }
      }
    } catch {
      // non-fatal
    }
    return fallback;
  };

  const fetchPoolCatalog = async (): Promise<LiveDevnetPoolEntry[]> => {
    if (cachedPools && Date.now() - cachedPools.at <= 30_000) {
      return cachedPools.items;
    }
    try {
      const { PublicKey } = await import("@solana/web3.js");
      const poolsResp = await rpcCall(devnetUrl, "getProgramAccounts", [
        "EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV",
        { encoding: "base64", filters: [{ dataSize: 228 }] },
      ]);
      const rawPools = (poolsResp.result || [])
        .map((item: any) => {
          const buf = Buffer.from(item.account.data[0], "base64");
          return {
            pubkey: String(item.pubkey),
            market: new PublicKey(buf.subarray(8, 40)).toBase58(),
            yesReserve: new PublicKey(buf.subarray(40, 72)).toBase58(),
            noReserve: new PublicKey(buf.subarray(72, 104)).toBase58(),
            L: Number(readU128LE(buf, 168)) / 1e18,
            totalCollateralUsdg: Number(buf.readBigUInt64LE(217)) / 1e6,
            isDynamic: buf[216] !== 0,
          };
        })
        .filter((p: any) => p.L > 0 && p.totalCollateralUsdg >= 100)
        .sort((a: any, b: any) => b.totalCollateralUsdg - a.totalCollateralUsdg)
        .slice(0, 6);

      if (rawPools.length > 0) {
        const [mktResp, resResp] = await Promise.all([
          rpcCall(devnetUrl, "getMultipleAccounts", [
            rawPools.map((p: any) => p.market),
            { encoding: "base64" },
          ]),
          rpcCall(devnetUrl, "getMultipleAccounts", [
            rawPools.flatMap((p: any) => [p.yesReserve, p.noReserve]),
            { encoding: "base64" },
          ]),
        ]);
        const mVals = mktResp.result?.value || [];
        const rVals = resResp.result?.value || [];
        const items: LiveDevnetPoolEntry[] = rawPools.map((p: any, i: number) => {
          let title = `PREDICT Pool ${p.pubkey.slice(0, 6)}…`;
          if (mVals[i]?.data?.[0]) {
            const mb = Buffer.from(mVals[i].data[0], "base64");
            if (mb.length >= 159) {
              const len = mb.readUInt32LE(155);
              if (len > 0 && 159 + len <= mb.length) {
                title = mb.subarray(159, 159 + len).toString("utf8");
              }
            }
          }
          let probYes = 0.5;
          let depth = p.L * 0.3989;
          const yr = rVals[i * 2];
          const nr = rVals[i * 2 + 1];
          if (yr?.data?.[0] && nr?.data?.[0]) {
            const x = Number(Buffer.from(yr.data[0], "base64").readBigUInt64LE(64)) / 1e6;
            const y = Number(Buffer.from(nr.data[0], "base64").readBigUInt64LE(64)) / 1e6;
            const z = (y - x) / p.L;
            probYes = gaussianCdf(z);
            depth = p.L * (Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI));
          }
          return {
            pubkey: p.pubkey,
            market: p.market,
            title,
            probYes: Number(probYes.toFixed(4)),
            executableDepthUsdg: Number(depth.toFixed(2)),
            totalCollateralUsdg: p.totalCollateralUsdg,
            isDynamic: p.isDynamic,
          };
        });
        cachedPools = { at: Date.now(), items };
        return items;
      }
    } catch {
      // non-fatal
    }
    return cachedPools?.items ?? [];
  };

  const fetchPolymarket = async () => {
    if (cachedPolymarket && Date.now() - cachedPolymarket.at <= 60_000) {
      return cachedPolymarket;
    }
    const fallback = cachedPolymarket ?? {
      at: 0,
      probYes: 0.68,
      title: "Fed holds rates steady",
      live: false,
    };
    try {
      const pmRes = await fetch(
        "https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=25&order=volume24hr&ascending=false",
        { signal: AbortSignal.timeout(2500), cache: "no-store" }
      );
      if (pmRes.ok) {
        const list = (await pmRes.json()) as any[];
        const parseYes = (m: any) => {
          try {
            const prices = JSON.parse(m?.outcomePrices || "[]");
            const p = Number(prices[0]);
            return Number.isFinite(p) ? p : NaN;
          } catch {
            return NaN;
          }
        };
        const isBalanced = (m: any) => {
          const p = parseYes(m);
          return Number.isFinite(p) && p >= 0.08 && p <= 0.92;
        };
        const match =
          list.find((m) => isBalanced(m) && /fed|fomc|interest rate|cpi|recession|bitcoin|solana/i.test(String(m?.question || ""))) ||
          list.find((m) => isBalanced(m)) ||
          list.find((m) => {
            const p = parseYes(m);
            return Number.isFinite(p) && p > 0.01 && p < 0.99;
          });
        if (match) {
          const p = parseYes(match);
          if (Number.isFinite(p) && p > 0.01 && p < 0.99) {
            const fresh = {
              at: Date.now(),
              probYes: Number(p.toFixed(4)),
              title: String(match.question || "Polymarket Macro Reference").trim(),
              live: true,
            };
            cachedPolymarket = fresh;
            return fresh;
          }
        }
      }
    } catch {
      // non-fatal fallback
    }
    return fallback;
  };

  const [mainnet, primaryPool, devnetPools, polymarketRef] = await Promise.all([
    fetchMainnet(),
    fetchPrimaryPool(),
    fetchPoolCatalog(),
    fetchPolymarket(),
  ]);

  let devnetPool = primaryPool;
  if (devnetPools.length > 0 && !devnetPool.live) {
    devnetPool = {
      pubkey: devnetPools[0].pubkey,
      probYes: devnetPools[0].probYes,
      executableDepthUsdg: devnetPools[0].executableDepthUsdg,
      totalCollateralUsdg: devnetPools[0].totalCollateralUsdg,
      live: true,
    };
  }

  return {
    provider: usingOrbitFlare ? "OrbitFlare Mainnet" : "Public Mainnet RPC",
    orbitflareOk: mainnet.orbitflareOk,
    slot: mainnet.slot,
    feedLatencyMs: mainnet.feedLatencyMs,
    markets: {
      SOL: mainnet.solPriceUsd,
      BTC: mainnet.btcPriceUsd,
      ETH: mainnet.ethPriceUsd,
    },
    driftFunding: mainnet.driftFunding,
    devnetPool,
    devnetPools,
    polymarketRef: {
      probYes: polymarketRef.probYes,
      title: polymarketRef.title,
      live: polymarketRef.live,
    },
    policyGuardianProgramId: "EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc",
    pmAmmProgramId: "EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV",
    driftProgramId: "dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH",
    timestamp: Date.now(),
  };
}
