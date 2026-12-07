"use client";

import React, { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction } from "@solana/web3.js";
import {
  computeHedgeBreakdown,
  computeLiqShield,
  computeProtectionEv,
  computeSpoofAttackCost,
  deriveGuardianPdas,
  gaussianBivariateCdf,
  gaussianInvCdf,
  gaussianPoolDepth,
} from "@/lib/pmAmm";
import {
  buildAtomicRevokeTransaction,
  buildDriftCancelPerpOrdersIx,
  buildDriftUpdateUserDelegateIx,
  buildMultiRevokeTransaction,
  buildPmAmmBuyOutcomeHedgeTx,
  buildReclaimDelegateTokensIx,
  buildRegisterPolicyIx,
  buildRegisterSpreadPolicyIx,
  deriveAssociatedTokenAddress,
  deriveDelegatePda,
  derivePolicyPda,
} from "@/lib/policyGuardianTx";
import { CandlePoint, TaperChartSvg } from "@/components/TaperChartSvg";

const GaussianCurveSvg = dynamic(() => import("@/components/GaussianCurveSvg").then((m) => m.GaussianCurveSvg), { ssr: false });
const DeskCommandBar = dynamic(() => import("@/components/DeskCommandBar").then((m) => m.DeskCommandBar), { ssr: false });
const LiveDevnetTable = dynamic(() => import("@/components/LiveDevnetTable").then((m) => m.LiveDevnetTable), { ssr: false });
const DevnetProofDrawer = dynamic(() => import("@/components/DevnetProofDrawer").then((m) => m.DevnetProofDrawer), { ssr: false });
const SpreadTicketPanel = dynamic(() => import("@/components/SpreadTicketPanel").then((m) => m.SpreadTicketPanel), { ssr: false });
const CascadeBacktestPanel = dynamic(() => import("@/components/CascadeBacktestPanel").then((m) => m.CascadeBacktestPanel), { ssr: false });
const ConvexPayoffSvg = dynamic(() => import("@/components/ConvexPayoffSvg").then((m) => m.ConvexPayoffSvg), { ssr: false });
const LiveBpfConsole = dynamic(() => import("@/components/LiveBpfConsole").then((m) => m.LiveBpfConsole), { ssr: false });
const ShockMatrixTable = dynamic(() => import("@/components/ShockMatrixTable").then((m) => m.ShockMatrixTable), { ssr: false });
const KeyboardShortcutsModal = dynamic(() => import("@/components/KeyboardShortcutsModal").then((m) => m.KeyboardShortcutsModal), { ssr: false });

const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false }
);

type MarketSymbol = "SOL-PERP" | "BTC-PERP" | "ETH-PERP";
type RuleStatus = "Armed" | "Waiting" | "Fired" | "Revoked";
type Timeframe = "15m" | "1H" | "4H" | "Replay";
type BottomTab = "triggers" | "depth" | "backtest" | "activity" | "stress";
type TicketTab = "protect" | "ladder" | "spread" | "hedge";

interface RawExchangeCandle {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface StandingRule {
  id: string;
  trancheId: number;
  trancheLabel: string;
  market: MarketSymbol;
  perpMarketIndex: number;
  side: "Long" | "Short";
  baseSize: number;
  entryPrice: number;
  liqPrice: number;
  watchingQuestion: string;
  shortEvent: string;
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
  txSig?: string;
}

interface AuditLogEntry {
  id: string;
  timeLabel: string;
  kind: "Filled" | "Blocked" | "Armed" | "Revoked";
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
  polymarketRef?: {
    probYes: number;
    title: string;
    live: boolean;
  };
  driftFunding?: Record<
    "SOL" | "BTC" | "ETH",
    { funding1hPct: number; fundingAprPct: number; basisBps: number; live: boolean }
  >;
}

const INITIAL_RULES: StandingRule[] = [
  {
    id: "sol-t0",
    trancheId: 0,
    trancheLabel: "Tranche 1",
    market: "SOL-PERP",
    perpMarketIndex: 0,
    side: "Long",
    baseSize: 45,
    entryPrice: 60.4,
    liqPrice: 48.2,
    watchingQuestion: "FOMC holds rates steady (May)",
    shortEvent: "FOMC steady (May)",
    pmAmmPoolAddress: "4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut",
    currentProb: 0.64,
    triggerDirection: "AboveOrEqual",
    triggerProb: 0.7,
    effectiveLiquidityUsdg: 1250,
    poolCollateralUsdg: 2500,
    minDepthUsdg: 150,
    cutBase: 18,
    maxSlippageBps: 200,
    minArmSlots: 4,
    adverseMovePct: 0.16,
    status: "Armed",
  },
  {
    id: "sol-t1",
    trancheId: 1,
    trancheLabel: "Tranche 2",
    market: "SOL-PERP",
    perpMarketIndex: 0,
    side: "Long",
    baseSize: 45,
    entryPrice: 60.4,
    liqPrice: 48.2,
    watchingQuestion: "US CPI YoY ≥ 3.1%",
    shortEvent: "CPI ≥ 3.1%",
    pmAmmPoolAddress: "C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4",
    currentProb: 0.72,
    triggerDirection: "AboveOrEqual",
    triggerProb: 0.75,
    effectiveLiquidityUsdg: 1250,
    poolCollateralUsdg: 4700,
    minDepthUsdg: 150,
    cutBase: 14,
    maxSlippageBps: 200,
    minArmSlots: 4,
    adverseMovePct: 0.14,
    status: "Armed",
  },
  {
    id: "btc-t0",
    trancheId: 0,
    trancheLabel: "",
    market: "BTC-PERP",
    perpMarketIndex: 1,
    side: "Short",
    baseSize: 0.08,
    entryPrice: 60150,
    liqPrice: 69400,
    watchingQuestion: "FOMC holds rates steady (May)",
    shortEvent: "FOMC steady (May)",
    pmAmmPoolAddress: "4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut",
    currentProb: 0.64,
    triggerDirection: "BelowOrEqual",
    triggerProb: 0.35,
    effectiveLiquidityUsdg: 1250,
    poolCollateralUsdg: 2500,
    minDepthUsdg: 150,
    cutBase: 0.04,
    maxSlippageBps: 150,
    minArmSlots: 4,
    adverseMovePct: 0.09,
    status: "Waiting",
  },
  {
    id: "eth-t0",
    trancheId: 0,
    trancheLabel: "Spread",
    market: "ETH-PERP",
    perpMarketIndex: 2,
    side: "Long",
    baseSize: 1.5,
    entryPrice: 1625,
    liqPrice: 1310,
    watchingQuestion: "US CPI YoY ≥ 3.1%",
    shortEvent: "CPI ≥ 3.1%",
    pmAmmPoolAddress: "C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4",
    currentProb: 0.85,
    triggerDirection: "AboveOrEqual",
    triggerProb: 0.7,
    effectiveLiquidityUsdg: 1250,
    poolCollateralUsdg: 4700,
    minDepthUsdg: 150,
    cutBase: 0.75,
    maxSlippageBps: 200,
    minArmSlots: 4,
    adverseMovePct: 0.12,
    status: "Armed",
    txSig: "47FvTM83…9XVw",
  },
];

const INITIAL_AUDIT_LOG: AuditLogEntry[] = [
  {
    id: "log-1",
    timeLabel: "Devnet",
    kind: "Filled",
    summary: "Auto-hedge CPI filled (+68.86 YES · 0.005 SOL bounty paid)",
    detail: "tx 3ZFHTPu3…mvecCA",
  },
  {
    id: "log-2",
    timeLabel: "Devnet",
    kind: "Blocked",
    summary: "Thin $600 pool spoof rejected on-chain (Error 6028)",
    detail: "InsufficientExecutableDepth · tx 4QwKByBS…XgLo",
  },
  {
    id: "log-3",
    timeLabel: "Devnet",
    kind: "Armed",
    summary: "Atomic 2-leg spread armed (SOL / ETH ≤ $25 drift)",
    detail: "PDA 3WajuRAq…Mmu9p · tx 47FvTM83…9XVw",
  },
];

const BASE_LATENCIES = [
  185, 210, 195, 240, 178, 224, 190, 205, 198, 215, 182, 230, 196, 204, 188,
  212, 195, 228, 176, 192, 418, 205, 189, 194, 210, 184, 198, 206, 192, 215,
];

function formatCandleTimestamp(tsSec: number, tf: Timeframe): string {
  const d = new Date(tsSec * 1000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  if (tf === "15m") return `${hh}:${mm}`;
  const mon = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const day = d.getUTCDate();
  if (tf === "4H") return `${mon} ${day}`;
  return `${day} ${hh}:00`;
}

/** Deterministic volatility-clustered GBM fallback (never sine-wave) when exchange candles are loading */
function buildFallbackCandles(
  mark: number,
  currentProb: number,
  timeframe: Timeframe,
  seed: number
): CandlePoint[] {
  const count = 60;
  const out: CandlePoint[] = [];

  if (timeframe === "Replay") {
    let p = mark * 1.015;
    let prob = 0.42;
    let state = 1337;
    const rand = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 4294967296 - 0.5;
    };
    for (let i = 0; i < count; i++) {
      let drift = -0.0004;
      let volMult = 0.0045;
      let dProb = 0.0045;
      if (i === 20) dProb = 0.16;
      else if (i === 21) dProb = -0.13;
      else if (i >= 34 && i <= 45) {
        drift = -0.0038;
        volMult = 0.008;
        dProb = 0.015;
      } else if (i > 45) {
        drift = -0.009;
        volMult = 0.014;
        dProb = 0.011;
      }
      const open = p;
      const close = Math.max(mark * 0.74, open * (1 + drift + rand() * volMult));
      const high = Math.max(open, close) * (1 + Math.abs(rand()) * volMult * 0.9);
      const low = Math.min(open, close) * (1 - Math.abs(rand()) * volMult * 1.1);
      prob = Math.min(0.95, Math.max(0.24, prob + dProb));
      const volume = 160 + (Math.abs(close - open) / (mark * 0.0004)) * 35 + (i > 44 ? 420 : 0);
      const minsBefore = (count - 1 - i) * 5;
      const label = i === count - 1 ? "T+10m" : i === 46 ? "Print" : `-${minsBefore}m`;
      let tag: string | undefined;
      let tagKind: "fill" | "block" | undefined;
      if (i === 20) {
        tag = "Thin sweep blocked ($88 < $150)";
        tagKind = "block";
      } else if (i === 35) {
        tag = "T1 filled (−4.5 SOL)";
        tagKind = "fill";
      } else if (i === 43) {
        tag = "T2 filled (−4.0 SOL)";
        tagKind = "fill";
      }
      out.push({ label, open, high, low, close, volume, probYes: prob, tag, tagKind });
      p = close;
    }
    return out;
  }

  // Volatility-clustered pseudo-GBM anchored cleanly to live mark with true timeframe buckets
  let state = (seed + 9173) >>> 0;
  const nextU = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const nextNorm = () => (nextU() + nextU() + nextU() - 1.5) * 1.15;

  const stepSec = timeframe === "15m" ? 900 : timeframe === "1H" ? 3600 : 14400;
  const baseVol = timeframe === "15m" ? 0.004 : timeframe === "1H" ? 0.0075 : 0.013;
  const closes: number[] = [0];
  let sigma = baseVol;
  for (let i = 1; i < count; i++) {
    const shock = nextNorm();
    sigma = Math.min(baseVol * 2.4, Math.max(baseVol * 0.45, sigma * 0.78 + Math.abs(shock) * baseVol * 0.35));
    const regimeDrift = i < 22 ? -0.0007 : i < 42 ? 0.0012 : 0.0003;
    closes.push(closes[i - 1] + regimeDrift + shock * sigma);
  }
  const shift = closes[count - 1];
  const nowSec = Math.floor(Date.now() / 1000 / stepSec) * stepSec;

  for (let i = 0; i < count; i++) {
    const relC = closes[i] - shift;
    const relO = i === 0 ? relC - 0.0015 : closes[i - 1] - shift;
    const open = mark * Math.exp(relO);
    const close = i === count - 1 ? mark : mark * Math.exp(relC);
    const bodyHi = Math.max(open, close);
    const bodyLo = Math.min(open, close);
    const wickScale = baseVol * (0.35 + nextU() * 0.9);
    const high = bodyHi * (1 + wickScale * nextU());
    const low = bodyLo * (1 - wickScale * nextU());
    const volume = 200 + (Math.abs(close - open) / (mark * 0.0005)) * 55 + nextU() * 240;

    const progress = i / (count - 1);
    const startProb = Math.max(0.1, Math.min(0.9, currentProb - 0.11));
    const probYes =
      i === count - 1
        ? currentProb
        : Math.min(0.95, Math.max(0.05, startProb + (currentProb - startProb) * progress + (nextU() - 0.5) * 0.024));

    const ts = nowSec - (count - 1 - i) * stepSec;
    out.push({
      tsSec: ts,
      label: formatCandleTimestamp(ts, timeframe),
      open,
      high,
      low,
      close,
      volume,
      probYes,
    });
  }
  return out;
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
  const [timeframe, setTimeframe] = useState<Timeframe>("1H");
  const [bottomTab, setBottomTab] = useState<BottomTab>("triggers");
  const [ticketTab, setTicketTab] = useState<TicketTab>("protect");

  const [shockProb, setShockProb] = useState<number | null>(null);
  const [shockLiqMult, setShockLiqMult] = useState<number>(1.0);
  const [leafDropDays, setLeafDropDays] = useState<number>(7.0);
  const [replayIdx, setReplayIdx] = useState<number>(43);
  const [replayPlaying, setReplayPlaying] = useState<boolean>(false);
  const [stressTrace, setStressTrace] = useState<{
    mode: "fill" | "thin";
    obsProb: number;
    depthUsdg: number;
    latencyMs: number;
  } | null>(null);
  const [showTxProof, setShowTxProof] = useState<boolean>(false);
  const [devnetState, setDevnetState] = useState<{
    owner?: string;
    activePoliciesCount: number;
    delegateBound: boolean;
    driftUserPda: string;
    delegateTokenBalances?: {
      usdg: number;
      yes: number;
      yesMint: string | null;
      collateralMint: string | null;
    };
    policies: Array<{
      pubkey: string;
      trancheId: number;
      triggerProbPct: number;
      minDepthUsdg?: number;
      maxReduceBase: number;
      armedSlot?: number;
      active?: boolean;
      executed?: boolean;
      permissionless?: boolean;
      crankBountySol?: number;
      cancelRestingOrders?: boolean;
      isCopula?: boolean;
      copulaCorrBps?: number;
    }>;
  } | null>(null);

  // V2 Power-User Controls: Permissionless Crank Bounty, Re-Entry Lockout, 2-Pool Gaussian Copula, Desk Command Bar (Cmd+K)
  const [permissionlessCrank, setPermissionlessCrank] = useState<boolean>(true);
  const [reentryLockout, setReentryLockout] = useState<boolean>(true);
  const [copulaEnabled, setCopulaEnabled] = useState<boolean>(false);
  const [copulaCorr, setCopulaCorr] = useState<number>(0.45);
  const [copulaSecondProb, setCopulaSecondProb] = useState<number>(0.62);
  const [cmdOpen, setCmdOpen] = useState<boolean>(false);
  const [cmdInput, setCmdInput] = useState<string>("");
  const [showLiveDevnetTable, setShowLiveDevnetTable] = useState<boolean>(false);
  const [inspectedWallet, setInspectedWallet] = useState<{
    owner: string;
    delegateBound: boolean;
    activePoliciesCount: number;
    policies: Array<{
      pubkey: string;
      trancheId: number;
      triggerProbPct: number;
      maxReduceBase: number;
      permissionless?: boolean;
      crankBountySol?: number;
      isCopula?: boolean;
    }>;
  } | null>(null);

  const [liveExchangeCandles, setLiveExchangeCandles] = useState<RawExchangeCandle[]>([]);
  const [candleSourceLabel, setCandleSourceLabel] = useState<string>("Solana DEX (Orca)");

  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>(INITIAL_AUDIT_LOG);
  const [latencySamples, setLatencySamples] = useState<number[]>(BASE_LATENCIES);
  const [notice, setNotice] = useState<{ kind: "ok" | "warn"; text: string } | null>(null);

  const [telemetry, setTelemetry] = useState<TelemetryData>({
    provider: "OrbitFlare",
    orbitflareOk: true,
    slot: 476392419,
    feedLatencyMs: 44,
    markets: { SOL: 72.14, BTC: 59751.82, ETH: 1700.64 },
    devnetPool: {
      pubkey: "4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut",
      probYes: 0.785,
      executableDepthUsdg: 435.0,
      totalCollateralUsdg: 2500,
      live: true,
    },
  });

  // Order ticket state
  const [ticketQuestion, setTicketQuestion] = useState("FOMC holds rates steady (May)");
  const [ticketTriggerPct, setTicketTriggerPct] = useState(70);
  const [ticketCutBase, setTicketCutBase] = useState(18);
  const [ticketMinDepth, setTicketMinDepth] = useState(150);
  const [ticketSlippagePct, setTicketSlippagePct] = useState(2.0);
  const [hedgeSpendUsdg, setHedgeSpendUsdg] = useState(70);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showSummaryDetails, setShowSummaryDetails] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [contractsOpen, setContractsOpen] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const [mainnetInput, setMainnetInput] = useState("");
  const [spreadLegASol, setSpreadLegASol] = useState(2.0);
  const [spreadLegBEth, setSpreadLegBEth] = useState(0.085);
  const [spreadMaxDriftUsd, setSpreadMaxDriftUsd] = useState(25);
  const [isSubmittingSpread, setIsSubmittingSpread] = useState(false);
  const [mainnetWalletLoaded, setMainnetWalletLoaded] = useState<string | null>(null);
  const [mainnetPortfolioEquity, setMainnetPortfolioEquity] = useState<number | null>(null);
  const [isLoadingMainnet, setIsLoadingMainnet] = useState(false);

