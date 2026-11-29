// make places-parity: PLAN 6.1d-2. Runs place searches against PostgreSQL and
// against the in-memory copy (api/src/places-memory.ts) on the real data, and
// prints how often the two lists agree. Read-only.

import pg from 'pg';
import { dbSettings } from '../db/connection.js';
import { PARK_STREET } from '../api/src/places-routes.js';
import { loadPlacesSnapshot, searchSnapshot } from '../api/src/places-memory.js';
import { buildApp } from '../api/src/app.js';

const QUERIES = [
  'harv',
  'harvard',
  'park',
  'park st',
  'common',
  'fenway',
  'museum',
  'mit',
  'airport',
  'south station',
  'jamaica plain',
  'jamaca plain',
  'cambridge',
  'quincy',
  'kendall',
  'aquarium',
  'library',
  'hospital',
  'brookline',
  'somerville',
];
const CATEGORIES = ['park', 'museum', 'neighborhood,town', 'hospital', 'university'];

const db = new pg.Pool({ ...dbSettings(), max: 2 });
const app = await buildApp({ tilesDir: 'data/tiles', db, geocode: null });
const snap = await loadPlacesSnapshot(db);
console.log(`Copy: ${snap.places.length} places, ${snap.stations.length} stations`);

let same = 0;
let total = 0;
const check = async (qs: string, q: string | null, categories: string[] | null) => {
  const res = await app.inject({ url: `/api/places?${qs}` });
  const want = res.json<{ results: { id: string }[] }>().results.map((r) => r.id);
  const got = searchSnapshot(snap, { q, categories, origin: PARK_STREET, limit: 20 }).map(
    (r) => r.id,
  );
  total++;
  const top5 = want.slice(0, 5).join() === got.slice(0, 5).join();
  const all = want.join() === got.join();
  if (all) same++;
  const overlap = got.filter((id) => want.includes(id)).length;
  console.log(
    `${all ? 'SAME ' : top5 ? 'TOP5 ' : 'DIFF '} ${qs}: ${overlap}/${want.length} shared${
      all ? '' : `; first difference at ${want.findIndex((id, i) => got[i] !== id) + 1}`
    }`,
  );
};
for (const q of QUERIES) await check(`q=${encodeURIComponent(q)}`, q, null);
for (const c of CATEGORIES) await check(`category=${c}`, null, c.split(','));
console.log(`${same}/${total} lists identical`);
await app.close();
await db.end();
