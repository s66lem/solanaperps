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
const inflight = new Map<string, Promise<CacheEntry | null>>();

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
  const rawTf = searchParams.get("tf") || "1H";
  const tf = GECKO_TF[rawTf] ? rawTf : "1H";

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

  let pending = inflight.get(key);
  if (!pending) {
    pending = (async (): Promise<CacheEntry | null> => {
      // Resolve on the first valid series: start Solana DEX immediately and hedge with Coinbase after 900ms
      const dexPromise = fetchSolanaDexCandles(safeProduct, tf)
        .then((candles) =>
          candles && candles.length >= 20
            ? ({
                at: Date.now(),
                sourceLabel: SOLANA_POOLS[safeProduct].label,
                poolAddress: SOLANA_POOLS[safeProduct].address,
                candles,
              } as CacheEntry)
            : null
        )
        .catch(() => null);

      const result = await new Promise<CacheEntry | null>((resolve) => {
        let settled = false;
        let dexDone = false;
        let cbDone = false;
        let cbStarted = false;

        const finish = (entry: CacheEntry | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(hedgeTimer);
          resolve(entry);
        };

        const startCb = () => {
          if (cbStarted || settled) return;
          cbStarted = true;
          fetchCoinbaseCandles(safeProduct, tf)
            .then((candles) => {
              cbDone = true;
              if (candles && candles.length >= 20) {
                finish({ at: Date.now(), sourceLabel: "Coinbase Spot", candles });
              } else if (dexDone) {
                finish(null);
              }
            })
            .catch(() => {
              cbDone = true;
              if (dexDone) finish(null);
            });
        };

        const hedgeTimer = setTimeout(startCb, 900);

        dexPromise.then((res) => {
          dexDone = true;
          if (res) {
            finish(res);
          } else if (cbDone) {
            finish(null);
          } else {
            startCb();
          }
        });
      });

      if (result) {
        cache.set(key, result);
        return result;
      }
      return null;
    })().finally(() => {
      inflight.delete(key);
    });
    inflight.set(key, pending);
  }

  const fresh = await pending;
  if (fresh) {
    return NextResponse.json(
      {
        product: safeProduct,
        tf,
        live: true,
        sourceLabel: fresh.sourceLabel,
        poolAddress: fresh.poolAddress,
        candles: fresh.candles,
      },
      { headers: cacheHeaders }
    );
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
