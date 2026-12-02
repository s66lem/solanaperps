# Taper — Event-Aware Perp Sleeve

Non-custodial Solana perpetual-futures risk sleeve bridging **Drift Protocol v2**, **PREDICT Spark `pm-AMM`** (`EwanSpark/pmAMM`), and **OrbitFlare WebSockets**. Taper narrows leveraged perp exposure smoothly along live Gaussian prediction-market depth before binary event cascades hit.

## Core Mechanism

Traders attach a PREDICT Gaussian `pm-AMM` event market directly to a Drift perpetual subaccount position:

1. **Non-Custodial Delegate Authority (`programs/policy-guardian`):** Funds never leave Drift. The trader appoints our per-subaccount **Delegate PDA** (`["delegate", owner, sub_account_id]`) as delegate on their Drift subaccount and registers one or more bounded single-fire **Policy PDAs** (`["policy", owner, sub_account_id, perp_market_index, tranche_id]`).
2. **Cut to Phi — On-Chain Gaussian Depth Gate:** `policy-guardian` reads raw `EwanSpark/pmAMM` `Pool` bytes and SPL Token YES/NO reserve balances on-chain, computes exact implied probability $P = \Phi((y-x)/L_{\text{eff}})$ and Gaussian quote depth $V(P) = L_{\text{eff}}\,\phi(z)$, and fails closed (`InsufficientExecutableDepth` / `InsufficientPoolCollateral`) on thin sweeps.
3. **Leaf Drop — Staged Liquidity-Decay Tranches:** Supports multi-tranche policies keyed to dynamic `pm-AMM` liquidity decay ($L_{\text{eff}}/L_0 \le \rho_k$) so positions shed exposure smoothly ahead of resolution rather than dumping into a cascade.
4. **Audit-Hardened On-Chain Guardrails:**
   - **Oracle-Anchored Slippage Cap:** Reads Drift `PerpMarket.amm.historical_oracle_data.last_oracle_price` directly on-chain (no keeper-supplied oracle spoofing).
   - **Two-Phase Anti-Manipulation Arming:** `arm_protection` stamps `armed_slot`; `execute_protection` enforces `clock.slot >= armed_slot + min_arm_slots` to block single-tx flash-loan reserve manipulation.
   - **Strict Post-CPI Exposure Assertion:** Enforces `reduce_only = true`, `immediate_or_cancel = true`, `|post_base| < |pre_base|`, zero direction flip, minimum fill ratio (`min_fill_bps`), atomic single-fire consumption, and 1-tx user revoke with rent return.

## Program IDs & Verified Endpoints

| Component | Address / Network |
|---|---|
| `policy_guardian` (Anchor) | `EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc` |
| PREDICT Spark `pm-AMM` | `EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV` (Devnet live) |
| Drift Protocol v2 | `dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH` (Devnet + Mainnet) |
| Telemetry Feed | OrbitFlare Mainnet HTTP RPC (~41–48 ms RTT) + WebSocket `slotSubscribe` |

## Repository Layout

- [programs/policy-guardian](programs/policy-guardian): Audit-hardened Anchor program (`register_policy`, `arm_protection`, `execute_protection`, `revoke_policy`) + fixed-point Gaussian $\Phi/\phi$ evaluator and Drift v2 CPI encoder.
- [programs/mock-venue](programs/mock-venue) & [tests/policy-guardian.ts](tests/policy-guardian.ts): Drift v2 zero-copy ABI test harness covering valid multi-tranche cuts, thin-depth rejection, oracle slippage bypass rejection, two-phase arming delay, dust-fill/flip/zero-fill rejection, replay rejection, and 1-tx revoke.
- [scripts/e2e-real-drift-production.ts](scripts/e2e-real-drift-production.ts): Zero-mock production-binary integration proof running unmodified `policy_guardian.so` alongside real `drift.so` and real `pm_amm.so` (real `drift::initialize_user`, atomic `drift::update_user_delegate` + `register_policy`, real Gaussian `pm_amm::swap`, production `arm_protection`, and atomic 1-tx revoke zeroing Drift's delegate and closing the Policy PDA).
- [scripts/e2e-real-pmamm.ts](scripts/e2e-real-pmamm.ts): End-to-end fill proof executing real `EwanSpark/pmAMM` `.so` instructions (`initialize_registry`, `create_market`, `initialize_pool`, `buy_outcome_tokens`, `swap`) alongside `policy_guardian` reduce-only exposure reduction (`+5.0 -> +3.0 SOL`) and replay rejection.
- [scripts/benchmark-orbitflare.mjs](scripts/benchmark-orbitflare.mjs): Live latency benchmark measuring OrbitFlare Mainnet HTTP RPC (`p50 = 46.1 ms`, `p95 = 49.3 ms`), OrbitFlare WS `slotSubscribe` (`p50 = 200.8 ms`, `p95 = 256.0 ms`), local Gaussian $\Phi/\phi$ evaluation (`0.21 µs/eval`), and live Devnet `EwanSpark/pmAMM` pool decoding.
- [keeper](keeper): Sub-second TypeScript keeper using OrbitFlare WebSockets with mandatory reconnect resync, stale-feed/thin-depth rejection, pre-submit HTTP re-fetch, two-phase arming, and concurrency idempotency.
- [app](app): Next.js *Standing Orders* terminal with Solana Wallet Adapter, atomic Drift delegate + Policy PDA + PREDICT `pm-AMM` compound hedge transaction builders ([app/src/lib/policyGuardianTx.ts](app/src/lib/policyGuardianTx.ts)), live `/api/telemetry` feed + Devnet `pm-AMM` pool picker, inline Gaussian depth curve, event shock mode, and cascade replay.

## Verification & Local Development

### 1. Environment Configuration
Copy `.env.example` to `.env.local` and configure RPC / OrbitFlare credentials (`.env.local` is gitignored):
```bash
cp .env.example .env.local
```

### 2. Anchor Program & Tests (WSL / Linux)
```bash
# Rust fixed-point Gaussian + Drift layout unit tests (5/5 passing)
cargo test -p policy-guardian

# Production SBF build (hardcoded Drift v2 + PREDICT pm-AMM program IDs)
anchor build -p policy_guardian

# Full Anchor integration test suite (6/6 passing)
anchor build -p policy_guardian --no-idl -- --features custom-program-ids
anchor test --skip-build
```

### 3. Real `EwanSpark/pmAMM` Binary End-to-End Proof
Dump the live Devnet `pm_amm.so` into `.fixtures/pm_amm.so` and run `scripts/e2e-real-pmamm.ts` against `solana-test-validator` loaded with `--bpf-program EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV .fixtures/pm_amm.so`. Verified passing 9/9 steps (`initialize_pool` at 50.0% YES -> fail-closed `TriggerThresholdNotMet` -> real Gaussian `swap` to 91.11% YES -> `arm_protection` -> delay -> `execute_protection` reducing `+5.0 SOL -> +3.0 SOL` -> replay rejected).

### 4. Keeper Tests & Live Smoke Check
```bash
cd keeper
pnpm install
pnpm typecheck && pnpm test   # 8/8 Vitest safety invariant tests
pnpm smoke                    # Live OrbitFlare WS slots + Drift Mainnet + Devnet pm-AMM decode
```

### 5. Frontend Terminal
```bash
cd app
pnpm install
pnpm typecheck && pnpm build
pnpm start
```
