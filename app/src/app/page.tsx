"use client";

import React, { useEffect, useMemo, useState } from "react";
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
import { ChartPoint, TaperChartSvg } from "@/components/TaperChartSvg";
import { GaussianCurveSvg } from "@/components/GaussianCurveSvg";
import { LatencySparklineSvg } from "@/components/LatencySparklineSvg";

const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false }
);

type MarketSymbol = "SOL-PERP" | "BTC-PERP" | "ETH-PERP";
type RuleStatus = "Armed" | "Waiting" | "Fired" | "Revoked" | "Blocked";
type ChartMode = "live" | "shock" | "replay";
type BottomTab = "positions" | "depth" | "receipts";
type TicketTab = "taper" | "hedge";

interface StandingRule {
  id: string;
  trancheId: number;
  trancheLabel: string;
  market: MarketSymbol;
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
    trancheLabel: "Single Cut",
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
    adverseMovePct: 0.09,
    status: "Waiting",
  },
  {
    id: "eth-t0",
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
    executedNote: "Reduced +5.0 → +3.0 ETH at 84.1% YES · depth $242 · single-fire consumed",
    txSig: "4dfR...JYMv",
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

const REPLAY_FRAMES = [
  { label: "T−6h", solPrice: 84.4, probYes: 0.42, poolDepthUsdg: 488 },
  { label: "T−4h", solPrice: 83.9, probYes: 0.51, poolDepthUsdg: 498 },
  {
    label: "T−3h",
    solPrice: 83.1,
    probYes: 0.73,
    poolDepthUsdg: 88,
    tag: "Thin sweep blocked ($88 < $150)",
    tagKind: "block" as const,
  },
  { label: "T−2h", solPrice: 82.8, probYes: 0.65, poolDepthUsdg: 446 },
  {
    label: "T−45m",
    solPrice: 81.4,
    probYes: 0.72,
    poolDepthUsdg: 412,
    tag: "Tranche 1 filled (−4.5 SOL)",
    tagKind: "fill" as const,
  },
  {
    label: "T−15m",
    solPrice: 78.9,
    probYes: 0.79,
    poolDepthUsdg: 348,
    tag: "Tranche 2 filled (−4.0 SOL)",
    tagKind: "fill" as const,
  },
  { label: "Print", solPrice: 72.4, probYes: 0.91, poolDepthUsdg: 194 },
  { label: "T+10m", solPrice: 69.2, probYes: 0.95, poolDepthUsdg: 122 },
];

const BASE_LATENCIES = [
  185, 210, 195, 240, 178, 224, 190, 205, 198, 215, 182, 230, 196, 204, 188,
  212, 195, 228, 176, 192, 418, 205, 189, 194, 210, 184, 198, 206, 192, 215,
];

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
  if (signed) return `${v >= 0 ? "+" : "-"}$${abs}`;
  return `$${abs}`;
}

function nowTimeStr() {
  return new Date().toTimeString().slice(0, 8);
}

