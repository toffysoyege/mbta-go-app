// Walking time between two points, from our OTP (PLAN 2.6, place pages).
// OTP builds the walk; we only read its duration and distance. When OTP is
// down or slow the answer is "unknown", never a guess.

export interface LonLat {
  lon: number;
  lat: number;
}

export type Walk =
  { status: 'otp'; duration_s: number; distance_m: number } | { status: 'unknown'; reason: string };

const WALK_QUERY = `query Walk($o: PlanLabeledLocationInput!, $d: PlanLabeledLocationInput!) {
  planConnection(origin: $o, destination: $d, modes: { directOnly: true, direct: [WALK] }, first: 1) {
    edges { node { duration walkDistance } }
  }
}`;

interface WalkResponse {
  errors?: unknown[];
  data?: {
    planConnection: { edges: { node: { duration: number; walkDistance: number } }[] } | null;
  };
}

export type WalkFn = (from: LonLat, to: LonLat) => Promise<Walk>;

export function otpWalk(otpUrl: string, timeoutMs = 3000, fetchFn: typeof fetch = fetch): WalkFn {
  return async (from, to) => {
    const at = (p: LonLat) => ({ location: { coordinate: { latitude: p.lat, longitude: p.lon } } });
    let body: WalkResponse;
    try {
      const res = await fetchFn(`${otpUrl}/otp/gtfs/v1`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: WALK_QUERY, variables: { o: at(from), d: at(to) } }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return { status: 'unknown', reason: `OTP answered HTTP ${res.status}` };
      body = (await res.json()) as WalkResponse;
    } catch {
      return { status: 'unknown', reason: 'OTP is unreachable' };
    }
    const node = body.data?.planConnection?.edges[0]?.node;
    if (body.errors?.length || !node) return { status: 'unknown', reason: 'OTP found no walk' };
    return {
      status: 'otp',
      duration_s: Math.round(node.duration),
      distance_m: Math.round(node.walkDistance),
    };
  };
}
