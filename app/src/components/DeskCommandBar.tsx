"use client";

import React from "react";

export interface InspectedDevnetWallet {
  owner: string;
  delegateBound: boolean;
  activePoliciesCount: number;
  usdcSpotBalance?: number;
  perpPositions?: Array<{
    marketIndex: number;
    symbol: string;
    baseAssetAmount: number;
    side: "Long" | "Short";
  }>;
  policies: Array<{
    pubkey: string;
    trancheId: number;
    triggerProbPct: number;
    maxReduceBase: number;
    permissionless?: boolean;
    crankBountySol?: number;
    isCopula?: boolean;
    isSpread?: boolean;
  }>;
}

interface DeskCommandBarProps {
  open: boolean;
  cmdInput: string;
  onCmdInputChange: (v: string) => void;
  onClose: () => void;
  onRunCommand: (cmd: string) => void;
  inspectedWallet: InspectedDevnetWallet | null;
  displayProb: number;
  polymarketRef?: { probYes: number; title: string; live: boolean };
}

const QUICK_COMMANDS = [
  { label: "Import Live Mainnet Drift Trader", cmd: "mainnet 2zgfKhpLV1YbBC9mRjwvduWnJ271aKamttc6xQgYcZkJ" },
  { label: "Open 87.5-Day Real OHLCV Backtest", cmd: "backtest" },
  { label: "Open V3 Spread 2-Leg Exit", cmd: "spread" },
  { label: "Open 3-Step Gaussian Ladder", cmd: "ladder" },
  { label: "Enable 2-Pool Gaussian Copula", cmd: "copula" },
  { label: "Inspect Live Devnet PDAs (7)", cmd: "inspect 93enfoHfoKS8Ap8vkpd89Hv36q71ZdBo7yybwJ2zbVyu" },
];

