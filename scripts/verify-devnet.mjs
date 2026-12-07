#!/usr/bin/env node
/**
 * Taper — 30-Second One-Command Judge Verifier (`pnpm verify`)
 * Independently re-fetches and verifies live public Solana Devnet state and confirmed
 * transaction logs across Policy Guardian, Drift Protocol v2, and PREDICT Spark pm-AMM.
 * Zero wallet, zero API keys, zero local validator required.
 */

const RPC = process.env.SOLANA_DEVNET_RPC || "https://api.devnet.solana.com";

const PROGRAM_ID = "EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc";
const DRIFT_PROGRAM_ID = "dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH";
const PM_AMM_PROGRAM_ID = "EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV";

const FOMC_POOL = "4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut";
const DRIFT_USER = "72pZm788ZQ3qUUMx8976SpKu2TXLVuU5vrkKedX54x99";
const DELEGATE_PDA = "BMQgPjHaY8WLxRqESvxDkEnaZSeULnLigmxEVagfedeV";
const POLICY_PDA = "FEFURCZ2JPJWST3UXnFb7YQJDGjbKK1rptmn9VPpwNmt";
const LADDER_PDAS = [
  "2qLrcfNFrwsgvRNGfa8P286s8uiPDQwpCp6YLjyvsYKD",
  "7TmnMqe9mgjAS52rd8jaUSRGqvTcXzSGhDCsQY8D1hAx",
  "DuhaBa3gcm7NicwiS6TJiUJBNREDQefp4HrVmUtjgRoG",
];
const COPULA_V2_PDA = "7B3Qez2pYvwoeczUhb5rQb1RRRntPMGyocxKgUcWajSw";
const CPI_POOL = "C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4";
const DUAL_FOMC_CPI_PDA = "13BJgdLxdFTnfPN1HPme3FQ6NdzVApQGtmXNrXMtXgBa";
const SPREAD_V3_PDA = "3WajuRAqb5pY9u8K8ny4Zrw4TJ8ixRng9Wyk5jgMmu9p";
const EXECUTED_V4_CPI_PDA = "BySxai5SfW9R2wQopShYb7MsZGTuwun4QyUVm4JZxHyT";
const LIVE_SIM_V4_CPI_PDA = "2jEYSKM5bsZSYHsYoKrLGAS9dJU9g2B9Dbne6UoqpSMM";
const ANCHOR_IDL_ACCOUNT = "HYtcnP8DkGj57n9tqHhkQwM9hYWspam51BKNDfr3wEAV";

