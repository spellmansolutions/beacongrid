import type { ObservationView } from '@beacongrid/mesh-core';
import {
  Map as MapLibreMap,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
  type MapLayerMouseEvent,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useRef } from 'react';
import { INCIDENT_CENTRE } from '../state/commandNode.ts';
import { obsTitle } from './format.tsx';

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
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© OpenStreetMap contributors',
    },
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#d9dcd3' } },
    { id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-opacity': 0.85 } },
  ],
};

type Status = 'confirmed' | 'review' | 'suggested' | 'untagged';

function status(o: ObservationView): Status {
  if (o.confirmed) return 'confirmed';
  if (o.aiDisagreement || o.suggestions.some((s) => s.output.needsHumanReview)) return 'review';
  if (o.suggestions.length) return 'suggested';
  return 'untagged';
}

function toGeoJson(observations: ObservationView[]) {
  return {
    type: 'FeatureCollection' as const,
    features: observations
      .filter((o) => o.location)
      .map((o) => ({
        type: 'Feature' as const,
        id: o.observationId,
        properties: { id: o.observationId, status: status(o), title: obsTitle(o) },
        geometry: { type: 'Point' as const, coordinates: [o.location!.lonE7 / 1e7, o.location!.latE7 / 1e7] },
      })),
  };
}

export function MapView({
  observations,
  selectedId,
  onSelect,
}: {
  observations: ObservationView[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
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
    m.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    m.on('load', () => {
      m.addSource('obs', { type: 'geojson', data: toGeoJson(latest.current.observations) });
      m.addLayer({
        id: 'obs-halo',
        type: 'circle',
        source: 'obs',
        filter: ['==', ['get', 'id'], latest.current.selectedId ?? ''],
        paint: { 'circle-radius': 16, 'circle-color': '#b34700', 'circle-opacity': 0.3 },
      });
      m.addLayer({
        id: 'obs',
        type: 'circle',
        source: 'obs',
        paint: {
          'circle-radius': 9,
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
          'circle-color': [
            'match',
            ['get', 'status'],
            'confirmed', '#0d6b3c',
            'review', '#a3221a',
            'suggested', '#1d4f91',
            '#5c6159',
          ],
        },
      });
      m.on('click', 'obs', (e: MapLayerMouseEvent) => {
        const id = e.features?.[0]?.properties?.id;
        if (typeof id === 'string') onSelect(id);
      });
      m.on('mouseenter', 'obs', () => (m.getCanvas().style.cursor = 'pointer'));
      m.on('mouseleave', 'obs', () => (m.getCanvas().style.cursor = ''));
      ready.current = true;
      if (import.meta.env.DEV) (window as unknown as { __map: MapLibreMap }).__map = m;
    });
    return () => {
      ready.current = false;
      m.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready.current) return;
    (m.getSource('obs') as GeoJSONSource | undefined)?.setData(toGeoJson(observations));
    m.setFilter('obs-halo', ['==', ['get', 'id'], selectedId ?? '']);
  }, [observations, selectedId]);

  return (
    <>
      <div ref={el} className="map" role="region" aria-label="Incident map" />
      <div className="map-legend" aria-hidden="true">
        <span style={{ color: '#0d6b3c' }}>●</span> confirmed&nbsp; <span style={{ color: '#1d4f91' }}>●</span> AI suggested&nbsp;{' '}
        <span style={{ color: '#a3221a' }}>●</span> needs review&nbsp; <span style={{ color: '#5c6159' }}>●</span> untagged · locations simulated
      </div>
    </>
  );
}
