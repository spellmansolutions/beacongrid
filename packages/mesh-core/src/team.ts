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
