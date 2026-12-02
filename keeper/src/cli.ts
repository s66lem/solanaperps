import fs from "fs";
import path from "path";
import http from "http";
import { Connection, PublicKey } from "@solana/web3.js";
import { OrbitFlareWsStream } from "./wsStream.js";
import { parseDriftPerpMarketOracle } from "./driftParser.js";
import { evaluatePoolQuote, parsePmAmmPool, parseSplTokenAmount } from "./pmAmmMath.js";

function loadEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq > 0) {
      out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
  }
  return out;
}

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../..");
const envLocal = loadEnvFile(path.join(repoRoot, ".env.local"));
const env = (key: string, fallback = "") => process.env[key] || envLocal[key] || fallback;

const ORBITFLARE_RPC_URL = env("ORBITFLARE_RPC_URL");
const ORBITFLARE_WS_URL = env("ORBITFLARE_WS_URL");
const DEVNET_RPC_URL = env("SOLANA_RPC_URL", "https://api.devnet.solana.com");
const SOL_PERP_MARKET = env("DRIFT_DEVNET_SOL_PERP_MARKET", "8UJgxaiQx5nTrdDgph5FiahMmzduuLTLf5WmsPegYA6W");
const SAMPLE_PM_AMM_POOL = env("PM_AMM_WATCH_POOL", "2yZVVBRJWZ4H34MoNmiNprWUti5vRbbLr7BHwx9SJDAT");

interface TelemetryState {
  cluster: string;
  orbitflareConnected: boolean;
  latestSlot: number;
  slotLatencyHistoryMs: number[];
  lastSlotAtMs: number;
  reconnectCount: number;
  driftSolPerpMainnetUsd: number | null;
  driftSolPerpOracleTs: number | null;
  pmAmmDevnetPool: {
    pubkey: string;
    probYes: number;
    probBps: number;
    executableDepthUsdg: number;
    totalCollateralUsdg: number;
  } | null;
}

async function main() {
  const isSmoke = process.argv.includes("--smoke");
  const portArgIdx = process.argv.indexOf("--api-port");
  const apiPort = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : 0;

  if (!ORBITFLARE_RPC_URL || !ORBITFLARE_WS_URL) {
    console.error("Missing ORBITFLARE_RPC_URL / ORBITFLARE_WS_URL in .env.local");
    process.exit(1);
  }

  const mainnetConn = new Connection(ORBITFLARE_RPC_URL, "confirmed");
  const devnetConn = new Connection(DEVNET_RPC_URL, "confirmed");

  const state: TelemetryState = {
    cluster: env("ORBITFLARE_CLUSTER", "mainnet-beta"),
    orbitflareConnected: false,
    latestSlot: 0,
    slotLatencyHistoryMs: [],
    lastSlotAtMs: 0,
    reconnectCount: 0,
    driftSolPerpMainnetUsd: null,
    driftSolPerpOracleTs: null,
    pmAmmDevnetPool: null,
  };

  async function refreshHttpBaseline() {
    const t0 = performance.now();
    const solInfo = await mainnetConn.getAccountInfo(new PublicKey(SOL_PERP_MARKET));
    const httpMs = Math.round(performance.now() - t0);
    if (solInfo) {
      const parsed = parseDriftPerpMarketOracle(solInfo.data);
      state.driftSolPerpMainnetUsd = parsed.lastOraclePriceUsd;
      state.driftSolPerpOracleTs = parsed.lastOracleTwapTs;
    }

    try {
      const poolPk = new PublicKey(SAMPLE_PM_AMM_POOL);
      const poolInfo = await devnetConn.getAccountInfo(poolPk);
      if (poolInfo) {
        const pool = parsePmAmmPool(poolInfo.data);
        const [yesInfo, noInfo] = await devnetConn.getMultipleAccountsInfo([
          pool.yesReserve,
          pool.noReserve,
        ]);
        if (yesInfo && noInfo) {
          const quote = evaluatePoolQuote(
            pool,
            parseSplTokenAmount(yesInfo.data),
            parseSplTokenAmount(noInfo.data),
            Math.floor(Date.now() / 1000)
          );
          state.pmAmmDevnetPool = {
            pubkey: SAMPLE_PM_AMM_POOL,
            probYes: Number(quote.probYes.toFixed(4)),
            probBps: quote.probBps,
            executableDepthUsdg: Number(quote.executableDepthUsdg.toFixed(2)),
            totalCollateralUsdg: quote.totalCollateralUsdg,
          };
        }
      }
    } catch {
      // Devnet fallback is non-fatal for Mainnet telemetry
    }

    console.log(
      JSON.stringify({
        event: "http_resync",
        httpMs,
        driftSolPerpMainnetUsd: state.driftSolPerpMainnetUsd,
        pmAmmDevnetPool: state.pmAmmDevnetPool,
      })
    );
  }

  await refreshHttpBaseline();

  let prevSlotAt = 0;
  const stream = new OrbitFlareWsStream({
    wsUrl: ORBITFLARE_WS_URL,
    accountPubkeys: [SOL_PERP_MARKET],
    onSlotUpdate: (slot, nowMs) => {
      state.orbitflareConnected = true;
      state.latestSlot = slot;
      if (prevSlotAt > 0) {
        const deltaMs = nowMs - prevSlotAt;
        state.slotLatencyHistoryMs.push(deltaMs);
        if (state.slotLatencyHistoryMs.length > 50) state.slotLatencyHistoryMs.shift();
      }
      prevSlotAt = nowMs;
      state.lastSlotAtMs = nowMs;
    },
    onAccountUpdate: (ev) => {
      if (ev.pubkey === SOL_PERP_MARKET) {
        const parsed = parseDriftPerpMarketOracle(ev.data);
        state.driftSolPerpMainnetUsd = parsed.lastOraclePriceUsd;
        state.driftSolPerpOracleTs = parsed.lastOracleTwapTs;
      }
    },
    onReconnectResync: async () => {
      state.reconnectCount = stream.reconnectCount;
      await refreshHttpBaseline();
    },
  });

  stream.start();

  if (apiPort > 0) {
    const server = http.createServer((req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      if (req.url === "/telemetry") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(state));
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    });
    server.listen(apiPort, () => {
      console.log(JSON.stringify({ event: "telemetry_api_listening", port: apiPort }));
    });
  }

  if (isSmoke) {
    await new Promise((r) => setTimeout(r, 3500));
    stream.stop();
    console.log(
      JSON.stringify({
        event: "smoke_complete",
        orbitflareConnected: state.orbitflareConnected,
        latestSlot: state.latestSlot,
        slotTicksObserved: state.slotLatencyHistoryMs.length,
        avgSlotIntervalMs:
          state.slotLatencyHistoryMs.length > 0
            ? Math.round(
                state.slotLatencyHistoryMs.reduce((a, b) => a + b, 0) /
                  state.slotLatencyHistoryMs.length
              )
            : null,
        driftSolPerpMainnetUsd: state.driftSolPerpMainnetUsd,
        pmAmmDevnetPool: state.pmAmmDevnetPool,
      })
    );
    process.exit(0);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
