import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../db/test-db.js';
import type { Vehicle } from './normalize.js';
import { flushCurrent, pruneSamples, writeSamples } from './pg-writer.js';

const vehicle = (id: string, updatedAt: string, extra: Partial<Vehicle> = {}): Vehicle => ({
  vehicleId: id,
  routeId: 'Red',
  tripId: 'T1',
  stopId: '70075',
  label: '1850',
  directionId: 0,
  currentStatus: 'STOPPED_AT',
  currentStopSequence: 50,
  bearing: null,
  speed: null,
  lon: -71.0624,
  lat: 42.3564,
  updatedAt: new Date(updatedAt).toISOString(),
  receivedAt: new Date(Date.parse(updatedAt) + 1500).toISOString(),
  ...extra,
});

describe('vehicles in PostgreSQL (3.5)', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
  });

  afterAll(async () => {
    await db?.drop();
  });

  const current = async () =>
    (
      await db.client.query<{ vehicle_id: string; vehicle_bearing: number | null; t: Date }>(
        `SELECT vehicle_id, vehicle_bearing, vehicle_updated_at AS t
           FROM vehicles_current ORDER BY vehicle_id`,
      )
    ).rows;

  it('mirrors the latest state, keeping the feed and received times', async () => {
    const r = await flushCurrent(db.client, [
      vehicle('a', '2026-11-27T10:00:00Z'),
      vehicle('b', '2026-11-27T10:00:05Z', { bearing: 90 }),
    ]);
    expect(r).toEqual({ upserted: 2, removed: 0 });
    const row = await db.client.query(
      `SELECT route_id, vehicle_current_status, vehicle_speed, vehicle_received_at,
              ST_X(vehicle_geom::geometry) AS lon
         FROM vehicles_current WHERE vehicle_id = 'a'`,
    );
    expect(row.rows[0]).toEqual({
      route_id: 'Red',
      vehicle_current_status: 'STOPPED_AT',
      vehicle_speed: null,
      vehicle_received_at: new Date('2026-11-27T10:00:01.500Z'),
      lon: -71.0624,
    });
  });

  it('never overwrites a row with an older update, and drops vehicles that left', async () => {
    const r = await flushCurrent(db.client, [
      vehicle('a', '2026-11-27T09:59:00Z', { bearing: 1 }), // older than what is stored
      vehicle('c', '2026-11-27T10:00:10Z'),
    ]);
    expect(r).toEqual({ upserted: 1, removed: 1 }); // c added, b removed, a unchanged
    expect((await current()).map((x) => [x.vehicle_id, x.vehicle_bearing])).toEqual([
      ['a', null],
      ['c', null],
    ]);
  });

  it('writes one sample per vehicle update, never a duplicate', async () => {
    const vs = [vehicle('a', '2026-11-27T10:00:00Z'), vehicle('c', '2026-11-27T10:00:10Z')];
    expect(await writeSamples(db.client, vs)).toBe(2);
    // The next flush: a has not reported again, c has.
    expect(
      await writeSamples(db.client, [vs[0] as Vehicle, vehicle('c', '2026-11-27T10:00:40Z')]),
    ).toBe(1);
    const n = await db.client.query('SELECT count(*)::int AS n FROM vehicle_samples');
    expect(n.rows[0]).toEqual({ n: 3 });
  });

  it('keeps 7 days of samples and deletes older ones', async () => {
    await writeSamples(db.client, [
      vehicle('old', '2026-11-19T10:00:00Z'),
      vehicle('edge', '2026-11-20T10:00:01Z'),
    ]);
    const removed = await pruneSamples(db.client, new Date('2026-11-27T10:00:00Z'), 7, 1);
    expect(removed).toBe(1);
    const left = await db.client.query(
      `SELECT vehicle_id FROM vehicle_samples ORDER BY vehicle_sample_time`,
    );
    expect(left.rows.map((r) => r.vehicle_id as string)).toEqual(['edge', 'a', 'c', 'c']);
  });
});
