"use client";

import React from "react";

interface DevnetProofDrawerProps {
  delegatePda: string;
  policyPda: string;
  onClose?: () => void;
}

const ATTACK_PROOFS = [
  { label: "Thin pool spoof (6028)", tx: "4QwKByBSnvdus12Usb7hS8wkJzrfdgXY3e1gGV4fXbj8o6Rd3eBFKadgEXZUYH3mBbiZ79XFvsqdUVRUafFTXgLo" },
  { label: "Expired pool (6024)", tx: "4PwVY6RC22nA8kCCoyzMekbhEAeoVSWnLPULPn5tLwQu71TtWV3CF2kb3bX2ZWaZ7cC8K2XMs1LuGgtrXphdT8gg" },
  { label: "Unauthorized keeper (6010)", tx: "VqSCtTG6ZUu2RFgQYHLTFCTxeWCJ9x3wqAUKS5ALMs6xa7cAV6QpKrJbC4rRCw5eTNSLoom6H87VF2eERNakPGW" },
  { label: "Same-slot arming (6009)", tx: "3MRoovtXyBDnYgbfo5wx7AsoUtwpKHmpgyXw6F1xenvs9jPc1YofyJRbGmY5RRDQ4cQ8hXss1ptwek59YnNhfrXC" },
  { label: "Revoke race won (3012)", tx: "36duaWjGML8u9hkKeoiwaNYfoDqZjXmMLf66orqAiJvcTaEmaBvroRd631KyuAnL3wNoFEfirjvtcKh79u339UMS" },
  { label: "Liquidity decay gate (6029)", tx: "mPAYQhcnxHetkfYSgutShKqHx3FDGF9pciS7uTqtwbPcJYfkGqJrfs1khJt21gDw2PHTbc1orJfuhHVPEHUyBDs" },
  { label: "Zero depth gate (6002)", tx: "NapYpY94AFFL1gxoQajN8c6LCKzUt61h5FQrLBnMCVMhcwBve31ECfF6Xw3GAKG9xSUzpzSDMYzx7DzVy9uw4Ne" },
  { label: "Copula thin leg (6028)", tx: "HRdoaS952gncUMWK6X1UmCxx8Kzr3CjM6ot1Xi1JjhTBJG7PamZcRCVDDx2uAxYHHK2FJtsKpe2z1wredHcySEg" },
  { label: "Copula threshold (6030)", tx: "V6Uxj4GT9G8Hn5y1ruQW4mZXFTCxXYbxFDULUndq3fbQPWxY1WXDZByx5FBZs1DdyzbDG9cgHWBYJ2D9pSQz3cK" },
  { label: "Identical spread legs (6036)", tx: "3oDp8tAEkriaMSqwv8wpsFspsWeJxcXUVBHByVieL45ar1CzbS62K36SWf4kS8zPhStFq8VwR97qBpjQWbFxLoia" },
  { label: "Double-fire replay (6007)", tx: "5yutmkG5k3duzi56KTGhRexwQmiWdv2a1vyekM3YGzSBXZEow77DgmCMDJxBJWLyRWQNXv5CKFUt8ayB2m7T9T21" },
];

export function DevnetProofDrawer({
  delegatePda,
  policyPda,
  onClose,
}: DevnetProofDrawerProps) {
  return (
    <div className="p-3 rounded-[6px] bg-[#0B0D11] border border-[#1E2533] text-[11px] space-y-2.5 text-[#848E9C]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[#EAECEF] font-medium">Contracts & Devnet proofs</span>
        <div className="flex items-center gap-3 font-mono-num text-[10.5px]">
          <span className="text-[#0ECB81]">11/11 attacks rejected on-chain</span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="text-[#687282] hover:text-[#EAECEF] cursor-pointer"
            >
              Close
            </button>
          )}
        </div>
      </div>

      {/* Honest scope split: public Devnet vs pinned validator */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[10.5px]">
        <div className="p-2 rounded bg-[#11151C] border border-[#1D2432] space-y-1">
          <div className="text-[#EAECEF] font-medium">Live on Solana Devnet</div>
          <div className="text-[#7A8496]">
            PolicyGuardian delegate PDA, depth-gated Gaussian &amp; copula arming, pm-AMM auto-hedge CPI (+68.86 YES, 0.005 SOL bounty paid), 1-tx revoke, and 11/11 attack rejections.
          </div>
          <a
            href="https://explorer.solana.com/tx/3ZFHTPu3mbGhzmvEyYYFu1g2gh7kqXxpzENfYczf5fBpYwdFNTuaf4jvvbEBr33EbxkXy2mXkQQA4YhVFymvecCA?cluster=devnet"
            target="_blank"
            rel="noreferrer"
            className="inline-block font-mono-num text-[#0ECB81] hover:underline"
          >
            Inspect auto-hedge CPI tx ↗
          </a>
        </div>
        <div className="p-2 rounded bg-[#11151C] border border-[#1D2432] space-y-1">
          <div className="text-[#EAECEF] font-medium">Drift reduce-only IOC fill proof</div>
          <div className="text-[#7A8496]">
            Verified against production <code className="text-[#9EA7B5]">drift.so</code> on a pinned validator (+5 SOL → +3 SOL reduce-only fill) because Drift Devnet&apos;s SOL-PERP oracle halted Nov 8, 2026.
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 font-mono-num text-[10.5px]">
        {ATTACK_PROOFS.map((item) => (
          <a
            key={item.label}
            href={`https://explorer.solana.com/tx/${item.tx}?cluster=devnet`}
            target="_blank"
            rel="noreferrer"
            className="px-2 py-1 rounded bg-[#12161E] border border-[#232936] text-[#9EA7B5] hover:text-[#EAECEF] hover:border-[#3E485C]"
          >
            {item.label} ↗
          </a>
        ))}
      </div>

      <div className="pt-2 border-t border-[#181C25] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-1.5 font-mono-num text-[10px] text-[#687282]">
        <a
          href="https://explorer.solana.com/address/EQZDeUDMPQKPnRBXpN93LrGnNGQdAVn6FabvP8RfLwxc?cluster=devnet"
          target="_blank"
          rel="noreferrer"
          className="hover:text-[#EAECEF] truncate"
        >
          PolicyGuardian: EQZDeUDM…Lwxc ↗
        </a>
        <a
          href="https://explorer.solana.com/address/EvWE8LGzzyZRDASKLnLBy9qZRuL8iaJYiPf2mRZh75yV?cluster=devnet"
          target="_blank"
          rel="noreferrer"
          className="hover:text-[#EAECEF] truncate"
        >
          PREDICT pm-AMM: EvWE8LGz…75yV ↗
        </a>
        <span className="truncate">Delegate PDA: {delegatePda.slice(0, 10)}…</span>
        <span className="truncate">Policy PDA: {policyPda.slice(0, 10)}…</span>
      </div>
    </div>
  );
}
