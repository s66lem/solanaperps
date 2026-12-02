"use client";

import React, { useId, useState } from "react";

export interface ChartPoint {
  label: string;
  price: number;
  probYes: number; // 0..1
  tag?: string;
  tagKind?: "fill" | "block";
}

interface TaperChartSvgProps {
  points: ChartPoint[];
  triggerProb: number; // 0..1
  direction: "AboveOrEqual" | "BelowOrEqual";
  positivePnl: boolean;
  activeIndex?: number;
  onSelectIndex?: (idx: number) => void;
}

/**
 * Clean dual-series trading chart (Webull / Robinhood Legend aesthetic):
 * - Primary series: Drift Perp Mark Price (emerald / coral)
 * - Overlay series: PREDICT pm-AMM YES implied probability (cobalt #3B82F6)
 * - Dashed horizontal trigger line + interactive hover crosshair
 */
export function TaperChartSvg({
  points,
  triggerProb,
  direction,
  positivePnl,
  activeIndex,
  onSelectIndex,
}: TaperChartSvgProps) {
  const uid = useId().replace(/:/g, "");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const W = 760;
  const H = 268;
  const padL = 12;
  const padR = 64;
  const padT = 18;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const prices = points.map((p) => p.price);
  const rawMin = Math.min(...prices);
  const rawMax = Math.max(...prices);
  const spread = Math.max(rawMax - rawMin, rawMax * 0.015, 0.5);
  const minP = rawMin - spread * 0.18;
  const maxP = rawMax + spread * 0.18;

  const xOf = (i: number) =>
    padL + (points.length > 1 ? (i / (points.length - 1)) * plotW : plotW / 2);
  const yPrice = (price: number) => padT + plotH - ((price - minP) / (maxP - minP)) * plotH;
  const yProb = (prob: number) => padT + plotH - Math.min(0.98, Math.max(0.02, prob)) * plotH;

  const priceLine = points
    .map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yPrice(pt.price).toFixed(1)}`)
    .join(" ");

  const priceArea =
    points.length > 1
      ? `${priceLine} L${xOf(points.length - 1).toFixed(1)},${padT + plotH} L${xOf(0).toFixed(1)},${padT + plotH} Z`
      : "";

  const probLine = points
    .map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yProb(pt.probYes).toFixed(1)}`)
    .join(" ");

  const accent = positivePnl ? "#00C805" : "#F6465D";
  const trigY = yProb(triggerProb);
  const focusIdx = hoverIdx ?? activeIndex ?? points.length - 1;
  const focusPt = points[Math.min(points.length - 1, Math.max(0, focusIdx))];
  const focusX = xOf(Math.min(points.length - 1, Math.max(0, focusIdx)));

  const gridYs = [0.2, 0.4, 0.6, 0.8];

  function handlePointerMove(e: React.MouseEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const ratio = Math.min(1, Math.max(0, (relX - padL) / plotW));
    const idx = Math.round(ratio * (points.length - 1));
    setHoverIdx(idx);
  }

  return (
    <div className="w-full select-none">
      {/* Live hover readout strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#8A94A6] mb-2 font-mono-num">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: accent }} />
            <span className="text-[#F3F5F7] font-medium">
              ${focusPt.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
            <span>Perp Mark</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[#3B82F6]" />
            <span className="text-[#F3F5F7] font-medium">
              {(focusPt.probYes * 100).toFixed(1)}% YES
            </span>
            <span>PREDICT pm-AMM</span>
          </span>
          <span className="text-[#5B6475]">{focusPt.label}</span>
        </div>
        {focusPt.tag && (
          <span
            className={`px-2 py-0.5 rounded text-[11px] font-medium ${
              focusPt.tagKind === "block"
                ? "bg-[#F6465D]/15 text-[#F6465D]"
                : "bg-[#00C805]/15 text-[#00C805]"
            }`}
          >
            {focusPt.tag}
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto block cursor-crosshair"
        onMouseMove={handlePointerMove}
        onMouseLeave={() => setHoverIdx(null)}
        onClick={() => {
          if (hoverIdx !== null && onSelectIndex) onSelectIndex(hoverIdx);
        }}
        role="img"
        aria-label="Interactive Drift perp price and PREDICT pm-AMM probability chart"
      >
        <defs>
          <linearGradient id={`price-fill-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accent} stopOpacity="0.16" />
            <stop offset="100%" stopColor={accent} stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {/* Subtle horizontal chart gridlines + right probability axis */}
        {gridYs.map((p) => {
          const y = yProb(p);
          return (
            <g key={p}>
              <line
                x1={padL}
                y1={y}
                x2={padL + plotW}
                y2={y}
                stroke="#1C212B"
                strokeWidth="1"
              />
              <text
                x={padL + plotW + 8}
                y={y + 4}
                fontSize="11"
                fill="#5B6475"
                fontFamily="var(--font-mono), monospace"
              >
                {Math.round(p * 100)}%
              </text>
            </g>
          );
        })}

        {/* Baseline */}
        <line
          x1={padL}
          y1={padT + plotH}
          x2={padL + plotW}
          y2={padT + plotH}
          stroke="#222730"
          strokeWidth="1"
        />

        {/* Price gradient area + line */}
        {priceArea && <path d={priceArea} fill={`url(#price-fill-${uid})`} />}
        <path
          d={priceLine}
          fill="none"
          stroke={accent}
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        {/* PREDICT pm-AMM YES probability line */}
        <path
          d={probLine}
          fill="none"
          stroke="#3B82F6"
          strokeWidth="1.75"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        {/* Trigger threshold dashed line + right-axis pill */}
        <line
          x1={padL}
          y1={trigY}
          x2={padL + plotW}
          y2={trigY}
          stroke="#F6465D"
          strokeWidth="1.25"
          strokeDasharray="4 4"
        />
        <rect
          x={padL + plotW + 4}
          y={trigY - 9}
          width={56}
          height={18}
          rx={4}
          fill="#F6465D"
        />
        <text
          x={padL + plotW + 32}
          y={trigY + 3.5}
          textAnchor="middle"
          fontSize="10.5"
          fontWeight="600"
          fill="#0B0D10"
          fontFamily="var(--font-mono), monospace"
        >
          {direction === "AboveOrEqual" ? "≥" : "≤"}
          {Math.round(triggerProb * 100)}%
        </text>

        {/* Event markers (thin sweep blocked / tranche fired) */}
        {points.map((pt, i) => {
          if (!pt.tag) return null;
          const cx = xOf(i);
          const cy = yProb(pt.probYes);
          const col = pt.tagKind === "block" ? "#F6465D" : "#00C805";
          return (
            <g key={i}>
              <circle cx={cx} cy={cy} r="5" fill="#0B0D10" stroke={col} strokeWidth="2" />
            </g>
          );
        })}

        {/* Hover / active crosshair */}
        <line
          x1={focusX}
          y1={padT}
          x2={focusX}
          y2={padT + plotH}
          stroke="#363F4E"
          strokeWidth="1"
          strokeDasharray="2 3"
        />
        <circle
          cx={focusX}
          cy={yPrice(focusPt.price)}
          r="4.5"
          fill={accent}
          stroke="#0B0D10"
          strokeWidth="2"
        />
        <circle
          cx={focusX}
          cy={yProb(focusPt.probYes)}
          r="4"
          fill="#3B82F6"
          stroke="#0B0D10"
          strokeWidth="2"
        />

        {/* X-axis ticks */}
        {points.map((pt, i) => {
          const step = Math.max(1, Math.floor(points.length / 6));
          if (i !== 0 && i !== points.length - 1 && i % step !== 0) return null;
          return (
            <text
              key={i}
              x={xOf(i)}
              y={H - 8}
              textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}
              fontSize="10.5"
              fill="#5B6475"
              fontFamily="var(--font-mono), monospace"
            >
              {pt.label}
            </text>
          );
        })}
      </svg>
    </div>
  );
}
