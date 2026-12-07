"use client";

import React from "react";

interface ShockMatrixTableProps {
  side: "Long" | "Short";
  baseSize: number;
  markPrice: number;
  liqPrice: number;
  cutBase: number;
  currentProb: number;
  hedgeSpendUsdg: number;
}

const SHOCK_PCTS = [0.08, 0.16, 0.28];

export function ShockMatrixTable({
  side,
  baseSize,
  markPrice,
  liqPrice,
  cutBase,
  currentProb,
  hedgeSpendUsdg,
}: ShockMatrixTableProps) {
  const remBase = Math.max(0, baseSize - cutBase);
  const liqDistPct =
    markPrice > 0 ? Math.abs(markPrice - liqPrice) / markPrice : 0.2;
  const hedgeNetWin = Math.max(0, hedgeSpendUsdg / Math.max(0.05, currentProb) - hedgeSpendUsdg);

  return (
    <div className="rounded-[5px] bg-[#0E1117] border border-[#1E232D] overflow-hidden font-mono-num text-[10.5px]">
      <div className="px-2.5 py-1 border-b border-[#181C25] flex items-center justify-between text-[10px] text-[#687282]">
        <span className="font-sans uppercase tracking-[0.04em] text-[#848E9C]">
          Adverse Shock Matrix ({side})
        </span>
        <span>Unprotected vs Taper vs V4 Auto-Hedge</span>
      </div>
      <table className="w-full text-right">
        <thead>
          <tr className="text-[#5E6673] border-b border-[#161A23]">
            <th className="py-1 px-2 text-left font-normal">Shock</th>
            <th className="py-1 px-2 font-normal">Unprotected</th>
            <th className="py-1 px-2 font-normal">Taper Cut</th>
            <th className="py-1 px-2 font-normal text-[#0ECB81]">+V4 Hedge</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#151922]">
          {SHOCK_PCTS.map((pct) => {
            const unpLoss = baseSize * markPrice * pct;
            const taperLoss = remBase * markPrice * pct;
            const hedgedNet = hedgeNetWin - taperLoss;
            const unpLiq = pct >= liqDistPct;
            const taperLiq = remBase > 0 && pct >= liqDistPct * (baseSize / Math.max(0.01, remBase));
            return (
              <tr key={pct} className="hover:bg-[#131720]">
                <td className="py-1 px-2 text-left text-[#848E9C]">
                  {side === "Long" ? "-" : "+"}
                  {Math.round(pct * 100)}%
                </td>
                <td className="py-1 px-2 text-[#F6465D]">
                  {unpLiq ? `LIQ (-$${Math.round(unpLoss)})` : `-$${Math.round(unpLoss)}`}
                </td>
                <td className="py-1 px-2 text-[#EAECEF]">
                  {taperLiq ? `LIQ` : `-$${Math.round(taperLoss)}`}
                </td>
                <td
                  className={`py-1 px-2 font-semibold ${
                    hedgedNet >= 0 ? "text-[#0ECB81]" : "text-[#60A5FA]"
                  }`}
                >
                  {hedgedNet >= 0
                    ? `+$${Math.round(hedgedNet)}`
                    : `-$${Math.round(Math.abs(hedgedNet))}`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
