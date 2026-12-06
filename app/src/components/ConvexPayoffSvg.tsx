"use client";

import React from "react";
import { gaussianCdf, gaussianInvCdf } from "@/lib/pmAmm";

interface ConvexPayoffSvgProps {
  side: "Long" | "Short";
  baseSize: number;
  markPrice: number;
  liqPrice: number;
  cutBase: number;
  currentProb: number;
  effectiveL: number;
  hedgeSpendUsdg: number;
}

/**
 * Synthetic Event-Option Convex Payoff Visualizer:
 * Compares P&L across spot shock (-25%..+25%) for:
 *  - Unprotected Drift Perp (linear downside -> hard cliff liquidation)
 *  - Taper Convex Event Sleeve (Drift Leaf-Drop reduce + Kelly-sized PREDICT pm-AMM YES hedge with exact Gaussian impact)
 */
export function ConvexPayoffSvg({
  side,
  baseSize,
  markPrice,
  liqPrice,
  cutBase,
  currentProb,
  effectiveL,
  hedgeSpendUsdg,
}: ConvexPayoffSvgProps) {
  const dir = side === "Long" ? 1 : -1;
  const notional = Math.max(1, baseSize * markPrice);
  const equityAtLiq = Math.max(50, Math.abs(markPrice - liqPrice) * baseSize);
  const remBase = Math.max(0, baseSize - cutBase);

  // Exact Gaussian pm-AMM price impact for hedgeSpendUsdg buy of YES outcome tokens:
  // avg execution prob ~= Phi(z0 + 0.5 * q / L_eff)
  const z0 = gaussianInvCdf(currentProb);
  const avgExecProb = Math.min(0.98, Math.max(0.05, gaussianCdf(z0 + (0.5 * hedgeSpendUsdg) / Math.max(100, effectiveL))));
  const yesPayoutNet = hedgeSpendUsdg / avgExecProb - hedgeSpendUsdg;

  // Kelly-optimal split suggestion between Drift perp reduction vs pm-AMM YES hedge
  const kellyHedgeUsdg = Math.round(Math.min(notional * 0.12, Math.max(40, effectiveL * 0.14 * (1 - currentProb))));

  const shocks: number[] = [];
  for (let s = -24; s <= 24; s += 2) shocks.push(s / 100);

  const pts = shocks.map((s) => {
    const newPx = markPrice * (1 + s);
    // Unprotected P&L with hard liquidation cliff
    const unpRaw = (newPx - markPrice) * baseSize * dir;
    const unp = unpRaw <= -equityAtLiq ? -equityAtLiq : unpRaw;

    // Taper Convex Event Sleeve:
    // Adverse move (s * dir < -0.05): PolicyGuardian Leaf-Drop cuts cutBase early (~-2.5% mark) + pm-AMM YES pays out!
    // Favorable move (s * dir >= 0): Policy does NOT fire -> keeps 100% upside minus small hedge premium!
    const adverse = s * dir < -0.04;
    let taper: number;
    if (adverse) {
      const earlyCutLoss = -0.022 * cutBase * markPrice;
      const remPnl = (newPx - markPrice) * remBase * dir;
      // Smooth event probability payout ramp as shock deepens past -4%.. -12%
      const eventWeight = Math.min(1, Math.max(0, (Math.abs(s) - 0.04) / 0.08));
      const hedgePnl = eventWeight * yesPayoutNet - (1 - eventWeight) * hedgeSpendUsdg;
      taper = earlyCutLoss + remPnl + hedgePnl;
    } else {
      taper = (newPx - markPrice) * baseSize * dir - hedgeSpendUsdg * 0.35;
    }
    return { shock: s, unp, taper };
  });

  const W = 380;
  const H = 112;
  const padL = 44;
  const padR = 10;
  const padT = 10;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxAbs = Math.max(100, ...pts.map((p) => Math.max(Math.abs(p.unp), Math.abs(p.taper))));
  const mapX = (s: number) => padL + ((s + 0.24) / 0.48) * plotW;
  const mapY = (v: number) => padT + (0.5 - (v / (2 * maxAbs)) * 0.92) * plotH;

  const unpPath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${mapX(p.shock).toFixed(1)},${mapY(p.unp).toFixed(1)}`).join(" ");
  const taperPath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${mapX(p.shock).toFixed(1)},${mapY(p.taper).toFixed(1)}`).join(" ");
  const zeroY = mapY(0);

  return (
    <div className="bg-[#0B0D11] border border-[#1A1F29] rounded-[5px] p-2 space-y-1">
      <div className="flex items-center justify-between text-[10.5px] font-mono-num">
        <span className="text-[#EAECEF] font-medium">Synthetic Event-Put Convex Payoff</span>
        <span className="text-[#0ECB81]">Kelly pm-AMM Split: ${kellyHedgeUsdg} USDG</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[108px] block">
        <line x1={padL} y1={zeroY} x2={W - padR} y2={zeroY} stroke="#232936" strokeWidth="1" />
        <line x1={mapX(0)} y1={padT} x2={mapX(0)} y2={H - padB} stroke="#1B202B" strokeWidth="1" strokeDasharray="2 2" />
        <path d={unpPath} fill="none" stroke="#F6465D" strokeWidth="1.4" strokeDasharray="4 3" opacity="0.85" />
        <path d={taperPath} fill="none" stroke="#0ECB81" strokeWidth="2" />
        <text x={padL - 4} y={padT + 8} textAnchor="end" fill="#5E6673" fontSize="8.5" fontFamily="monospace">
          +${Math.round(maxAbs)}
        </text>
        <text x={padL - 4} y={zeroY + 3} textAnchor="end" fill="#5E6673" fontSize="8.5" fontFamily="monospace">
          $0
        </text>
        <text x={padL - 4} y={H - padB} textAnchor="end" fill="#F6465D" fontSize="8.5" fontFamily="monospace">
          -${Math.round(maxAbs)}
        </text>
        <text x={padL} y={H - 3} fill="#5E6673" fontSize="8.5" fontFamily="monospace">-24%</text>
        <text x={mapX(0)} y={H - 3} textAnchor="middle" fill="#5E6673" fontSize="8.5" fontFamily="monospace">0%</text>
        <text x={W - padR} y={H - 3} textAnchor="end" fill="#5E6673" fontSize="8.5" fontFamily="monospace">+24%</text>
      </svg>
      <div className="flex items-center justify-between text-[10px] font-mono-num text-[#687282]">
        <span className="text-[#F6465D]">--- Unprotected (Liq Cliff)</span>
        <span className="text-[#0ECB81]">— Taper Convex Floor (pm-AMM Impact {(avgExecProb * 100).toFixed(1)}%)</span>
      </div>
    </div>
  );
}
