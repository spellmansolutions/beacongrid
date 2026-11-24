/**
 * Team accountability helpers shared by every platform.
 *
 * RadioSim places devices in metres around the staging post; a field app turns that position
 * into simulated GPS with simLocation, so dragging a device in RadioSim moves that person on the
 * commander's map. Real phones would use their own GPS (marked simulated: false).
 */

/** The demo incident's staging post (simulated). Matches Command web's INCIDENT_CENTRE. */
export const SIM_CENTRE = { lat: 37.7749, lon: -122.4194 };

/** RadioSim x (east) and y (down the screen, so south) in metres → simulated location. */
export function simLocation(x: number, y: number, accuracyM = 10) {
  const lat = SIM_CENTRE.lat - y / 111_320;
  const lon = SIM_CENTRE.lon + x / (111_320 * Math.cos((SIM_CENTRE.lat * Math.PI) / 180));
  return { latE7: Math.round(lat * 1e7), lonE7: Math.round(lon * 1e7), accuracyM, simulated: true };
}

/** How often a sharing phone checks in, and how far it must move to check in early. */
export const CHECKIN_INTERVAL_MS = 5 * 60_000;
export const CHECKIN_MOVE_M = 100;

/** "120 m NE": distance and compass direction from one point to another, for alerts. */
export function distanceAndDirection(from: { latE7: number; lonE7: number }, to: { latE7: number; lonE7: number }): string {
  const lat1 = from.latE7 / 1e7;
  const north = (to.latE7 / 1e7 - lat1) * 111_320;
  const east = ((to.lonE7 - from.lonE7) / 1e7) * 111_320 * Math.cos((lat1 * Math.PI) / 180);
  const d = Math.round(Math.hypot(north, east));
  if (d < 15) return 'here';
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const dir = dirs[Math.round(((Math.atan2(east, north) * 180) / Math.PI + 360) / 45) % 8];
  return `${d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${d} m`} ${dir}`;
}
