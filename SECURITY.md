# Security Architecture & Threat Model — Taper (`policy_guardian` V4)

Program ID (Solana Devnet sBPFv3): `EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc`  
On-Chain Anchor IDL: `HYtcnP8DkGj57n9tqHhkQwM9hYWspam51BKNDfr3wEAV`

## Core Invariants
1. **Non-Custodial Delegation Only:** Taper never takes custody of user perp collateral. The trader appoints the per-subaccount Delegate PDA (`["delegate", owner, sub_account_id]`) on Drift Protocol v2 (`dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH`). The trader retains unilateral 1-transaction revoke authority (`drift::update_user_delegate(Pubkey::default())` + `revoke_policy`) at all times, returning both PDA rent and any escrowed SOL crank bounty.
2. **Fail-Closed Gaussian Depth & Maturity Gates:** Every execution re-parses raw `EwanSpark/pmAMM` (`EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV`) pool bytes and SPL Token reserve accounts on-chain in 128-bit integer fixed-point (`1e12`). Registration rejects `min_executable_depth_usdg == 0` (`InvalidDepthGate 6002`).
3. **Post-CPI State Assertions:**
   - **Drift Perp Cuts (`execute_protection` / `execute_spread_protection`):** Strictly enforces `reduce_only = true`, `immediate_or_cancel = true`, oracle-anchored slippage bounds read directly from Drift `PerpMarket.amm.historical_oracle_data.last_oracle_price`, `|post_base| < |pre_base|`, zero sign flip, minimum fill ratio (`min_fill_bps`), and ratio-locked spread delta drift (`SpreadDeltaBreached 6035`).
   - **V4 Auto-Hedge (`execute_pm_amm_auto_hedge`):** Reads exact post-fee minted NO tokens after CPI #1 (`buy_outcome_tokens`), executes CPI #2 (`swap` NO → YES), and asserts `acquired_yes >= min_total_yes_out`. Owner can withdraw acquired YES tokens anytime via `reclaim_delegate_tokens`.
4. **Atomic Single-Fire Consumption & Rent-Safe Bounty Payout:** `active = false; executed = true` is persisted atomically before bounty lamport transfer. Bounty settlement checks `available = pda_lamports.saturating_sub(rent_min) >= bounty` so the Policy PDA can never drop below rent-exemption.

## Verified On-Chain Attack-Rejection Matrix (11/11 Live Solana Devnet Proofs)

Every threat below was actively attacked with `skipPreflight: true` on public Solana Devnet and is independently re-verified by `pnpm verify`:

| # | Threat / Attack Vector | Rust Guard Location | On-Chain Error | Devnet Proof Tx |
|---|---|---|---|---|
| 1 | Thin-pool spoof pushed >70% YES ($600 vs $2,500 pool) | `arm_protection.rs` (`V(P) < min_depth`) | `InsufficientExecutableDepth` (`6028`) | `4QwKByBS…FTXgLo` |
| 2 | Triggering off an expired / matured `pm-AMM` pool | `pm_amm.rs` (`now >= maturity_time`) | `PmAmmPoolExpired` (`6024`) | `4PwVY6RC…phdT8gg` |
| 3 | Unauthorized keeper hijacking a private policy | `arm_protection.rs` (`keeper != Pubkey::default()`) | `UnauthorizedCaller` (`6010`) | `VqSCtTG6…NakPGW` |
| 4 | Same-slot flash-loan execution bypassing arm delay | `execute_protection.rs` (`slot < armed_slot + min_arm_slots`) | `ArmDelayNotSatisfied` (`6009`) | `3MRoovtX…YnNhfrXC` |
| 5 | Pre-signed keeper tx racing against user 1-tx revoke | `revoke_policy.rs` (`close = owner`) | `AccountNotInitialized` (`3012`) | `36duaWjG…79u339UMS` |
| 6 | Arming before Leaf-Drop dynamic decay clock reaches threshold | `arm_protection.rs` (`liq_ratio_bps > max_liq_ratio_bps`) | `LiquidityDecayClockNotReached` (`6029`) | `mPAYQhcn…HUyBDs` |
| 7 | Attempting to disable Gaussian depth gate (`min_depth = 0`) | `register_policy.rs` (`min_executable_depth_usdg > 0`) | `InvalidDepthGate` (`6002`) | `NapYpY94…9uw4Ne` |
| 8 | 2-Pool Copula thin-leg poisoning (deep leg 1 + thin leg 2) | `arm_protection.rs` (independent leg-2 `V_2(P_2)`) | `InsufficientExecutableDepth` (`6028`) | `HRdoaS95…HcySEg` |
| 9 | Dual FOMC × CPI Copula firing when only 1 leg is elevated | `pm_amm.rs` (`bivariate_normal_cdf`) | `TriggerThresholdNotMet` (`6030`) | `V6Uxj4GT…SQz3cK` |
| 10 | V3 SpreadPolicy malformed with identical legs (`leg_a == leg_b`) | `spread_policy.rs` (`leg_a != leg_b`) | `InvalidSpreadLegs` (`6036`) | `3oDp8tAE…FxLoia` |
| 11 | Replaying a consumed V4 CPI policy after bounty payout | `pm_amm_hedge.rs` / `arm_protection.rs` (`!policy.executed`) | `PolicyAlreadyExecuted` (`6007`) | `5yutmkG5…m7T9T21` |

## Automated Property & Fuzz Coverage (`cargo test -p policy-guardian --lib`)
- **14/14 Rust tests** spanning **35,500+ randomized states**:
  - 10,000 univariate Gaussian $\Phi(z)$ & $V(P)$ accuracy states (`max |ΔΦ| = 4.663e-6`, `≤ 1 bps`)
  - 10,000 bivariate Gaussian Copula $\Phi_2(z_1, z_2; \rho)$ accuracy states (`max |ΔΦ₂| = 5.923e-6`, `≤ 1 bps`)
  - 5,000 bivariate Copula Fréchet–Hoeffding bounds, commutativity, and $\rho$-monotonicity states
  - 5,000 bit-length `fp_sqrt` monotonicity & precision states
  - 5,000 V3 `SpreadPolicy` delta-drift symmetry & overflow states
  - 500 Leaf-Drop dynamic decay timestamps + adversarial Drift oracle slippage & cryptographic CPI discriminator verification