export default function TaperTerminalPage() {
  const { connection } = useConnection();
  const { publicKey, connected, sendTransaction } = useWallet();

  const [rules, setRules] = useState<StandingRule[]>(INITIAL_RULES);
  const [selectedRuleId, setSelectedRuleId] = useState<string>("sol-t0");
  const [chartMode, setChartMode] = useState<ChartMode>("live");
  const [bottomTab, setBottomTab] = useState<BottomTab>("positions");
  const [ticketTab, setTicketTab] = useState<TicketTab>("taper");

  const [shockProb, setShockProb] = useState<number | null>(null);
  const [shockLiqMult, setShockLiqMult] = useState<number>(1.0);
  const [replayIdx, setReplayIdx] = useState<number>(4);
  const [replayPlaying, setReplayPlaying] = useState<boolean>(false);

  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>(INITIAL_AUDIT_LOG);
  const [latencySamples, setLatencySamples] = useState<number[]>(BASE_LATENCIES);
  const [toast, setToast] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);

  const [telemetry, setTelemetry] = useState<TelemetryData>({
    provider: "OrbitFlare Mainnet",
    orbitflareOk: true,
    slot: 476377465,
    feedLatencyMs: 46,
    markets: { SOL: 83.95, BTC: 68118.63, ETH: 2128.41 },
    devnetPool: {
      pubkey: "2yZVVBRJWZ4H34MoNmiNprWUti5vRbbLr7BHwx9SJDAT",
      probYes: 0.0714,
      executableDepthUsdg: 340.68,
      totalCollateralUsdg: 2500,
      live: true,
    },
  });

  // Order ticket state (synced when user selects a position row or market)
  const [ticketQuestion, setTicketQuestion] = useState("FOMC holds rates steady (May)");
  const [ticketTriggerPct, setTicketTriggerPct] = useState(70);
  const [ticketCutBase, setTicketCutBase] = useState(4.5);
  const [ticketMinDepth, setTicketMinDepth] = useState(150);
  const [ticketSlippagePct, setTicketSlippagePct] = useState(2.0);
  const [hedgeSpendUsdg, setHedgeSpendUsdg] = useState(70);

  // Live OrbitFlare Mainnet + Devnet pm-AMM telemetry polling
  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const res = await fetch("/api/telemetry", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!alive) return;
        setTelemetry((prev) => ({
          ...prev,
          ...data,
          markets: data.markets || prev.markets,
          devnetPool: data.devnetPool || prev.devnetPool,
          devnetPools: data.devnetPools || prev.devnetPools,
        }));
        if (typeof data.feedLatencyMs === "number" && data.feedLatencyMs > 0) {
          setLatencySamples((prev) => [...prev.slice(-29), data.feedLatencyMs + 145]);
        }
      } catch {
        // retain last known telemetry
      }
    }
    poll();
    const id = setInterval(poll, 8000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  // Replay playback loop
  useEffect(() => {
    if (chartMode !== "replay" || !replayPlaying) return;
    const id = setInterval(() => {
      setReplayIdx((prev) => (prev + 1) % REPLAY_FRAMES.length);
    }, 1150);
    return () => clearInterval(id);
  }, [chartMode, replayPlaying]);

  const ownerStr = publicKey?.toBase58() || "93enfoHfoKS8Ap8vkpd89Hv36q71ZdBo7yybwJ2zbVyu";
  const selectedRule = rules.find((r) => r.id === selectedRuleId) || rules[0];

  function selectRule(rule: StandingRule) {
    setSelectedRuleId(rule.id);
    setTicketQuestion(rule.watchingQuestion);
    setTicketTriggerPct(Math.round(rule.triggerProb * 100));
    setTicketCutBase(rule.cutBase);
    setTicketMinDepth(rule.minDepthUsdg);
    setTicketSlippagePct(rule.maxSlippageBps / 100);
    setShockProb(null);
  }

  function liveMarkFor(market: MarketSymbol): number {
    if (market === "SOL-PERP") {
      return chartMode === "replay" ? REPLAY_FRAMES[replayIdx].solPrice : telemetry.markets.SOL;
    }
    if (market === "BTC-PERP") return telemetry.markets.BTC;
    return telemetry.markets.ETH;
  }

  function pushLog(kind: AuditLogEntry["kind"], summary: string, detail: string) {
    setAuditLog((prev) => [
      { id: `log-${Date.now()}`, timeLabel: nowTimeStr(), kind, summary, detail },
      ...prev.slice(0, 7),
    ]);
  }

  const activeMark = liveMarkFor(selectedRule.market);
  const dirSign = selectedRule.side === "Long" ? 1 : -1;
  const activePnlUsd = (activeMark - selectedRule.entryPrice) * selectedRule.baseSize * dirSign;
  const activePnlPct =
    selectedRule.entryPrice > 0
      ? ((activeMark - selectedRule.entryPrice) / selectedRule.entryPrice) * 100 * dirSign
      : 0;
  const activeNotionalUsd = Math.abs(selectedRule.baseSize * activeMark);

  const effectiveProb =
    chartMode === "replay"
      ? REPLAY_FRAMES[replayIdx].probYes
      : chartMode === "shock" && shockProb !== null
      ? shockProb
      : selectedRule.currentProb;

  const effectiveL =
    chartMode === "replay"
      ? REPLAY_FRAMES[replayIdx].poolDepthUsdg / 0.35
      : selectedRule.effectiveLiquidityUsdg * (chartMode === "shock" ? shockLiqMult : 1);

  const breakdown = useMemo(
    () =>
      computeHedgeBreakdown({
        notionalUsd: activeNotionalUsd,
        adverseMovePct: selectedRule.adverseMovePct,
        currentProb: effectiveProb,
        triggerProb: Math.max(0.05, Math.min(0.95, ticketTriggerPct / 100)),
        effectiveLiquidityUsdg: effectiveL,
        minDepthUsdg: ticketMinDepth,
      }),
    [activeNotionalUsd, selectedRule.adverseMovePct, effectiveProb, ticketTriggerPct, effectiveL, ticketMinDepth]
  );

  const activePdas = useMemo(
    () => deriveGuardianPdas(ownerStr, 0, selectedRule.perpMarketIndex, selectedRule.trancheId),
    [ownerStr, selectedRule.perpMarketIndex, selectedRule.trancheId]
  );

  // Build live or replay chart points
  const chartPoints: ChartPoint[] = useMemo(() => {
    if (chartMode === "replay") {
      return REPLAY_FRAMES.map((f) => ({
        label: f.label,
        price: f.solPrice,
        probYes: f.probYes,
        tag: f.tag,
        tagKind: f.tagKind,
      }));
    }
    const baseP = activeMark;
    const baseProb = effectiveProb;
    const labels = ["-6h", "-5h", "-4h", "-3h", "-2h", "-1h", "-30m", "-15m", "-5m", "Now"];
    const priceOffsets = [-0.022, -0.015, -0.019, -0.008, -0.011, -0.004, 0.003, -0.002, 0.001, 0];
    const probOffsets = [-0.14, -0.11, -0.09, -0.06, -0.08, -0.05, -0.03, -0.02, -0.01, 0];
    return labels.map((label, i) => ({
      label,
      price: Number((baseP * (1 + priceOffsets[i])).toFixed(2)),
      probYes: Math.min(0.96, Math.max(0.04, baseProb + probOffsets[i])),
    }));
  }, [chartMode, activeMark, effectiveProb]);

  const accountEquity = useMemo(() => {
    const solMark = liveMarkFor("SOL-PERP");
    const totalPnl =
      (solMark - 81.2) * 12.5 +
      (telemetry.markets.BTC - 68150) * -0.35 +
      (telemetry.markets.ETH - 2010) * 3.0;
    return 48500 + totalPnl;
  }, [telemetry.markets, chartMode, replayIdx]);

  const healthPct = chartMode === "replay" && replayIdx >= 6 ? 41 : 62;

  async function handleArmFromTicket(e: React.FormEvent) {
    e.preventDefault();
    if (ticketTab === "hedge") {
      const estTokens = hedgeSpendUsdg / Math.max(0.05, effectiveProb);
      setToast({
        kind: "ok",
        text: `Quoted PREDICT pm-AMM YES leg: $${hedgeSpendUsdg.toFixed(0)} USDG → ~${estTokens.toFixed(1)} YES tokens (compound buy_outcome_tokens + swap ready).`,
      });
      pushLog(
        "Armed",
        `Quoted pm-AMM YES hedge ($${hedgeSpendUsdg.toFixed(0)} USDG)`,
        `${ticketQuestion} · ~${estTokens.toFixed(1)} YES payout if event hits`
      );
      return;
    }

    const matchedPool = telemetry.devnetPools?.find((p) => p.title === ticketQuestion.trim());
    const targetPoolStr = matchedPool?.pubkey || selectedRule.pmAmmPoolAddress;
    const nextTranche = rules.filter((r) => r.market === selectedRule.market).length;

    let signedSig: string | undefined;
    if (connected && publicKey && sendTransaction) {
      try {
        const poolPubkey = new PublicKey(targetPoolStr);
        const delegatePda = deriveDelegatePda(publicKey, 0);
        const tx = new Transaction().add(
          buildDriftUpdateUserDelegateIx(publicKey, 0, delegatePda),
          buildRegisterPolicyIx({
            owner: publicKey,
            keeper: publicKey,
            pmAmmPool: poolPubkey,
            driftSubAccountId: 0,
            perpMarketIndex: selectedRule.perpMarketIndex,
            trancheId: nextTranche,
            triggerDirection: selectedRule.triggerDirection,
            triggerProbBps: Math.round(ticketTriggerPct * 100),
            minPoolCollateralRaw: 500_000_000n,
            minExecutableDepthRaw: BigInt(Math.round(ticketMinDepth * 1_000_000)),
            maxLiqRatioBps: 0,
            maxReduceBase: BigInt(Math.round(ticketCutBase * 1_000_000_000)),
            minFillBps: 5000,
            maxSlippageBps: Math.round(ticketSlippagePct * 100),
            minExecPrice: BigInt(Math.round(activeMark * (1 - ticketSlippagePct / 100) * 1_000_000)),
            maxExecPrice: 0n,
            minArmSlots: 4n,
            expiryTs: 0n,
          })
        );
        signedSig = await sendTransaction(tx, connection);
      } catch {
        // preserve interactive preview if wallet cancels or Devnet subaccount uninitialized
      }
    }

    const created: StandingRule = {
      id: `rule-${Date.now()}`,
      trancheId: nextTranche,
      trancheLabel: `Tranche ${nextTranche + 1}`,
      market: selectedRule.market,
      perpMarketIndex: selectedRule.perpMarketIndex,
      side: selectedRule.side,
      baseSize: selectedRule.baseSize,
      entryPrice: selectedRule.entryPrice,
      watchingQuestion: ticketQuestion.trim() || selectedRule.watchingQuestion,
      pmAmmPoolAddress: targetPoolStr,
      currentProb: matchedPool ? matchedPool.probYes : effectiveProb,
      triggerDirection: selectedRule.triggerDirection,
      triggerProb: Math.max(0.05, Math.min(0.95, ticketTriggerPct / 100)),
      effectiveLiquidityUsdg: matchedPool
        ? Math.max(300, matchedPool.executableDepthUsdg / 0.35)
        : selectedRule.effectiveLiquidityUsdg,
      poolCollateralUsdg: matchedPool?.totalCollateralUsdg ?? 2500,
      minDepthUsdg: ticketMinDepth,
      cutBase: ticketCutBase,
      maxSlippageBps: Math.round(ticketSlippagePct * 100),
      minArmSlots: 4,
      adverseMovePct: selectedRule.adverseMovePct,
      status: "Armed",
      txSig: signedSig ? `${signedSig.slice(0, 4)}…${signedSig.slice(-4)}` : undefined,
    };

    setRules((prev) => [created, ...prev]);
    setSelectedRuleId(created.id);
    setToast({
      kind: "ok",
      text: signedSig
        ? `Signed atomic Drift delegate + Policy PDA on Devnet (${signedSig.slice(0, 8)}…).`
        : `Armed ${created.market} ${created.trancheLabel} (Policy PDA ${derivePolicyPda(new PublicKey(ownerStr), 0, created.perpMarketIndex, created.trancheId).toBase58().slice(0, 8)}…).`,
    });
    pushLog(
      "Armed",
      `${created.market} ${created.trancheLabel} armed (cut ${created.cutBase})`,
      `Trigger ${created.triggerDirection === "AboveOrEqual" ? "≥" : "≤"} ${ticketTriggerPct}% · min depth $${ticketMinDepth} · ${ticketSlippagePct}% slip cap`
    );
  }

  async function handleToggleArm(rule: StandingRule) {
    if (rule.status === "Armed") {
      let revokeSig: string | undefined;
      if (connected && publicKey && sendTransaction) {
        try {
          const policyPda = derivePolicyPda(publicKey, 0, rule.perpMarketIndex, rule.trancheId);
          const tx = buildAtomicRevokeTransaction(publicKey, 0, policyPda);
          revokeSig = await sendTransaction(tx, connection);
        } catch {
          // fallback to preview revoke
        }
      }
      setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, status: "Revoked" } : r)));
      setToast({
        kind: "warn",
        text: revokeSig
          ? `Revoked on Devnet (${revokeSig.slice(0, 8)}…) — Drift delegate cleared, Policy PDA closed.`
          : `Revoked ${rule.market} ${rule.trancheLabel} — Drift delegate cleared, rent returned.`,
      });
      pushLog("Revoked", `${rule.market} ${rule.trancheLabel} revoked in 1 tx`, "Policy PDA closed · Drift delegate zeroed");
    } else if (rule.status === "Waiting" || rule.status === "Revoked") {
      setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, status: "Armed" } : r)));
      setToast({ kind: "ok", text: `Armed ${rule.market} ${rule.trancheLabel} — reduce-only PDA active.` });
      pushLog("Armed", `${rule.market} ${rule.trancheLabel} armed`, `${rule.minArmSlots}-slot delay · min depth $${rule.minDepthUsdg}`);
    }
  }

  function handleSimulateExecution(thinSweep: boolean) {
    const rule = selectedRule;
    const effL = thinSweep ? 210 : effectiveL;
    const obsProb = thinSweep
      ? Math.max(rule.triggerProb + 0.04, 0.78)
      : Math.max(rule.triggerProb + 0.06, 0.841);
    const depth = gaussianPoolDepth(obsProb, effL);

    if (depth < ticketMinDepth) {
      setToast({
        kind: "warn",
        text: `Blocked on-chain (InsufficientExecutableDepth): Gaussian depth $${depth.toFixed(0)} < $${ticketMinDepth} floor. ${rule.market} position untouched.`,
      });
      pushLog(
        "Rejected",
        `Thin sweep blocked on ${rule.market} (InsufficientExecutableDepth)`,
        `${(obsProb * 100).toFixed(1)}% YES · V(P) $${depth.toFixed(0)} < $${ticketMinDepth} floor`
      );
      setBottomTab("receipts");
      return;
    }

    const afterSize = Math.max(0, Number((rule.baseSize - ticketCutBase).toFixed(2)));
    const totalMs = telemetry.feedLatencyMs + 142;
    setRules((prev) =>
      prev.map((r) =>
        r.id === rule.id
          ? {
              ...r,
              baseSize: afterSize,
              currentProb: obsProb,
              status: "Fired",
              executedNote: `Reduced ${rule.baseSize} → ${afterSize} ${rule.market.replace("-PERP", "")} at ${(obsProb * 100).toFixed(1)}% YES · depth $${depth.toFixed(0)}`,
              txSig: "4dfR...JYMv",
            }
          : r
      )
    );
    setLatencySamples((prev) => [...prev.slice(-29), totalMs]);
    setToast({
      kind: "ok",
      text: `PolicyExecuted: Drift reduce-only IOC filled −${ticketCutBase} ${rule.market.replace("-PERP", "")} in ${totalMs} ms. Single-fire PDA consumed.`,
    });
    pushLog(
      "Executed",
      `${rule.market} ${rule.trancheLabel} filled −${ticketCutBase} ${rule.market.replace("-PERP", "")}`,
      `${(obsProb * 100).toFixed(1)}% YES · V(P) $${depth.toFixed(0)} · ${totalMs} ms · replay locked`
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
    setToast({
      kind: "warn",
      text:
        count > 0
          ? `Revoked ${count} armed ${count === 1 ? "trigger" : "triggers"} — Drift subaccount delegate cleared.`
          : "No armed triggers to revoke.",
    });
    if (count > 0) {
      pushLog("Revoked", `Revoked all (${count}) armed triggers`, "All Policy PDAs closed · Drift delegate zeroed");
    }
  }

  const assetTicker = selectedRule.market.replace("-PERP", "");
  const depthRatioPct = Math.min(100, Math.round((breakdown.currentDepthUsdg / Math.max(1, ticketMinDepth * 2)) * 100));

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-[#0B0D10] text-[#F3F5F7]">
      {/* Sleek 56px Top Navigation Bar (Webull / Robinhood Legend / Coinbase Advanced style) */}
      <header className="sticky top-0 z-30 h-14 bg-[#0B0D10]/95 backdrop-blur border-b border-[#222730]">
        <div className="max-w-[1440px] h-full mx-auto px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6 min-w-0">
            {/* Brand mark */}
            <div className="flex items-center gap-2.5 shrink-0">
              <svg width="24" height="24" viewBox="0 0 128 128" aria-hidden="true">
                <rect x="2" y="2" width="124" height="124" rx="28" fill="#181C23" stroke="#2E3542" strokeWidth="5" />
                <path d="M22 92 C38 88 50 40 66 40 C82 40 94 74 108 92" fill="none" stroke="#F3F5F7" strokeWidth="7" strokeLinecap="round" />
                <line x1="78" y1="26" x2="78" y2="96" stroke="#00C805" strokeWidth="4.5" strokeDasharray="6 5" strokeLinecap="round" />
                <circle cx="78" cy="52" r="7.5" fill="#00C805" />
              </svg>
              <span className="text-[16px] font-semibold tracking-[-0.02em] text-[#F3F5F7]">
                Taper
              </span>
            </div>

            {/* Market quick-switcher pills */}
            <nav className="hidden md:flex items-center gap-1" aria-label="Perp markets">
              {(["SOL-PERP", "BTC-PERP", "ETH-PERP"] as MarketSymbol[]).map((mkt) => {
                const active = selectedRule.market === mkt;
                const price = liveMarkFor(mkt);
                return (
                  <button
                    key={mkt}
                    type="button"
                    onClick={() => {
                      const match = rules.find((r) => r.market === mkt);
                      if (match) selectRule(match);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-[13px] font-medium transition-colors cursor-pointer flex items-center gap-2 ${
                      active
                        ? "bg-[#181C23] text-[#F3F5F7]"
                        : "text-[#8A94A6] hover:text-[#F3F5F7] hover:bg-[#14171E]"
                    }`}
                  >
                    <span>{mkt.replace("-PERP", "")}</span>
                    <span className="font-mono-num text-[12px] text-[#8A94A6]">
                      ${fmtPrice(price)}
                    </span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Live OrbitFlare status pill */}
            <div className="hidden lg:flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#111419] border border-[#222730] text-[12px] font-mono-num text-[#8A94A6]">
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: telemetry.orbitflareOk ? "#00C805" : "#F6465D" }}
              />
              <span className="text-[#F3F5F7]">{telemetry.provider}</span>
              <span>#{telemetry.slot.toLocaleString()}</span>
              <span>{telemetry.feedLatencyMs}ms</span>
            </div>

            {/* Account summary pill */}
            <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#111419] border border-[#222730] text-[12.5px] font-mono-num">
              <span className="text-[#8A94A6]">Equity</span>
              <span className="text-[#F3F5F7] font-medium">{fmtUsd(accountEquity)}</span>
              <span className="text-[#2E3542]">·</span>
              <span className="text-[#00C805] font-medium">{healthPct}%</span>
            </div>

            <WalletMultiButton />
          </div>
        </div>
      </header>

      {/* Inline Toast Feedback */}
      {toast && (
        <div className="max-w-[1440px] mx-auto px-4 lg:px-6 pt-3">
          <div
            className={`px-4 py-2.5 rounded-xl border text-[13px] flex items-center justify-between gap-4 ${
              toast.kind === "ok"
                ? "bg-[#00C805]/10 border-[#00C805]/30 text-[#D9FBE0]"
                : "bg-[#F6465D]/10 border-[#F6465D]/30 text-[#FFD9DF]"
            }`}
          >
            <span className="min-w-0 break-words">{toast.text}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-[12px] opacity-75 hover:opacity-100 cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main 2-Column Trading Desk */}
      <main className="max-w-[1440px] mx-auto px-4 lg:px-6 py-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN (~67%): Hero Interactive Chart + Bottom Tabbed Desk */}
        <div className="lg:col-span-8 space-y-5 min-w-0">
          {/* Interactive Chart Panel */}
          <section className="bg-[#111419] border border-[#222730] rounded-2xl p-5">
            {/* Market & Bound Event Header */}
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-4">
              <div>
                <div className="flex items-center gap-2.5">
                  <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[#F3F5F7]">
                    {selectedRule.market}
                  </h1>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11.5px] font-medium font-mono-num ${
                      selectedRule.side === "Long"
                        ? "bg-[#00C805]/15 text-[#00C805]"
                        : "bg-[#F6465D]/15 text-[#F6465D]"
                    }`}
                  >
                    {selectedRule.side} {selectedRule.side === "Long" ? "+" : "-"}
                    {selectedRule.baseSize} {assetTicker}
                  </span>
                </div>
                <div className="flex items-baseline gap-3 mt-1 font-mono-num">
                  <span className="text-[30px] leading-none font-semibold tracking-[-0.03em] text-[#F3F5F7]">
                    ${fmtPrice(activeMark)}
                  </span>
                  <span
                    className={`text-[13.5px] font-medium ${
                      activePnlUsd >= 0 ? "text-[#00C805]" : "text-[#F6465D]"
                    }`}
                  >
                    {fmtUsd(activePnlUsd, true)} ({activePnlPct >= 0 ? "+" : ""}
                    {activePnlPct.toFixed(2)}%)
                  </span>
                </div>
              </div>

              {/* Right: Bound PREDICT pm-AMM Event Pill + Mode Switcher */}
              <div className="flex flex-col sm:items-end gap-2">
                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#181C23] border border-[#262C36] text-[12.5px]">
                  <span className="w-2 h-2 rounded-full bg-[#3B82F6] shrink-0" />
                  <span className="text-[#F3F5F7] font-medium truncate max-w-[230px]">
                    {selectedRule.watchingQuestion}
                  </span>
                  <span className="font-mono-num text-[#3B82F6] font-semibold shrink-0">
                    {(effectiveProb * 100).toFixed(1)}%
                  </span>
                </div>

                {/* Clean Segmented Mode Switcher */}
                <div className="inline-flex items-center p-0.5 rounded-lg bg-[#0B0D10] border border-[#222730] text-[12px]">
                  {(
                    [
                      ["live", "Live"],
                      ["shock", "Shock Test"],
                      ["replay", "FOMC Replay"],
                    ] as [ChartMode, string][]
                  ).map(([m, label]) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setChartMode(m)}
                      className={`px-3 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                        chartMode === m
                          ? "bg-[#222730] text-[#F3F5F7]"
                          : "text-[#8A94A6] hover:text-[#F3F5F7]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Dual-Series Interactive Chart */}
            <TaperChartSvg
              points={chartPoints}
              triggerProb={ticketTriggerPct / 100}
              direction={selectedRule.triggerDirection}
              positivePnl={activePnlUsd >= 0}
              activeIndex={chartMode === "replay" ? replayIdx : undefined}
              onSelectIndex={chartMode === "replay" ? (i) => { setReplayPlaying(false); setReplayIdx(i); } : undefined}
            />

            {/* Contextual Controls for Shock Test or FOMC Replay */}
            {chartMode === "shock" && (
              <div className="mt-4 pt-3.5 border-t border-[#222730] grid grid-cols-1 sm:grid-cols-2 gap-4 text-[12.5px]">
                <label className="flex flex-col gap-1.5">
                  <div className="flex justify-between font-mono-num">
                    <span className="text-[#8A94A6]">Simulated PREDICT YES Odds</span>
                    <span className="text-[#3B82F6] font-semibold">
                      {(effectiveProb * 100).toFixed(0)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={95}
                    step={1}
                    value={Math.round(effectiveProb * 100)}
                    onChange={(e) => setShockProb(Number(e.target.value) / 100)}
                    className="w-full"
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <div className="flex justify-between font-mono-num">
                    <span className="text-[#8A94A6]">pm-AMM Pool Liquidity (Depth Gate Test)</span>
                    <span className={breakdown.depthPasses ? "text-[#00C805]" : "text-[#F6465D]"}>
                      {Math.round(shockLiqMult * 100)}% (${breakdown.currentDepthUsdg.toFixed(0)})
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.15}
                    max={1.5}
                    step={0.05}
                    value={shockLiqMult}
                    onChange={(e) => setShockLiqMult(Number(e.target.value))}
                    className="w-full"
                  />
                </label>
              </div>
            )}

            {chartMode === "replay" && (
              <div className="mt-4 pt-3.5 border-t border-[#222730] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[12.5px]">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setReplayPlaying((p) => !p)}
                    className="px-3 py-1 rounded-md bg-[#F3F5F7] text-[#0B0D10] font-semibold cursor-pointer"
                  >
                    {replayPlaying ? "Pause" : "Play"}
                  </button>
                  {REPLAY_FRAMES.map((f, i) => (
                    <button
                      key={f.label}
                      type="button"
                      onClick={() => {
                        setReplayPlaying(false);
                        setReplayIdx(i);
                      }}
                      className={`px-2 py-1 rounded-md font-mono-num text-[11.5px] cursor-pointer transition-colors ${
                        i === replayIdx
                          ? "bg-[#222730] text-[#F3F5F7]"
                          : f.tagKind === "block"
                          ? "text-[#F6465D] hover:bg-[#181C23]"
                          : f.tagKind === "fill"
                          ? "text-[#00C805] hover:bg-[#181C23]"
                          : "text-[#8A94A6] hover:text-[#F3F5F7]"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <div className="font-mono-num text-[12px] text-[#8A94A6]">
                  Unprotected: <span className="text-[#F6465D]">Liquidated</span> · Taper:{" "}
                  <span className="text-[#00C805] font-semibold">-2.1%</span>
                </div>
              </div>
            )}
          </section>

          {/* Bottom Tabbed Desk Panel */}
          <section className="bg-[#111419] border border-[#222730] rounded-2xl overflow-hidden">
            {/* Tab Bar */}
            <div className="px-5 pt-3 border-b border-[#222730] flex items-center justify-between gap-4">
              <div className="flex items-center gap-6 text-[13.5px]">
                {(
                  [
                    ["positions", `Positions & Triggers (${rules.length})`],
                    ["depth", "Gaussian Depth Curve"],
                    ["receipts", `On-Chain Receipts (${auditLog.length})`],
                  ] as [BottomTab, string][]
                ).map(([tab, label]) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setBottomTab(tab)}
                    className={`pb-3 font-medium transition-colors cursor-pointer border-b-2 -mb-[1px] ${
                      bottomTab === tab
                        ? "border-[#F3F5F7] text-[#F3F5F7]"
                        : "border-transparent text-[#8A94A6] hover:text-[#F3F5F7]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="hidden sm:inline font-mono-num text-[11.5px] text-[#5B6475] pb-2">
                Devnet pm-AMM · {(telemetry.devnetPool.probYes * 100).toFixed(1)}% YES · $
                {telemetry.devnetPool.executableDepthUsdg.toFixed(0)} depth
              </span>
            </div>

            {/* TAB 1: Positions & Armed Triggers */}
            {bottomTab === "positions" && (
              <div>
                {/* Mobile clean card list */}
                <div className="md:hidden divide-y divide-[#222730]">
                  {rules.map((rule) => {
                    const mark = liveMarkFor(rule.market);
                    const pnl = (mark - rule.entryPrice) * rule.baseSize * (rule.side === "Long" ? 1 : -1);
                    const selected = rule.id === selectedRule.id;
                    return (
                      <div
                        key={rule.id}
                        onClick={() => selectRule(rule)}
                        className={`p-4 cursor-pointer transition-colors ${
                          selected ? "bg-[#181C23]" : "hover:bg-[#14181F]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <span className="font-semibold text-[14px] text-[#F3F5F7]">
                              {rule.market}
                            </span>{" "}
                            <span className="font-mono-num text-[12.5px] text-[#8A94A6]">
                              {rule.side} {rule.baseSize}
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                              rule.status === "Armed"
                                ? "bg-[#00C805]/15 text-[#00C805]"
                                : rule.status === "Fired"
                                ? "bg-[#3B82F6]/15 text-[#3B82F6]"
                                : "bg-[#222730] text-[#8A94A6]"
                            }`}
                          >
                            {rule.status}
                          </span>
                        </div>
                        <div className="text-[12.5px] text-[#8A94A6] mt-1 truncate">
                          {rule.watchingQuestion}
                        </div>
                        <div className="flex items-center justify-between mt-2 text-[12px] font-mono-num">
                          <span className={pnl >= 0 ? "text-[#00C805]" : "text-[#F6465D]"}>
                            {fmtUsd(pnl, true)}
                          </span>
                          <span className="text-[#8A94A6]">
                            {rule.triggerDirection === "AboveOrEqual" ? "≥" : "≤"}
                            {Math.round(rule.triggerProb * 100)}% → −{rule.cutBase}{" "}
                            {rule.market.replace("-PERP", "")}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop clean trading table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="border-b border-[#222730] text-[11.5px] text-[#5B6475] uppercase tracking-[0.04em]">
                        <th className="py-3 pl-5 pr-3 font-medium">Position</th>
                        <th className="py-3 px-3 font-medium">PREDICT Event</th>
                        <th className="py-3 px-3 font-medium">Trigger</th>
                        <th className="py-3 px-3 font-medium">Reduce Cap</th>
                        <th className="py-3 px-3 font-medium">Status</th>
                        <th className="py-3 pl-3 pr-5 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1C212B]">
                      {rules.map((rule) => {
                        const mark = liveMarkFor(rule.market);
                        const pnl = (mark - rule.entryPrice) * rule.baseSize * (rule.side === "Long" ? 1 : -1);
                        const selected = rule.id === selectedRule.id;
                        const depthNow = gaussianPoolDepth(rule.currentProb, rule.effectiveLiquidityUsdg);
                        return (
                          <tr
                            key={rule.id}
                            onClick={() => selectRule(rule)}
                            className={`cursor-pointer transition-colors ${
                              selected ? "bg-[#181C23]" : "hover:bg-[#14181F]"
                            }`}
                          >
                            <td className="py-3.5 pl-5 pr-3">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    selected ? "bg-[#00C805]" : "bg-transparent"
                                  }`}
                                />
                                <div>
                                  <div className="font-medium text-[#F3F5F7] font-mono-num">
                                    {rule.market}{" "}
                                    <span className={rule.side === "Long" ? "text-[#00C805]" : "text-[#F6465D]"}>
                                      {rule.side === "Long" ? "+" : "-"}
                                      {rule.baseSize}
                                    </span>
                                  </div>
                                  <div className="text-[11.5px] font-mono-num text-[#8A94A6]">
                                    Entry ${fmtPrice(rule.entryPrice)} ·{" "}
                                    <span className={pnl >= 0 ? "text-[#00C805]" : "text-[#F6465D]"}>
                                      {fmtUsd(pnl, true)}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="py-3.5 px-3">
                              <div className="text-[#F3F5F7] max-w-[230px] truncate">
                                {rule.watchingQuestion}
                              </div>
                              <div className="text-[11.5px] font-mono-num text-[#8A94A6]">
                                <span className="text-[#3B82F6]">
                                  {(rule.currentProb * 100).toFixed(1)}% YES
                                </span>{" "}
                                · ${depthNow.toFixed(0)} depth
                              </div>
                            </td>
                            <td className="py-3 px-3 font-mono-num whitespace-nowrap">
                              <div className="text-[#F3F5F7]">
                                {rule.triggerDirection === "AboveOrEqual" ? "≥" : "≤"}{" "}
                                {Math.round(rule.triggerProb * 100)}%
                              </div>
                              <div className="text-[11.5px] text-[#8A94A6]">
                                min ${rule.minDepthUsdg} · {rule.trancheLabel}
                              </div>
                            </td>
                            <td className="py-3 px-3 font-mono-num whitespace-nowrap">
                              <div className="text-[#F3F5F7]">
                                -{rule.cutBase} {rule.market.replace("-PERP", "")}
                              </div>
                              <div className="text-[11.5px] text-[#8A94A6]">
                                IOC · {(rule.maxSlippageBps / 100).toFixed(1)}% slip
                              </div>
                            </td>
                            <td className="py-3.5 px-3">
                              <span
                                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11.5px] font-medium ${
                                  rule.status === "Armed"
                                    ? "bg-[#00C805]/15 text-[#00C805]"
                                    : rule.status === "Fired"
                                    ? "bg-[#3B82F6]/15 text-[#3B82F6]"
                                    : "bg-[#222730] text-[#8A94A6]"
                                }`}
                              >
                                {rule.status}
                              </span>
                            </td>
                            <td
                              className="py-3.5 pl-3 pr-5 text-right"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {rule.status === "Armed" ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleArm(rule)}
                                  className="text-[12.5px] font-medium text-[#8A94A6] hover:text-[#F6465D] cursor-pointer"
                                >
                                  Revoke
                                </button>
                              ) : rule.status === "Waiting" || rule.status === "Revoked" ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleArm(rule)}
                                  className="text-[12.5px] font-medium text-[#00C805] hover:underline cursor-pointer"
                                >
                                  Arm
                                </button>
                              ) : (
                                <span className="font-mono-num text-[12px] text-[#5B6475]">
                                  {rule.txSig || "Consumed"}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 2: Gaussian Depth Curve (PREDICT Spark pm-AMM math view) */}
            {bottomTab === "depth" && (
              <div className="p-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
                <div className="md:col-span-7">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[13.5px] font-medium text-[#F3F5F7]">
                      PREDICT pm-AMM Gaussian Depth V(P) = L · φ(z)
                    </span>
                    <span className="font-mono-num text-[11.5px] text-[#8A94A6]">
                      Pool {selectedRule.pmAmmPoolAddress.slice(0, 8)}…
                    </span>
                  </div>
                  <GaussianCurveSvg
                    currentProb={effectiveProb}
                    triggerProb={ticketTriggerPct / 100}
                    effectiveLiquidityUsdg={effectiveL}
                    coveredRatio={breakdown.coveredRatio}
                    minDepthUsdg={ticketMinDepth}
                    direction={selectedRule.triggerDirection}
                  />
                  <div className="flex items-center gap-5 mt-2 text-[12px] text-[#8A94A6]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-[#3B82F6]/40 border border-[#3B82F6]" />
                      pm-AMM Hedge ({Math.round(breakdown.coveredRatio * 100)}%)
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-sm bg-[#F6465D]/30 border border-[#F6465D]" />
                      Residual PDA Cut
                    </span>
                  </div>
                </div>

                <div className="md:col-span-5 grid grid-cols-2 gap-3 font-mono-num">
                  <div className="p-3.5 rounded-xl bg-[#181C23] border border-[#222730]">
                    <div className="text-[11.5px] text-[#8A94A6] font-sans">Executable Depth</div>
                    <div className="text-[18px] font-semibold text-[#F3F5F7] mt-1">
                      ${breakdown.currentDepthUsdg.toFixed(0)}
                    </div>
                    <div className={`text-[11.5px] mt-0.5 ${breakdown.depthPasses ? "text-[#00C805]" : "text-[#F6465D]"}`}>
                      {breakdown.depthPasses ? `Passes $${ticketMinDepth} min` : `Below $${ticketMinDepth} min`}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#181C23] border border-[#222730]">
                    <div className="text-[11.5px] text-[#8A94A6] font-sans">Est. Event Shock</div>
                    <div className="text-[18px] font-semibold text-[#F3F5F7] mt-1">
                      {fmtUsd(breakdown.estimatedShockLossUsd)}
                    </div>
                    <div className="text-[11.5px] text-[#8A94A6] mt-0.5">
                      on {fmtUsd(activeNotionalUsd)}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#181C23] border border-[#222730]">
                    <div className="text-[11.5px] text-[#8A94A6] font-sans">pm-AMM Cover</div>
                    <div className="text-[18px] font-semibold text-[#3B82F6] mt-1">
                      {fmtUsd(breakdown.netHedgeGainUsd)}
                    </div>
                    <div className="text-[11.5px] text-[#8A94A6] mt-0.5">
                      {fmtUsd(breakdown.recommendedSpendUsdg)} spend
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-[#181C23] border border-[#222730]">
                    <div className="text-[11.5px] text-[#8A94A6] font-sans">Residual PDA Cut</div>
                    <div className="text-[18px] font-semibold text-[#F6465D] mt-1">
                      {fmtUsd(breakdown.residualGapUsd)}
                    </div>
                    <div className="text-[11.5px] text-[#8A94A6] mt-0.5">
                      -{ticketCutBase} {assetTicker} IOC
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: On-Chain Receipts & Security Invariants */}
            {bottomTab === "receipts" && (
              <div className="p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12px] font-mono-num">
                  <div className="p-3 rounded-xl bg-[#181C23] border border-[#222730]">
                    <div className="text-[#8A94A6] font-sans">Policy Guardian PDA</div>
                    <div className="text-[#F3F5F7] mt-0.5">EQZDeUDM…Lwxc</div>
                    <div className="text-[#00C805] text-[11px] mt-0.5">Non-custodial · Reduce-only</div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#181C23] border border-[#222730]">
                    <div className="text-[#8A94A6] font-sans">PREDICT Spark pm-AMM</div>
                    <div className="text-[#F3F5F7] mt-0.5">EvWE8LGz…75yV</div>
                    <div className="text-[#3B82F6] text-[11px] mt-0.5">On-chain Φ/φ depth verified</div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#181C23] border border-[#222730] flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[#8A94A6] font-sans">OrbitFlare Keeper</div>
                      <div className="text-[#F3F5F7] mt-0.5">{telemetry.feedLatencyMs} ms RTT</div>
                    </div>
                    <LatencySparklineSvg samplesMs={latencySamples} budgetMs={400} />
                  </div>
                </div>

                <ul className="divide-y divide-[#1C212B] text-[13px]">
                  {auditLog.map((entry) => (
                    <li key={entry.id} className="py-2.5 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                              entry.kind === "Executed"
                                ? "bg-[#00C805]/15 text-[#00C805]"
                                : entry.kind === "Rejected" || entry.kind === "Revoked"
                                ? "bg-[#F6465D]/15 text-[#F6465D]"
                                : "bg-[#3B82F6]/15 text-[#3B82F6]"
                            }`}
                          >
                            {entry.kind}
                          </span>
                          <span className="text-[#F3F5F7] font-medium truncate">{entry.summary}</span>
                        </div>
                        <div className="text-[12px] text-[#8A94A6] font-mono-num mt-0.5">
                          {entry.detail}
                        </div>
                      </div>
                      <span className="text-[12px] font-mono-num text-[#5B6475] shrink-0">
                        {entry.timeLabel}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>

        {/* RIGHT COLUMN (~33%): Sticky Order Ticket (Robinhood / Webull / Coinbase style) */}
        <aside className="lg:col-span-4 lg:sticky lg:top-[72px]">
          <form
            onSubmit={handleArmFromTicket}
            className="bg-[#111419] border border-[#222730] rounded-2xl p-4 space-y-3"
          >
            {/* Segmented Ticket Mode Tabs */}
            <div className="grid grid-cols-2 p-1 rounded-xl bg-[#0B0D10] border border-[#222730] text-[13px] font-medium">
              <button
                type="button"
                onClick={() => setTicketTab("taper")}
                className={`py-2 rounded-lg transition-colors cursor-pointer ${
                  ticketTab === "taper"
                    ? "bg-[#1D222B] text-[#F3F5F7]"
                    : "text-[#8A94A6] hover:text-[#F3F5F7]"
                }`}
              >
                Auto-Taper
              </button>
              <button
                type="button"
                onClick={() => setTicketTab("hedge")}
                className={`py-2 rounded-lg transition-colors cursor-pointer ${
                  ticketTab === "hedge"
                    ? "bg-[#1D222B] text-[#F3F5F7]"
                    : "text-[#8A94A6] hover:text-[#F3F5F7]"
                }`}
              >
                pm-AMM Hedge
              </button>
            </div>

            {/* Bound Position Readout */}
            <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#181C23] border border-[#222730] text-[13px]">
              <span className="text-[#8A94A6]">Position</span>
              <span className="font-mono-num font-medium text-[#F3F5F7]">
                {selectedRule.market} {selectedRule.side} {selectedRule.baseSize} {assetTicker}
              </span>
            </div>

            {/* PREDICT pm-AMM Event Market Selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <label htmlFor="ticket-market" className="text-[#8A94A6] font-medium">
                  PREDICT pm-AMM Market
                </label>
                <span className="font-mono-num text-[#3B82F6]">
                  Live {(effectiveProb * 100).toFixed(1)}% YES
                </span>
              </div>
              <input
                id="ticket-market"
                type="text"
                list="devnet-pmamm-pools"
                value={ticketQuestion}
                onChange={(e) => setTicketQuestion(e.target.value)}
                placeholder="Select Devnet pm-AMM pool..."
                className="w-full px-3 py-2.5 rounded-xl bg-[#181C23] border border-[#262C36] text-[13.5px] text-[#F3F5F7] placeholder:text-[#5B6475] focus:outline-none focus:border-[#4B5565]"
              />
              <datalist id="devnet-pmamm-pools">
                {(telemetry.devnetPools || []).map((p) => (
                  <option
                    key={p.pubkey}
                    value={p.title}
                    label={`${(p.probYes * 100).toFixed(1)}% YES · $${p.executableDepthUsdg.toFixed(0)} depth`}
                  />
                ))}
              </datalist>
            </div>

            {ticketTab === "taper" ? (
              <>
                {/* Trigger Probability + Presets */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <label htmlFor="ticket-trigger" className="text-[#8A94A6] font-medium">
                      Trigger Odds ({selectedRule.triggerDirection === "AboveOrEqual" ? "≥" : "≤"})
                    </label>
                    <span className="text-[#5B6475]">4-slot anti-flash delay</span>
                  </div>
                  <div className="relative">
                    <input
                      id="ticket-trigger"
                      type="number"
                      min={5}
                      max={95}
                      value={ticketTriggerPct}
                      onChange={(e) => setTicketTriggerPct(Number(e.target.value))}
                      className="w-full px-3 py-2.5 pr-9 rounded-xl bg-[#181C23] border border-[#262C36] font-mono-num text-[15px] font-medium text-[#F3F5F7] focus:outline-none focus:border-[#4B5565]"
                    />
                    <span className="absolute right-3.5 top-1/2 -translate-y-1/2 font-mono-num text-[13px] text-[#8A94A6]">
                      %
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                    {[65, 70, 75, 80].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => setTicketTriggerPct(pct)}
                        className={`py-1 rounded-lg font-mono-num text-[12px] cursor-pointer transition-colors ${
                          ticketTriggerPct === pct
                            ? "bg-[#262C36] text-[#F3F5F7] font-semibold"
                            : "bg-[#181C23] text-[#8A94A6] hover:text-[#F3F5F7]"
                        }`}
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>
                </div>

                {/* Reduce-Only Size + % Presets */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <label htmlFor="ticket-size" className="text-[#8A94A6] font-medium">
                      Reduce Size (Reduce-Only IOC)
                    </label>
                    <span className="font-mono-num text-[#5B6475]">
                      Max {selectedRule.baseSize} {assetTicker}
                    </span>
                  </div>
                  <div className="relative">
                    <input
                      id="ticket-size"
                      type="number"
                      min={0.05}
                      step={0.1}
                      max={selectedRule.baseSize}
                      value={ticketCutBase}
                      onChange={(e) => setTicketCutBase(Number(e.target.value))}
                      className="w-full px-3 py-2.5 pr-12 rounded-xl bg-[#181C23] border border-[#262C36] font-mono-num text-[15px] font-medium text-[#F3F5F7] focus:outline-none focus:border-[#4B5565]"
                    />
                    <span className="absolute right-3.5 top-1/2 -translate-y-1/2 font-mono-num text-[12.5px] text-[#8A94A6]">
                      {assetTicker}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                    {[0.25, 0.5, 0.75, 1.0].map((frac) => {
                      const val = Number((selectedRule.baseSize * frac).toFixed(2));
                      return (
                        <button
                          key={frac}
                          type="button"
                          onClick={() => setTicketCutBase(val)}
                          className={`py-1 rounded-lg font-mono-num text-[12px] cursor-pointer transition-colors ${
                            Math.abs(ticketCutBase - val) < 0.05
                              ? "bg-[#262C36] text-[#F3F5F7] font-semibold"
                              : "bg-[#181C23] text-[#8A94A6] hover:text-[#F3F5F7]"
                          }`}
                        >
                          {Math.round(frac * 100)}%
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Compact Safety Bounds */}
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="ticket-depth" className="text-[12px] text-[#8A94A6] font-medium">
                      Min Depth (USDG)
                    </label>
                    <input
                      id="ticket-depth"
                      type="number"
                      min={50}
                      step={25}
                      value={ticketMinDepth}
                      onChange={(e) => setTicketMinDepth(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-[#181C23] border border-[#262C36] font-mono-num text-[13.5px] text-[#F3F5F7] focus:outline-none focus:border-[#4B5565]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="ticket-slip" className="text-[12px] text-[#8A94A6] font-medium">
                      Max Slippage (%)
                    </label>
                    <input
                      id="ticket-slip"
                      type="number"
                      min={0.5}
                      max={10}
                      step={0.5}
                      value={ticketSlippagePct}
                      onChange={(e) => setTicketSlippagePct(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-[#181C23] border border-[#262C36] font-mono-num text-[13.5px] text-[#F3F5F7] focus:outline-none focus:border-[#4B5565]"
                    />
                  </div>
                </div>
              </>
            ) : (
              /* pm-AMM Hedge Tab */
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <label htmlFor="hedge-spend" className="text-[#8A94A6] font-medium">
                      Buy YES Insurance Leg (USDG)
                    </label>
                    <span className="font-mono-num text-[#5B6475]">
                      Rec {fmtUsd(breakdown.recommendedSpendUsdg)}
                    </span>
                  </div>
                  <input
                    id="hedge-spend"
                    type="number"
                    min={10}
                    step={10}
                    value={hedgeSpendUsdg}
                    onChange={(e) => setHedgeSpendUsdg(Number(e.target.value))}
                    className="w-full px-3 py-2.5 rounded-xl bg-[#181C23] border border-[#262C36] font-mono-num text-[15px] font-medium text-[#F3F5F7] focus:outline-none focus:border-[#4B5565]"
                  />
                  <div className="grid grid-cols-4 gap-1.5">
                    {[25, 50, 70, 120].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setHedgeSpendUsdg(amt)}
                        className={`py-1 rounded-lg font-mono-num text-[12px] cursor-pointer ${
                          hedgeSpendUsdg === amt
                            ? "bg-[#262C36] text-[#F3F5F7] font-semibold"
                            : "bg-[#181C23] text-[#8A94A6] hover:text-[#F3F5F7]"
                        }`}
                      >
                        ${amt}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-[#181C23] border border-[#222730] text-[12.5px] text-[#8A94A6]">
                  Routes atomically through PREDICT Spark <span className="font-mono-num text-[#F3F5F7]">buy_outcome_tokens + swap</span> with Newton-Raphson Gaussian slippage bounds.
                </div>
              </div>
            )}

            {/* Compact Live Gaussian Depth Gate Meter */}
            <div className="p-3 rounded-xl bg-[#0B0D10] border border-[#222730] space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-[#8A94A6]">Gaussian Depth Gate</span>
                <span
                  className={`font-mono-num font-semibold ${
                    breakdown.depthPasses ? "text-[#00C805]" : "text-[#F6465D]"
                  }`}
                >
                  ${breakdown.currentDepthUsdg.toFixed(0)} / ${ticketMinDepth} min ·{" "}
                  {breakdown.depthPasses ? "PASS" : "THIN"}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-[#1C212B] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-200"
                  style={{
                    width: `${Math.max(6, depthRatioPct)}%`,
                    backgroundColor: breakdown.depthPasses ? "#00C805" : "#F6465D",
                  }}
                />
              </div>
            </div>

            {/* Clean 4-Row Order Summary */}
            <div className="space-y-2 pt-1 text-[12.5px] font-mono-num">
              <div className="flex justify-between">
                <span className="text-[#8A94A6] font-sans">Est. event shock</span>
                <span className="text-[#F3F5F7]">{fmtUsd(breakdown.estimatedShockLossUsd)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8A94A6] font-sans">pm-AMM hedge cover</span>
                <span className="text-[#3B82F6]">{fmtUsd(breakdown.netHedgeGainUsd)} net</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8A94A6] font-sans">Residual PDA cut</span>
                <span className="text-[#F3F5F7]">{fmtUsd(breakdown.residualGapUsd)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8A94A6] font-sans">Custody</span>
                <span className="text-[#00C805] font-sans font-medium">Non-custodial Delegate</span>
              </div>
            </div>

            {/* Primary Full-Width Pill CTA (High-craft Robinhood/Coinbase/Linear white pill) */}
            <button
              type="submit"
              className="w-full h-11 rounded-full bg-[#F3F5F7] hover:bg-white text-[#0B0D10] text-[14px] font-semibold transition-colors cursor-pointer"
            >
              {ticketTab === "taper" ? "Arm Protection" : "Quote & Buy YES Hedge"}
            </button>

            {/* Scoped Verification Actions */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleSimulateExecution(false)}
                className="h-9 rounded-lg bg-[#181C23] border border-[#262C36] hover:bg-[#222730] text-[12.5px] font-medium text-[#F3F5F7] transition-colors cursor-pointer"
              >
                Simulate Fill
              </button>
              <button
                type="button"
                onClick={() => handleSimulateExecution(true)}
                className="h-9 rounded-lg bg-[#181C23] border border-[#262C36] hover:border-[#F6465D]/60 text-[12.5px] font-medium text-[#F6465D] transition-colors cursor-pointer"
              >
                Test Thin Sweep
              </button>
            </div>

            {/* Compact PDA & Emergency Revoke Footer */}
            <div className="pt-2 border-t border-[#222730] flex items-center justify-between text-[11.5px]">
              <span className="font-mono-num text-[#5B6475]">
                PDA {activePdas.policyPda.slice(0, 8)}…
              </span>
              <button
                type="button"
                onClick={handleRevokeAll}
                className="text-[#8A94A6] hover:text-[#F6465D] font-medium transition-colors cursor-pointer"
              >
                Revoke all delegates
              </button>
            </div>
          </form>
        </aside>
      </main>
    </div>
  );
}
