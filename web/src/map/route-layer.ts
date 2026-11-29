// The open trip option on the map (PLAN 4.5b): rides in their line color,
// walking dotted in #171717 (SPEC 9 "Walk, dotted"), at a constant width.
// Rides get a white casing so they stand out over the faded network, and each
// ride's boarding and exit stops are marked in its line color.

import type { GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import type { PlanLeg } from '../api';
import { interfaceColors, markerColors } from '../theme';
import { MARKER_IMAGES } from './marker-icons';
import { decodePolyline } from './polyline';

export const ROUTE_SOURCE = 'trip-route';
export const ROUTE_STOPS_SOURCE = 'trip-route-stops';

/** Boarding and exit stops of each ride, for the stop markers. */
export function routeStopsData(legs: PlanLeg[] | null): GeoJSONSourceSpecification['data'] {
  // A transfer stop ends one ride and starts the next: mark both, but label
  // the name once.
  const labelled = new Set<string>();
  return {
    type: 'FeatureCollection',
    features: (legs ?? [])
      .filter((l) => l.transit || l.rented_bike)
      .flatMap((l) =>
        [l.from, l.to].map((at) => {
          const first = at.name !== null && !labelled.has(at.name);
          if (at.name) labelled.add(at.name);
          return {
            type: 'Feature' as const,
            geometry: { type: 'Point' as const, coordinates: [at.lon, at.lat] },
            properties: {
              ...(first ? { name: at.name } : {}),
              color: l.rented_bike
                ? markerColors.bluebikes
                : l.route_color
                  ? `#${l.route_color}`
                  : interfaceColors['muted-foreground'],
            },
          };
        }),
      ),
  };
}

/** The routes of an open trip option's rides, for its vehicles (PLAN 6.7). */
export function routeIdsOf(legs: PlanLeg[] | null): string[] | null {
  if (!legs) return null;
  return [...new Set(legs.flatMap((l) => (l.transit && l.route_id ? [l.route_id] : [])))];
}

export function routeData(legs: PlanLeg[] | null): GeoJSONSourceSpecification['data'] {
  return {
    type: 'FeatureCollection',
    features: (legs ?? [])
      .filter((l) => l.geometry)
      .map((l, i) => ({
        type: 'Feature' as const,
        id: i,
        geometry: { type: 'LineString' as const, coordinates: decodePolyline(l.geometry ?? '') },
        properties: {
          walk: !l.transit && !l.rented_bike,
          // A Bluebikes ride: dashed in the Bluebikes blue (SPEC 9, the prototype).
          bike: l.rented_bike === true,
          color: l.rented_bike
            ? markerColors.bluebikes
            : l.transit && l.route_color
              ? `#${l.route_color}`
              : interfaceColors['muted-foreground'],
        },
      })),
  };
}

export function routeLayers(): LayerSpecification[] {
  return [
    {
      id: 'trip-route-casing',
      type: 'line',
      source: ROUTE_SOURCE,
      filter: ['all', ['!', ['get', 'walk']], ['!', ['get', 'bike']]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      // The prototype's ride: 9 px in the line color on a 15 px white casing.
      paint: { 'line-color': '#FFFFFF', 'line-width': 15 },
    },
    {
      id: 'trip-route-ride',
      type: 'line',
      source: ROUTE_SOURCE,
      filter: ['all', ['!', ['get', 'walk']], ['!', ['get', 'bike']]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': 9,
      },
    },
    {
      id: 'trip-route-bike-casing',
      type: 'line',
      source: ROUTE_SOURCE,
      filter: ['get', 'bike'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#FFFFFF', 'line-width': 9 },
    },
    {
      id: 'trip-route-bike',
      type: 'line',
      source: ROUTE_SOURCE,
      filter: ['get', 'bike'],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': markerColors.bluebikes,
        'line-width': 5,
        'line-dasharray': [1.8, 1],
      },
    },
    {
      id: 'trip-route-walk',
      type: 'line',
      source: ROUTE_SOURCE,
      filter: ['get', 'walk'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': markerColors.walk,
        'line-width': 4,
        'line-dasharray': [0.1, 2],
      },
    },
    {
      id: 'trip-route-stops',
      type: 'circle',
      source: ROUTE_STOPS_SOURCE,
      paint: {
        'circle-radius': 5,
        'circle-color': '#FFFFFF',
        'circle-stroke-color': ['get', 'color'],
        'circle-stroke-width': 3,
        'circle-pitch-scale': 'viewport',
      },
    },
    {
      // Boarding and exit stop names on a white pill with a dark edge
      // (the prototype's "strong" labels for the trip's stops).
      id: 'trip-route-stop-labels',
      type: 'symbol',
      source: ROUTE_STOPS_SOURCE,
      filter: ['has', 'name'],
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Medium'],
        'text-size': 15,
        'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
        'text-radial-offset': 1.2,
        'icon-image': MARKER_IMAGES.pillStrong,
        'icon-text-fit': 'both',
        'icon-text-fit-padding': [3, 6, 3, 6],
      },
      paint: { 'text-color': interfaceColors.foreground },
    },
  ];
}

/**
 * The other trip options, drawn under the network. While comparing (none open)
 * they are the choices, so they are wide enough to follow; once one is open
 * they step back, thin and faint, so the open route is the only strong line.
 */
export function alternativesPaint(routeOpen: boolean): {
  'line-color': string;
  'line-width': number;
  'line-opacity': number;
} {
  return {
    'line-color': interfaceColors['muted-foreground'],
    'line-width': routeOpen ? 3 : 6,
    'line-opacity': routeOpen ? 0.35 : 0.5,
  };
}
