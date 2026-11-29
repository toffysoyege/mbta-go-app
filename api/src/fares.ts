// The fare engine (PLAN 4.3, SPEC-DETAILED "Fare engine"). It prices each leg
// from the rules tables and labels every price with how sure it is:
//   covered    the rider's pass covers this leg       "Covered by your LinkPass"
//   verified   a rule whose source was checked within 90 days   "$2.40"
//   estimated  a rule that is unverified or past that           "About $1.70"
//   unknown    no rule for this mode or fare category           "Fare unknown"
// A trip takes its weakest leg's status, so one unknown leg makes the total
// unknown. Nothing is ever $0 unless a pass covers it, and unknown is never 0.

import type pg from 'pg';

export type FareStatus = 'covered' | 'verified' | 'estimated' | 'unknown';
const STRENGTH: Record<FareStatus, number> = { covered: 3, verified: 2, estimated: 1, unknown: 0 };

export const VERIFIED_WITHIN_DAYS = 90;

/** MBTA route_fare_class to our fare modes. Anything else has no rule yet. */
export const FARE_CLASS_MODE: Record<string, string> = {
  'Rapid Transit': 'rapid_transit',
  'Local Bus': 'local_bus',
  // A rented Bluebikes ride (PLAN Phase 7), set by the planner, not by GTFS.
  Bluebikes: 'bluebikes',
};

/** The verified Bluebikes single ride covers this long (SPEC 9 fares: $3.00 per 30 minutes). */
export const BLUEBIKES_RIDE_S = 30 * 60;

export interface FareProduct {
  fare_product_id: string;
  fare_product_name: string;
  fare_product_mode: string;
  fare_product_category: string;
  fare_product_period: string;
  /** In cents, to keep the arithmetic exact. */
  price_cents: number;
  fare_product_valid_from: string | null;
  fare_product_valid_to: string | null;
  fare_product_source_url: string;
  fare_product_verified_at: string | null;
}

export interface FareRules {
  products: FareProduct[];
  /** fare_product_id -> modes it covers (passes). */
  coverage: Map<string, Set<string>>;
  transfers: {
    from_mode: string;
    to_mode: string;
    window_min: number;
    price_cents: number;
    verified_at: string | null;
    /** What the rider must do for the rule to apply, shown with the fare. */
    condition: string | null;
  }[];
}

export interface Rider {
  category: string;
  /** fare_product_id of the rider's pass, if any. */
  pass: string | null;
}

export interface FareLeg {
  transit: boolean;
  route_id: string | null;
  /** From gtfs.routes.route_fare_class. */
  fare_class: string | null;
  start: string;
  /** Ride length, for Bluebikes. */
  duration_s?: number;
}

export interface LegFare {
  status: FareStatus | 'free_walk';
  amount_cents: number | null;
  product_id: string | null;
  label: string;
}

export interface TripFare {
  status: FareStatus;
  /** null when unknown; 0 only when covered by a pass. */
  amount_cents: number | null;
  label: string;
  legs: LegFare[];
  /** Conditions behind the total, such as how to get a free transfer. */
  notes: string[];
}

const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

function inEffect(p: FareProduct, date: string): boolean {
  const d = date.slice(0, 10);
  return (
    (p.fare_product_valid_from === null || p.fare_product_valid_from <= d) &&
    (p.fare_product_valid_to === null || p.fare_product_valid_to >= d)
  );
}

function freshness(verifiedAt: string | null, tripDate: string): 'verified' | 'estimated' {
  if (verifiedAt === null) return 'estimated';
  const age = daysBetween(verifiedAt, tripDate.slice(0, 10));
  return age >= 0 && age <= VERIFIED_WITHIN_DAYS ? 'verified' : 'estimated';
}

export function priceLeg(leg: FareLeg, rules: FareRules, rider: Rider, tripDate: string): LegFare {
  if (!leg.transit)
    return { status: 'free_walk', amount_cents: 0, product_id: null, label: 'Walk' };
  const mode = leg.fare_class ? FARE_CLASS_MODE[leg.fare_class] : undefined;
  if (mode === undefined) {
    return { status: 'unknown', amount_cents: null, product_id: null, label: 'Fare unknown' };
  }
  if (rider.pass !== null) {
    const pass = rules.products.find((p) => p.fare_product_id === rider.pass);
    if (pass && inEffect(pass, tripDate) && rules.coverage.get(pass.fare_product_id)?.has(mode)) {
      return {
        status: 'covered',
        amount_cents: 0,
        product_id: pass.fare_product_id,
        label: `Covered by your ${pass.fare_product_name}`,
      };
    }
  }
  // Bluebikes: the verified single ride is up to 30 minutes. A longer ride
  // costs more, by a price we have not verified, so it is unknown.
  const period = mode === 'bluebikes' ? '30_minutes' : 'one_way';
  if (mode === 'bluebikes' && !((leg.duration_s ?? Infinity) <= BLUEBIKES_RIDE_S)) {
    return { status: 'unknown', amount_cents: null, product_id: null, label: 'Fare unknown' };
  }
  const single = rules.products.find(
    (p) =>
      p.fare_product_mode === mode &&
      p.fare_product_category === rider.category &&
      p.fare_product_period === period &&
      inEffect(p, tripDate),
  );
  if (!single)
    return { status: 'unknown', amount_cents: null, product_id: null, label: 'Fare unknown' };
  const status = freshness(single.fare_product_verified_at, tripDate);
  return {
    status,
    amount_cents: single.price_cents,
    product_id: single.fare_product_id,
    label:
      status === 'verified' ? dollars(single.price_cents) : `About ${dollars(single.price_cents)}`,
  };
}

