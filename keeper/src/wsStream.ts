import WebSocket from "ws";

export interface AccountNotificationEvent {
  pubkey: string;
  slot: number;
  data: Buffer;
  receivedAtMs: number;
}

export interface OrbitFlareStreamOptions {
  wsUrl: string;
  accountPubkeys: string[];
  /** Invoked on every WebSocket account change notification */
  onAccountUpdate: (event: AccountNotificationEvent) => void;
  /** Invoked on every slot notification for live heartbeat/staleness tracking */
  onSlotUpdate?: (slot: number, receivedAtMs: number) => void;
  /** Invoked immediately after every reconnect so keeper re-fetches authoritative HTTP state */
  onReconnectResync: () => Promise<void>;
  /** Optional custom WebSocket constructor for deterministic tests */
  WebSocketImpl?: typeof WebSocket;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

/**
 * Resilient OrbitFlare Solana WebSocket streamer with automatic exponential-backoff
 * reconnect and mandatory HTTP state re-fetch after every disconnect.
 */
export class OrbitFlareWsStream {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private nextRpcId = 1;
  private subIdToPubkey = new Map<number, string>();
  private rpcIdToPendingPubkey = new Map<number, string>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private hasConnectedOnce = false;
  public lastSlot = 0;
  public lastEventAtMs = 0;
  public reconnectCount = 0;

  constructor(private readonly opts: OrbitFlareStreamOptions) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const WsCtor = this.opts.WebSocketImpl ?? WebSocket;
    const ws = new WsCtor(this.opts.wsUrl);
    this.ws = ws;

    ws.on("open", () => {
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.attempt = 0;
      this.subIdToPubkey.clear();
      this.rpcIdToPendingPubkey.clear();

      // Subscribe to slots + all watched accounts
      ws.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: this.nextRpcId++,
          method: "slotSubscribe",
        })
      );

      for (const pk of this.opts.accountPubkeys) {
        const id = this.nextRpcId++;
        this.rpcIdToPendingPubkey.set(id, pk);
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "accountSubscribe",
            params: [pk, { encoding: "base64", commitment: "confirmed" }],
          })
        );
      }

      if (isReconnect) {
        this.reconnectCount += 1;
        void this.opts.onReconnectResync();
      }
    });

    ws.on("message", (raw: WebSocket.RawData) => {
      const now = Date.now();
      this.lastEventAtMs = now;
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (typeof msg.id === "number" && typeof msg.result === "number") {
        const pk = this.rpcIdToPendingPubkey.get(msg.id);
        if (pk) {
          this.subIdToPubkey.set(msg.result, pk);
          this.rpcIdToPendingPubkey.delete(msg.id);
        }
        return;
      }

      if (msg.method === "slotNotification") {
        const slot = msg.params?.result?.slot;
        if (typeof slot === "number") {
          this.lastSlot = slot;
          this.opts.onSlotUpdate?.(slot, now);
        }
        return;
      }

      if (msg.method === "accountNotification") {
        const subId = msg.params?.subscription;
        const pk = this.subIdToPubkey.get(subId);
        const b64 = msg.params?.result?.value?.data?.[0];
        const slot = msg.params?.result?.context?.slot ?? this.lastSlot;
        if (pk && typeof b64 === "string") {
          this.opts.onAccountUpdate({
            pubkey: pk,
            slot,
            data: Buffer.from(b64, "base64"),
            receivedAtMs: now,
          });
        }
      }
    });

    const scheduleReconnect = () => {
      if (this.stopped) return;
      this.ws = null;
      const base = this.opts.baseBackoffMs ?? 250;
      const max = this.opts.maxBackoffMs ?? 5000;
      const delay = Math.min(max, base * Math.pow(2, this.attempt));
      this.attempt += 1;
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    };

    ws.on("close", scheduleReconnect);
    ws.on("error", () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });
  }
}
