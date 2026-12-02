"use client";

import React from "react";

interface LatencySparklineSvgProps {
  samplesMs: number[];
  budgetMs?: number;
}

/**
 * Bespoke Render #3 (Standing Orders):
 * 50-bar OrbitFlare latency sparkline in espresso ink; over-budget bars drawn in oxblood.
 */
export function LatencySparklineSvg({ samplesMs, budgetMs = 400 }: LatencySparklineSvgProps) {
  const W = 130;
  const H = 18;
  const maxVal = Math.max(budgetMs * 1.25, ...samplesMs, 100);
  const bars = samplesMs.slice(-50);
  const step = W / Math.max(bars.length, 1);

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      className="inline-block align-middle select-none"
      role="img"
      aria-label="OrbitFlare trigger-to-fill latency sparkline"
    >
      {bars.map((val, idx) => {
        const h = Math.max(2, Math.round((val / maxVal) * (H - 2)));
        const over = val > budgetMs;
        return (
          <rect
            key={idx}
            x={idx * step}
            y={H - h}
            width={Math.max(1.4, step - 0.9)}
            height={h}
            fill={over ? "#841F2B" : "#211B18"}
            fillOpacity={over ? 0.95 : 0.65}
          />
        );
      })}
    </svg>
  );
}
