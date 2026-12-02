"use client";

import React, { useId } from "react";
import { gaussianPoolDepth } from "@/lib/pmAmm";

interface GaussianCurveSvgProps {
  currentProb: number;
  triggerProb: number;
  effectiveLiquidityUsdg: number;
  coveredRatio: number;
  minDepthUsdg: number;
  direction: "AboveOrEqual" | "BelowOrEqual";
}

/**
 * Sleek dark-mode PREDICT pm-AMM Gaussian quote depth curve V(P) = L_eff * phi(Phi^-1(P))
 * showing executable depth floor, pm-AMM hedge coverage, and Policy Guardian PDA residual cut.
 */
export function GaussianCurveSvg({
  currentProb,
  triggerProb,
  effectiveLiquidityUsdg,
  coveredRatio,
  minDepthUsdg,
  direction,
}: GaussianCurveSvgProps) {
  const reactId = useId().replace(/:/g, "");
  const W = 520;
  const H = 176;
  const padL = 12;
  const padR = 72;
  const padT = 28;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const peakDepth = Math.max(1, gaussianPoolDepth(0.5, effectiveLiquidityUsdg), minDepthUsdg * 1.15);
  const xOf = (p: number) => padL + Math.min(0.99, Math.max(0.01, p)) * plotW;
  const yOf = (v: number) => padT + plotH - Math.min(1, Math.max(0, v / peakDepth)) * plotH;

  const pts: { p: number; x: number; y: number }[] = [];
  for (let i = 2; i <= 98; i += 2) {
    const p = i / 100;
    const v = gaussianPoolDepth(p, effectiveLiquidityUsdg);
    pts.push({ p, x: xOf(p), y: yOf(v) });
  }

  const linePath = pts
    .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
    .join(" ");

  const adversePts = pts.filter((pt) =>
    direction === "AboveOrEqual" ? pt.p >= triggerProb : pt.p <= triggerProb
  );
  const splitIdx = Math.max(1, Math.round(adversePts.length * coveredRatio));
  const coveredPts = adversePts.slice(0, splitIdx);
  const residualPts = adversePts.slice(Math.max(0, splitIdx - 1));

  const areaPath = (subset: { x: number; y: number }[]) => {
    if (subset.length < 2) return "";
    const base = padT + plotH;
    const first = subset[0];
    const last = subset[subset.length - 1];
    return (
      `M${first.x.toFixed(1)},${base} ` +
      subset.map((pt) => `L${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ") +
      ` L${last.x.toFixed(1)},${base} Z`
    );
  };

  const curX = xOf(currentProb);
  const curY = yOf(gaussianPoolDepth(currentProb, effectiveLiquidityUsdg));
  const trigX = xOf(triggerProb);
  const minDepthY = yOf(minDepthUsdg);
  const patternId = `cut-hatch-${reactId}`;
  const clipFloorId = `clip-floor-${reactId}`;

  const nowOnLeft = curX <= trigX;
  const nowLabelX = nowOnLeft
    ? Math.max(padL + 46, curX - 6)
    : Math.min(padL + plotW - 46, curX + 6);
  const cutLabelX = nowOnLeft
    ? Math.min(padL + plotW - 4, Math.max(curX + 10, trigX + 6))
    : Math.max(padL + 4, Math.min(curX - 10, trigX - 6));

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full max-w-full h-auto block select-none"
      role="img"
      aria-label="PREDICT pm-AMM Gaussian depth curve"
    >
      <defs>
        <pattern
          id={patternId}
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line x1="0" y1="0" x2="0" y2="6" stroke="#F6465D" strokeWidth="1.5" strokeOpacity="0.55" />
        </pattern>
        <clipPath id={clipFloorId}>
          <rect x={padL} y={padT} width={plotW} height={Math.max(0, minDepthY - padT)} />
        </clipPath>
      </defs>

      <line x1={padL} y1={padT + plotH} x2={padL + plotW} y2={padT + plotH} stroke="#222730" strokeWidth="1" />

      {/* Min executable depth floor */}
      <line
        x1={padL}
        y1={minDepthY}
        x2={padL + plotW + 4}
        y2={minDepthY}
        stroke="#4B5565"
        strokeDasharray="3 3"
        strokeWidth="1"
      />
      <text
        x={padL + plotW + 8}
        y={minDepthY + 4}
        fontSize="11"
        fill="#8A94A6"
        fontFamily="var(--font-mono), monospace"
      >
        Min ${Math.round(minDepthUsdg)}
      </text>

      {/* Hedge cover band */}
      {coveredPts.length >= 2 && (
        <path
          d={areaPath(coveredPts)}
          fill="#3B82F6"
          fillOpacity="0.28"
          clipPath={`url(#${clipFloorId})`}
        />
      )}

      {/* Residual PDA cut region */}
      {residualPts.length >= 2 && (
        <path
          d={areaPath(residualPts)}
          fill={`url(#${patternId})`}
          clipPath={`url(#${clipFloorId})`}
        />
      )}

      {/* Gaussian V(P) bell curve */}
      <path d={linePath} fill="none" stroke="#F3F5F7" strokeWidth="2" />

      {/* Trigger vertical line */}
      <line
        x1={trigX}
        y1={padT - 8}
        x2={trigX}
        y2={padT + plotH}
        stroke="#F6465D"
        strokeDasharray="3 3"
        strokeWidth="1.25"
      />
      <text
        x={cutLabelX}
        y={15}
        textAnchor={nowOnLeft ? "start" : "end"}
        fontSize="11.5"
        fill="#F6465D"
        fontWeight="600"
        fontFamily="var(--font-mono), monospace"
      >
        Cut {Math.round(triggerProb * 100)}%
      </text>

      {/* Current probability vertical line + dot */}
      <line x1={curX} y1={padT - 8} x2={curX} y2={padT + plotH} stroke="#3B82F6" strokeWidth="1.25" strokeOpacity="0.65" />
      <circle cx={curX} cy={curY} r="4" fill="#3B82F6" stroke="#111419" strokeWidth="2" />
      <text
        x={nowLabelX}
        y={15}
        textAnchor={nowOnLeft ? "end" : "start"}
        fontSize="11.5"
        fill="#F3F5F7"
        fontWeight="600"
        fontFamily="var(--font-mono), monospace"
      >
        Now {Math.round(currentProb * 100)}%
      </text>

      {[0.1, 0.3, 0.5, 0.7, 0.9].map((p) => (
        <text
          key={p}
          x={xOf(p)}
          y={H - 6}
          textAnchor="middle"
          fontSize="11"
          fill="#5B6475"
          fontFamily="var(--font-mono), monospace"
        >
          {Math.round(p * 100)}%
        </text>
      ))}
    </svg>
  );
}
