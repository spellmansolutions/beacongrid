import type { MeshNode } from '../node.ts';
import type { WireMessage } from '../types.ts';

/**
 * RadioSim transport for JavaScript clients (Command web in the browser, Node scripts).
 * Uses the platform WebSocket. RadioSim decides who is in range and relays frames only
 * between linked devices, so the app behaves as it would on a real local radio.
 */

export type RadioSimServerMessage =
  | { type: 'peer_up'; peerId: string }
  | { type: 'peer_down'; peerId: string }
  | { type: 'frame'; from: string; data: WireMessage }
  | { type: 'env'; internet: boolean; incidentId?: string | null; position?: { x: number; y: number } };

export interface RadioSimClientOptions {
  /** e.g. ws://localhost:8787 */
  url: string;
  label?: string;
  platform?: 'web' | 'android' | 'ios' | 'node';
  /** Starting state of this device's simulated uplink (default off: field devices start disconnected). */
  internet?: boolean;
  /**
   * RadioSim's simulated uplink switch for this device (real connectivity is separate), and the
   * demo run every device should be working in, when Command has started one.
   */
  onEnv?: (env: { internet: boolean; incidentId: string | null; position: { x: number; y: number } | null }) => void;
  onStatus?: (status: 'connecting' | 'open' | 'closed') => void;
  reconnectMs?: number;
}

export function connectRadioSim(node: MeshNode, opts: RadioSimClientOptions): { close(): void } {
  let ws: WebSocket | null = null;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const peers = new Set<string>();

  const dropPeers = () => {
    for (const id of peers) node.disconnectPeer(id);
    peers.clear();
  };

  const open = () => {
    if (closed) return;
    opts.onStatus?.('connecting');
    const q = new URLSearchParams({
      deviceId: node.deviceId,
      role: node.role,
      caps: node.caps,
      label: opts.label ?? node.deviceId,
      platform: opts.platform ?? 'web',
      internet: opts.internet ? '1' : '0',
    });
    const socket = new WebSocket(`${opts.url.replace(/\/$/, '')}/mesh?${q}`);
    ws = socket;

    socket.onopen = () => opts.onStatus?.('open');
    socket.onmessage = (ev) => {
      let msg: RadioSimServerMessage;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === 'peer_up') {
        const peerId = msg.peerId;
        peers.add(peerId);
        node.connectPeer(peerId, {
          send: (data) => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ type: 'frame', to: peerId, data }));
            }
          },
        });
      } else if (msg.type === 'peer_down') {
        peers.delete(msg.peerId);
        node.disconnectPeer(msg.peerId);
      } else if (msg.type === 'frame') {
        node.receive(msg.from, msg.data);
      } else if (msg.type === 'env') {
        opts.onEnv?.({ internet: msg.internet, incidentId: msg.incidentId ?? null, position: msg.position ?? null });
      }
    };
    socket.onclose = () => {
      if (ws === socket) ws = null;
      dropPeers();
      opts.onStatus?.('closed');
      if (!closed) timer = setTimeout(open, opts.reconnectMs ?? 1500);
    };
    socket.onerror = () => {
      /* onclose follows */
    };
  };

  open();
  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
      dropPeers();
    },
  };
}
