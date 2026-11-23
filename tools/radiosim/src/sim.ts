/**
 * RadioSim core: a pure model of a local radio neighbourhood. No sockets here, so the same
 * class drives in-process tests, scripted scenarios and the WebSocket server.
 *
 * Devices have a position in metres. Two devices are linked when they are within range,
 * unless a link is forced up or down. Frames are relayed only across a live link; everything
 * else is dropped, exactly as a radio out of range would.
 */

export interface SimNodeInfo {
  id: string;
  label: string;
  platform: string;
  role: string;
  caps: string;
  x: number;
  y: number;
  /** Simulated uplink. The app treats this as "has internet" in RadioSim scenarios. */
  internet: boolean;
}

export type SimOut =
  | { type: 'peer_up'; peerId: string }
  | { type: 'peer_down'; peerId: string }
  | { type: 'frame'; from: string; data: unknown }
  | { type: 'env'; internet: boolean };

export type LinkMode = 'auto' | 'up' | 'down';

export interface SimSnapshot {
  rangeM: number;
  nodes: SimNodeInfo[];
  links: [string, string][];
  overrides: { a: string; b: string; mode: 'up' | 'down' }[];
  stats: { relayed: number; dropped: number; bytes: number };
}

interface Entry {
  info: SimNodeInfo;
  send: (out: SimOut) => void;
}

const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export class RadioSim {
  private remembered = new Map<string, { x: number; y: number; internet: boolean }>();
  rangeM: number;
  readonly stats = { relayed: 0, dropped: 0, bytes: 0 };
  private nodes = new Map<string, Entry>();
  private overrides = new Map<string, 'up' | 'down'>();
  private links = new Set<string>();
  private listeners = new Set<() => void>();

  constructor(opts: { rangeM?: number } = {}) {
    this.rangeM = opts.rangeM ?? 120;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** A device comes on air. New devices start clustered together, so they are in range by default. */
  join(info: Partial<SimNodeInfo> & { id: string }, send: (out: SimOut) => void): void {
    if (this.nodes.has(info.id)) this.leave(info.id);
    // A device that reconnects (new caps, app restart) keeps its place and uplink state.
    const prev = this.remembered.get(info.id);
    const n = this.nodes.size;
    const angle = (n * 2 * Math.PI) / 6;
    // Spread new devices on a circle small enough (0.45 × range) that every pair stays in range.
    const r = this.rangeM * 0.45;
    this.nodes.set(info.id, {
      send,
      info: {
        id: info.id,
        label: info.label ?? info.id,
        platform: info.platform ?? 'unknown',
        role: info.role ?? 'responder',
        caps: info.caps ?? 'none',
        x: info.x ?? prev?.x ?? Math.round(Math.cos(angle) * r),
        y: info.y ?? prev?.y ?? Math.round(Math.sin(angle) * r),
        internet: prev?.internet ?? info.internet ?? false,
      },
    });
    send({ type: 'env', internet: this.nodes.get(info.id)!.info.internet });
    this.recompute();
  }

  leave(id: string): void {
    const n = this.nodes.get(id);
    if (n) this.remembered.set(id, { x: n.info.x, y: n.info.y, internet: n.info.internet });
    if (!this.nodes.delete(id)) return;
    this.recompute();
  }

  move(id: string, x: number, y: number): void {
    const n = this.nodes.get(id);
    if (!n) return;
    n.info.x = x;
    n.info.y = y;
    this.recompute();
  }

  setRange(rangeM: number): void {
    this.rangeM = rangeM;
    this.recompute();
  }

  setLink(a: string, b: string, mode: LinkMode): void {
    if (a === b) return;
    if (mode === 'auto') this.overrides.delete(key(a, b));
    else this.overrides.set(key(a, b), mode);
    this.recompute();
  }

  setInternet(id: string, on: boolean): void {
    const n = this.nodes.get(id);
    if (!n) return;
    n.info.internet = on;
    n.send({ type: 'env', internet: on });
    this.changed();
  }

  linked(a: string, b: string): boolean {
    return this.links.has(key(a, b));
  }

  /** Deliver a frame if, and only if, the two devices are linked right now. */
  relay(from: string, to: string, data: unknown): boolean {
    const target = this.nodes.get(to);
    if (!target || !this.linked(from, to)) {
      this.stats.dropped++;
      return false;
    }
    this.stats.relayed++;
    this.stats.bytes += JSON.stringify(data).length;
    target.send({ type: 'frame', from, data });
    return true;
  }

  snapshot(): SimSnapshot {
    return {
      rangeM: this.rangeM,
      nodes: [...this.nodes.values()].map((n) => ({ ...n.info })),
      links: [...this.links].map((k) => k.split('|') as [string, string]),
      overrides: [...this.overrides].map(([k, mode]) => {
        const [a, b] = k.split('|');
        return { a, b, mode };
      }),
      stats: { ...this.stats },
    };
  }

  private wantLinked(a: Entry, b: Entry): boolean {
    const forced = this.overrides.get(key(a.info.id, b.info.id));
    if (forced) return forced === 'up';
    return Math.hypot(a.info.x - b.info.x, a.info.y - b.info.y) <= this.rangeM;
  }

  private recompute(): void {
    const next = new Set<string>();
    const list = [...this.nodes.values()];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (this.wantLinked(list[i], list[j])) next.add(key(list[i].info.id, list[j].info.id));
      }
    }
    const notify = (k: string, type: 'peer_up' | 'peer_down') => {
      const [a, b] = k.split('|');
      this.nodes.get(a)?.send({ type, peerId: b });
      this.nodes.get(b)?.send({ type, peerId: a });
    };
    const prev = this.links;
    this.links = next;
    for (const k of prev) if (!next.has(k)) notify(k, 'peer_down');
    for (const k of next) if (!prev.has(k)) notify(k, 'peer_up');
    this.changed();
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
  }
}
