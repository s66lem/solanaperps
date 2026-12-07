"use client";

import React, { useEffect, useMemo, useState } from "react";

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
  isMac?: boolean;
}

const QUICK_COMMANDS = [
  { label: "Import Mainnet Drift wallet", cmd: "mainnet 2zgfKhpLV1YbBC9mRjwvduWnJ271aKamttc6xQgYcZkJ" },
  { label: "Open spot-candle backtest", cmd: "backtest" },
  { label: "Open 2-leg spread ticket", cmd: "spread" },
  { label: "Open 3-step ladder", cmd: "ladder" },
  { label: "Run on-chain safety tests", cmd: "tests" },
  { label: "Inspect Devnet policies", cmd: "inspect 93enfoHfoKS8Ap8vkpd89Hv36q71ZdBo7yybwJ2zbVyu" },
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
  isMac = false,
}: DeskCommandBarProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [liveTraders, setLiveTraders] = useState<
    Array<{
      authority: string;
      accountName: string;
      activePositions: number;
      topSymbol: string;
      totalNotionalUsd: number;
    }>
  >([]);
  const [loadingTraders, setLoadingTraders] = useState(false);

  const filteredCommands = useMemo(() => {
    const q = cmdInput.trim().toLowerCase();
    if (!q) return QUICK_COMMANDS;
    return QUICK_COMMANDS.filter(
      (c) => c.label.toLowerCase().includes(q) || c.cmd.toLowerCase().includes(q)
    );
  }, [cmdInput]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [cmdInput, open]);

  async function discoverTraders() {
    if (loadingTraders) return;
    setLoadingTraders(true);
    try {
      const res = await fetch("/api/drift-mainnet?discover=1");
      if (res.ok) {
        const d = await res.json();
        if (Array.isArray(d?.traders)) setLiveTraders(d.traders.slice(0, 4));
      }
    } catch {
      // non-fatal
    } finally {
      setLoadingTraders(false);
    }
  }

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
            const raw = cmdInput.trim();
            const verb = raw.toLowerCase().split(/\s+/)[0] || "";
            const explicitVerbs = new Set(["arm", "mainnet", "inspect", "revoke", "blink", "sol", "btc", "eth", "replay", "thin", "spoof", "ladder", "spread", "backtest", "tests", "bpf", "copula"]);
            if (raw && explicitVerbs.has(verb)) {
              onRunCommand(raw);
            } else if (filteredCommands[selectedIdx]) {
              onRunCommand(filteredCommands[selectedIdx].cmd);
            } else if (raw) {
              onRunCommand(raw);
            }
          }}
          className="flex items-center gap-2 px-3.5 py-2.5 border-b border-[#1E232D]"
        >
          <span className="font-mono-num text-[11px] text-[#0ECB81]">{isMac ? "⌘K" : "Ctrl K"}</span>
          <input
            autoFocus
            type="text"
            value={cmdInput}
            onChange={(e) => onCmdInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && filteredCommands.length > 0) {
                e.preventDefault();
                setSelectedIdx((i) => (i + 1) % filteredCommands.length);
              } else if (e.key === "ArrowUp" && filteredCommands.length > 0) {
                e.preventDefault();
                setSelectedIdx((i) => (i - 1 + filteredCommands.length) % filteredCommands.length);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="arm sol 70 4.5  ·  mainnet <wallet>  ·  inspect <pubkey>  ·  revoke all"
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
          <div className="flex flex-col gap-1">
            {filteredCommands.map((q, idx) => (
              <button
                key={q.label}
                type="button"
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => {
                  onCmdInputChange(q.cmd);
                  onRunCommand(q.cmd);
                }}
                className={`text-left px-2.5 py-1.5 rounded-[5px] border flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                  idx === selectedIdx
                    ? "bg-[#1A202B] border-[#0ECB81]/60 text-[#EAECEF]"
                    : "bg-[#141821] border-[#1E2533] hover:border-[#3E485C] text-[#C6CDD8]"
                }`}
              >
                <span className="font-sans">{q.label}</span>
                <span className="text-[10px] text-[#5E6673] truncate max-w-[180px]">{q.cmd.split(" ")[0]}</span>
              </button>
            ))}
          </div>

          <div className="p-2 rounded-[5px] bg-[#0B0D11] border border-[#1B2330] space-y-1.5">
            <div className="flex items-center justify-between text-[10.5px] text-[#687282]">
              <span className="text-[#9EA7B5]">Active Mainnet Drift wallets</span>
              <button
                type="button"
                onClick={discoverTraders}
                className="text-[#0ECB81] hover:underline cursor-pointer"
              >
                {loadingTraders ? "Scanning…" : liveTraders.length > 0 ? "Refresh" : "Scan recent fills"}
              </button>
            </div>
            {liveTraders.length > 0 ? (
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
                    {t.authority.slice(0, 6)}… · {t.topSymbol} · ${Math.round(t.totalNotionalUsd).toLocaleString()}
                  </button>
                ))}
              </div>
            ) : (
              <div className="text-[10.5px] text-[#5E6673]">
                Paste any Drift Mainnet wallet with <code className="text-[#9EA7B5]">mainnet &lt;address&gt;</code> or scan recent fills.
              </div>
            )}
          </div>

          {inspectedWallet && (
            <div className="p-2.5 rounded-[5px] bg-[#0B0D11] border border-[#232936] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[#EAECEF]">
                  Devnet {inspectedWallet.owner.slice(0, 6)}…{inspectedWallet.owner.slice(-4)}
                </span>
                <span className={inspectedWallet.delegateBound ? "text-[#0ECB81]" : "text-[#F6465D]"}>
                  {inspectedWallet.activePoliciesCount} policies · Delegate {inspectedWallet.delegateBound ? "bound" : "unbound"}
                </span>
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1">
                {inspectedWallet.policies.map((p) => (
                  <div key={p.pubkey} className="flex items-center justify-between text-[10.5px] text-[#848E9C]">
                    <span>
                      {p.isSpread ? "Spread" : `T${p.trancheId}`} ({p.pubkey.slice(0, 6)}…) ≥{p.triggerProbPct}% · -{p.maxReduceBase} SOL
                    </span>
                    <span className={p.isSpread ? "text-[#F0B90B]" : "text-[#60A5FA]"}>
                      {p.isSpread ? "2-leg spread" : p.isCopula ? "2-pool copula" : "Single"}
                      {p.permissionless ? ` · ${p.crankBountySol ?? 0}◎` : ""}
                    </span>
                  </div>
                ))}
              </div>
              {inspectedWallet.perpPositions && inspectedWallet.perpPositions.length > 0 && (
                <div className="pt-1 border-t border-[#181C25] text-[10.5px] text-[#0ECB81]">
                  Drift positions:{" "}
                  {inspectedWallet.perpPositions
                    .map((pos) => `${pos.side} ${Math.abs(pos.baseAssetAmount)} ${pos.symbol}`)
                    .join(" · ")}
                </div>
              )}
            </div>
          )}

          {polymarketRef && (
            <div className="pt-2 border-t border-[#1A1F29] flex items-center justify-between text-[10.5px] text-[#687282]">
              <span>Devnet pool vs Polymarket ({polymarketRef.title})</span>
              <span className="text-[#EAECEF]">
                {(displayProb * 100).toFixed(1)}% vs {(polymarketRef.probYes * 100).toFixed(1)}% (
                {basisBps >= 0 ? "+" : ""}
                {basisBps} bps)
              </span>
            </div>
          )}

          <div className="pt-1.5 border-t border-[#181C25] flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#5E6673]">
            <span>↑/↓ select · Enter run · ? all shortcuts</span>
            <span>Esc close</span>
          </div>
        </div>
      </div>
    </div>
  );
}
