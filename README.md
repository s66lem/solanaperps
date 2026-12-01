# SolanaPerps — Event-Aware Perp Sleeve

Non-custodial Solana perpetual-futures risk sleeve bridging **Drift Perps**, **PREDICT `pm-AMM`**, and **OrbitFlare WebSockets**. Built for the Solana Foundation *Perps and Prediction Markets* hackathon (Dec 1–8, 2026).

## Problem

Solana perp traders routinely hold leveraged positions through binary macro and crypto events (FOMC, CPI, ETF decisions, price-threshold expiries) with no native way to attach event insurance or trigger automated deleveraging off live prediction-market odds without giving up custody or getting wicked out by thin books.

## Architecture

1. **On-Chain Policy Guardian (`programs/`) — Anchor / Rust**
   - User registers a bounded protection policy and appoints the program's **Policy PDA** as delegate on a dedicated Drift subaccount.
   - Delegate authority can only submit reduce-only protection orders and can never withdraw collateral.
   - On trigger, the Anchor program verifies the bound user/subaccount/market, enforces max size and slippage bounds, CPI-executes a Drift reduce-only `place_and_take` order, asserts net exposure strictly decreased, and consumes the policy atomically (preventing double-triggers).
   - Single-transaction user **Revoke** removes delegation at any time.

2. **PREDICT `pm-AMM` Event Integration**
   - Integrates `EwanSpark/pmAMM` (Paradigm's Gaussian $\Phi/\phi$ prediction market AMM on Solana).
   - Computes executable quote depth (preventing manipulation from thin sweeps) and sizes the binary YES/NO hedge leg against the trader's perp notional, reporting hedge cost and residual gap in one view.

3. **Sub-Second Keeper (`keeper/`) — TypeScript + OrbitFlare WebSockets**
   - Streams PREDICT pm-AMM pool state, Pyth prices, and Drift account health over OrbitFlare WebSockets with automatic reconnect and pre-submit state re-verification.
   - Logs end-to-end trigger-to-confirmation latency (ms) and transaction signatures.

4. **Trading & Risk Terminal (`app/`) — Next.js + Solana Wallet Adapter**
   - *"Attach PREDICT market to my perp"* workflow: view live Drift position, price event hedge cost + residual gap, buy pm-AMM insurance leg, arm PDA policy, and revoke in one click.
   - Live odds/health charts, confirmed tx signature timeline, and historical cascade replay.

## Targets & Timeline

- **Deadline:** Tuesday, Dec 8, 2026 @ 4:00 PM ET (judged by Dec 15).
- **Main Track ($50k, Top 6):** Working end-to-end demo solving a real trader problem with clear Solana-native execution.
- **Sponsor Bounty (+$1k):** PREDICT Spark `pm-AMM` integration.
- **Infra Perk:** OrbitFlare Developer RPC + WebSocket.
