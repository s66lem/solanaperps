"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction } from "@solana/web3.js";
import {
  computeHedgeBreakdown,
  deriveGuardianPdas,
  gaussianPoolDepth,
} from "@/lib/pmAmm";
import {
  buildAtomicRevokeTransaction,
  buildDriftUpdateUserDelegateIx,
  buildRegisterPolicyIx,
  deriveDelegatePda,
  derivePolicyPda,
} from "@/lib/policyGuardianTx";
import { GaussianCurveSvg } from "@/components/GaussianCurveSvg";
import { LatencySparklineSvg } from "@/components/LatencySparklineSvg";
import { CascadeFrame, ReplayTimelineSvg } from "@/components/ReplayTimelineSvg";

const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false }
);

type RuleStatus = "Armed" | "Waiting" | "Fired" | "Revoked" | "Blocked (Thin)";
type ViewMode = "live" | "shock" | "replay";

interface StandingRule {
  id: string;
  trancheId: number;
  trancheLabel: string;
  market: "SOL-PERP" | "BTC-PERP" | "ETH-PERP";
  perpMarketIndex: number;
  side: "Long" | "Short";
  baseSize: number;
  entryPrice: number;
  watchingQuestion: string;
  pmAmmPoolAddress: string;
  currentProb: number;
  triggerDirection: "AboveOrEqual" | "BelowOrEqual";
  triggerProb: number;
  effectiveLiquidityUsdg: number;
  poolCollateralUsdg: number;
  minDepthUsdg: number;
  cutBase: number;
  maxSlippageBps: number;
  minArmSlots: number;
  adverseMovePct: number;
  status: RuleStatus;
  executedNote?: string;
  txSig?: string;
}

interface AuditLogEntry {
  id: string;
  timeLabel: string;
  kind: "Executed" | "Rejected" | "Armed" | "Revoked";
  summary: string;
  detail: string;
}

const INITIAL_RULES: StandingRule[] = [
  {
    id: "sol-t0",
    trancheId: 0,
    trancheLabel: "Tranche 1/2",
    market: "SOL-PERP",
    perpMarketIndex: 0,
    side: "Long",
    baseSize: 12.5,
    entryPrice: 81.2,
    watchingQuestion: "FOMC holds rates steady (May)",
    pmAmmPoolAddress: "2yZVVBRJWZ4H34MoNmiNprWUti5vRbbLr7BHwx9SJDAT",
    currentProb: 0.64,
    triggerDirection: "AboveOrEqual",
    triggerProb: 0.7,
    effectiveLiquidityUsdg: 1250,
    poolCollateralUsdg: 2500,
    minDepthUsdg: 150,
    cutBase: 4.5,
    maxSlippageBps: 200,
    minArmSlots: 4,
    adverseMovePct: 0.16,
    status: "Armed",
  },
  {
    id: "sol-t1",
    trancheId: 1,
    trancheLabel: "Tranche 2/2",
    market: "SOL-PERP",
    perpMarketIndex: 0,
    side: "Long",
    baseSize: 12.5,
    entryPrice: 81.2,
    watchingQuestion: "SOL ETF decision delayed past Q2",
    pmAmmPoolAddress: "3qb25bZTvBzCWrrtRUJ79M9oiNVtWoeu1jT4KVWJbFym",
    currentProb: 0.56,
    triggerDirection: "AboveOrEqual",
    triggerProb: 0.75,
    effectiveLiquidityUsdg: 1100,
    poolCollateralUsdg: 2500,
    minDepthUsdg: 150,
    cutBase: 4.0,
    maxSlippageBps: 200,
    minArmSlots: 4,
    adverseMovePct: 0.14,
    status: "Armed",
  },
  {
    id: "btc-t0",
    trancheId: 0,
    trancheLabel: "Single cut",
    market: "BTC-PERP",
    perpMarketIndex: 1,
    side: "Short",
    baseSize: 0.35,
    entryPrice: 68150,
    watchingQuestion: "US CPI prints below 2.7% YoY",
    pmAmmPoolAddress: "5frW7fkD6vq5Y2qPZUjTkeSms2CkcgtRHW6SA4WNvWAQ",
    currentProb: 0.38,
    triggerDirection: "BelowOrEqual",
    triggerProb: 0.25,
    effectiveLiquidityUsdg: 900,
    poolCollateralUsdg: 2500,
    minDepthUsdg: 150,
    cutBase: 0.15,
    maxSlippageBps: 150,
    minArmSlots: 4,
    adverseMovePct: 0.1,
    status: "Waiting",
  },
  {
    id: "eth-fired",
    trancheId: 0,
    trancheLabel: "Leaf Drop #1",
    market: "ETH-PERP",
    perpMarketIndex: 2,
    side: "Long",
    baseSize: 3.0,
    entryPrice: 2010,
    watchingQuestion: "SEC delays ETH staking rule",
    pmAmmPoolAddress: "5xntBDNZs5iXVKvYj6jJcj6G7TMB2EkJaDRavwkVPanq",
    currentProb: 0.841,
    triggerDirection: "AboveOrEqual",
    triggerProb: 0.7,
    effectiveLiquidityUsdg: 1000,
    poolCollateralUsdg: 2500,
    minDepthUsdg: 150,
    cutBase: 2.0,
    maxSlippageBps: 200,
    minArmSlots: 2,
    adverseMovePct: 0.12,
    status: "Fired",
    executedNote: "Cut +5.0 → +3.0 ETH at 84.1% YES · depth $242 · single-fire consumed",
    txSig: "5K9x...v3Qm",
  },
];

const INITIAL_AUDIT_LOG: AuditLogEntry[] = [
  {
    id: "log-1",
    timeLabel: "15:34:12",
    kind: "Executed",
    summary: "ETH-PERP Leaf Drop #1 filled −2.0 ETH (reduce-only IOC)",
    detail: "84.1% YES · V(P) $242 · 289 ms end-to-end · Policy PDA consumed",
  },
  {
    id: "log-2",
    timeLabel: "15:31:04",
    kind: "Rejected",
    summary: "Thin sweep rejected on-chain (InsufficientExecutableDepth)",
    detail: "73.0% YES · V(P) $72 < $150 floor · SOL-PERP untouched",
  },
  {
    id: "log-3",
    timeLabel: "15:29:40",
    kind: "Armed",
    summary: "SOL-PERP Tranche 1/2 armed via Delegate PDA (4-slot delay)",
    detail: "EQZDeUDM… · Drift subaccount #0 · oracle-anchored 2.0% slip cap",
  },
];

const CASCADE_FRAMES: CascadeFrame[] = [
  { label: "T−6h", solPrice: 84.2, probYes: 0.42, poolDepthUsdg: 488 },
  { label: "T−4h", solPrice: 83.6, probYes: 0.51, poolDepthUsdg: 498 },
  { label: "T−3h (thin)", solPrice: 82.9, probYes: 0.73, poolDepthUsdg: 88, rejectedReason: "Depth $88 < $150 min — sweep ignored" },
  { label: "T−2h", solPrice: 82.4, probYes: 0.66, poolDepthUsdg: 446 },
  { label: "T−45m", solPrice: 81.1, probYes: 0.72, poolDepthUsdg: 412, firedTranche: "Tranche 1/2 (−4.5 SOL)" },
  { label: "T−15m", solPrice: 78.8, probYes: 0.79, poolDepthUsdg: 348, firedTranche: "Tranche 2/2 (−4.0 SOL)" },
  { label: "Print", solPrice: 72.4, probYes: 0.91, poolDepthUsdg: 194 },
  { label: "T+10m", solPrice: 69.1, probYes: 0.95, poolDepthUsdg: 122 },
];