const PASS_TXS = [
  { name: "Program Deploy", sig: "XpzPnTvuPmjLPj9ZeDHcp6yvA28RaDGxoiqGRnrQBYMDW2Pfu4GUo4k12sqKTgobV6Xg19yRmca2gf1htNjuYYC" },
  { name: "Program Upgrade V1.1 (Stale-Arm MAX_ARM_WINDOW_SLOTS Fix)", sig: "5ox1xTeqmVLayxqhd4BLgncAfoGRk5iPBFkL3pbGfGukYxMfBKAVQ4BC45bwu8Bqx59Sap3sAdXWuib4MyUZSs6S" },
  { name: "Program Upgrade V2 (Gaussian Copula + Permissionless Bounty + Lockout)", sig: "2hoFGXNi7A9SXREQr3bo9CAj8d74ZmDbAamceR349Jt5kPWmLdG6JrpENqNeWyY4tTPoeyY2AgxWSiJ6nhk2VqeM" },
  { name: "Program Upgrade V3 (sBPFv3 + Atomic 2-Leg Spread Exit + Fast fp_sqrt)", sig: "622SKBhTUUPoJ2kWSrXDDwJ5eRdx2AeaKKj3mc9Tr1wzEHcbt8aRUfAuNAUBzZoRwx1YDWvQU7b2CVjihxtN3KFJ" },
  { name: "Program Upgrade V4 (Dual-Protocol Atomic pm-AMM CPI + Reclaim)", sig: "4ZFFM3QXBLsfuWmLDZX51t6VCNgvFrUqinNBWwF43hkXYaABt8aLwFWgEvqNBtyJ7dBJcQB5B9PQNudG6h8r1s5k" },
  { name: "pm-AMM Create FOMC Market (#264)", sig: "5MXQTpUDByCLWViGfNkTEVqLxBcexh8MKAyzTYTCipDKgpZZorrxx4xYktLE8jNmrmbx3RhEAa4jj94x58if7Lp9" },
  { name: "pm-AMM Init Dynamic Gaussian FOMC Pool", sig: "3PhUVWvxo1cihy1MuUVrhAbLi9SMwGAnWeDxD1uwL7a8WWats46ZZuWM93TjK63SQp2xaDaPk3iZW7roNtmhYaB8" },
  { name: "pm-AMM Create 2nd Distinct CPI Market (Copula Leg 2)", sig: "4vxKkLVfvomx41qjdDY3ZDEpVW7YAw7B9NMCFwYbt387pLaFA3MQivyUogytaBek4XESPvoHvw6j6TB9UVbSXBWK" },
  { name: "pm-AMM Init Dynamic Gaussian CPI Pool ($2,500)", sig: "26LmdqH1vRanH29ybZTuG9TaZhch1H1fgpCAomGAM5BxzTGTMzpk5B5cFN5yDT5UHhEmj22uXJBmTn1keENoPWfn" },
  { name: "Atomic Drift Delegate + Register Policy", sig: "2EkDCmxqY5eZfYHQ5nEZsyaULSKGRhoWTGsr9Q6b24bxjWnduvLB8U62GTZkTZahP6Gz7cHVkZ8N3TjrwgZ2w1fd" },
  { name: "Deep Pool (>70% YES) arm_protection PASS", sig: "24N6Zo73GtmY2RPjZfLduvFJJSGNr8WfjmUEKmu7R2M3GiG93syUTPCkHbbqPCCn1eezKzdZrDsNPKgL2Sc42VPh" },
  { name: "1-Click Atomic Revoke PASS", sig: "22JieBjAjfuGgs9nfDX9hFKHD6YR8Vidr5jxaqrzghfENceW4hxk5cGBCrhu5VfmdrAEqPwWVcBwmak6iHXhqJdz" },
  { name: "1-Tx 3-Step Gaussian Taper Ladder (1 Tx · 4 Ix)", sig: "4LK3PQ59YB4FXmkJxCfXCnrmDSxewxa1EywFjWHq7wPpRnKhqhGWuPjk4vmaUhVD9ji9y9yE8qLsk7HvUbvLEChU" },
  { name: "V2 Register: Permissionless + 0.005 SOL Bounty + Lockout + Copula", sig: "4JFtMghcuTiYczqBjPHXzTtMZ5JSjc9jLxGzLS4BwpAbGicmRMiupfSwoRJ1YNCJyKnGDsgnQ9oeidhmQBSf3fV2" },
  { name: "Permissionless Searcher Cranks 2-Pool Gaussian Copula PASS", sig: "42vaEKg3Z28WGvjgFSNYs9b2y6uxHY24bygM3y7qpRq15tBXwEhuWPZzkqoZxZnFDperT2LYhn8wjqceeTrJV8zB" },
  { name: "Atomic Escrowed Crank Bounty + Rent Refund on Revoke", sig: "2zBdBvTobk9DbpuAwJ5FaWo7MG2eQaVMw4GXfJBPSAy8oM8NTw2Z35QvNUrM5ffQEEddDXqJmFkQdQZWXzTzmW5U" },
  { name: "Register Genuine 2-Market FOMC x CPI Copula Policy (T50)", sig: "uS2TJjT1QDhZR4cmS2rAcmHkoTMzii8jMstjo85qABPGYsgc3HkbU8tY9fkcf4iBqY9k8DWYpmAuze5xQLdgkaH" },
  { name: "Real Devnet CPI Pool Swap (50% -> >85% YES)", sig: "PjdkfbuQbFWSz8m8YQ3thtYBkwvRgNZGK1bYJDqfTXEDNsF9Qr3Vt2YrJyaW1vDZyvueVvd97P2SX2UmuGocpD4" },
  { name: "Autonomous WS Searcher Auto-Arms FOMC x CPI Copula (271ms)", sig: "3Z2XNzvdJaEYdsZtidgYgrEv14YfpfLnL5tJ84CjQyLq3iS1dsJVgDJAibQq7Sqs6SNoGdkoeWrLsHzLRm9aHXvy" },
  { name: "V3 Register Atomic 2-Leg SpreadPolicy (SOL/ETH, <=$25 delta drift)", sig: "47FvTM83Yiz3tUudHkvcLCaYrBCvHEix2HAA1czD4YZJgyWziAe9Pma3irmNX31B91P67jJi4JSpFkqoAEwy9XVw" },
  { name: "V3 1-Click Rent-Reclaiming Revoke SpreadPolicy (SOL/BTC)", sig: "3SbK9hmpsy4HqPS2gRJtvQZ5Ak8gM7zXCeUoJLUsJzPoZ939ncuS4Tt3GSmmCPP964T386vR8afJrmEbxuH8Nw1t" },
  { name: "V3 2-Pool Copula arm_protection Unbudgeted (141,385 CU < 200k)", sig: "2ya7yVN4ozk7GtZTGaHexn9CMP8Ph8cPKB2TyShcHbUrJRqNhAdFoGsSjBipxDPF1xhDR2TxNaQo3xEucpVV2qCf" },
  { name: "V4 Register Permissionless Copula T60 w/ 0.005 SOL Escrowed Bounty", sig: "ssSvryszfbRThhLDT2fX4D3sjymNqLrXpLjxFiQr152Sras4DrRKTPXoS6tFXtZo41bFJ8WtTxM7myuEDqqhevF" },
  { name: "V4 Stranger Searcher Arms T60 FOMC x CPI Copula", sig: "4MzPZcfgqLGFxM2rUmQoidVYUYVQ4AFzahqsr65j5Z7EyiPVk4KYLu93SLWepHV2ErEx4W15sW23fgPt3M2J4X3n" },
  { name: "V4 LIVE DUAL-PROTOCOL CPI (PolicyGuardian -> EwanSpark/pmAMM: +68.86 YES & +0.005 SOL Bounty Paid)", sig: "3ZFHTPu3mbGhzmvEyYYFu1g2gh7kqXxpzENfYczf5fBpYwdFNTuaf4jvvbEBr33EbxkXy2mXkQQA4YhVFymvecCA" },
  { name: "V4 Owner 1-Click Reclaim +68.86 YES Tokens from Delegate PDA", sig: "epd65JrYzFJMxhniT5xbhtTedi9Ew7ArPACJq7fXyP2HpGe8KvSb4ktRzd4VGQ3VUQmXN9eJ1P2rN4413XpyKen" },
  { name: "V4 Standing Live-Sim Dual-Protocol CPI Policy T61 (Zero-Wallet BPF Demo)", sig: "64ZvEuHLUxeEVFR99gvWBTLb61BsLwA9dMJyC2hUqJGqqqWUMHX1YiWg1UtU7jR1r66Ear1WDRYpyC5DSpkwVULL" },
];

