// Keeps local processes running for `make dev`: when one exits (a crash, or
// the system's out-of-memory killer on a small machine), it starts again
// after a short, growing pause. Pure helpers here; scripts/dev.ts runs them.

/** Pause before a restart: 2 s, then doubling, at most 30 s. */
export function restartDelayMs(failuresInRow: number): number {
  return Math.min(30_000, 2_000 * 2 ** Math.max(0, failuresInRow - 1));
}

/** A run this long counts as healthy: the next failure starts the pauses over. */
export const HEALTHY_RUN_MS = 60_000;

export function nextFailureCount(failuresInRow: number, uptimeMs: number): number {
  return uptimeMs >= HEALTHY_RUN_MS ? 1 : failuresInRow + 1;
}

/** Prefixes each complete line of output with the process name. */
export function prefixLines(
  name: string,
  chunk: string,
  carry: string,
): {
  lines: string[];
  carry: string;
} {
  const parts = (carry + chunk).split('\n');
  const rest = parts.pop() ?? '';
  return { lines: parts.map((l) => `[${name}] ${l}`), carry: rest };
}
