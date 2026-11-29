import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../db/test-db.js';
import { loadFareRules, priceLeg, priceTrip, type FareLeg, type FareRules } from './fares.js';

const adult = { category: 'adult', pass: null };
const linkpass = { category: 'adult', pass: 'linkpass_monthly' };
const day = '2026-11-30T10:00:00-05:00';
const subway: FareLeg = { transit: true, route_id: 'Red', fare_class: 'Rapid Transit', start: day };
const bus: FareLeg = {
  transit: true,
  route_id: '1',
  fare_class: 'Local Bus',
  start: '2026-11-30T10:20:00-05:00',
};
const walk: FareLeg = { transit: false, route_id: null, fare_class: null, start: day };
const shuttle: FareLeg = { transit: true, route_id: 'Shuttle-X', fare_class: 'Free', start: day };

describe('the fare engine with the seeded rules', () => {
  let db: TestDatabase;
  let rules: FareRules;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.migrate('up');
    rules = await loadFareRules(db.client);
  });

  afterAll(async () => {
    await db?.drop();
  });

  it('seeds exactly the fares the spec lists as verified, each with a source and date', async () => {
    const res = await db.client.query(
      `SELECT fare_product_id, fare_product_price::text AS price, fare_product_source_url AS src,
              to_char(fare_product_verified_at, 'YYYY-MM-DD') AS verified
         FROM fare_products ORDER BY 1`,
    );
    expect(res.rows).toEqual([
      {
        fare_product_id: 'bluebikes_single_ride',
        price: '3.00',
        src: 'https://www.mbta.com/fares',
        verified: '2026-11-27',
      },
      {
        fare_product_id: 'linkpass_monthly',
        price: '90.00',
        src: 'https://www.mbta.com/fares',
        verified: '2026-11-27',
      },
      {
        fare_product_id: 'local_bus_one_way',
        price: '1.70',
        src: 'https://www.mbta.com/fares',
        verified: '2026-11-27',
      },
      {
        fare_product_id: 'subway_one_way',
        price: '2.40',
        src: 'https://www.mbta.com/fares',
        verified: '2026-11-27',
      },
    ]);
    expect([...(rules.coverage.get('linkpass_monthly') ?? [])].sort()).toEqual([
      'local_bus',
      'rapid_transit',
    ]);
    // PLAN 4.3b: the free subway-to-subway transfer, verified on mbta.com.
    expect(rules.transfers).toEqual([
      {
        from_mode: 'rapid_transit',
        to_mode: 'rapid_transit',
        window_min: 120,
        price_cents: 0,
        verified_at: '2026-11-28',
        condition: expect.stringMatching(/CharlieCard or contactless.*2 hours.*Not with cash/),
      },
    ]);
  });

  it('prices subway $2.40 and local bus $1.70 as Verified (MVP checklist)', () => {
    expect(priceTrip([walk, subway, walk], rules, adult, day)).toMatchObject({
      status: 'verified',
      amount_cents: 240,
      label: '$2.40',
    });
    expect(priceTrip([bus], rules, adult, day)).toMatchObject({
      status: 'verified',
      amount_cents: 170,
      label: '$1.70',
    });
  });

  it('shows Covered by your LinkPass for both, the only way to get $0', () => {
    expect(priceTrip([subway], rules, linkpass, day)).toMatchObject({
      status: 'covered',
      amount_cents: 0,
      label: 'Covered by your LinkPass',
    });
    expect(priceTrip([subway, bus], rules, linkpass, day)).toMatchObject({
      status: 'covered',
      amount_cents: 0,
    });
  });

  it('says Fare unknown for a leg with no rule, and the whole trip becomes unknown', () => {
    expect(priceLeg(shuttle, rules, adult, day)).toEqual({
      status: 'unknown',
      amount_cents: null,
      product_id: null,
      label: 'Fare unknown',
    });
    expect(priceTrip([subway, shuttle], rules, adult, day)).toMatchObject({
      status: 'unknown',
      amount_cents: null,
      label: 'Fare unknown',
    });
    // A free shuttle is not $0: no verified rule says so.
    expect(priceTrip([shuttle], rules, linkpass, day).amount_cents).toBeNull();
    // Reduced fares are not verified, so they are unknown.
    expect(priceTrip([subway], rules, { category: 'reduced', pass: null }, day).status).toBe(
      'unknown',
    );
  });

  it('calls a transfer total an estimate, since no transfer rule is verified', () => {
    expect(priceTrip([subway, walk, bus], rules, adult, day)).toMatchObject({
      status: 'estimated',
      amount_cents: 410,
      label: 'About $4.10',
    });
  });

  it('prices Orange then Red at one fare inside the two-hour window, with the condition (4.3b)', () => {
    const orange: FareLeg = { ...subway, route_id: 'Orange' };
    const red: FareLeg = { ...subway, start: '2026-11-30T10:20:00-05:00' };
    const trip = priceTrip([walk, orange, walk, red, walk], rules, adult, day);
    expect(trip).toMatchObject({ status: 'verified', amount_cents: 240, label: '$2.40' });
    expect(trip.notes).toEqual([expect.stringMatching(/^Free subway transfer with a CharlieCard/)]);
  });

  it('charges a new fare after the window, counted from the first tap', () => {
    // 2 h 10 min later: outside the window, a known second fare (not an estimate).
    const late: FareLeg = { ...subway, start: '2026-11-30T12:10:00-05:00' };
    expect(priceTrip([subway, late], rules, adult, day)).toMatchObject({
      status: 'verified',
      amount_cents: 480,
      label: '$4.80',
      notes: [],
    });
    // Three rides: the third is within 2 h of the second but not of the first tap.
    const second: FareLeg = { ...subway, start: '2026-11-30T11:00:00-05:00' };
    const third: FareLeg = { ...subway, start: '2026-11-30T12:05:00-05:00' };
    expect(priceTrip([subway, second, third], rules, adult, day)).toMatchObject({
      amount_cents: 480,
      status: 'verified',
    });
  });

  it('turns Verified into Estimated once a source is more than 90 days old', () => {
    expect(priceTrip([subway], rules, adult, '2027-02-25T10:00:00-05:00').status).toBe('verified');
    expect(priceTrip([subway], rules, adult, '2027-02-26T10:00:00-05:00')).toMatchObject({
      status: 'estimated',
      label: 'About $2.40',
    });
  });

  it('uses a verified transfer rule when one exists', () => {
    const withRule: FareRules = {
      ...rules,
      transfers: [
        {
          from_mode: 'rapid_transit',
          to_mode: 'local_bus',
          window_min: 120,
          price_cents: 0,
          verified_at: '2026-11-27',
          condition: null,
        },
      ],
    };
    expect(priceTrip([subway, bus], withRule, adult, day)).toMatchObject({
      status: 'verified',
      amount_cents: 240,
    });
  });

  it('prices a walk-only trip at a known $0 without calling it covered', () => {
    expect(priceTrip([walk], rules, adult, day)).toMatchObject({
      status: 'verified',
      amount_cents: 0,
      label: 'No fare (walk only)',
    });
  });
});
