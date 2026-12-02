"use client";

import React, { useId } from "react";
import { cpmmEquivalentDepth, gaussianPoolDepth } from "@/lib/pmAmm";

interface GaussianCurveSvgProps {
  currentProb: number;
  triggerProb: number;
  effectiveLiquidityUsdg: number;
  initialLiquidityUsdg?: number;
  coveredRatio: number;
  minDepthUsdg: number;
  direction: "AboveOrEqual" | "BelowOrEqual";
  showCpmmComparison?: boolean;
}

/**
 * Institutional PREDICT pm-AMM Gaussian quote depth curve V(P) = L_eff(t) * phi(Phi^-1(P))
 * overlaid against an equal-TVL standard CPMM (x*y=k) and optional initial L_0 ghost curve
 * to visually demonstrate Dynamic Leaf-Drop decay and manipulation resistance.
 */
export function GaussianCurveSvg({
  currentProb,
  triggerProb,
  effectiveLiquidityUsdg,
  initialLiquidityUsdg,
  coveredRatio,
  minDepthUsdg,
  direction,
  showCpmmComparison = true,
}: GaussianCurveSvgProps) {
  const reactId = useId().replace(/:/g, "");
  const W = 540;
  const H = 184;
  const padL = 12;
  const padR = 76;
  const padT = 30;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const refL = Math.max(effectiveLiquidityUsdg, initialLiquidityUsdg ?? effectiveLiquidityUsdg);
  const peakDepth = Math.max(1, gaussianPoolDepth(0.5, refL), minDepthUsdg * 1.15);
  const xOf = (p: number) => padL + Math.min(0.99, Math.max(0.01, p)) * plotW;
  const yOf = (v: number) => padT + plotH - Math.min(1, Math.max(0, v / peakDepth)) * plotH;

  const pts: { p: number; x: number; y: number }[] = [];
  const initPts: { x: number; y: number }[] = [];
  const cpmmPts: { x: number; y: number }[] = [];
  for (let i = 2; i <= 98; i += 2) {
    const p = i / 100;
    const x = xOf(p);
    pts.push({ p, x, y: yOf(gaussianPoolDepth(p, effectiveLiquidityUsdg)) });
    if (initialLiquidityUsdg && initialLiquidityUsdg > effectiveLiquidityUsdg * 1.02) {
      initPts.push({ x, y: yOf(gaussianPoolDepth(p, initialLiquidityUsdg)) });
    }
    if (showCpmmComparison) {
      cpmmPts.push({ x, y: yOf(cpmmEquivalentDepth(p, effectiveLiquidityUsdg)) });
    }
  }

  const toPath = (arr: { x: number; y: number }[]) =>
    arr.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");

  const linePath = toPath(pts);
  const initPath = initPts.length > 1 ? toPath(initPts) : "";
  const cpmmPath = cpmmPts.length > 1 ? toPath(cpmmPts) : "";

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
  const curDepth = gaussianPoolDepth(currentProb, effectiveLiquidityUsdg);
  const curY = yOf(curDepth);
  const trigX = xOf(triggerProb);
  const minDepthY = yOf(minDepthUsdg);
  const depthPasses = curDepth >= minDepthUsdg;
  const patternId = `cut-hatch-${reactId}`;
  const clipFloorId = `clip-floor-${reactId}`;

  const nowOnLeft = curX <= trigX;
  const nowLabelX = nowOnLeft
    ? Math.max(padL + 56, curX - 6)
    : Math.min(padL + plotW - 56, curX + 6);
  const cutLabelX = nowOnLeft
    ? Math.min(padL + plotW - 4, Math.max(curX + 10, trigX + 6))
    : Math.max(padL + 4, Math.min(curX - 10, trigX - 6));

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full max-w-full h-auto block select-none"
      role="img"
      aria-label="PREDICT pm-AMM Gaussian depth curve compared against equal-TVL standard CPMM"
    >
      <defs>
        <pattern
          id={patternId}
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line x1="0" y1="0" x2="0" y2="6" stroke="#F6465D" strokeWidth="1.5" strokeOpacity="0.5" />
        </pattern>
        <clipPath id={clipFloorId}>
          <rect x={padL} y={padT} width={plotW} height={Math.max(0, minDepthY - padT)} />
        </clipPath>
      </defs>

      {/* Top-left compact legend */}
      <g fontSize="9.5" fontFamily="var(--font-mono), monospace">
        <line x1={padL} y1={11} x2={padL + 14} y2={11} stroke="#EAECEF" strokeWidth="2" />
        <text x={padL + 18} y={14} fill="#CBD5E1">
          pm-AMM V(P)
        </text>
        {showCpmmComparison && (
          <>
            <line x1={padL + 96} y1={11} x2={padL + 110} y2={11} stroke="#687282" strokeWidth="1.4" strokeDasharray="3 3" />
            <text x={padL + 114} y={14} fill="#687282">
              Std CPMM
            </text>
          </>
        )}
      </g>

      <line x1={padL} y1={padT + plotH} x2={padL + plotW} y2={padT + plotH} stroke="#222730" strokeWidth="1" />

      {/* Min executable depth floor */}
      <line
        x1={padL}
        y1={minDepthY}
        x2={padL + plotW + 4}
        y2={minDepthY}
        stroke={depthPasses ? "#4B5565" : "#F6465D"}
        strokeDasharray="3 3"
        strokeWidth="1"
      />
      <text
        x={padL + plotW + 8}
        y={minDepthY + 3.5}
        fontSize="10.5"
        fill={depthPasses ? "#8A94A6" : "#F6465D"}
        fontFamily="var(--font-mono), monospace"
      >
        Min ${Math.round(minDepthUsdg)}
      </text>

      {/* Hedge cover band */}
      {coveredPts.length >= 2 && (
        <path
          d={areaPath(coveredPts)}
          fill="#3B82F6"
          fillOpacity="0.24"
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

      {/* Initial L0 ghost curve when Leaf-Drop time decay is active */}
      {initPath && (
        <path
          d={initPath}
          fill="none"
          stroke="#475569"
          strokeWidth="1.2"
          strokeDasharray="2 3"
          strokeOpacity="0.7"
        />
      )}

      {/* Equal-TVL standard CPMM curve (shows why CPMM collapses faster & is cheaper to spoof) */}
      {cpmmPath && (
        <path
          d={cpmmPath}
          fill="none"
          stroke="#687282"
          strokeWidth="1.4"
          strokeDasharray="4 3"
          strokeOpacity="0.85"
        />
      )}

      {/* PREDICT Gaussian pm-AMM V(P) bell curve */}
      <path d={linePath} fill="none" stroke="#EAECEF" strokeWidth="2" />

      {/* Trigger vertical line */}
      <line
        x1={trigX}
        y1={padT - 6}
        x2={trigX}
        y2={padT + plotH}
        stroke="#F6465D"
        strokeDasharray="3 3"
        strokeWidth="1.2"
      />
      <text
        x={cutLabelX}
        y={padT - 10}
        textAnchor={nowOnLeft ? "start" : "end"}
        fontSize="10.5"
        fill="#F6465D"
        fontWeight="600"
        fontFamily="var(--font-mono), monospace"
      >
        Cut {Math.round(triggerProb * 100)}%
      </text>

      {/* Current probability vertical line + dot */}
      <line
        x1={curX}
        y1={padT - 6}
        x2={curX}
        y2={padT + plotH}
        stroke="#3B82F6"
        strokeWidth="1.2"
        strokeOpacity="0.65"
      />
      <circle
        cx={curX}
        cy={curY}
        r="4"
        fill={depthPasses ? "#3B82F6" : "#F6465D"}
        stroke="#111419"
        strokeWidth="2"
      />
      <text
        x={nowLabelX}
        y={padT - 10}
        textAnchor={nowOnLeft ? "end" : "start"}
        fontSize="10.5"
        fill="#EAECEF"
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
          fontSize="10.5"
          fill="#5B6475"
          fontFamily="var(--font-mono), monospace"
        >
          {Math.round(p * 100)}%
        </text>
      ))}
    </svg>
  );
}