const REJECT_TXS = [
  { name: "Attack 1: Thin Pool Spoof (>70% YES)", sig: "4QwKByBSnvdus12Usb7hS8wkJzrfdgXY3e1gGV4fXbj8o6Rd3eBFKadgEXZUYH3mBbiZ79XFvsqdUVRUafFTXgLo", expect: "InsufficientExecutableDepth" },
  { name: "Attack 2: Expired Pool Maturity Guard", sig: "4PwVY6RC22nA8kCCoyzMekbhEAeoVSWnLPULPn5tLwQu71TtWV3CF2kb3bX2ZWaZ7cC8K2XMs1LuGgtrXphdT8gg", expect: "PmAmmPoolExpired" },
  { name: "Attack 3: Unauthorized Keeper Hijack", sig: "VqSCtTG6ZUu2RFgQYHLTFCTxeWCJ9x3wqAUKS5ALMs6xa7cAV6QpKrJbC4rRCw5eTNSLoom6H87VF2eERNakPGW", expect: "UnauthorizedCaller" },
  { name: "Attack 4: Flash-Loan Premature Exec", sig: "3MRoovtXyBDnYgbfo5wx7AsoUtwpKHmpgyXw6F1xenvs9jPc1YofyJRbGmY5RRDQ4cQ8hXss1ptwek59YnNhfrXC", expect: "ArmDelayNotSatisfied" },
  { name: "Attack 5: Pre-Signed Keeper Loses Revoke Race", sig: "36duaWjGML8u9hkKeoiwaNYfoDqZjXmMLf66orqAiJvcTaEmaBvroRd631KyuAnL3wNoFEfirjvtcKh79u339UMS", expect: "AccountNotInitialized" },
  { name: "Attack 6: Leaf-Drop Dynamic Liquidity-Decay Clock", sig: "mPAYQhcnxHetkfYSgutShKqHx3FDGF9pciS7uTqtwbPcJYfkGqJrfs1khJt21gDw2PHTbc1orJfuhHVPEHUyBDs", expect: "LiquidityDecayClockNotReached" },
  { name: "Attack 7: Non-Disableable Depth Gate (Audit M2)", sig: "NapYpY94AFFL1gxoQajN8c6LCKzUt61h5FQrLBnMCVMhcwBve31ECfF6Xw3GAKG9xSUzpzSDMYzx7DzVy9uw4Ne", expect: "InvalidDepthGate" },
  { name: "Attack 8: 2-Pool Copula Thin-Leg Poisoning Blocked", sig: "HRdoaS952gncUMWK6X1UmCxx8Kzr3CjM6ot1Xi1JjhTBJG7PamZcRCVDDx2uAxYHHK2FJtsKpe2z1wredHcySEg", expect: "InsufficientExecutableDepth" },
  { name: "Attack 9: Dual FOMC x CPI Copula Below Threshold (CPI=50%)", sig: "V6Uxj4GT9G8Hn5y1ruQW4mZXFTCxXYbxFDULUndq3fbQPWxY1WXDZByx5FBZs1DdyzbDG9cgHWBYJ2D9pSQz3cK", expect: "TriggerThresholdNotMet" },
  { name: "Attack 10: V3 SpreadPolicy Identical Legs Blocked", sig: "3oDp8tAEkriaMSqwv8wpsFspsWeJxcXUVBHByVieL45ar1CzbS62K36SWf4kS8zPhStFq8VwR97qBpjQWbFxLoia", expect: "InvalidSpreadLegs" },
  { name: "Attack 11: V4 Post-CPI Replay Rejected (Single-Fire Consumed)", sig: "5yutmkG5k3duzi56KTGhRexwQmiWdv2a1vyekM3YGzSBXZEow77DgmCMDJxBJWLyRWQNXv5CKFUt8ayB2m7T9T21", expect: "PolicyAlreadyExecuted" },
];

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function toBase58(bytes) {
  let num = 0n;
  for (const b of bytes) num = (num << 8n) + BigInt(b);
  let out = "";
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)] + out;
    num /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(method, params) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const res = await fetch(RPC, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (res.status === 429) {
      await sleep(1000 * (attempt + 1));
      continue;
    }
    const json = await res.json();
    if (json.error) throw new Error(`${method}: ${json.error.message}`);
    return json.result;
  }
  throw new Error(`${method}: rate-limited after retries`);
}

