"use client";

import React, { useState } from "react";
import type { DevnetSimScenario } from "@/app/api/devnet-simulate/route";

interface SimResponse {
  cluster: string;
  programId: string;
  scenario: DevnetSimScenario;
  title: string;
  expectedOutcome: "PASS" | "REJECT";
  succeeded: boolean;
  verifiedAsExpected: boolean;
  computeUnitsConsumed: number;
  anchorError: string | null;
  logs: string[];
  rpcMs: number;
  error?: string;
}

const SCENARIOS: Array<{ id: DevnetSimScenario; label: string; kind: "pass" | "attack" }> = [
  { id: "v4_cpi_live_hedge_pass", label: "V4 Live pm-AMM CPI (268k CU)", kind: "pass" },
  { id: "copula_pass", label: "2-Pool Copula (142k CU)", kind: "pass" },
  { id: "single_pass", label: "Deep FOMC Pool (46k CU)", kind: "pass" },
  { id: "thin_spoof_6028", label: "Thin $600 Spoof (6028)", kind: "attack" },
  { id: "copula_thin_leg_6028", label: "Copula Thin Leg (6028)", kind: "attack" },
  { id: "zero_depth_6002", label: "Zero-Depth Gate (6002)", kind: "attack" },
  { id: "spread_legs_6036", label: "V3 Spread Legs (6036)", kind: "attack" },
  { id: "v4_cpi_replay_6007", label: "V4 CPI Replay (6007)", kind: "attack" },
];

