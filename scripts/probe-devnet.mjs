import { Connection, PublicKey } from "@solana/web3.js";
import crypto from "crypto";

const RPC_URL = process.env.ORBITFLARE_RPC_URL || process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");
const PM_AMM_PROGRAM_ID = new PublicKey("EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV");

function deriveDriftPerpMarketPda(marketIndex) {
  const buf = Buffer.alloc(2);
  buf.writeUInt16LE(marketIndex);
  return PublicKey.findProgramAddressSync([Buffer.from("perp_market"), buf], DRIFT_PROGRAM_ID)[0];
}

function deriveDriftSpotMarketPda(marketIndex) {
  const buf = Buffer.alloc(2);
  buf.writeUInt16LE(marketIndex);
  return PublicKey.findProgramAddressSync([Buffer.from("spot_market"), buf], DRIFT_PROGRAM_ID)[0];
}

function deriveDriftStatePda() {
  return PublicKey.findProgramAddressSync([Buffer.from("drift_state")], DRIFT_PROGRAM_ID)[0];
}

function readU128LE(buf, offset) {
  return buf.readBigUInt64LE(offset) + (buf.readBigUInt64LE(offset + 8) << 64n);
}

async function main() {
  const conn = new Connection(RPC_URL, "confirmed");
  const slot = await conn.getSlot();
  console.log("Connected to:", RPC_URL, "| slot:", slot);

  // 1. Drift Devnet State, USDC SpotMarket (0), SOL-PERP (0), BTC-PERP (1), ETH-PERP (2)
  const driftStatePda = deriveDriftStatePda();
  const usdcSpotPda = deriveDriftSpotMarketPda(0);
  const solPerpPda = deriveDriftPerpMarketPda(0);
  const btcPerpPda = deriveDriftPerpMarketPda(1);
  const ethPerpPda = deriveDriftPerpMarketPda(2);

  console.log("\n=== Drift v2 Devnet PDAs ===");
  console.log("Drift Program :", DRIFT_PROGRAM_ID.toBase58());
  console.log("Drift State   :", driftStatePda.toBase58());
  console.log("USDC Spot (0) :", usdcSpotPda.toBase58());
  console.log("SOL-PERP  (0) :", solPerpPda.toBase58());
  console.log("BTC-PERP  (1) :", btcPerpPda.toBase58());
  console.log("ETH-PERP  (2) :", ethPerpPda.toBase58());

  const [stateInfo, solInfo] = await conn.getMultipleAccountsInfo([driftStatePda, solPerpPda]);
  console.log("Drift State exists:", !!stateInfo, "len:", stateInfo?.data.length);

  if (solInfo) {
    const d = solInfo.data;
    // PerpMarket layout:
    // 0..8: disc
    // 8..40: pubkey (32)
    // 40..72: amm.oracle (32)
    // 72..120: amm.historical_oracle_data (6 * i64 = 48 bytes):
    //   +0 (72): last_oracle_price (i64, 1e6)
    //   +8 (80): last_oracle_conf (u64)
    //   +16 (88): last_oracle_delay (i64)
    //   +24 (96): last_oracle_price_twap (i64)
    //   +32 (104): last_oracle_price_twap_5min (i64)
    //   +40 (112): last_oracle_price_twap_ts (i64)
    // 120..136: base_asset_amount_per_lp (i128)
    // 136..152: quote_asset_amount_per_lp (i128)
    // 152..176: fee_pool (PoolBalance = 24 bytes: scaled_balance u128 + market_index u16 + pad 6)
    // 176..192: base_asset_reserve (u128, 1e9)
    // 192..208: quote_asset_reserve (u128, 1e9)
    // 208..224: concentration_coef (u128)
    // 224..240: min_base_asset_reserve (u128)
    // 240..256: max_base_asset_reserve (u128)
    // 256..272: sqrt_k (u128)
    // 272..288: peg_multiplier (u128, 1e6)
    const oraclePk = new PublicKey(d.subarray(40, 72));
    const lastOraclePrice = Number(d.readBigInt64LE(72)) / 1e6;
    const lastOracleTwapTs = Number(d.readBigInt64LE(112));
    const baseReserve = Number(readU128LE(d, 176)) / 1e9;
    const quoteReserve = Number(readU128LE(d, 192)) / 1e9;
    const sqrtK = Number(readU128LE(d, 256)) / 1e9;
    const pegMultiplier = Number(readU128LE(d, 272)) / 1e6;

    console.log("\n=== Drift Devnet SOL-PERP Live On-Chain State ===");
    console.log({
      len: d.length,
      oracle: oraclePk.toBase58(),
      lastOraclePriceUsd: lastOraclePrice,
      lastOracleTwapTsIso: new Date(lastOracleTwapTs * 1000).toISOString(),
      ammBaseReserveSol: Math.round(baseReserve),
      ammQuoteReserve: Math.round(quoteReserve),
      ammSqrtK: Math.round(sqrtK),
      ammPegMultiplier: pegMultiplier,
      approxAmmDepthUsd: Math.round(sqrtK * lastOraclePrice),
    });

    // Check PythLazer oracle freshness
    const oracleInfo = await conn.getAccountInfo(oraclePk);
    if (oracleInfo && oracleInfo.data.length >= 24) {
      // PythLazerOracle: disc(8) + price(i64) + publish_time(u64) + posted_slot(u64) + exponent(i32) + ...
      const priceRaw = oracleInfo.data.readBigInt64LE(8);
      const publishTime = Number(oracleInfo.data.readBigUInt64LE(16));
      const postedSlot = Number(oracleInfo.data.readBigUInt64LE(24));
      console.log("SOL-PERP Devnet PythLazer Oracle:", {
        priceRaw: priceRaw.toString(),
        postedSlot,
        slotLag: slot - postedSlot,
        publishTimeRaw: publishTime,
      });
    }
  }

  // 2. PREDICT pm-AMM Devnet summary
  const registryPda = PublicKey.findProgramAddressSync([Buffer.from("registry")], PM_AMM_PROGRAM_ID)[0];
  const regInfo = await conn.getAccountInfo(registryPda);
  console.log("\n=== PREDICT Spark pm-AMM Devnet ===");
  console.log("Program ID  :", PM_AMM_PROGRAM_ID.toBase58());
  console.log("Registry PDA:", registryPda.toBase58(), "| exists:", !!regInfo);
  if (regInfo && regInfo.data.length >= 48) {
    const marketCount = regInfo.data.readBigUInt64LE(40);
    console.log("Registry market_count:", marketCount.toString());
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
