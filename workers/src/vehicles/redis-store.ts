// Latest state per vehicle in Redis, with pub/sub change signals (PLAN 3.4,
// SPEC 2 and 12). Redis holds the state; pub/sub only signals that something
// changed (ids, never positions), and readers then fetch from Redis.
//
// Keys, under a prefix (default "live:"):
//   vehicles         hash: vehicle_id -> vehicle JSON
//   vehicles:as_of   our received time of the latest applied change
//   vehicles:seq     a counter bumped on every applied change
// Channel:
//   vehicles:changed {"seq":n,"type":"reset"} or {"seq":n,"type":"upsert"|"remove","ids":[...]}

import { createClient } from 'redis';
import type { Vehicle } from './normalize.js';
import type { VehicleChange } from './state.js';

export type RedisClient = ReturnType<typeof createClient>;

export interface ChangeSignal {
  seq: number;
  type: 'reset' | 'upsert' | 'remove';
  ids?: string[];
}

// Upsert only when strictly newer than what Redis holds. updatedAt values are
// toISOString() output (fixed-width UTC), so string order is time order.
const UPSERT_LUA = `
local cur = redis.call('HGET', KEYS[1], ARGV[1])
if cur then
  local held = cjson.decode(cur)['updatedAt']
  if held >= ARGV[3] then return 0 end
end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('SET', KEYS[2], ARGV[4])
local seq = redis.call('INCR', KEYS[3])
redis.call('PUBLISH', KEYS[4], '{"seq":' .. seq .. ',"type":"upsert","ids":' .. cjson.encode({ARGV[1]}) .. '}')
return 1
`;

const REMOVE_LUA = `
if redis.call('HDEL', KEYS[1], ARGV[1]) == 0 then return 0 end
redis.call('SET', KEYS[2], ARGV[2])
local seq = redis.call('INCR', KEYS[3])
redis.call('PUBLISH', KEYS[4], '{"seq":' .. seq .. ',"type":"remove","ids":' .. cjson.encode({ARGV[1]}) .. '}')
return 1
`;

// ARGV: as_of, then id, json, id, json, ...
const RESET_LUA = `
redis.call('DEL', KEYS[1])
for i = 2, #ARGV, 2 do
  redis.call('HSET', KEYS[1], ARGV[i], ARGV[i + 1])
end
redis.call('SET', KEYS[2], ARGV[1])
local seq = redis.call('INCR', KEYS[3])
redis.call('PUBLISH', KEYS[4], '{"seq":' .. seq .. ',"type":"reset"}')
return seq
`;

export class RedisVehicleStore {
  readonly keys: { hash: string; asOf: string; seq: string; channel: string };

  constructor(
    private readonly redis: RedisClient,
    prefix = 'live:',
  ) {
    this.keys = {
      hash: `${prefix}vehicles`,
      asOf: `${prefix}vehicles:as_of`,
      seq: `${prefix}vehicles:seq`,
      channel: `${prefix}vehicles:changed`,
    };
  }

  private get keyList(): string[] {
    return [this.keys.hash, this.keys.asOf, this.keys.seq, this.keys.channel];
  }

  /** Applies one change; returns false when Redis already held something as new. */
  async apply(change: VehicleChange): Promise<boolean> {
    if (change.type === 'reset') {
      const asOf = latestReceived(change.vehicles) ?? new Date().toISOString();
      const args = [asOf, ...change.vehicles.flatMap((v) => [v.vehicleId, JSON.stringify(v)])];
      await this.redis.eval(RESET_LUA, { keys: this.keyList, arguments: args });
      return true;
    }
    if (change.type === 'upsert') {
      const v = change.vehicle;
      const res = await this.redis.eval(UPSERT_LUA, {
        keys: this.keyList,
        arguments: [v.vehicleId, JSON.stringify(v), v.updatedAt, v.receivedAt],
      });
      return res === 1;
    }
    const res = await this.redis.eval(REMOVE_LUA, {
      keys: this.keyList,
      arguments: [change.vehicleId, new Date().toISOString()],
    });
    return res === 1;
  }

  /** Every vehicle Redis holds, with the as_of time and the change counter. */
  async snapshot(): Promise<{ asOf: string | null; seq: number; vehicles: Vehicle[] }> {
    const [all, asOf, seq] = await Promise.all([
      this.redis.hGetAll(this.keys.hash),
      this.redis.get(this.keys.asOf),
      this.redis.get(this.keys.seq),
    ]);
    return {
      asOf,
      seq: Number(seq ?? 0),
      vehicles: Object.values(all).map((s) => JSON.parse(s) as Vehicle),
    };
  }

  /** Our received time of the latest applied change, or null if there has been none. */
  asOf(): Promise<string | null> {
    return this.redis.get(this.keys.asOf);
  }

  /** Reads some vehicles by id; missing ones are left out. */
  async get(ids: string[]): Promise<Vehicle[]> {
    if (ids.length === 0) return [];
    const rows = await this.redis.hmGet(this.keys.hash, ids);
    return rows
      .filter((s): s is string => typeof s === 'string')
      .map((s) => JSON.parse(s) as Vehicle);
  }

  /** Subscribes to change signals on a separate connection. Returns an unsubscribe function. */
  async subscribe(
    subscriber: RedisClient,
    onSignal: (s: ChangeSignal) => void,
  ): Promise<() => Promise<void>> {
    await subscriber.subscribe(this.keys.channel, (message) => {
      onSignal(JSON.parse(message) as ChangeSignal);
    });
    return () => subscriber.unsubscribe(this.keys.channel);
  }
}

function latestReceived(vehicles: Vehicle[]): string | null {
  let latest: string | null = null;
  for (const v of vehicles) if (latest === null || v.receivedAt > latest) latest = v.receivedAt;
  return latest;
}

export function redisUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env['REDIS_URL'] ?? `redis://127.0.0.1:${env['REDIS_PORT'] ?? '6379'}`;
}
