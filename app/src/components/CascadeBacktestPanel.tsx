"use client";

import React from "react";

interface BacktestRegimeRow {
  regime: string;
  depthUsd: string;
  unprotected: string;
  stopLoss: string;
  naiveBot: string;
  taper: string;
  action: string;
  unpLiq?: boolean;
  taperPositive?: boolean;
}

const BACKTEST_ROWS: BacktestRegimeRow[] = [
  {
    regime: "FOMC Hawkish (-18.5%)",
    depthUsd: "$608",
    unprotected: "LIQ (-$10,000)",
    stopLoss: "-$5,200",
    naiveBot: "-$4,014",
    taper: "-$3,674",
    action: "Cut 68% Ladder",
    unpLiq: true,
  },
  {
    regime: "Hot US CPI (-14.2%)",
    depthUsd: "$721",
    unprotected: "-$7,100",
    stopLoss: "-$4,400",
    naiveBot: "-$3,156",
    taper: "-$3,163",
    action: "Cut 62% Ladder",
  },
  {
    regime: "ETF Air-Pocket (-21.0%)",
    depthUsd: "$490",
    unprotected: "LIQ (-$10,000)",
    stopLoss: "-$6,900",
    naiveBot: "-$4,584",
    taper: "-$3,990",
    action: "Cut 70% Ladder",
    unpLiq: true,
  },
  {
    regime: "Thin-Pool Spoof (+4.8%)",
    depthUsd: "$75",
    unprotected: "+$2,400",
    stopLoss: "-$3,100",
    naiveBot: "+$156",
    taper: "+$2,400",
    action: "Blocked 6028 (<$150)",
    taperPositive: true,
  },
  {
    regime: "Funding-Cliff Chop (-85bp)",
    depthUsd: "$997",
    unprotected: "-$225",
    stopLoss: "-$225",
    naiveBot: "-$225",
    taper: "-$113",
    action: "Trim 50% Carry",
  },
];

export function CascadeBacktestPanel() {
  return (
    <div className="p-3 space-y-2.5 text-[11.5px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-mono-num">
          <span className="text-[#EAECEF] font-medium">5-Regime Cascade Backtest</span>
          <span className="text-[#5E6673]">($10k Equity · 5× Drift SOL-PERP)</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 font-mono-num text-[11px]">
          <span className="text-[#F6465D]">Unprotected: -$24,925 (2/5 LIQ)</span>
          <span className="text-[#848E9C]">-6% Stop: -$19,825</span>
          <span className="text-[#60A5FA]">Naive Bot: -$11,823</span>
          <span className="text-[#0ECB81] font-semibold">Taper: -$8,540 (+$16,385 Edge · 0/5 LIQ)</span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-[11.5px]">
          <thead>
            <tr className="border-b border-[#181C25] text-[10px] text-[#5E6673] uppercase tracking-[0.04em]">
              <th className="py-1.5 pr-3 font-medium">Shock Regime</th>
              <th className="py-1.5 px-2 font-medium">V(P) Depth</th>
              <th className="py-1.5 px-2 font-medium">Unprotected 5×</th>
              <th className="py-1.5 px-2 font-medium">-6% Stop</th>
              <th className="py-1.5 px-2 font-medium">Naive Bot</th>
              <th className="py-1.5 px-2 font-medium">Taper Sleeve</th>
              <th className="py-1.5 pl-2 text-right font-medium">On-Chain Guard Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#151922] font-mono-num">
            {BACKTEST_ROWS.map((r) => (
              <tr key={r.regime} className="hover:bg-[#12161E]">
                <td className="py-1.5 pr-3 text-[#EAECEF] whitespace-nowrap font-sans">{r.regime}</td>
                <td className="py-1.5 px-2 text-[#848E9C] whitespace-nowrap">{r.depthUsd}</td>
                <td className={`py-1.5 px-2 whitespace-nowrap ${r.unpLiq ? "text-[#F6465D] font-semibold" : "text-[#848E9C]"}`}>
                  {r.unprotected}
                </td>
                <td className="py-1.5 px-2 text-[#848E9C] whitespace-nowrap">{r.stopLoss}</td>
                <td className="py-1.5 px-2 text-[#848E9C] whitespace-nowrap">{r.naiveBot}</td>
                <td className={`py-1.5 px-2 whitespace-nowrap font-semibold ${r.taperPositive ? "text-[#0ECB81]" : "text-[#EAECEF]"}`}>
                  {r.taper}
                </td>
                <td className="py-1.5 pl-2 text-right whitespace-nowrap text-[#0ECB81]">{r.action}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
