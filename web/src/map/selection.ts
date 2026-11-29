// The selected place, station, vehicle, or dock is the selection point. For a
// station, vehicle, or dock it is a dark ring with a white edge, drawn above
// everything, so it stands out without new colors; a selected place is a
// larger dark-edged pin instead (MapView.tsx), so the ring skips it.

import type { FilterSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { interfaceColors } from '../theme';

export const SELECTION_SOURCE = 'selection';
const NOT_PLACE: FilterSpecification = ['!=', ['get', 'kind'], 'place'];

export function addSelectionLayer(map: MapLibreMap): void {
  map.addSource(SELECTION_SOURCE, {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  map.addLayer({
    id: 'selection-ring',
    type: 'circle',
    source: SELECTION_SOURCE,
    filter: NOT_PLACE,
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
    filter: NOT_PLACE,
    paint: {
      'circle-radius': 20,
      'circle-color': 'rgba(0,0,0,0)',
      'circle-stroke-color': '#FFFFFF',
      'circle-stroke-width': 2,
    },
  });
}

export function setSelectionPoint(
  map: MapLibreMap,
  at: [number, number] | null,
  kind: 'place' | 'other' = 'other',
): void {
  map.getSource<GeoJSONSource>(SELECTION_SOURCE)?.setData({
    type: 'FeatureCollection',
    features: at
      ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: at }, properties: { kind } }]
      : [],
  });
}
