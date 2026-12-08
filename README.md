# Taper — Event-Aware Perp Sleeve

[![Taper CI & Live Devnet Verifier](https://github.com/s66lem/solanaperps/actions/workflows/ci.yml/badge.svg)](https://github.com/s66lem/solanaperps/actions/workflows/ci.yml)

**Taper cuts a Drift perpetual position when a PREDICT `pm-AMM` pool clears both your probability threshold and executable depth gate. Funds never leave your Drift subaccount. The delegate PDA can only reduce exposure—never add size or flip direction—and revoke takes one transaction.**

- **Live Terminal & Solana Blink:** [taper.salem.rip](https://taper.salem.rip) · [Solana Blink (dial.to)](https://dial.to/?action=solana-action%3Ahttps%3A%2F%2Ftaper.salem.rip%2Fapi%2Factions%2Fprotect&cluster=devnet) (deployed on Cloudflare Workers; click **Safety Tests → Run all** with no wallet to run 8 live Solana Devnet simulations).
- **Live on Solana Devnet (`EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc`, latest upgrade [`36nwJMyk…c44Z`](https://explorer.solana.com/tx/36nwJMykLaWJtLNiPtm9cPY7RTFpvD7DuuSkMFeDVnWvrv1yUsAWsqdFG3cvTXbZsPGgysN3oRJWCPQTpzd2c44Z?cluster=devnet)):**
  - 2-pool Bivariate Gaussian Copula `arm_protection`: **8,095 CU** (`17.6×` reduction from `142,317 CU`, `4.05%` of Solana's default 200k CU budget).
  - Full dual-protocol CPI `PolicyGuardian → EwanSpark/pmAMM` (`buy_outcome_tokens` + `swap NO→YES` + `0.005 SOL` permissionless searcher bounty): **162,546 CU** (fits inside Solana's default 200k CU budget with `37.4k CU` headroom; live Devnet execution [`3ZFHTPu3…mvecCA`](https://explorer.solana.com/tx/3ZFHTPu3mbGhzmvEyYYFu1g2gh7kqXxpzENfYczf5fBpYwdFNTuaf4jvvbEBr33EbxkXy2mXkQQA4YhVFymvecCA?cluster=devnet) acquired `+68.86 YES` and paid `+0.005 SOL` to a stranger searcher).
  - **11/11 on-chain attack rejections** verified on Devnet (see [SECURITY.md](SECURITY.md)).
- **Drift reduce-only IOC fill proof (`+5.0 → +3.0 SOL`):** Verified on a pinned `solana-test-validator` running unmodified production `drift.so` + `pm_amm.so` + `policy_guardian.so` (`scripts/e2e-real-drift-production.ts`, 8/8 passing) because Drift Devnet's `SOL-PERP` Pyth Lazer oracle (`3m6i4RFW…`) halted on `2026-11-08`.
- **Zero-wallet verification:** Open **Safety Tests** in the terminal (`Shift+5`), or run `pnpm verify` (51/51 live Devnet checks) and `pnpm scan`.
- **Demo walkthrough:** [taper-demo.mp4](assets/demo/taper-demo.mp4) (1:36, 1080p @ 60fps live browser recording with narrated walkthrough).

![Taper Terminal — Event-Aware Drift Perp Risk Sleeve](assets/screenshots/terminal-hero.png)

<details>
<summary>More views: On-Chain Safety Tests, Spot-Candle Backtest &amp; Command Palette</summary>

![On-Chain Safety Tests — Live Solana Devnet Simulation Logs](assets/screenshots/live-bpf-console.png)

![Spot-Candle Backtest — SOL/BTC/ETH 5x Leverage Survival](assets/screenshots/real-87d-backtest.png)

![Command Palette — Devnet Policy Inspector &amp; Mainnet Drift Wallet Import](assets/screenshots/cmdk-inspector.png)

</details>

## Core Mechanism

1. **Non-Custodial Delegate Authority (`programs/policy-guardian`):** The trader appoints a per-subaccount **Delegate PDA** (`["delegate", owner, sub_account_id]`) on their Drift subaccount and registers single-fire **Policy PDAs** (`["policy", owner, sub_account_id, perp_market_index, tranche_id]`).
2. **On-Chain Gaussian Depth Gate:** Reads raw `EwanSpark/pmAMM` `Pool` bytes and SPL Token YES/NO reserve balances on-chain, computes exact implied probability $P = \Phi((y-x)/L_{\text{eff}})$ and Gaussian quote depth $V(P) = L_{\text{eff}}\,\phi(z)$ in native 64-bit Q30/Q40 fixed-point, and fails closed (`InsufficientExecutableDepth`, `6028`) on thin sweeps.
3. **Leaf Drop & Bivariate Copula:** Supports dynamic liquidity-decay tranches ($L_{\text{eff}}/L_0 \le \rho_k$), 2-pool Gaussian copula triggers $\Phi_2(z_1, z_2; \rho)$, ratio-locked 2-leg spread exits (`SpreadDeltaBreached`, `6035`), and dual-protocol `pm-AMM` auto-hedging with 1-click owner token reclaim.
4. **Audit-Hardened Guardrails:** On-chain Drift oracle slippage cap (`last_oracle_price`), two-phase anti-flash-loan arming window (`+4..+154` slots), `reduce_only` + `immediate_or_cancel` enforcement, post-CPI exposure-decrease assertion, atomic single-fire consumption, and 1-tx user revoke with rent return.

### Measured Live Solana Devnet Compute Unit Footprint
Measured via live `simulateTransaction` on `EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc`:
- `arm_protection` (2-Pool Bivariate Gaussian Copula $\Phi_2(z_1, z_2; \rho)$ + dual dynamic Leaf-Drop $\sqrt{(T-t)/(T-t_0)}$ + dual depth gates): **8,095 CU** (`4.05%` of 200k default)
- `register_policy` + single-pool `arm_protection` (2 instructions combined): **25,869 CU**
- `execute_pm_amm_auto_hedge` (2-Pool Copula + Dual CPI `buy_outcome_tokens` + `swap` into `EwanSpark/pmAMM` + SOL bounty transfer): **162,546 CU**
- `revoke_policy`: **4,123 CU**

<details>
<summary>Architecture Diagram, Live Devnet Proof Archive &amp; 11/11 Attack-Rejection Matrix</summary>

```mermaid
flowchart LR
  Trader["Trader Wallet"] -->|"1 Atomic Tx: Delegate + Policy PDA + Optional SOL Bounty"| PG["Policy Guardian (EQZDeUDM...)"]
  PM["PREDICT Spark pm-AMM Pools"] -->|"On-Chain Q30/Q40 Phi(z), V(P), Phi_2(z1,z2;rho)"| PG
  Searcher["Owner / Keeper / Permissionless Searcher"] -->|"Phase 1: arm_protection (+4..+154 slot window)"| PG
  Searcher -->|"Phase 2: execute_protection / execute_pm_amm_auto_hedge"| PG
  PG -->|"PDA-Signed CPI: Drift reduce_only IOC + cancel_orders"| Drift["Drift Protocol v2 Subaccount"]
  PG -->|"PDA-Signed Dual CPI: buy_outcome_tokens + swap (NO->YES)"| PM
  Drift -->|"Post-CPI Exposure Drop & Min-Fill Assertion"| PG
```

### Program IDs & Confirmed Devnet Transactions

| Component | Address / Explorer Link |
|---|---|
| `policy_guardian` (Anchor sBPFv3 Live Devnet) | [`EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc`](https://explorer.solana.com/address/EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc?cluster=devnet) ([On-Chain IDL](https://explorer.solana.com/address/HYtcnP8DkGj57n9tqHhkQwM9hYWspam51BKNDfr3wEAV?cluster=devnet) · [22.9k CU Upgrade](https://explorer.solana.com/tx/29PCtsBFBYV4CrRaBSt9xktFpBnoRoofuhZpbqYQdhwAr7nGDXgnmy1BjEp12yYUNnCJdUH1bZAeKA5eBDmgxPG1?cluster=devnet)) |
| Dual-Protocol Atomic CPI (`PolicyGuardian` → `EwanSpark/pmAMM`, `+68.86 YES`, `+0.005 SOL` bounty paid) | [Register T60](https://explorer.solana.com/tx/ssSvryszfbRThhLDT2fX4D3sjymNqLrXpLjxFiQr152Sras4DrRKTPXoS6tFXtZo41bFJ8WtTxM7myuEDqqhevF?cluster=devnet) · [Stranger Arm](https://explorer.solana.com/tx/4MzPZcfgqLGFxM2rUmQoidVYUYVQ4AFzahqsr65j5Z7EyiPVk4KYLu93SLWepHV2ErEx4W15sW23fgPt3M2J4X3n?cluster=devnet) · [**Execute + Bounty Paid**](https://explorer.solana.com/tx/3ZFHTPu3mbGhzmvEyYYFu1g2gh7kqXxpzENfYczf5fBpYwdFNTuaf4jvvbEBr33EbxkXy2mXkQQA4YhVFymvecCA?cluster=devnet) · [Owner Reclaim YES](https://explorer.solana.com/tx/epd65JrYzFJMxhniT5xbhtTedi9Ew7ArPACJq7fXyP2HpGe8KvSb4ktRzd4VGQ3VUQmXN9eJ1P2rN4413XpyKen?cluster=devnet) |
| PREDICT Spark `pm-AMM` | [`EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV`](https://explorer.solana.com/address/EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV?cluster=devnet) |
| Live Devnet FOMC & CPI Dynamic Gaussian Pools | [`4MZbPVZCg4…ir6ut`](https://explorer.solana.com/address/4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut?cluster=devnet) · [`C5PpXkWyP8…iwG4`](https://explorer.solana.com/address/C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4?cluster=devnet) |
| Drift Protocol v2 | [`dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH`](https://explorer.solana.com/address/dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH?cluster=devnet) |
| Atomic Bind, 3-Step Ladder & 1-Tx Revoke | [Atomic Bind](https://explorer.solana.com/tx/2EkDCmxqY5eZfYHQ5nEZsyaULSKGRhoWTGsr9Q6b24bxjWnduvLB8U62GTZkTZahP6Gz7cHVkZ8N3TjrwgZ2w1fd?cluster=devnet) · [3-Step Ladder](https://explorer.solana.com/tx/4LK3PQ59YB4FXmkJxCfXCnrmDSxewxa1EywFjWHq7wPpRnKhqhGWuPjk4vmaUhVD9ji9y9yE8qLsk7HvUbvLEChU?cluster=devnet) · [1-Tx Revoke](https://explorer.solana.com/tx/22JieBjAjfuGgs9nfDX9hFKHD6YR8Vidr5jxaqrzghfENceW4hxk5cGBCrhu5VfmdrAEqPwWVcBwmak6iHXhqJdz?cluster=devnet) |
| Standing 2-Leg `SpreadPolicy` (`SOL/ETH ≤ $25 Δ`) | [`3WajuRAq…Mmu9p`](https://explorer.solana.com/address/3WajuRAqb5pY9u8K8ny4Zrw4TJ8ixRng9Wyk5jgMmu9p?cluster=devnet) · [Register](https://explorer.solana.com/tx/47FvTM83Yiz3tUudHkvcLCaYrBCvHEix2HAA1czD4YZJgyWziAe9Pma3irmNX31B91P67jJi4JSpFkqoAEwy9XVw?cluster=devnet) |

### On-Chain Attack-Rejection Matrix (11/11 Blocked on Devnet · [SECURITY.md](SECURITY.md))

| Attack Vector | Error Code | Devnet Proof |
| --- | --- | --- |
| 1. Thin `$600` pool spoof (>70% YES) | `InsufficientExecutableDepth` (`6028`) | [`4QwKByBS…FTXgLo`](https://explorer.solana.com/tx/4QwKByBSnvdus12Usb7hS8wkJzrfdgXY3e1gGV4fXbj8o6Rd3eBFKadgEXZUYH3mBbiZ79XFvsqdUVRUafFTXgLo?cluster=devnet) |
| 2. Expired pool maturity guard | `PmAmmPoolExpired` (`6024`) | [`4PwVY6RC…phdT8gg`](https://explorer.solana.com/tx/4PwVY6RC22nA8kCCoyzMekbhEAeoVSWnLPULPn5tLwQu71TtWV3CF2kb3bX2ZWaZ7cC8K2XMs1LuGgtrXphdT8gg?cluster=devnet) |
| 3. Unauthorized keeper hijack | `UnauthorizedCaller` (`6010`) | [`VqSCtTG6…NakPGW`](https://explorer.solana.com/tx/VqSCtTG6ZUu2RFgQYHLTFCTxeWCJ9x3wqAUKS5ALMs6xa7cAV6QpKrJbC4rRCw5eTNSLoom6H87VF2eERNakPGW?cluster=devnet) |
| 4. Flash-loan premature execution | `ArmDelayNotSatisfied` (`6009`) | [`3MRoovtX…YnNhfrXC`](https://explorer.solana.com/tx/3MRoovtXyBDnYgbfo5wx7AsoUtwpKHmpgyXw6F1xenvs9jPc1YofyJRbGmY5RRDQ4cQ8hXss1ptwek59YnNhfrXC?cluster=devnet) |
| 5. User wins revoke race | `AccountNotInitialized` (`3012`) | [`36duaWjG…339UMS`](https://explorer.solana.com/tx/36duaWjGML8u9hkKeoiwaNYfoDqZjXmMLf66orqAiJvcTaEmaBvroRd631KyuAnL3wNoFEfirjvtcKh79u339UMS?cluster=devnet) |
| 6. Dynamic liquidity-decay clock | `LiquidityDecayClockNotReached` (`6029`) | [`mPAYQhcn…HUyBDs`](https://explorer.solana.com/tx/mPAYQhcnxHetkfYSgutShKqHx3FDGF9pciS7uTqtwbPcJYfkGqJrfs1khJt21gDw2PHTbc1orJfuhHVPEHUyBDs?cluster=devnet) |
| 7. Zero depth gate (`min_depth = 0`) | `InvalidDepthGate` (`6002`) | [`NapYpY94…9uw4Ne`](https://explorer.solana.com/tx/NapYpY94AFFL1gxoQajN8c6LCKzUt61h5FQrLBnMCVMhcwBve31ECfF6Xw3GAKG9xSUzpzSDMYzx7DzVy9uw4Ne?cluster=devnet) |
| 8. Copula thin secondary leg | `InsufficientExecutableDepth` (`6028`) | [`HRdoaS95…HcySEg`](https://explorer.solana.com/tx/HRdoaS952gncUMWK6X1UmCxx8Kzr3CjM6ot1Xi1JjhTBJG7PamZcRCVDDx2uAxYHHK2FJtsKpe2z1wredHcySEg?cluster=devnet) |
| 9. Copula below joint threshold | `TriggerThresholdNotMet` (`6030`) | [`V6Uxj4GT…SQz3cK`](https://explorer.solana.com/tx/V6Uxj4GT9G8Hn5y1ruQW4mZXFTCxXYbxFDULUndq3fbQPWxY1WXDZByx5FBZs1DdyzbDG9cgHWBYJ2D9pSQz3cK?cluster=devnet) |
| 10. Identical spread legs (`SOL/SOL`) | `InvalidSpreadLegs` (`6036`) | [`3oDp8tAE…FxLoia`](https://explorer.solana.com/tx/3oDp8tAEkriaMSqwv8wpsFspsWeJxcXUVBHByVieL45ar1CzbS62K36SWf4kS8zPhStFq8VwR97qBpjQWbFxLoia?cluster=devnet) |
| 11. Post-CPI single-fire replay | `PolicyAlreadyExecuted` (`6007`) | [`5yutmkG5…m7T9T21`](https://explorer.solana.com/tx/5yutmkG5k3duzi56KTGhRexwQmiWdv2a1vyekM3YGzSBXZEow77DgmCMDJxBJWLyRWQNXv5CKFUt8ayB2m7T9T21?cluster=devnet) |

### Spot-Candle Backtest (`pnpm backtest`)
Simulated on 350 6-hour Coinbase spot candles (`2026-09-10..2026-12-06`) across `SOL-USD` (`-39.3%`), `BTC-USD` (`-40.3%`), and `ETH-USD` (`-41.7%`) at 5× leverage (`$10,000` start per asset; hedge priced at model depth, not historical PREDICT fills or live Drift funding):

| Asset | Spot Move | Unprotected 5× | Traditional `-6%` Stop | Taper Sleeve | Thin Spikes Blocked |
| --- | ---: | ---: | ---: | ---: | ---: |
| `SOL-USD` | `-39.3%` | `LIQ ($0)` | `$145` (8 stops) | `$8,197` (`0 liq`) | `45` |
| `BTC-USD` | `-40.3%` | `LIQ ($0)` | `$144` (7 stops) | `$7,257` (`0 liq`) | `35` |
| `ETH-USD` | `-41.7%` | `LIQ ($0)` | `$144` (8 stops) | `$7,640` (`0 liq`) | `54` |

</details>

## SDK, Verification & Local Development

- **Plug-and-Play TypeScript SDK (`@taper/sdk`):** Composable `attachRiskSleeve` / `predictPmAmmSignal` / `driftPerpVenue` adapters ([sdk/src/plug.ts](sdk/src/plug.ts)) plus low-level `buildAtomicProtectBundleTx` + `discoverSleeves` ([sdk/README.md](sdk/README.md)); verified with `pnpm --dir sdk test` (11/11) and `pnpm --dir sdk smoke`.
- **Rust Math & Security Property Suite (14/14 tests, 35,500+ states):** `cargo test -p policy-guardian --lib -- --nocapture`
- **Live Devnet Verification:** `pnpm verify` (51/51 checks) · `pnpm scan` (live permissionless searcher bounty scanner)
- **Keeper Tests (16/16 Vitest):** `pnpm --dir keeper test`
- **Frontend Terminal & Real Chromium E2E (13/13 checks):**
  ```bash
  cp .env.example .env.local
  pnpm --dir app install && pnpm --dir app build && pnpm --dir app start
  ```

## Repository Layout

- [programs/policy-guardian](programs/policy-guardian): Anchor sBPFv3 program (`register_policy`, `arm_protection`, `execute_protection`, `revoke_policy`, `register_spread_policy`, `execute_spread_protection`, `revoke_spread_policy`, `execute_pm_amm_auto_hedge`, `reclaim_delegate_tokens`).
- [sdk](sdk): `@taper/sdk` TypeScript package (PDAs, Borsh tx builders, Gaussian math, permissionless sleeve discovery).
- [keeper](keeper): WebSocket keeper with reconnect resync, stale-feed/thin-depth rejection, two-phase arming, and profit-gated crank evaluation.
- [app](app): Next.js trading terminal with Wallet Standard support, Drift Mainnet wallet importer, Safety Tests Devnet console, spot-candle backtest, Solana Blink (`/api/actions/protect`), and full keyboard shortcuts (`?`).
- [SECURITY.md](SECURITY.md): Threat model and on-chain guard mapping for all 11 Devnet attack rejections.