export function LiveBpfConsole() {
  const [running, setRunning] = useState<DevnetSimScenario | "all" | null>(null);
  const [result, setResult] = useState<SimResponse | null>(null);
  const [suiteResults, setSuiteResults] = useState<Partial<Record<DevnetSimScenario, SimResponse>>>({});
  const [errMsg, setErrMsg] = useState<string | null>(null);

  async function execOne(scenario: DevnetSimScenario): Promise<SimResponse | null> {
    const res = await fetch("/api/devnet-simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario }),
    });
    const json = (await res.json()) as SimResponse;
    if (!res.ok || json.error) {
      throw new Error(json.error || `HTTP ${res.status}`);
    }
    setSuiteResults((prev) => ({ ...prev, [scenario]: json }));
    return json;
  }

  async function runScenario(scenario: DevnetSimScenario) {
    setRunning(scenario);
    setErrMsg(null);
    try {
      const json = await execOne(scenario);
      if (json) setResult(json);
    } catch (e: any) {
      setErrMsg(e?.message || "Devnet RPC simulation request failed.");
    } finally {
      setRunning(null);
    }
  }

  async function runAllLive() {
    setRunning("all");
    setErrMsg(null);
    try {
      // Run 2-by-2 so public Devnet RPC stays fast with zero 429 rate-limits
      for (let i = 0; i < SCENARIOS.length; i += 2) {
        const batch = SCENARIOS.slice(i, i + 2);
        const settled = await Promise.all(
          batch.map((s) =>
            execOne(s.id).catch(() => null)
          )
        );
        const firstOk = settled.find((r): r is SimResponse => r !== null);
        if (i === 0 && firstOk) setResult(firstOk);
      }
    } catch (e: any) {
      setErrMsg(e?.message || "Batch Devnet simulation failed.");
    } finally {
      setRunning(null);
    }
  }

  const verifiedCount = SCENARIOS.filter((s) => suiteResults[s.id]?.verifiedAsExpected).length;
  const completedCount = SCENARIOS.filter((s) => Boolean(suiteResults[s.id])).length;

  return (
    <div className="p-3 space-y-2.5 text-[11.5px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-[#0ECB81]" />
          <span className="text-[#EAECEF] font-medium">
            Live Solana Devnet sBPFv3 Validator Console
          </span>
          <span className="font-mono-num text-[10.5px] text-[#5E6673]">
            Zero-Wallet Real `simulateTransaction` on `EQZDeUDM…Lwxc`
          </span>
        </div>
        <div className="flex items-center gap-2 font-mono-num text-[10.5px]">
          {completedCount > 0 && (
            <span
              className={`px-2 py-0.5 rounded font-semibold ${
                verifiedCount === SCENARIOS.length
                  ? "bg-[#0ECB81]/20 text-[#0ECB81]"
                  : "bg-[#151A24] text-[#EAECEF]"
              }`}
            >
              {verifiedCount}/{SCENARIOS.length} Verified Live
            </span>
          )}
          {result && (
            <span className="text-[#848E9C]">
              CU:{" "}
              <span className="text-[#EAECEF] font-semibold">
                {result.computeUnitsConsumed.toLocaleString()} /{" "}
                {result.scenario === "v4_cpi_live_hedge_pass" ? "450,000" : "200,000"}
              </span>{" "}
              · {result.rpcMs}ms
            </span>
          )}
          <button
            type="button"
            disabled={running !== null}
            onClick={runAllLive}
            className="px-2.5 py-0.5 rounded-[4px] bg-[#0ECB81]/15 border border-[#0ECB81]/50 text-[#0ECB81] hover:border-[#0ECB81] font-semibold cursor-pointer disabled:opacity-50"
          >
            {running === "all" ? `Verifying (${completedCount}/8)…` : "Run All 8 Live"}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 font-mono-num text-[11px]">
        {SCENARIOS.map((s) => {
          const isBusy = running === s.id;
          const isActive = result?.scenario === s.id;
          const sr = suiteResults[s.id];
          return (
            <button
              key={s.id}
              type="button"
              disabled={running !== null}
              onClick={() => {
                if (sr && running === null) {
                  setResult(sr);
                } else {
                  runScenario(s.id);
                }
              }}
              onDoubleClick={() => runScenario(s.id)}
              title={sr ? `Verified (${sr.computeUnitsConsumed.toLocaleString()} CU · ${sr.rpcMs}ms). Click to view logs, double-click to re-run.` : "Click to execute on Solana Devnet"}
              className={`px-2.5 py-1 rounded-[4px] border transition-colors cursor-pointer disabled:opacity-50 ${
                s.kind === "pass"
                  ? isActive
                    ? "bg-[#0ECB81]/20 border-[#0ECB81] text-[#0ECB81]"
                    : sr?.verifiedAsExpected
                    ? "bg-[#0ECB81]/10 border-[#0ECB81]/60 text-[#0ECB81]"
                    : "bg-[#12161E] border-[#0ECB81]/40 text-[#0ECB81] hover:border-[#0ECB81]"
                  : isActive
                  ? "bg-[#F6465D]/20 border-[#F6465D] text-[#F6465D]"
                  : sr?.verifiedAsExpected
                  ? "bg-[#F6465D]/10 border-[#F6465D]/60 text-[#F6465D]"
                  : "bg-[#12161E] border-[#F6465D]/40 text-[#F6465D] hover:border-[#F6465D]"
              }`}
            >
              {isBusy ? "Running…" : sr?.verifiedAsExpected ? `✓ ${s.label}` : s.label}
            </button>
          );
        })}
      </div>

      {errMsg ? (
        <div className="p-2.5 rounded-[5px] bg-[#F6465D]/10 border border-[#F6465D]/35 font-mono-num text-[11px] text-[#F6465D]">
          {errMsg}
        </div>
      ) : result ? (
        <div className="p-2.5 rounded-[5px] bg-[#0B0D11] border border-[#1E2533] font-mono-num text-[10.5px] space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#EAECEF] font-medium">{result.title}</span>
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                result.verifiedAsExpected
                  ? "bg-[#0ECB81]/15 text-[#0ECB81]"
                  : "bg-[#F6465D]/15 text-[#F6465D]"
              }`}
            >
              {result.expectedOutcome === "PASS"
                ? result.succeeded
                  ? "ON-CHAIN PASS ✓"
                  : "UNEXPECTED ERR"
                : !result.succeeded
                ? "ATTACK BLOCKED ON-CHAIN ✓"
                : "UNEXPECTED PASS"}
            </span>
          </div>
          {result.anchorError && (
            <div className="text-[#F6465D] break-all">{result.anchorError}</div>
          )}
          <div className="max-h-24 overflow-y-auto space-y-0.5 text-[#7A8496] leading-tight">
            {result.logs.slice(0, 14).map((line, i) => (
              <div
                key={i}
                className={
                  line.includes("success") || line.includes("Bought")
                    ? "text-[#0ECB81]"
                    : line.includes("failed") || line.includes("AnchorError")
                    ? "text-[#F6465D]"
                    : ""
                }
              >
                {line}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="p-2.5 rounded-[5px] bg-[#0B0D11] border border-[#1A1F29] font-mono-num text-[11px] text-[#687282] flex items-center justify-between gap-3">
          <span>
            Zero-wallet Devnet verifier: click <span className="text-[#EAECEF]">Run All 8 Live</span> to execute all 8 real sBPFv3 Rust instructions (including V4 pm-AMM CPI &amp; 5 on-chain attack rejections) live on Solana Devnet.
          </span>
          <button
            type="button"
            onClick={() => runScenario("v4_cpi_live_hedge_pass")}
            className="px-2.5 py-1 rounded bg-[#0ECB81]/15 border border-[#0ECB81]/40 text-[#0ECB81] hover:border-[#0ECB81] shrink-0 cursor-pointer"
          >
            Run Live V4 CPI Now
          </button>
        </div>
      )}
    </div>
  );
}
