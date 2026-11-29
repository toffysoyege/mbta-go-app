// The live WebSocket (PLAN 3.6, SPEC 12). One Redis subscription per API
// process fans out to every client; riders never reach the MBTA or Redis.
//
// Per client: a subscription (bounds, routes, trip_id) filters vehicles on the
// server, so vehicles far outside the view are not sent. Each vehicle is sent
// at most once per MIN_UPDATE_INTERVAL_MS (the latest one wins), a vehicle
// that leaves the client's area is removed, and a heartbeat goes out every
// HEARTBEAT_MS. A Redis reset sends every client a fresh snapshot.

import type { FastifyInstance } from 'fastify';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import type { Vehicle } from '../../workers/src/vehicles/normalize.js';
import type {
  ChangeSignal,
  RedisClient,
  RedisVehicleStore,
} from '../../workers/src/vehicles/redis-store.js';
import {
  HEARTBEAT_MS,
  LIVE_PATH,
  MIN_UPDATE_INTERVAL_MS,
  type LiveVehicle,
  type ServerMessage,
  type SubscribeMessage,
} from '../../shared/live-protocol.js';

/** Bounds are padded by this fraction on each side, so vehicles just off screen are ready. */
const BOUNDS_PADDING = 0.25;

const subscribeSchema = z
  .object({
    type: z.literal('subscribe'),
    bounds: z
      .tuple([z.number(), z.number(), z.number(), z.number()])
      .refine(([a, b, c, d]) => a < c && b < d && a >= -180 && c <= 180 && b >= -90 && d <= 90)
      .optional(),
    routes: z.array(z.string().min(1).max(64)).max(50).optional(),
    trip_id: z.string().min(1).max(128).optional(),
  })
  .strict();

export function toLive(v: Vehicle): LiveVehicle {
  return {
    vehicle_id: v.vehicleId,
    route_id: v.routeId,
    trip_id: v.tripId,
    stop_id: v.stopId,
    label: v.label,
    direction_id: v.directionId,
    current_status: v.currentStatus,
    current_stop_sequence: v.currentStopSequence,
    bearing: v.bearing,
    speed: v.speed,
    lon: v.lon,
    lat: v.lat,
    updated_at: v.updatedAt,
    received_at: v.receivedAt,
  };
}

/** Does this subscription want this vehicle? */
export function wants(sub: SubscribeMessage, v: Vehicle): boolean {
  if (sub.trip_id !== undefined && v.tripId === sub.trip_id) return true;
  if (sub.routes !== undefined && v.routeId !== null && sub.routes.includes(v.routeId)) return true;
  if (sub.bounds === undefined) return false;
  const [minLon, minLat, maxLon, maxLat] = sub.bounds;
  const padLon = (maxLon - minLon) * BOUNDS_PADDING;
  const padLat = (maxLat - minLat) * BOUNDS_PADDING;
  return (
    v.lon >= minLon - padLon &&
    v.lon <= maxLon + padLon &&
    v.lat >= minLat - padLat &&
    v.lat <= maxLat + padLat
  );
}

class LiveClient {
  sub: SubscribeMessage | null = null;
  /** Vehicles this client holds, with the updated_at it has. */
  readonly holds = new Map<string, string>();
  private readonly lastSent = new Map<string, number>();
  private readonly pending = new Map<string, Vehicle>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    readonly ws: WebSocket,
    private readonly minIntervalMs: number,
  ) {}

  send(msg: ServerMessage): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  snapshot(asOf: string | null, vehicles: Vehicle[]): void {
    this.clearPending();
    this.holds.clear();
    const mine = this.sub ? vehicles.filter((v) => this.sub !== null && wants(this.sub, v)) : [];
    const now = Date.now();
    for (const v of mine) {
      this.holds.set(v.vehicleId, v.updatedAt);
      this.lastSent.set(v.vehicleId, now);
    }
    this.send({ type: 'snapshot', as_of: asOf, vehicles: mine.map(toLive) });
  }

  /** A vehicle changed: send it (throttled), or remove it if this client no longer wants it. */
  offer(v: Vehicle): void {
    if (!this.sub) return;
    if (!wants(this.sub, v)) {
      if (this.holds.has(v.vehicleId)) this.remove(v.vehicleId);
      return;
    }
    const held = this.holds.get(v.vehicleId);
    if (held !== undefined && held >= v.updatedAt) return; // not newer: dedup on the server too
    const since = Date.now() - (this.lastSent.get(v.vehicleId) ?? 0);
    if (since >= this.minIntervalMs && !this.timers.has(v.vehicleId)) {
      this.deliver(v);
      return;
    }
    this.pending.set(v.vehicleId, v); // the latest wins
    if (!this.timers.has(v.vehicleId)) {
      const wait = Math.max(0, this.minIntervalMs - since);
      this.timers.set(
        v.vehicleId,
        setTimeout(() => {
          this.timers.delete(v.vehicleId);
          const latest = this.pending.get(v.vehicleId);
          this.pending.delete(v.vehicleId);
          if (latest) this.deliver(latest);
        }, wait),
      );
    }
  }

  remove(id: string): void {
    this.pending.delete(id);
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
    if (this.holds.delete(id)) this.send({ type: 'remove', vehicle_id: id });
  }

  private deliver(v: Vehicle): void {
    this.holds.set(v.vehicleId, v.updatedAt);
    this.lastSent.set(v.vehicleId, Date.now());
    this.send({ type: 'upsert', vehicle: toLive(v) });
  }

  clearPending(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.pending.clear();
  }
}

