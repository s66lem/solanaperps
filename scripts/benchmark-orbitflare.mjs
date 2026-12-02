/**
 * Empirical OrbitFlare Mainnet RPC/WebSocket + Devnet PREDICT pm-AMM Benchmark
 * Measures real p50/p95/max latencies without exposing any API keys.
 */

import fs from "node:fs";
import path from "node:path";
import { PublicKey } from "@solana/web3.js";

function loadEnvLocal() {
  const p = path.resolve(process.cwd(), ".env.local");
  const out = {};
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq > 0) out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
    }
  }
  return out;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function gaussianCdf(z) {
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

function readU128LE(buf, offset) {
  return buf.readBigUInt64LE(offset) + (buf.readBigUInt64LE(offset + 8) << 64n);
}

async function rpc(url, method, params = []) {
  const t0 = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json();
  return { result: json.result, ms: performance.now() - t0 };
}

async function main() {
  const env = loadEnvLocal();
  const rpcUrl = process.env.ORBITFLARE_RPC_URL || env.ORBITFLARE_RPC_URL;
  const wsUrl = process.env.ORBITFLARE_WS_URL || env.ORBITFLARE_WS_URL;
  const devnetUrl = process.env.SOLANA_RPC_URL || env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
  if (!rpcUrl || !wsUrl) {
    throw new Error("Missing ORBITFLARE_RPC_URL / ORBITFLARE_WS_URL in .env.local");
  }

  console.log("=== 1. OrbitFlare Mainnet HTTP RPC Benchmark (20x getMultipleAccounts on Drift SOL/BTC/ETH PerpMarkets) ===");
  const driftMarkets = [
    "8UJgxaiQx5nTrdDgph5FiahMmzduuLTLf5WmsPegYA6W",
    "2UZMvVTBQR9yWxrEdzEQzXWE61bUjqQ5VpJAGqVb3B19",
    "25Eax9W8SA3wpCQFhJEGyHhQ2NDHEshZEDzyMNtthR8D",
  ];
  // Warmup
  await rpc(rpcUrl, "getMultipleAccounts", [driftMarkets, { encoding: "base64" }]);
  const httpSamples = [];
  let lastPrices = {};
  for (let i = 0; i < 20; i++) {
    const r = await rpc(rpcUrl, "getMultipleAccounts", [driftMarkets, { encoding: "base64" }]);
    httpSamples.push(r.ms);
    if (i === 19) {
      const vals = r.result?.value || [];
      const parse = (v) => Number(Buffer.from(v.data[0], "base64").readBigInt64LE(72)) / 1e6;
      lastPrices = { SOL: parse(vals[0]), BTC: parse(vals[1]), ETH: parse(vals[2]) };
    }
  }
  httpSamples.sort((a, b) => a - b);
  console.log(
    `HTTP RTT (n=20): min=${httpSamples[0].toFixed(1)}ms p50=${percentile(httpSamples, 50).toFixed(1)}ms p95=${percentile(httpSamples, 95).toFixed(1)}ms max=${httpSamples[httpSamples.length - 1].toFixed(1)}ms`
  );
  console.log(`Live Drift Mainnet Oracles: SOL=$${lastPrices.SOL.toFixed(2)}, BTC=$${lastPrices.BTC.toFixed(2)}, ETH=$${lastPrices.ETH.toFixed(2)}`);

  console.log("\n=== 2. OrbitFlare Mainnet WebSocket slotSubscribe Benchmark (20 slot ticks) ===");
  const wsIntervals = await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const intervals = [];
    let lastTs = null;
    let firstLatencyMs = 0;
    const startTs = performance.now();
    const timer = setTimeout(() => {
      ws.close();
      resolve({ intervals, firstLatencyMs });
    }, 12_000);

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "slotSubscribe", params: [] }));
    });
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === "slotNotification") {
        const now = performance.now();
        if (lastTs === null) {
          firstLatencyMs = now - startTs;
        } else {
          intervals.push(now - lastTs);
        }
        lastTs = now;
        if (intervals.length >= 20) {
          clearTimeout(timer);
          ws.close();
          resolve({ intervals, firstLatencyMs });
        }
      }
    });
    ws.addEventListener("error", reject);
  });
  const sortedWs = [...wsIntervals.intervals].sort((a, b) => a - b);
  console.log(
    `WS slotSubscribe (n=${sortedWs.length}): first_event=${wsIntervals.firstLatencyMs.toFixed(1)}ms p50_interval=${percentile(sortedWs, 50).toFixed(1)}ms p95_interval=${percentile(sortedWs, 95).toFixed(1)}ms`
  );

  console.log("\n=== 3. Local Gaussian Phi/phi Decision Engine Benchmark (10,000 iterations) ===");
  const tDec0 = performance.now();
  let sink = 0;
  for (let i = 0; i < 10_000; i++) {
    const z = ((i % 200) - 100) / 50;
    sink += gaussianCdf(z) + Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
  }
  const decUs = ((performance.now() - tDec0) * 1000) / 10_000;
  console.log(`Gaussian decision eval: ${decUs.toFixed(2)} us/eval (sink=${sink.toFixed(2)})`);

  console.log("\n=== 4. Live Devnet PREDICT Spark pm-AMM Top Pools Scan ===");
  const pmProg = "EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV";
  const poolsResp = await rpc(devnetUrl, "getProgramAccounts", [
    pmProg,
    { encoding: "base64", filters: [{ dataSize: 228 }] },
  ]);
  const pools = (poolsResp.result || [])
    .map((item) => {
      const buf = Buffer.from(item.account.data[0], "base64");
      return {
        pubkey: item.pubkey,
        market: new PublicKey(buf.subarray(8, 40)).toBase58(),
        yesReserve: new PublicKey(buf.subarray(40, 72)).toBase58(),
        noReserve: new PublicKey(buf.subarray(72, 104)).toBase58(),
        L: Number(readU128LE(buf, 168)) / 1e18,
        totalCollateralUsdg: Number(buf.readBigUInt64LE(217)) / 1e6,
        isDynamic: buf[216] !== 0,
        maturityTime: Number(buf.readBigInt64LE(208)),
      };
    })
    .filter((p) => p.L > 0 && p.totalCollateralUsdg >= 100)
    .sort((a, b) => b.totalCollateralUsdg - a.totalCollateralUsdg)
    .slice(0, 8);

  const marketKeys = pools.map((p) => p.market);
  const reserveKeys = pools.flatMap((p) => [p.yesReserve, p.noReserve]);
  const [mktResp, resResp] = await Promise.all([
    rpc(devnetUrl, "getMultipleAccounts", [marketKeys, { encoding: "base64" }]),
    rpc(devnetUrl, "getMultipleAccounts", [reserveKeys, { encoding: "base64" }]),
  ]);

  const mktVals = mktResp.result?.value || [];
  const resVals = resResp.result?.value || [];
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i];
    let title = `PREDICT Market #${i + 1}`;
    if (mktVals[i]?.data?.[0]) {
      const mb = Buffer.from(mktVals[i].data[0], "base64");
      if (mb.length >= 159) {
        const len = mb.readUInt32LE(155);
        if (len > 0 && 159 + len <= mb.length) {
          title = mb.subarray(159, 159 + len).toString("utf8");
        }
      }
    }
    let probYes = 0.5;
    let depth = p.L * 0.3989;
    const yr = resVals[i * 2];
    const nr = resVals[i * 2 + 1];
    if (yr?.data?.[0] && nr?.data?.[0]) {
      const x = Number(Buffer.from(yr.data[0], "base64").readBigUInt64LE(64)) / 1e6;
      const y = Number(Buffer.from(nr.data[0], "base64").readBigUInt64LE(64)) / 1e6;
      const z = (y - x) / p.L;
      probYes = gaussianCdf(z);
      depth = p.L * (Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI));
    }
    console.log(
      `  [${i + 1}] ${p.pubkey} | coll=$${p.totalCollateralUsdg.toFixed(0)} | P=${(probYes * 100).toFixed(1)}% | V(P)=$${depth.toFixed(1)} | dyn=${p.isDynamic} | "${title}"`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
