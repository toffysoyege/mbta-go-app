import { describe, expect, it } from 'vitest';
import type { PlanLeg } from '../api';
import { alternativesPaint, routeData, routeIdsOf, routeStopsData } from './route-layer';

const place = (name: string | null, lon: number) => ({
  name,
  lon,
  lat: 42.35,
  stop_id: null,
  parent_station: null,
  platform_code: null,
});
const leg = (transit: boolean, route: string | null, from: string, to: string): PlanLeg =>
  ({
    mode: transit ? 'SUBWAY' : 'WALK',
    transit,
    route_id: route,
    route_color: route === 'Red' ? 'DA291C' : route ? '00843D' : null,
    from: place(from, -71.07),
    to: place(to, -71.06),
  }) as PlanLeg;

// Copley to Harvard: walk, Green Line to Park Street, walk, Red Line.
const legs = [
  leg(false, null, 'Start', 'Copley'),
  leg(true, 'Green-E', 'Copley', 'Park Street'),
  leg(false, null, 'Park Street', 'Park Street'),
  leg(true, 'Red', 'Park Street', 'Harvard'),
];

describe('the open trip on the map', () => {
  it("marks every ride's boarding and exit stop in its line color", () => {
    const data = routeStopsData(legs) as { features: { properties: Record<string, unknown> }[] };
    expect(data.features.map((f) => f.properties['color'])).toEqual([
      '#00843D',
      '#00843D',
      '#DA291C',
      '#DA291C',
    ]);
  });

  it('labels a transfer stop once', () => {
    const data = routeStopsData(legs) as { features: { properties: Record<string, unknown> }[] };
    expect(data.features.map((f) => f.properties['name'] ?? null)).toEqual([
      'Copley',
      'Park Street',
      null,
      'Harvard',
    ]);
  });

  it("lists the rides' routes once each, and none without a trip", () => {
    expect(routeIdsOf(legs)).toEqual(['Green-E', 'Red']);
    expect(routeIdsOf([legs[0] as PlanLeg])).toEqual([]);
    expect(routeIdsOf(null)).toBeNull();
  });

  it('draws a Bluebikes ride dashed in Bluebikes blue, not as a walk, and marks its docks', () => {
    const bike = {
      ...leg(false, null, 'Harvard Sq dock', 'Central Sq dock'),
      mode: 'BICYCLE',
      rented_bike: true,
      geometry: '_p~iF~ps|U_ulLnnqC',
    } as PlanLeg;
    const data = routeData([bike]) as { features: { properties: Record<string, unknown> }[] };
    expect(data.features[0]?.properties).toEqual({ walk: false, bike: true, color: '#0EA5E9' });
    const stops = routeStopsData([bike]) as { features: { properties: Record<string, unknown> }[] };
    expect(stops.features.map((f) => f.properties['name'])).toEqual([
      'Harvard Sq dock',
      'Central Sq dock',
    ]);
  });
});

describe('the other trip options', () => {
  it('are wide enough to compare while none is open, and step back once one is', () => {
    const comparing = alternativesPaint(false);
    const open = alternativesPaint(true);
    expect(open['line-width']).toBeLessThan(comparing['line-width']);
    expect(open['line-opacity']).toBeLessThan(comparing['line-opacity']);
    // Neutral gray either way: the line colors stay the only strong color.
    expect(comparing['line-color']).toBe('#737373');
    expect(open['line-color']).toBe('#737373');
  });
});
