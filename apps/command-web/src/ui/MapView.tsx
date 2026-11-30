import { cssVar, onThemeChange, resolvedTheme } from "./theme.ts";
import type { ObservationView } from "@beacongrid/mesh-core";
import {
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
  type MapLayerMouseEvent,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { useEffect, useRef } from "react";
import { INCIDENT_CENTRE } from "../state/commandNode.ts";
import { obsTitle } from "./format.tsx";

// MapLibre's worker (needed for GeoJSON layers) is self-contained; ship it as an asset so the
// relative URL MapLibre would compute survives bundling and dev pre-bundling alike.
setWorkerUrl(workerUrl);

/**
 * Incident map. Raster tiles load when there is a connection; offline the map still shows
 * every observation on a plain background, because the points come from the local journal.
 */

const style: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      maxzoom: 19,
      attribution: "© OpenStreetMap contributors",
    },
  },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#d9dcd3" } },
    {
      id: "osm",
      type: "raster",
      source: "osm",
      paint: { "raster-opacity": 0.85 },
    },
  ],
};

/**
 * Field Ledger map paint, from the theme tokens. Dark mode inverts the raster tiles (swapping
 * brightness min and max) and mutes them, so streets read as light lines on dark ground. Markers
 * differ by fill and outline, not hue alone: untagged reports are hollow.
 */
function paintForTheme(m: MapLibreMap): void {
  const dark = resolvedTheme() === "dark";
  m.setPaintProperty(
    "bg",
    "background-color",
    cssVar("--surface-2") || "#edebe3",
  );
  m.setPaintProperty("osm", "raster-brightness-min", dark ? 0.92 : 0);
  m.setPaintProperty("osm", "raster-brightness-max", dark ? 0.12 : 1);
  m.setPaintProperty("osm", "raster-saturation", dark ? -0.85 : -0.35);
  m.setPaintProperty("osm", "raster-opacity", dark ? 0.9 : 0.85);
  const ink = cssVar("--ink") || "#17191b";
  m.setPaintProperty("obs", "circle-stroke-color", ink);
  m.setPaintProperty("obs", "circle-color", [
    "match",
    ["get", "status"],
    "confirmed",
    cssVar("--ondevice"),
    "review",
    cssVar("--danger"),
    "suggested",
    cssVar("--cloud"),
    cssVar("--surface"),
  ]);
  m.setPaintProperty("obs-halo", "circle-color", cssVar("--accent"));
}

type Status = "confirmed" | "review" | "suggested" | "untagged";

function status(o: ObservationView): Status {
  if (o.confirmed) return "confirmed";
  if (o.aiDisagreement || o.suggestions.some((s) => s.output.needsHumanReview))
    return "review";
  if (o.suggestions.length) return "suggested";
  return "untagged";
}

function toGeoJson(observations: ObservationView[]) {
  return {
    type: "FeatureCollection" as const,
    features: observations
      .filter((o) => o.location)
      .map((o) => ({
        type: "Feature" as const,
        id: o.observationId,
        properties: {
          id: o.observationId,
          status: status(o),
          title: obsTitle(o),
        },
        geometry: {
          type: "Point" as const,
          coordinates: [o.location!.lonE7 / 1e7, o.location!.latE7 / 1e7],
        },
      })),
  };
}

/** A place note on the map. */
export interface PlaceMarker {
  id: string;
  kind: string;
  priority: "urgent" | "high" | "normal";
  title: string;
  lon: number;
  lat: number;
  retired: boolean;
}

/** A responder's last known position, drawn as a labelled square (reports are circles). */
export interface TeamMarker {
  id: string;
  label: string;
  lon: number;
  lat: number;
  overdue: boolean;
  /** A call for help: drawn large and red, above everything. */
  sos?: boolean;
  ageMin: number;
}

