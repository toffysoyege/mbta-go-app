// The selected place, station, vehicle, or dock: a dark ring with a white edge
// around it, drawn above everything, so it stands out without new colors.

import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { interfaceColors } from '../theme';

export const SELECTION_SOURCE = 'selection';

export function addSelectionLayer(map: MapLibreMap): void {
  map.addSource(SELECTION_SOURCE, {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  map.addLayer({
    id: 'selection-ring',
    type: 'circle',
    source: SELECTION_SOURCE,
    paint: {
      'circle-radius': 17,
      'circle-color': 'rgba(0,0,0,0)',
      'circle-stroke-color': interfaceColors.foreground,
      'circle-stroke-width': 3,
      'circle-pitch-alignment': 'map',
    },
  });
  map.addLayer({
    id: 'selection-ring-edge',
    type: 'circle',
    source: SELECTION_SOURCE,
    paint: {
      'circle-radius': 20,
      'circle-color': 'rgba(0,0,0,0)',
      'circle-stroke-color': '#FFFFFF',
      'circle-stroke-width': 2,
    },
  });
}

export function setSelectionPoint(map: MapLibreMap, at: [number, number] | null): void {
  map.getSource<GeoJSONSource>(SELECTION_SOURCE)?.setData({
    type: 'FeatureCollection',
    features: at
      ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: at }, properties: {} }]
      : [],
  });
}
