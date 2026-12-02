"use client";

import React, { useEffect, useId, useRef, useState } from "react";

export interface CandlePoint {
  tsSec?: number;
  label: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  probYes: number; // 0..1
  tag?: string;
  tagKind?: "fill" | "block";
}

interface TaperChartSvgProps {
  candles: CandlePoint[];
  entryPrice: number;
  oracleMarkPrice: number;
  triggerProb: number; // 0..1
  direction: "AboveOrEqual" | "BelowOrEqual";
  timeframe?: string;
  sourceLabel?: string;
  activeIndex?: number;
  onSelectIndex?: (idx: number) => void;
}

function fmtAxisPrice(p: number) {
  if (p >= 1000) return p.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return p.toFixed(2);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatUniformTick(c: CandlePoint, timeframe?: string): string {
  if (!c.tsSec || timeframe === "Replay") return c.label;
  const d = new Date(c.tsSec * 1000);
  const mon = MONTHS[d.getUTCMonth()];
  const day = d.getUTCDate();
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  if (timeframe === "15m") return `${mon} ${day} ${hh}:${mm}`;
  if (timeframe === "4H") return `${mon} ${day}`;
  return `${mon} ${day} ${hh}:00`;
}

interface ChartCanvasProps {
  candles: CandlePoint[];
  entryPrice: number;
  oracleMarkPrice: number;
  triggerProb: number;
  direction: "AboveOrEqual" | "BelowOrEqual";
  timeframe?: string;
  W: number;
  H: number;
  padR: number;
  compact: boolean;
  focusIdx: number;
  onHover: (idx: number | null) => void;
  onSelect?: (idx: number) => void;
}

function ChartCanvas({
  candles,
  entryPrice,
  oracleMarkPrice,
  triggerProb,
  direction,
  timeframe,
  W,
  H,
  padR,
  compact,
  focusIdx,
  onHover,
  onSelect,
}: ChartCanvasProps) {
  const uid = useId().replace(/:/g, "");
  const padL = 6;
  const padT = 14;
  const padB = compact ? 22 : 24;

  // Proportional ~71/29 split across all desktop heights so tall 1200px viewports stay balanced
  const subTotalH = compact ? 104 : Math.max(122, Math.round(H * 0.29));
  const splitY = H - padB - subTotalH;
  const volBandH = compact ? 22 : Math.min(44, Math.max(28, Math.round((splitY - padT) * 0.11)));
  const priceBottom = splitY - volBandH - 12;
  const priceH = Math.max(60, priceBottom - padT);
  const subTop = splitY + (compact ? 18 : 20);
  const subH = Math.max(46, H - padB - subTop - 8);
  const plotW = Math.max(120, W - padL - padR);

  const n = Math.max(1, candles.length);
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const rawMax = Math.max(...highs, oracleMarkPrice);
  const rawMin = Math.min(...lows, oracleMarkPrice);
  const span = Math.max(rawMax - rawMin, rawMax * 0.006, 0.25);
  const maxP = rawMax + span * 0.08;
  const minP = rawMin - span * 0.1;
  const maxVol = Math.max(1, ...candles.map((c) => c.volume));

  const rightBufferPx = compact ? 8 : 22;
  const stepX = (plotW - rightBufferPx) / n;
  const bodyW = Math.max(3, Math.min(compact ? 6.5 : 10, stepX * 0.64));
  const xOf = (i: number) => padL + i * stepX + stepX / 2;
  const yPrice = (p: number) => padT + ((maxP - p) / (maxP - minP)) * priceH;

  // Dynamic auto-fitted probability Y-domain with generous upper headroom so top bound always shows cleanly
  const probs = candles.map((c) => c.probYes);
  const rawProbMin = Math.min(...probs, triggerProb);
  const rawProbMax = Math.max(...probs, triggerProb);
  let probMin = Math.max(0, Math.floor((rawProbMin - 0.08) * 20) / 20);
  let probMax = Math.min(1, Math.ceil((rawProbMax + 0.13) * 20) / 20);
  if (probMax - probMin < 0.35) {
    const mid = (probMin + probMax) / 2;
    probMin = Math.max(0, Math.floor((mid - 0.18) * 20) / 20);
    probMax = Math.min(1, Math.ceil((mid + 0.18) * 20) / 20);
  }
  const yProb = (prob: number) => {
    const clamped = Math.min(probMax, Math.max(probMin, prob));
    return subTop + ((probMax - clamped) / Math.max(0.05, probMax - probMin)) * subH;
  };

  const last = candles[n - 1];
  const safeFocus = Math.min(n - 1, Math.max(0, focusIdx));
  const focus = candles[safeFocus];
  const focusX = xOf(safeFocus);

  const markY = yPrice(oracleMarkPrice);
  const spotY = yPrice(last.close);
  const showSeparateSpot = Math.abs(spotY - markY) >= 24;
  const trigY = yProb(triggerProb);
  const curProbY = yProb(last.probYes);

  // Always render current YES pill with crisp >=6px gap from trigger pill (15px pills -> 21px centers)
  const probPillGap = 21;
  let curProbPillY = curProbY;
  const curProbOffset = Math.abs(curProbY - trigY) < probPillGap;
  if (curProbOffset) {
    curProbPillY = curProbY >= trigY ? trigY + probPillGap : trigY - probPillGap;
  }
  curProbPillY = Math.min(H - padB - 10, Math.max(subTop + 8, curProbPillY));

  const entryInRange = entryPrice >= minP && entryPrice <= maxP;
  const entryY = entryInRange ? yPrice(entryPrice) : null;
  // On mobile when off-range, surface Entry cleanly in the mobile chart legend so lower price ticks stay visible
  const showEntryAxisPill =
    entryY !== null &&
    Math.abs(entryY - markY) >= 22 &&
    (!showSeparateSpot || Math.abs(entryY - spotY) >= 22);

  // Uniform price tick intervals with >=22px collision culling around MARK/ENTRY pills
  const tickFracs = compact ? [0.06, 0.36, 0.66, 0.96] : [0.05, 0.275, 0.5, 0.725, 0.95];
  const priceTicks = tickFracs.map((t) => maxP - t * (maxP - minP));

  // 4 evenly-spaced probability gridlines so midpoint (e.g. 50%) always displays cleanly
  const probSpan = probMax - probMin;
  const probTicks = [
    probMax,
    Math.round((probMin + (probSpan * 2) / 3) * 20) / 20,
    Math.round((probMin + probSpan / 3) * 20) / 20,
    probMin,
  ];

  const probPath = candles
    .map((c, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yProb(c.probYes).toFixed(1)}`)
    .join(" ");
  const probAreaPath = `${probPath} L${xOf(n - 1).toFixed(1)},${(subTop + subH).toFixed(1)} L${xOf(0).toFixed(
    1
  )},${(subTop + subH).toFixed(1)} Z`;

  // Exact uniform X-axis ticks: 25 hourly bars on mobile -> [0, 12, 24] = exact +12h intervals
  const visibleTickIndices: number[] = [];
  if (n <= 1) {
    visibleTickIndices.push(0);
  } else if (compact) {
    visibleTickIndices.push(0, Math.floor((n - 1) / 2), n - 1);
  } else {
    const minTickGapPx = 136;
    visibleTickIndices.push(0);
    let lastX = xOf(0);
    const endX = Math.min(xOf(n - 1), padL + plotW - 6);
    const approxSlots = Math.max(4, Math.floor(plotW / minTickGapPx));
    const stride = Math.max(1, Math.round((n - 1) / approxSlots));
    for (let i = stride; i < n - 1; i += stride) {
      const xi = xOf(i);
      if (xi - lastX >= minTickGapPx && endX - xi >= minTickGapPx) {
        visibleTickIndices.push(i);
        lastX = xi;
      }
    }
    if (endX - lastX >= minTickGapPx * 0.7) {
      visibleTickIndices.push(n - 1);
    }
  }

  const axisFont = "10.5";
  const tickGuardPx = compact ? 18 : 22;

  function handleMouseMove(e: React.MouseEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const idx = Math.floor((relX - padL) / stepX);
    onHover(Math.min(n - 1, Math.max(0, idx)));
  }

  const markUp = oracleMarkPrice >= entryPrice;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width={compact ? undefined : W}
      height={compact ? undefined : H}
      className={compact ? "w-full h-auto block cursor-crosshair" : "w-full h-full block cursor-crosshair"}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => onHover(null)}
      onClick={() => onSelect && onSelect(safeFocus)}
      role="img"
      aria-label="Coinbase spot OHLCV candlestick chart with Pyth/Drift mark line and synchronized PREDICT pm-AMM probability indicator"
    >
      <defs>
        <linearGradient id={`prob-fill-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#60A5FA" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#60A5FA" stopOpacity="0.0" />
        </linearGradient>
      </defs>

      {/* Right price-axis divider */}
      <line x1={padL + plotW} y1={0} x2={padL + plotW} y2={H - padB} stroke="#1B2029" strokeWidth="1" />

      {/* Upper price pane gridlines + strictly collision-culled right-axis reference ticks */}
      {priceTicks.map((val, idx) => {
        const y = yPrice(val);
        const collides =
          Math.abs(y - markY) < tickGuardPx ||
          (showSeparateSpot && Math.abs(y - spotY) < tickGuardPx) ||
          (showEntryAxisPill && entryY !== null && Math.abs(y - entryY) < tickGuardPx);
        return (
          <g key={idx}>
            <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="#141821" strokeWidth="1" />
            {!collides && (
              <text
                x={padL + plotW + 8}
                y={y + 3.5}
                fontSize={axisFont}
                fill="#687282"
                fontFamily="var(--font-mono), monospace"
              >
                {fmtAxisPrice(val)}
              </text>
            )}
          </g>
        );
      })}

      {/* Dedicated Volume Strip strictly below candle range with 6px clear gap above pane divider */}
      <line x1={padL} y1={priceBottom + 5} x2={padL + plotW} y2={priceBottom + 5} stroke="#12161E" strokeWidth="1" />
      {candles.map((c, i) => {
        const vh = (c.volume / maxVol) * Math.max(12, volBandH - 5);
        const up = c.close >= c.open;
        return (
          <rect
            key={`v-${i}`}
            x={xOf(i) - bodyW / 2}
            y={splitY - 6 - vh}
            width={bodyW}
            height={Math.max(1.5, vh)}
            fill={up ? "#0ECB81" : "#F6465D"}
            fillOpacity="0.18"
          />
        );
      })}

      {/* Entry horizontal reference hairline */}
      {entryY !== null && (
        <line
          x1={padL}
          y1={entryY}
          x2={padL + plotW}
          y2={entryY}
          stroke="#4E586B"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
      )}

      {/* Coinbase Spot OHLC Candlesticks */}
      {candles.map((c, i) => {
        const cx = xOf(i);
        const up = c.close >= c.open;
        const col = up ? "#0ECB81" : "#F6465D";
        const top = yPrice(Math.max(c.open, c.close));
        const bot = yPrice(Math.min(c.open, c.close));
        const h = Math.max(1.5, bot - top);
        return (
          <g key={`c-${i}`}>
            <line x1={cx} y1={yPrice(c.high)} x2={cx} y2={yPrice(c.low)} stroke={col} strokeWidth="1.15" />
            <rect x={cx - bodyW / 2} y={top} width={bodyW} height={h} fill={col} />
          </g>
        );
      })}

      {/* Unified Single-Line 10px ENTRY Pill in right-axis gutter (shown when in-range) */}
      {showEntryAxisPill && entryY !== null && (
        <g>
          <rect
            x={padL + plotW + 1}
            y={entryY - 9}
            width={padR - 3}
            height={18}
            rx={2}
            fill="#1D2432"
            stroke="#334056"
            strokeWidth="0.75"
          />
          <text
            x={padL + plotW + (padR - 1) / 2}
            y={entryY + 3.4}
            textAnchor="middle"
            fontSize="10"
            fontWeight="500"
            fill="#D6DEE9"
            fontFamily="var(--font-mono), monospace"
          >
            ENT {fmtAxisPrice(entryPrice)}
          </text>
        </g>
      )}

      {/* Optional separate Coinbase Spot close tag when basis diverges visually */}
      {showSeparateSpot && (
        <g>
          <line x1={padL} y1={spotY} x2={padL + plotW} y2={spotY} stroke="#5E6673" strokeWidth="1" strokeDasharray="2 3" />
          <rect x={padL + plotW + 1} y={spotY - 8.5} width={padR - 3} height={17} rx={2} fill="#1B212C" />
          <text
            x={padL + plotW + (padR - 1) / 2}
            y={spotY + 3.4}
            textAnchor="middle"
            fontSize="10"
            fill="#9BA5B4"
            fontFamily="var(--font-mono), monospace"
          >
            SPOT {fmtAxisPrice(last.close)}
          </text>
        </g>
      )}

      {/* Unified Single-Line 10px MARK Pill in right-axis gutter (identical across desktop & mobile!) */}
      <line
        x1={padL}
        y1={markY}
        x2={padL + plotW}
        y2={markY}
        stroke={markUp ? "#0ECB81" : "#F6465D"}
        strokeWidth="1"
        strokeDasharray="2 2"
        strokeOpacity="0.72"
      />
      <rect
        x={padL + plotW + 1}
        y={markY - 9}
        width={padR - 3}
        height={18}
        rx={2}
        fill={markUp ? "#0ECB81" : "#F6465D"}
      />
      <text
        x={padL + plotW + (padR - 1) / 2}
        y={markY + 3.5}
        textAnchor="middle"
        fontSize="10"
        fontWeight="700"
        fill="#0B0D11"
        fontFamily="var(--font-mono), monospace"
      >
        PYTH {fmtAxisPrice(oracleMarkPrice)}
      </text>

      {/* Synchronized Sub-Pane: PREDICT pm-AMM YES Probability (flat graphite, clean dashed trigger line) */}
      <line x1={0} y1={splitY} x2={W} y2={splitY} stroke="#1E232D" strokeWidth="1" />
      <text
        x={padL + 4}
        y={splitY + 14}
        fontSize={compact ? "9.5" : "10"}
        fill="#687282"
        fontWeight="500"
        fontFamily="var(--font-mono), monospace"
      >
        {compact
          ? `pm-AMM YES (${Math.round(probMin * 100)}–${Math.round(probMax * 100)}%)`
          : `PREDICT pm-AMM YES PROBABILITY · SCALE ${Math.round(probMin * 100)}%–${Math.round(probMax * 100)}%`}
      </text>

      {probTicks.map((p) => {
        const y = yProb(p);
        const collides = Math.abs(y - trigY) < 16 || Math.abs(y - curProbPillY) < 16;
        return (
          <g key={p}>
            <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="#141821" strokeWidth="1" />
            {!collides && (
              <text
                x={padL + plotW + 8}
                y={y + 3.5}
                fontSize={axisFont}
                fill="#687282"
                fontFamily="var(--font-mono), monospace"
              >
                {Math.round(p * 100)}%
              </text>
            )}
          </g>
        );
      })}

      {/* Soft blue area gradient + crisp probability curve */}
      <path d={probAreaPath} fill={`url(#prob-fill-${uid})`} />
      <path d={probPath} fill="none" stroke="#60A5FA" strokeWidth="1.75" strokeLinejoin="round" />

      {/* Trigger dashed line + crisp right-axis pill (no muddy maroon slab) */}
      <line
        x1={padL}
        y1={trigY}
        x2={padL + plotW}
        y2={trigY}
        stroke="#F6465D"
        strokeWidth="1.15"
        strokeDasharray="3 3"
      />
      <rect x={padL + plotW + 1} y={trigY - 7.5} width={padR - 3} height={15} rx={2} fill="#F6465D" fillOpacity="0.86" />
      <text
        x={padL + plotW + (padR - 1) / 2}
        y={trigY + 3.2}
        textAnchor="middle"
        fontSize="10"
        fontWeight="600"
        fill="#0B0D11"
        fontFamily="var(--font-mono), monospace"
      >
        CUT {direction === "AboveOrEqual" ? "≥" : "≤"}
        {Math.round(triggerProb * 100)}%
      </text>

      {/* Current YES probability right-axis pill — ALWAYS rendered with >=6px gap + subtle leader tick when offset */}
      <g>
        {curProbOffset && (
          <polyline
            points={`${padL + plotW - 4},${curProbY.toFixed(1)} ${padL + plotW},${curProbPillY.toFixed(1)}`}
            fill="none"
            stroke="#60A5FA"
            strokeWidth="1"
            strokeOpacity="0.7"
          />
        )}
        <rect x={padL + plotW + 1} y={curProbPillY - 7.5} width={padR - 3} height={15} rx={2} fill="#2563EB" fillOpacity="0.86" />
        <text
          x={padL + plotW + (padR - 1) / 2}
          y={curProbPillY + 3.2}
          textAnchor="middle"
          fontSize="10"
          fontWeight="600"
          fill="#EAECEF"
          fontFamily="var(--font-mono), monospace"
        >
          NOW {(last.probYes * 100).toFixed(0)}%
        </text>
      </g>

      {/* Event markers (Replay) */}
      {candles.map((c, i) => {
        if (!c.tag) return null;
        const cx = xOf(i);
        const cy = yProb(c.probYes);
        const col = c.tagKind === "block" ? "#F6465D" : "#0ECB81";
        return <circle key={`m-${i}`} cx={cx} cy={cy} r="3.8" fill="#0B0D11" stroke={col} strokeWidth="2" />;
      })}

      {/* Synchronized vertical crosshair */}
      <line
        x1={focusX}
        y1={padT}
        x2={focusX}
        y2={H - padB}
        stroke="#3A4252"
        strokeWidth="1"
        strokeDasharray="2 2"
      />
      <circle cx={focusX} cy={yProb(focus.probYes)} r="3.3" fill="#60A5FA" stroke="#0B0D11" strokeWidth="1.5" />

      {/* Bottom time axis (uniform date format, exact +12h mobile ticks, UTC gutter) */}
      <line x1={0} y1={H - padB} x2={W} y2={H - padB} stroke="#1B2029" strokeWidth="1" />
      {visibleTickIndices.map((idx) => {
        const lbl = formatUniformTick(candles[idx], timeframe);
        const isLast = idx === n - 1;
        const tx = isLast ? Math.min(xOf(idx), padL + plotW - 6) : xOf(idx);
        return (
          <text
            key={`t-${idx}`}
            x={tx}
            y={H - 7}
            textAnchor={idx === 0 ? "start" : isLast ? "end" : "middle"}
            fontSize={compact ? "10" : axisFont}
            fill="#687282"
            fontFamily="var(--font-mono), monospace"
          >
            {lbl}
          </text>
        );
      })}
      <text
        x={padL + plotW + (padR - 1) / 2}
        y={H - 7}
        textAnchor="middle"
        fontSize="9.5"
        fill="#5E6673"
        fontFamily="var(--font-mono), monospace"
      >
        UTC
      </text>
    </svg>
  );
}

export function TaperChartSvg({
  candles,
  entryPrice,
  oracleMarkPrice,
  triggerProb,
  direction,
  timeframe,
  sourceLabel = "Solana DEX (Orca)",
  activeIndex,
  onSelectIndex,
}: TaperChartSvgProps) {
  const [hoverDeskIdx, setHoverDeskIdx] = useState<number | null>(null);
  const [hoverMobIdx, setHoverMobIdx] = useState<number | null>(null);
  const deskBoxRef = useRef<HTMLDivElement | null>(null);
  const [deskSize, setDeskSize] = useState<{ w: number; h: number }>({ w: 1080, h: 430 });

  useEffect(() => {
    const el = deskBoxRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width >= 320 && rect.height >= 260) {
        setDeskSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 25 hourly candles on mobile = exact 24h window -> exact uniform +12h ticks [0, 12, 24]
  const mobileCandles = candles.slice(-25);
  const deskFocusIdx = hoverDeskIdx ?? activeIndex ?? candles.length - 1;
  const mobFocusIdx = hoverMobIdx ?? mobileCandles.length - 1;
  const focus = candles[Math.min(candles.length - 1, Math.max(0, deskFocusIdx))] || candles[candles.length - 1];
  const isFocusUp = focus.close >= focus.open;
  const basisBps =
    focus.close > 0 ? ((oracleMarkPrice - focus.close) / focus.close) * 10_000 : 0;
  const focusTimeDisplay = formatUniformTick(focus, timeframe);

  return (
    <div className="flex-1 min-h-0 flex flex-col w-full select-none bg-[#0B0D11]">
      {/* Single-line OHLCV + Spot vs Pyth Mark provenance header */}
      <div className="h-7 px-3.5 border-b border-[#161A22] flex items-center justify-between gap-3 text-[11px] font-mono-num shrink-0 overflow-hidden">
        {/* Desktop (>= sm) */}
        <div className="hidden sm:flex items-center gap-x-2.5 text-[#848E9C] whitespace-nowrap overflow-hidden min-w-0">
          <span className="text-[#5E6673]">{sourceLabel}</span>
          <span>
            O <span className={isFocusUp ? "text-[#0ECB81]" : "text-[#F6465D]"}>{fmtAxisPrice(focus.open)}</span>
          </span>
          <span>
            H <span className={isFocusUp ? "text-[#0ECB81]" : "text-[#F6465D]"}>{fmtAxisPrice(focus.high)}</span>
          </span>
          <span>
            L <span className={isFocusUp ? "text-[#0ECB81]" : "text-[#F6465D]"}>{fmtAxisPrice(focus.low)}</span>
          </span>
          <span>
            C <span className={isFocusUp ? "text-[#0ECB81]" : "text-[#F6465D]"}>{fmtAxisPrice(focus.close)}</span>
          </span>
          <span className="text-[#2B3240]">|</span>
          <span>
            Pyth Oracle <span className="text-[#EAECEF]">{fmtAxisPrice(oracleMarkPrice)}</span>{" "}
            <span className="text-[#5E6673]">
              ({basisBps >= 0 ? "+" : ""}
              {basisBps.toFixed(1)} bps)
            </span>
          </span>
          <span className="text-[#2B3240]">|</span>
          <span>
            YES <span className="text-[#60A5FA] font-medium">{(focus.probYes * 100).toFixed(1)}%</span>
          </span>
          <span className="text-[#5E6673]">{focusTimeDisplay} UTC</span>
        </div>

        {/* Mobile (< sm): Explicit Spot · Pyth Oracle (+basis) · Off-scale Entry + YES */}
        <div className="flex sm:hidden items-center gap-x-1.5 text-[#848E9C] whitespace-nowrap overflow-hidden min-w-0 text-[10.5px]">
          <span>
            Spot <span className={isFocusUp ? "text-[#0ECB81]" : "text-[#F6465D]"}>{fmtAxisPrice(focus.close)}</span>
          </span>
          <span className="text-[#2B3240]">·</span>
          <span>
            Pyth <span className="text-[#EAECEF]">{fmtAxisPrice(oracleMarkPrice)}</span>{" "}
            <span className="text-[#5E6673]">
              ({basisBps >= 0 ? "+" : ""}
              {basisBps.toFixed(0)}bp)
            </span>
          </span>
          <span className="text-[#2B3240]">·</span>
          <span>
            Ent <span className="text-[#CBD5E1]">{fmtAxisPrice(entryPrice)}</span>
          </span>
          <span className="text-[#2B3240]">|</span>
          <span>
            YES <span className="text-[#60A5FA] font-medium">{(focus.probYes * 100).toFixed(0)}%</span>
          </span>
        </div>

        {focus.tag && (
          <span
            className={`px-1.5 py-0.5 rounded-[3px] text-[10.5px] font-medium shrink-0 whitespace-nowrap ${
              focus.tagKind === "block"
                ? "bg-[#F6465D]/15 text-[#F6465D]"
                : "bg-[#0ECB81]/15 text-[#0ECB81]"
            }`}
          >
            {focus.tag}
          </span>
        )}
      </div>

      {/* Desktop 1:1 native-pixel responsive chart (>= md) */}
      <div ref={deskBoxRef} className="hidden md:block flex-1 min-h-[340px] relative overflow-hidden">
        <ChartCanvas
          candles={candles}
          entryPrice={entryPrice}
          oracleMarkPrice={oracleMarkPrice}
          triggerProb={triggerProb}
          direction={direction}
          timeframe={timeframe}
          W={deskSize.w}
          H={deskSize.h}
          padR={84}
          compact={false}
          focusIdx={deskFocusIdx}
          onHover={setHoverDeskIdx}
          onSelect={onSelectIndex}
        />
      </div>

      {/* Dedicated 390px Mobile candlestick chart (< md) */}
      <div className="md:hidden">
        <ChartCanvas
          candles={mobileCandles}
          entryPrice={entryPrice}
          oracleMarkPrice={oracleMarkPrice}
          triggerProb={triggerProb}
          direction={direction}
          timeframe={timeframe}
          W={382}
          H={284}
          padR={76}
          compact={true}
          focusIdx={mobFocusIdx}
          onHover={setHoverMobIdx}
          onSelect={
            onSelectIndex
              ? (i) => onSelectIndex(Math.max(0, candles.length - mobileCandles.length + i))
              : undefined
          }
        />
      </div>
    </div>
  );
}
