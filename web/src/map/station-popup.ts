// PLAN 6.5 (MVP acceptance, "Stations and routes"): tapping a station shows
// its name and the subway and light rail lines there, in their colors, in the
// GTFS route order (so Green Line B, C, D, E come together). Since the frontend
// refinement the info panel shows them (InfoPanel.tsx), not a map popup.

import type { Map as MapLibreMap } from 'maplibre-gl';

export interface StationRoute {
  route_id: string;
  route_color: string | null;
  route_sort_order: number | null;
}

/** A rider's name for an MBTA rapid transit route id. */
export function routeLabel(routeId: string): string {
  const green = /^Green-([A-Z])$/.exec(routeId);
  if (green) return `Green Line ${green[1] ?? ''}`;
  if (routeId === 'Mattapan') return 'Mattapan Trolley';
  if (['Red', 'Orange', 'Blue'].includes(routeId)) return `${routeId} Line`;
  return routeId;
}

/**
 * The station's routes from a map feature. MapLibre hands nested properties
 * back as JSON text, so both forms are read; anything malformed gives none.
 */
export function stationRoutes(raw: unknown): StationRoute[] {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (r): r is StationRoute =>
        typeof r === 'object' && r !== null && typeof (r as StationRoute).route_id === 'string',
    )
    .sort(
      (a, b) =>
        (a.route_sort_order ?? Number.MAX_SAFE_INTEGER) -
          (b.route_sort_order ?? Number.MAX_SAFE_INTEGER) || a.route_id.localeCompare(b.route_id),
    );
}

export interface SelectedStation {
  stop_id: string;
  name: string;
  routes: StationRoute[];
  at: [number, number];
}

/** Wires taps on the stations layer to the info panel (it shows the name and lines). */
export function attachStationSelect(
  map: MapLibreMap,
  onSelect: (s: SelectedStation) => void,
  layerId = 'stations',
): void {
  map.on('click', layerId, (e) => {
    const f = e.features?.[0];
    if (!f || f.geometry.type !== 'Point') return;
    const [lon = 0, lat = 0] = f.geometry.coordinates;
    onSelect({
      stop_id: String(f.properties['stop_id'] ?? ''),
      name: String(f.properties['stop_name'] ?? 'Station'),
      routes: stationRoutes(f.properties['routes']),
      at: [lon, lat],
    });
  });
  map.on('mouseenter', layerId, () => {
    map.getCanvas().style.cursor = 'pointer';
  });
  map.on('mouseleave', layerId, () => {
    map.getCanvas().style.cursor = '';
  });
}