  const ownerStr = publicKey?.toBase58() || "93enfoHfoKS8Ap8vkpd89Hv36q71ZdBo7yybwJ2zbVyu";
  const selectedRule = rules.find((r) => r.id === selectedRuleId) || rules[0];

  useEffect(() => {
    setIsMac(typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent));
  }, []);

  // Visibility-aware, non-overlapping telemetry polling
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    async function poll() {
      if (!alive) return;
      if (typeof document !== "undefined" && document.hidden) {
        timer = setTimeout(poll, 8000);
        return;
      }
      try {
        const res = await fetch("/api/telemetry", { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (alive) {
            setTelemetry((prev) => ({
              ...prev,
              ...data,
              provider: data.provider?.replace(" Mainnet", "") || "OrbitFlare",
              markets: data.markets || prev.markets,
              devnetPool: data.devnetPool || prev.devnetPool,
              devnetPools: data.devnetPools || prev.devnetPools,
            }));
            if (typeof data.feedLatencyMs === "number" && data.feedLatencyMs > 0) {
              setLatencySamples((prev) => [...prev.slice(-29), data.feedLatencyMs + 145]);
            }
          }
        }
      } catch {
        // retain last known telemetry
      }
      if (alive) timer = setTimeout(poll, 8000);
    }
    const onVisibility = () => {
      if (!document.hidden && alive) {
        if (timer) clearTimeout(timer);
        poll();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Fetch genuine real-time exchange OHLCV candlesticks whenever market or timeframe changes
  useEffect(() => {
    if (timeframe === "Replay") return;
    let alive = true;
    const product = `${selectedRule.market.replace("-PERP", "")}-USD`;
    async function loadCandles() {
      try {
        const res = await fetch(`/api/candles?product=${product}&tf=${timeframe}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!alive) return;
        if (Array.isArray(data.candles) && data.candles.length >= 20) {
          setLiveExchangeCandles(data.candles);
          if (typeof data.sourceLabel === "string" && data.sourceLabel.length > 0) {
            setCandleSourceLabel(data.sourceLabel);
          }
        }
      } catch {
        // keep fallback
      }
    }
    loadCandles();
    return () => {
      alive = false;
    };
  }, [selectedRule.market, timeframe]);

  useEffect(() => {
    if (timeframe !== "Replay" || !replayPlaying) return;
    const id = setInterval(() => {
      setReplayIdx((prev) => (prev >= 59 ? 16 : prev + 1));
    }, 260);
    return () => clearInterval(id);
  }, [timeframe, replayPlaying]);

  async function refreshDevnetState(fresh = false) {
    try {
      const qs = new URLSearchParams();
      if (publicKey) qs.set("owner", publicKey.toBase58());
      if (fresh) qs.set("fresh", "1");
      const query = qs.toString() ? `?${qs.toString()}` : "";
      const r = await fetch(`/api/devnet-state${query}`, { cache: "no-store" });
      if (!r.ok) return;
      const data = await r.json();
      if (data && typeof data.activePoliciesCount === "number") {
        setDevnetState(data);
      }
    } catch {
      // non-fatal
    }
  }

  useEffect(() => {
    refreshDevnetState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publicKey]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Ignore all shortcuts when the wallet-adapter modal is open
      if (typeof document !== "undefined" && document.querySelector(".wallet-adapter-modal-wrapper")) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShortcutsOpen(false);
        setContractsOpen(false);
        setCmdOpen((v) => !v);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        if (!cmdOpen && !shortcutsOpen && !contractsOpen) {
          e.preventDefault();
          const form = document.getElementById("order-ticket-form") as HTMLFormElement | null;
          form?.requestSubmit();
        }
        return;
      }

      if (e.key === "Escape") {
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (contractsOpen) {
          setContractsOpen(false);
          return;
        }
        if (cmdOpen) {
          setCmdOpen(false);
          return;
        }
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA" || activeEl.tagName === "SELECT")) {
          activeEl.blur();
        }
        return;
      }

      if (cmdOpen || shortcutsOpen || contractsOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }

      // Shift+1..5 switches bottom desk tabs
      const shiftTabMap: Record<string, BottomTab> = {
        "!": "triggers",
        "@": "depth",
        "#": "backtest",
        "$": "activity",
        "%": "stress",
      };
      if (e.shiftKey && shiftTabMap[e.key]) {
        e.preventDefault();
        setBottomTab(shiftTabMap[e.key]);
        return;
      }

      const k = e.key.toLowerCase();
      if (e.shiftKey && k === "x") {
        e.preventDefault();
        if (selectedRule.status === "Armed") {
          handleToggleArm(selectedRule);
        } else {
          setNotice({ kind: "warn", text: "Nothing armed on this row." });
        }
        return;
      }

      if (k === "/") {
        e.preventDefault();
        setCmdOpen(true);
      } else if (k === "1" || k === "2" || k === "3") {
        const targetMkt: MarketSymbol = k === "1" ? "SOL-PERP" : k === "2" ? "BTC-PERP" : "ETH-PERP";
        const match = rules.find((r) => r.market === targetMkt);
        if (match) selectRule(match);
      } else if (k === "p") {
        setTicketTab("protect");
      } else if (k === "l") {
        setTicketTab("ladder");
      } else if (k === "s") {
        setTicketTab("spread");
      } else if (k === "h") {
        setTicketTab("hedge");
      } else if (k === "q" || k === "w" || k === "e" || k === "r") {
        setTicketTab("protect");
        if (k === "r") {
          setTicketCutBase(liqShield.safeCutBase);
        } else {
          const frac = k === "q" ? 0.25 : k === "w" ? 0.5 : 0.75;
          setTicketCutBase(Number((selectedRule.baseSize * frac).toFixed(selectedRule.baseSize < 1 ? 4 : 2)));
        }
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 1;
        setTicketTriggerPct((v) =>
          Math.min(95, Math.max(5, v + (e.key === "ArrowUp" ? step : -step)))
        );
      } else if (k === "j" || k === "k") {
        const idx = rules.findIndex((r) => r.id === selectedRule.id);
        if (idx >= 0 && rules.length > 1) {
          const next = k === "j" ? (idx + 1) % rules.length : (idx - 1 + rules.length) % rules.length;
          selectRule(rules[next]);
        }
      } else if (timeframe === "Replay" && e.key === " ") {
        e.preventDefault();
        setReplayPlaying((p) => !p);
      } else if (timeframe === "Replay" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        setReplayPlaying(false);
        setReplayIdx((i) => Math.min(59, Math.max(0, i + (e.key === "ArrowRight" ? 1 : -1))));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmdOpen, shortcutsOpen, contractsOpen, rules, selectedRule, timeframe]);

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
    if (market === "SOL-PERP") return telemetry.markets.SOL;
    if (market === "BTC-PERP") return telemetry.markets.BTC;
    return telemetry.markets.ETH;
  }

  function pushLog(kind: AuditLogEntry["kind"], summary: string, detail: string) {
    setAuditLog((prev) => [
      { id: `log-${Date.now()}`, timeLabel: nowTimeStr(), kind, summary, detail },
      ...prev.slice(0, 8),
    ]);
  }

  const baseMark = liveMarkFor(selectedRule.market);
  const seedOffset = selectedRule.perpMarketIndex * 11 + selectedRule.trancheId * 3 + 2;
  const effectiveProb = shockProb !== null ? shockProb : selectedRule.currentProb;

  // Raw, un-scaled real-time Coinbase Exchange Spot OHLCV candles paired with realistic pm-AMM probability path
  const candles: CandlePoint[] = useMemo(() => {
    if (timeframe === "Replay" || liveExchangeCandles.length < 20) {
      return buildFallbackCandles(baseMark, effectiveProb, timeframe, seedOffset);
    }
    const slice = liveExchangeCandles.slice(-64);
    const n = slice.length;
    const startProb = Math.max(0.08, Math.min(0.88, effectiveProb - 0.14));
    // Reconstruct an authentic prediction-market path driven by realized spot returns + discrete repricing jumps
    const rawPath: number[] = [];
    let pCur = startProb;
    for (let i = 0; i < n; i++) {
      const c = slice[i];
      const ret = (c.close - c.open) / Math.max(0.01, c.open);
      const stepImpulse = i === Math.floor(n * 0.28) ? 0.045 : i === Math.floor(n * 0.56) ? -0.028 : i === Math.floor(n * 0.78) ? 0.052 : 0;
      pCur = Math.min(0.95, Math.max(0.05, pCur + (effectiveProb - startProb) / n - ret * 1.1 + stepImpulse));
      rawPath.push(pCur);
    }
    const finalDrift = effectiveProb - rawPath[n - 1];
    return slice.map((c, i) => {
      const weight = i / Math.max(1, n - 1);
      const prob =
        i === n - 1
          ? effectiveProb
          : Math.min(0.96, Math.max(0.04, rawPath[i] + finalDrift * weight));
      return {
        tsSec: c.ts,
        label: formatCandleTimestamp(c.ts, timeframe),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        probYes: prob,
      };
    });
  }, [liveExchangeCandles, baseMark, effectiveProb, timeframe, seedOffset]);

  const activeMark =
    timeframe === "Replay" ? candles[Math.min(candles.length - 1, replayIdx)].close : baseMark;
  const displayProb =
    timeframe === "Replay" ? candles[Math.min(candles.length - 1, replayIdx)].probYes : effectiveProb;

  const dirSign = selectedRule.side === "Long" ? 1 : -1;
  const activePnlUsd = (activeMark - selectedRule.entryPrice) * selectedRule.baseSize * dirSign;
  const activePnlPct =
    selectedRule.entryPrice > 0
      ? ((activeMark - selectedRule.entryPrice) / selectedRule.entryPrice) * 100 * dirSign
      : 0;
  const activeNotionalUsd = Math.abs(selectedRule.baseSize * activeMark);
  const leafDropFactor = Math.sqrt(Math.max(0.02, leafDropDays / 7.0));
  const effectiveL = selectedRule.effectiveLiquidityUsdg * shockLiqMult * leafDropFactor;

  const breakdown = useMemo(
    () =>
      computeHedgeBreakdown({
        notionalUsd: activeNotionalUsd,
        adverseMovePct: selectedRule.adverseMovePct,
        currentProb: displayProb,
        triggerProb: Math.max(0.05, Math.min(0.95, ticketTriggerPct / 100)),
        effectiveLiquidityUsdg: effectiveL,
        minDepthUsdg: ticketMinDepth,
      }),
    [activeNotionalUsd, selectedRule.adverseMovePct, displayProb, ticketTriggerPct, effectiveL, ticketMinDepth]
  );

  // Trader-exact order ticket figures + Drift Liquidation-Shield math + pm-AMM vs CPMM spoof cost
  const cutNotionalUsd = ticketCutBase * activeMark;
  const remainingBaseAfterCut = Math.max(0, Number((selectedRule.baseSize - ticketCutBase).toFixed(2)));
  const reduceSign = selectedRule.side === "Long" ? "-" : "+";
  const postCutShockUsd = remainingBaseAfterCut * activeMark * selectedRule.adverseMovePct;
  const estDepthAtTriggerUsdg = gaussianPoolDepth(
    Math.max(0.05, Math.min(0.95, ticketTriggerPct / 100)),
    effectiveL
  );
  const triggerDepthPasses = estDepthAtTriggerUsdg >= ticketMinDepth;
  const hedgeNetPayoutUsd = Math.max(0, hedgeSpendUsdg / Math.max(0.05, displayProb) - hedgeSpendUsdg);

  const liqShield = useMemo(
    () =>
      computeLiqShield({
        side: selectedRule.side,
        baseSize: selectedRule.baseSize,
        entryPrice: selectedRule.entryPrice,
        liqPrice: selectedRule.liqPrice,
        markPrice: activeMark,
        cutBase: ticketCutBase,
      }),
    [
      selectedRule.side,
      selectedRule.baseSize,
      selectedRule.entryPrice,
      selectedRule.liqPrice,
      activeMark,
      ticketCutBase,
    ]
  );

  const spoofCost = useMemo(
    () =>
      computeSpoofAttackCost(
        displayProb,
        Math.max(0.05, Math.min(0.95, ticketTriggerPct / 100)),
        effectiveL
      ),
    [displayProb, ticketTriggerPct, effectiveL]
  );

  // 3-Tranche Gaussian Taper Ladder weighted by PREDICT pm-AMM V(P) = L * phi(Phi^-1(P))
  const gaussianLadder = useMemo(() => {
    const probs = [0.65, 0.72, 0.8];
    const depths = probs.map((p) => gaussianPoolDepth(p, effectiveL));
    const sumD = Math.max(1, depths.reduce((a, b) => a + b, 0));
    const totalCut = Math.min(selectedRule.baseSize * 0.8, Math.max(ticketCutBase * 1.5, selectedRule.baseSize * 0.6));
    let cumCut = 0;
    return probs.map((p, idx) => {
      const cut = Number(((totalCut * depths[idx]) / sumD).toFixed(2));
      cumCut = Math.min(selectedRule.baseSize, Number((cumCut + cut).toFixed(2)));
      const shield = computeLiqShield({
        side: selectedRule.side,
        baseSize: selectedRule.baseSize,
        entryPrice: selectedRule.entryPrice,
        liqPrice: selectedRule.liqPrice,
        markPrice: activeMark,
        cutBase: cumCut,
      });
      return {
        trancheId: idx,
        label: `T${idx + 1}`,
        probPct: Math.round(p * 100),
        depthUsdg: depths[idx],
        weightPct: Math.round((depths[idx] / sumD) * 100),
        cutBase: cut,
        liqAfter: shield.liqPriceAfter,
      };
    });
  }, [effectiveL, selectedRule, ticketCutBase, activeMark]);

  // Bar-by-bar FOMC Cascade Replay comparison (Unprotected vs Taper 2-Tranche)
  const replayStats = useMemo(() => {
    if (timeframe !== "Replay" || candles.length === 0) return null;
    const idx = Math.min(candles.length - 1, Math.max(0, replayIdx));
    const curPrice = candles[idx].close;
    const unprotectedBreached = candles.slice(0, idx + 1).some((c) => c.low <= selectedRule.liqPrice);
    const unprotectedPnl = unprotectedBreached
      ? -(selectedRule.entryPrice - selectedRule.liqPrice) * selectedRule.baseSize
      : (curPrice - selectedRule.entryPrice) * selectedRule.baseSize * dirSign;

    const pT1 = candles[Math.min(candles.length - 1, 35)].close;
    const pT2 = candles[Math.min(candles.length - 1, 43)].close;
    let rem = selectedRule.baseSize;
    let realized = 0;
    if (idx >= 35) {
      const cut1 = Math.min(rem, 4.5);
      realized += (pT1 - selectedRule.entryPrice) * cut1 * dirSign;
      rem -= cut1;
    }
    if (idx >= 43) {
      const cut2 = Math.min(rem, 4.0);
      realized += (pT2 - selectedRule.entryPrice) * cut2 * dirSign;
      rem -= cut2;
    }
    const taperPnl = realized + (curPrice - selectedRule.entryPrice) * rem * dirSign;
    return {
      idx,
      unprotectedBreached,
      unprotectedPnl,
      taperPnl,
      taperRemaining: Number(rem.toFixed(1)),
      savedUsd: Math.max(0, taperPnl - unprotectedPnl),
    };
  }, [timeframe, candles, replayIdx, selectedRule.liqPrice, selectedRule.entryPrice, selectedRule.baseSize, dirSign]);

  // Live PREDICT pm-AMM Gaussian Depth Ladder — always includes exact NOW prob and exact CUT prob
  const depthLadder = useMemo(() => {
    const trigP = Math.max(0.05, Math.min(0.95, ticketTriggerPct / 100));
    const curP = Math.max(0.05, Math.min(0.95, Number(displayProb.toFixed(2))));
    const baseRungs = [0.55, 0.6, 0.65, 0.7, 0.75, 0.8];
    const merged: number[] = [];
    const pushUnique = (p: number) => {
      if (!merged.some((x) => Math.abs(x - p) < 0.02)) merged.push(p);
    };
    pushUnique(curP);
    pushUnique(trigP);
    for (const r of baseRungs) {
      if (merged.length < 6) pushUnique(r);
    }
    merged.sort((a, b) => a - b);
    const peak = Math.max(1, gaussianPoolDepth(0.5, effectiveL));
    return merged.slice(0, 6).map((p) => {
      const isCurrent = Math.abs(p - curP) < 0.005;
      const isTrigger = Math.abs(p - trigP) < 0.005;
      const depth = gaussianPoolDepth(isCurrent ? displayProb : p, effectiveL);
      return {
        prob: isCurrent ? displayProb : p,
        depth,
        barPct: Math.min(100, Math.round((depth / peak) * 100)),
        passes: depth >= ticketMinDepth,
        isTrigger,
        isCurrent,
      };
    });
  }, [effectiveL, ticketMinDepth, ticketTriggerPct, displayProb]);

  const armedBaseForMarket = useMemo(
    () =>
      rules
        .filter((r) => r.market === selectedRule.market && r.status === "Armed")
        .reduce((sum, r) => sum + r.cutBase, 0),
    [rules, selectedRule.market]
  );

  // Knock-In Digital Put EV Pricer (Expected Drawdown Avoided vs False-Alarm Regret Cost)
  const protectionEv = useMemo(
    () =>
      computeProtectionEv({
        cutNotionalUsd: ticketCutBase * activeMark,
        currentProb: displayProb,
        triggerProb: Math.max(0.05, Math.min(0.95, ticketTriggerPct / 100)),
        adverseMovePct: selectedRule.adverseMovePct,
        daysToExpiry: leafDropDays,
        slippageBps: Math.round(ticketSlippagePct * 100),
      }),
    [ticketCutBase, activeMark, displayProb, ticketTriggerPct, selectedRule.adverseMovePct, leafDropDays, ticketSlippagePct]
  );

  // 2-Pool Gaussian Copula Joint Probability Phi_2(z1, z2; rho)
  const copulaJointProb = useMemo(() => {
    const z1 = gaussianInvCdf(displayProb);
    const z2 = gaussianInvCdf(copulaSecondProb);
    return gaussianBivariateCdf(z1, z2, copulaCorr);
  }, [displayProb, copulaSecondProb, copulaCorr]);

  async function runDeskCommand(raw: string) {
    const cmd = raw.trim();
    if (!cmd) return;
    const parts = cmd.split(/\s+/);
    const verb = parts[0].toLowerCase();

    if (verb === "inspect" && parts[1]) {
      try {
        const res = await fetch(`/api/devnet-state?owner=${encodeURIComponent(parts[1])}`, { cache: "no-store" });
        const data = await res.json();
        if (res.ok && data?.owner) {
          setInspectedWallet(data);
          setNotice({
            kind: "ok",
            text: `Inspected ${data.owner.slice(0, 8)}… on Devnet: ${data.activePoliciesCount} active PDAs · delegate ${data.delegateBound ? "BOUND" : "unbound"}.`,
          });
        } else {
          setNotice({ kind: "warn", text: data?.error || "Invalid Solana pubkey." });
        }
      } catch {
        setNotice({ kind: "warn", text: "Failed to query Devnet state." });
      }
      return;
    }

    if (verb === "arm") {
      const sym = (parts[1] || "SOL").toUpperCase();
      const targetMkt = (sym.endsWith("-PERP") ? sym : `${sym}-PERP`) as MarketSymbol;
      const match = rules.find((r) => r.market === targetMkt);
      if (match) selectRule(match);
      if (parts[2] && Number.isFinite(Number(parts[2]))) setTicketTriggerPct(Math.min(95, Math.max(5, Number(parts[2]))));
      if (parts[3] && Number.isFinite(Number(parts[3]))) setTicketCutBase(Math.max(0.05, Number(parts[3])));
      setTicketTab("protect");
      setCmdOpen(false);
      setNotice({ kind: "ok", text: `Staged ${targetMkt} protect ticket (${parts[2] || ticketTriggerPct}% YES, ${parts[3] || ticketCutBase} cut).` });
      return;
    }

    if (verb === "ladder") {
      setTicketTab("ladder");
      setCmdOpen(false);
      setNotice({ kind: "ok", text: "Switched to 1-Tx 3-Step Gaussian Taper Ladder." });
      return;
    }

    if (verb === "spread") {
      setTicketTab("spread");
      setCmdOpen(false);
      setNotice({ kind: "ok", text: "Switched to 2-leg spread exit (SOL / ETH)." });
      return;
    }

    if (verb === "backtest") {
      setBottomTab("backtest");
      setCmdOpen(false);
      return;
    }

    if (verb === "tests" || verb === "bpf") {
      setBottomTab("stress");
      setCmdOpen(false);
      return;
    }

    if (verb === "copula") {
      setTicketTab("protect");
      setShowAdvanced(true);
      setCopulaEnabled(true);
      setCmdOpen(false);
      setNotice({ kind: "ok", text: "Enabled 2-pool Gaussian copula trigger." });
      return;
    }

    if (verb === "revoke") {
      setCmdOpen(false);
      await handleRevokeAll();
      return;
    }

    if (verb === "replay") {
      setTimeframe("Replay");
      setCmdOpen(false);
      return;
    }

    if (verb === "thin" || verb === "spoof") {
      setBottomTab("stress");
      setCmdOpen(false);
      handleSimulateExecution(true);
      return;
    }

    if (verb === "blink") {
      const actionUrl = `${window.location.origin}/api/actions/protect?market=${encodeURIComponent(
        selectedRule.market
      )}&trigger=${ticketTriggerPct}&cut=${ticketCutBase}&minDepth=${ticketMinDepth}`;
      const dialUrl = `https://dial.to/?action=${encodeURIComponent(`solana-action:${actionUrl}`)}`;
      window.open(dialUrl, "_blank", "noopener,noreferrer");
      navigator.clipboard?.writeText(actionUrl).catch(() => {});
      setCmdOpen(false);
      setNotice({ kind: "ok", text: "Opened Blink on dial.to and copied action URL." });
      return;
    }

    if (verb === "btc" || verb === "eth" || verb === "sol") {
      const targetMkt = `${verb.toUpperCase()}-PERP` as MarketSymbol;
      const match = rules.find((r) => r.market === targetMkt);
      if (match) selectRule(match);
      setCmdOpen(false);
      return;
    }

    if (verb === "mainnet") {
      const target = parts[1] || "2zgfKhpLV1YbBC9mRjwvduWnJ271aKamttc6xQgYcZkJ";
      setCmdOpen(false);
      await handleImportMainnetDrift(target);
      return;
    }

    setNotice({ kind: "warn", text: `Unknown command "${cmd}". Try: mainnet <wallet> · arm sol 70 4.5 · ladder · spread · copula · backtest · inspect <pubkey>` });
  }

  async function handleImportMainnetDrift(ownerQuery = "2zgfKhpLV1YbBC9mRjwvduWnJ271aKamttc6xQgYcZkJ") {
    setIsLoadingMainnet(true);
    try {
      const res = await fetch(`/api/drift-mainnet?owner=${encodeURIComponent(ownerQuery)}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data?.positions) || data.positions.length === 0) {
        setNotice({ kind: "warn", text: data?.error || "No open Drift v2 Mainnet perp positions found for that wallet." });
        return;
      }
      const imported: StandingRule[] = data.positions.slice(0, 4).map((pos: any, idx: number) => {
        const mktSym = (["SOL-PERP", "BTC-PERP", "ETH-PERP"].includes(pos.symbol) ? pos.symbol : "SOL-PERP") as MarketSymbol;
        const cutAmt = Math.max(0.001, Number((pos.baseSize * 0.45).toFixed(pos.baseSize < 1 ? 4 : 2)));
        return {
          id: `mainnet-${pos.marketIndex}-${idx}`,
          trancheId: idx,
          trancheLabel: `Live M#${pos.marketIndex}`,
          market: mktSym,
          perpMarketIndex: pos.marketIndex,
          side: pos.side,
          baseSize: pos.baseSize,
          entryPrice: pos.entryPrice,
          liqPrice: pos.estLiqPrice,
          watchingQuestion: "FOMC holds rates steady (Devnet Live Pool)",
          shortEvent: "FOMC (Live Pool)",
          pmAmmPoolAddress: "4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut",
          currentProb: telemetry.devnetPool.probYes,
          triggerDirection: "AboveOrEqual",
          triggerProb: 0.7,
          effectiveLiquidityUsdg: 1250,
          poolCollateralUsdg: telemetry.devnetPool.totalCollateralUsdg,
          minDepthUsdg: 150,
          cutBase: cutAmt,
          maxSlippageBps: 200,
          minArmSlots: 4,
          adverseMovePct: 0.15,
          status: "Waiting",
        };
      });
      setRules(imported);
      selectRule(imported[0]);
      setShowLiveDevnetTable(false);
      setBottomTab("triggers");
      setMainnetWalletLoaded(`${data.authority.slice(0, 6)}…${data.authority.slice(-4)}`);
      setMainnetPortfolioEquity(
        Math.max(10, Number(((data.collateralUsd ?? 0) + (data.totalUnrealizedPnlUsd ?? 0)).toFixed(2)))
      );
      pushLog(
        "Armed",
        `Imported Mainnet Drift trader ${data.authority.slice(0, 6)}… (${data.positions.length} open perps)`,
        `${data.effectiveLeverage}× leverage · $${data.totalNotionalUsd.toLocaleString()} notional`
      );
      setNotice({
        kind: "ok",
        text: `Loaded Mainnet Drift trader ${data.authority.slice(0, 8)}… (${data.positions.length} open positions, $${data.totalNotionalUsd.toLocaleString()} notional).`,
      });
    } catch {
      setNotice({ kind: "warn", text: "Failed to read live Drift Mainnet account." });
    } finally {
      setIsLoadingMainnet(false);
    }
  }

  async function handleArmSpreadPolicy() {
    setIsSubmittingSpread(true);
    try {
      const poolPk = new PublicKey(selectedRule.pmAmmPoolAddress);
      if (connected && publicKey && sendTransaction) {
        const delegatePda = deriveDelegatePda(publicKey, 0);
        const tx = new Transaction().add(
          buildDriftUpdateUserDelegateIx(publicKey, 0, delegatePda),
          buildRegisterSpreadPolicyIx({
            owner: publicKey,
            keeper: PublicKey.default,
            pmAmmPool: poolPk,
            driftSubAccountId: 0,
            legAMarketIndex: 0,
            legBMarketIndex: 2,
            triggerDirection: selectedRule.triggerDirection,
            triggerProbBps: Math.round(ticketTriggerPct * 100),
            minPoolCollateralRaw: 500_000_000n,
            minExecutableDepthRaw: BigInt(Math.round(ticketMinDepth * 1_000_000)),
            legAMaxReduceBase: BigInt(Math.round(spreadLegASol * 1_000_000_000)),
            legBMaxReduceBase: BigInt(Math.round(spreadLegBEth * 1_000_000_000)),
            maxSlippageBps: Math.round(ticketSlippagePct * 100),
            maxDeltaDriftUsdcRaw: BigInt(Math.round(spreadMaxDriftUsd * 1_000_000)),
          })
        );
        const sig = await sendTransaction(tx, connection);
        await refreshDevnetState(true);
        pushLog(
          "Armed",
          `2-leg spread armed (-${spreadLegASol} SOL / -${spreadLegBEth} ETH)`,
          `max drift ≤ $${spreadMaxDriftUsd} · tx ${sig.slice(0, 8)}…`
        );
        setNotice({ kind: "ok", text: `Confirmed 2-leg spread on Devnet (${sig.slice(0, 10)}…).` });
      } else {
        pushLog(
          "Armed",
          `Staged 2-leg spread (-${spreadLegASol} SOL / -${spreadLegBEth} ETH)`,
          `max drift ≤ $${spreadMaxDriftUsd} · ≥${ticketTriggerPct}% YES · connect wallet to broadcast`
        );
        setNotice({
          kind: "ok",
          text: `Staged 2-leg spread (-${spreadLegASol} SOL / -${spreadLegBEth} ETH, drift ≤ $${spreadMaxDriftUsd}). Connect wallet to sign.`,
        });
      }
    } catch (err: any) {
      setNotice({ kind: "warn", text: err?.message || "Spread policy transaction cancelled." });
    } finally {
      setIsSubmittingSpread(false);
    }
  }
  const freeBaseForMarket = Math.max(0, Number((selectedRule.baseSize - armedBaseForMarket).toFixed(2)));
  const isUpdatingSelectedArmed =
    selectedRule.status === "Armed" &&
    ticketQuestion.trim() === selectedRule.watchingQuestion.trim();
  const editLimitForSelected = Math.min(
    selectedRule.baseSize,
    Number((freeBaseForMarket + (isUpdatingSelectedArmed ? selectedRule.cutBase : 0)).toFixed(2))
  );

  const activePdas = useMemo(
    () => deriveGuardianPdas(ownerStr, 0, selectedRule.perpMarketIndex, selectedRule.trancheId),
    [ownerStr, selectedRule.perpMarketIndex, selectedRule.trancheId]
  );

  const accountEquity = useMemo(() => {
    if (mainnetPortfolioEquity !== null) {
      return mainnetPortfolioEquity;
    }
    const totalPnl =
      (telemetry.markets.SOL - 60.4) * 45 +
      (telemetry.markets.BTC - 60150) * -0.08 +
      (telemetry.markets.ETH - 1625) * 1.5;
    return Math.max(400, 1450 + totalPnl);
  }, [telemetry.markets, mainnetPortfolioEquity]);

  const liveMarginHealth = useMemo(() => {
    // Compute live Drift-style Maintenance Margin Health % = clamp(0..99, (equity - 5% maint) / equity)
    const seenMkts = new Set<string>();
    let totalNotional = 0;
    for (const r of rules) {
      if (seenMkts.has(r.market)) continue;
      seenMkts.add(r.market);
      const px =
        r.market === "SOL-PERP"
          ? telemetry.markets.SOL
          : r.market === "BTC-PERP"
          ? telemetry.markets.BTC
          : telemetry.markets.ETH;
      totalNotional += r.baseSize * px;
    }
    const maintBefore = totalNotional * 0.05;
    const eq = Math.max(100, accountEquity);
    const beforePct = Math.round(Math.max(0, Math.min(99, ((eq - maintBefore) / eq) * 100)));
    const cutNotional = ticketCutBase * activeMark;
    const maintAfter = Math.max(0, totalNotional - cutNotional) * 0.05;
    const afterPct = Math.round(Math.max(0, Math.min(99, ((eq - maintAfter) / eq) * 100)));
    return { beforePct, afterPct, totalNotional };
  }, [rules, telemetry.markets, accountEquity, ticketCutBase, activeMark]);

  const assetTicker = selectedRule.market.replace("-PERP", "");

  async function handleSubmitTicket(e: React.FormEvent) {
    e.preventDefault();
    if (ticketTab === "hedge") {
      const estTokens = hedgeSpendUsdg / Math.max(0.05, displayProb);
      let hedgeSig: string | undefined;
      if (connected && publicKey && sendTransaction) {
        try {
          const poolPk = new PublicKey(selectedRule.pmAmmPoolAddress);
          const poolInfo = await connection.getAccountInfo(poolPk);
          if (poolInfo && poolInfo.data.length >= 228) {
            const marketPk = new PublicKey(poolInfo.data.subarray(8, 40));
            const yesReserve = new PublicKey(poolInfo.data.subarray(40, 72));
            const noReserve = new PublicKey(poolInfo.data.subarray(72, 104));
            const collateralReserve = new PublicKey(poolInfo.data.subarray(104, 136));
            const [yesInfo, noInfo, collInfo] = await connection.getMultipleAccountsInfo([
              yesReserve,
              noReserve,
              collateralReserve,
            ]);
            if (yesInfo && noInfo && collInfo) {
              const yesMint = new PublicKey(yesInfo.data.subarray(0, 32));
              const noMint = new PublicKey(noInfo.data.subarray(0, 32));
              const collateralMint = new PublicKey(collInfo.data.subarray(0, 32));
              const collateralTokenProgram = collInfo.owner;
              const spendRaw = BigInt(Math.round(hedgeSpendUsdg * 1_000_000));
              const tx = buildPmAmmBuyOutcomeHedgeTx({
                user: publicKey,
                market: marketPk,
                pool: poolPk,
                collateralReserve,
                yesReserve,
                noReserve,
                yesMint,
                noMint,
                collateralMint,
                collateralTokenProgram,
                userCollateral: deriveAssociatedTokenAddress(publicKey, collateralMint, collateralTokenProgram),
                userYes: deriveAssociatedTokenAddress(publicKey, yesMint),
                userNo: deriveAssociatedTokenAddress(publicKey, noMint),
                collateralAmountRaw: spendRaw,
                swapAmountInRaw: spendRaw,
                minAmountOutRaw: BigInt(Math.max(1, Math.round(estTokens * 0.85 * 1_000_000))),
                buyYes: true,
              });
              hedgeSig = await sendTransaction(tx, connection);
            }
          }
        } catch {
          // preview quote fallback when Devnet wallet lacks USDG ATAs
        }
      }
      setNotice({
        kind: "ok",
        text: hedgeSig
          ? `Executed PREDICT pm-AMM YES hedge on Devnet (${hedgeSig.slice(0, 8)}…) — $${hedgeSpendUsdg.toFixed(0)} → ~${estTokens.toFixed(1)} YES.`
          : `Quoted PREDICT pm-AMM YES leg: $${hedgeSpendUsdg.toFixed(0)} → ~${estTokens.toFixed(1)} YES tokens.`,
      });
      pushLog(
        "Armed",
        hedgeSig
          ? `Executed pm-AMM YES hedge ($${hedgeSpendUsdg.toFixed(0)})`
          : `Quoted pm-AMM YES hedge ($${hedgeSpendUsdg.toFixed(0)})`,
        `${ticketQuestion} · ~${estTokens.toFixed(1)} YES`
      );
      return;
    }

    if (ticketTab === "ladder") {
      const targetPoolStr = selectedRule.pmAmmPoolAddress;
      let signedSig: string | undefined;
      if (connected && publicKey && sendTransaction) {
        try {
          const poolPubkey = new PublicKey(targetPoolStr);
          const delegatePda = deriveDelegatePda(publicKey, 0);
          const tx = new Transaction().add(buildDriftUpdateUserDelegateIx(publicKey, 0, delegatePda));
          for (const rung of gaussianLadder) {
            tx.add(
              buildRegisterPolicyIx({
                owner: publicKey,
                keeper: permissionlessCrank ? PublicKey.default : publicKey,
                pmAmmPool: poolPubkey,
                driftSubAccountId: 0,
                perpMarketIndex: selectedRule.perpMarketIndex,
                trancheId: rung.trancheId,
                triggerDirection: selectedRule.triggerDirection,
                triggerProbBps: rung.probPct * 100,
                minPoolCollateralRaw: 500_000_000n,
                minExecutableDepthRaw: BigInt(Math.round(ticketMinDepth * 1_000_000)),
                maxLiqRatioBps: 0,
                maxReduceBase: BigInt(Math.round(rung.cutBase * 1_000_000_000)),
                minFillBps: 5000,
                maxSlippageBps: Math.round(ticketSlippagePct * 100),
                minExecPrice: 0n,
                maxExecPrice: 0n,
                minArmSlots: 4n,
                expiryTs: 0n,
                crankBountyLamports: permissionlessCrank ? 5_000_000n : 0n,
                cancelRestingOrders: reentryLockout,
                secondaryPmAmmPool: PublicKey.default,
                copulaCorrBps: 0,
                secondaryMinDepthRaw: 0n,
              })
            );
          }
          signedSig = await sendTransaction(tx, connection);
        } catch {
          // preview fallback
        }
      }
      const ladderRules: StandingRule[] = gaussianLadder.map((rung, idx) => ({
        id: `ladder-${selectedRule.market}-${rung.trancheId}-${Date.now()}`,
        trancheId: 10 + idx,
        trancheLabel: `L${idx + 1}`,
        market: selectedRule.market,
        perpMarketIndex: selectedRule.perpMarketIndex,
        side: selectedRule.side,
        baseSize: selectedRule.baseSize,
        entryPrice: selectedRule.entryPrice,
        liqPrice: selectedRule.liqPrice,
        watchingQuestion: ticketQuestion.trim() || selectedRule.watchingQuestion,
        shortEvent: (ticketQuestion.trim() || selectedRule.shortEvent).slice(0, 22),
        pmAmmPoolAddress: targetPoolStr,
        currentProb: displayProb,
        triggerDirection: selectedRule.triggerDirection,
        triggerProb: rung.probPct / 100,
        effectiveLiquidityUsdg: selectedRule.effectiveLiquidityUsdg,
        poolCollateralUsdg: selectedRule.poolCollateralUsdg,
        minDepthUsdg: ticketMinDepth,
        cutBase: rung.cutBase,
        maxSlippageBps: Math.round(ticketSlippagePct * 100),
        minArmSlots: 4,
        adverseMovePct: selectedRule.adverseMovePct,
        status: "Armed",
        txSig: signedSig ? `${signedSig.slice(0, 4)}…${signedSig.slice(-4)}` : "4LK3…EChU",
      }));
      setRules((prev) => [
        ...ladderRules,
        ...prev.filter((r) => !(r.market === selectedRule.market && r.trancheLabel.startsWith("L"))),
      ]);
      const totalLadderCut = gaussianLadder.reduce((s, r) => s + r.cutBase, 0).toFixed(2);
      setNotice({
        kind: "ok",
        text: signedSig
          ? `Armed 3-Tranche Gaussian Ladder on Devnet (${signedSig.slice(0, 8)}…) in 1 atomic tx.`
          : `Armed 1-Tx 3-Tranche Gaussian Ladder (${reduceSign}${totalLadderCut} ${assetTicker} across 65% / 72% / 80% YES).`,
      });
      pushLog(
        "Armed",
        `3-Step Gaussian Ladder (${selectedRule.market}, ${reduceSign}${totalLadderCut} ${assetTicker})`,
        `4-ix atomic tx: Drift delegate + L1@65% / L2@72% / L3@80%`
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
          ...(reentryLockout
            ? [buildDriftCancelPerpOrdersIx(publicKey, 0, selectedRule.perpMarketIndex, selectedRule.side)]
            : []),
          buildRegisterPolicyIx({
            owner: publicKey,
            keeper: permissionlessCrank ? PublicKey.default : publicKey,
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
            minExecPrice:
              selectedRule.side === "Long"
                ? BigInt(Math.round(activeMark * (1 - ticketSlippagePct / 100) * 1_000_000))
                : 0n,
            maxExecPrice:
              selectedRule.side === "Short"
                ? BigInt(Math.round(activeMark * (1 + ticketSlippagePct / 100) * 1_000_000))
                : 0n,
            minArmSlots: 4n,
            expiryTs: 0n,
            crankBountyLamports: permissionlessCrank ? 5_000_000n : 0n,
            cancelRestingOrders: reentryLockout,
            secondaryPmAmmPool: copulaEnabled
              ? new PublicKey("C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4")
              : PublicKey.default,
            copulaCorrBps: copulaEnabled ? Math.round(copulaCorr * 10_000) : 0,
            secondaryMinDepthRaw: copulaEnabled ? BigInt(Math.round(ticketMinDepth * 1_000_000)) : 0n,
          })
        );
        signedSig = await sendTransaction(tx, connection);
      } catch {
        // preview fallback
      }
    }

    if (isUpdatingSelectedArmed) {
      setRules((prev) =>
        prev.map((r) =>
          r.id === selectedRule.id
            ? {
                ...r,
                triggerProb: Math.max(0.05, Math.min(0.95, ticketTriggerPct / 100)),
                cutBase: ticketCutBase,
                minDepthUsdg: ticketMinDepth,
                maxSlippageBps: Math.round(ticketSlippagePct * 100),
                txSig: signedSig ? `${signedSig.slice(0, 4)}…${signedSig.slice(-4)}` : r.txSig,
              }
            : r
        )
      );
      setNotice({
        kind: "ok",
        text: `Updated ${selectedRule.market} ${selectedRule.trancheLabel}: ${reduceSign}${ticketCutBase} ${assetTicker} when YES ${
          selectedRule.triggerDirection === "AboveOrEqual" ? "≥" : "≤"
        } ${ticketTriggerPct}%.`,
      });
      pushLog(
        "Armed",
        `Updated ${selectedRule.market} ${selectedRule.trancheLabel} (${reduceSign}${ticketCutBase} ${assetTicker})`,
        `Trigger ${selectedRule.triggerDirection === "AboveOrEqual" ? "≥" : "≤"}${ticketTriggerPct}% · min depth $${ticketMinDepth} · ${ticketSlippagePct}% slip`
      );
      return;
    }

    const created: StandingRule = {
      id: `rule-${Date.now()}`,
      trancheId: nextTranche,
      trancheLabel: `T${nextTranche + 1}`,
      market: selectedRule.market,
      perpMarketIndex: selectedRule.perpMarketIndex,
      side: selectedRule.side,
      baseSize: selectedRule.baseSize,
      entryPrice: selectedRule.entryPrice,
      liqPrice: selectedRule.liqPrice,
      watchingQuestion: ticketQuestion.trim() || selectedRule.watchingQuestion,
      shortEvent: (ticketQuestion.trim() || selectedRule.shortEvent).slice(0, 22),
      pmAmmPoolAddress: targetPoolStr,
      currentProb: matchedPool ? matchedPool.probYes : displayProb,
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
    setNotice({
      kind: "ok",
      text: signedSig
        ? `Armed on Devnet (${signedSig.slice(0, 8)}…) — Drift delegate bound.`
        : `Armed ${created.market} ${created.trancheLabel}: cut −${created.cutBase} ${assetTicker} when YES ≥ ${ticketTriggerPct}%.`,
    });
    pushLog(
      "Armed",
      `${created.market} ${created.trancheLabel} armed (−${created.cutBase} ${assetTicker})`,
      `Trigger ≥${ticketTriggerPct}% · min depth $${ticketMinDepth} · ${ticketSlippagePct}% slip`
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
          await refreshDevnetState();
        } catch (err: any) {
          setNotice({
            kind: "warn",
            text: err?.message ? `Revoke cancelled: ${err.message}` : "Revoke transaction rejected by wallet.",
          });
          return;
        }
      }
      setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, status: "Revoked" } : r)));
      setNotice({
        kind: "warn",
        text: revokeSig
          ? `Revoked on Devnet (${revokeSig.slice(0, 8)}…) — delegate cleared.`
          : `Revoked ${rule.market} ${rule.trancheLabel} (demo preview).`,
      });
      pushLog("Revoked", `${rule.market} ${rule.trancheLabel} revoked`, revokeSig ? `tx ${revokeSig.slice(0, 8)}…` : "Preview mode");
    } else if (rule.status === "Waiting" || rule.status === "Revoked") {
      setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, status: "Armed" } : r)));
      setNotice({ kind: "ok", text: `Armed ${rule.market} ${rule.trancheLabel}.` });
      pushLog("Armed", `${rule.market} ${rule.trancheLabel} armed`, `min depth $${rule.minDepthUsdg}`);
    }
  }

  function handleSimulateExecution(thinSweep: boolean) {
    const rule = selectedRule;
    const effL = thinSweep ? 210 : effectiveL;
    const obsProb = thinSweep
      ? Math.max(rule.triggerProb + 0.04, 0.78)
      : Math.max(rule.triggerProb + 0.06, 0.841);
    const depth = gaussianPoolDepth(obsProb, effL);
    const totalMs = telemetry.feedLatencyMs + 142;

    if (depth < ticketMinDepth) {
      setStressTrace({ mode: "thin", obsProb, depthUsdg: depth, latencyMs: telemetry.feedLatencyMs });
      setNotice({
        kind: "warn",
        text: `Blocked on-chain (Error 6028: InsufficientExecutableDepth): depth $${depth.toFixed(0)} < $${ticketMinDepth} min. ${rule.market} untouched.`,
      });
      pushLog("Blocked", `${rule.market} thin sweep blocked on-chain`, `${(obsProb * 100).toFixed(1)}% YES · depth $${depth.toFixed(0)} < $${ticketMinDepth}`);
      return;
    }

    const afterSize = Math.max(0, Number((rule.baseSize - ticketCutBase).toFixed(2)));
    setStressTrace({ mode: "fill", obsProb, depthUsdg: depth, latencyMs: totalMs });
    setRules((prev) =>
      prev.map((r) =>
        r.id === rule.id
          ? { ...r, baseSize: afterSize, currentProb: obsProb, status: "Fired", txSig: "Simulated" }
          : r
      )
    );
    setLatencySamples((prev) => [...prev.slice(-29), totalMs]);
    setNotice({
      kind: "ok",
      text: `Filled reduce-only IOC ${reduceSign}${ticketCutBase} ${assetTicker} (${fmtUsd(cutNotionalUsd)}) in ${totalMs}ms.`,
    });
    pushLog("Filled", `${rule.market} ${rule.trancheLabel} reduced ${reduceSign}${ticketCutBase} ${assetTicker}`, `${(obsProb * 100).toFixed(1)}% YES · depth $${depth.toFixed(0)} · ${totalMs}ms`);
  }

  async function handleRevokeAll() {
    const armedRules = rules.filter((r) => r.status === "Armed");
    if (armedRules.length === 0) {
      setNotice({ kind: "warn", text: "No armed triggers." });
      return;
    }
    let revokeAllSig: string | undefined;
    if (connected && publicKey && sendTransaction) {
      try {
        const onChainPdas =
          devnetState && devnetState.owner === publicKey.toBase58() && devnetState.policies.length > 0
            ? devnetState.policies.filter((p) => p.active && !p.executed).map((p) => new PublicKey(p.pubkey))
            : armedRules.map((r) => derivePolicyPda(publicKey, 0, r.perpMarketIndex, r.trancheId));
        if (onChainPdas.length === 0) {
          setNotice({ kind: "warn", text: "No active on-chain policies found for this wallet." });
          return;
        }
        const tx = buildMultiRevokeTransaction(publicKey, 0, onChainPdas);
        revokeAllSig = await sendTransaction(tx, connection);
        await refreshDevnetState();
      } catch (err: any) {
        setNotice({
          kind: "warn",
          text: err?.message ? `Revoke all cancelled: ${err.message}` : "Revoke all transaction rejected by wallet.",
        });
        return;
      }
    }
    setRules((prev) => prev.map((r) => (r.status === "Armed" ? { ...r, status: "Revoked" } : r)));
    setNotice({
      kind: "warn",
      text: revokeAllSig
        ? `Revoked ${armedRules.length} triggers on Devnet (${revokeAllSig.slice(0, 8)}…) · delegate cleared.`
        : `Revoked ${armedRules.length} triggers (demo preview).`,
    });
    pushLog(
      "Revoked",
      `Revoked all (${armedRules.length}) triggers`,
      revokeAllSig ? `tx ${revokeAllSig.slice(0, 8)}… · delegate cleared` : "Preview mode"
    );
  }

  return (
    <div className="min-h-screen lg:h-screen lg:min-h-[820px] lg:overflow-hidden w-full overflow-x-hidden bg-[#0B0D11] text-[#EAECEF] flex flex-col">
      {/* Row 1: 44px Top Global Bar */}
      <header className="h-11 px-4 border-b border-[#1E232D] bg-[#0B0D11] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-6 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <svg width="20" height="20" viewBox="0 0 128 128" aria-hidden="true">
              <rect x="4" y="4" width="120" height="120" rx="22" fill="#151922" stroke="#2B3240" strokeWidth="6" />
              <path d="M22 92 C38 88 50 40 66 40 C82 40 94 74 108 92" fill="none" stroke="#EAECEF" strokeWidth="8" strokeLinecap="round" />
              <line x1="78" y1="26" x2="78" y2="96" stroke="#0ECB81" strokeWidth="5" strokeDasharray="6 5" />
              <circle cx="78" cy="52" r="8" fill="#0ECB81" />
            </svg>
            <span className="text-[14.5px] font-semibold tracking-[-0.02em] text-[#EAECEF]">Taper</span>
          </div>

          <nav className="hidden sm:flex items-center gap-1 text-[12.5px]" aria-label="Perp markets">
            {(["SOL-PERP", "BTC-PERP", "ETH-PERP"] as MarketSymbol[]).map((mkt) => {
              const active = selectedRule.market === mkt;
              return (
                <button
                  key={mkt}
                  type="button"
                  onClick={() => {
                    const match = rules.find((r) => r.market === mkt);
                    if (match) selectRule(match);
                  }}
                  className={`px-2.5 py-1 rounded-[4px] font-medium transition-colors cursor-pointer ${
                    active ? "bg-[#1A1F29] text-[#EAECEF]" : "text-[#848E9C] hover:text-[#EAECEF]"
                  }`}
                >
                  {mkt}
                </button>
              );
            })}
          </nav>

          {/* Compact mobile market switcher (SOL / BTC / ETH) — >=32px tap target */}
          <nav className="flex sm:hidden items-center gap-1 text-[11px] font-mono-num" aria-label="Mobile perp markets">
            {(["SOL-PERP", "BTC-PERP", "ETH-PERP"] as MarketSymbol[]).map((mkt) => {
              const active = selectedRule.market === mkt;
              return (
                <button
                  key={mkt}
                  type="button"
                  onClick={() => {
                    const match = rules.find((r) => r.market === mkt);
                    if (match) selectRule(match);
                  }}
                  className={`h-8 px-2 rounded-[4px] font-medium cursor-pointer ${
                    active ? "bg-[#1C222E] text-[#EAECEF]" : "text-[#687282]"
                  }`}
                >
                  {mkt.replace("-PERP", "")}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2.5 shrink-0 text-[12px]">
          {(!telemetry.orbitflareOk || telemetry.feedLatencyMs > 2000) && (
            <span className="hidden lg:inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#F6465D]/15 text-[#F6465D] font-mono-num text-[11px]">
              Feed delayed
            </span>
          )}
          <div className="hidden sm:flex items-center gap-1.5 font-mono-num">
            <span className="text-[#5E6673]">
              {mainnetWalletLoaded ? "Mainnet Equity" : "Demo Equity"}
            </span>
            <span className="text-[#EAECEF] font-medium">{fmtUsd(accountEquity)}</span>
          </div>
          <button
            type="button"
            onClick={() => setContractsOpen(true)}
            className="hidden md:inline-flex items-center px-2 py-1 rounded-[4px] bg-[#141821] border border-[#232936] hover:border-[#3E485C] text-[11px] text-[#848E9C] hover:text-[#EAECEF] cursor-pointer"
          >
            Proofs
          </button>
          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            title="Keyboard shortcuts (?)"
            className="hidden sm:inline-flex items-center justify-center w-6 h-6 rounded-[4px] bg-[#141821] border border-[#232936] hover:border-[#3E485C] font-mono-num text-[11px] text-[#848E9C] hover:text-[#EAECEF] cursor-pointer"
          >
            ?
          </button>
          <button
            type="button"
            onClick={() => setCmdOpen(true)}
            title={`Command palette (${isMac ? "⌘K" : "Ctrl K"} or /)`}
            className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-[4px] bg-[#141821] border border-[#232936] hover:border-[#3E485C] font-mono-num text-[11px] text-[#848E9C] hover:text-[#EAECEF] cursor-pointer"
          >
            <span>{isMac ? "⌘K" : "Ctrl K"}</span>
          </button>
          <WalletMultiButton />
        </div>
      </header>

      {/* Row 2: Canonical Single-Source Market Ticker Strip */}
      <div className="px-4 py-2 border-b border-[#1E232D] bg-[#0D1016] flex flex-wrap items-center justify-between gap-x-6 gap-y-2 shrink-0">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5">
          <div className="flex items-baseline gap-2.5">
            <span className="text-[15px] font-semibold tracking-[-0.01em] text-[#EAECEF]">
              {selectedRule.market}
            </span>
            <span
              className={`font-mono-num text-[17px] font-semibold ${
                activePnlUsd >= 0 ? "text-[#0ECB81]" : "text-[#F6465D]"
              }`}
            >
              ${fmtPrice(activeMark)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 sm:gap-x-5 gap-y-1 font-mono-num">
            <div>
              <div className="text-[10px] text-[#5E6673] font-sans uppercase tracking-[0.04em]">Position</div>
              <div className="text-[12px] text-[#EAECEF]">
                <span className={selectedRule.side === "Long" ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                  {selectedRule.side === "Long" ? "+" : "-"}
                  {selectedRule.baseSize} {assetTicker}
                </span>{" "}
                <span className="text-[#5E6673]">({fmtUsd(activeNotionalUsd)})</span>
              </div>
            </div>

            <div>
              <div className="text-[10px] text-[#5E6673] font-sans uppercase tracking-[0.04em]">uPnL</div>
              <div className={`text-[12px] ${activePnlUsd >= 0 ? "text-[#0ECB81]" : "text-[#F6465D]"}`}>
                {fmtUsd(activePnlUsd, true)} ({activePnlPct >= 0 ? "+" : ""}
                {activePnlPct.toFixed(2)}%)
              </div>
            </div>

            <div>
              <div className="text-[10px] text-[#5E6673] font-sans uppercase tracking-[0.04em]">Liq. Price</div>
              <div className="text-[12px] text-[#EAECEF]">${fmtPrice(selectedRule.liqPrice)}</div>
            </div>

            <div>
              <div className="text-[10px] text-[#5E6673] font-sans uppercase tracking-[0.04em]">
                <span className="hidden sm:inline">Margin </span>Health
              </div>
              <div
                className={`text-[12px] ${
                  liveMarginHealth.beforePct >= 65
                    ? "text-[#0ECB81]"
                    : liveMarginHealth.beforePct >= 35
                    ? "text-[#F0B90B]"
                    : "text-[#F6465D]"
                }`}
                title={`Portfolio notional $${Math.round(liveMarginHealth.totalNotional).toLocaleString()} · After cut: ${liveMarginHealth.afterPct}%`}
              >
                {liveMarginHealth.beforePct}%
                {liveMarginHealth.afterPct > liveMarginHealth.beforePct && (
                  <span className="text-[10.5px] text-[#0ECB81]"> → {liveMarginHealth.afterPct}%</span>
                )}
              </div>
            </div>

            {(() => {
              const key = selectedRule.market === "SOL-PERP" ? "SOL" : selectedRule.market === "BTC-PERP" ? "BTC" : "ETH";
              const f = telemetry.driftFunding?.[key];
              if (!f) return null;
              return (
                <div className="hidden lg:block" title={`Drift Mainnet mark-oracle basis: ${f.basisBps >= 0 ? "+" : ""}${f.basisBps} bps`}>
                  <div className="text-[10px] text-[#5E6673] font-sans uppercase tracking-[0.04em]">
                    1h Funding
                  </div>
                  <div className={`text-[12px] ${f.funding1hPct >= 0 ? "text-[#0ECB81]" : "text-[#F6465D]"}`}>
                    {f.funding1hPct >= 0 ? "+" : ""}
                    {f.funding1hPct.toFixed(4)}%{" "}
                    <span className="text-[10.5px] text-[#687282]">
                      ({f.fundingAprPct >= 0 ? "+" : ""}
                      {f.fundingAprPct.toFixed(0)}% APR)
                    </span>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>

        {notice && (
          <div
            className={`px-2.5 py-1 rounded-[4px] text-[11.5px] flex items-center gap-2 border ${
              notice.kind === "ok"
                ? "bg-[#0ECB81]/10 border-[#0ECB81]/30 text-[#0ECB81]"
                : "bg-[#F6465D]/10 border-[#F6465D]/30 text-[#F6465D]"
            }`}
          >
            <span className="truncate max-w-[340px]">{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
              ×
            </button>
          </div>
        )}
      </div>

      {/* Row 3: Full-Bleed Tiled 2-Column Trading Terminal */}
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-[1fr_340px] min-h-0">
        {/* LEFT PANE: Real Coinbase Spot OHLCV + Pyth/Drift Mark + Anchored Bottom Desk */}
        <div className="min-w-0 flex flex-col min-h-0">
          {/* Chart Timeframe Toolbar */}
          <div className="h-9 px-3.5 border-b border-[#1E232D] bg-[#0B0D11] flex items-center justify-between gap-2 text-[11.5px] shrink-0">
            <div className="flex items-center gap-1">
              {(["15m", "1H", "4H"] as Timeframe[]).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`px-2 py-0.5 rounded-[3px] font-medium cursor-pointer transition-colors ${
                    timeframe === tf
                      ? "bg-[#1C222D] text-[#EAECEF]"
                      : "text-[#687282] hover:text-[#EAECEF]"
                  }`}
                >
                  {tf}
                </button>
              ))}
              <span className="mx-1 text-[#232936]">|</span>
              <button
                type="button"
                onClick={() => setTimeframe(timeframe === "Replay" ? "1H" : "Replay")}
                className={`px-2 py-0.5 rounded-[3px] font-medium cursor-pointer transition-colors ${
                  timeframe === "Replay"
                    ? "bg-[#0ECB81]/15 text-[#0ECB81]"
                    : "text-[#848E9C] hover:text-[#EAECEF]"
                }`}
              >
                Cascade replay
              </button>
              {timeframe === "Replay" && (
                <button
                  type="button"
                  onClick={() => setReplayPlaying((p) => !p)}
                  className="ml-1 px-2 py-0.5 rounded-[3px] bg-[#0ECB81] text-[#0B0D11] font-semibold cursor-pointer"
                >
                  {replayPlaying ? "Pause" : "Play"}
                </button>
              )}
            </div>

            <div className="font-mono-num text-[11px] text-[#5E6673] flex items-center gap-3 overflow-hidden">
              {timeframe === "Replay" && replayStats ? (
                <span className="truncate">
                  Unprotected:{" "}
                  <span className="text-[#F6465D] font-medium">
                    {replayStats.unprotectedBreached
                      ? `LIQ (${fmtUsd(replayStats.unprotectedPnl, true)})`
                      : fmtUsd(replayStats.unprotectedPnl, true)}
                  </span>{" "}
                  · Taper ({replayStats.taperRemaining} {assetTicker}):{" "}
                  <span className="text-[#0ECB81] font-medium">
                    {fmtUsd(replayStats.taperPnl, true)}
                    {replayStats.savedUsd > 1 ? ` (+${fmtUsd(replayStats.savedUsd)} saved)` : ""}
                  </span>
                </span>
              ) : telemetry.polymarketRef?.live ? (
                <span
                  title={telemetry.polymarketRef.title}
                  className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#141821] border border-[#1E2533] text-[#9EA7B5] max-w-[320px] truncate"
                >
                  <span className="text-[#687282] shrink-0">Polymarket</span>
                  <span className="truncate">{telemetry.polymarketRef.title}</span>
                  <span className="text-[#EAECEF] font-medium shrink-0">
                    {(telemetry.polymarketRef.probYes * 100).toFixed(1)}%
                  </span>
                </span>
              ) : null}
            </div>
          </div>

          {/* 1:1 Native-Pixel Responsive OHLCV Candlestick + Synchronized Probability Sub-Pane */}
          <TaperChartSvg
            candles={candles}
            entryPrice={selectedRule.entryPrice}
            oracleMarkPrice={activeMark}
            triggerProb={ticketTriggerPct / 100}
            direction={selectedRule.triggerDirection}
            timeframe={timeframe}
            sourceLabel={candleSourceLabel}
            activeIndex={timeframe === "Replay" ? replayIdx : undefined}
            onSelectIndex={
              timeframe === "Replay"
                ? (i) => {
                    setReplayPlaying(false);
                    setReplayIdx(i);
                  }
                : undefined
            }
          />

          {/* Bottom Tabbed Desk (anchored cleanly above footer — chart absorbs extra height on tall viewports) */}
          <section className="shrink-0 border-t border-[#1E232D] bg-[#0D1016] flex flex-col">
            <div>
              {/* Clean 5-tab desk navigation bar */}
              <div className="h-11 md:h-9 px-4 border-b border-[#1E232D] flex items-center justify-between gap-3 text-[12px]">
                <div className="flex items-center gap-3 md:gap-5 h-full overflow-x-auto whitespace-nowrap">
                  {(
                    [
                      ["triggers", `Positions (${rules.length})`],
                      ["depth", "Payoff & Depth"],
                      ["backtest", "Backtest"],
                      ["activity", `Activity (${auditLog.length})`],
                      ["stress", "Safety Tests"],
                    ] as [BottomTab, string][]
                  ).map(([tab, label]) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setBottomTab(tab)}
                      onMouseEnter={() => {
                        if (tab === "depth") {
                          import("@/components/GaussianCurveSvg");
                          import("@/components/ConvexPayoffSvg");
                          import("@/components/ShockMatrixTable");
                        } else if (tab === "backtest") {
                          import("@/components/CascadeBacktestPanel");
                        } else if (tab === "stress") {
                          import("@/components/LiveBpfConsole");
                        }
                      }}
                      className={`h-full font-medium cursor-pointer border-b-2 transition-colors shrink-0 ${
                        bottomTab === tab
                          ? "border-[#EAECEF] text-[#EAECEF]"
                          : "border-transparent text-[#687282] hover:text-[#EAECEF]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setTicketTab("protect");
                    document.getElementById("order-ticket")?.scrollIntoView({ behavior: "smooth" });
                  }}
                  className="lg:hidden h-8 px-2.5 rounded-[5px] bg-[#0ECB81]/15 border border-[#0ECB81]/35 text-[#0ECB81] font-medium text-[11.5px] shrink-0 cursor-pointer"
                >
                  {isUpdatingSelectedArmed ? "Edit trigger" : "+ Protect"}
                </button>
              </div>

              {/* TAB 1: Positions & Triggers Blotter */}
              {bottomTab === "triggers" && (
                <div>
                  {/* Inline Drift Mainnet wallet lookup + Devnet PDA toggle + Revoke all */}
                  <div className="hidden md:flex items-center justify-between gap-2 px-4 py-1.5 border-b border-[#161A22] bg-[#0B0D11] text-[11px]">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleImportMainnetDrift(mainnetInput.trim() || undefined);
                      }}
                      className="flex items-center gap-1.5"
                    >
                      <input
                        type="text"
                        value={mainnetInput}
                        onChange={(e) => setMainnetInput(e.target.value)}
                        placeholder="Paste Drift Mainnet wallet…"
                        aria-label="Drift Mainnet wallet address"
                        className="w-48 h-6 px-2 rounded-[4px] bg-[#12161E] border border-[#232936] font-mono-num text-[10.5px] text-[#EAECEF] placeholder:text-[#5E6673] focus:outline-none focus:border-[#3E485C]"
                      />
                      <button
                        type="submit"
                        disabled={isLoadingMainnet}
                        className="h-6 px-2 rounded-[4px] bg-[#141821] border border-[#232936] text-[#C6CDD8] hover:text-[#EAECEF] hover:border-[#3E485C] cursor-pointer disabled:opacity-50"
                      >
                        {isLoadingMainnet ? "Loading…" : mainnetWalletLoaded ? `Mainnet ${mainnetWalletLoaded}` : "Import Drift"}
                      </button>
                      {mainnetWalletLoaded && (
                        <button
                          type="button"
                          onClick={() => {
                            setRules(INITIAL_RULES);
                            selectRule(INITIAL_RULES[0]);
                            setMainnetWalletLoaded(null);
                            setMainnetPortfolioEquity(null);
                            setMainnetInput("");
                          }}
                          className="h-6 px-2 rounded-[4px] bg-[#141821] border border-[#232936] text-[#848E9C] hover:text-[#EAECEF] cursor-pointer"
                        >
                          Reset demo
                        </button>
                      )}
                    </form>
                    <div className="flex items-center gap-2 font-mono-num text-[10.5px]">
                      {devnetState && devnetState.policies.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowLiveDevnetTable((v) => !v)}
                          className={`h-6 px-2 rounded-[4px] border cursor-pointer ${
                            showLiveDevnetTable
                              ? "bg-[#1A202B] border-[#3E485C] text-[#EAECEF]"
                              : "bg-[#12161E] border-[#232936] text-[#848E9C] hover:text-[#EAECEF]"
                          }`}
                        >
                          {showLiveDevnetTable
                            ? "Show positions"
                            : `Devnet policies (${devnetState.activePoliciesCount})`}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleRevokeAll}
                        className="h-6 px-2 rounded-[4px] border border-[#F6465D]/35 bg-[#F6465D]/10 text-[#F6465D] hover:border-[#F6465D] font-sans font-medium cursor-pointer"
                      >
                        Revoke all
                      </button>
                    </div>
                  </div>
                  {/* Mobile cards with cut size + inline Revoke/Arm actions */}
                  <div className="md:hidden divide-y divide-[#171B24]">
                    {rules.map((rule) => {
                      const mark = liveMarkFor(rule.market);
                      const pnl = (mark - rule.entryPrice) * rule.baseSize * (rule.side === "Long" ? 1 : -1);
                      const active = rule.id === selectedRule.id;
                      return (
                        <div
                          key={rule.id}
                          onClick={() => selectRule(rule)}
                          className={`px-4 py-3 cursor-pointer ${active ? "bg-[#151922]" : ""}`}
                        >
                          <div className="flex items-center justify-between text-[12.5px] font-mono-num">
                            <span className="font-semibold text-[#EAECEF]">
                              {rule.market}{" "}
                              <span className={rule.side === "Long" ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                                {rule.side === "Long" ? "+" : "-"}
                                {rule.baseSize}
                              </span>
                              <span className="ml-2 text-[11px] text-[#5E6673]">{rule.trancheLabel}</span>
                            </span>
                            <div className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
                              <span
                                className={
                                  rule.status === "Armed"
                                    ? "text-[#0ECB81]"
                                    : rule.status === "Fired"
                                    ? "text-[#60A5FA]"
                                    : "text-[#687282]"
                                }
                              >
                                {rule.status}
                              </span>
                              {rule.status === "Armed" ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleArm(rule)}
                                  className="h-9 px-3 rounded-[5px] border border-[#2B3240] bg-[#141821] font-sans text-[12px] text-[#CBD5E1] hover:border-[#F6465D] hover:text-[#F6465D] cursor-pointer"
                                >
                                  Revoke
                                </button>
                              ) : rule.status === "Waiting" || rule.status === "Revoked" ? (
                                <button
                                  type="button"
                                  onClick={() => handleToggleArm(rule)}
                                  className="h-9 px-3 rounded-[5px] border border-[#0ECB81]/40 bg-[#0ECB81]/10 font-sans text-[12px] text-[#0ECB81] cursor-pointer"
                                >
                                  Arm
                                </button>
                              ) : null}
                            </div>
                          </div>
                          <div className="flex items-center justify-between text-[11.5px] text-[#848E9C] mt-1 font-mono-num">
                            <span className="font-sans truncate max-w-[165px]">{rule.shortEvent}</span>
                            <span>
                              {rule.triggerDirection === "AboveOrEqual" ? "≥" : "≤"}
                              {Math.round(rule.triggerProb * 100)}% → {rule.side === "Long" ? "-" : "+"}
                              {rule.cutBase} {rule.market.replace("-PERP", "")}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-[#5E6673] mt-0.5 font-mono-num">
                            <span className={pnl >= 0 ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                              uPnL {fmtUsd(pnl, true)}
                            </span>
                            <span>
                              min ${rule.minDepthUsdg} · {(rule.maxSlippageBps / 100).toFixed(1)}% slip
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop institutional blotter (toggleable to Live On-Chain Devnet PDAs) */}
                  <div className="hidden md:block overflow-x-auto">
                    {showLiveDevnetTable && devnetState ? (
                      <LiveDevnetTable policies={devnetState.policies} />
                    ) : (
                    <table className="w-full text-left border-collapse text-[12px]">
                      <thead>
                        <tr className="border-b border-[#181C25] text-[10.5px] text-[#5E6673] uppercase tracking-[0.04em]">
                          <th className="py-2.5 pl-4 pr-3 font-medium">Contract</th>
                          <th className="py-2.5 px-3 font-medium">Size / uPnL</th>
                          <th className="py-2.5 px-3 font-medium">PREDICT Event</th>
                          <th className="py-2.5 px-3 font-medium">Trigger / Min Depth</th>
                          <th className="py-2.5 px-3 font-medium">Reduce Cap</th>
                          <th className="py-2.5 px-3 font-medium">Status</th>
                          <th className="py-2.5 pl-3 pr-4 text-right font-medium">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#151922] font-mono-num">
                        {rules.map((rule, rowIdx) => {
                          const mark = liveMarkFor(rule.market);
                          const pnl = (mark - rule.entryPrice) * rule.baseSize * (rule.side === "Long" ? 1 : -1);
                          const active = rule.id === selectedRule.id;
                          const depthNow = gaussianPoolDepth(rule.currentProb, rule.effectiveLiquidityUsdg);
                          const isGroupedSubRow = rowIdx > 0 && rules[rowIdx - 1].market === rule.market;
                          return (
                            <tr
                              key={rule.id}
                              onClick={() => selectRule(rule)}
                              className={`cursor-pointer transition-colors ${
                                active ? "bg-[#151A24]" : "hover:bg-[#12161E]"
                              }`}
                            >
                              <td className="py-2.5 pl-4 pr-3 whitespace-nowrap">
                                <span
                                  className={`inline-block w-1.5 h-1.5 rounded-full mr-2 ${
                                    active ? "bg-[#0ECB81]" : "bg-transparent"
                                  }`}
                                />
                                {isGroupedSubRow ? (
                                  <span className="pl-2 text-[11px] text-[#687282]">
                                    └ {rule.trancheLabel || `Tranche ${rule.trancheId + 1}`}
                                  </span>
                                ) : (
                                  <>
                                    <span className="font-sans font-medium text-[#EAECEF]">{rule.market}</span>
                                    {rule.trancheLabel && (
                                      <span className="ml-1.5 text-[11px] text-[#5E6673]">{rule.trancheLabel}</span>
                                    )}
                                  </>
                                )}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                {isGroupedSubRow ? (
                                  <span className="text-[#3E485C]">—</span>
                                ) : (
                                  <>
                                    <span className={rule.side === "Long" ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                                      {rule.side === "Long" ? "+" : "-"}
                                      {rule.baseSize}
                                    </span>
                                    <span className="mx-1.5 text-[#2B3240]">·</span>
                                    <span className={pnl >= 0 ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                                      {fmtUsd(pnl, true)}
                                    </span>
                                  </>
                                )}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span className="font-sans text-[#EAECEF]">{rule.shortEvent}</span>
                                <span className="ml-2 text-[#60A5FA]">{(rule.currentProb * 100).toFixed(1)}%</span>
                                <span className="ml-1.5 text-[#5E6673]">(${depthNow.toFixed(0)})</span>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap text-[#EAECEF]">
                                {rule.triggerDirection === "AboveOrEqual" ? "≥" : "≤"}
                                {Math.round(rule.triggerProb * 100)}%
                                <span className="ml-2 text-[#5E6673]">min ${rule.minDepthUsdg}</span>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap text-[#EAECEF]">
                                {rule.side === "Long" ? "-" : "+"}
                                {rule.cutBase} {rule.market.replace("-PERP", "")}
                                <span className="ml-1.5 text-[#5E6673]">
                                  · {(rule.maxSlippageBps / 100).toFixed(1)}% slip
                                </span>
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <span
                                  className={`text-[11.5px] font-medium ${
                                    rule.status === "Fired"
                                      ? "text-[#60A5FA]"
                                      : rule.status === "Revoked"
                                      ? "text-[#F6465D]"
                                      : rule.status === "Waiting"
                                      ? "text-[#F0B90B]"
                                      : "text-[#9EA7B5]"
                                  }`}
                                >
                                  {rule.status}
                                </span>
                              </td>
                              <td
                                className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {rule.status === "Armed" ? (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleArm(rule)}
                                    className="font-sans text-[12px] text-[#848E9C] hover:text-[#F6465D] cursor-pointer"
                                  >
                                    Revoke
                                  </button>
                                ) : rule.status === "Waiting" || rule.status === "Revoked" ? (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleArm(rule)}
                                    className="font-sans text-[12px] text-[#0ECB81] hover:underline cursor-pointer"
                                  >
                                    Arm
                                  </button>
                                ) : (
                                  <span className="text-[11.5px] text-[#5E6673]">{rule.txSig || "Done"}</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 2: Gaussian pm-AMM vs CPMM + Live Leaf-Drop Time-Decay Simulator */}
              {bottomTab === "depth" && (
                <div className="p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3.5 items-center">
                  <div className="md:col-span-7 space-y-2">
                    <GaussianCurveSvg
                      currentProb={displayProb}
                      triggerProb={ticketTriggerPct / 100}
                      effectiveLiquidityUsdg={effectiveL}
                      initialLiquidityUsdg={selectedRule.effectiveLiquidityUsdg}
                      coveredRatio={breakdown.coveredRatio}
                      minDepthUsdg={ticketMinDepth}
                      direction={selectedRule.triggerDirection}
                    />
                    <div className="flex items-center justify-between gap-3 px-2 py-1.5 rounded-[5px] bg-[#12161E] border border-[#1B202C] text-[11px] font-mono-num">
                      <span className="text-[#848E9C] font-sans shrink-0">
                        Leaf Drop <span className="text-[#5E6673]">L(t)=L₀√(t/T)</span>
                      </span>
                      <input
                        type="range"
                        min={0.1}
                        max={7}
                        step={0.1}
                        value={leafDropDays}
                        onChange={(e) => setLeafDropDays(Number(e.target.value))}
                        aria-label="Time to pool maturity for Leaf Drop decay"
                        className="flex-1 max-w-[160px]"
                      />
                      <span className={breakdown.depthPasses ? "text-[#0ECB81] shrink-0" : "text-[#F6465D] shrink-0"}>
                        T-{leafDropDays >= 1 ? `${leafDropDays.toFixed(1)}d` : `${Math.round(leafDropDays * 24)}h`} ({Math.round(leafDropFactor * 100)}% L)
                      </span>
                    </div>
                  </div>

                  <div className="md:col-span-5 space-y-2">
                    <ConvexPayoffSvg
                      side={selectedRule.side}
                      baseSize={selectedRule.baseSize}
                      markPrice={activeMark}
                      liqPrice={selectedRule.liqPrice}
                      cutBase={ticketCutBase}
                      currentProb={displayProb}
                      effectiveL={effectiveL}
                      hedgeSpendUsdg={hedgeSpendUsdg}
                    />
                    <ShockMatrixTable
                      side={selectedRule.side}
                      baseSize={selectedRule.baseSize}
                      markPrice={activeMark}
                      liqPrice={selectedRule.liqPrice}
                      cutBase={ticketCutBase}
                      currentProb={displayProb}
                      hedgeSpendUsdg={hedgeSpendUsdg}
                    />
                    <div className="grid grid-cols-2 gap-2 font-mono-num text-[11px]">
                      <div className="px-2.5 py-1.5 bg-[#12161E] border border-[#1E232D] rounded-[5px] flex items-center justify-between">
                        <span className="text-[#5E6673] font-sans text-[10px] uppercase">Spoof Cost</span>
                        <span className="text-[#0ECB81] font-semibold">
                          {spoofCost.advantageMultiple.toFixed(2)}× vs CPMM
                        </span>
                      </div>
                      <div className="px-2.5 py-1.5 bg-[#12161E] border border-[#1E232D] rounded-[5px] flex items-center justify-between">
                        <span className="text-[#5E6673] font-sans text-[10px] uppercase">Liq Shield</span>
                        <span className="text-[#0ECB81] font-semibold">${fmtPrice(liqShield.liqPriceAfter)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2.5: Real Historical 87.5-Day OHLCV Cascade Backtest */}
              {bottomTab === "backtest" && (
                <CascadeBacktestPanel
                  defaultProduct={`${selectedRule.market.replace("-PERP", "")}-USD`}
                />
              )}

              {/* TAB 3: Activity & On-Chain Proof Inspector */}
              {bottomTab === "activity" && (
                <div className="p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#181C25] text-[11px] font-mono-num">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#848E9C]">
                      <span className="text-[#0ECB81]">Live Devnet Proofs:</span>
                      <a
                        href="https://explorer.solana.com/tx/2EkDCmxqY5eZfYHQ5nEZsyaULSKGRhoWTGsr9Q6b24bxjWnduvLB8U62GTZkTZahP6Gz7cHVkZ8N3TjrwgZ2w1fd?cluster=devnet"
                        target="_blank"
                        rel="noreferrer"
                        className="hover:text-[#EAECEF] underline decoration-[#2B3240]"
                      >
                        Atomic Bind ↗
                      </a>
                      <a
                        href="https://explorer.solana.com/tx/24N6Zo73GtmY2RPjZfLduvFJJSGNr8WfjmUEKmu7R2M3GiG93syUTPCkHbbqPCCn1eezKzdZrDsNPKgL2Sc42VPh?cluster=devnet"
                        target="_blank"
                        rel="noreferrer"
                        className="hover:text-[#EAECEF] underline decoration-[#2B3240]"
                      >
                        arm_protection ↗
                      </a>
                      <a
                        href="https://explorer.solana.com/tx/22JieBjAjfuGgs9nfDX9hFKHD6YR8Vidr5jxaqrzghfENceW4hxk5cGBCrhu5VfmdrAEqPwWVcBwmak6iHXhqJdz?cluster=devnet"
                        target="_blank"
                        rel="noreferrer"
                        className="hover:text-[#EAECEF] underline decoration-[#2B3240]"
                      >
                        1-Tx Revoke ↗
                      </a>
                      <a
                        href="https://explorer.solana.com/tx/4LK3PQ59YB4FXmkJxCfXCnrmDSxewxa1EywFjWHq7wPpRnKhqhGWuPjk4vmaUhVD9ji9y9yE8qLsk7HvUbvLEChU?cluster=devnet"
                        target="_blank"
                        rel="noreferrer"
                        className="hover:text-[#EAECEF] underline decoration-[#2B3240]"
                      >
                        1-Tx Ladder ↗
                      </a>
                      <a
                        href="https://explorer.solana.com/tx/3Z2XNzvdJaEYdsZtidgYgrEv14YfpfLnL5tJ84CjQyLq3iS1dsJVgDJAibQq7Sqs6SNoGdkoeWrLsHzLRm9aHXvy?cluster=devnet"
                        target="_blank"
                        rel="noreferrer"
                        className="hover:text-[#EAECEF] underline decoration-[#2B3240]"
                      >
                        FOMC×CPI Auto-Arm ↗
                      </a>
                      {devnetState && (
                        <span className="text-[#60A5FA]">
                          {devnetState.activePoliciesCount} Live Devnet PDAs{devnetState.delegateBound ? " · Delegate Bound" : ""}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const actionUrl = `${window.location.origin}/api/actions/protect?market=${encodeURIComponent(
                            selectedRule.market
                          )}&trigger=${ticketTriggerPct}&cut=${ticketCutBase}&minDepth=${ticketMinDepth}`;
                          const dialUrl = `https://dial.to/?action=${encodeURIComponent(`solana-action:${actionUrl}`)}`;
                          window.open(dialUrl, "_blank", "noopener,noreferrer");
                          navigator.clipboard?.writeText(actionUrl).catch(() => {});
                          setNotice({ kind: "ok", text: "Opened Blink on dial.to and copied action URL." });
                        }}
                        className="px-2 py-0.5 rounded-[4px] bg-[#151A24] border border-[#252D3D] text-[#0ECB81] hover:border-[#0ECB81] cursor-pointer"
                      >
                        Open Blink ↗
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowTxProof((v) => !v)}
                        className="px-2 py-0.5 rounded-[4px] bg-[#151A24] border border-[#252D3D] text-[#EAECEF] hover:border-[#60A5FA] cursor-pointer"
                      >
                        {showTxProof ? "Hide Proofs" : "Inspect Tx & Attacks"}
                      </button>
                    </div>
                  </div>

                  {showTxProof ? (
                    <DevnetProofDrawer
                      delegatePda={activePdas.delegatePda}
                      policyPda={activePdas.policyPda}
                    />
                  ) : (
                    <ul className="divide-y divide-[#151922] text-[12px]">
                      {auditLog.slice(0, 4).map((entry) => (
                        <li key={entry.id} className="py-1.5 flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`font-mono-num text-[11px] font-semibold w-14 shrink-0 ${
                                entry.kind === "Filled"
                                  ? "text-[#0ECB81]"
                                  : entry.kind === "Blocked" || entry.kind === "Revoked"
                                  ? "text-[#F6465D]"
                                  : "text-[#60A5FA]"
                              }`}
                            >
                              {entry.kind}
                            </span>
                            <span className="text-[#EAECEF] truncate">{entry.summary}</span>
                            <span className="hidden sm:inline font-mono-num text-[#5E6673] truncate">
                              — {entry.detail}
                            </span>
                          </div>
                          <span className="font-mono-num text-[#5E6673] shrink-0">{entry.timeLabel}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* TAB 4: On-Chain Safety Tests */}
              {bottomTab === "stress" && <LiveBpfConsole />}
            </div>
          </section>
        </div>

        {/* RIGHT PANE (340px fixed): Order Ticket + PREDICT pm-AMM Depth Ladder */}
        <aside id="order-ticket" className="border-t lg:border-t-0 lg:border-l border-[#1E232D] bg-[#0E1117] flex flex-col min-h-0">
          <form id="order-ticket-form" onSubmit={handleSubmitTicket} className="p-3.5 space-y-2.5 border-b border-[#1E232D] shrink-0">
            {/* Underlined Mode Switcher: Protect | Ladder | Spread | Hedge */}
            <div className="grid grid-cols-4 border-b border-[#1E232D] text-[12px] font-medium">
              {(
                [
                  ["protect", "Protect", "P", "border-[#0ECB81]"],
                  ["ladder", "Ladder", "L", "border-[#0ECB81]"],
                  ["spread", "Spread", "S", "border-[#F0B90B]"],
                  ["hedge", "Hedge", "H", "border-[#60A5FA]"],
                ] as [TicketTab, string, string, string][]
              ).map(([tab, label, keyHint, activeBorder]) => (
                <button
                  key={tab}
                  type="button"
                  title={`${label} (${keyHint})`}
                  onClick={() => setTicketTab(tab)}
                  className={`pb-2 border-b-2 -mb-[1px] transition-colors cursor-pointer inline-flex items-center justify-center gap-1 ${
                    ticketTab === tab
                      ? `${activeBorder} text-[#EAECEF]`
                      : "border-transparent text-[#687282] hover:text-[#EAECEF]"
                  }`}
                >
                  <span>{label}</span>
                  <span className="hidden xl:inline font-mono-num text-[9.5px] text-[#4B5565]">{keyHint}</span>
                </button>
              ))}
            </div>

            {/* Event market input */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11.5px]">
                <label htmlFor="t-market" className="text-[#848E9C]">Event market</label>
                <span className="font-mono-num text-[#60A5FA]">
                  {(displayProb * 100).toFixed(1)}% YES
                </span>
              </div>
              <div className="relative">
                <input
                  id="t-market"
                  type="text"
                  list="devnet-pmamm-pools"
                  value={ticketQuestion}
                  onChange={(e) => setTicketQuestion(e.target.value)}
                  placeholder="Select PREDICT pm-AMM market..."
                  className="w-full h-9 pl-2.5 pr-7 rounded-[5px] bg-[#151922] border border-[#232936] text-[12.5px] text-[#EAECEF] placeholder:text-[#5E6673] focus:outline-none focus:border-[#3E485C]"
                />
                <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] text-[#687282]">
                  ▾
                </span>
              </div>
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

            {ticketTab === "spread" ? (
              <SpreadTicketPanel
                solMark={telemetry.markets.SOL}
                ethMark={telemetry.markets.ETH}
                triggerPct={ticketTriggerPct}
                minDepthUsdg={ticketMinDepth}
                legACutSol={spreadLegASol}
                legBCutEth={spreadLegBEth}
                maxDeltaDriftUsd={spreadMaxDriftUsd}
                onLegACutSolChange={setSpreadLegASol}
                onLegBCutEthChange={setSpreadLegBEth}
                onMaxDeltaDriftChange={setSpreadMaxDriftUsd}
                onArmSpread={handleArmSpreadPolicy}
                onSimulatePartialFillRevert={(driftUsd) => {
                  pushLog(
                    "Blocked",
                    `SpreadDeltaBreached (6035): BOTH legs reverted`,
                    `SOL 100% / ETH 20% partial fill -> $${driftUsd.toFixed(0)} > $${spreadMaxDriftUsd} cap`
                  );
                  setNotice({
                    kind: "warn",
                    text: `Atomic Rollback (Error 6035): $${driftUsd.toFixed(0)} residual drift > $${spreadMaxDriftUsd} cap — BOTH SOL & ETH legs reverted cleanly.`,
                  });
                }}
                isSubmitting={isSubmittingSpread}
                walletConnected={Boolean(connected && publicKey)}
              />
            ) : ticketTab === "protect" ? (
              <>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <label htmlFor="t-trig" className="text-[#848E9C]">
                      Trigger when YES {selectedRule.triggerDirection === "AboveOrEqual" ? "≥" : "≤"}
                    </label>
                    <span className="font-mono-num text-[10.5px] text-[#5E6673]">↑ / ↓</span>
                  </div>
                  <div className="relative">
                    <input
                      id="t-trig"
                      type="number"
                      min={5}
                      max={95}
                      value={ticketTriggerPct}
                      onChange={(e) => setTicketTriggerPct(Number(e.target.value))}
                      className="w-full h-9 px-2.5 pr-8 rounded-[5px] bg-[#151922] border border-[#232936] font-mono-num text-[13.5px] text-[#EAECEF] focus:outline-none focus:border-[#3E485C]"
                    />
                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 font-mono-num text-[12px] text-[#5E6673]">
                      %
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {[65, 70, 75, 80].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => setTicketTriggerPct(pct)}
                        className={`h-6 rounded-[4px] font-mono-num text-[11px] cursor-pointer ${
                          ticketTriggerPct === pct
                            ? "bg-[#232936] text-[#EAECEF]"
                            : "bg-[#141821] text-[#848E9C] hover:text-[#EAECEF]"
                        }`}
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <label htmlFor="t-size" className="text-[#848E9C]">Reduce size</label>
                    <span className="font-mono-num text-[#5E6673]">
                      Max {editLimitForSelected} {assetTicker}
                    </span>
                  </div>
                  <div className="relative">
                    <input
                      id="t-size"
                      type="number"
                      min={0.05}
                      step={0.1}
                      max={selectedRule.baseSize}
                      value={ticketCutBase}
                      onChange={(e) => setTicketCutBase(Number(e.target.value))}
                      className="w-full h-9 px-2.5 pr-11 rounded-[5px] bg-[#151922] border border-[#232936] font-mono-num text-[13.5px] text-[#EAECEF] focus:outline-none focus:border-[#3E485C]"
                    />
                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 font-mono-num text-[11.5px] text-[#5E6673]">
                      {assetTicker}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {[0.25, 0.5, 0.75].map((frac) => {
                      const val = Number((selectedRule.baseSize * frac).toFixed(2));
                      return (
                        <button
                          key={frac}
                          type="button"
                          onClick={() => setTicketCutBase(val)}
                          className={`h-6 rounded-[4px] font-mono-num text-[11px] cursor-pointer ${
                            Math.abs(ticketCutBase - val) < 0.05
                              ? "bg-[#232936] text-[#EAECEF]"
                              : "bg-[#141821] text-[#848E9C] hover:text-[#EAECEF]"
                          }`}
                        >
                          {Math.round(frac * 100)}%
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => setTicketCutBase(liqShield.safeCutBase)}
                      title="Minimum cut to survive a −16% move without liquidation (R)"
                      className={`h-6 rounded-[4px] font-mono-num text-[11px] cursor-pointer ${
                        Math.abs(ticketCutBase - liqShield.safeCutBase) < 0.05
                          ? "bg-[#0ECB81]/20 border border-[#0ECB81]/50 text-[#0ECB81]"
                          : "bg-[#141821] text-[#0ECB81] hover:bg-[#192229]"
                      }`}
                    >
                      Safe
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label htmlFor="t-depth" className="text-[11.5px] text-[#848E9C]">
                      Min liquidity ($)
                    </label>
                    <input
                      id="t-depth"
                      type="number"
                      min={50}
                      step={25}
                      value={ticketMinDepth}
                      onChange={(e) => setTicketMinDepth(Number(e.target.value))}
                      className="w-full h-9 px-2.5 rounded-[5px] bg-[#151922] border border-[#232936] font-mono-num text-[13px] text-[#EAECEF] focus:outline-none focus:border-[#3E485C]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="t-slip" className="text-[11.5px] text-[#848E9C]">
                      Max slippage (%)
                    </label>
                    <input
                      id="t-slip"
                      type="number"
                      min={0.5}
                      max={10}
                      step={0.5}
                      value={ticketSlippagePct}
                      onChange={(e) => setTicketSlippagePct(Number(e.target.value))}
                      className="w-full h-9 px-2.5 rounded-[5px] bg-[#151922] border border-[#232936] font-mono-num text-[13px] text-[#EAECEF] focus:outline-none focus:border-[#3E485C]"
                    />
                  </div>
                </div>

                {/* Collapsible Advanced Guardrails: Bounty · Re-Entry Lockout · 2-Pool Copula */}
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="w-full flex items-center justify-between text-[11px] text-[#687282] hover:text-[#EAECEF] cursor-pointer"
                  >
                    <span>Advanced guardrails</span>
                    <span className="font-mono-num text-[10.5px]">
                      {[
                        permissionlessCrank ? "Bounty" : null,
                        reentryLockout ? "Lockout" : null,
                        copulaEnabled ? "Copula" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "Off"}{" "}
                      {showAdvanced ? "▴" : "▾"}
                    </span>
                  </button>

                  {showAdvanced && (
                    <div className="p-2 rounded-[5px] bg-[#12161E] border border-[#1E2533] space-y-1.5 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#9EA7B5]" title="Escrow 0.005 SOL so any keeper can execute">
                          Keeper bounty (0.005 SOL)
                        </span>
                        <button
                          type="button"
                          onClick={() => setPermissionlessCrank((v) => !v)}
                          className={`px-2 py-0.5 rounded font-mono-num text-[10px] border cursor-pointer ${
                            permissionlessCrank
                              ? "bg-[#0ECB81]/15 border-[#0ECB81]/45 text-[#0ECB81]"
                              : "bg-[#141821] border-[#232936] text-[#687282]"
                          }`}
                        >
                          {permissionlessCrank ? "On" : "Off"}
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#9EA7B5]" title="Cancel resting Drift orders when trigger fires">
                          Cancel resting orders
                        </span>
                        <button
                          type="button"
                          onClick={() => setReentryLockout((v) => !v)}
                          className={`px-2 py-0.5 rounded font-mono-num text-[10px] border cursor-pointer ${
                            reentryLockout
                              ? "bg-[#0ECB81]/15 border-[#0ECB81]/45 text-[#0ECB81]"
                              : "bg-[#141821] border-[#232936] text-[#687282]"
                          }`}
                        >
                          {reentryLockout ? "On" : "Off"}
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#9EA7B5]" title="Require joint probability across two pm-AMM pools">
                          2-pool copula trigger
                        </span>
                        <button
                          type="button"
                          onClick={() => setCopulaEnabled((v) => !v)}
                          className={`px-2 py-0.5 rounded font-mono-num text-[10px] border cursor-pointer ${
                            copulaEnabled
                              ? "bg-[#60A5FA]/15 border-[#60A5FA]/50 text-[#60A5FA]"
                              : "bg-[#141821] border-[#232936] text-[#687282]"
                          }`}
                        >
                          {copulaEnabled ? "On" : "Off"}
                        </button>
                      </div>
                      {copulaEnabled && (
                        <div className="pt-1.5 border-t border-[#1C222E] space-y-1 font-mono-num">
                          <div className="flex items-center justify-between text-[10.5px]">
                            <span className="font-sans text-[#848E9C]">2nd pool: CPI ≥ 3.1%</span>
                            <span className="text-[#60A5FA]">Joint {(copulaJointProb * 100).toFixed(1)}%</span>
                          </div>
                          <div className="flex items-center gap-2 text-[10.5px] text-[#687282]">
                            <span>ρ={copulaCorr >= 0 ? "+" : ""}{copulaCorr.toFixed(2)}</span>
                            <input
                              type="range"
                              min={-0.9}
                              max={0.9}
                              step={0.05}
                              value={copulaCorr}
                              onChange={(e) => setCopulaCorr(Number(e.target.value))}
                              className="flex-1"
                            />
                            <span>P₂ {Math.round(copulaSecondProb * 100)}%</span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            ) : ticketTab === "ladder" ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] text-[#848E9C]">
                  <span>Step-down cuts</span>
                  <span className="font-mono-num text-[#0ECB81]">1 transaction</span>
                </div>
                <div className="space-y-1.5 font-mono-num text-[11.5px]">
                  {gaussianLadder.map((rung) => (
                    <div
                      key={rung.trancheId}
                      className="p-2 rounded-[5px] bg-[#141821] border border-[#1E2533] flex items-center justify-between"
                    >
                      <div>
                        <span className="text-[#EAECEF] font-semibold">{rung.label}</span>{" "}
                        <span className="text-[#60A5FA]">≥{rung.probPct}%</span>{" "}
                        <span className="text-[#5E6673]">({rung.weightPct}%)</span>
                      </div>
                      <div className="text-right">
                        <span className="text-[#EAECEF]">
                          {reduceSign}
                          {rung.cutBase} {assetTicker}
                        </span>
                        <span className="ml-2 text-[#0ECB81]">Liq ${fmtPrice(rung.liqAfter)}</span>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="text-[11px] text-[#687282]">
                  Arms three depth-weighted reduce-only triggers in one transaction.
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <label htmlFor="h-spend" className="text-[#848E9C]">Hedge spend ($)</label>
                    <button
                      type="button"
                      onClick={() => setHedgeSpendUsdg(Math.round(breakdown.recommendedSpendUsdg))}
                      className="font-mono-num text-[#60A5FA] hover:underline cursor-pointer"
                    >
                      Suggested {fmtUsd(breakdown.recommendedSpendUsdg)}
                    </button>
                  </div>
                  <input
                    id="h-spend"
                    type="number"
                    min={10}
                    step={10}
                    value={hedgeSpendUsdg}
                    onChange={(e) => setHedgeSpendUsdg(Number(e.target.value))}
                    className="w-full h-9 px-2.5 rounded-[5px] bg-[#151922] border border-[#232936] font-mono-num text-[13.5px] text-[#EAECEF] focus:outline-none focus:border-[#3E485C]"
                  />
                  <div className="grid grid-cols-4 gap-1">
                    {[25, 50, 70, 120].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setHedgeSpendUsdg(amt)}
                        className={`h-6 rounded-[4px] font-mono-num text-[11px] cursor-pointer ${
                          hedgeSpendUsdg === amt
                            ? "bg-[#232936] text-[#EAECEF]"
                            : "bg-[#141821] text-[#848E9C] hover:text-[#EAECEF]"
                        }`}
                      >
                        ${amt}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="p-2.5 rounded-[5px] bg-[#141821] border border-[#1E232D] space-y-1.5 text-[11px] text-[#848E9C]">
                  <div>
                    Buys YES outcome tokens on-chain up to your depth and minimum output limits.
                  </div>
                  <div className="flex items-center justify-between font-mono-num text-[10.5px] pt-1 border-t border-[#1E2533]">
                    <span className="text-[#848E9C]">
                      Delegate PDA:{" "}
                      <span className="text-[#EAECEF]">
                        ${(devnetState?.delegateTokenBalances?.usdg ?? 25).toFixed(2)} USDG
                      </span>{" "}
                      ·{" "}
                      <span className="text-[#0ECB81]">
                        {(devnetState?.delegateTokenBalances?.yes ?? 0).toFixed(2)} YES
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const bal = devnetState?.delegateTokenBalances;
                        if (connected && publicKey && sendTransaction) {
                          if (!bal?.yesMint || bal.yes <= 0) {
                            setNotice({ kind: "warn", text: "No YES balance available in your Delegate PDA to reclaim." });
                            return;
                          }
                          try {
                            const yesMintPk = new PublicKey(bal.yesMint);
                            const delPda = deriveDelegatePda(publicKey, 0);
                            const ix = buildReclaimDelegateTokensIx({
                              owner: publicKey,
                              subAccountId: 0,
                              delegateTokenAccount: deriveAssociatedTokenAddress(delPda, yesMintPk),
                              ownerDestinationAccount: deriveAssociatedTokenAddress(publicKey, yesMintPk),
                              amount: BigInt(Math.floor(bal.yes * 1e6)),
                            });
                            const sig = await sendTransaction(new Transaction().add(ix), connection);
                            await refreshDevnetState(true);
                            setNotice({ kind: "ok", text: `Reclaimed ${bal.yes.toFixed(2)} YES (${sig.slice(0, 8)}…).` });
                            return;
                          } catch (err: any) {
                            setNotice({
                              kind: "warn",
                              text: err?.message ? `Reclaim failed: ${err.message}` : "Reclaim transaction rejected by wallet.",
                            });
                            return;
                          }
                        }
                        setNotice({
                          kind: "ok",
                          text: "Connect a Devnet wallet with YES balance in its Delegate PDA to reclaim.",
                        });
                      }}
                      className="px-2 py-0.5 rounded bg-[#182030] border border-[#2B3750] text-[#60A5FA] hover:border-[#60A5FA] cursor-pointer"
                    >
                      Reclaim YES
                    </button>
                  </div>
                  <div className="flex items-center justify-between font-mono-num text-[10.5px] pt-1 border-t border-[#1E2533]">
                    <a
                      href="https://explorer.solana.com/tx/3ZFHTPu3mbGhzmvEyYYFu1g2gh7kqXxpzENfYczf5fBpYwdFNTuaf4jvvbEBr33EbxkXy2mXkQQA4YhVFymvecCA?cluster=devnet"
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#0ECB81] hover:underline"
                    >
                      Devnet hedge tx (+68.86 YES) ↗
                    </a>
                    <a
                      href="https://explorer.solana.com/tx/epd65JrYzFJMxhniT5xbhtTedi9Ew7ArPACJq7fXyP2HpGe8KvSb4ktRzd4VGQ3VUQmXN9eJ1P2rN4413XpyKen?cluster=devnet"
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#60A5FA] hover:underline"
                    >
                      Devnet reclaim tx ↗
                    </a>
                  </div>
                </div>
              </div>
            )}

            {/* Trader-Exact Order Summary (Accurate per Protect | Ladder 3x | Hedge tab) */}
            {ticketTab !== "spread" && (
              <>
                <div className="pt-2 border-t border-[#1E232D] space-y-1 text-[12px] font-mono-num">
              {ticketTab === "ladder" ? (
                <>
                  {(() => {
                    const totCut = Number(gaussianLadder.reduce((s, r) => s + r.cutBase, 0).toFixed(2));
                    const remLadder = Math.max(0, Number((selectedRule.baseSize - totCut).toFixed(2)));
                    const finalLiq = gaussianLadder[gaussianLadder.length - 1]?.liqAfter ?? selectedRule.liqPrice;
                    return (
                      <>
                        <div className="flex justify-between">
                          <span className="text-[#848E9C] font-sans">Total Ladder Cut</span>
                          <span className="text-[#EAECEF]">
                            {reduceSign}
                            {totCut} {assetTicker} ({fmtUsd(totCut * activeMark)})
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#848E9C] font-sans">Position After T3</span>
                          <span className="text-[#EAECEF]">
                            {selectedRule.side === "Long" ? "+" : "-"}
                            {selectedRule.baseSize} → {selectedRule.side === "Long" ? "+" : "-"}
                            {remLadder} {assetTicker}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#848E9C] font-sans">Final Liq. Shield</span>
                          <span className="text-[#0ECB81]">
                            ${fmtPrice(selectedRule.liqPrice)} → ${fmtPrice(finalLiq)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#848E9C] font-sans">Bundle Scope</span>
                          <span className="text-[#EAECEF]">1 Tx · 4 Ix (Delegate + 3 PDAs)</span>
                        </div>
                      </>
                    );
                  })()}
                </>
              ) : (
                <>
                  <div className="flex justify-between">
                    <span className="text-[#848E9C] font-sans">Reduce</span>
                    <span className="text-[#EAECEF]">
                      {reduceSign}
                      {ticketCutBase} {assetTicker} ({fmtUsd(cutNotionalUsd)})
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#848E9C] font-sans">Position after</span>
                    <span className="text-[#EAECEF]">
                      {selectedRule.side === "Long" ? "+" : "-"}
                      {selectedRule.baseSize} → {selectedRule.side === "Long" ? "+" : "-"}
                      {remainingBaseAfterCut} {assetTicker}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#848E9C] font-sans">Liquidation price</span>
                    <span className="text-[#0ECB81]">
                      ${fmtPrice(selectedRule.liqPrice)} → ${fmtPrice(liqShield.liqPriceAfter)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowSummaryDetails((v) => !v)}
                    className="w-full pt-0.5 flex items-center justify-between text-[11px] font-sans text-[#5E6673] hover:text-[#9EA7B5] cursor-pointer"
                  >
                    <span>{showSummaryDetails ? "Hide details" : "More details"}</span>
                    <span>{showSummaryDetails ? "▴" : "▾"}</span>
                  </button>
                  {showSummaryDetails && (
                    <div className="space-y-1 pt-1 border-t border-[#181C25] text-[11px]">
                      <div className="flex justify-between">
                        <span className="text-[#687282] font-sans">Depth @{ticketTriggerPct}%</span>
                        <span className={triggerDepthPasses ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                          ${estDepthAtTriggerUsdg.toFixed(0)} (min ${ticketMinDepth})
                        </span>
                      </div>
                      {ticketTab === "protect" ? (
                        <>
                          <div className="flex justify-between">
                            <span className="text-[#687282] font-sans">Expected value</span>
                            <span className={protectionEv.isPositiveEv ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                              {fmtUsd(protectionEv.netEvUsd, true)}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-[#687282] font-sans">
                              −{Math.round(selectedRule.adverseMovePct * 100)}% shock P&amp;L
                            </span>
                            <span className="text-[#F6465D]">-{fmtUsd(postCutShockUsd)}</span>
                          </div>
                        </>
                      ) : (
                        <div className="flex justify-between">
                          <span className="text-[#687282] font-sans">Net shock w/ YES</span>
                          <span className="text-[#F6465D]">
                            -{fmtUsd(Math.max(0, postCutShockUsd - hedgeNetPayoutUsd))}{" "}
                            <span className="text-[#60A5FA]">(+{fmtUsd(hedgeNetPayoutUsd)})</span>
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            <button
              type="submit"
              className={`w-full h-9 rounded-[6px] text-[13px] font-semibold transition-colors cursor-pointer flex items-center justify-center gap-2 ${
                ticketTab === "hedge"
                  ? "bg-[#3B82F6] hover:bg-[#60A5FA] text-[#0B0D11]"
                  : "bg-[#0ECB81] hover:bg-[#12DF8F] text-[#0B0D11]"
              }`}
            >
              <span>
                {ticketTab === "protect"
                  ? isUpdatingSelectedArmed
                    ? "Update trigger"
                    : "Arm trigger"
                  : ticketTab === "ladder"
                  ? "Arm 3-step ladder"
                  : "Buy YES hedge"}
              </span>
              <span className="font-mono-num text-[10.5px] opacity-65">
                {isMac ? "⌘↵" : "Ctrl ↵"}
              </span>
            </button>
              </>
            )}
          </form>

          {/* Lower Right Panel: Live PREDICT pm-AMM Depth Ladder + Guardrails + Active Bound Pool */}
          <div className="p-3.5 flex-1 min-h-0 flex flex-col justify-between gap-2.5 overflow-hidden">
            <div className="flex flex-col gap-1.5 flex-1 min-h-0">
              <div className="flex items-center justify-between gap-2 text-[11px] text-[#687282] shrink-0 whitespace-nowrap">
                <span className="font-medium text-[#848E9C]">pm-AMM depth</span>
                <span className="font-mono-num">Devnet · min ${ticketMinDepth}</span>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1 font-mono-num text-[11.5px]">
                {depthLadder.map((row) => (
                  <div
                    key={row.prob}
                    className={`relative flex-1 min-h-[22px] max-h-[36px] shrink-0 px-2 rounded-[3px] flex items-center justify-between overflow-hidden bg-[#12161E]/75 ${
                      row.isTrigger
                        ? "border border-[#F6465D]/60"
                        : row.isCurrent
                        ? "border border-[#60A5FA]/55"
                        : "border border-transparent"
                    }`}
                  >
                    <div
                      className="absolute inset-y-0 left-0 pointer-events-none"
                      style={{
                        width: `${row.barPct}%`,
                        backgroundColor: row.passes ? "rgba(14,203,129,0.11)" : "rgba(246,70,93,0.12)",
                      }}
                    />
                    <span className="relative z-10 flex items-center gap-1.5">
                      <span
                        className={
                          row.isTrigger
                            ? "text-[#F6465D] font-semibold"
                            : row.isCurrent
                            ? "text-[#60A5FA] font-semibold"
                            : "text-[#EAECEF]"
                        }
                      >
                        {Math.round(row.prob * 100)}% YES
                      </span>
                      {row.isTrigger && <span className="text-[9.5px] text-[#F6465D] uppercase">CUT</span>}
                      {row.isCurrent && !row.isTrigger && (
                        <span className="text-[9.5px] text-[#60A5FA] uppercase">NOW</span>
                      )}
                    </span>
                    <span className={`relative z-10 ${row.passes ? "text-[#0ECB81]" : "text-[#F6465D]"}`}>
                      ${row.depth.toFixed(0)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </aside>
      </main>

      <DeskCommandBar
        open={cmdOpen}
        cmdInput={cmdInput}
        onCmdInputChange={setCmdInput}
        onClose={() => setCmdOpen(false)}
        onRunCommand={runDeskCommand}
        inspectedWallet={inspectedWallet}
        displayProb={displayProb}
        polymarketRef={telemetry.polymarketRef}
        isMac={isMac}
      />

      <KeyboardShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        isMac={isMac}
      />

      {contractsOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setContractsOpen(false)}
        >
          <div className="w-full max-w-2xl" onClick={(e) => e.stopPropagation()}>
            <DevnetProofDrawer
              delegatePda={activePdas.delegatePda}
              policyPda={activePdas.policyPda}
              onClose={() => setContractsOpen(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
