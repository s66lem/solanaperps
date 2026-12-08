"use client";

import React, { useState } from "react";
import { runDevnetSimulation, type DevnetSimScenario } from "@/lib/devnetSimulate";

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

const SCENARIOS: Array<{
  id: DevnetSimScenario;
  label: string;
  detail: string;
  kind: "pass" | "reject";
}> = [
  { id: "v4_cpi_live_hedge_pass", label: "Auto-hedge CPI fills", detail: "PolicyGuardian -> pm-AMM BuyOutcomeTokens + Swap + 0.005 SOL bounty (~163k CU)", kind: "pass" },
  { id: "copula_pass", label: "2-pool copula arms", detail: "FOMC x CPI joint Gaussian copula (8,095 CU, 4.0% of 200k default)", kind: "pass" },
  { id: "single_pass", label: "Deep pool arms", detail: "Single FOMC pool registers and arms", kind: "pass" },
  { id: "thin_spoof_6028", label: "Rejects thin pool", detail: "Error 6028: InsufficientExecutableDepth on $600 pool", kind: "reject" },
  { id: "copula_thin_leg_6028", label: "Rejects thin 2nd leg", detail: "Error 6028: copula blocked when secondary leg is thin", kind: "reject" },
  { id: "zero_depth_6002", label: "Rejects zero depth gate", detail: "Error 6002: InvalidDepthGate blocks min_depth = 0", kind: "reject" },
  { id: "spread_legs_6036", label: "Rejects identical legs", detail: "Error 6036: InvalidSpreadLegs blocks SOL/SOL spread", kind: "reject" },
  { id: "v4_cpi_replay_6007", label: "Rejects replay", detail: "Error 6007: PolicyAlreadyExecuted blocks double-fire", kind: "reject" },
];