/**
 * Prices a whole trip. Paid legs are added up; when two paid legs meet and no
 * verified transfer rule covers that change, the total is only an estimate
 * (the real fare may include a transfer discount), so it says "About".
 */
export function priceTrip(
  legs: FareLeg[],
  rules: FareRules,
  rider: Rider,
  tripDate: string,
): TripFare {
  const priced = legs.map((l) => priceLeg(l, rules, rider, tripDate));
  const transitIdx = legs.map((l, i) => (l.transit ? i : -1)).filter((i) => i >= 0);
  let status: FareStatus = 'covered';
  for (const i of transitIdx) {
    const s = priced[i]?.status;
    if (s && s !== 'free_walk' && STRENGTH[s] < STRENGTH[status]) status = s;
  }
  if (transitIdx.length === 0) {
    // A walk-only trip costs nothing, and that is known, not assumed.
    return {
      status: 'verified',
      amount_cents: 0,
      label: 'No fare (walk only)',
      legs: priced,
      notes: [],
    };
  }
  if (status === 'unknown')
    return { status, amount_cents: null, label: 'Fare unknown', legs: priced, notes: [] };

  let total = 0;
  let estimatedByTransfer = false;
  const notes = new Set<string>();
  // The previous paid leg's mode, and when the transfer window started: the
  // first tap of a chain of transfers (mbta.com: "within two hours of the
  // first tap"), not the previous leg.
  let prevPaid: { mode: string; firstTap: string } | null = null;
  for (const i of transitIdx) {
    const leg = legs[i];
    const fare = priced[i];
    if (!leg || !fare || fare.amount_cents === null) continue;
    const mode = leg.fare_class ? (FARE_CLASS_MODE[leg.fare_class] ?? '') : '';
    let cost = fare.amount_cents;
    let transferred = false;
    if (fare.status !== 'covered' && prevPaid !== null) {
      const from = prevPaid;
      const rule = rules.transfers.find((r) => r.from_mode === from.mode && r.to_mode === mode);
      if (rule && freshness(rule.verified_at, tripDate) === 'verified') {
        // A verified rule: inside its window the transfer price, after it a new fare.
        const minutes = (Date.parse(leg.start) - Date.parse(from.firstTap)) / 60_000;
        if (minutes <= rule.window_min) {
          cost = rule.price_cents;
          transferred = true;
          if (rule.condition) notes.add(rule.condition);
        }
      } else {
        estimatedByTransfer = true;
      }
    }
    total += cost;
    if (fare.status !== 'covered') {
      prevPaid = { mode, firstTap: transferred && prevPaid ? prevPaid.firstTap : leg.start };
    }
  }
  if (estimatedByTransfer && status === 'verified') status = 'estimated';
  if (status === 'covered') {
    const pass = priced.find((p) => p.status === 'covered');
    return {
      status,
      amount_cents: 0,
      label: pass?.label ?? 'Covered by your pass',
      legs: priced,
      notes: [],
    };
  }
  return {
    status,
    amount_cents: total,
    label: status === 'verified' ? dollars(total) : `About ${dollars(total)}`,
    legs: priced,
    notes: [...notes],
  };
}

/** Reads the rules tables. The API keeps a copy and refreshes it every 10 minutes. */
export async function loadFareRules(db: pg.Pool | pg.ClientBase): Promise<FareRules> {
  const products = await db.query<FareProduct & { fare_product_price: string }>(
    `SELECT fare_product_id, fare_product_name, fare_product_mode, fare_product_category,
            fare_product_period, fare_product_price,
            to_char(fare_product_valid_from, 'YYYY-MM-DD') AS fare_product_valid_from,
            to_char(fare_product_valid_to, 'YYYY-MM-DD') AS fare_product_valid_to,
            fare_product_source_url,
            to_char(fare_product_verified_at, 'YYYY-MM-DD') AS fare_product_verified_at
       FROM fare_products`,
  );
  const coverage = await db.query<{ fare_product_id: string; fare_coverage_mode: string }>(
    `SELECT fare_product_id, fare_coverage_mode FROM fare_coverage`,
  );
  const transfers = await db.query<{
    from_mode: string;
    to_mode: string;
    window_min: number;
    price: string;
    verified_at: string | null;
    condition: string | null;
  }>(
    `SELECT fare_transfer_from_mode AS from_mode, fare_transfer_to_mode AS to_mode,
            fare_transfer_window_min AS window_min, fare_transfer_price AS price,
            to_char(fare_transfer_verified_at, 'YYYY-MM-DD') AS verified_at,
            fare_transfer_condition AS condition
       FROM fare_transfer_rules`,
  );
  const cov = new Map<string, Set<string>>();
  for (const r of coverage.rows) {
    const set = cov.get(r.fare_product_id) ?? new Set<string>();
    set.add(r.fare_coverage_mode);
    cov.set(r.fare_product_id, set);
  }
  return {
    products: products.rows.map(({ fare_product_price, ...p }) => ({
      ...p,
      price_cents: Math.round(Number(fare_product_price) * 100),
    })),
    coverage: cov,
    transfers: transfers.rows.map((t) => ({
      from_mode: t.from_mode,
      to_mode: t.to_mode,
      window_min: t.window_min,
      price_cents: Math.round(Number(t.price) * 100),
      verified_at: t.verified_at,
      condition: t.condition,
    })),
  };
}
