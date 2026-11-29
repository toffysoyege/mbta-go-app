import { describe, expect, it } from 'vitest';
import { routeLabel, stationRoutes } from './station-popup';

describe('station popup (6.5)', () => {
  it('names rapid transit routes the way riders say them', () => {
    expect(
      ['Red', 'Orange', 'Blue', 'Mattapan', 'Green-B', 'Green-E', '1'].map(routeLabel),
    ).toEqual([
      'Red Line',
      'Orange Line',
      'Blue Line',
      'Mattapan Trolley',
      'Green Line B',
      'Green Line E',
      '1',
    ]);
  });

  it('reads routes from JSON text or an array, in GTFS order, and nothing from junk', () => {
    const routes = [
      { route_id: 'Green-D', route_color: '00843D', route_sort_order: 10035 },
      { route_id: 'Red', route_color: 'DA291C', route_sort_order: 10010 },
      { route_id: 'Green-B', route_color: '00843D', route_sort_order: 10032 },
    ];
    const order = ['Red', 'Green-B', 'Green-D'];
    expect(stationRoutes(JSON.stringify(routes)).map((r) => r.route_id)).toEqual(order);
    expect(stationRoutes(routes).map((r) => r.route_id)).toEqual(order);
    expect(stationRoutes('not json')).toEqual([]);
    expect(stationRoutes({ route_id: 'Red' })).toEqual([]);
    expect(stationRoutes([null, 3, { route_id: 'Blue' }]).map((r) => r.route_id)).toEqual(['Blue']);
  });
});
