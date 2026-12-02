"use client";

import React from "react";

interface LatencySparklineSvgProps {
  samplesMs: number[];
  budgetMs?: number;
}

/** Compact dark-mode OrbitFlare latency histogram. */
export function LatencySparklineSvg({ samplesMs, budgetMs = 400 }: LatencySparklineSvgProps) {
  const count = Math.max(1, samplesMs.length);
  const w = 132;
  const h = 22;
  const maxVal = Math.max(budgetMs * 1.15, ...samplesMs, 100);
  const barW = w / count;

  return (
    <svg
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      className="inline-block align-middle shrink-0"
      aria-label="OrbitFlare latency history"
    >
      {samplesMs.map((ms, idx) => {
        const barH = Math.max(2, (ms / maxVal) * (h - 2));
        const over = ms > budgetMs;
        return (
          <rect
            key={idx}
            x={idx * barW}
            y={h - barH}
            width={Math.max(1, barW - 0.8)}
            height={barH}
            rx={0.5}
            fill={over ? "#F6465D" : "#00C805"}
            fillOpacity={over ? 0.95 : 0.7}
          />
        );
      })}
    </svg>
  );
}
