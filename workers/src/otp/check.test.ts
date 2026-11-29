import { describe, expect, it } from 'vitest';
import { evaluatePlan, nextWeekdayMorning, PLAN_QUERY, runCheck } from './check.js';

const leg = (mode: string, gtfsId: string | null, longName: string | null = null) => ({
  mode,
  route: gtfsId === null ? null : { gtfsId, longName, shortName: null },
  from: { name: 'A' },
  to: { name: 'B' },
});
const plan = (legSets: ReturnType<typeof leg>[][], routingErrors: { code: string; description: string }[] = []) => ({
  data: {
    planConnection: {
      routingErrors,
      edges: legSets.map((legs) => ({
        node: { start: '2026-11-30T10:00:00-05:00', end: '2026-11-30T10:20:00-05:00', legs },
      })),
    },
  },
});

describe('nextWeekdayMorning', () => {
  it('skips the weekend and uses Boston time', () => {
    // Friday 2026-11-27, 03:00 in Boston.
    expect(nextWeekdayMorning(new Date('2026-11-27T08:00:00Z'))).toBe('2026-11-30T10:00:00-05:00');
    // Saturday.
    expect(nextWeekdayMorning(new Date('2026-11-28T15:00:00Z'))).toBe('2026-11-30T10:00:00-05:00');
    // Tuesday evening in Boston is already Wednesday in UTC; still the next Boston day.
    expect(nextWeekdayMorning(new Date('2026-12-02T03:00:00Z'))).toBe('2026-12-02T10:00:00-05:00');
  });

  it('uses the daylight-saving offset when it applies', () => {
    expect(nextWeekdayMorning(new Date('2026-07-01T15:00:00Z'))).toBe('2026-07-02T10:00:00-04:00');
    // DST starts Sunday 2026-03-08; Saturday 03-07 leads to Monday 03-09 at -04:00.
    expect(nextWeekdayMorning(new Date('2026-03-07T15:00:00Z'))).toBe('2026-03-09T10:00:00-04:00');
  });
});

describe('evaluatePlan', () => {
  it('passes when an itinerary has a Red Line subway leg', () => {
    const result = evaluatePlan(
      plan([
        [leg('WALK', null), leg('BUS', 'mbta:1', 'Harvard Square - Nubian Station')],
        [leg('WALK', null), leg('SUBWAY', 'mbta:Red', 'Red Line'), leg('WALK', null)],
      ]),
    );
    expect(result.ok).toBe(true);
    expect(result.itineraries).toHaveLength(2);
    expect(result.itineraries[1]).toContain('SUBWAY Red Line (A to B)');
  });

  it('fails when no itinerary rides the Red Line', () => {
    const result = evaluatePlan(plan([[leg('BUS', 'mbta:1', 'Route 1')], [leg('WALK', null)]]));
    expect(result).toMatchObject({ ok: false, reason: 'no itinerary rides the Red Line' });
  });

  it('fails when OTP finds nothing, and passes on its routing errors', () => {
    const result = evaluatePlan(plan([], [{ code: 'NO_TRANSIT_CONNECTION', description: 'none' }]));
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('OTP found no itineraries (NO_TRANSIT_CONNECTION: none)');
  });

  it('fails on GraphQL errors', () => {
    const result = evaluatePlan({
      errors: [{ message: 'Index 1 out of bounds for length 0' }],
      data: { planConnection: null },
    });
    expect(result).toMatchObject({ ok: false });
    expect(result.reason).toContain('Index 1 out of bounds');
  });
});

describe('runCheck', () => {
  it('posts the plan query with Park Street and Harvard', async () => {
    let body: { query: string; variables: { origin: { label: string }; destination: { label: string }; dateTime: unknown } } | undefined;
    let url = '';
    const fakeFetch = ((input: string, init: RequestInit) => {
      url = input;
      body = JSON.parse(init.body as string) as typeof body;
      return Promise.resolve(Response.json(plan([[leg('SUBWAY', 'mbta:Red', 'Red Line')]])));
    }) as unknown as typeof fetch;
    const result = await runCheck('http://otp.test', '2026-11-30T10:00:00-05:00', fakeFetch);
    expect(result.ok).toBe(true);
    expect(url).toBe('http://otp.test/otp/gtfs/v1');
    expect(body?.query).toBe(PLAN_QUERY);
    expect(body?.variables.origin.label).toBe('Park Street');
    expect(body?.variables.destination.label).toBe('Harvard');
    expect(body?.variables.dateTime).toEqual({ earliestDeparture: '2026-11-30T10:00:00-05:00' });
  });

  it('fails when OTP is down or answers with an HTTP error', async () => {
    const down = (() => Promise.reject(new Error('connect ECONNREFUSED'))) as typeof fetch;
    expect(await runCheck('http://otp.test', 'x', down)).toMatchObject({
      ok: false,
      reason: 'OTP is unreachable: connect ECONNREFUSED',
    });
    const http500 = (() => Promise.resolve(new Response('boom', { status: 500 }))) as typeof fetch;
    expect((await runCheck('http://otp.test', 'x', http500)).reason).toBe('OTP answered HTTP 500');
  });
});
