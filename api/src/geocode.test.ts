import { describe, expect, it } from 'vitest';
import { tempDir } from '../../workers/src/gtfs/fixtures.js';
import { buildApp } from './app.js';
import {
  assertAllowedGeocoder,
  GEOCODER_UNAVAILABLE,
  geocoderFromEnv,
  GeocoderUnavailableError,
  nominatimGeocoder,
  photonGeocoder,
} from './geocode.js';

const capture = (body: unknown, status = 200) => {
  const urls: string[] = [];
  const fetchFn = (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { urls, fetchFn };
};

describe('the public Nominatim server', () => {
  it('is refused, however it is spelled', () => {
    for (const url of [
      'https://nominatim.openstreetmap.org',
      'https://NOMINATIM.openstreetmap.org/search',
      'http://a.nominatim.openstreetmap.org',
    ]) {
      expect(() => assertAllowedGeocoder(url)).toThrow(/public Nominatim server/);
      expect(() => nominatimGeocoder(url)).toThrow(/public Nominatim server/);
    }
    expect(() =>
      geocoderFromEnv({ GEOCODER_URL: 'https://nominatim.openstreetmap.org' }),
    ).toThrow();
    expect(() => assertAllowedGeocoder('http://127.0.0.1:8088')).not.toThrow();
  });
});

describe('nominatimGeocoder', () => {
  it('searches inside the MBTA area and reads the results', async () => {
    const { urls, fetchFn } = capture([
      { display_name: '1 Main Street, Cambridge, MA', lat: '42.3625', lon: '-71.0843' },
      { display_name: 'broken', lat: 'x', lon: 'y' },
    ]);
    const r = await nominatimGeocoder('http://geo:8080/', fetchFn)('1 Main St Cambridge');
    expect(r).toEqual([{ name: '1 Main Street, Cambridge, MA', lon: -71.0843, lat: 42.3625 }]);
    const u = new URL(urls[0] ?? '');
    expect(u.origin + u.pathname).toBe('http://geo:8080/search');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      q: '1 Main St Cambridge',
      format: 'jsonv2',
      limit: '5',
      viewbox: '-71.33,42.62,-70.81,42.08',
      bounded: '1',
      countrycodes: 'us',
    });
  });

  it('reports an unreachable or failing geocoder as unavailable', async () => {
    await expect(nominatimGeocoder('http://geo', capture({}, 500).fetchFn)('x')).rejects.toThrow(
      GeocoderUnavailableError,
    );
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(nominatimGeocoder('http://geo', down)('x')).rejects.toThrow(
      GeocoderUnavailableError,
    );
  });
});

describe('photonGeocoder', () => {
  it('builds names from Photon properties and limits to the MBTA box', async () => {
    const { urls, fetchFn } = capture({
      features: [
        {
          geometry: { coordinates: [-71.0843, 42.3625] },
          properties: {
            housenumber: '1',
            street: 'Main Street',
            city: 'Cambridge',
            state: 'Massachusetts',
          },
        },
      ],
    });
    const r = await photonGeocoder('http://photon:2322', fetchFn)('1 Main St');
    expect(r).toEqual([
      { name: '1 Main Street, Cambridge, Massachusetts', lon: -71.0843, lat: 42.3625 },
    ]);
    expect(new URL(urls[0] ?? '').searchParams.get('bbox')).toBe('-71.33,42.08,-70.81,42.62');
  });
});

describe('POST /api/geocode', () => {
  it('answers with results, and says address search is unavailable when off or down', async () => {
    let mode: 'ok' | 'down' = 'ok';
    const on = await buildApp({
      tilesDir: await tempDir(),
      geocode: async () => {
        if (mode === 'down') throw new GeocoderUnavailableError('down');
        return [{ name: '1 Main Street, Cambridge, MA', lon: -71.0843, lat: 42.3625 }];
      },
    });
    const post = (app: typeof on, payload: object) =>
      app.inject({ method: 'POST', url: '/api/geocode', payload });

    const ok = await post(on, { address: '1 Main St' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({
      source: 'geocoder',
      results: [{ name: '1 Main Street, Cambridge, MA', lon: -71.0843, lat: 42.3625 }],
    });
    expect((await post(on, { address: 'x' })).statusCode).toBe(400);
    expect((await post(on, { q: '1 Main St' })).statusCode).toBe(400);
    // There is no GET form, so it cannot be wired to keystrokes by accident.
    expect((await on.inject({ url: '/api/geocode?address=1+Main' })).statusCode).toBe(404);
    mode = 'down';
    const down = await post(on, { address: '1 Main St' });
    expect(down.statusCode).toBe(503);
    expect(down.json()).toEqual({ error: GEOCODER_UNAVAILABLE });
    await on.close();

    const off = await buildApp({ tilesDir: await tempDir(), geocode: null });
    const res = await post(off, { address: '1 Main St' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      error: 'Address search unavailable. Pick a place, station, or drop a pin',
    });
    await off.close();
  });
});
