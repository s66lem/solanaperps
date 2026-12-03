"use client";

import React from "react";

export interface DevnetPolicyRow {
  pubkey: string;
  trancheId: number;
  triggerProbPct: number;
  minDepthUsdg?: number;
  maxReduceBase: number;
  armedSlot?: number;
  permissionless?: boolean;
  crankBountySol?: number;
  cancelRestingOrders?: boolean;
  isCopula?: boolean;
  copulaCorrBps?: number;
  isSpread?: boolean;
  legBMarketIndex?: number;
  maxDeltaDriftUsdc?: number;
}

export function LiveDevnetTable({ policies }: { policies: DevnetPolicyRow[] }) {
  return (
    <table className="w-full text-left border-collapse text-[12px]">
      <thead>
        <tr className="border-b border-[#181C25] text-[10.5px] text-[#5E6673] uppercase tracking-[0.04em]">
          <th className="py-2.5 pl-4 pr-3 font-medium">Live Devnet PDA</th>
          <th className="py-2.5 px-3 font-medium">Trigger / Min Depth</th>
          <th className="py-2.5 px-3 font-medium">Reduce Cap</th>
          <th className="py-2.5 px-3 font-medium">Mode / Copula</th>
          <th className="py-2.5 px-3 font-medium">Crank Bounty</th>
          <th className="py-2.5 pl-3 pr-4 text-right font-medium">Explorer</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-[#151922] font-mono-num">
        {policies.map((p) => (
          <tr key={p.pubkey} className="hover:bg-[#12161E]">
            <td className="py-2 pl-4 pr-3 whitespace-nowrap text-[#EAECEF]">
              <span className="text-[#0ECB81] mr-1.5">{p.isSpread ? "SP" : `T${p.trancheId}`}</span>
              {p.pubkey.slice(0, 8)}…{p.pubkey.slice(-6)}
            </td>
            <td className="py-2 px-3 whitespace-nowrap text-[#EAECEF]">
              ≥{p.triggerProbPct}% <span className="text-[#5E6673]">min ${p.minDepthUsdg ?? 150}</span>
            </td>
            <td className="py-2 px-3 whitespace-nowrap text-[#EAECEF]">
              {p.isSpread ? `-${p.maxReduceBase} SOL / ETH` : `-${p.maxReduceBase} SOL`}
            </td>
            <td className="py-2 px-3 whitespace-nowrap">
              <span className={p.isSpread ? "text-[#F0B90B]" : p.isCopula ? "text-[#60A5FA]" : "text-[#848E9C]"}>
                {p.isSpread
                  ? `Spread 2-Leg (≤$${p.maxDeltaDriftUsdc ?? 25} Δ)`
                  : p.isCopula
                  ? `Copula 2× (ρ=${((p.copulaCorrBps ?? 0) / 10000).toFixed(2)})`
                  : "Single Pool"}
              </span>
              {p.cancelRestingOrders && (
                <span className="ml-1.5 text-[10.5px] text-[#0ECB81]">· Lockout</span>
              )}
            </td>
            <td className="py-2 px-3 whitespace-nowrap">
              {p.permissionless ? (
                <span className="text-[#0ECB81]">{(p.crankBountySol ?? 0).toFixed(4)}◎ Open</span>
              ) : (
                <span className="text-[#5E6673]">Owner-Keyed</span>
              )}
            </td>
            <td className="py-2 pl-3 pr-4 text-right whitespace-nowrap">
              <a
                href={`https://explorer.solana.com/address/${p.pubkey}?cluster=devnet`}
                target="_blank"
                rel="noreferrer"
                className="text-[#60A5FA] hover:underline"
              >
                Inspect ↗
              </a>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
