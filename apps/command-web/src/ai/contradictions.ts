import type { ObservationView } from "@beacongrid/mesh-core";

/**
 * Contradiction detection (stretch S5): reports close together that disagree about whether a
 * way through is open or blocked. A rule, not a model, so it runs with no network and no AI and
 * gives the same answer every time. It does not decide which report is right: it shows both
 * sides, says which is newer, and offers a verification task that a person must approve.
 *
 * Only structured access states are compared (a person's confirmation first, else the photo
 * tagger's suggestion), so an untagged note never takes part. Person-related reports are left
 * out, as everywhere else on the command side.
 */

/** Two reports this close are taken to be about the same stretch of road. */
export const CONTRADICTION_RADIUS_M = 150;
/** Reports closer in time than this are treated as simultaneous: neither is "newer". */
export const CHANGE_GAP_MS = 10 * 60_000;

export interface Side {
  observationId: string;
  access: "open" | "blocked";
  occurredAt: string;
  confirmed: boolean;
}

export interface Contradiction {
  /** Stable id: the sorted observation ids. */
  key: string;
  blocked: Side[];
  open: Side[];
  /** Largest distance between any two reports in the group, metres. */
  spanM: number;
  /** True when every "open" report is at least CHANGE_GAP_MS newer than every "blocked" one: the way may have been cleared. */
  mayHaveCleared: boolean;
  /** True when every "blocked" report is at least CHANGE_GAP_MS newer than every "open" one: it may have just been closed. */
  mayHaveClosed: boolean;
  observationIds: string[];
}

export function distanceM(
  a: { latE7: number; lonE7: number },
  b: { latE7: number; lonE7: number },
): number {
  const lat1 = a.latE7 / 1e7;
  const lat2 = b.latE7 / 1e7;
  const north = (lat2 - lat1) * 111_320;
  const east =
    ((b.lonE7 - a.lonE7) / 1e7) *
    111_320 *
    Math.cos((((lat1 + lat2) / 2) * Math.PI) / 180);
  return Math.hypot(north, east);
}

function accessOf(
  o: ObservationView,
): { access: string; confirmed: boolean } | null {
  if (o.confirmed) return { access: o.confirmed.accessState, confirmed: true };
  const s = o.suggestions.find((x) => x.purpose === "capture_tags");
  return s ? { access: s.output.accessState, confirmed: false } : null;
}

export function findContradictions(
  observations: ObservationView[],
  radiusM = CONTRADICTION_RADIUS_M,
): Contradiction[] {
  const pts = observations
    .filter((o) => o.privacyClass === "general" && o.location)
    .map((o) => ({ o, a: accessOf(o) }))
    .filter(
      (
        x,
      ): x is {
        o: ObservationView;
        a: { access: "open" | "blocked"; confirmed: boolean };
      } => x.a?.access === "open" || x.a?.access === "blocked",
    );

  // Union-find over open/blocked pairs within the radius: one card per disputed stretch.
  const parent = pts.map((_, i) => i);
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      if (pts[i].a.access === pts[j].a.access) continue;
      if (distanceM(pts[i].o.location!, pts[j].o.location!) <= radiusM)
        parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, number[]>();
  pts.forEach((_, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), i]);
  });

  const out: Contradiction[] = [];
  for (const members of groups.values()) {
    const sides = members.map((i) => ({
      observationId: pts[i].o.observationId,
      access: pts[i].a.access,
      occurredAt: pts[i].o.occurredAt,
      confirmed: pts[i].a.confirmed,
      loc: pts[i].o.location!,
    }));
    const blocked = sides.filter((s) => s.access === "blocked");
    const open = sides.filter((s) => s.access === "open");
    if (!blocked.length || !open.length) continue;
    let spanM = 0;
    for (const a of sides)
      for (const b of sides) spanM = Math.max(spanM, distanceM(a.loc, b.loc));
    const latest = (xs: Side[]) =>
      xs.reduce((m, s) => (s.occurredAt > m ? s.occurredAt : m), "");
    const earliest = (xs: Side[]) =>
      xs.reduce((m, s) => (s.occurredAt < m ? s.occurredAt : m), "￿");
    const strip = ({ loc: _loc, ...s }: (typeof sides)[number]): Side => s;
    const byTime = (a: Side, b: Side) => (a.occurredAt < b.occurredAt ? -1 : 1);
    const ids = sides.map((s) => s.observationId).sort();
    out.push({
      key: ids.join("+"),
      blocked: blocked.map(strip).sort(byTime),
      open: open.map(strip).sort(byTime),
      spanM: Math.round(spanM),
      mayHaveCleared:
        Date.parse(earliest(open)) - Date.parse(latest(blocked)) >=
        CHANGE_GAP_MS,
      mayHaveClosed:
        Date.parse(earliest(blocked)) - Date.parse(latest(open)) >=
        CHANGE_GAP_MS,
      observationIds: ids,
    });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

/** Default wording for the verification task a person can approve. */
export function verificationTask(c: Contradiction): string {
  if (c.mayHaveCleared)
    return "Check whether the route reported blocked has been cleared; report open or blocked with a photo";
  if (c.mayHaveClosed)
    return "Check whether the route reported open is now blocked; report open or blocked with a photo";
  return "Reports disagree on whether this route is passable: check it and report open or blocked with a photo";
}