function gaussianCdf(z) {
  const neg = z < 0;
  const x = Math.abs(z);
  const t = 1 / (1 + 0.2316419 * x);
  const poly = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const pdf = Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  const tail = Math.min(1, Math.max(0, pdf * poly));
  return neg ? tail : 1 - tail;
}

async function main() {
  console.log(`\n=== TAPER LIVE SOLANA DEVNET VERIFIER (${RPC}) ===\n`);
  let failed = 0;
  const check = (label, ok, detail) => {
    console.log(`${ok ? "[PASS]" : "[FAIL]"} ${label} — ${detail}`);
    if (!ok) failed++;
  };

  // 1. Live Accounts Check (single batched RPC call)
  const accts = (await rpc("getMultipleAccounts", [
    [PROGRAM_ID, FOMC_POOL, DRIFT_USER, POLICY_PDA, ...LADDER_PDAS, COPULA_V2_PDA, CPI_POOL, DUAL_FOMC_CPI_PDA, ANCHOR_IDL_ACCOUNT, SPREAD_V3_PDA, EXECUTED_V4_CPI_PDA, LIVE_SIM_V4_CPI_PDA],
    { encoding: "base64" },
  ])).value;

  check("Policy Guardian Program Executable", Boolean(accts[0]?.executable), PROGRAM_ID);

  const poolBuf = accts[1]?.data?.[0] ? Buffer.from(accts[1].data[0], "base64") : null;
  check(
    "Live Devnet FOMC Dynamic Gaussian pm-AMM Pool",
    Boolean(poolBuf && accts[1].owner === PM_AMM_PROGRAM_ID && poolBuf.length === 228),
    poolBuf ? `${FOMC_POOL} (dynamic=${poolBuf[216] === 1}, collateral=$${Number(poolBuf.readBigUInt64LE(217)) / 1e6})` : "missing"
  );

  if (poolBuf) {
    const yesRes = toBase58(poolBuf.subarray(40, 72));
    const noRes = toBase58(poolBuf.subarray(72, 104));
    const L = Number(poolBuf.readBigUInt64LE(168) + (poolBuf.readBigUInt64LE(176) << 64n)) / 1e18;
    const resAccts = (await rpc("getMultipleAccounts", [[yesRes, noRes], { encoding: "base64" }])).value;
    const x = Number(Buffer.from(resAccts[0].data[0], "base64").readBigUInt64LE(64)) / 1e6;
    const y = Number(Buffer.from(resAccts[1].data[0], "base64").readBigUInt64LE(64)) / 1e6;
    const z = (y - x) / L;
    const prob = gaussianCdf(z);
    const depth = L * (Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI));
    check(
      "On-Chain Gaussian Quote Decode (4MZb...ir6ut)",
      prob > 0.7 && depth > 150,
      `YES=${(prob * 100).toFixed(2)}% | V(P)=$${depth.toFixed(2)} USDG | L=$${L.toFixed(1)}`
    );
  }

  const driftBuf = accts[2]?.data?.[0] ? Buffer.from(accts[2].data[0], "base64") : null;
  const delegateOnChain = driftBuf ? toBase58(driftBuf.subarray(40, 72)) : "";
  check(
    "Live Drift v2 User.delegate @ offset 40..72",
    Boolean(driftBuf && accts[2].owner === DRIFT_PROGRAM_ID && delegateOnChain === DELEGATE_PDA),
    `delegate=${delegateOnChain}`
  );

  const policyBuf = accts[3]?.data?.[0] ? Buffer.from(accts[3].data[0], "base64") : null;
  check(
    "Live Standing ProtectionPolicy PDA",
    Boolean(policyBuf && accts[3].owner === PROGRAM_ID),
    `${POLICY_PDA} (${policyBuf ? policyBuf.length : 0} bytes)`
  );

  const ladderAlive = LADDER_PDAS.every((_, idx) => {
    const a = accts[4 + idx];
    return Boolean(a && a.owner === PROGRAM_ID && Buffer.from(a.data[0], "base64").length === 236);
  });
  check(
    "Live Standing 3-Tranche Gaussian Taper Ladder PDAs (T10/T11/T12)",
    ladderAlive,
    `${LADDER_PDAS.map((p) => p.slice(0, 8)).join(" / ")} (3 x 236 bytes)`
  );

  const copulaBuf = accts[7]?.data?.[0] ? Buffer.from(accts[7].data[0], "base64") : null;
  check(
    "Live Standing V2 Permissionless Copula + Bounty + Lockout PDA (T40)",
    Boolean(copulaBuf && accts[7].owner === PROGRAM_ID && copulaBuf.length === 287 && accts[7].lamports >= 5_000_000),
    `${COPULA_V2_PDA} (${copulaBuf ? copulaBuf.length : 0} bytes, ${((accts[7]?.lamports || 0) / 1e9).toFixed(4)} SOL escrowed)`
  );

  const cpiPoolBuf = accts[8]?.data?.[0] ? Buffer.from(accts[8].data[0], "base64") : null;
  check(
    "Live 2nd Distinct Devnet CPI Dynamic Gaussian pm-AMM Pool",
    Boolean(cpiPoolBuf && accts[8].owner === PM_AMM_PROGRAM_ID && cpiPoolBuf.length === 228),
    `${CPI_POOL} (dynamic=${cpiPoolBuf ? cpiPoolBuf[216] === 1 : false}, collateral=$${cpiPoolBuf ? Number(cpiPoolBuf.readBigUInt64LE(217)) / 1e6 : 0})`
  );

  const dualPdaBuf = accts[9]?.data?.[0] ? Buffer.from(accts[9].data[0], "base64") : null;
  check(
    "Live Standing 2-Market FOMC x CPI Copula PDA (T50, Armed by Stranger)",
    Boolean(dualPdaBuf && accts[9].owner === PROGRAM_ID && dualPdaBuf.length === 287 && Number(dualPdaBuf.readBigUInt64LE(198)) > 0),
    `${DUAL_FOMC_CPI_PDA} (armed_slot=${dualPdaBuf ? Number(dualPdaBuf.readBigUInt64LE(198)) : 0})`
  );

  const idlBuf = accts[10]?.data?.[0] ? Buffer.from(accts[10].data[0], "base64") : null;
  check(
    "On-Chain Anchor V3 IDL Published on Devnet (Explorer-Decoded)",
    Boolean(idlBuf && accts[10].owner === PROGRAM_ID && idlBuf.length > 4000),
    `${ANCHOR_IDL_ACCOUNT} (${idlBuf ? idlBuf.length : 0} bytes)`
  );

  const spreadBuf = accts[11]?.data?.[0] ? Buffer.from(accts[11].data[0], "base64") : null;
  check(
    "Live Standing V3 Atomic 2-Leg SpreadPolicy PDA (SOL/ETH <=$25 delta)",
    Boolean(spreadBuf && accts[11].owner === PROGRAM_ID && spreadBuf.length === 215),
    `${SPREAD_V3_PDA} (${spreadBuf ? spreadBuf.length : 0} bytes)`
  );

  const execV4Buf = accts[12]?.data?.[0] ? Buffer.from(accts[12].data[0], "base64") : null;
  const execV4Active = execV4Buf ? execV4Buf[214] === 1 : true;
  const execV4Done = execV4Buf ? execV4Buf[215] === 1 : false;
  const execV4At = execV4Buf ? Number(execV4Buf.readBigInt64LE(216)) : 0;
  const execV4Lamports = accts[12]?.lamports || 0;
  check(
    "Live Executed V4 Dual-Protocol CPI PDA (T60: Consumed + 0.005 SOL Bounty Paid Out)",
    Boolean(execV4Buf && accts[12].owner === PROGRAM_ID && !execV4Active && execV4Done && execV4At > 0 && execV4Lamports < 4_000_000),
    `${EXECUTED_V4_CPI_PDA} (active=${execV4Active}, executed=${execV4Done}, executed_at=${execV4At}, pda_lamports=${execV4Lamports} < 0.004 SOL)`
  );

  const simV4Buf = accts[13]?.data?.[0] ? Buffer.from(accts[13].data[0], "base64") : null;
  check(
    "Live Standing V4 Zero-Wallet CPI Simulation PDA (T61: 0.005 SOL Bounty Escrowed)",
    Boolean(simV4Buf && accts[13].owner === PROGRAM_ID && simV4Buf.length === 287 && simV4Buf[214] === 1 && simV4Buf[215] === 0 && accts[13].lamports >= 5_000_000),
    `${LIVE_SIM_V4_CPI_PDA} (active=true, executed=false, ${((accts[13]?.lamports || 0) / 1e9).toFixed(4)} SOL escrowed)`
  );

  console.log("\n--- Confirmed Positive Devnet Lifecycle Transactions ---");
  for (const item of PASS_TXS) {
    await sleep(650);
    const tx = await rpc("getTransaction", [item.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    const ok = Boolean(tx && tx.meta && tx.meta.err === null);
    check(item.name, ok, `slot=${tx?.slot ?? "?"} tx=${item.sig.slice(0, 12)}...`);
  }

  console.log("\n--- Confirmed On-Chain Attack-Rejection Matrix (Real Devnet Logs) ---");
  for (const item of REJECT_TXS) {
    await sleep(650);
    const tx = await rpc("getTransaction", [item.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    const logs = tx?.meta?.logMessages || [];
    const hit = logs.find((l) => l.includes(item.expect));
    const ok = Boolean(tx && tx.meta && tx.meta.err !== null && hit);
    check(item.name, ok, hit ? `${item.expect} (slot=${tx.slot} tx=${item.sig.slice(0, 12)}...)` : `missing ${item.expect}`);
  }

  console.log(`\n=== VERIFICATION SUMMARY: ${failed === 0 ? "ALL CHECKS PASSED" : `${failed} CHECKS FAILED`} ===\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("VERIFIER ERROR:", err);
  process.exit(1);
});
