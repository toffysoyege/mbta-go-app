// Browser side of the live WebSocket (PLAN 3.6, SPEC 12): subscribe, take the
// snapshot, apply deltas only when newer, watch for silence, and reconnect
// with backoff. Every reconnect re-subscribes, so it starts from a fresh
// snapshot. Works with the browser WebSocket or, in tests, the `ws` package.

import {
  reconnectDelayMs,
  SILENCE_RECONNECT_MS,
  type LiveVehicle,
  type ServerMessage,
  type SubscribeMessage,
} from '../../../shared/live-protocol';

export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type LiveStatus = 'connecting' | 'live' | 'reconnecting' | 'stopped';

export interface LiveClientOptions {
  url: string;
  createSocket: (url: string) => SocketLike;
  /** Called with every vehicle the client holds whenever that set changes. */
  onVehicles?: (vehicles: ReadonlyMap<string, LiveVehicle>, asOf: string | null) => void;
  onStatus?: (status: LiveStatus) => void;
  /** Redis went down (true) or came back (false) on the server. */
  onStore?: (down: boolean) => void;
  silenceMs?: number;
  random?: () => number;
}

const OPEN = 1;

export class LiveClient {
  readonly vehicles = new Map<string, LiveVehicle>();
  /** When the server last received any vehicle change (from snapshots and heartbeats). */
  asOf: string | null = null;
  status: LiveStatus = 'connecting';
  /** Date.now() when status last changed. */
  statusSince = Date.now();
  /** Server clock minus our clock, from heartbeats, so ages ignore a wrong phone clock. */
  serverOffsetMs = 0;
  /** How many times the client has connected; a reconnect counts too. */
  connects = 0;
  /** The server cannot read Redis (PLAN 6.1c): the map falls back to polling PostgreSQL. */
  storeDown = false;
  private socket: SocketLike | null = null;
  private sub: SubscribeMessage = { type: 'subscribe' };
  private attempt = 0;
  private stopped = false;
  private silence: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly opts: LiveClientOptions) {}

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.silence);
    clearTimeout(this.retry);
    this.socket?.close();
    this.socket = null;
    this.setStatus('stopped');
  }

  /** Changes what the server sends (for example after the map pans). */
  subscribe(sub: Omit<SubscribeMessage, 'type'>): void {
    this.sub = { type: 'subscribe', ...sub };
    if (this.socket?.readyState === OPEN) this.socket.send(JSON.stringify(this.sub));
  }

  private open(): void {
    this.setStatus(this.connects === 0 ? 'connecting' : 'reconnecting');
    const socket = this.opts.createSocket(this.opts.url);
    this.socket = socket;
    socket.onopen = () => {
      this.connects++;
      this.watch();
      socket.send(JSON.stringify(this.sub));
    };
    socket.onmessage = (ev) => {
      this.watch();
      this.handle(JSON.parse(String(ev.data)) as ServerMessage);
    };
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      clearTimeout(this.silence);
      if (this.stopped) return;
      this.setStatus('reconnecting');
      const wait = reconnectDelayMs(this.attempt, this.opts.random);
      this.attempt++;
      this.retry = setTimeout(() => this.open(), wait);
    };
  }

  /** Reconnect if the server goes quiet: heartbeats arrive every 15 s. */
  private watch(): void {
    clearTimeout(this.silence);
    this.silence = setTimeout(
      () => this.socket?.close(),
      this.opts.silenceMs ?? SILENCE_RECONNECT_MS,
    );
  }

  private handle(msg: ServerMessage): void {
    if (msg.type === 'snapshot') {
      this.vehicles.clear();
      for (const v of msg.vehicles) this.vehicles.set(v.vehicle_id, v);
      this.asOf = msg.as_of;
      this.attempt = 0; // a snapshot means the connection works
      this.setStatus('live');
      this.emit();
    } else if (msg.type === 'upsert') {
      const held = this.vehicles.get(msg.vehicle.vehicle_id);
      // Dedup: ignore anything not newer than what we hold.
      if (held && Date.parse(held.updated_at) >= Date.parse(msg.vehicle.updated_at)) return;
      this.vehicles.set(msg.vehicle.vehicle_id, msg.vehicle);
      if (this.asOf === null || msg.vehicle.received_at > this.asOf) {
        this.asOf = msg.vehicle.received_at;
      }
      this.emit();
    } else if (msg.type === 'heartbeat') {
      this.serverOffsetMs = Date.parse(msg.at) - Date.now();
      const down = msg.store === 'down';
      if (down) {
        // Redis is down: keep the last as_of (it is unknown now, not "never").
        this.setStoreDown(true);
      } else {
        this.asOf = msg.as_of;
        if (this.storeDown) {
          // Redis is back: ask for a fresh snapshot (SPEC 12: every recovery starts clean).
          this.setStoreDown(false);
          if (this.socket?.readyState === OPEN) this.socket.send(JSON.stringify(this.sub));
        }
      }
      this.emit();
    } else if (msg.type === 'error' && msg.error === 'live data unavailable') {
      this.setStoreDown(true);
      this.emit();
    } else if (msg.type === 'remove') {
      if (this.vehicles.delete(msg.vehicle_id)) this.emit();
    }
  }

  private setStoreDown(down: boolean): void {
    if (down === this.storeDown) return;
    this.storeDown = down;
    this.opts.onStore?.(down);
  }

  private emit(): void {
    this.opts.onVehicles?.(this.vehicles, this.asOf);
  }

  private setStatus(s: LiveStatus): void {
    if (this.status === s) return;
    this.status = s;
    this.statusSince = Date.now();
    this.opts.onStatus?.(s);
  }
}
