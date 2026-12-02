import fs from "fs";
import path from "path";
import http from "http";
import { Connection, PublicKey } from "@solana/web3.js";
import { OrbitFlareWsStream } from "./wsStream.js";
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
const PYTH_SOL_USD_MAINNET = env("PYTH_SOL_USD_FEED", "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
const LIVE_FOMC_PM_AMM_POOL = env("PM_AMM_WATCH_POOL", "4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut");
const POLICY_GUARDIAN_PROGRAM_ID = new PublicKey("EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc");

function parsePythPullV2Price(data: Buffer): { priceUsd: number; publishTime: number } | null {
  if (data.length < 102) return null;
  const rawPrice = data.readBigInt64LE(73);
  const exponent = data.readInt32LE(89);
  const publishTime = Number(data.readBigInt64LE(93));
  const priceUsd = Number(rawPrice) * Math.pow(10, exponent);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return null;
  return { priceUsd, publishTime };
}

interface TelemetryState {
  cluster: string;
  orbitflareConnected: boolean;
  latestSlot: number;
  slotLatencyHistoryMs: number[];
  lastSlotAtMs: number;
  reconnectCount: number;
  driftSolPerpMainnetUsd: number | null;
  driftSolPerpOracleTs: number | null;
  activeDevnetPolicies: number;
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
    activeDevnetPolicies: 0,
    pmAmmDevnetPool: null,
  };

  async function refreshHttpBaseline() {
    const t0 = performance.now();
    const pythInfo = await mainnetConn.getAccountInfo(new PublicKey(PYTH_SOL_USD_MAINNET));
    const httpMs = Math.round(performance.now() - t0);
    if (pythInfo) {
      const parsed = parsePythPullV2Price(pythInfo.data);
      if (parsed) {
        state.driftSolPerpMainnetUsd = Number(parsed.priceUsd.toFixed(4));
        state.driftSolPerpOracleTs = parsed.publishTime;
      }
    }

    try {
      const poolPk = new PublicKey(LIVE_FOMC_PM_AMM_POOL);
      const [poolInfo, policyAccounts] = await Promise.all([
        devnetConn.getAccountInfo(poolPk),
        devnetConn.getProgramAccounts(POLICY_GUARDIAN_PROGRAM_ID, {
          filters: [{ dataSize: 236 }],
        }),
      ]);
      state.activeDevnetPolicies = policyAccounts.length;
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
            pubkey: LIVE_FOMC_PM_AMM_POOL,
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
        pythSolUsdMainnet: state.driftSolPerpMainnetUsd,
        activeDevnetPolicies: state.activeDevnetPolicies,
        pmAmmDevnetPool: state.pmAmmDevnetPool,
      })
    );
  }

  await refreshHttpBaseline();

  let prevSlotAt = 0;
  const stream = new OrbitFlareWsStream({
    wsUrl: ORBITFLARE_WS_URL,
    accountPubkeys: [PYTH_SOL_USD_MAINNET],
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
      if (ev.pubkey === PYTH_SOL_USD_MAINNET) {
        const parsed = parsePythPullV2Price(ev.data);
        if (parsed) {
          state.driftSolPerpMainnetUsd = Number(parsed.priceUsd.toFixed(4));
          state.driftSolPerpOracleTs = parsed.publishTime;
        }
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
