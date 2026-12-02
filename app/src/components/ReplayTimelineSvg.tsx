"use client";

import React from "react";

export interface CascadeFrame {
  label: string;
  solPrice: number;
  probYes: number;
  poolDepthUsdg: number;
  firedTranche?: string;
  rejectedReason?: string;
}

interface ReplayTimelineSvgProps {
  frames: CascadeFrame[];
  activeIndex: number;
  onSelect: (index: number) => void;
}

/**
 * Bespoke Render #2 (Standing Orders):
 * Dual-line cascade replay timeline sharing one time axis (SOL price + pm-AMM odds)
 * with oxblood ticks where Leaf Drop / Policy Guardian tranches fired.
 */
export function ReplayTimelineSvg({ frames, activeIndex, onSelect }: ReplayTimelineSvgProps) {
  const W = 320;
  const H = 26;
  const minP = Math.min(...frames.map((f) => f.solPrice));
  const maxP = Math.max(...frames.map((f) => f.solPrice));
  const spanP = Math.max(1, maxP - minP);

  const xOf = (i: number) => 6 + (i / Math.max(1, frames.length - 1)) * (W - 12);
  const yPrice = (p: number) => 22 - ((p - minP) / spanP) * 18;
  const yProb = (prob: number) => 22 - prob * 18;

  const pricePath = frames
    .map((f, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yPrice(f.solPrice).toFixed(1)}`)
    .join(" ");
  const probPath = frames
    .map((f, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yProb(f.probYes).toFixed(1)}`)
    .join(" ");

  const curX = xOf(activeIndex);

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      className="cursor-pointer select-none"
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const frac = (e.clientX - rect.left) / rect.width;
        const idx = Math.min(frames.length - 1, Math.max(0, Math.round(frac * (frames.length - 1))));
        onSelect(idx);
      }}
    >
      {/* Price line (ink) */}
      <path d={pricePath} fill="none" stroke="#211B18" strokeWidth="1.2" strokeOpacity="0.8" />
      {/* Probability line (muted dashed) */}
      <path d={probPath} fill="none" stroke="#6C5F58" strokeWidth="1" strokeDasharray="2 2" />
      {/* Oxblood firing ticks */}
      {frames.map((f, i) =>
        f.firedTranche ? (
          <line
            key={i}
            x1={xOf(i)}
            y1={2}
            x2={xOf(i)}
            y2={24}
            stroke="#841F2B"
            strokeWidth="1.6"
          />
        ) : null
      )}
      {/* Playhead */}
      <line x1={curX} y1={1} x2={curX} y2={25} stroke="#211B18" strokeWidth="1.8" />
      <circle cx={curX} cy={yPrice(frames[activeIndex].solPrice)} r="2.6" fill="#841F2B" />
    </svg>
  );
}