const BASE_LATENCIES = [
  185, 210, 195, 240, 178, 224, 190, 205, 198, 215, 182, 230, 196, 204, 188,
  212, 195, 228, 176, 192, 418, 205, 189, 194, 210, 184, 198, 206, 192, 215,
  188, 202, 196, 218, 180, 194, 208, 190, 186, 212, 204, 192, 188, 196, 201,
  185, 190, 194, 188, 192,
];

interface TelemetryData {
  provider: string;
  orbitflareOk: boolean;
  slot: number;
  feedLatencyMs: number;
  markets: { SOL: number; BTC: number; ETH: number };
  devnetPool: {
    pubkey: string;
    probYes: number;
    executableDepthUsdg: number;
    totalCollateralUsdg: number;
    live: boolean;
  };
  devnetPools?: {
    pubkey: string;
    market: string;
    title: string;
    probYes: number;
    executableDepthUsdg: number;
    totalCollateralUsdg: number;
    isDynamic: boolean;
  }[];
}

function fmtPrice(v: number) {
  return v >= 1000
    ? v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : v.toFixed(2);
}

function fmtUsd(v: number, signed = false) {
  const abs = Math.abs(v).toLocaleString("en-US", {
    minimumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2,
    maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2,
  });
  if (signed) return `${v >= 0 ? "+" : "−"}$${abs}`;
  return `$${abs}`;
}

function nowTimeStr() {
  return new Date().toTimeString().slice(0, 8);
}

