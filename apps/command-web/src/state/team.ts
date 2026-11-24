import {
  deviceLabel,
  type IncidentView,
  type PeerInfo,
  type TeamMemberView,
} from "@beacongrid/mesh-core";

/**
 * The commander's roster. Store-and-forward means "online" cannot be known; what can be known is
 * who is in direct radio range now, when each device was last heard from (directly or relayed,
 * this session), and how old its last position is. A device not heard from for the overdue
 * threshold is flagged: a fixed rule, never AI.
 */

export type TeamState = "in-range" | "heard" | "overdue";

export interface TeamRow {
  deviceId: string;
  label: string;
  state: TeamState;
  /** Minutes since last heard (by this station's clock when known, else the device's). */
  silentMin: number;
  via: string | null;
  member: TeamMemberView;
  positionAgeMin: number | null;
}

export function teamRows(
  view: IncidentView,
  opts: {
    peers: PeerInfo[];
    heard: Map<string, { at: Date; via: string }>;
    now: Date;
    overdueMin: number;
    stationId: string;
  },
): TeamRow[] {
  const inRange = new Set(
    opts.peers.filter((p) => p.compatible).map((p) => p.deviceId),
  );
  const rows: TeamRow[] = [];
  for (const m of view.team.values()) {
    if (m.deviceId === opts.stationId) continue;
    const heard = opts.heard.get(m.deviceId);
    const lastMs = Math.max(
      heard?.at.getTime() ?? 0,
      Date.parse(m.lastEventAt) || 0,
    );
    const silentMin = Math.max(
      0,
      Math.floor((opts.now.getTime() - lastMs) / 60_000),
    );
    const state: TeamState = inRange.has(m.deviceId)
      ? "in-range"
      : silentMin >= opts.overdueMin
        ? "overdue"
        : "heard";
    rows.push({
      deviceId: m.deviceId,
      label: deviceLabel(view, m.deviceId),
      state,
      silentMin,
      via: inRange.has(m.deviceId) ? null : (heard?.via ?? null),
      member: m,
      positionAgeMin: m.position
        ? Math.max(
            0,
            Math.floor(
              (opts.now.getTime() - Date.parse(m.position.at)) / 60_000,
            ),
          )
        : null,
    });
  }
  const rank: Record<TeamState, number> = {
    overdue: 0,
    heard: 1,
    "in-range": 2,
  };
  return rows.sort(
    (a, b) =>
      rank[a.state] - rank[b.state] ||
      b.silentMin - a.silentMin ||
      a.label.localeCompare(b.label),
  );
}
