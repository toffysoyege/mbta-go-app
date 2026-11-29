// Address lookup for submitted addresses only (PLAN 4.2, SPEC 11). Never
// autocomplete: the web app calls this once, when the rider submits a typed
// address. Places and stations come from /api/places without any geocoder.
//
//   POST /api/geocode  { address: "100 Main St, Cambridge" }
//
// The geocoder is self-hosted Nominatim or Photon (an OK-to-use Decision,
// free version). The public Nominatim server is refused outright: its usage
// policy forbids autocomplete and production use (CLAUDE.md).
// Addresses travel in the POST body, which is never logged.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MBTA_BBOX } from '../../workers/src/otp/clip.js';

export const GEOCODER_UNAVAILABLE =
  'Address search unavailable. Pick a place, station, or drop a pin';

export interface GeocodeResult {
  name: string;
  lon: number;
  lat: number;
}

export type GeocodeFn = (address: string) => Promise<GeocodeResult[]>;

export class GeocoderUnavailableError extends Error {}

/** Hosts that must never be used from app code. */
const FORBIDDEN_HOSTS = ['nominatim.openstreetmap.org'];

export function assertAllowedGeocoder(url: string): void {
  const host = new URL(url).hostname.toLowerCase();
  if (FORBIDDEN_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
    throw new Error(
      `${host} is the public Nominatim server, which forbids this use; run a self-hosted geocoder`,
    );
  }
}

const viewbox = `${MBTA_BBOX.minLon},${MBTA_BBOX.maxLat},${MBTA_BBOX.maxLon},${MBTA_BBOX.minLat}`;

export function nominatimGeocoder(baseUrl: string, fetchFn: typeof fetch = fetch): GeocodeFn {
  assertAllowedGeocoder(baseUrl);
  return async (address) => {
    const params = new URLSearchParams({
      q: address,
      format: 'jsonv2',
      limit: '5',
      viewbox,
      bounded: '1',
      countrycodes: 'us',
    });
    const body = await getJson<{ display_name?: string; lat?: string; lon?: string }[]>(
      fetchFn,
      `${baseUrl.replace(/\/$/, '')}/search?${params.toString()}`,
    );
    return body
      .map((r) => ({ name: r.display_name ?? '', lon: Number(r.lon), lat: Number(r.lat) }))
      .filter((r) => r.name && Number.isFinite(r.lon) && Number.isFinite(r.lat));
  };
}

export function photonGeocoder(baseUrl: string, fetchFn: typeof fetch = fetch): GeocodeFn {
  assertAllowedGeocoder(baseUrl);
  return async (address) => {
    const params = new URLSearchParams({
      q: address,
      limit: '5',
      bbox: `${MBTA_BBOX.minLon},${MBTA_BBOX.minLat},${MBTA_BBOX.maxLon},${MBTA_BBOX.maxLat}`,
    });
    const body = await getJson<{
      features?: {
        geometry?: { coordinates?: [number, number] };
        properties?: Record<string, string | undefined>;
      }[];
    }>(fetchFn, `${baseUrl.replace(/\/$/, '')}/api?${params.toString()}`);
    return (body.features ?? [])
      .map((f) => {
        const p = f.properties ?? {};
        const street = [p['housenumber'], p['street']].filter(Boolean).join(' ');
        const name = [p['name'] ?? street, p['city'], p['state']].filter(Boolean).join(', ');
        const [lon, lat] = f.geometry?.coordinates ?? [NaN, NaN];
        return { name, lon, lat };
      })
      .filter((r) => r.name && Number.isFinite(r.lon) && Number.isFinite(r.lat));
  };
}

async function getJson<T>(fetchFn: typeof fetch, url: string): Promise<T> {
  let res: Response;
  try {
    res = await fetchFn(url, { signal: AbortSignal.timeout(5000) });
  } catch {
    throw new GeocoderUnavailableError('geocoder is unreachable');
  }
  if (!res.ok) throw new GeocoderUnavailableError(`geocoder answered HTTP ${res.status}`);
  try {
    return (await res.json()) as T;
  } catch {
    throw new GeocoderUnavailableError('geocoder sent invalid JSON');
  }
}

/** Builds the geocoder from GEOCODER_KIND and GEOCODER_URL, or null when none is configured. */
export function geocoderFromEnv(env: NodeJS.ProcessEnv = process.env): GeocodeFn | null {
  const url = env['GEOCODER_URL'];
  if (!url) return null;
  const kind = env['GEOCODER_KIND'] ?? 'nominatim';
  if (kind === 'nominatim') return nominatimGeocoder(url);
  if (kind === 'photon') return photonGeocoder(url);
  throw new Error(`GEOCODER_KIND must be nominatim or photon, not ${kind}`);
}

/**
 * A URL that answers 200 while the configured geocoder is up, for /api/health
 * (PLAN 6.2), or null when none is configured. Never a real address lookup.
 */
export function geocoderStatusUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const url = env['GEOCODER_URL'];
  if (!url) return null;
  const base = url.replace(/\/$/, '');
  assertAllowedGeocoder(base);
  return (env['GEOCODER_KIND'] ?? 'nominatim') === 'photon'
    ? `${base}/api?q=boston&limit=1`
    : `${base}/status`;
}

const geocodeBody = z.object({ address: z.string().trim().min(3).max(200) }).strict();

export async function geocodeRoutes(
  app: FastifyInstance,
  opts: { geocode: GeocodeFn | null },
): Promise<void> {
  app.post('/api/geocode', async (req, reply) => {
    const { address } = geocodeBody.parse(req.body);
    // SPEC-DETAILED failure table: with the geocoder off or down, places,
    // stations, and pins still work; typed addresses do not.
    if (!opts.geocode) return reply.code(503).send({ error: GEOCODER_UNAVAILABLE });
    try {
      const results = await opts.geocode(address);
      return { source: 'geocoder', results };
    } catch (err) {
      if (err instanceof GeocoderUnavailableError) {
        return reply.code(503).send({ error: GEOCODER_UNAVAILABLE });
      }
      throw err;
    }
  });
}
