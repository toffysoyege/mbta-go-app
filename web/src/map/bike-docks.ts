// Bluebikes docks on the map (Layers: Bluebikes), from /api/bikes/stations:
// our latest counts from `make bikes`, refreshed every minute. Zoomed out,
// nearby docks group into a count bubble; zoomed in, each dock is a bicycle
// marker, dimmed when it has no bike to rent. Only when the server says
// Bluebikes are enabled (the gates in docs/PLAN.md passed).

import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { interfaceColors, markerColors } from '../theme';
import { MARKER_IMAGES } from './marker-icons';

export const BIKE_DOCKS_SOURCE = 'bike-docks';
const REFRESH_MS = 60_000;

export interface BikeDockProps {
  station_id: string;
  name: string | null;
  bikes: number | null;
  ebikes: number | null;
  docks: number | null;
  is_renting: boolean | null;
  is_returning: boolean | null;
  last_reported: string | null;
}

export interface BikeDocksData {
  checked_at: string | null;
  status: 'ok' | 'stale' | 'unknown';
  features: { properties: BikeDockProps; geometry: { coordinates: [number, number] } }[];
}

export function attachBikeDocks(
  map: MapLibreMap,
  visible: () => boolean,
  onData: (d: BikeDocksData) => void,
  onSelect: (dock: BikeDockProps, at: [number, number]) => void,
): () => void {
  map.addSource(BIKE_DOCKS_SOURCE, {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    cluster: true,
    clusterMaxZoom: 14,
    clusterRadius: 40,
  });
  const vis = visible() ? 'visible' : 'none';
  map.addLayer({
    id: 'bike-dock-clusters',
    type: 'circle',
    source: BIKE_DOCKS_SOURCE,
    filter: ['has', 'point_count'],
    layout: { visibility: vis },
    paint: {
      'circle-color': markerColors.bluebikes,
      'circle-opacity': 0.85,
      'circle-radius': ['step', ['get', 'point_count'], 12, 10, 15, 50, 19],
      'circle-stroke-color': '#FFFFFF',
      'circle-stroke-width': 1.5,
    },
  });
  map.addLayer({
    id: 'bike-dock-cluster-count',
    type: 'symbol',
    source: BIKE_DOCKS_SOURCE,
    filter: ['has', 'point_count'],
    layout: {
      visibility: vis,
      'text-field': ['get', 'point_count_abbreviated'],
      'text-font': ['Noto Sans Medium'],
      'text-size': 11,
      'text-allow-overlap': true,
    },
    paint: { 'text-color': '#FFFFFF' },
  });
  map.addLayer({
    id: 'bike-docks',
    type: 'symbol',
    source: BIKE_DOCKS_SOURCE,
    filter: ['!', ['has', 'point_count']],
    layout: {
      visibility: vis,
      'icon-image': MARKER_IMAGES.bikeDock,
      'icon-allow-overlap': true,
      // The number of bikes beside the marker once there is room.
      'text-field': ['to-string', ['coalesce', ['get', 'bikes'], '?']],
      'text-font': ['Noto Sans Medium'],
      'text-size': 11,
      'text-offset': [1.3, 0],
      'text-anchor': 'left',
      'text-optional': true,
    },
    paint: {
      // No bike to rent (or not renting): dimmed, never shown as available.
      'icon-opacity': [
        'case',
        ['all', ['==', ['get', 'is_renting'], true], ['>', ['coalesce', ['get', 'bikes'], 0], 0]],
        1,
        0.45,
      ],
      'text-color': interfaceColors.foreground,
      'text-halo-color': '#FFFFFF',
      'text-halo-width': 1.5,
    },
  });

  const abort = new AbortController();
  const load = async () => {
    try {
      const res = await fetch('/api/bikes/stations', { signal: abort.signal });
      if (!res.ok) return;
      const body = (await res.json()) as BikeDocksData & { type: string };
      map.getSource<GeoJSONSource>(BIKE_DOCKS_SOURCE)?.setData(body as unknown as GeoJSON.GeoJSON);
      onData(body);
    } catch {
      // Keep the last docks; the panel shows how old they are.
    }
  };
  void load();
  const timer = setInterval(() => void load(), REFRESH_MS);

  map.on('click', 'bike-docks', (e) => {
    const f = e.features?.[0];
    if (!f) return;
    const p = f.properties as Record<string, unknown>;
    const coords = (f.geometry as unknown as { coordinates: [number, number] }).coordinates;
    onSelect(
      {
        station_id: String(p['station_id']),
        name: typeof p['name'] === 'string' ? p['name'] : null,
        bikes: typeof p['bikes'] === 'number' ? p['bikes'] : null,
        ebikes: typeof p['ebikes'] === 'number' ? p['ebikes'] : null,
        docks: typeof p['docks'] === 'number' ? p['docks'] : null,
        is_renting: typeof p['is_renting'] === 'boolean' ? p['is_renting'] : null,
        is_returning: typeof p['is_returning'] === 'boolean' ? p['is_returning'] : null,
        last_reported: typeof p['last_reported'] === 'string' ? p['last_reported'] : null,
      },
      coords,
    );
  });
  // A cluster opens up: zoom in on it.
  map.on('click', 'bike-dock-clusters', (e) => {
    const f = e.features?.[0];
    if (!f) return;
    map.easeTo({
      center: (f.geometry as unknown as { coordinates: [number, number] }).coordinates,
      zoom: map.getZoom() + 2,
    });
  });
  for (const id of ['bike-docks', 'bike-dock-clusters']) {
    map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', id, () => (map.getCanvas().style.cursor = ''));
  }
  return () => {
    abort.abort();
    clearInterval(timer);
  };
}
