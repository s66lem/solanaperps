import fs from "fs";
import path from "path";
import http from "http";
import { Connection, PublicKey } from "@solana/web3.js";
import { OrbitFlareWsStream } from "./wsStream.js";
import { evaluatePoolQuote, parsePmAmmPool, parseSplTokenAmount } from "./pmAmmMath.js";
import { dispatchKeeperAlert } from "./alerts.js";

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

const POLICY_DISC = Buffer.from([162, 197, 49, 149, 67, 19, 145, 78]);
const SPREAD_DISC = Buffer.from([56, 66, 157, 6, 5, 74, 217, 54]);

async function runPermissionlessScanner(devnetRpcUrl: string) {
  const conn = new Connection(devnetRpcUrl, "confirmed");
  console.log(`\n=== TAPER PERMISSIONLESS SEARCHER BOUNTY SCANNER (${devnetRpcUrl}) ===\n`);
  const accts = await conn.getProgramAccounts(POLICY_GUARDIAN_PROGRAM_ID);
  const policies = accts
    .filter((a) => a.account.data.length >= 236 && a.account.data.subarray(0, 8).equals(POLICY_DISC))
    .map((a) => {
      const d = a.account.data;
      const keeper = new PublicKey(d.subarray(40, 72)).toBase58();
      const trancheId = d[108];
      const triggerProbPct = d.readUInt16LE(142) / 100;
      const minDepthUsdg = Number(d.readBigUInt64LE(152)) / 1e6;
      const maxReduceSol = Number(d.readBigUInt64LE(162)) / 1e9;
      const armedSlot = Number(d.readBigUInt64LE(198));
      const active = d[214] !== 0;
      const executed = d[215] !== 0;
      const hasV2 = d.length >= 287;
      const bountySol = hasV2 ? Number(d.readBigUInt64LE(236)) / 1e9 : 0;
      const lockout = hasV2 ? d[244] !== 0 : false;
      const secPool = hasV2 ? new PublicKey(d.subarray(245, 277)).toBase58() : PublicKey.default.toBase58();
      const corrBps = hasV2 ? d.readInt16LE(277) : 0;
      return {
        pda: a.pubkey.toBase58(),
        trancheId,
        permissionless: keeper === PublicKey.default.toBase58(),
        bountySol,
        lockout,
        isCopula: secPool !== PublicKey.default.toBase58(),
        corrBps,
        triggerProbPct,
        minDepthUsdg,
        maxReduceSol,
        armedSlot,
        status: executed ? "EXECUTED" : !active ? "INACTIVE" : armedSlot > 0 ? `ARMED@${armedSlot}` : "STANDING",
      };
    })
    .sort((a, b) => b.bountySol - a.bountySol || a.trancheId - b.trancheId);

  let totalBountySol = 0;
  for (const p of policies) {
    const isUnconsumed = p.status !== "EXECUTED" && p.status !== "INACTIVE";
    if (p.permissionless && isUnconsumed) totalBountySol += p.bountySol;
    const netProfitSol = Math.max(0, p.bountySol - 0.000005);
    const mode = p.isCopula ? `Copula(rho=${(p.corrBps / 10000).toFixed(2)})` : "Single";
    const flags = [
      p.permissionless
        ? isUnconsumed
          ? `PERMISSIONLESS (${p.bountySol.toFixed(4)} SOL · +${netProfitSol.toFixed(6)} net)`
          : `PERMISSIONLESS (BOUNTY PAID ${p.bountySol.toFixed(4)} SOL)`
        : "Owner-Keyed",
      p.lockout ? "ReEntryLockout" : null,
      mode,
    ]
      .filter(Boolean)
      .join(" | ");
    console.log(
      `[T${String(p.trancheId).padStart(2, "0")}] ${p.pda} | >=${p.triggerProbPct}% | -${p.maxReduceSol} SOL | minDepth=$${p.minDepthUsdg} | ${p.status} | ${flags}`
    );
  }
  const spreads = accts
    .filter((a) => a.account.data.length >= 215 && a.account.data.subarray(0, 8).equals(SPREAD_DISC))
    .map((a) => {
      const d = a.account.data;
      const keeper = new PublicKey(d.subarray(40, 72)).toBase58();
      const legA = d.readUInt16LE(106);
      const legB = d.readUInt16LE(108);
      const triggerProbPct = d.readUInt16LE(143) / 100;
      const minDepthUsdg = Number(d.readBigUInt64LE(153)) / 1e6;
      const legACut = Number(d.readBigUInt64LE(161)) / 1e9;
      const legBCut = Number(d.readBigUInt64LE(169)) / 1e9;
      const maxDeltaUsdc = Number(d.readBigUInt64LE(179)) / 1e6;
      const active = d[187] !== 0;
      const executed = d[188] !== 0;
      return {
        pda: a.pubkey.toBase58(),
        legA,
        legB,
        triggerProbPct,
        minDepthUsdg,
        legACut,
        legBCut,
        maxDeltaUsdc,
        permissionless: keeper === PublicKey.default.toBase58(),
        status: executed ? "EXECUTED" : active ? "STANDING" : "INACTIVE",
      };
    });

  for (const s of spreads) {
    console.log(
      `[SPREAD] ${s.pda} | >=${s.triggerProbPct}% | legs(${s.legA}/${s.legB}) -${s.legACut}/-${s.legBCut} | maxDelta<=$${s.maxDeltaUsdc} | minDepth=$${s.minDepthUsdg} | ${s.status} | ${s.permissionless ? "PERMISSIONLESS" : "Owner-Keyed"} | V3 Atomic 2-Leg`
    );
  }

  console.log(
    `\nDiscovered ${policies.length + spreads.length} live Devnet PDAs (${policies.length} ProtectionPolicy + ${spreads.length} V3 SpreadPolicy; ${policies.filter((p) => p.permissionless).length + spreads.filter((s) => s.permissionless).length} permissionless, ${totalBountySol.toFixed(4)} SOL total escrowed crank bounties).\n`
  );
}

