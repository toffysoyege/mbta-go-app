import { describe, expect, it } from 'vitest';
import { otpWalk } from './otp-walk.js';

const a = { lon: -71.0655, lat: 42.355 };
const b = { lon: -71.0624, lat: 42.3564 };
const respond = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('otpWalk', () => {
  it("reads OTP's walk duration and distance", async () => {
    const walk = otpWalk(
      'http://otp',
      1000,
      respond({
        data: { planConnection: { edges: [{ node: { duration: 289.4, walkDistance: 370.22 } }] } },
      }),
    );
    expect(await walk(a, b)).toEqual({ status: 'otp', duration_s: 289, distance_m: 370 });
  });

  it('asks for a direct walk only, between the two coordinates', async () => {
    let sent: { query: string; variables: unknown } | null = null;
    const fetchFn = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body)) as typeof sent;
      return new Response(JSON.stringify({ data: { planConnection: { edges: [] } } }));
    }) as unknown as typeof fetch;
    await otpWalk('http://otp', 1000, fetchFn)(a, b);
    expect(sent?.['query']).toMatch(/directOnly: true, direct: \[WALK\]/);
    expect(sent?.['variables']).toEqual({
      o: { location: { coordinate: { latitude: 42.355, longitude: -71.0655 } } },
      d: { location: { coordinate: { latitude: 42.3564, longitude: -71.0624 } } },
    });
  });

  it('answers unknown, never a guess, when OTP fails', async () => {
    expect(await otpWalk('http://otp', 1000, respond({}, 503))(a, b)).toEqual({
      status: 'unknown',
      reason: 'OTP answered HTTP 503',
    });
    expect(
      await otpWalk('http://otp', 1000, respond({ data: { planConnection: { edges: [] } } }))(a, b),
    ).toEqual({ status: 'unknown', reason: 'OTP found no walk' });
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await otpWalk('http://otp', 1000, down)(a, b)).toEqual({
      status: 'unknown',
      reason: 'OTP is unreachable',
    });
  });
});
