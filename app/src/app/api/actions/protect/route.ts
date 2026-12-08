import { NextRequest, NextResponse } from "next/server";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import {
  buildDriftUpdateUserDelegateIx,
  buildRegisterPolicyIx,
  deriveDelegatePda,
} from "@/lib/policyGuardianTx";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BLINK_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding",
  "X-Action-Version": "2.1.3",
  "X-Blockchain-Ids": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", // Solana Devnet
};

const DEFAULT_FOMC_POOL = "4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut";
const DEFAULT_CPI_POOL = "C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4";

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: BLINK_HEADERS });
}

export async function GET(req: NextRequest) {
  const { searchParams, origin } = new URL(req.url);
  const fwdHost = req.headers.get("x-forwarded-host");
  const fwdProto = req.headers.get("x-forwarded-proto") || "https";
  const baseOrigin = (
    process.env.NEXT_PUBLIC_APP_URL ||
    (fwdHost ? `${fwdProto}://${fwdHost}` : origin)
  ).replace(/\/+$/, "");
  const market = searchParams.get("market") || "SOL-PERP";
  const trigger = Math.min(95, Math.max(5, Number(searchParams.get("trigger") || 70)));
  const cut = Math.max(0.1, Number(searchParams.get("cut") || 4.5));
  const minDepth = Math.max(50, Number(searchParams.get("minDepth") || 150));

  return NextResponse.json(
    {
      type: "action",
      icon: `${baseOrigin}/icon.svg`,
      title: `Taper: Protect ${market} on Drift`,
      description: `Non-custodial reduce-only Drift v2 Policy PDA gated by live PREDICT Spark pm-AMM Gaussian depth (≥$${minDepth} floor, 4-slot arm delay, Pyth ±2% slip cap).`,
      label: `Arm -${cut} ${market.replace("-PERP", "")} @ ≥${trigger}% YES`,
      links: {
        actions: [
          {
            label: `Arm -${cut} ${market.replace("-PERP", "")} (≥${trigger}%)`,
            href: `${baseOrigin}/api/actions/protect?market=${encodeURIComponent(market)}&trigger=${trigger}&cut=${cut}&minDepth=${minDepth}`,
          },
          {
            label: "Arm Custom Trigger",
            href: `${baseOrigin}/api/actions/protect?market=${encodeURIComponent(market)}&trigger={trigger}&cut={cut}&minDepth=${minDepth}`,
            parameters: [
              { name: "trigger", label: "YES Probability Trigger (%)", required: true },
              { name: "cut", label: `Reduce-Only Size (${market.replace("-PERP", "")})`, required: true },
            ],
          },
        ],
      },
    },
    { headers: BLINK_HEADERS }
  );
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const accountStr = body?.account;
    if (!accountStr || typeof accountStr !== "string") {
      return NextResponse.json({ error: "Missing wallet account pubkey" }, { status: 400, headers: BLINK_HEADERS });
    }
    const owner = new PublicKey(accountStr);
    const { searchParams } = new URL(req.url);
    const market = searchParams.get("market") || "SOL-PERP";
    const perpMarketIndex = market === "BTC-PERP" ? 1 : market === "ETH-PERP" ? 2 : 0;
    const triggerPct = Math.min(95, Math.max(5, Number(searchParams.get("trigger") || 70)));
    const cutBase = Math.max(0.05, Number(searchParams.get("cut") || 4.5));
    const minDepthUsdg = Math.max(50, Number(searchParams.get("minDepth") || 150));
    const poolPubkey = new PublicKey(searchParams.get("pool") || DEFAULT_FOMC_POOL);
    const useCopula = searchParams.get("copula") === "1" || searchParams.get("copula") === "true";
    const rhoBps = Math.max(-9500, Math.min(9500, Number(searchParams.get("rho") || 4500)));
    const secondaryPool = useCopula
      ? new PublicKey(searchParams.get("pool2") || DEFAULT_CPI_POOL)
      : PublicKey.default;

    const rpcUrl = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
    const connection = new Connection(rpcUrl, "confirmed");
    const { blockhash } = await connection.getLatestBlockhash("confirmed");

    const delegatePda = deriveDelegatePda(owner, 0);
    const tx = new Transaction({ recentBlockhash: blockhash, feePayer: owner }).add(
      buildDriftUpdateUserDelegateIx(owner, 0, delegatePda),
      buildRegisterPolicyIx({
        owner,
        keeper: PublicKey.default, // Permissionless crank enabled
        pmAmmPool: poolPubkey,
        driftSubAccountId: 0,
        perpMarketIndex,
        trancheId: 0,
        triggerDirection: "AboveOrEqual",
        triggerProbBps: Math.round(triggerPct * 100),
        minPoolCollateralRaw: 500_000_000n,
        minExecutableDepthRaw: BigInt(Math.round(minDepthUsdg * 1_000_000)),
        maxLiqRatioBps: 0,
        maxReduceBase: BigInt(Math.round(cutBase * 1_000_000_000)),
        minFillBps: 5000,
        maxSlippageBps: 200,
        minExecPrice: 0n,
        maxExecPrice: 0n,
        minArmSlots: 4n,
        expiryTs: 0n,
        crankBountyLamports: 5_000_000n,
        cancelRestingOrders: true,
        secondaryPmAmmPool: secondaryPool,
        copulaCorrBps: useCopula ? rhoBps : 0,
        secondaryMinDepthRaw: useCopula ? BigInt(Math.round(minDepthUsdg * 1_000_000)) : 0n,
      })
    );

    const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
    return NextResponse.json(
      {
        type: "transaction",
        transaction: serialized,
        message: `Armed Taper reduce-only ${market} cut (-${cutBase} @ YES ≥${triggerPct}%, min depth $${minDepthUsdg}) via Drift Delegate PDA.`,
      },
      { headers: BLINK_HEADERS }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to build Taper Solana Action transaction" },
      { status: 400, headers: BLINK_HEADERS }
    );
  }
}