async function runAutonomousWatcher(devnetRpcUrl: string) {
  const conn = new Connection(devnetRpcUrl, "confirmed");
  console.log(`\n=== TAPER AUTONOMOUS DEVNET WATCHER (${devnetRpcUrl}) ===`);
  const accts = await conn.getProgramAccounts(POLICY_GUARDIAN_PROGRAM_ID);
  const activePolicies = accts
    .filter((a) => a.account.data.length >= 236 && a.account.data.subarray(0, 8).equals(POLICY_DISC))
    .map((a) => {
      const d = a.account.data;
      return {
        pda: a.pubkey.toBase58(),
        pool: new PublicKey(d.subarray(109, 141)),
        trancheId: d[108],
        triggerProbBps: d.readUInt16LE(142),
        minDepthUsdg: Number(d.readBigUInt64LE(152)) / 1e6,
        active: d[214] !== 0,
        executed: d[215] !== 0,
      };
    })
    .filter((p) => p.active && !p.executed);

  const uniquePools = Array.from(new Set(activePolicies.map((p) => p.pool.toBase58())));
  console.log(`Watching ${activePolicies.length} active Policy PDAs across ${uniquePools.length} PREDICT pm-AMM pools...`);
  for (const poolStr of uniquePools) {
    const poolPk = new PublicKey(poolStr);
    const poolInfo = await conn.getAccountInfo(poolPk);
    if (!poolInfo) continue;
    const pool = parsePmAmmPool(poolInfo.data);
    conn.onAccountChange(
      pool.yesReserve,
      async () => {
        const t0 = Date.now();
        const [yInfo, nInfo] = await conn.getMultipleAccountsInfo([pool.yesReserve, pool.noReserve]);
        if (!yInfo || !nInfo) return;
        const quote = evaluatePoolQuote(
          pool,
          parseSplTokenAmount(yInfo.data),
          parseSplTokenAmount(nInfo.data),
          Math.floor(Date.now() / 1000)
        );
        console.log(
          JSON.stringify({
            event: "ws_pool_reverified",
            pool: poolStr,
            reverifyMs: Date.now() - t0,
            probBps: quote.probBps,
            depthUsdg: Number(quote.executableDepthUsdg.toFixed(2)),
          })
        );
        const webhookUrl = env("ALERT_WEBHOOK_URL");
        if (webhookUrl) {
          await dispatchKeeperAlert({
            webhookUrl,
            payload: {
              kind: quote.executableDepthUsdg < 150 ? "THIN_SPOOF_BLOCKED" : "POLICY_ARMED",
              market: "SOL-PERP",
              policyPda: activePolicies[0]?.pda ?? poolStr,
              observedProbPct: quote.probYes * 100,
              depthUsdg: quote.executableDepthUsdg,
              detail: `Live WS reserve re-verified in ${Date.now() - t0}ms`,
            },
          });
        }
      },
      "confirmed"
    );
  }
}

async function main() {
  if (process.argv.includes("--scan")) {
    await runPermissionlessScanner(DEVNET_RPC_URL);
    return;
  }
  if (process.argv.includes("--watch")) {
    await runAutonomousWatcher(DEVNET_RPC_URL);
    return;
  }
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
          filters: [{ memcmp: { offset: 0, bytes: "UE5PcJQ6Zn5" } }],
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
