// Route lines and stations on the map (PLAN 2.4), from /api/map/lines and
// /api/map/stations. Line colors are the MBTA's own GTFS route_color (SPEC 9:
// keep the exact line colors). Buses are dashed; the Silver Line is solid.
// Lines keep a constant thickness at every zoom (SPEC 8). Bus lines appear only
// from street level (BUS_LINES_MIN_ZOOM), so the city view reads as the subway.

import type {
  ExpressionSpecification,
  GeoJSONSourceSpecification,
  LayerSpecification,
  Map as MapLibreMap,
} from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import { MARKER_IMAGES } from './marker-icons';
import { interfaceColors, transitColors } from '../theme';

export const LINES_SOURCE = 'transit-lines';
export const STATIONS_SOURCE = 'transit-stations';

const SILVER = transitColors.silver.slice(1);

/**
 * End-of-line stations, labelled on the map as in the prototype (it labels
 * each line's terminals). Names as in GTFS stops.txt.
 */
export const TERMINALS = new Set([
  'Alewife',
  'Ashmont',
  'Braintree',
  'Mattapan',
  'Oak Grove',
  'Forest Hills',
  'Wonderland',
  'Bowdoin',
  'Medford/Tufts',
  'Union Square',
  'Heath Street',
  'Boston College',
  'Cleveland Circle',
  'Riverside',
]);

interface StationProps {
  stop_name?: string;
  routes?: { route_color?: string | null }[];
}

/**
 * Adds the flags the station style needs: transfer (lines of more than one
 * color meet there, like Park Street; Kenmore's Green branches do not count)
 * and terminal.
 */
export function prepareStations(
  data: GeoJSONSourceSpecification['data'],
): GeoJSONSourceSpecification['data'] {
  if (typeof data === 'string' || data.type !== 'FeatureCollection') return data;
  const fc = data as FeatureCollection;
  return {
    ...fc,
    features: fc.features.map((f) => {
      const p = (f.properties ?? {}) as StationProps;
      const colors = new Set((p.routes ?? []).map((r) => r.route_color ?? ''));
      return {
        ...f,
        properties: {
          ...f.properties,
          transfer: colors.size > 1,
          terminal: TERMINALS.has(p.stop_name ?? ''),
        },
      };
    }),
  };
}

/** Bus lines are drawn from this zoom in; a trip's own bus leg is drawn at any zoom. */
export const BUS_LINES_MIN_ZOOM = 14;

/**
 * Bus route numbers (GTFS route_short_name: "1", "39", "SL1") sit on a pill in
 * the route's color: bus yellow with dark text, the Silver Line gray with
 * white text. isSilver says whether the feature is a Silver Line route.
 */
export function routeNumberPill(isSilver: ExpressionSpecification): ExpressionSpecification {
  return ['case', isSilver, MARKER_IMAGES.pillSilver, MARKER_IMAGES.pillBus];
}
export function routeNumberColor(isSilver: ExpressionSpecification): ExpressionSpecification {
  return ['case', isSilver, '#FFFFFF', interfaceColors.foreground];
}
const lineIsSilver: ExpressionSpecification = ['==', ['get', 'route_color'], SILVER];

/** route_color from GTFS, or muted gray when the feed gives none (never a guessed line color). */
export const lineColor: ExpressionSpecification = [
  'case',
  ['has', 'route_color'],
  ['concat', '#', ['get', 'route_color']],
  interfaceColors['muted-foreground'],
];

const isBus: ExpressionSpecification = [
  'all',
  ['==', ['get', 'route_type'], 3],
  ['!=', ['get', 'route_color'], SILVER],
];

