"use client";

import React, { useState } from "react";

interface SpreadTicketPanelProps {
  solMark: number;
  ethMark: number;
  triggerPct: number;
  minDepthUsdg: number;
  legACutSol: number;
  legBCutEth: number;
  maxDeltaDriftUsd: number;
  onLegACutSolChange: (v: number) => void;
  onLegBCutEthChange: (v: number) => void;
  onMaxDeltaDriftChange: (v: number) => void;
  onArmSpread: () => void;
  onSimulatePartialFillRevert: (simulatedDriftUsd: number) => void;
  isSubmitting: boolean;
  walletConnected: boolean;
}

export function SpreadTicketPanel({
  solMark,
  ethMark,
  triggerPct,
  minDepthUsdg,
  legACutSol,
  legBCutEth,
  maxDeltaDriftUsd,
  onLegACutSolChange,
  onLegBCutEthChange,
  onMaxDeltaDriftChange,
  onArmSpread,
  onSimulatePartialFillRevert,
  isSubmitting,
  walletConnected,
}: SpreadTicketPanelProps) {
  const [simPartialB, setSimPartialB] = useState(false);

  const legAUsd = legACutSol * solMark;
  const legBUsd = legBCutEth * ethMark;
  const effLegBUsd = simPartialB ? legBUsd * 0.2 : legBUsd;
  const residualDriftUsd = Math.abs(legAUsd - effLegBUsd);
  const driftPasses = residualDriftUsd <= maxDeltaDriftUsd;

  const matchDeltaEth = ethMark > 0 ? Number((legAUsd / ethMark).toFixed(3)) : 0.1;

  return (
    <div className="space-y-2.5 text-[12px]">
      <div className="p-2 rounded-[4px] bg-[#141821] border border-[#232936] space-y-1.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-[#EAECEF] font-medium">V3 Atomic 2-Leg Ratio-Locked Exit</span>
          <span className="font-mono-num text-[#F0B90B]">SOL / ETH</span>
        </div>
        <p className="text-[11px] text-[#848E9C] leading-snug">
          Cuts both legs in 1 tx. If partial fill imbalance exceeds{" "}
          <span className="font-mono-num text-[#EAECEF]">${maxDeltaDriftUsd}</span>, Solana reverts{" "}
          <span className="text-[#F6465D]">both legs atomically</span> (`Error 6035`).
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-[#848E9C]">
            <span>Leg A (SOL)</span>
            <span className="font-mono-num text-[#EAECEF]">${legAUsd.toFixed(0)}</span>
          </div>
          <input
            type="number"
            min={0.1}
            step={0.5}
            value={legACutSol}
            onChange={(e) => {
              setSimPartialB(false);
              onLegACutSolChange(Math.max(0.1, Number(e.target.value) || 0.1));
            }}
            className="w-full h-8 px-2.5 rounded-[4px] bg-[#141821] border border-[#232936] text-[#EAECEF] font-mono-num text-[12px] focus:outline-none focus:border-[#0ECB81]"
          />
        </label>

        <label className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-[#848E9C]">
            <span>Leg B (ETH)</span>
            <button
              type="button"
              onClick={() => {
                setSimPartialB(false);
                onLegBCutEthChange(matchDeltaEth);
              }}
              className="text-[10.5px] font-mono-num text-[#0ECB81] hover:underline cursor-pointer"
            >
              Match Δ
            </button>
          </div>
          <input
            type="number"
            min={0.01}
            step={0.01}
            value={legBCutEth}
            onChange={(e) => {
              setSimPartialB(false);
              onLegBCutEthChange(Math.max(0.01, Number(e.target.value) || 0.01));
            }}
            className="w-full h-8 px-2.5 rounded-[4px] bg-[#141821] border border-[#232936] text-[#EAECEF] font-mono-num text-[12px] focus:outline-none focus:border-[#0ECB81]"
          />
        </label>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-[#848E9C]">Max Residual Δ Drift</span>
          <span className="font-mono-num text-[#EAECEF]">≤ ${maxDeltaDriftUsd} USDC</span>
        </div>
        <input
          type="range"
          min={10}
          max={100}
          step={5}
          value={maxDeltaDriftUsd}
          onChange={(e) => onMaxDeltaDriftChange(Number(e.target.value))}
          className="w-full accent-[#F0B90B] cursor-pointer"
        />
      </div>

      <div
        className={`p-2 rounded-[4px] border font-mono-num text-[11px] space-y-1 ${
          driftPasses
            ? "bg-[#0ECB81]/8 border-[#0ECB81]/30"
            : "bg-[#F6465D]/10 border-[#F6465D]/40"
        }`}
      >
        <div className="flex items-center justify-between">
          <span className="text-[#848E9C]">|Cut_A − Cut_B|</span>
          <span className={driftPasses ? "text-[#0ECB81] font-semibold" : "text-[#F6465D] font-semibold"}>
            ${residualDriftUsd.toFixed(2)} {driftPasses ? `≤ $${maxDeltaDriftUsd} PASS` : `> $${maxDeltaDriftUsd} REVERT 6035`}
          </span>
        </div>
        <div className="flex items-center justify-between text-[10.5px] text-[#848E9C]">
          <span>Trigger / Depth Gate</span>
          <span className="text-[#EAECEF]">≥{triggerPct}% YES · V(P)≥${minDepthUsdg}</span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => {
            const next = !simPartialB;
            setSimPartialB(next);
            if (next) {
              onSimulatePartialFillRevert(Math.abs(legAUsd - legBUsd * 0.2));
            }
          }}
          className="h-8 rounded-[4px] bg-[#171C26] border border-[#2B3345] hover:border-[#F6465D] text-[11px] font-mono-num text-[#EAECEF] cursor-pointer"
        >
          {simPartialB ? "Reset 100% Fill" : "Test 20% Fill (6035)"}
        </button>

        <button
          type="button"
          disabled={isSubmitting}
          onClick={onArmSpread}
          className="h-8 rounded-[4px] bg-[#F0B90B] hover:bg-[#F5C52E] text-[#0B0D11] font-semibold text-[11.5px] cursor-pointer disabled:opacity-50"
        >
          {isSubmitting
            ? "Signing…"
            : walletConnected
            ? "Arm 2-Leg Spread"
            : "Stage 2-Leg Spread"}
        </button>
      </div>
    </div>
  );
}
