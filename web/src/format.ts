// Display helpers. Unknown values are said plainly, never shown as zero.

import type { Walk } from './api';

export function formatDistance(m: number): string {
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`;
}

export function formatWalk(walk: Walk, straightLineM: number): string {
  if (walk.status === 'otp') {
    const min = Math.max(1, Math.ceil(walk.duration_s / 60));
    return `${min} min walk · ${formatDistance(walk.distance_m)}`;
  }
  return `Walk time unknown · ${formatDistance(straightLineM)} in a straight line`;
}

export function distanceOrigin(from: 'near' | 'park_street'): string {
  return from === 'near' ? 'from your location' : 'from Park Street';
}

/** "8:41" in Boston time, whatever the device's time zone. */
export function formatClock(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  })
    .format(new Date(iso))
    .replace(/\s?[AP]M$/, '');
}

export function minutesBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 60_000);
}
