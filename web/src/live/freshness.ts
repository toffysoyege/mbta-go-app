// Vehicle freshness on the map (PLAN 3.7). Age is measured from the feed's
// own updated_at, on the server's clock. An old position is never shown as
// current: it fades and says "Last seen", then disappears.

import {
  FEED_DOWN_S,
  VEHICLE_HIDDEN_S,
  VEHICLE_LIVE_S,
  type LiveVehicle,
} from '../../../shared/live-protocol';
import type { LiveStatus } from './client';

export type Freshness = 'live' | 'stale' | 'hidden';

export function ageSeconds(v: LiveVehicle, serverNowMs: number): number {
  return Math.max(0, Math.round((serverNowMs - Date.parse(v.updated_at)) / 1000));
}

export function freshness(ageS: number): Freshness {
  if (ageS < VEHICLE_LIVE_S) return 'live';
  if (ageS < VEHICLE_HIDDEN_S) return 'stale';
  return 'hidden';
}

/** "Live, updated 12 s ago" or "Last seen 2 min ago". */
export function freshnessLabel(ageS: number): string {
  if (freshness(ageS) === 'live') return `Live, updated ${ageS} s ago`;
  const min = Math.floor(ageS / 60);
  return `Last seen ${min} min ago`;
}

/**
 * Whether to show "Live times unavailable, showing schedules": the socket
 * has not been live for FEED_DOWN_S, or the server has received nothing
 * from the MBTA for FEED_DOWN_S (or ever).
 */
export function feedDown(opts: {
  status: LiveStatus;
  statusSinceMs: number;
  asOf: string | null;
  nowMs: number;
  serverNowMs: number;
}): boolean {
  const downFor = (opts.nowMs - opts.statusSinceMs) / 1000;
  if (opts.status !== 'live') return downFor >= FEED_DOWN_S;
  if (opts.asOf === null) return true;
  return (opts.serverNowMs - Date.parse(opts.asOf)) / 1000 >= FEED_DOWN_S;
}