export function LiveBpfConsole() {
  const [running, setRunning] = useState<DevnetSimScenario | "all" | null>(null);
  const [result, setResult] = useState<SimResponse | null>(null);
  const [suiteResults, setSuiteResults] = useState<Partial<Record<DevnetSimScenario, SimResponse>>>({});
  const [errMsg, setErrMsg] = useState<string | null>(null);

  async function execOne(scenario: DevnetSimScenario): Promise<SimResponse | null> {
    const directRpc = process.env.NEXT_PUBLIC_RPC_URL || "https://api.devnet.solana.com";
    let json: SimResponse;
    try {
      json = await runDevnetSimulation(scenario, directRpc);
    } catch {
      const res = await fetch("/api/devnet-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario }),
      });
      json = (await res.json()) as SimResponse;
      if (!res.ok || json.error) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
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
      setErrMsg(e?.message || "Devnet simulation request failed.");
    } finally {
      setRunning(null);
    }
  }

  async function runAllLive() {
    setRunning("all");
    setErrMsg(null);
    try {
      // 3-slot worker pool keeps public Devnet RPC fast without 429 bursts
      const queue = [...SCENARIOS];
      let shownHero = false;
      const worker = async () => {
        while (queue.length > 0) {
          const next = queue.shift();
          if (!next) break;
          try {
            const r = await execOne(next.id);
            if (r && (next.id === "v4_cpi_live_hedge_pass" || !shownHero)) {
              if (next.id === "v4_cpi_live_hedge_pass") shownHero = true;
              setResult(r);
            }
          } catch (e: any) {
            setErrMsg((prev) => prev || e?.message || "A Devnet simulation failed.");
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    } finally {
      setRunning(null);
    }
  }

  const passedCount = SCENARIOS.filter((s) => suiteResults[s.id]?.verifiedAsExpected).length;
  const completedCount = SCENARIOS.filter((s) => Boolean(suiteResults[s.id])).length;

  return (
    <div className="p-3 space-y-2.5 text-[11.5px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[#EAECEF] font-medium">On-chain safety tests</span>
          <span className="text-[11px] text-[#687282]">Solana Devnet · no wallet required</span>
        </div>
        <div className="flex items-center gap-2 font-mono-num text-[10.5px]">
          {completedCount > 0 && (
            <span
              className={`px-2 py-0.5 rounded font-medium ${
                passedCount === SCENARIOS.length
                  ? "bg-[#0ECB81]/15 text-[#0ECB81]"
                  : "bg-[#151A24] text-[#EAECEF]"
              }`}
            >
              {passedCount}/{SCENARIOS.length} passed
            </span>
          )}
          {result && (
            <span className="text-[#848E9C]">
              {result.computeUnitsConsumed.toLocaleString()} CU · {result.rpcMs}ms
            </span>
          )}
          <button
            type="button"
            disabled={running !== null}
            onClick={runAllLive}
            className="px-2.5 py-1 rounded-[4px] bg-[#0ECB81]/15 border border-[#0ECB81]/50 text-[#0ECB81] hover:border-[#0ECB81] font-medium cursor-pointer disabled:opacity-50"
          >
            {running === "all" ? `Running (${completedCount}/${SCENARIOS.length})…` : "Run all"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px]">
        {SCENARIOS.map((s) => {
          const isBusy = running === s.id;
          const isActive = result?.scenario === s.id;
          const sr = suiteResults[s.id];
          const ok = sr?.verifiedAsExpected;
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
              title={
                sr
                  ? `${s.detail} (${sr.computeUnitsConsumed.toLocaleString()} CU · ${sr.rpcMs}ms). Click to view logs, double-click to re-run.`
                  : `${s.detail}. Click to run on Devnet.`
              }
              className={`px-2.5 py-1 rounded-[4px] border text-left truncate transition-colors cursor-pointer disabled:opacity-50 ${
                isActive
                  ? "bg-[#1A202B] border-[#EAECEF]/50 text-[#EAECEF]"
                  : ok
                  ? "bg-[#0ECB81]/10 border-[#0ECB81]/40 text-[#EAECEF] hover:border-[#0ECB81]"
                  : "bg-[#12161E] border-[#232936] text-[#9EA7B5] hover:text-[#EAECEF] hover:border-[#3E485C]"
              }`}
            >
              {isBusy ? "Running…" : ok ? `✓ ${s.label}` : s.label}
            </button>
          );
        })}
      </div>

      {errMsg && (
        <div className="p-2 rounded-[5px] bg-[#F6465D]/10 border border-[#F6465D]/35 font-mono-num text-[11px] text-[#F6465D]">
          {errMsg}
        </div>
      )}

      {result ? (
        <div className="p-2.5 rounded-[5px] bg-[#0B0D11] border border-[#1E2533] font-mono-num text-[10.5px] space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#EAECEF] font-medium">{result.title}</span>
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-medium ${
                result.verifiedAsExpected
                  ? "bg-[#0ECB81]/15 text-[#0ECB81]"
                  : "bg-[#F6465D]/15 text-[#F6465D]"
              }`}
            >
              {result.expectedOutcome === "PASS"
                ? result.succeeded
                  ? "Passed"
                  : "Unexpected error"
                : !result.succeeded
                ? "Rejected as expected"
                : "Unexpected pass"}
            </span>
          </div>
          {result.anchorError && (
            <div className="text-[#F0B90B] break-all">{result.anchorError}</div>
          )}
          <div className="max-h-24 overflow-y-auto space-y-0.5 text-[#7A8496] leading-tight">
            {result.logs.slice(0, 14).map((line, i) => (
              <div
                key={i}
                className={
                  line.includes("success") || line.includes("Bought")
                    ? "text-[#0ECB81]"
                    : line.includes("failed") || line.includes("AnchorError")
                    ? "text-[#F0B90B]"
                    : ""
                }
              >
                {line}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="px-2.5 py-2 rounded-[5px] bg-[#0B0D11] border border-[#1A1F29] text-[11px] text-[#687282] flex flex-wrap items-center justify-between gap-2">
          <span>
            Devnet executes PolicyGuardian and pm-AMM hedge CPIs directly. Drift reduce-only IOC fills are proven against production <code className="text-[#9EA7B5]">drift.so</code> on a local validator because Drift Devnet&apos;s SOL-PERP oracle stopped updating Nov 8, 2026.
          </span>
          <button
            type="button"
            onClick={() => runScenario("v4_cpi_live_hedge_pass")}
            className="px-2.5 py-1 rounded bg-[#141821] border border-[#2B3240] text-[#EAECEF] hover:border-[#0ECB81] shrink-0 cursor-pointer"
          >
            Run hedge CPI test
          </button>
        </div>
      )}
    </div>
  );
}