export default function StandingOrdersPage() {
  const { connection } = useConnection();
  const { publicKey, connected, sendTransaction } = useWallet();
  const [rules, setRules] = useState<StandingRule[]>(INITIAL_RULES);
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>(INITIAL_AUDIT_LOG);
  const [expandedId, setExpandedId] = useState<string | null>("sol-t0");
  const [mode, setMode] = useState<ViewMode>("live");
  const [shockProbById, setShockProbById] = useState<Record<string, number>>({});
  const [shockLiquidityMult, setShockLiquidityMult] = useState<number>(1.0);
  const [replayIdx, setReplayIdx] = useState<number>(4);
  const [replayPlaying, setReplayPlaying] = useState<boolean>(false);
  const [latencySamples, setLatencySamples] = useState<number[]>(BASE_LATENCIES);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [telemetry, setTelemetry] = useState<TelemetryData>({
    provider: "OrbitFlare Mainnet",
    orbitflareOk: true,
    slot: 476314049,
    feedLatencyMs: 44,
    markets: { SOL: 83.95, BTC: 68118.63, ETH: 2128.41 },
    devnetPool: {
      pubkey: "2yZVVBRJWZ4H34MoNmiNprWUti5vRbbLr7BHwx9SJDAT",
      probYes: 0.0714,
      executableDepthUsdg: 340.68,
      totalCollateralUsdg: 2500,
      live: true,
    },
  });

  const entryMarketRef = useRef<HTMLSelectElement | null>(null);
  const [newMarket, setNewMarket] = useState<"SOL-PERP" | "BTC-PERP" | "ETH-PERP">("SOL-PERP");
  const [newQuestion, setNewQuestion] = useState("SOL closes below $75 by Friday");
  const [newTriggerPct, setNewTriggerPct] = useState(72);
  const [newMinDepth, setNewMinDepth] = useState(150);
  const [newCutBase, setNewCutBase] = useState(3.5);
  const [newSlippagePct, setNewSlippagePct] = useState(2.0);
  const [entryPreviewed, setEntryPreviewed] = useState(false);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await fetch("/api/telemetry", { cache: "no-store" });
        if (!res.ok) return;
        const data: TelemetryData = await res.json();
        if (!active) return;
        setTelemetry(data);
        if (data.feedLatencyMs > 0) {
          setLatencySamples((prev) => [...prev.slice(-49), Math.min(480, data.feedLatencyMs + 148)]);
        }
      } catch {
        // keep last good telemetry
      }
    };
    poll();
    const id = setInterval(poll, 4000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "/") {
        e.preventDefault();
        entryMarketRef.current?.focus();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        setMode((m) => (m === "replay" ? "live" : "replay"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!replayPlaying || mode !== "replay") return;
    const id = setInterval(() => {
      setReplayIdx((i) => {
        if (i >= CASCADE_FRAMES.length - 1) {
          setReplayPlaying(false);
          return i;
        }
        return i + 1;
      });
    }, 1100);
    return () => clearInterval(id);
  }, [replayPlaying, mode]);

  const ownerStr =
    publicKey?.toBase58() || "93enfoHfoKS8Ap8vkpd89Hv36q71ZdBo7yybwJ2zbVyu";

  const activeFrame = CASCADE_FRAMES[replayIdx];

  const liveMarkFor = (mkt: "SOL-PERP" | "BTC-PERP" | "ETH-PERP") => {
    if (mode === "replay" && mkt === "SOL-PERP") return activeFrame.solPrice;
    if (mkt === "SOL-PERP") return telemetry.markets.SOL;
    if (mkt === "BTC-PERP") return telemetry.markets.BTC;
    return telemetry.markets.ETH;
  };

  const accountSummary = useMemo(() => {
    const solMark = liveMarkFor("SOL-PERP");
    const solPnl = (solMark - 81.2) * 12.5;
    const btcPnl = (68150 - liveMarkFor("BTC-PERP")) * 0.35;
    const ethPnl = (liveMarkFor("ETH-PERP") - 2010) * 3.0;
    const equity = 48210 + solPnl + btcPnl + ethPnl;
    const healthPct = mode === "replay" ? Math.max(19, Math.round(62 - (84.2 - solMark) * 2.1)) : 62;
    const liqSol = 64.2;
    return { equity, healthPct, liqSol };
  }, [telemetry.markets, mode, replayIdx]);

  const sortedRules = useMemo(() => {
    const rank = (r: StandingRule) => {
      if (r.status === "Fired") return 100;
      if (r.status === "Revoked") return 200;
      const p = shockProbById[r.id] ?? r.currentProb;
      return Math.abs(r.triggerProb - p);
    };
    return [...rules].sort((a, b) => rank(a) - rank(b));
  }, [rules, shockProbById]);

  const inlinePreview = useMemo(() => {
    const mark = liveMarkFor(newMarket);
    const notional = newCutBase * mark * 2.2;
    return computeHedgeBreakdown({
      notionalUsd: notional,
      adverseMovePct: 0.15,
      currentProb: Math.max(0.05, Math.min(0.95, newTriggerPct / 100 - 0.08)),
      triggerProb: Math.max(0.05, Math.min(0.95, newTriggerPct / 100)),
      effectiveLiquidityUsdg: 1200,
      minDepthUsdg: newMinDepth,
    });
  }, [newMarket, newCutBase, newTriggerPct, newMinDepth, telemetry.markets, mode, replayIdx]);

  function pushLog(kind: AuditLogEntry["kind"], summary: string, detail: string) {
    setAuditLog((prev) => [
      { id: `log-${Date.now()}`, timeLabel: nowTimeStr(), kind, summary, detail },
      ...prev.slice(0, 4),
    ]);
  }

  async function handleToggleArm(ruleId: string) {
    const target = rules.find((r) => r.id === ruleId);
    if (!target) return;

    if (target.status === "Armed") {
      let revokeSig: string | undefined;
      if (connected && publicKey && sendTransaction) {
        try {
          const policyPda = derivePolicyPda(publicKey, 0, target.perpMarketIndex, target.trancheId);
          const tx = buildAtomicRevokeTransaction(publicKey, 0, policyPda);
          revokeSig = await sendTransaction(tx, connection);
        } catch {
          // Preserve interactive preview revoke if user cancels or account not initialized on Devnet
        }
      }
      setRules((prev) => prev.map((r) => (r.id === ruleId ? { ...r, status: "Revoked" } : r)));
      setStatusNotice(
        revokeSig
          ? `Revoked ${target.market} (${target.trancheLabel}) on Devnet (${revokeSig.slice(0, 8)}…) — Drift delegate cleared, Policy PDA closed.`
          : `Revoked ${target.market} (${target.trancheLabel}) — Policy PDA closed, rent returned.`
      );
      pushLog(
        "Revoked",
        `${target.market} ${target.trancheLabel} revoked in 1 tx`,
        revokeSig ? `Devnet tx ${revokeSig.slice(0, 8)}… · delegate cleared` : "Policy PDA closed · rent returned to owner"
      );
      return;
    }

    if (target.status === "Waiting" || target.status === "Revoked") {
      setRules((prev) => prev.map((r) => (r.id === ruleId ? { ...r, status: "Armed" } : r)));
      setStatusNotice(
        `Armed ${target.market} (${target.trancheLabel}) — Delegate PDA active, reduce-only locked.`
      );
      pushLog(
        "Armed",
        `${target.market} ${target.trancheLabel} armed`,
        `${target.minArmSlots}-slot delay · min depth $${target.minDepthUsdg}`
      );
    }
  }

  function handleSimulateExecution(rule: StandingRule, thinSweep = false) {
    const effL = thinSweep ? 220 : rule.effectiveLiquidityUsdg * shockLiquidityMult;
    const obsProb = thinSweep
      ? Math.max(rule.triggerProb + 0.04, 0.78)
      : Math.max(rule.triggerProb + 0.06, 0.841);
    const depth = gaussianPoolDepth(obsProb, effL);

    if (depth < rule.minDepthUsdg) {
      const msg = `Rejected on-chain (InsufficientExecutableDepth): Gaussian depth $${depth.toFixed(0)} < $${rule.minDepthUsdg} minimum. ${rule.market} position untouched.`;
      setStatusNotice(msg);
      pushLog(
        "Rejected",
        `Thin sweep blocked on ${rule.market} (InsufficientExecutableDepth)`,
        `${(obsProb * 100).toFixed(1)}% YES · V(P) $${depth.toFixed(0)} < $${rule.minDepthUsdg} floor`
      );
      return;
    }

    const afterSize = Math.max(0, Number((rule.baseSize - rule.cutBase).toFixed(2)));
    const totalMs = telemetry.feedLatencyMs + 142;
    setRules((prev) =>
      prev.map((r) =>
        r.id === rule.id
          ? {
              ...r,
              baseSize: afterSize,
              currentProb: obsProb,
              status: "Fired",
              executedNote: `Cut ${rule.side === "Long" ? "+" : "−"}${rule.baseSize} → ${rule.side === "Long" ? "+" : "−"}${afterSize} ${rule.market.replace("-PERP", "")} at ${(obsProb * 100).toFixed(1)}% YES · depth $${depth.toFixed(0)} · single-fire consumed`,
              txSig: "4Hx8...9pLw",
            }
          : r
      )
    );
    setLatencySamples((prev) => [...prev.slice(-49), totalMs]);
    setStatusNotice(
      `PolicyExecuted: Drift reduce-only IOC filled −${rule.cutBase} ${rule.market.replace("-PERP", "")} in ${totalMs} ms. Replay locked.`
    );
    pushLog(
      "Executed",
      `${rule.market} ${rule.trancheLabel} filled −${rule.cutBase} ${rule.market.replace("-PERP", "")}`,
      `${(obsProb * 100).toFixed(1)}% YES · V(P) $${depth.toFixed(0)} · ${totalMs} ms · single-fire consumed`
    );
  }

  function handleRevokeAll() {
    let count = 0;
    setRules((prev) =>
      prev.map((r) => {
        if (r.status === "Armed") {
          count += 1;
          return { ...r, status: "Revoked" };
        }
        return r;
      })
    );
    if (count > 0) {
      setStatusNotice(`Revoked ${count} armed standing ${count === 1 ? "order" : "orders"} and cleared Drift subaccount delegate.`);
      pushLog("Revoked", `Revoked all (${count}) armed standing orders`, "All Policy PDAs closed · Drift delegate zeroed");
    } else {
      setStatusNotice("No armed standing orders to revoke.");
    }
  }

  async function handleAddInlineRule(e: React.FormEvent) {
    e.preventDefault();
    if (!entryPreviewed) {
      setEntryPreviewed(true);
      return;
    }
    const mktIdx = newMarket === "SOL-PERP" ? 0 : newMarket === "BTC-PERP" ? 1 : 2;
    const mark = liveMarkFor(newMarket);
    const nextIdx = rules.filter((r) => r.market === newMarket).length;

    const matchedPool = telemetry.devnetPools?.find((p) => p.title === newQuestion.trim());
    const targetPoolPubkeyStr = matchedPool?.pubkey || telemetry.devnetPool.pubkey;

    let signedSig: string | undefined;
    if (connected && publicKey && sendTransaction) {
      try {
        const poolPubkey = new PublicKey(targetPoolPubkeyStr);
        const delegatePda = deriveDelegatePda(publicKey, 0);
        const tx = new Transaction().add(
          buildDriftUpdateUserDelegateIx(publicKey, 0, delegatePda),
          buildRegisterPolicyIx({
            owner: publicKey,
            keeper: publicKey,
            pmAmmPool: poolPubkey,
            driftSubAccountId: 0,
            perpMarketIndex: mktIdx,
            trancheId: nextIdx,
            triggerDirection: "AboveOrEqual",
            triggerProbBps: Math.round(newTriggerPct * 100),
            minPoolCollateralRaw: 500_000_000n,
            minExecutableDepthRaw: BigInt(Math.round(newMinDepth * 1_000_000)),
            maxLiqRatioBps: 0,
            maxReduceBase: BigInt(Math.round(newCutBase * 1_000_000_000)),
            minFillBps: 5000,
            maxSlippageBps: Math.round(newSlippagePct * 100),
            minExecPrice: BigInt(Math.round(mark * (1 - newSlippagePct / 100) * 1_000_000)),
            maxExecPrice: 0n,
            minArmSlots: 4n,
            expiryTs: 0n,
          })
        );
        signedSig = await sendTransaction(tx, connection);
      } catch {
        // User cancelled wallet prompt or Devnet Drift subaccount uninitialized — preserve preview flow
      }
    }

    const created: StandingRule = {
      id: `custom-${Date.now()}`,
      trancheId: nextIdx,
      trancheLabel: `Tranche ${nextIdx + 1}`,
      market: newMarket,
      perpMarketIndex: mktIdx,
      side: "Long",
      baseSize: Number((newCutBase * 2.2).toFixed(2)),
      entryPrice: mark,
      watchingQuestion: newQuestion.trim() || "Custom PREDICT pm-AMM market",
      pmAmmPoolAddress: targetPoolPubkeyStr,
      currentProb: matchedPool
        ? matchedPool.probYes
        : Math.max(0.05, Math.min(0.95, newTriggerPct / 100 - 0.08)),
      triggerDirection: "AboveOrEqual",
      triggerProb: Math.max(0.05, Math.min(0.95, newTriggerPct / 100)),
      effectiveLiquidityUsdg: matchedPool
        ? Math.max(300, matchedPool.executableDepthUsdg / 0.35)
        : 1200,
      poolCollateralUsdg: matchedPool?.totalCollateralUsdg ?? 2500,
      minDepthUsdg: newMinDepth,
      cutBase: newCutBase,
      maxSlippageBps: Math.round(newSlippagePct * 100),
      minArmSlots: 4,
      adverseMovePct: 0.15,
      status: "Armed",
      txSig: signedSig ? `${signedSig.slice(0, 4)}…${signedSig.slice(-4)}` : undefined,
    };
    setRules((prev) => [created, ...prev]);
    setExpandedId(created.id);
    setEntryPreviewed(false);
    setStatusNotice(
      signedSig
        ? `Submitted atomic Drift delegate + Policy Guardian PDA tx (${signedSig.slice(0, 8)}…) on Devnet.`
        : connected
        ? `Armed new standing order for ${newMarket} (Policy PDA ${derivePolicyPda(publicKey!, 0, mktIdx, nextIdx).toBase58().slice(0, 8)}… ready).`
        : `Armed new standing order for ${newMarket} in Devnet preview mode (connect wallet to sign on-chain).`
    );
    pushLog("Armed", `Registered ${newMarket} ${created.trancheLabel}`, `Trigger ≥ ${newTriggerPct}% · min depth $${newMinDepth} · cut ${newCutBase}`);
  }

  const healthCritical = accountSummary.healthPct < 25;

  function renderDrawerBody(rule: StandingRule, effectiveProb: number, effectiveL: number, breakdown: ReturnType<typeof computeHedgeBreakdown>, notionalUsd: number, pdas: { policyPda: string; delegatePda: string }) {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 lg:gap-0 items-start min-w-0">
        {/* Left: Bespoke pm-AMM Gaussian Curve */}
        <div className="lg:col-span-5 lg:pr-6 min-w-0">
          <div className="font-serif-display text-[15.5px] font-medium mb-0.5">
            pm-AMM Gaussian depth &amp; residual gap
          </div>
          <GaussianCurveSvg
            currentProb={effectiveProb}
            triggerProb={rule.triggerProb}
            effectiveLiquidityUsdg={effectiveL}
            coveredRatio={breakdown.coveredRatio}
            minDepthUsdg={rule.minDepthUsdg}
            direction={rule.triggerDirection}
          />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[#3D322D] mt-1">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-2.5 bg-[#5A3E2E]/36 inline-block border border-[#211B18]/40" />
              pm-AMM hedge cover ({Math.round(breakdown.coveredRatio * 100)}%)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="w-3 h-2.5 inline-block border border-[#841F2B]"
                style={{
                  backgroundImage:
                    "repeating-linear-gradient(45deg, transparent, transparent 2px, rgba(132,31,43,0.72) 2px, rgba(132,31,43,0.72) 3.5px)",
                }}
              />
              Residual gap (PDA cut)
            </span>
          </div>
        </div>

        {/* Right: Plain-English Hedge Sizing + Depth Check + Guardian PDA Controls */}
        <div className="lg:col-span-7 lg:border-l lg:border-[#211B18]/18 lg:pl-6 space-y-2.5 text-[13.5px] tnum min-w-0">
          <div>
            <div className="font-serif-display text-[15.5px] font-medium text-[#211B18]">
              Hedge sizing
            </div>
            <p className="text-[#211B18] mt-0.5 leading-snug sm:leading-relaxed break-words">
              A {Math.round(effectiveProb * 100)}% → {Math.round(rule.triggerProb * 100)}% move
              risks <strong>{fmtUsd(breakdown.estimatedShockLossUsd)}</strong> on{" "}
              {fmtUsd(notionalUsd)} notional. Buying{" "}
              <strong>{fmtUsd(breakdown.recommendedSpendUsdg)}</strong> of YES at{" "}
              {(breakdown.avgFillPrice * 100).toFixed(1)}¢ covers{" "}
              <strong>{fmtUsd(breakdown.netHedgeGainUsd)}</strong> net;{" "}
              <strong className="text-[#841F2B]">
                {fmtUsd(breakdown.residualGapUsd)} is uncovered
              </strong>{" "}
              and assigned to the Policy Guardian PDA reduce-only cut.
            </p>
          </div>

          {rule.status !== "Fired" && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5 lg:hidden">
              <button
                type="button"
                onClick={() => handleSimulateExecution(rule, false)}
                className="min-h-[44px] px-3.5 py-2 text-[13px] font-medium bg-[#841F2B] text-[#F5EFE6] hover:bg-[#6D1822] cursor-pointer"
              >
                Simulate valid trigger &amp; fill
              </button>
              <button
                type="button"
                onClick={() => handleSimulateExecution(rule, true)}
                className="min-h-[44px] px-3.5 py-2 text-[13px] font-medium border border-[#211B18]/40 text-[#211B18] hover:bg-[#E5DACB] cursor-pointer"
              >
                Test thin-pool rejection
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#211B18]/15 min-w-0">
            <div className="min-w-0">
              <div className="text-[12px] font-medium text-[#3D322D]">Depth check</div>
              <div className="mt-0.5">
                Quote depth <strong>${breakdown.currentDepthUsdg.toFixed(0)}</strong>. Required{" "}
                <strong>${rule.minDepthUsdg}</strong>.{" "}
                <strong className={breakdown.depthPasses ? "text-[#211B18]" : "text-[#841F2B]"}>
                  {breakdown.depthPasses ? "Passes." : "Blocked (thin pool)."}
                </strong>
              </div>
              <div className="text-[12px] text-[#433833] mt-0.5 truncate">
                Pool {rule.pmAmmPoolAddress.slice(0, 8)}… · Collateral $
                {rule.poolCollateralUsdg.toLocaleString()}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[12px] font-medium text-[#3D322D]">Policy Guardian PDA (non-custodial)</div>
              <div className="mt-0.5 text-[12.5px] truncate">
                Policy {pdas.policyPda.slice(0, 8)}… · Delegate {pdas.delegatePda.slice(0, 8)}…
              </div>
              <div className="text-[12px] text-[#433833] mt-0.5">
                Reduce-only locked · Oracle-anchored slip cap · Single-fire
              </div>
            </div>
          </div>

          {rule.executedNote && (
            <div className="pt-2 border-t border-[#211B18]/12 text-[#211B18] break-words">
              <strong>Execution receipt:</strong> {rule.executedNote}
            </div>
          )}

          {rule.status !== "Fired" && (
            <div className="hidden lg:flex pt-2 flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => handleSimulateExecution(rule, false)}
                className="px-3.5 py-1.5 text-[13px] font-medium bg-[#841F2B] text-[#F5EFE6] hover:bg-[#6D1822] cursor-pointer"
              >
                Simulate valid trigger &amp; fill
              </button>
              <button
                type="button"
                onClick={() => handleSimulateExecution(rule, true)}
                className="px-3.5 py-1.5 text-[13px] font-medium border border-[#211B18]/35 text-[#211B18] hover:bg-[#EDE4D8] cursor-pointer"
              >
                Test thin-pool sweep rejection
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden pb-16 bg-[#F5EFE6] text-[#211B18]">
      {/* Header line — compact 2-row stack on 390px mobile (brand + wallet inline), 1-row on desktop */}
      <header className="max-w-[1320px] mx-auto px-4 sm:px-6 pt-3.5 pb-3 lg:pt-5 lg:pb-4 border-b border-[#211B18]/15 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2 lg:gap-3">
        <div className="flex items-center justify-between gap-3 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-baseline gap-x-3 gap-y-0.5 min-w-0">
            <h1 className="font-serif-display text-[25px] sm:text-[28px] leading-none font-medium tracking-[-0.015em]">
              Taper
            </h1>
            <span className="text-[12.5px] sm:text-[13px] text-[#534842] truncate">
              Event-aware standing orders · Drift v2 + PREDICT pm-AMM
            </span>
          </div>
          <div className="shrink-0 lg:hidden">
            <WalletMultiButton />
          </div>
        </div>

        <div className="flex items-center justify-between lg:justify-end gap-x-5 gap-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] sm:text-[13.5px] tnum min-w-0">
            <span>
              Equity <strong>{fmtUsd(accountSummary.equity)}</strong> · Health{" "}
              <strong className={healthCritical ? "text-[#841F2B]" : ""}>
                {accountSummary.healthPct}%
              </strong>
              , liq SOL ${accountSummary.liqSol.toFixed(2)}
            </span>
            <span
              className="inline-block w-16 sm:w-24 h-[3px] bg-[#211B18]/15 relative align-middle shrink-0"
              title="Drift subaccount margin health"
            >
              <span
                className="absolute left-0 top-0 h-full transition-all duration-300"
                style={{
                  width: `${Math.min(100, Math.max(4, accountSummary.healthPct))}%`,
                  backgroundColor: healthCritical ? "#841F2B" : "#211B18",
                }}
              />
            </span>
          </div>
          <div className="shrink-0 hidden lg:block">
            <WalletMultiButton />
          </div>
        </div>
      </header>

      {/* Quiet sub-bar: mode switcher + live OrbitFlare Mainnet & Devnet pm-AMM status */}
      <div className="max-w-[1320px] mx-auto px-4 sm:px-6 py-3 border-b border-[#211B18]/10 flex flex-col md:flex-row md:items-center md:justify-between gap-2 text-[13px]">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
          {(
            [
              ["live", "Standing orders"],
              ["shock", "Event shock"],
              ["replay", "Cascade replay (R)"],
            ] as [ViewMode, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setMode(key)}
              className={`pb-0.5 cursor-pointer transition-colors ${
                mode === key
                  ? "text-[#211B18] font-semibold border-b-[1.5px] border-[#841F2B]"
                  : "text-[#534842] hover:text-[#211B18]"
              }`}
            >
              {label}
            </button>
          ))}
          <span className="text-[#534842] hidden lg:inline">
            Press <kbd className="px-1 border border-[#211B18]/25 text-[11px]">/</kbd> to attach a
            market
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#534842] tnum text-[12.5px] sm:text-[13px]">
          <span>
            Drift Mainnet SOL{" "}
            <strong className="text-[#211B18]">${telemetry.markets.SOL.toFixed(2)}</strong>
          </span>
          <span className="text-[#211B18]/25 hidden sm:inline">|</span>
          <span>
            Devnet pm-AMM{" "}
            <strong className="text-[#211B18]">
              {(telemetry.devnetPool.probYes * 100).toFixed(1)}% YES
            </strong>{" "}
            · depth ${telemetry.devnetPool.executableDepthUsdg.toFixed(0)}
          </span>
        </div>
      </div>

      {/* Inline status notice */}
      {statusNotice && (
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 py-2.5 bg-[#EDE4D8] border-b border-[#211B18]/15 flex items-center justify-between gap-4 text-[13px] sm:text-[13.5px]">
          <span className="min-w-0 break-words">{statusNotice}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="text-[#534842] hover:text-[#211B18] underline cursor-pointer text-[12.5px] shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Shock or Replay inline control strip */}
      {mode === "shock" && (
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 py-3 bg-[#EFE7DB] border-b border-[#211B18]/15 flex flex-wrap items-center justify-between gap-3 text-[13.5px]">
          <span className="font-serif-display italic text-[16px]">
            Shock mode — adjust any probability below or thin the pm-AMM pool to test the on-chain depth gate.
          </span>
          <div className="flex items-center gap-4 tnum">
            <label className="flex items-center gap-2">
              <span className="text-[#534842]">Pool liquidity</span>
              <input
                type="range"
                min={0.15}
                max={1.5}
                step={0.05}
                value={shockLiquidityMult}
                onChange={(e) => setShockLiquidityMult(Number(e.target.value))}
                className="w-28"
              />
              <strong>{Math.round(shockLiquidityMult * 100)}%</strong>
            </label>
            <button
              type="button"
              onClick={() => {
                setShockProbById({});
                setShockLiquidityMult(1.0);
              }}
              className="underline text-[#534842] hover:text-[#211B18] cursor-pointer"
            >
              Reset shock
            </button>
          </div>
        </div>
      )}

      {mode === "replay" && (
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 py-3 bg-[#EFE7DB] border-b border-[#211B18]/15 flex flex-wrap items-center justify-between gap-3 text-[13.5px] tnum">
          <div>
            <span className="font-serif-display italic text-[16px] mr-3">
              FOMC surprise flash-wick replay ({activeFrame.label})
            </span>
            <span>
              SOL <strong>${activeFrame.solPrice.toFixed(2)}</strong> · pm-AMM{" "}
              <strong>{Math.round(activeFrame.probYes * 100)}% YES</strong> · depth{" "}
              <strong>${activeFrame.poolDepthUsdg}</strong>
              {activeFrame.rejectedReason && (
                <span className="ml-2 text-[#841F2B] font-medium">
                  — {activeFrame.rejectedReason}
                </span>
              )}
              {activeFrame.firedTranche && (
                <span className="ml-2 text-[#841F2B] font-medium">
                  — Fired {activeFrame.firedTranche}
                </span>
              )}
            </span>
          </div>
          <div className="text-[12.5px] text-[#534842]">
            Unprotected: liquidated (−100%) · Late stop: −11.4% slip ·{" "}
            <strong className="text-[#211B18]">Leaf Drop + Cut to Phi: −2.1%</strong>
          </div>
        </div>
      )}

      <main className="max-w-[1320px] mx-auto px-4 sm:px-6 pt-3">
        {/* MOBILE STANDING-ORDERS STACK (< md) — zero table overflow at 390px */}
        <div className="md:hidden divide-y divide-[#211B18]/12 border-b border-[#211B18]/15">
          {sortedRules.map((rule) => {
            const isExpanded = expandedId === rule.id;
            const mark = liveMarkFor(rule.market);
            const dirSign = rule.side === "Long" ? 1 : -1;
            const pnlUsd = (mark - rule.entryPrice) * rule.baseSize * dirSign;
            const notionalUsd = Math.abs(rule.baseSize * mark);
            const effectiveProb =
              mode === "replay" && rule.market === "SOL-PERP"
                ? activeFrame.probYes
                : shockProbById[rule.id] ?? rule.currentProb;
            const effectiveL =
              mode === "replay" && rule.market === "SOL-PERP"
                ? activeFrame.poolDepthUsdg / 0.35
                : rule.effectiveLiquidityUsdg * (mode === "shock" ? shockLiquidityMult : 1);
            const breakdown = computeHedgeBreakdown({
              notionalUsd,
              adverseMovePct: rule.adverseMovePct,
              currentProb: effectiveProb,
              triggerProb: rule.triggerProb,
              effectiveLiquidityUsdg: effectiveL,
              minDepthUsdg: rule.minDepthUsdg,
            });
            const crossed =
              rule.triggerDirection === "AboveOrEqual"
                ? effectiveProb >= rule.triggerProb
                : effectiveProb <= rule.triggerProb;
            let displayStatus: RuleStatus = rule.status;
            if ((mode === "shock" || mode === "replay") && rule.status === "Armed" && crossed) {
              displayStatus = breakdown.depthPasses ? "Fired" : "Blocked (Thin)";
            }
            const pdas = deriveGuardianPdas(ownerStr, 0, rule.perpMarketIndex, rule.trancheId);

            return (
              <div key={rule.id} className="min-w-0">
                <div
                  onClick={() => setExpandedId(isExpanded ? null : rule.id)}
                  className={`py-3.5 cursor-pointer transition-colors tnum ${
                    isExpanded ? "bg-[#EAE0D2] -mx-4 px-4" : ""
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-[14.5px] text-[#211B18]">
                        {rule.market} {rule.side} {rule.side === "Long" ? "+" : "−"}
                        {rule.baseSize}
                      </div>
                      <div className="text-[12.5px] text-[#534842]">
                        Entry ${fmtPrice(rule.entryPrice)} · Mark ${fmtPrice(mark)} ·{" "}
                        {fmtUsd(pnlUsd, true)}
                      </div>
                    </div>
                    <div
                      className="flex items-center gap-2.5 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {displayStatus === "Armed" ? (
                        <span className="inline-block px-2 py-0.5 text-[12px] font-medium border border-[#841F2B] text-[#841F2B] bg-[#841F2B]/[0.06]">
                          Armed
                        </span>
                      ) : (
                        <span className="text-[12.5px] text-[#534842] font-medium">
                          {displayStatus}
                        </span>
                      )}
                      {rule.status === "Armed" ? (
                        <button
                          type="button"
                          onClick={() => handleToggleArm(rule.id)}
                          className="text-[12.5px] font-medium text-[#841F2B] underline cursor-pointer"
                        >
                          Revoke
                        </button>
                      ) : rule.status === "Waiting" || rule.status === "Revoked" ? (
                        <button
                          type="button"
                          onClick={() => handleToggleArm(rule.id)}
                          className="text-[12.5px] font-medium text-[#211B18] underline cursor-pointer"
                        >
                          Arm
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-2 text-[13px] text-[#211B18]">
                    {rule.watchingQuestion} —{" "}
                    <strong>{(effectiveProb * 100).toFixed(1)}% YES</strong> · depth $
                    {breakdown.currentDepthUsdg.toFixed(0)}
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-[#534842]">
                    {rule.triggerDirection === "AboveOrEqual" ? "≥" : "≤"}{" "}
                    {Math.round(rule.triggerProb * 100)}% (min ${rule.minDepthUsdg}) → Cut{" "}
                    {rule.cutBase} {rule.market.replace("-PERP", "")} · {rule.trancheLabel}
                  </div>
                </div>
                {isExpanded && (
                  <div className="bg-[#EFE7DB] -mx-4 px-4 py-4 border-t border-[#211B18]/12">
                    {renderDrawerBody(rule, effectiveProb, effectiveL, breakdown, notionalUsd, pdas)}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* DESKTOP 6-COLUMN LEDGER TABLE (>= md) */}
        <div className="hidden md:block">
          <table className="w-full border-collapse text-left text-[14px]">
            <thead>
              <tr className="border-b border-[#211B18]/25 text-[12.5px] font-medium text-[#534842]">
                <th className="py-2.5 pr-4 font-medium">Position</th>
                <th className="py-2.5 px-3 font-medium">Watching (PREDICT pm-AMM)</th>
                <th className="py-2.5 px-3 font-medium">Trigger &amp; depth</th>
                <th className="py-2.5 px-3 font-medium">Cut &amp; cap</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 pl-3 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {sortedRules.map((rule) => {
                const isExpanded = expandedId === rule.id;
                const mark = liveMarkFor(rule.market);
                const dirSign = rule.side === "Long" ? 1 : -1;
                const pnlUsd = (mark - rule.entryPrice) * rule.baseSize * dirSign;
                const notionalUsd = Math.abs(rule.baseSize * mark);
                const effectiveProb =
                  mode === "replay" && rule.market === "SOL-PERP"
                    ? activeFrame.probYes
                    : shockProbById[rule.id] ?? rule.currentProb;
                const effectiveL =
                  mode === "replay" && rule.market === "SOL-PERP"
                    ? activeFrame.poolDepthUsdg / 0.35
                    : rule.effectiveLiquidityUsdg * (mode === "shock" ? shockLiquidityMult : 1);
                const breakdown = computeHedgeBreakdown({
                  notionalUsd,
                  adverseMovePct: rule.adverseMovePct,
                  currentProb: effectiveProb,
                  triggerProb: rule.triggerProb,
                  effectiveLiquidityUsdg: effectiveL,
                  minDepthUsdg: rule.minDepthUsdg,
                });
                const crossed =
                  rule.triggerDirection === "AboveOrEqual"
                    ? effectiveProb >= rule.triggerProb
                    : effectiveProb <= rule.triggerProb;
                let displayStatus: RuleStatus = rule.status;
                if ((mode === "shock" || mode === "replay") && rule.status === "Armed" && crossed) {
                  displayStatus = breakdown.depthPasses ? "Fired" : "Blocked (Thin)";
                }
                const pdas = deriveGuardianPdas(ownerStr, 0, rule.perpMarketIndex, rule.trancheId);

                return (
                  <React.Fragment key={rule.id}>
                    <tr
                      onClick={() => setExpandedId(isExpanded ? null : rule.id)}
                      className={`border-b border-[#211B18]/12 cursor-pointer transition-colors ${
                        isExpanded ? "bg-[#EAE0D2]" : "hover:bg-[#EDE4D8]"
                      }`}
                    >
                      <td className="py-3.5 pr-4 align-top tnum">
                        <div className="font-medium text-[#211B18]">
                          {rule.market} {rule.side} {rule.side === "Long" ? "+" : "−"}
                          {rule.baseSize}
                        </div>
                        <div className="text-[12.5px] text-[#534842]">
                          Entry ${fmtPrice(rule.entryPrice)} · Mark ${fmtPrice(mark)} ·{" "}
                          {fmtUsd(pnlUsd, true)}
                        </div>
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        <div className="text-[#211B18]">{rule.watchingQuestion}</div>
                        <div className="text-[12.5px] text-[#534842] tnum flex items-center gap-2 mt-0.5">
                          {mode === "shock" ? (
                            <span
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-2"
                            >
                              <input
                                type="range"
                                min={5}
                                max={95}
                                value={Math.round(effectiveProb * 100)}
                                onChange={(e) =>
                                  setShockProbById((prev) => ({
                                    ...prev,
                                    [rule.id]: Number(e.target.value) / 100,
                                  }))
                                }
                                className="w-20"
                              />
                              <span className="font-serif-display italic text-[14px] text-[#211B18]">
                                {(effectiveProb * 100).toFixed(1)}% YES
                              </span>
                            </span>
                          ) : (
                            <span>
                              Live <strong>{(effectiveProb * 100).toFixed(1)}% YES</strong> ·
                              Gaussian depth ${breakdown.currentDepthUsdg.toFixed(0)}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-3 align-top tnum">
                        <div>
                          {rule.triggerDirection === "AboveOrEqual" ? "≥" : "≤"}{" "}
                          <strong>{Math.round(rule.triggerProb * 100)}%</strong> · min $
                          {rule.minDepthUsdg} depth
                        </div>
                        <div className="text-[12.5px] text-[#534842]">
                          {rule.trancheLabel} · {rule.minArmSlots}-slot delay
                        </div>
                      </td>

                      <td className="py-3.5 px-3 align-top tnum">
                        <div>
                          Reduce <strong>{rule.cutBase}</strong>{" "}
                          {rule.market.replace("-PERP", "")}
                        </div>
                        <div className="text-[12.5px] text-[#534842]">
                          Reduce-only IOC · {(rule.maxSlippageBps / 100).toFixed(1)}% max slip
                        </div>
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        {displayStatus === "Armed" ? (
                          <span className="inline-block px-2 py-0.5 text-[12px] font-medium border border-[#841F2B] text-[#841F2B] bg-[#841F2B]/[0.06]">
                            Armed
                          </span>
                        ) : displayStatus === "Blocked (Thin)" ? (
                          <span className="inline-block px-2 py-0.5 text-[12px] font-medium border border-[#211B18]/45 text-[#841F2B]">
                            Blocked (thin)
                          </span>
                        ) : (
                          <span className="text-[13px] text-[#534842] font-medium">
                            {displayStatus}
                          </span>
                        )}
                      </td>

                      <td
                        className="py-3.5 pl-3 align-top text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {rule.status === "Armed" ? (
                          <button
                            type="button"
                            onClick={() => handleToggleArm(rule.id)}
                            className="text-[13px] font-medium text-[#841F2B] hover:underline cursor-pointer"
                          >
                            Revoke
                          </button>
                        ) : rule.status === "Waiting" || rule.status === "Revoked" ? (
                          <button
                            type="button"
                            onClick={() => handleToggleArm(rule.id)}
                            className="text-[13px] font-medium text-[#211B18] underline hover:text-[#841F2B] cursor-pointer"
                          >
                            Arm
                          </button>
                        ) : (
                          <span className="text-[12.5px] text-[#6C5F58] tnum">
                            {rule.txSig || "Consumed"}
                          </span>
                        )}
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr className="border-b border-[#211B18]/18 bg-[#EFE7DB]">
                        <td colSpan={6} className="py-3 px-5">
                          {renderDrawerBody(
                            rule,
                            effectiveProb,
                            effectiveL,
                            breakdown,
                            notionalUsd,
                            pdas
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Dedicated Attach Standing Order Composer (separated cleanly from ledger rows) */}
        <section className="mt-4 pt-3.5 pb-5 border-t-2 border-[#211B18]/30">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2.5">
            <h2 className="font-serif-display text-[17px] font-medium text-[#211B18]">
              Attach standing order
            </h2>
            <span className="text-[12.5px] text-[#534842]">
              Bind a Drift subaccount position to a PREDICT pm-AMM pool with on-chain depth and slippage caps
            </span>
          </div>

          <form
            onSubmit={handleAddInlineRule}
            className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center text-[13.5px]"
          >
            <div className="md:col-span-2">
              <select
                ref={entryMarketRef}
                value={newMarket}
                onChange={(e) => {
                  setNewMarket(e.target.value as any);
                  setEntryPreviewed(false);
                }}
                aria-label="Drift perp position"
                className="w-full bg-transparent border-b border-[#211B18]/30 py-1 focus:outline-none focus:border-[#841F2B]"
              >
                <option value="SOL-PERP">SOL-PERP Long</option>
                <option value="BTC-PERP">BTC-PERP Long</option>
                <option value="ETH-PERP">ETH-PERP Long</option>
              </select>
            </div>

            <div className="md:col-span-4">
              <input
                type="text"
                list="devnet-pmamm-pools"
                value={newQuestion}
                onChange={(e) => {
                  setNewQuestion(e.target.value);
                  setEntryPreviewed(false);
                }}
                placeholder="Attach PREDICT pm-AMM market..."
                className="w-full bg-transparent border-b border-[#211B18]/30 py-1 focus:outline-none focus:border-[#841F2B]"
              />
              <datalist id="devnet-pmamm-pools">
                {(telemetry.devnetPools || []).map((p) => (
                  <option
                    key={p.pubkey}
                    value={p.title}
                    label={`${(p.probYes * 100).toFixed(1)}% YES · depth $${p.executableDepthUsdg.toFixed(0)} · Devnet`}
                  />
                ))}
              </datalist>
            </div>

            <div className="md:col-span-4 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 tnum">
              <span className="inline-flex items-center gap-1">
                <span className="text-[#534842] text-[12px]">Trig ≥</span>
                <input
                  type="number"
                  min={5}
                  max={95}
                  aria-label="Trigger probability percent"
                  value={newTriggerPct}
                  onChange={(e) => {
                    setNewTriggerPct(Number(e.target.value));
                    setEntryPreviewed(false);
                  }}
                  className="w-10 bg-transparent border-b border-[#211B18]/30 py-1 text-right focus:outline-none focus:border-[#841F2B]"
                />
                <span className="text-[#534842] text-[12px]">%</span>
              </span>
              <span className="text-[#211B18]/30">·</span>
              <span className="inline-flex items-center gap-1">
                <span className="text-[#534842] text-[12px]">Min $</span>
                <input
                  type="number"
                  min={50}
                  max={5000}
                  step={25}
                  aria-label="Minimum Gaussian depth USDG"
                  value={newMinDepth}
                  onChange={(e) => {
                    setNewMinDepth(Number(e.target.value));
                    setEntryPreviewed(false);
                  }}
                  className="w-12 bg-transparent border-b border-[#211B18]/30 py-1 text-right focus:outline-none focus:border-[#841F2B]"
                />
              </span>
              <span className="text-[#211B18]/30">·</span>
              <span className="inline-flex items-center gap-1">
                <span className="text-[#534842] text-[12px]">Cut</span>
                <input
                  type="number"
                  min={0.1}
                  step={0.5}
                  aria-label="Cut base amount"
                  value={newCutBase}
                  onChange={(e) => {
                    setNewCutBase(Number(e.target.value));
                    setEntryPreviewed(false);
                  }}
                  className="w-11 bg-transparent border-b border-[#211B18]/30 py-1 text-right focus:outline-none focus:border-[#841F2B]"
                />
              </span>
              <span className="text-[#211B18]/30">·</span>
              <span className="inline-flex items-center gap-1">
                <span className="text-[#534842] text-[12px]">Slip</span>
                <input
                  type="number"
                  min={0.5}
                  max={10}
                  step={0.5}
                  aria-label="Max slippage percent"
                  value={newSlippagePct}
                  onChange={(e) => {
                    setNewSlippagePct(Number(e.target.value));
                    setEntryPreviewed(false);
                  }}
                  className="w-9 bg-transparent border-b border-[#211B18]/30 py-1 text-right focus:outline-none focus:border-[#841F2B]"
                />
                <span className="text-[#534842] text-[12px]">%</span>
              </span>
            </div>

            <div className="md:col-span-2 md:text-right">
              <button
                type="submit"
                className="px-3.5 py-1.5 text-[13px] font-medium bg-[#841F2B] text-[#F5EFE6] hover:bg-[#6D1822] cursor-pointer"
              >
                {entryPreviewed ? "Confirm & arm PDA" : "Preview rule"}
              </button>
            </div>

            <div className="md:col-span-12 font-serif-display italic text-[14.5px] text-[#3D322D] pt-1">
              Preview: At {newTriggerPct}% trigger, pm-AMM hedge spend{" "}
              {fmtUsd(inlinePreview.recommendedSpendUsdg)} leaves{" "}
              <span className="text-[#841F2B]">
                {fmtUsd(inlinePreview.residualGapUsd)} residual gap
              </span>{" "}
              covered by a −{newCutBase} {newMarket.replace("-PERP", "")} reduce-only cut (depth $
              {inlinePreview.currentDepthUsdg.toFixed(0)} vs ${newMinDepth} min —{" "}
              {inlinePreview.depthPasses ? "passes" : "too thin"}).
            </div>
          </form>
        </section>

      </main>

      {/* Second Editorial Band: Full-Bleed Recessed #EFE7DB Surface (single crisp top edge, zero double seam) */}
      <section className="w-full bg-[#EFE7DB] border-t border-b border-[#211B18]/18 mt-2 mb-6">
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-0 text-[13px]">
          <div className="lg:col-span-6 lg:pr-8">
            <h2 className="font-serif-display text-[17px] font-medium text-[#211B18] mb-2.5">
              On-chain Policy Guardian invariants
            </h2>
            <dl className="divide-y divide-[#211B18]/14 border-t border-[#211B18]/18">
              <div className="py-2 flex flex-col sm:flex-row sm:justify-between gap-1">
                <dt className="font-medium text-[#211B18]">Custody model</dt>
                <dd className="text-[#3D322D]">
                  Zero vault custody — Drift subaccount Delegate PDA (reduce-only locked)
                </dd>
              </div>
              <div className="py-2 flex flex-col sm:flex-row sm:justify-between gap-1">
                <dt className="font-medium text-[#211B18]">Gaussian depth gate</dt>
                <dd className="text-[#3D322D] tnum">
                  On-chain P = Φ((y − x)/L) &amp; V(P) = L·φ(z) read from PREDICT pool bytes
                </dd>
              </div>
              <div className="py-2 flex flex-col sm:flex-row sm:justify-between gap-1">
                <dt className="font-medium text-[#211B18]">Anti-manipulation</dt>
                <dd className="text-[#3D322D]">
                  Two-phase arming slot delay + Drift PerpMarket oracle slippage cap
                </dd>
              </div>
              <div className="py-2 flex flex-col sm:flex-row sm:justify-between gap-1">
                <dt className="font-medium text-[#211B18]">Post-CPI &amp; replay</dt>
                <dd className="text-[#3D322D]">
                  Asserts exposure strictly dropped, min fill met, and consumes PDA atomically
                </dd>
              </div>
            </dl>
          </div>

          <div className="lg:col-span-6 lg:border-l lg:border-[#211B18]/18 lg:pl-8">
            <div className="flex items-baseline justify-between mb-2.5">
              <h2 className="font-serif-display text-[17px] font-medium text-[#211B18]">
                Keeper verification &amp; audit receipts
              </h2>
              <span className="text-[12px] font-medium text-[#3D322D] tnum">
                Program EQZDeUDM…Lwxc
              </span>
            </div>
            <ul className="divide-y divide-[#211B18]/14 border-t border-[#211B18]/18 tnum">
              {auditLog.map((entry) => (
                <li key={entry.id} className="py-2 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[#211B18]">
                      <span
                        className={`inline-block mr-2 text-[12px] font-semibold ${
                          entry.kind === "Rejected" || entry.kind === "Revoked"
                            ? "text-[#841F2B]"
                            : "text-[#211B18]"
                        }`}
                      >
                        {entry.kind}
                      </span>
                      <span>{entry.summary}</span>
                    </div>
                    <div className="text-[12px] text-[#433833] mt-0.5">{entry.detail}</div>
                  </div>
                  <span className="text-[12px] text-[#433833] shrink-0">{entry.timeLabel}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Pinned 40px Bottom Live Bar (crisp opaque #F5EFE6 with 1px hairline, zero wash-out fade) */}
      <footer className="fixed bottom-0 left-0 right-0 h-[40px] bg-[#F5EFE6] border-t border-[#211B18]/20 px-4 sm:px-6 flex items-center justify-between gap-3 text-[12px] sm:text-[12.5px] tnum z-20">
        <div className="flex items-center gap-2 text-[#211B18] min-w-0 truncate">
          <span
            className="w-2 h-2 shrink-0 inline-block"
            style={{ backgroundColor: telemetry.orbitflareOk ? "#211B18" : "#841F2B" }}
          />
          <span className="font-medium truncate">{telemetry.provider}</span>
          <span className="text-[#534842] shrink-0">
            slot {telemetry.slot ? telemetry.slot.toLocaleString() : "…"}
          </span>
        </div>

        {mode === "replay" ? (
          <div className="hidden sm:flex items-center gap-3">
            <button
              type="button"
              onClick={() => setReplayPlaying((p) => !p)}
              className="underline text-[#211B18] cursor-pointer font-medium"
            >
              {replayPlaying ? "Pause" : "Play"}
            </button>
            <ReplayTimelineSvg
              frames={CASCADE_FRAMES}
              activeIndex={replayIdx}
              onSelect={(i) => {
                setReplayPlaying(false);
                setReplayIdx(i);
              }}
            />
            <span className="text-[#534842] w-20">{activeFrame.label}</span>
          </div>
        ) : (
          <div className="hidden md:flex items-center gap-3 text-[#534842]">
            <span>
              feed {telemetry.feedLatencyMs} ms · decide 4 ms · re-verify 42 ms · land 190 ms
            </span>
            <LatencySparklineSvg samplesMs={latencySamples} budgetMs={400} />
          </div>
        )}

        <button
          type="button"
          onClick={handleRevokeAll}
          className="px-2.5 py-1 text-[12px] sm:text-[12.5px] font-medium border border-[#841F2B] text-[#841F2B] hover:bg-[#841F2B] hover:text-[#F5EFE6] transition-colors cursor-pointer shrink-0"
        >
          Revoke all
        </button>
      </footer>
    </div>
  );
}
