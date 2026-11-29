// PLAN 3.1: the live tables accept what live feeds send and nothing invented.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from './test-db.js';

describe('live tables', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
  });

  afterAll(async () => {
    await db?.drop();
  });

  const insertVehicle = (overrides: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      vehicle_id: 'y1234',
      route_id: 'NotImportedYet',
      trip_id: 'trip-from-the-future',
      vehicle_current_status: 'IN_TRANSIT_TO',
      vehicle_geom: 'SRID=4326;POINT(-71.0624 42.3564)',
      vehicle_updated_at: '2026-11-27T10:00:00Z',
      vehicle_received_at: '2026-11-27T10:00:01Z',
      ...overrides,
    };
    const cols = Object.keys(row);
    return db.client.query(
      `INSERT INTO vehicles_current (${cols.join(', ')})
       VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row),
    );
  };

  it('stores a vehicle on a route and trip the schedule does not know yet', async () => {
    await insertVehicle();
    const res = await db.client.query(
      `SELECT route_id, vehicle_bearing, vehicle_speed FROM vehicles_current`,
    );
    // No foreign keys, and an unknown bearing or speed stays null, never 0.
    expect(res.rows).toEqual([
      { route_id: 'NotImportedYet', vehicle_bearing: null, vehicle_speed: null },
    ]);
    await db.client.query('DELETE FROM vehicles_current');
  });

  it('requires a position and both timestamps', async () => {
    await expect(insertVehicle({ vehicle_geom: null })).rejects.toThrow(/vehicle_geom/);
    await expect(insertVehicle({ vehicle_updated_at: null })).rejects.toThrow(/vehicle_updated_at/);
    await expect(insertVehicle({ vehicle_received_at: null })).rejects.toThrow(
      /vehicle_received_at/,
    );
  });

  it('rejects impossible values', async () => {
    await expect(insertVehicle({ vehicle_bearing: 400 })).rejects.toThrow(/vehicle_bearing/);
    await expect(insertVehicle({ vehicle_speed: -1 })).rejects.toThrow(/vehicle_speed/);
    await expect(insertVehicle({ vehicle_current_status: 'FLYING' })).rejects.toThrow(
      /vehicle_current_status/,
    );
    await expect(insertVehicle({ vehicle_direction_id: 2 })).rejects.toThrow(
      /vehicle_direction_id/,
    );
  });

  it('keeps one sample per vehicle per time', async () => {
    const sample = `INSERT INTO vehicle_samples
      (vehicle_id, vehicle_sample_time, vehicle_sample_geom, vehicle_sample_received_at)
      VALUES ('y1', '2026-11-27T10:00:00Z', 'SRID=4326;POINT(-71 42)', now())`;
    await db.client.query(sample);
    await expect(db.client.query(sample)).rejects.toThrow(/duplicate key/);
  });

  it('finds alerts by informed entity through the GIN index', async () => {
    await db.client.query(
      `INSERT INTO alerts (alert_id, alert_effect, alert_informed_entities, alert_received_at)
       VALUES ('a1', 'SUSPENSION', '[{"route": "Red", "stop": "place-pktrm"}]', now()),
              ('a2', 'DELAY', '[{"route": "1"}]', now())`,
    );
    const res = await db.client.query(
      `SELECT alert_id FROM alerts WHERE alert_informed_entities @> '[{"route": "Red"}]'`,
    );
    expect(res.rows).toEqual([{ alert_id: 'a1' }]);
    const index = await db.client.query(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'alerts_alert_informed_entities_idx'`,
    );
    expect(index.rows[0]?.indexdef).toMatch(/USING gin/);
  });
});
