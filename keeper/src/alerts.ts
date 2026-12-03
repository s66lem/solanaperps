export type AlertEventKind =
  | "POLICY_ARMED"
  | "POLICY_EXECUTED"
  | "SPREAD_EXECUTED"
  | "THIN_SPOOF_BLOCKED"
  | "FUNDING_CLIFF_TRIM";

export interface KeeperAlertPayload {
  kind: AlertEventKind;
  market: string;
  policyPda: string;
  observedProbPct: number;
  depthUsdg: number;
  txSig?: string;
  detail: string;
  cluster?: "devnet" | "mainnet-beta";
}

export function formatAlertMessage(p: KeeperAlertPayload): {
  title: string;
  body: string;
  explorerUrl?: string;
} {
  const cluster = p.cluster ?? "devnet";
  const explorerUrl = p.txSig
    ? `https://explorer.solana.com/tx/${p.txSig}?cluster=${cluster}`
    : undefined;
  const titleMap: Record<AlertEventKind, string> = {
    POLICY_ARMED: `[Taper] Armed ${p.market} (+4 slots to cut)`,
    POLICY_EXECUTED: `[Taper] Reduce-Only Cut Filled (${p.market})`,
    SPREAD_EXECUTED: `[Taper] 2-Leg Ratio-Locked Spread Cut (${p.market})`,
    THIN_SPOOF_BLOCKED: `[Taper] Thin-Pool Spoof Blocked (${p.market})`,
    FUNDING_CLIFF_TRIM: `[Taper] Funding-Cliff Carry Trim (${p.market})`,
  };
  const body = `${p.detail} | YES ${p.observedProbPct.toFixed(1)}% · Depth $${p.depthUsdg.toFixed(0)} · PDA ${p.policyPda.slice(0, 8)}…${explorerUrl ? ` · ${explorerUrl}` : ""}`;
  return { title: titleMap[p.kind], body, explorerUrl };
}

/**
 * Dispatches structured keeper alerts to Discord, Telegram, or any generic JSON webhook.
 * Never throws on transient network failure so keeper execution path is never blocked.
 */
export async function dispatchKeeperAlert(params: {
  webhookUrl?: string;
  payload: KeeperAlertPayload;
  fetchImpl?: typeof fetch;
}): Promise<{ delivered: boolean; status?: number }> {
  const { webhookUrl, payload, fetchImpl = fetch } = params;
  if (!webhookUrl) return { delivered: false };
  const formatted = formatAlertMessage(payload);
  const isDiscord = webhookUrl.includes("discord.com/api/webhooks");
  const body = isDiscord
    ? JSON.stringify({
        content: `**${formatted.title}**\n${formatted.body}`,
      })
    : JSON.stringify({
        source: "taper-keeper",
        ...payload,
        title: formatted.title,
        text: formatted.body,
        explorerUrl: formatted.explorerUrl,
        ts: Date.now(),
      });

  try {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(3000),
    });
    return { delivered: res.ok, status: res.status };
  } catch {
    return { delivered: false };
  }
}
