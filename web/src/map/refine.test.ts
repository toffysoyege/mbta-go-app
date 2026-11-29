// Frontend refinement: layer choices, one selection at a time, and alerts
// matched to routes and stations.

import { beforeEach, describe, expect, it } from 'vitest';
import { sameSelection } from '../info/selection';
import { alertsFor, type ServiceAlert } from './alert-badges';
import { applyLayers, DEFAULT_LAYERS, GROUP_LAYERS, loadLayers, saveLayers } from './layers';

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  globalThis.localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  } as unknown as Storage;
});

describe('map layers', () => {
  it('starts from the defaults, remembers a choice, and never turns Parking on', () => {
    expect(loadLayers()).toEqual(DEFAULT_LAYERS);
    saveLayers({ ...DEFAULT_LAYERS, buses: false, parking: true });
    expect(loadLayers()).toMatchObject({ buses: false, trains: true, parking: false });
  });

  it("shows or hides each group's layers that exist on the map", () => {
    const set: Record<string, string> = {};
    const map = {
      getLayer: (id: string) => (id === 'stations' || id === 'bus-lines' ? {} : undefined),
      setLayoutProperty: (id: string, _p: string, v: string) => void (set[id] = v),
    };
    applyLayers(map as never, { ...DEFAULT_LAYERS, stations: false });
    expect(set).toEqual({ stations: 'none', 'bus-lines': 'visible' });
    expect(GROUP_LAYERS.parking).toEqual([]);
    // Lone-bus dots and bus bubbles turn off with Buses, like the bus cars.
    expect(GROUP_LAYERS.buses).toEqual(
      expect.arrayContaining(['vehicle-bus-dots', 'vehicle-bus-clusters']),
    );
  });
});

describe('selection', () => {
  it('treats the same place, station, vehicle, or dock as the same selection', () => {
    expect(sameSelection({ kind: 'place', id: 'a' }, { kind: 'place', id: 'a', name: 'A' })).toBe(
      true,
    );
    expect(sameSelection({ kind: 'place', id: 'a' }, { kind: 'place', id: 'b' })).toBe(false);
    expect(sameSelection({ kind: 'vehicle', vehicleId: 'v' }, { kind: 'place', id: 'v' })).toBe(
      false,
    );
    expect(sameSelection(null, null)).toBe(true);
    expect(sameSelection(null, { kind: 'vehicle', vehicleId: 'v' })).toBe(false);
  });
});

describe('alertsFor', () => {
  const a = (id: string, routes: string[], stations: string[]): ServiceAlert => ({
    alert_id: id,
    effect: 'DELAY',
    severity: 5,
    header: id,
    description: null,
    url: null,
    updated_at: null,
    received_at: '2026-11-28T00:00:00Z',
    routes,
    stations,
  });
  const all = [a('red', ['Red'], []), a('park', [], ['place-pktrm']), a('bus', ['1'], [])];

  it('finds alerts by route and by station', () => {
    expect(alertsFor(all, { routes: ['Red'] }).map((x) => x.alert_id)).toEqual(['red']);
    expect(
      alertsFor(all, { station: 'place-pktrm', routes: ['Red'] }).map((x) => x.alert_id),
    ).toEqual(['red', 'park']);
    expect(alertsFor(all, { routes: [] })).toEqual([]);
  });
});
