// GET /api/vehicles (PLAN 6.1c, SPEC-DETAILED failure table "Redis down"):
// the map's fallback when the live socket says Redis is down. Vehicles in the
// view (and the rider's trip, wherever it is) from PostgreSQL's current table,
// which `make vehicles` refreshes every 30 s from its own state. Same shape as
// the live socket's vehicles, so the map draws them the same way, with ages
// from the feed's own times.

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { LiveVehicle } from '../../shared/live-protocol.js';
import { TRIP_ID_PATTERN } from '../../workers/src/predictions/predictions.js';

const MAX_VEHICLES = 2000;

const query = z
  .object({
    bbox: z
      .string()
      .transform((s) => s.split(',').map(Number))
      .refine(
        (b) =>
          b.length === 4 &&
          b.every(Number.isFinite) &&
          (b[0] ?? 0) < (b[2] ?? 0) &&
          (b[1] ?? 0) < (b[3] ?? 0),
        'bbox is minLon,minLat,maxLon,maxLat',
      ),
    trip_id: z.string().regex(TRIP_ID_PATTERN).optional(),
  })
  .strict();

interface Row {
  vehicle_id: string;
  route_id: string | null;
  trip_id: string | null;
  stop_id: string | null;
  vehicle_label: string | null;
  vehicle_direction_id: number | null;
  vehicle_current_status: LiveVehicle['current_status'];
  vehicle_current_stop_sequence: number | null;
  vehicle_bearing: number | null;
  vehicle_speed: number | null;
  lon: number;
  lat: number;
  vehicle_updated_at: Date;
  vehicle_received_at: Date;
}

export async function vehiclesFallbackRoutes(
  app: FastifyInstance,
  opts: { db: pg.Pool },
): Promise<void> {
  app.get('/api/vehicles', async (req, reply) => {
    const { bbox, trip_id } = query.parse(req.query);
    reply.header('cache-control', 'no-store');
    const res = await opts.db.query<Row>(
      `SELECT vehicle_id, route_id, trip_id, stop_id, vehicle_label, vehicle_direction_id,
              vehicle_current_status, vehicle_current_stop_sequence, vehicle_bearing,
              vehicle_speed, ST_X(vehicle_geom::geometry) AS lon, ST_Y(vehicle_geom::geometry) AS lat,
              vehicle_updated_at, vehicle_received_at
         FROM vehicles_current
        WHERE ST_Intersects(vehicle_geom::geometry, ST_MakeEnvelope($1, $2, $3, $4, 4326))
           OR ($5::text IS NOT NULL AND trip_id = $5)
        LIMIT ${MAX_VEHICLES}`,
      [...bbox, trip_id ?? null],
    );
    const vehicles: LiveVehicle[] = res.rows.map((r) => ({
      vehicle_id: r.vehicle_id,
      route_id: r.route_id,
      trip_id: r.trip_id,
      stop_id: r.stop_id,
      label: r.vehicle_label,
      direction_id:
        r.vehicle_direction_id === 0 || r.vehicle_direction_id === 1
          ? r.vehicle_direction_id
          : null,
      current_status: r.vehicle_current_status,
      current_stop_sequence: r.vehicle_current_stop_sequence,
      bearing: r.vehicle_bearing,
      speed: r.vehicle_speed,
      lon: Number(r.lon),
      lat: Number(r.lat),
      updated_at: r.vehicle_updated_at.toISOString(),
      received_at: r.vehicle_received_at.toISOString(),
    }));
    const newest = vehicles.reduce<string | null>(
      (m, v) => (m === null || v.received_at > m ? v.received_at : m),
      null,
    );
    return {
      source: 'postgres',
      // Server clock, so the browser measures ages the same way as on the socket.
      at: new Date().toISOString(),
      as_of: newest,
      vehicles,
    };
  });
}
