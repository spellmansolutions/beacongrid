import type { PlaceKind, PlacePriority, PlaceView } from './projection.ts';

/**
 * The one place-notes filter every app uses: by priority, distance from a point, kind and
 * whether retired notes show. Sorted most important first, then nearest, then newest.
 */
export interface PlaceFilter {
  priorities?: PlacePriority[];
  kinds?: PlaceKind[];
  /** Only notes within this many metres of `from`; ignored when `from` is unknown. */
  maxDistanceM?: number | null;
  from?: { latE7: number; lonE7: number } | null;
  includeRetired?: boolean;
}

export const DISTANCE_STEPS_M = [100, 500, 1000, null] as const;

const RANK: Record<PlacePriority, number> = { urgent: 0, high: 1, normal: 2 };

export function placeDistanceM(a: { latE7: number; lonE7: number }, b: { latE7: number; lonE7: number }): number {
  const lat1 = a.latE7 / 1e7;
  const north = (b.latE7 / 1e7 - lat1) * 111_320;
  const east = ((b.lonE7 - a.lonE7) / 1e7) * 111_320 * Math.cos((lat1 * Math.PI) / 180);
  return Math.hypot(north, east);
}

export function filterPlaces(places: Iterable<PlaceView>, f: PlaceFilter = {}): { place: PlaceView; distanceM: number | null }[] {
  const out: { place: PlaceView; distanceM: number | null }[] = [];
  for (const place of places) {
    if (place.retired && !f.includeRetired) continue;
    if (f.priorities?.length && !f.priorities.includes(place.priority)) continue;
    if (f.kinds?.length && !f.kinds.includes(place.kind)) continue;
    const distanceM = f.from ? Math.round(placeDistanceM(f.from, place.location)) : null;
    if (f.maxDistanceM != null && distanceM != null && distanceM > f.maxDistanceM) continue;
    out.push({ place, distanceM });
  }
  return out.sort(
    (a, b) =>
      Number(!!a.place.retired) - Number(!!b.place.retired) ||
      RANK[a.place.priority] - RANK[b.place.priority] ||
      (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity) ||
      (a.place.at < b.place.at ? 1 : a.place.at > b.place.at ? -1 : a.place.placeId < b.place.placeId ? -1 : a.place.placeId > b.place.placeId ? 1 : 0),
  );
}
