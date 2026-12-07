# Taper — Event-Aware Perp Sleeve

[![Taper CI & Live Devnet Verifier](https://github.com/s66lem/solanaperps/actions/workflows/ci.yml/badge.svg)](https://github.com/s66lem/solanaperps/actions/workflows/ci.yml)

**When prediction-market odds and executable pool depth both clear, Taper reduces your Drift perpetual position automatically.** Funds stay in your Drift subaccount, the delegate PDA can never add size or flip direction, and you can revoke authority in one transaction.

Built on Solana for **Drift Protocol v2**, **PREDICT Spark `pm-AMM`** (`EwanSpark/pmAMM`), and **OrbitFlare RPC**.

![Taper Terminal — Event-Aware Drift Perp Risk Sleeve](assets/screenshots/terminal-hero.png)

### What Is Proven Live on Solana Devnet vs. Local Validator

- **Live on public Solana Devnet (`EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc`):** Non-custodial Drift delegate binding, on-chain 128-bit Gaussian $\Phi(z)$ / depth gate $V(P) = L_{\text{eff}}\,\phi(z)$, 2-pool Gaussian copula $\Phi_2(z_1, z_2; \rho)$, dual-protocol CPI into live `EwanSpark/pmAMM` ([`3ZFHTPu3…mvecCA`](https://explorer.solana.com/tx/3ZFHTPu3mbGhzmvEyYYFu1g2gh7kqXxpzENfYczf5fBpYwdFNTuaf4jvvbEBr33EbxkXy2mXkQQA4YhVFymvecCA?cluster=devnet): `+68.86 YES`, `+0.005 SOL` searcher bounty paid), 1-tx revoke with rent return, and **11/11 on-chain attack rejections** (`pnpm verify`: 51/51 passing).
- **Drift reduce-only IOC fill (`+5.0 → +3.0 SOL`):** Verified on a pinned `solana-test-validator` running unmodified production `drift.so` + `pm_amm.so` + `policy_guardian.so` (`scripts/e2e-real-drift-production.ts`, 8/8 passing) because Drift Devnet's `SOL-PERP` Pyth Lazer oracle (`3m6i4RFW…`) halted on `2026-11-08`.
- **Zero-wallet judge verification:** Open the **Safety Tests** tab in the app (or run `pnpm verify`) to execute 8 real Devnet `simulateTransaction` proofs—including live `PolicyGuardian → pm-AMM` CPI and 5 attack rejections—with no wallet or Devnet SOL required.

<details>
<summary>More views: On-Chain Safety Tests, Spot-Candle Backtest &amp; Command Palette</summary>

![On-Chain Safety Tests — Live Solana Devnet Simulation Logs](assets/screenshots/live-bpf-console.png)

![Spot-Candle Backtest — SOL/BTC/ETH 5x Leverage Survival](assets/screenshots/real-87d-backtest.png)

![Command Palette — Live Devnet Policy Inspector &amp; Mainnet Drift Wallet Import](assets/screenshots/cmdk-inspector.png)

</details>

<details>
<summary>Architecture flow diagram</summary>

```mermaid
flowchart LR
  Trader["Trader Wallet"] -->|"1 Atomic Tx: Delegate + Policy PDA + Optional SOL Bounty"| PG["Policy Guardian (EQZDeUDM...)"]
  PM["PREDICT Spark pm-AMM Pools"] -->|"On-Chain 128-bit Phi(z), V(P), Phi_2(z1,z2;rho)"| PG
  Searcher["Owner / Keeper / Permissionless Searcher"] -->|"Phase 1: arm_protection (+4..+154 slot window)"| PG
  Searcher -->|"Phase 2: execute_protection / execute_pm_amm_auto_hedge"| PG
  PG -->|"PDA-Signed CPI: Drift reduce_only IOC + cancel_orders"| Drift["Drift Protocol v2 Subaccount"]
  PG -->|"PDA-Signed Dual CPI: buy_outcome_tokens + swap (NO->YES)"| PM
  Drift -->|"Post-CPI Exposure Drop & Min-Fill Assertion"| PG
```

</details>

## Core Mechanism

Traders attach a PREDICT Gaussian `pm-AMM` event market directly to a Drift perpetual subaccount position:

1. **Non-Custodial Delegate Authority (`programs/policy-guardian`):** Funds never leave Drift. The trader appoints our per-subaccount **Delegate PDA** (`["delegate", owner, sub_account_id]`) as delegate on their Drift subaccount and registers one or more bounded single-fire **Policy PDAs** (`["policy", owner, sub_account_id, perp_market_index, tranche_id]`).
2. **Cut to Phi — On-Chain Gaussian Depth Gate:** `policy-guardian` reads raw `EwanSpark/pmAMM` `Pool` bytes and SPL Token YES/NO reserve balances on-chain, computes exact implied probability $P = \Phi((y-x)/L_{\text{eff}})$ and Gaussian quote depth $V(P) = L_{\text{eff}}\,\phi(z)$, and fails closed (`InsufficientExecutableDepth` / `InsufficientPoolCollateral`) on thin sweeps.
3. **Leaf Drop — Staged Liquidity-Decay Tranches:** Supports multi-tranche policies keyed to dynamic `pm-AMM` liquidity decay ($L_{\text{eff}}/L_0 \le \rho_k$) so positions shed exposure smoothly ahead of resolution rather than dumping into a cascade.
4. **Audit-Hardened On-Chain Guardrails:**
   - **Oracle-Anchored Slippage Cap:** Reads Drift `PerpMarket.amm.historical_oracle_data.last_oracle_price` directly on-chain (no keeper-supplied oracle spoofing).
   - **Two-Phase Anti-Manipulation Arming Window:** `arm_protection` stamps `armed_slot`; `execute_protection` enforces both a lower bound (`clock.slot >= armed_slot + min_arm_slots`, `ArmDelayNotSatisfied`) and an upper staleness bound (`clock.slot <= armed_slot + min_arm_slots + MAX_ARM_WINDOW_SLOTS`, `ArmWindowExpired`) so neither same-slot flash loans nor stale-arm flash-loan bypasses can fire a cut.
   - **Strict Post-CPI Exposure Assertion:** Enforces `reduce_only = true`, `immediate_or_cancel = true`, `|post_base| < |pre_base|`, zero direction flip, minimum fill ratio (`min_fill_bps`), atomic single-fire consumption, and 1-tx user revoke with rent return.

## 30-Second One-Command Judge Verification

Verify all **51 live Solana Devnet checks** (published V4 Anchor IDL, live V4 Dual-Protocol Atomic CPI into `EwanSpark/pmAMM` with `+68.86 YES` acquired and `+0.005 SOL` stranger bounty paid, standing `T61` zero-wallet live CPI simulation PDA, standing V3 Atomic 2-Leg `SpreadPolicy`, 2 distinct FOMC/CPI Dynamic Gaussian pools, Gaussian quote math, 1-tx 3-step Gaussian Ladder, Autonomous WS-triggered 2-Market FOMC × CPI Copula auto-arm at `141,385 CU` unbudgeted, and **11/11 on-chain attack rejections** documented in [SECURITY.md](SECURITY.md)) directly from public Solana Devnet RPC (no wallet or API key required):
```bash
pnpm verify
pnpm scan   # Live Devnet permissionless searcher bounty scanner (decodes V1+V2+V3+V4 PDAs)
```

## Program IDs & Live Solana Devnet Proofs

| Component | Address / Explorer Link |
|---|---|
| `policy_guardian` V4 (Anchor · **sBPFv3 Live Devnet**) | [`EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc`](https://explorer.solana.com/address/EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc?cluster=devnet) ([deploy](https://explorer.solana.com/tx/XpzPnTvuPmjLPj9ZeDHcp6yvA28RaDGxoiqGRnrQBYMDW2Pfu4GUo4k12sqKTgobV6Xg19yRmca2gf1htNjuYYC?cluster=devnet) · [V2](https://explorer.solana.com/tx/2hoFGXNi7A9SXREQr3bo9CAj8d74ZmDbAamceR349Jt5kPWmLdG6JrpENqNeWyY4tTPoeyY2AgxWSiJ6nhk2VqeM?cluster=devnet) · [V3 sBPFv3](https://explorer.solana.com/tx/622SKBhTUUPoJ2kWSrXDDwJ5eRdx2AeaKKj3mc9Tr1wzEHcbt8aRUfAuNAUBzZoRwx1YDWvQU7b2CVjihxtN3KFJ?cluster=devnet) · [**V4 Dual-Protocol CPI**](https://explorer.solana.com/tx/4ZFFM3QXBLsfuWmLDZX51t6VCNgvFrUqinNBWwF43hkXYaABt8aLwFWgEvqNBtyJ7dBJcQB5B9PQNudG6h8r1s5k?cluster=devnet) · [On-Chain IDL](https://explorer.solana.com/address/HYtcnP8DkGj57n9tqHhkQwM9hYWspam51BKNDfr3wEAV?cluster=devnet)) |
| **V4 Live Dual-Protocol Atomic CPI** (`PolicyGuardian` → `EwanSpark/pmAMM`, **+68.86 YES acquired · +0.004995 SOL stranger bounty paid · 297k CU**) | [Register T60](https://explorer.solana.com/tx/ssSvryszfbRThhLDT2fX4D3sjymNqLrXpLjxFiQr152Sras4DrRKTPXoS6tFXtZo41bFJ8WtTxM7myuEDqqhevF?cluster=devnet) · [Stranger Arm](https://explorer.solana.com/tx/4MzPZcfgqLGFxM2rUmQoidVYUYVQ4AFzahqsr65j5Z7EyiPVk4KYLu93SLWepHV2ErEx4W15sW23fgPt3M2J4X3n?cluster=devnet) · [**LIVE CPI Execute + Bounty Paid**](https://explorer.solana.com/tx/3ZFHTPu3mbGhzmvEyYYFu1g2gh7kqXxpzENfYczf5fBpYwdFNTuaf4jvvbEBr33EbxkXy2mXkQQA4YhVFymvecCA?cluster=devnet) · [Owner 1-Click Reclaim YES](https://explorer.solana.com/tx/epd65JrYzFJMxhniT5xbhtTedi9Ew7ArPACJq7fXyP2HpGe8KvSb4ktRzd4VGQ3VUQmXN9eJ1P2rN4413XpyKen?cluster=devnet) |
| PREDICT Spark `pm-AMM` | [`EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV`](https://explorer.solana.com/address/EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV?cluster=devnet) (Devnet live) |
| Live Devnet FOMC Dynamic Gaussian Pool (Leg 1) | [`4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut`](https://explorer.solana.com/address/4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut?cluster=devnet) ([create market](https://explorer.solana.com/tx/5MXQTpUDByCLWViGfNkTEVqLxBcexh8MKAyzTYTCipDKgpZZorrxx4xYktLE8jNmrmbx3RhEAa4jj94x58if7Lp9?cluster=devnet) · [init pool](https://explorer.solana.com/tx/3PhUVWvxo1cihy1MuUVrhAbLi9SMwGAnWeDxD1uwL7a8WWats46ZZuWM93TjK63SQp2xaDaPk3iZW7roNtmhYaB8?cluster=devnet)) |
| Live Devnet CPI Dynamic Gaussian Pool (Leg 2) | [`C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4`](https://explorer.solana.com/address/C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4?cluster=devnet) ([create market](https://explorer.solana.com/tx/4vxKkLVfvomx41qjdDY3ZDEpVW7YAw7B9NMCFwYbt387pLaFA3MQivyUogytaBek4XESPvoHvw6j6TB9UVbSXBWK?cluster=devnet) · [init pool](https://explorer.solana.com/tx/26LmdqH1vRanH29ybZTuG9TaZhch1H1fgpCAomGAM5BxzTGTMzpk5B5cFN5yDT5UHhEmj22uXJBmTn1keENoPWfn?cluster=devnet)) |
| Drift Protocol v2 | [`dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH`](https://explorer.solana.com/address/dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH?cluster=devnet) ([Devnet user init](https://explorer.solana.com/tx/3tLwEcnA8uA3rwtYLCcycvZzrUi9hkZ5FdQqVvmEoqez937H2QcUrqnhjfpiUj2wQ1aTh7XWz1C24wniScRmL5oP?cluster=devnet)) |
| Live Devnet Atomic Bind (`drift::update_user_delegate` + `register_policy`) | [`2EkDCmxq…Z2w1fd`](https://explorer.solana.com/tx/2EkDCmxqY5eZfYHQ5nEZsyaULSKGRhoWTGsr9Q6b24bxjWnduvLB8U62GTZkTZahP6Gz7cHVkZ8N3TjrwgZ2w1fd?cluster=devnet) |
| Live Devnet 1-Tx 3-Step Gaussian Taper Ladder (`1 Tx · 4 Ix`) | [`4LK3PQ59…bvLEChU`](https://explorer.solana.com/tx/4LK3PQ59YB4FXmkJxCfXCnrmDSxewxa1EywFjWHq7wPpRnKhqhGWuPjk4vmaUhVD9ji9y9yE8qLsk7HvUbvLEChU?cluster=devnet) (`T10/T11/T12` live PDAs) |
| Live Autonomous WS Keeper: Genuine 2-Market **FOMC × CPI** Copula (`ρ=+0.45`, **46ms reverify · 271ms WS-to-arm · 141k CU**) | [Register T50](https://explorer.solana.com/tx/uS2TJjT1QDhZR4cmS2rAcmHkoTMzii8jMstjo85qABPGYsgc3HkbU8tY9fkcf4iBqY9k8DWYpmAuze5xQLdgkaH?cluster=devnet) · [CPI Swap](https://explorer.solana.com/tx/PjdkfbuQbFWSz8m8YQ3thtYBkwvRgNZGK1bYJDqfTXEDNsF9Qr3Vt2YrJyaW1vDZyvueVvd97P2SX2UmuGocpD4?cluster=devnet) · [Stranger Auto-Arm **PASS**](https://explorer.solana.com/tx/3Z2XNzvdJaEYdsZtidgYgrEv14YfpfLnL5tJ84CjQyLq3iS1dsJVgDJAibQq7Sqs6SNoGdkoeWrLsHzLRm9aHXvy?cluster=devnet) · [Unbudgeted 141k CU Proof](https://explorer.solana.com/tx/2ya7yVN4ozk7GtZTGaHexn9CMP8Ph8cPKB2TyShcHbUrJRqNhAdFoGsSjBipxDPF1xhDR2TxNaQo3xEucpVV2qCf?cluster=devnet) |
| Live Devnet V3 Atomic 2-Leg Ratio-Locked `SpreadPolicy` (`SOL/ETH`, `≤$25` delta drift) | [Standing PDA `3WajuRAq…`](https://explorer.solana.com/address/3WajuRAqb5pY9u8K8ny4Zrw4TJ8ixRng9Wyk5jgMmu9p?cluster=devnet) · [Register Tx](https://explorer.solana.com/tx/47FvTM83Yiz3tUudHkvcLCaYrBCvHEix2HAA1czD4YZJgyWziAe9Pma3irmNX31B91P67jJi4JSpFkqoAEwy9XVw?cluster=devnet) · [1-Click Rent-Reclaiming Revoke](https://explorer.solana.com/tx/3SbK9hmpsy4HqPS2gRJtvQZ5Ak8gM7zXCeUoJLUsJzPoZ939ncuS4Tt3GSmmCPP964T386vR8afJrmEbxuH8Nw1t?cluster=devnet) |
| Live Devnet V2 Permissionless Bounty Refund on Revoke | [Register T40](https://explorer.solana.com/tx/4JFtMghcuTiYczqBjPHXzTtMZ5JSjc9jLxGzLS4BwpAbGicmRMiupfSwoRJ1YNCJyKnGDsgnQ9oeidhmQBSf3fV2?cluster=devnet) · [Bounty Refund on Revoke](https://explorer.solana.com/tx/2zBdBvTobk9DbpuAwJ5FaWo7MG2eQaVMw4GXfJBPSAy8oM8NTw2Z35QvNUrM5ffQEEddDXqJmFkQdQZWXzTzmW5U?cluster=devnet) |
| Live Devnet Deep Pool (>70% YES) Swap + `arm_protection` **PASS** | [swap tx](https://explorer.solana.com/tx/2tKQ1A1NGCkUp2QH2SbAbc8Z3vYVdT4tdvHs5yReTcMPntYfixUXzfn1BbzVd4MnHxQn1gCrgABCUBzFYm3BywwF?cluster=devnet) · [`arm_protection` tx](https://explorer.solana.com/tx/24N6Zo73GtmY2RPjZfLduvFJJSGNr8WfjmUEKmu7R2M3GiG93syUTPCkHbbqPCCn1eezKzdZrDsNPKgL2Sc42VPh?cluster=devnet) |
| Live Devnet 1-Click Atomic Revoke (Delegate Zeroed + Rent Returned) | [`22JieBjA…HXhqJdz`](https://explorer.solana.com/tx/22JieBjAjfuGgs9nfDX9hFKHD6YR8Vidr5jxaqrzghfENceW4hxk5cGBCrhu5VfmdrAEqPwWVcBwmak6iHXhqJdz?cluster=devnet) |
| Standing Live Devnet Policy PDAs (7 Live Accounts) | [`FEFURCZ2…`](https://explorer.solana.com/address/FEFURCZ2JPJWST3UXnFb7YQJDGjbKK1rptmn9VPpwNmt?cluster=devnet) + Ladder [`2qLrcfNF…`](https://explorer.solana.com/address/2qLrcfNFrwsgvRNGfa8P286s8uiPDQwpCp6YLjyvsYKD?cluster=devnet) / [`7TmnMqe9…`](https://explorer.solana.com/address/7TmnMqe9mgjAS52rd8jaUSRGqvTcXzSGhDCsQY8D1hAx?cluster=devnet) / [`DuhaBa3g…`](https://explorer.solana.com/address/DuhaBa3gcm7NicwiS6TJiUJBNREDQefp4HrVmUtjgRoG?cluster=devnet) + V2 Copula [`7B3Qez2p…`](https://explorer.solana.com/address/7B3Qez2pYvwoeczUhb5rQb1RRRntPMGyocxKgUcWajSw?cluster=devnet) / FOMC×CPI [`13BJgdLx…`](https://explorer.solana.com/address/13BJgdLxdFTnfPN1HPme3FQ6NdzVApQGtmXNrXMtXgBa?cluster=devnet) + V3 Spread [`3WajuRAq…`](https://explorer.solana.com/address/3WajuRAqb5pY9u8K8ny4Zrw4TJ8ixRng9Wyk5jgMmu9p?cluster=devnet) |
| Live On-Chain Devnet Inspector + Solana Blink | `GET /api/devnet-state` · `GET/POST /api/actions/protect` (`/actions.json`) |
| Telemetry & Market Feeds | OrbitFlare Mainnet RPC + Pyth Pull Oracle V2 + Solana DEX (Orca Whirlpool) OHLCV + Polymarket Cross-Venue Basis |

### Live Public Devnet On-Chain Attack-Rejection Matrix (11/11 Blocked On-Chain)

Every guard below was tested by broadcasting a real attack transaction with `skipPreflight: true` on public Solana Devnet (`scripts/proof-devnet-attacks.ts`, `scripts/proof-devnet-phase2.ts`, `scripts/proof-devnet-phase3.ts`, `scripts/proof-devnet-phase4.ts`, `scripts/proof-devnet-phase5.ts`, `scripts/proof-devnet-phase6.ts`) and verifying the on-chain Anchor rejection log:

| Attack Vector | On-Chain Error Code | Live Devnet Proof |
| --- | --- | --- |
| **1. Thin-Pool Spoof (2-Pool Same-Odds Test)** — Thin `$600` pool pushed >70% YES vs Deep `$2,500` pool passing at same odds | `InsufficientExecutableDepth` (`6028`) | [`4QwKByBS…FTXgLo`](https://explorer.solana.com/tx/4QwKByBSnvdus12Usb7hS8wkJzrfdgXY3e1gGV4fXbj8o6Rd3eBFKadgEXZUYH3mBbiZ79XFvsqdUVRUafFTXgLo?cluster=devnet) |
| **2. Expired Pool Maturity Guard (M3)** — Attempting to arm off matured Devnet pool | `PmAmmPoolExpired` (`6024`) | [`4PwVY6RC…phdT8gg`](https://explorer.solana.com/tx/4PwVY6RC22nA8kCCoyzMekbhEAeoVSWnLPULPn5tLwQu71TtWV3CF2kb3bX2ZWaZ7cC8K2XMs1LuGgtrXphdT8gg?cluster=devnet) |
| **3. Unauthorized Keeper Hijack** — Random signer attempts `arm_protection` on private policy | `UnauthorizedCaller` (`6010`) | [`VqSCtTG6…NakPGW`](https://explorer.solana.com/tx/VqSCtTG6ZUu2RFgQYHLTFCTxeWCJ9x3wqAUKS5ALMs6xa7cAV6QpKrJbC4rRCw5eTNSLoom6H87VF2eERNakPGW?cluster=devnet) |
| **4. Flash-Loan Premature Execution (H1)** — Calling `execute_protection` before arm slot delay elapses | `ArmDelayNotSatisfied` (`6009`) | [`3MRoovtX…YnNhfrXC`](https://explorer.solana.com/tx/3MRoovtXyBDnYgbfo5wx7AsoUtwpKHmpgyXw6F1xenvs9jPc1YofyJRbGmY5RRDQ4cQ8hXss1ptwek59YnNhfrXC?cluster=devnet) |
| **5. User Wins Revoke Race** — Pre-signed keeper tx broadcast *after* user 1-tx revoke while blockhash still valid | `AccountNotInitialized` (`3012`) | [User Revoke](https://explorer.solana.com/tx/4MMX1yxzyzLopGx2vbGPjjeEVWDKECt8NsC5AjBpu9qXvvt23i26ehmkGQoLcXAzHzFsAXAqjYEfZ8FnPCy82BB6?cluster=devnet) · [Keeper Defeated](https://explorer.solana.com/tx/36duaWjGML8u9hkKeoiwaNYfoDqZjXmMLf66orqAiJvcTaEmaBvroRd631KyuAnL3wNoFEfirjvtcKh79u339UMS?cluster=devnet) |
| **6. Leaf-Drop Dynamic Liquidity-Decay Clock** — Arming before dynamic `L(t) = L₀√((T-t)/(T-t₀))` decays to tranche threshold | `LiquidityDecayClockNotReached` (`6029`) | [`mPAYQhcn…HUyBDs`](https://explorer.solana.com/tx/mPAYQhcnxHetkfYSgutShKqHx3FDGF9pciS7uTqtwbPcJYfkGqJrfs1khJt21gDw2PHTbc1orJfuhHVPEHUyBDs?cluster=devnet) |
| **7. Non-Disableable Depth Gate (Audit M2)** — Attempting `register_policy` with `min_executable_depth_usdg = 0` | `InvalidDepthGate` (`6002`) | [`NapYpY94…9uw4Ne`](https://explorer.solana.com/tx/NapYpY94AFFL1gxoQajN8c6LCKzUt61h5FQrLBnMCVMhcwBve31ECfF6Xw3GAKG9xSUzpzSDMYzx7DzVy9uw4Ne?cluster=devnet) |
| **8. 2-Pool Gaussian Copula Thin-Leg Poisoning** — Pairing Deep `$2,500` pool with Thin `$600` 2nd pool | `InsufficientExecutableDepth` (`6028`) | [`HRdoaS95…HcySEg`](https://explorer.solana.com/tx/HRdoaS952gncUMWK6X1UmCxx8Kzr3CjM6ot1Xi1JjhTBJG7PamZcRCVDDx2uAxYHHK2FJtsKpe2z1wredHcySEg?cluster=devnet) |
| **9. Dual FOMC × CPI Copula Below Threshold** — FOMC >86% YES but CPI at 50% YES (`Φ₂ ≈ 47.7% < 65%`) | `TriggerThresholdNotMet` (`6030`) | [`V6Uxj4GT…SQz3cK`](https://explorer.solana.com/tx/V6Uxj4GT9G8Hn5y1ruQW4mZXFTCxXYbxFDULUndq3fbQPWxY1WXDZByx5FBZs1DdyzbDG9cgHWBYJ2D9pSQz3cK?cluster=devnet) |
| **10. V3 SpreadPolicy Identical Legs Rejected** — Attempting `register_spread_policy` with `leg_a == leg_b` | `InvalidSpreadLegs` (`6036`) | [`3oDp8tAE…FxLoia`](https://explorer.solana.com/tx/3oDp8tAEkriaMSqwv8wpsFspsWeJxcXUVBHByVieL45ar1CzbS62K36SWf4kS8zPhStFq8VwR97qBpjQWbFxLoia?cluster=devnet) |
| **11. V4 Post-CPI Replay Rejected** — Attempting to re-execute consumed single-fire T60 policy after live pm-AMM CPI & bounty payout | `PolicyAlreadyExecuted` (`6007`) | [`5yutmkG5…m7T9T21`](https://explorer.solana.com/tx/5yutmkG5k3duzi56KTGhRexwQmiWdv2a1vyekM3YGzSBXZEow77DgmCMDJxBJWLyRWQNXv5CKFUt8ayB2m7T9T21?cluster=devnet) |

### Measured Solana Devnet Compute Unit (CU) Footprint
Observed directly from confirmed Solana Devnet transaction logs on `EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc`:
- `register_policy`: **18,666 CU**
- `arm_protection` (Single-Pool 128-bit Gaussian $\Phi(z)$ + $\phi(z)$ + dynamic $\sqrt{(T-t)/(T-t_0)}$ + depth gate $V(P)$): **46,509 CU** (~23% of default 200k CU budget)
- `arm_protection` (2-Pool Bivariate Gaussian Copula $\Phi_2(z_1, z_2; \rho)$ via 8-pt Gauss-Legendre + bit-length `fp_sqrt`): **141,385 CU** (fits cleanly inside Solana's default 200k CU limit with ZERO `ComputeBudgetProgram` overhead!)
- `execute_pm_amm_auto_hedge` (V4 2-Pool Copula + Dual CPI `buy_outcome_tokens` + `swap` into `EwanSpark/pmAMM` + SOL bounty transfer): **297,244 CU**
- `revoke_policy`: **4,123 CU**

> **Note on Devnet Perp Fill:** Drift Devnet's `SOL-PERP` Pyth Lazer oracle (`3m6i4RFW…`) is currently stale (last updated `2026-11-08`), so end-to-end delegated IOC reduce-only fills (`+5.0 → +3.0 SOL`) + replay rejection are verified on a pinned `solana-test-validator` running the real Devnet `EwanSpark/pmAMM` binary (`scripts/e2e-real-pmamm.ts`, 9/9 passing) and the unmodified production `policy_guardian.so` + real `drift.so` + real `pm_amm.so` (`scripts/e2e-real-drift-production.ts`, 8/8 passing).

### Spot-Candle Backtest (`pnpm backtest`)
`pnpm backtest` (and the terminal's **Backtest** tab via `/api/backtest`) fetches 350 6-hour candles (`2026-09-10..2026-12-06`) from Coinbase Exchange across `SOL-USD`, `BTC-USD`, and `ETH-USD`, simulating a 5× leveraged long (`$10,000` starting equity per asset). *Caveat: simulated on historical spot candles with hedge priced at model `pm-AMM` depth, not historical PREDICT fills or live Drift funding.*

| Asset | 87.5d Real Spot Move | Unprotected 5× Drift | Traditional `-6%` Stop | **Taper Leaf-Drop + Lockout + pm-AMM** | Thin-Book Spikes Blocked (`6028`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `SOL-USD` | `-39.3%` | `LIQ ($0)` | `$145` (8 stops) | **`$8,197`** (`0 liq`) | `45` |
| `BTC-USD` | `-40.3%` | `LIQ ($0)` | `$144` (7 stops) | **`$7,257`** (`0 liq`) | `35` |
| `ETH-USD` | `-41.7%` | `LIQ ($0)` | `$144` (8 stops) | **`$7,640`** (`0 liq`) | `54` |
| **3-Asset Total (`$30k` start)** | **`-40.4%` avg** | **`$0` (3/3 LIQ)** | **`$433` (23 stops)** | **`$23,093` (77% preserved · 53× vs Stop)** | **`134`** |

### Zero-Wallet Live Devnet sBPFv3 Validator Console (`/api/devnet-simulate`)
Any judge can open the **`Live BPF`** tab (hotkey `V`) — with **zero wallet or Devnet SOL** — and execute **8 real Borsh-serialized `policy_guardian` V4 instructions** directly against public Solana Devnet via `simulateTransaction` (including **live V4 Dual-Protocol CPI `PolicyGuardian → EwanSpark/pmAMM::BuyOutcomeTokens + Swap + 0.005 SOL Bounty`** on standing PDA `T61` at `~268k CU`, unbudgeted 2-Pool Copula at `142k CU`, and live Rust `AnchorError` rejections `6028`, `6002`, `6036`, `6007`).

### On-Chain Security & Fixed-Point Math Property Proofs (14/14 Tests · 35,500+ States · [SECURITY.md](SECURITY.md))
`cargo test -p policy-guardian --lib -- --nocapture` verifies all integer-only `1e12` math, cryptographic CPI discriminators, and guardrails:
- **Univariate $\Phi(z)$ & $V(P) = L_{\text{eff}}\phi(z)$ (10,000 states, $z \in [-6, 6]$):** `max |ΔΦ| = 4.663e-6`, `max |Δφ| = 8.790e-6`, `max_bps_err = 1 bps`, `max_rel_depth_err = 0.0484%`
- **Bivariate Gaussian Copula $\Phi_2(z_1, z_2; \rho)$ (10,000 accuracy + 5,000 Fréchet–Hoeffding/commutativity/monotonicity states):** `max |ΔΦ₂| = 5.923e-6`, `max_bps_err = 1 bps`
- **Bit-Length `fp_sqrt` Monotonicity & Precision (5,000 states across $10^{-8}..10^{12}$):** strictly monotonic, `max_rel_err = 2.333e-5`
- **V3 `SpreadPolicy` Delta-Drift Invariant (5,000 randomized paired leg tuples):** exact symmetry `Δ(A,B) == Δ(B,A)`, overflow-checked `u128 -> u64`, fails closed on `SpreadDeltaBreached (6035)`
- **Cryptographic Cross-Program Sighash Verification + Rent-Safe Bounty Settlement + Leaf-Drop Decay Monotonicity (500 timestamps)**

### Composable TypeScript SDK (`sdk/`, `@taper/sdk`)
Any Drift bot, vault, or autonomous trading agent can bind a non-custodial Gaussian event-aware sleeve in 10 lines:
```ts
import { PublicKey } from "@solana/web3.js";
import { buildAtomicProtectBundleTx, evaluateGaussianCopula, discoverSleeves } from "@taper/sdk";

const { jointProbBps } = evaluateGaussianCopula(0.86, 0.85, 0.45); // 2-Pool FOMC x CPI Copula
const tx = buildAtomicProtectBundleTx(ownerPubkey, 0, [{
  owner: ownerPubkey,
  pmAmmPool: new PublicKey("4MZbPVZCg4Lqw9MdaVrKudNmDGj5UYBcVgz5mTxir6ut"),
  secondaryPmAmmPool: new PublicKey("C5PpXkWyP8bpRXdfCZcVfPa99Mm14EtkBMymUyvniwG4"),
  copulaCorrBps: 4500, secondaryMinDepthRaw: 150_000_000n,
  perpMarketIndex: 0, trancheId: 1, triggerDirection: "AboveOrEqual", triggerProbBps: 6500,
  minPoolCollateralRaw: 500_000_000n, minExecutableDepthRaw: 150_000_000n,
  maxReduceBase: 2_000_000_000n, crankBountyLamports: 5_000_000n, // Permissionless 0.005 SOL bounty
}]);
```

## Repository Layout

- [programs/policy-guardian](programs/policy-guardian): Audit-hardened V4 Anchor program (`register_policy`, `arm_protection`, `execute_protection`, `revoke_policy`, `register_spread_policy`, `execute_spread_protection`, `revoke_spread_policy`, `execute_pm_amm_auto_hedge`, `reclaim_delegate_tokens`) + 128-bit Gaussian $\Phi/\phi/\Phi_2$ evaluator and Drift v2 + `EwanSpark/pmAMM` CPI encoders.
- [sdk](sdk): Composable `@taper/sdk` TypeScript package (PDAs, Borsh V1–V4 instruction/bundle builders, Gaussian `pm-AMM` & Copula math, live permissionless sleeve discovery, 8/8 Vitest tests).
- [programs/mock-venue](programs/mock-venue) & [tests/policy-guardian.ts](tests/policy-guardian.ts): Drift v2 zero-copy ABI test harness covering valid multi-tranche cuts, thin-depth rejection, oracle slippage bypass rejection, two-phase arming delay, dust-fill/flip/zero-fill rejection, replay rejection, and 1-tx revoke.
- [scripts/e2e-real-drift-production.ts](scripts/e2e-real-drift-production.ts): Zero-mock production-binary integration proof running unmodified `policy_guardian.so` alongside real `drift.so` and real `pm_amm.so` (real `drift::initialize_user`, atomic `drift::update_user_delegate` + `register_policy`, real Gaussian `pm_amm::swap`, production `arm_protection`, and atomic 1-tx revoke zeroing Drift's delegate and closing the Policy PDA).
- [scripts/e2e-real-pmamm.ts](scripts/e2e-real-pmamm.ts): End-to-end fill proof executing real `EwanSpark/pmAMM` `.so` instructions (`initialize_registry`, `create_market`, `initialize_pool`, `buy_outcome_tokens`, `swap`) alongside `policy_guardian` reduce-only exposure reduction (`+5.0 -> +3.0 SOL`) and replay rejection.
- [scripts/benchmark-orbitflare.mjs](scripts/benchmark-orbitflare.mjs): Live latency benchmark measuring OrbitFlare Mainnet HTTP RPC (`p50 = 46.1 ms`, `p95 = 49.3 ms`), OrbitFlare WS `slotSubscribe` (`p50 = 200.8 ms`, `p95 = 256.0 ms`), local Gaussian $\Phi/\phi$ evaluation (`0.21 µs/eval`), and live Devnet `EwanSpark/pmAMM` pool decoding.
- [scripts/proof-live-devnet.ts](scripts/proof-live-devnet.ts): Live public Solana Devnet 7-step proof creating an unexpired dynamic Gaussian FOMC pool on `EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV`, atomically binding Drift v2 delegate + `policy_guardian::register_policy`, executing real `pm_amm` swaps past 70%, arming on-chain via `arm_protection`, and executing 1-click atomic revoke.
- [keeper](keeper): Sub-second TypeScript keeper using OrbitFlare WebSockets with mandatory reconnect resync, stale-feed/thin-depth rejection, pre-submit HTTP re-fetch, two-phase arming, and concurrency idempotency.
- [app](app): Next.js dark-mode institutional **Taper** trading terminal with Solana Wallet Adapter, live Solana DEX (Orca) OHLCV + Pyth Pull Oracle V2 telemetry, Drift Liquidation-Price Shield (`Safe` auto-cut), Gaussian `pm-AMM` vs CPMM + Leaf-Drop simulator, 4-stage Anchor pipeline visualizer, atomic Drift/Policy/pm-AMM tx builders ([app/src/lib/policyGuardianTx.ts](app/src/lib/policyGuardianTx.ts)), and live Devnet Explorer proof links.

## Verification & Local Development

### 1. Environment Configuration
Copy `.env.example` to `.env.local` and configure RPC / OrbitFlare credentials (`.env.local` is gitignored):
```bash
cp .env.example .env.local
```

### 2. Anchor Program & Tests (WSL / Linux)
```bash
# Rust fixed-point Gaussian + Bivariate Copula + V3 Spread + Drift layout tests (11/11 passing, 30,500+ states)
cargo test -p policy-guardian --lib -- --nocapture

# Production SBF build (hardcoded Drift v2 + PREDICT pm-AMM program IDs)
cargo-build-sbf --arch v3 --manifest-path programs/policy-guardian/Cargo.toml --sbf-out-dir target/deploy

# Full Anchor integration test suite (9/9 passing: includes permissionless bounty payout, 2-pool Copula, and V3 Spread Exit)
anchor build -p policy_guardian --no-idl -- --features custom-program-ids
anchor test --skip-build
```

### 3. Real `EwanSpark/pmAMM` Binary End-to-End Proof
Dump the live Devnet `pm_amm.so` into `.fixtures/pm_amm.so` and run `scripts/e2e-real-pmamm.ts` against `solana-test-validator` loaded with `--bpf-program EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV .fixtures/pm_amm.so`. Verified passing 9/9 steps (`initialize_pool` at 50.0% YES -> fail-closed `TriggerThresholdNotMet` -> real Gaussian `swap` to 91.11% YES -> `arm_protection` -> delay -> `execute_protection` reducing `+5.0 SOL -> +3.0 SOL` -> replay rejected).

### 4. Keeper & SDK Tests
```bash
cd keeper && pnpm install && pnpm typecheck && pnpm test   # 12/12 Vitest safety invariant tests
cd ../sdk && pnpm install && pnpm typecheck && pnpm test   # 8/8 Vitest SDK tests
```

### 5. Frontend Terminal
```bash
cd app
pnpm install
pnpm typecheck && pnpm build
pnpm start
```
