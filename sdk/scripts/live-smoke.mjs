#!/usr/bin/env node
/**
 * Live Devnet integration smoke check for compiled `@taper/sdk` (`dist/index.js`).
 * Calls `discoverSleeves` against public Solana Devnet and asserts live V1/V2/V3/V4 PDAs decode cleanly.
 */
import { Connection } from "@solana/web3.js";
import { computeNetSearcherProfit, discoverSleeves } from "../dist/index.js";

const RPC = process.env.SOLANA_DEVNET_RPC || "https://api.devnet.solana.com";

async function main() {
  const conn = new Connection(RPC, "confirmed");
  const sleeves = await discoverSleeves(conn);

  const policies = sleeves.filter((s) => s.kind === "ProtectionPolicy");
  const spreads = sleeves.filter((s) => s.kind === "SpreadPolicy");
  const executedT60 = policies.find((p) => p.trancheId === 60 && p.executed);
  const standingT61 = policies.find((p) => p.trancheId === 61 && !p.executed && p.isPermissionless);

  console.log(`\n=== @taper/sdk LIVE DEVNET INTEGRATION SMOKE (${RPC}) ===`);
  console.log(`Decoded ${sleeves.length} live Devnet PDAs (${policies.length} ProtectionPolicy + ${spreads.length} V3 SpreadPolicy)`);

  if (policies.length < 6) throw new Error(`Expected >= 6 live ProtectionPolicy PDAs, got ${policies.length}`);
  if (spreads.length < 1) throw new Error(`Expected >= 1 live V3 SpreadPolicy PDA, got ${spreads.length}`);
  if (!executedT60) throw new Error("Missing executed V4 CPI Policy T60 on Devnet");
  if (!standingT61) throw new Error("Missing standing permissionless V4 Policy T61 on Devnet");

  const profit = computeNetSearcherProfit({ crankBountyLamports: standingT61.crankBountyLamports });
  if (!profit.profitable || profit.netLamports !== 4_995_000n) {
    throw new Error(`Unexpected T61 searcher profit: ${profit.netLamports}`);
  }

  console.log(`[PASS] T60 Executed V4 CPI PDA: ${executedT60.address.toBase58()} (executed=${executedT60.executed})`);
  console.log(`[PASS] T61 Standing Permissionless PDA: ${standingT61.address.toBase58()} (netSearcherProfit=+${profit.netSol.toFixed(6)} SOL)`);
  console.log(`[PASS] V3 SpreadPolicy PDA: ${spreads[0].address.toBase58()} (legs ${spreads[0].legAMarketIndex}/${spreads[0].legBMarketIndex})`);
  console.log(`=== @taper/sdk LIVE DEVNET SMOKE PASSED ===\n`);
}

main().catch((err) => {
  console.error("@taper/sdk SMOKE FAILED:", err);
  process.exit(1);
});
