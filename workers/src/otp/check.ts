// OTP smoke check (PLAN item 1.8b): ask OTP for a Park Street to Harvard trip
// and pass only if at least one itinerary rides the Red Line.

/** Parent-station coordinates from MBTA GTFS stops.txt (checked by red-line.data.test.ts). */
export const PARK_STREET = { stopId: 'place-pktrm', latitude: 42.3563946, longitude: -71.0624242 };
export const HARVARD = { stopId: 'place-harsq', latitude: 42.373362, longitude: -71.118956 };
export const RED_LINE_GTFS_ID = 'mbta:Red';

export const PLAN_QUERY = `query Check($origin: PlanLabeledLocationInput!, $destination: PlanLabeledLocationInput!, $dateTime: PlanDateTimeInput) {
  planConnection(origin: $origin, destination: $destination, dateTime: $dateTime, first: 5) {
    routingErrors { code description }
    edges { node { start end legs { mode route { gtfsId longName shortName } from { name } to { name } } } }
  }
}`;

interface Leg {
  mode: string;
  route: { gtfsId: string; longName: string | null; shortName: string | null } | null;
  from: { name: string };
  to: { name: string };
}
interface PlanResponse {
  errors?: { message: string }[];
  data?: {
    planConnection: {
      routingErrors: { code: string; description: string }[];
      edges: { node: { start: string; end: string; legs: Leg[] } }[];
    } | null;
  };
}

export interface CheckResult {
  ok: boolean;
  reason: string;
  itineraries: string[];
}

/**
 * The next Monday-to-Friday date after `now`, at 10:00 in Boston, as an ISO
 * string with the right UTC offset. A fixed weekday morning keeps the check
 * independent of when it runs, and the bootstrap graph has a 10:05 train.
 */
export function nextWeekdayMorning(now: Date): string {
  const zone = 'America/New_York';
  for (let days = 1; days <= 7; days++) {
    const day = new Date(now.getTime() + days * 86_400_000);
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
      })
        .formatToParts(day)
        .map((p) => [p.type, p.value]),
    );
    if (parts['weekday'] === 'Sat' || parts['weekday'] === 'Sun') continue;
    const date = `${parts['year'] ?? ''}-${parts['month'] ?? ''}-${parts['day'] ?? ''}`;
    // The offset at 10:00 local on that date (DST-aware), e.g. "GMT-05:00".
    const probe = new Date(`${date}T15:00:00Z`);
    const offsetName =
      new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
        .formatToParts(probe)
        .find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-05:00';
    return `${date}T10:00:00${offsetName.replace('GMT', '')}`;
  }
  throw new Error('unreachable: a week always has a weekday');
}

export function planVariables(departure: string) {
  return {
    origin: {
      label: 'Park Street',
      location: {
        coordinate: { latitude: PARK_STREET.latitude, longitude: PARK_STREET.longitude },
      },
    },
    destination: {
      label: 'Harvard',
      location: { coordinate: { latitude: HARVARD.latitude, longitude: HARVARD.longitude } },
    },
    dateTime: { earliestDeparture: departure },
  };
}

function describeLeg(leg: Leg): string {
  if (leg.route === null) return leg.mode;
  return `${leg.mode} ${leg.route.longName ?? leg.route.shortName ?? leg.route.gtfsId} (${leg.from.name} to ${leg.to.name})`;
}

export function evaluatePlan(response: PlanResponse): CheckResult {
  if (response.errors && response.errors.length > 0) {
    return {
      ok: false,
      reason: `OTP returned errors: ${response.errors.map((e) => e.message).join('; ')}`,
      itineraries: [],
    };
  }
  const plan = response.data?.planConnection;
  if (!plan) return { ok: false, reason: 'OTP returned no plan', itineraries: [] };
  const itineraries = plan.edges.map(
    (e) => `${e.node.start} to ${e.node.end}: ${e.node.legs.map(describeLeg).join(', ')}`,
  );
  if (plan.edges.length === 0) {
    const errors = plan.routingErrors.map((e) => `${e.code}: ${e.description}`).join('; ');
    return {
      ok: false,
      reason: `OTP found no itineraries${errors ? ` (${errors})` : ''}`,
      itineraries,
    };
  }
  const red = plan.edges.some((e) =>
    e.node.legs.some((l) => l.mode === 'SUBWAY' && l.route?.gtfsId === RED_LINE_GTFS_ID),
  );
  return red
    ? { ok: true, reason: 'an itinerary rides the Red Line', itineraries }
    : { ok: false, reason: 'no itinerary rides the Red Line', itineraries };
}

export async function runCheck(
  otpUrl: string,
  departure: string,
  fetchFn: typeof fetch = fetch,
): Promise<CheckResult> {
  let response: Response;
  try {
    response = await fetchFn(`${otpUrl}/otp/gtfs/v1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: PLAN_QUERY, variables: planVariables(departure) }),
    });
  } catch (err) {
    return {
      ok: false,
      reason: `OTP is unreachable: ${(err as Error).message}`,
      itineraries: [],
    };
  }
  if (!response.ok) {
    return { ok: false, reason: `OTP answered HTTP ${response.status}`, itineraries: [] };
  }
  return evaluatePlan((await response.json()) as PlanResponse);
}
