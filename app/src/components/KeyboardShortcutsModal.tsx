"use client";

import React from "react";

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
  isMac: boolean;
}

const GROUPS = [
  {
    title: "Navigation",
    items: [
      { keys: ["1", "2", "3"], label: "Switch SOL / BTC / ETH perp" },
      { keys: ["P", "L", "S", "H"], label: "Ticket tab: Protect / Ladder / Spread / Hedge" },
      { keys: ["Shift", "1–5"], label: "Bottom tab: Positions / Payoff / Backtest / Activity / Tests" },
      { keys: ["J", "K"], label: "Select next / previous position row" },
    ],
  },
  {
    title: "Order Ticket",
    items: [
      { keys: ["Q", "W", "E", "R"], label: "Set reduce size: 25% / 50% / 75% / Safe" },
      { keys: ["↑", "↓"], label: "Nudge trigger threshold ±1% (Shift ±5%)" },
      { keys: ["Ctrl", "↵"], label: "Arm or update trigger (works inside inputs)" },
      { keys: ["Shift", "X"], label: "Revoke selected trigger" },
    ],
  },
  {
    title: "General & Replay",
    items: [
      { keys: ["Ctrl", "K"], label: "Open command palette (or /)" },
      { keys: ["Space"], label: "Play / pause cascade replay" },
      { keys: ["←", "→"], label: "Step cascade replay bar by bar" },
      { keys: ["Esc"], label: "Close overlay or blur input" },
    ],
  },
];

export function KeyboardShortcutsModal({ open, onClose, isMac }: KeyboardShortcutsModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-[8px] bg-[#0E1117] border border-[#2B3240] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-2.5 border-b border-[#1E232D] flex items-center justify-between">
          <span className="text-[13px] font-medium text-[#EAECEF]">Keyboard shortcuts</span>
          <button
            type="button"
            onClick={onClose}
            className="text-[11px] font-mono-num text-[#687282] hover:text-[#EAECEF] cursor-pointer"
          >
            Esc
          </button>
        </div>
        <div className="p-4 space-y-4 text-[12px]">
          {GROUPS.map((g) => (
            <div key={g.title} className="space-y-1.5">
              <div className="text-[11px] font-medium text-[#687282]">{g.title}</div>
              <div className="space-y-1">
                {g.items.map((item) => (
                  <div key={item.label} className="flex items-center justify-between gap-3 py-0.5">
                    <span className="text-[#C6CDD8]">{item.label}</span>
                    <div className="flex items-center gap-1 shrink-0 font-mono-num text-[10.5px]">
                      {item.keys.map((k) => {
                        const label = isMac && k === "Ctrl" ? "⌘" : k;
                        return (
                          <kbd
                            key={k}
                            className="px-1.5 py-0.5 rounded bg-[#141821] border border-[#2B3240] text-[#EAECEF]"
                          >
                            {label}
                          </kbd>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
