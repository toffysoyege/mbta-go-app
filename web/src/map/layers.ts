// Which map layers the rider shows (Layers menu). Each group lists the map
// layers it turns on and off; the choice is remembered in this browser only.
// Parking has no data source yet (no live or static garage data in the MVP,
// SPEC "Drive and park"), so its toggle is shown but cannot be turned on.

import type { Map as MapLibreMap } from 'maplibre-gl';

export type LayerGroup = 'trains' | 'buses' | 'stations' | 'bikes' | 'parking' | 'places';
export type LayerVisibility = Record<LayerGroup, boolean>;

export const LAYER_GROUPS: { id: LayerGroup; label: string }[] = [
  { id: 'trains', label: 'Trains' },
  { id: 'buses', label: 'Buses' },
  { id: 'stations', label: 'Stations' },
  { id: 'bikes', label: 'Bluebikes' },
  { id: 'parking', label: 'Parking' },
  { id: 'places', label: 'Places' },
];

/** Bluebikes docks start hidden: 595 of them would crowd the city view. */
export const DEFAULT_LAYERS: LayerVisibility = {
  trains: true,
  buses: true,
  stations: true,
  bikes: false,
  parking: false,
  places: true,
};

/** Map layer ids per group. Vehicle groups are filtered in vehicles.ts instead. */
export const GROUP_LAYERS: Record<LayerGroup, string[]> = {
  trains: [],
  buses: [
    'bus-lines',
    'bus-line-labels',
    'vehicle-bus-dots',
    'vehicle-bus-clusters',
    'vehicle-bus-cluster-count',
  ],
  stations: ['stations', 'station-labels', 'station-alerts'],
  bikes: ['bike-docks', 'bike-dock-clusters', 'bike-dock-cluster-count'],
  parking: [],
  places: ['place-pins', 'place-clusters', 'place-cluster-count'],
};

const KEY = 'mapLayers';

export function loadLayers(): LayerVisibility {
  try {
    const saved = JSON.parse(
      localStorage.getItem(KEY) ?? 'null',
    ) as Partial<LayerVisibility> | null;
    return { ...DEFAULT_LAYERS, ...(saved ?? {}), parking: false };
  } catch {
    return DEFAULT_LAYERS;
  }
}

export function saveLayers(v: LayerVisibility): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // Private windows may refuse storage; the choice then lasts this visit.
  }
}

/** Shows or hides each group's map layers that exist on the map now. */
export function applyLayers(map: MapLibreMap, v: LayerVisibility): void {
  for (const [group, ids] of Object.entries(GROUP_LAYERS) as [LayerGroup, string[]][]) {
    for (const id of ids) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', v[group] ? 'visible' : 'none');
    }
  }
}
