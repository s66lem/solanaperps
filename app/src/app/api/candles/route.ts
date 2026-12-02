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

const cache = new Map<string, { at: number; candles: RawCandle[] }>();

const ALLOWED_PRODUCTS = new Set(["SOL-USD", "BTC-USD", "ETH-USD"]);
const GRANULARITY_MAP: Record<string, number> = {
  "15m": 900,
  "1H": 3600,
  "4H": 21600,
};

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const product = searchParams.get("product") || "SOL-USD";
  const tf = searchParams.get("tf") || "1H";

  const safeProduct = ALLOWED_PRODUCTS.has(product) ? product : "SOL-USD";
  const granularity = GRANULARITY_MAP[tf] ?? 3600;
  const key = `${safeProduct}:${granularity}`;

  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 20_000) {
    return NextResponse.json({ product: safeProduct, tf, live: true, candles: hit.candles });
  }

  try {
    const res = await fetch(
      `https://api.exchange.coinbase.com/products/${safeProduct}/candles?granularity=${granularity}`,
      {
        headers: { "User-Agent": "Taper-Terminal/1.0" },
        signal: AbortSignal.timeout(4000),
        cache: "no-store",
      }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows: [number, number, number, number, number, number][] = await res.json();
    // Coinbase returns newest-first [time, low, high, open, close, volume]
    const candles: RawCandle[] = rows
      .slice(0, 72)
      .reverse()
      .map(([ts, low, high, open, close, volume]) => ({
        ts,
        open,
        high,
        low,
        close,
        volume,
      }));
    cache.set(key, { at: Date.now(), candles });
    return NextResponse.json({ product: safeProduct, tf, live: true, candles });
  } catch {
    return NextResponse.json({ product: safeProduct, tf, live: false, candles: [] });
  }
}
