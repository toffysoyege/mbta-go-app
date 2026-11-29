import { describe, expect, it } from 'vitest';
import {
  BUS_LINES_MIN_ZOOM,
  lineColor,
  networkFade,
  prepareStations,
  transitLayers,
} from './transit-layers';

const byId = Object.fromEntries(transitLayers().map((l) => [l.id, l]));

describe('transit layers (SPEC 8, 9)', () => {
  it('dashes buses but not the Silver Line, and draws rail solid on top', () => {
    const bus = byId['bus-lines'];
    const rail = byId['rail-lines'];
    expect(bus && 'filter' in bus ? bus.filter : null).toEqual([
      'all',
      ['==', ['get', 'route_type'], 3],
      ['!=', ['get', 'route_color'], '7C878E'],
    ]);
    expect(bus?.type === 'line' ? bus.paint?.['line-dasharray'] : null).toEqual([2, 1.5]);
    expect(rail?.type === 'line' ? rail.paint?.['line-dasharray'] : 'x').toBeUndefined();
    const order = transitLayers().map((l) => l.id);
    expect(order.indexOf('bus-lines')).toBeLessThan(order.indexOf('rail-lines'));
    expect(order.slice(-2)).toEqual(['stations', 'station-labels']);
  });

  it('keeps a constant line thickness at every zoom', () => {
    for (const id of ['bus-lines', 'rail-lines']) {
      const layer = byId[id];
      expect(layer?.type === 'line' ? typeof layer.paint?.['line-width'] : null, id).toBe('number');
    }
  });

  it("uses the feed's own route_color, and a neutral gray when the feed gives none", () => {
    expect(lineColor).toEqual([
      'case',
      ['has', 'route_color'],
      ['concat', '#', ['get', 'route_color']],
      '#737373',
    ]);
  });

  it('draws bus lines only from street level, rail at every zoom', () => {
    expect(byId['bus-lines']?.minzoom).toBe(BUS_LINES_MIN_ZOOM);
    expect(byId['rail-lines']?.minzoom).toBeUndefined();
  });

  it('fades the whole network while a trip option is open, and restores it', () => {
    const faded = networkFade(true);
    expect([...new Set(faded.map(([layer]) => layer))].sort()).toEqual(
      ['bus-line-labels', 'bus-lines', 'rail-lines', 'station-labels', 'stations'].sort(),
    );
    // The prototype dims everything but the trip to 30%.
    for (const [, , v] of faded) expect(v).toBeLessThanOrEqual(0.3);
    for (const [, , v] of networkFade(false)) expect(v).toBe(1);
  });

  it('marks transfer stations (more than one line color) and terminals', () => {
    const station = (stop_name: string, colors: string[]) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [0, 0] },
      properties: { stop_name, routes: colors.map((route_color) => ({ route_color })) },
    });
    const out = prepareStations({
      type: 'FeatureCollection',
      features: [
        station('Park Street', ['DA291C', '00843D', '00843D']),
        station('Kenmore', ['00843D', '00843D', '00843D']),
        station('Alewife', ['DA291C']),
      ],
    }) as unknown as { features: { properties: { transfer: boolean; terminal: boolean } }[] };
    expect(out.features.map((f) => [f.properties.transfer, f.properties.terminal])).toEqual([
      [true, false],
      [false, false],
      [false, true],
    ]);
  });

  it('labels bus lines with their route number from street level, on a pill in the route color', () => {
    const l = byId['bus-line-labels'];
    expect(l?.type).toBe('symbol');
    expect(l?.minzoom).toBe(BUS_LINES_MIN_ZOOM);
    if (l?.type !== 'symbol') return;
    expect(l.layout?.['text-field']).toEqual(['get', 'route_short_name']);
    expect(l.layout?.['symbol-placement']).toBe('line');
    expect(l.filter).toEqual([
      'all',
      ['==', ['get', 'route_type'], 3],
      ['has', 'route_short_name'],
    ]);
    // Silver Line numbers on gray with white text; buses on yellow with dark text.
    expect(l.layout?.['icon-image']).toEqual([
      'case',
      ['==', ['get', 'route_color'], '7C878E'],
      'label-pill-silver',
      'label-pill-bus',
    ]);
    expect(l.paint?.['text-color']).toEqual([
      'case',
      ['==', ['get', 'route_color'], '7C878E'],
      '#FFFFFF',
      '#171717',
    ]);
  });
});
