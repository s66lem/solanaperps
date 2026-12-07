# `@taper/sdk`

TypeScript SDK for integrating Taper's non-custodial Drift v2 + PREDICT `pm-AMM` event-protection policies (`EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc`).

```ts
import { Connection, PublicKey } from "@solana/web3.js";
import {
  buildAtomicProtectBundleTx,
  discoverSleeves,
  POLICY_GUARDIAN_PROGRAM_ID,
} from "@taper/sdk";

const connection = new Connection("https://api.devnet.solana.com", "confirmed");

// 1. Discover live permissionless policies & bounties on-chain
const sleeves = await discoverSleeves(connection, POLICY_GUARDIAN_PROGRAM_ID);
console.log(`Found ${sleeves.length} live policies`);

// 2. Build a 1-tx Drift delegate bind + depth-gated reduce-only policy
const tx = buildAtomicProtectBundleTx({
  owner: new PublicKey("93enfoHfoKS8Ap8vkpd89Hv36q71ZdBo7yybwJ2zbVyu"),
  keeper: PublicKey.default, // permissionless searcher execution
  pmAmmPool: new PublicKey("4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut"),
  driftSubAccountId: 0,
  perpMarketIndex: 0, // SOL-PERP
  trancheId: 0,
  triggerDirection: "AboveOrEqual",
  triggerProbBps: 7000, // >= 70% YES
  minPoolCollateralRaw: 500_000_000n,
  minExecutableDepthRaw: 150_000_000n, // >= $150 Gaussian V(P)
  maxLiqRatioBps: 0,
  maxReduceBase: 2_000_000_000n, // 2 SOL
  minFillBps: 5000,
  maxSlippageBps: 200,
  minExecPrice: 0n,
  maxExecPrice: 0n,
  minArmSlots: 4n,
  expiryTs: 0n,
  crankBountyLamports: 5_000_000n, // 0.005 SOL searcher bounty
});
```

### Build & Test
```bash
pnpm --dir sdk build
pnpm --dir sdk test
pnpm --dir sdk smoke   # Live Solana Devnet verification
```
