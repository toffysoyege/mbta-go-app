// The Bluebikes gates (SPEC-DETAILED, "Bluebikes in OTP is not done until it
// passes these checks"; docs/PLAN.md Phase 7). Pure decisions here; the live
// run is bikes-check-cli.ts (make bikes-check).

import { metersApart } from './geo.js';

export interface GateResult {
  gate: number;
  name: string;
  ok: boolean;
  detail: string;
}

/** Evenly spaced stations by id, so a run is repeatable: n of them. */
export function sampleIds(ids: string[], n: number): string[] {
  const sorted = [...ids].sort();
  if (sorted.length <= n) return sorted;
  const step = sorted.length / n;
  return Array.from({ length: n }, (_, i) => sorted[Math.floor(i * step)] as string);
}

/** Gate 2: OTP's station position within this distance of station_information. */
export const LOCATION_TOLERANCE_M = 25;

export function locationsMatch(
  ours: { id: string; lat: number; lon: number }[],
  otp: Map<string, { lat: number; lon: number }>,
): { ok: boolean; worstM: number; missing: string[] } {
  let worst = 0;
  const missing: string[] = [];
  for (const s of ours) {
    const o = otp.get(s.id);
    if (!o) {
      missing.push(s.id);
      continue;
    }
    worst = Math.max(worst, metersApart(s.lat, s.lon, o.lat, o.lon));
  }
  return { ok: missing.length === 0 && worst <= LOCATION_TOLERANCE_M, worstM: worst, missing };
}

/**
 * Gate 6: OTP's count for a station agrees with ours from the same refresh
 * cycle or the next one. before/after are our counts one cycle apart; otp
 * is OTP's count taken between them, otpAfter OTP's count after the cycle.
 */
export function countWithinOneCycle(
  before: number | null,
  after: number | null,
  otp: number | null,
  otpAfter: number | null,
): boolean {
  const ours = [before, after].filter((v): v is number => v !== null);
  return (otp !== null && ours.includes(otp)) || (otpAfter !== null && otpAfter === after);
}
