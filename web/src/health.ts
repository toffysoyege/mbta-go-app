// PLAN 6.2: the interface polls GET /api/health every 60 s (SPEC-DETAILED,
// "Health endpoint") and shows the failure table's banners from it. Live
// vehicles keep their own, faster signals over the live socket (the
// 90 s feed-down banner and "Live map updates delayed"), so health adds the
// rest: OTP, the geocoder, alerts, and PostgreSQL (through the data source).

import { useEffect, useState } from 'react';
import { noteHealthDataSource } from './data-source';

export const HEALTH_POLL_MS = 60_000;

type Status = 'ok' | 'down' | 'off';
type Feed = {
  received_at: string | null;
  age_s: number | null;
  status: 'live' | 'stale' | 'unknown';
};

export interface Health {
  checked_at: string;
  status: 'ok' | 'degraded';
  services: { postgres: Status; redis: Status; otp: Status; geocoder: Status };
  feeds: { vehicles: Feed; alerts: Feed };
  gtfs: { feed_version: string | null };
  data_source: 'db' | 'memory' | 'none';
}

export const HEALTH_MESSAGES = {
  otp: 'Trip planning is temporarily unavailable',
  geocoder: 'Address search unavailable. Pick a place, station, or drop a pin',
  alerts: 'Alerts may be out of date',
} as const;

/** The banners a health answer calls for, in a fixed order. */
export function healthBanners(h: Health | null): string[] {
  if (!h) return [];
  const out: string[] = [];
  if (h.services.otp === 'down') out.push(HEALTH_MESSAGES.otp);
  if (h.services.geocoder === 'down') out.push(HEALTH_MESSAGES.geocoder);
  // Never checked counts as not fresh: unknown is never shown as current.
  if (h.feeds.alerts.status !== 'live') out.push(HEALTH_MESSAGES.alerts);
  return out;
}

/** Polls /api/health; null until the first answer (or while it cannot be reached). */
export function useHealth(intervalMs = HEALTH_POLL_MS): Health | null {
  const [health, setHealth] = useState<Health | null>(null);
  useEffect(() => {
    let stopped = false;
    const poll = async () => {
      try {
        const res = await fetch('/api/health');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const h = (await res.json()) as Health;
        if (stopped) return;
        setHealth(h);
        noteHealthDataSource(h.data_source);
      } catch {
        // The API itself is unreachable: say nothing new; requests show their own errors.
        if (!stopped) setHealth(null);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), intervalMs);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [intervalMs]);
  return health;
}