export interface LiveOptions {
  store: RedisVehicleStore;
  /** A Redis connection for subscribing only. */
  subscriber: RedisClient;
  heartbeatMs?: number;
  minUpdateIntervalMs?: number;
}

export async function liveSocket(app: FastifyInstance, opts: LiveOptions): Promise<void> {
  const heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;
  const minInterval = opts.minUpdateIntervalMs ?? MIN_UPDATE_INTERVAL_MS;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const clients = new Set<LiveClient>();

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== LIVE_PATH) {
      // No other path speaks WebSocket: answer and close instead of leaving it hanging.
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
  };
  app.server.on('upgrade', onUpgrade);

  wss.on('connection', (ws: WebSocket) => {
    const client = new LiveClient(ws, minInterval);
    clients.add(client);
    ws.on('message', (raw) => {
      let parsed: SubscribeMessage;
      try {
        parsed = subscribeSchema.parse(JSON.parse(String(raw))) as SubscribeMessage;
      } catch {
        client.send({ type: 'error', error: 'invalid subscribe message' });
        return;
      }
      client.sub = parsed;
      // Every (re)subscribe gets a fresh snapshot for the new area.
      opts.store
        .snapshot()
        .then((s) => client.snapshot(s.asOf, s.vehicles))
        .catch(() => client.send({ type: 'error', error: 'live data unavailable' }));
    });
    ws.on('close', () => {
      client.clearPending();
      clients.delete(client);
    });
  });

  const onSignal = (s: ChangeSignal) => {
    if (clients.size === 0) return;
    if (s.type === 'reset') {
      void opts.store
        .snapshot()
        .then((snap) => {
          for (const c of clients) if (c.sub) c.snapshot(snap.asOf, snap.vehicles);
        })
        .catch(() => undefined); // Redis gone mid-signal: heartbeats say so
      return;
    }
    const ids = s.ids ?? [];
    if (s.type === 'remove') {
      for (const id of ids) for (const c of clients) c.remove(id);
      return;
    }
    void opts.store
      .get(ids)
      .then((vehicles) => {
        for (const v of vehicles) for (const c of clients) c.offer(v);
      })
      .catch(() => undefined);
  };
  const unsubscribe = await opts.store.subscribe(opts.subscriber, onSignal);

  // Heartbeats also carry as_of, so clients can tell a quiet socket from a
  // dead feed: if the worker stops, as_of stops moving.
  const heartbeat = setInterval(() => {
    if (clients.size === 0) return;
    opts.store
      .asOf()
      .then(
        (asOf) => ({ asOf, store: 'ok' as const }),
        () => ({ asOf: null, store: 'down' as const }),
      )
      .then(({ asOf, store }) => {
        const at = new Date().toISOString();
        for (const c of clients) c.send({ type: 'heartbeat', at, as_of: asOf, store });
      })
      .catch(() => undefined);
  }, heartbeatMs);

  app.addHook('onClose', async () => {
    clearInterval(heartbeat);
    app.server.off('upgrade', onUpgrade);
    await unsubscribe();
    for (const c of clients) {
      c.clearPending();
      c.ws.terminate();
    }
    wss.close();
  });
}
