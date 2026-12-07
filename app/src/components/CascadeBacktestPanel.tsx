"use client";

import React, { useEffect, useState } from "react";
import type { HistoricalBacktestResult } from "@/app/api/backtest/route";

export function CascadeBacktestPanel({ defaultProduct = "SOL-USD" }: { defaultProduct?: string }) {
  const [product, setProduct] = useState<string>(defaultProduct);
  const [leverage, setLeverage] = useState<number>(5);
  const [data, setData] = useState<HistoricalBacktestResult | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    fetch(`/api/backtest?product=${encodeURIComponent(product)}&leverage=${leverage}`)
      .then((r) => r.json())
      .then((json) => {
        if (!alive) return;
        if (json?.equityCurve) {
          setData(json);
        } else {
          setError(json?.error || "Failed to load historical OHLCV");
        }
      })
      .catch(() => {
        if (alive) setError("Network error loading live historical OHLCV");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [product, leverage]);

  const W = 560;
  const H = 112;
  const padL = 44;
  const padR = 10;
  const padT = 10;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const curve = data?.equityCurve ?? [];
  const maxEq = Math.max(
    11_000,
    ...curve.map((p) => Math.max(p.unprotectedEq, p.stopLossEq, p.taperEq))
  );

  const toPath = (pick: (p: HistoricalBacktestResult["equityCurve"][number]) => number) => {
    if (curve.length < 2) return "";
    return curve
      .map((pt, idx) => {
        const x = padL + (idx / (curve.length - 1)) * plotW;
        const y = padT + (1 - Math.max(0, pick(pt)) / maxEq) * plotH;
        return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  };

  return (
    <div className="p-3 space-y-2.5 text-[11.5px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[#EAECEF] font-medium">Spot-candle backtest</span>
          <span className="font-mono-num text-[10.5px] text-[#687282]">
            {data
              ? `${data.startDate}–${data.endDate} · ${product.replace("-USD", "")} ${data.spotReturnPct > 0 ? "+" : ""}${data.spotReturnPct}%`
              : "Loading Coinbase 6H candles…"}
          </span>
        </div>

        <div className="flex items-center gap-1.5 font-mono-num text-[11px]">
          {["SOL-USD", "BTC-USD", "ETH-USD"].map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setProduct(p)}
              className={`px-2 py-0.5 rounded-[4px] border cursor-pointer ${
                product === p
                  ? "bg-[#1A202B] border-[#3E485C] text-[#EAECEF]"
                  : "bg-[#11151C] border-[#1E232D] text-[#687282] hover:text-[#EAECEF]"
              }`}
            >
              {p.replace("-USD", "")}
            </button>
          ))}
          <span className="text-[#2B3240]">|</span>
          {[3, 5, 8].map((lev) => (
            <button
              key={lev}
              type="button"
              onClick={() => setLeverage(lev)}
              className={`px-1.5 py-0.5 rounded-[4px] border cursor-pointer ${
                leverage === lev
                  ? "bg-[#0ECB81]/15 border-[#0ECB81]/50 text-[#0ECB81]"
                  : "bg-[#11151C] border-[#1E232D] text-[#687282] hover:text-[#EAECEF]"
              }`}
            >
              {lev}×
            </button>
          ))}
        </div>
      </div>

      {loading && !data ? (
        <div className="h-[130px] flex items-center justify-center font-mono-num text-[#687282]">
          Loading 6H candles for {product}…
        </div>
      ) : error ? (
        <div className="h-[110px] flex items-center justify-center font-mono-num text-[#F6465D]">{error}</div>
      ) : data ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
          {/* Real 350-Bar Equity Curve SVG */}
          <div className="lg:col-span-7 bg-[#0B0D11] border border-[#1A1F29] rounded-[5px] p-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono-num mb-1">
              <div className="flex items-center gap-3">
                <span className="text-[#0ECB81]">— Taper (${data.metrics.taper.finalEquity.toLocaleString()})</span>
                <span className="text-[#60A5FA]">— -6% Stop (${data.metrics.stopLoss.finalEquity.toLocaleString()})</span>
                <span className="text-[#F6465D]">
                  --- Unprotected {leverage}× ({data.metrics.unprotected.liquidations > 0 ? "LIQ $0" : `$${data.metrics.unprotected.finalEquity.toLocaleString()}`})
                </span>
              </div>
              <span className="text-[#0ECB81] font-semibold">
                {data.metrics.taper.edgeVsUnprotectedUsd >= 0 ? "+" : ""}$
                {data.metrics.taper.edgeVsUnprotectedUsd.toLocaleString()} vs unprotected
              </span>
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-[112px] block">
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const y = padT + (1 - frac) * plotH;
                const val = Math.round(frac * maxEq);
                const showLabel = frac === 0 || frac === 0.5 || frac === 1;
                return (
                  <g key={frac}>
                    <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#171C26" strokeWidth="1" />
                    {showLabel && (
                      <text x={padL - 5} y={y + 3} textAnchor="end" fill="#5E6673" fontSize="9" fontFamily="monospace">
                        {val === 0 ? "$0" : `$${(val / 1000).toFixed(0)}k`}
                      </text>
                    )}
                  </g>
                );
              })}
              <path d={toPath((p) => p.unprotectedEq)} fill="none" stroke="#F6465D" strokeWidth="1.4" strokeDasharray="4 3" opacity="0.85" />
              <path d={toPath((p) => p.stopLossEq)} fill="none" stroke="#60A5FA" strokeWidth="1.4" opacity="0.8" />
              <path d={toPath((p) => p.taperEq)} fill="none" stroke="#0ECB81" strokeWidth="2" />
              <text x={padL} y={H - 3} fill="#5E6673" fontSize="9" fontFamily="monospace">
                {data.startDate} (${data.startPrice})
              </text>
              <text x={W - padR} y={H - 3} textAnchor="end" fill="#5E6673" fontSize="9" fontFamily="monospace">
                {data.endDate} (${data.endPrice})
              </text>
            </svg>
            <div className="text-[10px] text-[#5E6673] pt-1">
              Simulated on Coinbase 6H spot candles; hedge priced at model depth, not historical PREDICT fills.
            </div>
          </div>

          {/* Dated Drawdown Windows */}
          <div className="lg:col-span-5 space-y-1.5 font-mono-num text-[11px]">
            <div className="flex items-center justify-between text-[10px] text-[#687282]">
              <span>Worst {product.replace("-USD", "")} drawdowns</span>
              <span>{data.metrics.taper.taperTranchesFired} cuts · {data.metrics.taper.spoofSpikesBlocked} thin blocked</span>
            </div>
            <div className="divide-y divide-[#151922] border border-[#1A1F29] rounded-[5px] bg-[#0B0D11]">
              {data.crashWindows.map((w, idx) => (
                <div key={idx} className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[#EAECEF]">
                      {w.startDate}→{w.endDate}{" "}
                      <span className="text-[#F6465D]">({w.drawdownPct.toFixed(1)}%)</span>
                    </div>
                    <div className="text-[10px] text-[#5E6673]">
                      ${w.peakPrice.toFixed(2)} → ${w.troughPrice.toFixed(2)}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className={w.unprotectedLiq ? "text-[#F6465D] font-semibold" : "text-[#848E9C]"}>
                      Unprotected: {w.unprotectedLiq ? "LIQ -$10k" : `${w.unprotectedPnl < 0 ? "-" : ""}$${Math.abs(w.unprotectedPnl).toLocaleString()}`}
                    </div>
                    <div className="text-[#0ECB81]">
                      Taper: {w.taperPnl < 0 ? "-" : ""}${Math.abs(w.taperPnl).toLocaleString()}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
