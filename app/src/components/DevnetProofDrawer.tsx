"use client";

import React from "react";

interface DevnetProofDrawerProps {
  delegatePda: string;
  policyPda: string;
  verifyCountLabel?: string;
}

const ATTACK_PROOFS = [
  { label: "Thin Spoof (6028) ↗", tx: "4QwKByBSnvdus12Usb7hS8wkJzrfdgXY3e1gGV4fXbj8o6Rd3eBFKadgEXZUYH3mBbiZ79XFvsqdUVRUafFTXgLo" },
  { label: "Expired Pool (6024) ↗", tx: "4PwVY6RC22nA8kCCoyzMekbhEAeoVSWnLPULPn5tLwQu71TtWV3CF2kb3bX2ZWaZ7cC8K2XMs1LuGgtrXphdT8gg" },
  { label: "Hijack Keeper (6010) ↗", tx: "VqSCtTG6ZUu2RFgQYHLTFCTxeWCJ9x3wqAUKS5ALMs6xa7cAV6QpKrJbC4rRCw5eTNSLoom6H87VF2eERNakPGW" },
  { label: "Flash-Loan Arm (6009) ↗", tx: "3MRoovtXyBDnYgbfo5wx7AsoUtwpKHmpgyXw6F1xenvs9jPc1YofyJRbGmY5RRDQ4cQ8hXss1ptwek59YnNhfrXC" },
  { label: "Revoke Race Won (3012) ↗", tx: "36duaWjGML8u9hkKeoiwaNYfoDqZjXmMLf66orqAiJvcTaEmaBvroRd631KyuAnL3wNoFEfirjvtcKh79u339UMS" },
  { label: "Leaf-Drop Decay (6029) ↗", tx: "mPAYQhcnxHetkfYSgutShKqHx3FDGF9pciS7uTqtwbPcJYfkGqJrfs1khJt21gDw2PHTbc1orJfuhHVPEHUyBDs" },
  { label: "Zero-Depth Gate (6002) ↗", tx: "NapYpY94AFFL1gxoQajN8c6LCKzUt61h5FQrLBnMCVMhcwBve31ECfF6Xw3GAKG9xSUzpzSDMYzx7DzVy9uw4Ne" },
  { label: "Copula Thin Leg (6028) ↗", tx: "HRdoaS952gncUMWK6X1UmCxx8Kzr3CjM6ot1Xi1JjhTBJG7PamZcRCVDDx2uAxYHHK2FJtsKpe2z1wredHcySEg" },
  { label: "Copula <65% (6030) ↗", tx: "V6Uxj4GT9G8Hn5y1ruQW4mZXFTCxXYbxFDULUndq3fbQPWxY1WXDZByx5FBZs1DdyzbDG9cgHWBYJ2D9pSQz3cK" },
  { label: "Spread Legs (6036) ↗", tx: "3oDp8tAEkriaMSqwv8wpsFspsWeJxcXUVBHByVieL45ar1CzbS62K36SWf4kS8zPhStFq8VwR97qBpjQWbFxLoia" },
  { label: "V4 CPI Replay (6007) ↗", tx: "5yutmkG5k3duzi56KTGhRexwQmiWdv2a1vyekM3YGzSBXZEow77DgmCMDJxBJWLyRWQNXv5CKFUt8ayB2m7T9T21" },
];

export function DevnetProofDrawer({
  delegatePda,
  policyPda,
  verifyCountLabel = "pnpm verify · 49/49 PASS",
}: DevnetProofDrawerProps) {
  return (
    <div className="p-2.5 rounded-[5px] bg-[#0B0D11] border border-[#1C222E] font-mono-num text-[10.5px] space-y-1.5 text-[#848E9C]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[#EAECEF] font-medium">
          On-Chain Devnet Attack-Rejection Matrix (11/11 Blocked On-Chain)
        </span>
        <span className="text-[#0ECB81]">{verifyCountLabel}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <a
          href="https://explorer.solana.com/tx/3ZFHTPu3mbGhzmvEyYYFu1g2gh7kqXxpzENfYczf5fBpYwdFNTuaf4jvvbEBr33EbxkXy2mXkQQA4YhVFymvecCA?cluster=devnet"
          target="_blank"
          rel="noreferrer"
          className="px-2 py-1 rounded bg-[#0ECB81]/15 border border-[#0ECB81]/50 text-[#0ECB81] hover:border-[#0ECB81] font-semibold"
        >
          V4 Live pm-AMM CPI (+68.86 YES · +0.005◎ Bounty Paid) ↗
        </a>
        {ATTACK_PROOFS.map((item) => (
          <a
            key={item.label}
            href={`https://explorer.solana.com/tx/${item.tx}?cluster=devnet`}
            target="_blank"
            rel="noreferrer"
            className="px-2 py-1 rounded bg-[#12161E] border border-[#F6465D]/35 text-[#F6465D] hover:border-[#F6465D]"
          >
            {item.label}
          </a>
        ))}
      </div>
      <div className="text-[#687282] truncate">
        Atomic Bundle: Ix0 drift::update_user_delegate ({delegatePda.slice(0, 10)}…) + Ix1 register_policy ({policyPda.slice(0, 10)}…)
      </div>
    </div>
  );
}