export function DeskCommandBar({
  open,
  cmdInput,
  onCmdInputChange,
  onClose,
  onRunCommand,
  inspectedWallet,
  displayProb,
  polymarketRef,
}: DeskCommandBarProps) {
  const [liveTraders, setLiveTraders] = React.useState<
    Array<{
      authority: string;
      accountName: string;
      activePositions: number;
      topSymbol: string;
      totalNotionalUsd: number;
    }>
  >([]);

  React.useEffect(() => {
    if (!open || liveTraders.length > 0) return;
    let active = true;
    fetch("/api/drift-mainnet?discover=1")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (active && Array.isArray(d?.traders)) setLiveTraders(d.traders.slice(0, 4));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, liveTraders.length]);

  if (!open) return null;

  const basisBps = polymarketRef ? Math.round((displayProb - polymarketRef.probYes) * 10000) : 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-start justify-center pt-20 px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-[8px] bg-[#0E1117] border border-[#2B3240] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onRunCommand(cmdInput);
          }}
          className="flex items-center gap-2 px-3.5 py-2.5 border-b border-[#1E232D]"
        >
          <span className="font-mono-num text-[11px] text-[#0ECB81]">⌘K</span>
          <input
            autoFocus
            type="text"
            value={cmdInput}
            onChange={(e) => onCmdInputChange(e.target.value)}
            placeholder="arm sol 70 4.5  ·  ladder  ·  copula  ·  inspect <pubkey>  ·  revoke"
            className="flex-1 bg-transparent text-[13px] font-mono-num text-[#EAECEF] placeholder:text-[#5E6673] focus:outline-none"
          />
          <button
            type="submit"
            className="px-2.5 py-1 rounded-[4px] bg-[#1A202B] text-[11px] font-mono-num text-[#0ECB81] hover:bg-[#232B3A] cursor-pointer"
          >
            Run
          </button>
        </form>

        <div className="p-3 space-y-2.5 text-[11.5px] font-mono-num">
          <div className="grid grid-cols-2 gap-1.5">
            {QUICK_COMMANDS.map((q) => (
              <button
                key={q.label}
                type="button"
                onClick={() => {
                  onCmdInputChange(q.cmd);
                  onRunCommand(q.cmd);
                }}
                className="text-left px-2.5 py-1.5 rounded-[5px] bg-[#141821] border border-[#1E2533] hover:border-[#3E485C] text-[#C6CDD8] hover:text-[#EAECEF] cursor-pointer"
              >
                {q.label}
              </button>
            ))}
          </div>

          {liveTraders.length > 0 && (
            <div className="p-2 rounded-[5px] bg-[#0B0D11] border border-[#1B2330] space-y-1.5">
              <div className="flex items-center justify-between text-[10px] text-[#687282]">
                <span className="text-[#0ECB81]">Live Mainnet Drift Traders (OrbitFlare Radar)</span>
                <span>Click to import</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {liveTraders.map((t) => (
                  <button
                    key={t.authority}
                    type="button"
                    onClick={() => {
                      const c = `mainnet ${t.authority}`;
                      onCmdInputChange(c);
                      onRunCommand(c);
                    }}
                    className="px-2 py-1 rounded bg-[#141821] border border-[#232B3A] hover:border-[#0ECB81] text-[10.5px] text-[#EAECEF] cursor-pointer"
                  >
                    {t.authority.slice(0, 6)}… · {t.topSymbol} · ${Math.round(t.totalNotionalUsd).toLocaleString()} ({t.activePositions})
                  </button>
                ))}
              </div>
            </div>
          )}

          {inspectedWallet && (
            <div className="p-2.5 rounded-[5px] bg-[#0B0D11] border border-[#232936] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[#EAECEF]">
                  Devnet Wallet {inspectedWallet.owner.slice(0, 6)}…{inspectedWallet.owner.slice(-4)}
                </span>
                <span className={inspectedWallet.delegateBound ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                  {inspectedWallet.activePoliciesCount} PDAs · Delegate {inspectedWallet.delegateBound ? "Bound" : "Unbound"}
                </span>
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1">
                {inspectedWallet.policies.map((p) => (
                  <div key={p.pubkey} className="flex items-center justify-between text-[10.5px] text-[#848E9C]">
                    <span>
                      {p.isSpread ? "SP" : `T${p.trancheId}`} ({p.pubkey.slice(0, 6)}…) ≥{p.triggerProbPct}% · -{p.maxReduceBase} SOL
                    </span>
                    <span className={p.isSpread ? "text-[#F0B90B]" : "text-[#60A5FA]"}>
                      {p.isSpread ? "Spread 2-Leg" : p.isCopula ? "Copula 2×" : "Single"}
                      {p.permissionless ? ` · ${p.crankBountySol ?? 0}◎` : ""}
                    </span>
                  </div>
                ))}
              </div>
              {inspectedWallet.perpPositions && inspectedWallet.perpPositions.length > 0 && (
                <div className="pt-1 border-t border-[#181C25] text-[10.5px] text-[#0ECB81]">
                  Live Drift Positions:{" "}
                  {inspectedWallet.perpPositions
                    .map((pos) => `${pos.side} ${Math.abs(pos.baseAssetAmount)} ${pos.symbol}`)
                    .join(" · ")}
                </div>
              )}
            </div>
          )}

          {polymarketRef && (
            <div className="pt-2 border-t border-[#1A1F29] flex items-center justify-between text-[10.5px] text-[#687282]">
              <span>Cross-Venue Basis (PREDICT vs Polymarket)</span>
              <span className="text-[#EAECEF]">
                PREDICT {(displayProb * 100).toFixed(1)}% vs Poly {(polymarketRef.probYes * 100).toFixed(1)}% (
                {basisBps >= 0 ? "+" : ""}
                {basisBps} bps)
              </span>
            </div>
          )}

          <div className="pt-1.5 border-t border-[#181C25] flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#5E6673]">
            <span>Hotkeys: [1/2/3] Mkt · [S] Safe · [L] Ladder · [X] Spread · [C] Copula · [B] Backtest · [V] Live BPF · [D] Devnet</span>
            <span>[Esc] Close</span>
          </div>
        </div>
      </div>
    </div>
  );
}
