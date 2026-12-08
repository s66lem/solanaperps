import { NextRequest, NextResponse } from "next/server";
import { runDevnetSimulation, type DevnetSimScenario } from "@/lib/devnetSimulate";

export type { DevnetSimScenario };
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const scenario = (body?.scenario || "copula_pass") as DevnetSimScenario;
    const rpcUrl = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
    const result = await runDevnetSimulation(scenario, rpcUrl);
    return NextResponse.json(result);
  } catch (err: any) {
    const msg = err?.message || "Devnet BPF simulation failed";
    return NextResponse.json(
      { error: msg },
      { status: msg === "Unknown simulation scenario" ? 400 : 500 }
    );
  }
}