export function MapView({
  observations,
  selectedId,
  onSelect,
  team = [],
  focus = null,
  places = [],
  onMapClick,
}: {
  observations: ObservationView[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  team?: TeamMarker[];
  /** Fly here when it changes (e.g. "Show on map" on a call for help). */
  focus?: { lon: number; lat: number; key: string } | null;
  places?: PlaceMarker[];
  /** When set, a click on the map reports where (used to place a pin) instead of selecting. */
  onMapClick?: ((lon: number, lat: number) => void) | null;
}) {
  const placeMarkers = useRef(new Map<string, Marker>());
  const clickRef = useRef(onMapClick);
  clickRef.current = onMapClick;
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const handler = (e: { lngLat: { lng: number; lat: number } }) =>
      clickRef.current?.(e.lngLat.lng, e.lngLat.lat);
    m.on("click", handler);
    m.getCanvas().style.cursor = onMapClick ? "crosshair" : "";
    return () => {
      m.off("click", handler);
    };
  }, [onMapClick]);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const seen = new Set<string>();
    for (const p of places) {
      seen.add(p.id);
      let mk = placeMarkers.current.get(p.id);
      if (!mk) {
        // MapLibre owns the outer element's classes (maplibregl-marker positions it); style a child.
        const outer = document.createElement("div");
        outer.appendChild(document.createElement("div"));
        mk = new Marker({ element: outer, anchor: "bottom" })
          .setLngLat([p.lon, p.lat])
          .addTo(m);
        placeMarkers.current.set(p.id, mk);
      }
      mk.setLngLat([p.lon, p.lat]);
      const el = mk.getElement().firstElementChild as HTMLElement;
      el.className = `place-marker ${p.priority}${p.retired ? " retired" : ""}`;
      el.textContent = `${p.kind.replace(/_/g, " ").toUpperCase()} · ${p.title}`;
      el.setAttribute(
        "aria-label",
        `${p.priority} ${p.kind.replace(/_/g, " ")}: ${p.title}${p.retired ? ", no longer valid" : ""}`,
      );
    }
    for (const [id, mk] of placeMarkers.current) {
      if (!seen.has(id)) {
        mk.remove();
        placeMarkers.current.delete(id);
      }
    }
  }, [places]);
  useEffect(() => {
    if (focus && map.current)
      map.current.flyTo({ center: [focus.lon, focus.lat], zoom: 16 });
  }, [focus?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const teamMarkers = useRef(new Map<string, Marker>());
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const ready = useRef(false);
  const latest = useRef({ observations, selectedId });
  latest.current = { observations, selectedId };

  useEffect(() => {
    if (!el.current) return;
    const m = new MapLibreMap({
      container: el.current,
      style,
      center: [INCIDENT_CENTRE.lon, INCIDENT_CENTRE.lat],
      zoom: 14,
      attributionControl: { compact: true },
    });
    map.current = m;
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    m.on("load", () => {
      m.addSource("obs", {
        type: "geojson",
        data: toGeoJson(latest.current.observations),
      });
      m.addLayer({
        id: "obs-halo",
        type: "circle",
        source: "obs",
        filter: ["==", ["get", "id"], latest.current.selectedId ?? ""],
        paint: {
          "circle-radius": 16,
          "circle-color": "#b3410e",
          "circle-opacity": 0.3,
        },
      });
      m.addLayer({
        id: "obs",
        type: "circle",
        source: "obs",
        paint: {
          "circle-radius": 9,
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
          "circle-color": [
            "match",
            ["get", "status"],
            "confirmed",
            "#0d6b3c",
            "review",
            "#a3221a",
            "suggested",
            "#1d4f91",
            "#5c6159",
          ],
        },
      });
      paintForTheme(m);
      m.on("click", "obs", (e: MapLayerMouseEvent) => {
        const id = e.features?.[0]?.properties?.id;
        if (typeof id === "string") onSelect(id);
      });
      m.on("mouseenter", "obs", () => (m.getCanvas().style.cursor = "pointer"));
      m.on("mouseleave", "obs", () => (m.getCanvas().style.cursor = ""));
      ready.current = true;
      if (import.meta.env.DEV)
        (window as unknown as { __map: MapLibreMap }).__map = m;
    });
    const off = onThemeChange(() => ready.current && paintForTheme(m));
    return () => {
      off();
      ready.current = false;
      m.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready.current) return;
    (m.getSource("obs") as GeoJSONSource | undefined)?.setData(
      toGeoJson(observations),
    );
    m.setFilter("obs-halo", ["==", ["get", "id"], selectedId ?? ""]);
  }, [observations, selectedId]);

  // Team positions as DOM markers: few of them, readable labels, and they need no map glyphs offline.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const seen = new Set<string>();
    for (const t of team) {
      seen.add(t.id);
      let mk = teamMarkers.current.get(t.id);
      if (!mk) {
        // MapLibre owns the outer element's classes (maplibregl-marker positions it); style a child.
        const el = document.createElement("div");
        el.appendChild(document.createElement("div"));
        mk = new Marker({ element: el, anchor: "left" })
          .setLngLat([t.lon, t.lat])
          .addTo(m);
        teamMarkers.current.set(t.id, mk);
      }
      mk.setLngLat([t.lon, t.lat]);
      const el = mk.getElement().firstElementChild as HTMLElement;
      el.className = `team-marker${t.sos ? " sos" : t.overdue ? " overdue" : ""}${!t.sos && t.ageMin >= 10 ? " stale" : ""}`;
      el.textContent = t.sos
        ? `SOS · ${t.label}`
        : `${t.label} · ${t.overdue ? "OVERDUE" : `${t.ageMin} MIN`}`;
      el.setAttribute(
        "aria-label",
        `${t.label}, last position ${t.ageMin} minutes old${t.overdue ? ", overdue" : ""}`,
      );
    }
    for (const [id, mk] of teamMarkers.current) {
      if (!seen.has(id)) {
        mk.remove();
        teamMarkers.current.delete(id);
      }
    }
  }, [team]);

  return (
    <>
      <div ref={el} className="map" role="region" aria-label="Incident map" />
      <div className="map-legend" aria-hidden="true">
        <span style={{ color: "var(--ondevice)" }}>●</span> CONFIRMED{" "}
        <span style={{ color: "var(--cloud)" }}>●</span> AI SUGGESTED{" "}
        <span style={{ color: "var(--danger)" }}>●</span> NEEDS REVIEW{" "}
        <span>○</span> UNTAGGED · LOCATIONS SIMULATED
      </div>
    </>
  );
}
