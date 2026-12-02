"use client";

import React, { useId } from "react";
import { gaussianPoolDepth } from "@/lib/pmAmm";

interface GaussianCurveSvgProps {
  currentProb: number; // 0..1
  triggerProb: number; // 0..1
  effectiveLiquidityUsdg: number;
  coveredRatio: number; // 0..1 fraction of event shock covered by pm-AMM hedge
  minDepthUsdg: number;
  direction: "AboveOrEqual" | "BelowOrEqual";
}

/**
 * Bespoke Render #1 (Standing Orders — r4):
 * Paradigm pm-AMM Gaussian depth curve V(P) = L_eff * phi(Phi^-1(P))
 * drawn in espresso ink on matte bone, with React useId()-scoped oxblood
 * diagonal hatching for residual PDA gap (prevents duplicate-ID collision across
 * responsive DOM trees), espresso-tinted hedge cover band, and >=11px labels.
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
  const W = 420;
  const H = 152;
  const padL = 10;
  const padR = 72;
  const padT = 26;
  const padB = 24;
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
  const patternId = `oxblood-hatch-${reactId}`;
  const clipAboveFloorId = `clip-floor-${reactId}`;

  // Place "Now" and "Cut" labels cleanly in the header strip above the curve arc without colliding
  const nowOnLeft = curX <= trigX;
  const nowLabelX = nowOnLeft
    ? Math.max(padL + 46, curX - 6)
    : Math.min(padL + plotW - 46, curX + 6);
  const cutLabelX = nowOnLeft
    ? Math.min(padL + plotW - 4, Math.max(curX + 10, trigX + 5))
    : Math.max(padL + 4, Math.min(curX - 10, trigX - 5));

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full max-w-full h-auto block select-none"
      role="img"
      aria-label="PREDICT pm-AMM Gaussian depth curve showing hedge coverage and residual gap"
    >
      <defs>
        <pattern
          id={patternId}
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line x1="0" y1="0" x2="0" y2="6" stroke="#841F2B" strokeWidth="1.6" strokeOpacity="0.72" />
        </pattern>
        <clipPath id={clipAboveFloorId}>
          <rect x={padL} y={padT} width={plotW} height={Math.max(0, minDepthY - padT)} />
        </clipPath>
      </defs>

      {/* Baseline axis */}
      <line
        x1={padL}
        y1={padT + plotH}
        x2={padL + plotW}
        y2={padT + plotH}
        stroke="rgba(33,27,24,0.22)"
        strokeWidth="1"
      />

      {/* Minimum Gaussian depth floor line + unobstructed right-margin label */}
      <line
        x1={padL}
        y1={minDepthY}
        x2={padL + plotW + 4}
        y2={minDepthY}
        stroke="rgba(33,27,24,0.42)"
        strokeDasharray="2 3"
        strokeWidth="1"
      />
      <text x={padL + plotW + 7} y={minDepthY + 4} fontSize="12" fontWeight="500" fill="#3D322D">
        Min ${Math.round(minDepthUsdg)}
      </text>

      {/* Covered region — warm espresso tint (#5A3E2E @ 36%) matching legend swatch */}
      {coveredPts.length >= 2 && (
        <path
          d={areaPath(coveredPts)}
          fill="#5A3E2E"
          fillOpacity="0.36"
          clipPath={`url(#${clipAboveFloorId})`}
        />
      )}

      {/* Residual gap region — oxblood diagonal hatch clipped cleanly above depth floor */}
      {residualPts.length >= 2 && (
        <path
          d={areaPath(residualPts)}
          fill={`url(#${patternId})`}
          clipPath={`url(#${clipAboveFloorId})`}
        />
      )}

      {/* Main Gaussian V(P) curve */}
      <path d={linePath} fill="none" stroke="#211B18" strokeWidth="1.75" />

      {/* Trigger threshold hairline + above-arc label */}
      <line
        x1={trigX}
        y1={padT - 8}
        x2={trigX}
        y2={padT + plotH}
        stroke="#841F2B"
        strokeDasharray="3 2"
        strokeWidth="1.25"
      />
      <text
        x={cutLabelX}
        y={15}
        textAnchor={nowOnLeft ? "start" : "end"}
        fontSize="12"
        fill="#841F2B"
        fontWeight="600"
        style={{ paintOrder: "stroke", stroke: "#EFE7DB", strokeWidth: "3px" }}
      >
        Cut {Math.round(triggerProb * 100)}%
      </text>

      {/* Current live probability hairline + dot + above-arc label */}
      <line x1={curX} y1={padT - 8} x2={curX} y2={padT + plotH} stroke="#211B18" strokeWidth="1" strokeOpacity="0.4" />
      <line x1={curX} y1={curY} x2={curX} y2={padT + plotH} stroke="#211B18" strokeWidth="1.15" />
      <circle cx={curX} cy={curY} r="3.4" fill="#211B18" />
      <text
        x={nowLabelX}
        y={15}
        textAnchor={nowOnLeft ? "end" : "start"}
        fontSize="12"
        fill="#211B18"
        fontWeight="600"
        style={{ paintOrder: "stroke", stroke: "#EFE7DB", strokeWidth: "3px" }}
      >
        Now {Math.round(currentProb * 100)}%
      </text>

      {/* X-axis probability ticks */}
      {[0.1, 0.3, 0.5, 0.7, 0.9].map((p) => (
        <text
          key={p}
          x={xOf(p)}
          y={H - 5}
          textAnchor="middle"
          fontSize="11.5"
          fill="#534842"
        >
          {Math.round(p * 100)}%
        </text>
      ))}
    </svg>
  );
}
