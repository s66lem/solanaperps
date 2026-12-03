import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

interface RawCandle {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface CacheEntry {
  at: number;
  sourceLabel: string;
  poolAddress?: string;
  candles: RawCandle[];
}

const cache = new Map<string, CacheEntry>();

// Canonical Solana Mainnet DEX USDC pools (Orca Whirlpools for SOL & cbBTC, Solana DEX for WETH)
const SOLANA_POOLS: Record<string, { address: string; label: string }> = {
  "SOL-USD": {
    address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    label: "Solana DEX (Orca)",
  },
  "BTC-USD": {
    address: "HxA6SKW5qA4o12fjVgTpXdq2YnZ5Zv1s7SB4FFomsyLM",
    label: "Solana DEX (Orca)",
  },
  "ETH-USD": {
    address: "A59MtPWamLSFb4o6fLWprNAsmJbMSxQ3yKBoZcsXDCmk",
    label: "Solana DEX",
  },
};

const GECKO_TF: Record<string, { path: string; aggregate: number }> = {
  "15m": { path: "minute", aggregate: 15 },
  "1H": { path: "hour", aggregate: 1 },
  "4H": { path: "hour", aggregate: 4 },
};

const COINBASE_GRANULARITY: Record<string, number> = {
  "15m": 900,
  "1H": 3600,
  "4H": 21600,
};

async function fetchSolanaDexCandles(product: string, tf: string): Promise<RawCandle[] | null> {
  const pool = SOLANA_POOLS[product];
  const tfCfg = GECKO_TF[tf] ?? GECKO_TF["1H"];
  if (!pool) return null;

  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool.address}/ohlcv/${tfCfg.path}?aggregate=${tfCfg.aggregate}&limit=68`;
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "Taper-Terminal/1.0" },
    signal: AbortSignal.timeout(3500),
    cache: "no-store",
  });
  if (!res.ok) return null;
  const json = await res.json();
  const list: [number, number, number, number, number, number][] = json?.data?.attributes?.ohlcv_list || [];
  if (list.length < 20) return null;
  // GeckoTerminal returns newest-first [ts, open, high, low, close, volume]
  return list
    .slice(0, 68)
    .reverse()
    .map(([ts, open, high, low, close, volume]) => ({
      ts,
      open,
      high,
      low,
      close,
      volume,
    }));
}

async function fetchCoinbaseCandles(product: string, tf: string): Promise<RawCandle[] | null> {
  const granularity = COINBASE_GRANULARITY[tf] ?? 3600;
  const res = await fetch(
    `https://api.exchange.coinbase.com/products/${product}/candles?granularity=${granularity}`,
    {
      headers: { "User-Agent": "Taper-Terminal/1.0" },
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    }
  );
  if (!res.ok) return null;
  const rows: [number, number, number, number, number, number][] = await res.json();
  if (!Array.isArray(rows) || rows.length < 20) return null;
  // Coinbase returns newest-first [time, low, high, open, close, volume]
  return rows
    .slice(0, 68)
    .reverse()
    .map(([ts, low, high, open, close, volume]) => ({
      ts,
      open,
      high,
      low,
      close,
      volume,
    }));
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const product = searchParams.get("product") || "SOL-USD";
  const tf = searchParams.get("tf") || "1H";

  const safeProduct = SOLANA_POOLS[product] ? product : "SOL-USD";
  const key = `${safeProduct}:${tf}`;

  const cacheHeaders = {
    "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
  };

  const hit = cache.get(key);
  // 60s cache keeps Solana DEX (GeckoTerminal) well within rate limits while staying fresh
  if (hit && Date.now() - hit.at < 60_000) {
    return NextResponse.json(
      {
        product: safeProduct,
        tf,
        live: true,
        sourceLabel: hit.sourceLabel,
        poolAddress: hit.poolAddress,
        candles: hit.candles,
      },
      { headers: cacheHeaders }
    );
  }

  try {
    const solCandles = await fetchSolanaDexCandles(safeProduct, tf);
    if (solCandles && solCandles.length >= 20) {
      const entry: CacheEntry = {
        at: Date.now(),
        sourceLabel: SOLANA_POOLS[safeProduct].label,
        poolAddress: SOLANA_POOLS[safeProduct].address,
        candles: solCandles,
      };
      cache.set(key, entry);
      return NextResponse.json(
        {
          product: safeProduct,
          tf,
          live: true,
          sourceLabel: entry.sourceLabel,
          poolAddress: entry.poolAddress,
          candles: entry.candles,
        },
        { headers: cacheHeaders }
      );
    }
  } catch {
    // Fall through to spot index backup
  }

  try {
    const cbCandles = await fetchCoinbaseCandles(safeProduct, tf);
    if (cbCandles && cbCandles.length >= 20) {
      const entry: CacheEntry = {
        at: Date.now(),
        sourceLabel: "Coinbase Spot",
        candles: cbCandles,
      };
      cache.set(key, entry);
      return NextResponse.json(
        {
          product: safeProduct,
          tf,
          live: true,
          sourceLabel: entry.sourceLabel,
          candles: entry.candles,
        },
        { headers: cacheHeaders }
      );
    }
  } catch {
    // Return stale cache if available
  }

  if (hit) {
    return NextResponse.json(
      {
        product: safeProduct,
        tf,
        live: true,
        sourceLabel: hit.sourceLabel,
        poolAddress: hit.poolAddress,
        candles: hit.candles,
      },
      { headers: cacheHeaders }
    );
  }

  return NextResponse.json({
    product: safeProduct,
    tf,
    live: false,
    sourceLabel: "Spot OHLCV",
    candles: [],
  });
}
