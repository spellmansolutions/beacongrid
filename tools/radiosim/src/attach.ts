import type { MeshNode, WireMessage } from '@beacongrid/mesh-core';
import type { RadioSim, SimNodeInfo } from './sim.ts';

/**
 * Bind a MeshNode to a RadioSim in the same process (tests and scripted scenarios).
 * Frames are JSON round-tripped so nodes never share object references, as on a real wire.
 */
export function attachNode(
  sim: RadioSim,
  node: MeshNode,
  info: Partial<SimNodeInfo> = {},
): { detach(): void } {
  const id = node.deviceId;
  sim.join({ id, role: node.role, caps: node.caps, ...info }, (out) => {
    if (out.type === 'peer_up') {
      const peerId = out.peerId;
      node.connectPeer(peerId, {
        send: (msg) => {
          sim.relay(id, peerId, JSON.parse(JSON.stringify(msg)));
        },
      });
    } else if (out.type === 'peer_down') {
      node.disconnectPeer(out.peerId);
    } else if (out.type === 'frame') {
      node.receive(out.from, out.data as WireMessage);
    }
  });
  return { detach: () => sim.leave(id) };
}

/** Wait until no node has work queued and none did anything during a full pass. */
export async function settle(nodes: MeshNode[]): Promise<void> {
  for (let quiet = 0; quiet < 2; ) {
    const before = nodes.map((n) => n.activity);
    await Promise.all(nodes.map((n) => n.idle()));
    await new Promise((r) => setImmediate(r));
    quiet = nodes.every((n, i) => n.activity === before[i]) ? quiet + 1 : 0;
  }
}
