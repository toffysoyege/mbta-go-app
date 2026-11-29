// Turns an MBTA V3 vehicle resource (JSON:API) into our vehicle record
// (PLAN 3.2). Unknown values stay null; nothing is filled in.

export interface Vehicle {
  vehicleId: string;
  routeId: string | null;
  tripId: string | null;
  stopId: string | null;
  label: string | null;
  directionId: 0 | 1 | null;
  currentStatus: 'INCOMING_AT' | 'STOPPED_AT' | 'IN_TRANSIT_TO' | null;
  currentStopSequence: number | null;
  bearing: number | null;
  speed: number | null;
  lon: number;
  lat: number;
  /** The feed's updated_at, ISO 8601. */
  updatedAt: string;
  /** When we received it, ISO 8601. */
  receivedAt: string;
}

interface Relationship {
  data?: { id?: unknown } | null;
}

export interface V3Vehicle {
  id?: unknown;
  type?: unknown;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, Relationship | undefined>;
}

export type Normalized =
  | { kind: 'vehicle'; vehicle: Vehicle }
  | { kind: 'non_revenue'; vehicleId: string }
  | { kind: 'invalid'; reason: string };

const STATUSES = new Set(['INCOMING_AT', 'STOPPED_AT', 'IN_TRANSIT_TO']);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const relId = (r: Relationship | undefined): string | null => str(r?.data?.id);

export function normalizeVehicle(resource: V3Vehicle, receivedAt: Date): Normalized {
  const id = str(resource.id);
  if (id === null || resource.type !== 'vehicle')
    return { kind: 'invalid', reason: 'not a vehicle' };
  const a = resource.attributes ?? {};
  // SPEC: non-revenue trips are dropped (deadheads, yard moves).
  if (a['revenue'] === 'NON_REVENUE') return { kind: 'non_revenue', vehicleId: id };

  const lat = num(a['latitude']);
  const lon = num(a['longitude']);
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return { kind: 'invalid', reason: 'no position' };
  }
  const updated = str(a['updated_at']);
  if (updated === null || Number.isNaN(Date.parse(updated))) {
    return { kind: 'invalid', reason: 'no updated_at' };
  }
  const status = str(a['current_status']);
  const direction = num(a['direction_id']);
  const bearing = num(a['bearing']);
  const speed = num(a['speed']);
  const rel = resource.relationships ?? {};
  return {
    kind: 'vehicle',
    vehicle: {
      vehicleId: id,
      routeId: relId(rel['route']),
      tripId: relId(rel['trip']),
      stopId: relId(rel['stop']),
      label: str(a['label']),
      directionId: direction === 0 || direction === 1 ? direction : null,
      currentStatus:
        status !== null && STATUSES.has(status) ? (status as Vehicle['currentStatus']) : null,
      currentStopSequence: num(a['current_stop_sequence']),
      bearing: bearing !== null && bearing >= 0 && bearing <= 360 ? bearing : null,
      speed: speed !== null && speed >= 0 ? speed : null,
      lon,
      lat,
      updatedAt: new Date(updated).toISOString(),
      receivedAt: receivedAt.toISOString(),
    },
  };
}