export function transitLayers(): LayerSpecification[] {
  return [
    {
      id: 'bus-lines',
      type: 'line',
      source: LINES_SOURCE,
      filter: isBus,
      minzoom: BUS_LINES_MIN_ZOOM,
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': lineColor, 'line-width': 2, 'line-dasharray': [2, 1.5] },
    },
    {
      id: 'rail-lines',
      type: 'line',
      source: LINES_SOURCE,
      filter: ['!', isBus],
      layout: {
        'line-cap': 'round',
        'line-join': 'round',
        // Draw lines in the MBTA's own order, so Red sits above Mattapan and so on.
        'line-sort-key': ['coalesce', ['get', 'route_sort_order'], 0],
      },
      paint: { 'line-color': lineColor, 'line-width': 4 },
    },
    {
      // The route number along each bus line, upright, every ~300 px, from the
      // zoom where bus lines appear (the Silver Line too, at the same zoom).
      id: 'bus-line-labels',
      type: 'symbol',
      source: LINES_SOURCE,
      filter: ['all', ['==', ['get', 'route_type'], 3], ['has', 'route_short_name']],
      minzoom: BUS_LINES_MIN_ZOOM,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 300,
        'text-field': ['get', 'route_short_name'],
        'text-font': ['Noto Sans Medium'],
        'text-size': 11,
        'text-rotation-alignment': 'viewport',
        'text-keep-upright': true,
        'icon-image': routeNumberPill(lineIsSilver),
        'icon-rotation-alignment': 'viewport',
        'icon-text-fit': 'both',
        'icon-text-fit-padding': [1, 4, 1, 4],
      },
      paint: { 'text-color': routeNumberColor(lineIsSilver) },
    },
    {
      id: 'stations',
      type: 'circle',
      source: STATIONS_SOURCE,
      paint: {
        // The prototype's stations: transfer stations larger, with a heavier ring.
        'circle-radius': ['case', ['get', 'transfer'], 7, 4.5],
        'circle-color': interfaceColors.card,
        'circle-stroke-color': interfaceColors.foreground,
        'circle-stroke-width': ['case', ['get', 'transfer'], 2.5, 1.6],
        // Keep station dots the same size on screen at any pitch.
        'circle-pitch-scale': 'viewport',
      },
    },
    {
      // Terminal names on a white pill, placed where they fit.
      id: 'station-labels',
      type: 'symbol',
      source: STATIONS_SOURCE,
      filter: ['==', ['get', 'terminal'], true],
      layout: {
        'text-field': ['get', 'stop_name'],
        'text-font': ['Noto Sans Medium'],
        'text-size': 13,
        'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
        'text-radial-offset': 1.1,
        'icon-image': MARKER_IMAGES.pill,
        'icon-text-fit': 'both',
        'icon-text-fit-padding': [2, 5, 2, 5],
      },
      paint: { 'text-color': interfaceColors.foreground },
    },
  ];
}

/**
 * Focus on an open trip option: the rest of the network fades so the trip's
 * own path stands out. Returns [layer, paint property, value] for each change.
 */
type FadeProp =
  'line-opacity' | 'circle-opacity' | 'circle-stroke-opacity' | 'text-opacity' | 'icon-opacity';

export function networkFade(faded: boolean): [string, FadeProp, number][] {
  return [
    // The prototype dims the network to 30% behind a planned trip.
    ['rail-lines', 'line-opacity', faded ? 0.3 : 1],
    ['bus-lines', 'line-opacity', faded ? 0.2 : 1],
    ['stations', 'circle-opacity', faded ? 0.3 : 1],
    ['stations', 'circle-stroke-opacity', faded ? 0.3 : 1],
    ['station-labels', 'text-opacity', faded ? 0.3 : 1],
    ['bus-line-labels', 'text-opacity', faded ? 0.2 : 1],
    ['bus-line-labels', 'icon-opacity', faded ? 0.2 : 1],
    ['station-labels', 'icon-opacity', faded ? 0.3 : 1],
  ];
}

export function setNetworkFaded(map: MapLibreMap, faded: boolean): void {
  for (const [layer, prop, value] of networkFade(faded)) {
    // The layers are missing when the lines failed to load ("Route lines unavailable").
    if (map.getLayer(layer)) map.setPaintProperty(layer, prop, value);
  }
}
