# AGENTS.md — solanaperps

## Goal & Deadline
- Build and ship **SolanaPerps (Event-Aware Perp Sleeve)** for the Solana Foundation *Perps and Prediction Markets* hackathon (**closes Tue Dec 8, 2026 @ 4:00 PM ET**).
- Target both the **$50k Main Track (Top 6)** and the **$1k PREDICT Spark `pm-AMM` bounty**.

## Core Security & Engineering Invariants
1. **Non-custodial by construction:** Never hold user funds in a custom vault. Use Drift subaccount **delegate authority** pointing to our **Anchor Policy PDA**, restricted strictly to reduce-only exposure reduction with explicit size/slippage caps, post-CPI exposure-decrease assertion, atomic single-fire policy consumption, and 1-click user revoke.
2. **Depth-gated prediction triggers:** Never trigger a perp cut off raw mid-price on a thin pool. Require executable `pm-AMM` quote depth above a configured threshold plus pre-submit state re-fetch.
3. **Secret hygiene:** Never commit `.env*`, OrbitFlare RPC API keys, wallet keypairs (`*.keypair.json`, `keys/`), or private seeds. Use `.env.example` for documented placeholders and store live keys locally in `.env.local` (gitignored).
4. **Devnet proof first:** By Day 2, prove an end-to-end delegated Drift reduce-only CPI + verified fill on Devnet (or pinned `solana-test-validator` running real Drift + `EwanSpark/pmAMM` programs if Devnet liquidity blocks fills, with mainnet read-only feeds clearly labeled).
5. **Cut order if schedule slips:** Historical cascade replay -> pm-AMM auto-hedge leg -> Mainnet micro-run. **Never** cut the live Devnet/local-validator PDA-enforced trigger, fill verification, replay-rejection test, or clean UI + demo video.

## Local Toolchain Notes
- **Windows host:** `rustc`, `cargo`, `node`, `pnpm`, `bun`, `git`, `gh` are installed.
- **WSL (`bench` distro):** Preferred environment for installing `solana` CLI (`agave`), `anchor` (`avm`), and running `solana-test-validator` / `anchor test`.
- **Reference repos:**
  - PREDICT Spark `pm-AMM`: `https://github.com/EwanSpark/pmAMM`
  - Drift Protocol v2 SDK / program: `@drift-labs/sdk` / `drift-labs/protocol-v2`
- **No GPU usage:** Keep 100% CPU/network so there is zero contention with `wild-features` and `telcoretrieve`.

## Verification Rules
- Anchor program changes require passing `anchor test` covering: valid trigger + verified exposure drop, double-trigger rejection, non-reduce-only / over-cap rejection, and user revoke.
- Keeper changes require automated unit/integration tests covering stale feed rejection, thin-depth rejection, reconnect state refresh, and idempotency.
- Frontend changes require clean `tsc --noEmit` and production build (`pnpm build`).
