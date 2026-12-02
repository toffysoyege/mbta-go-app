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

export interface DevProc {
  name: string;
  cmd: string[];
}

const WORKERS: [string, string][] = [
  ['vehicles', 'workers/src/vehicles/stream-cli.ts'],
  ['alerts', 'workers/src/alerts/alerts-cli.ts'],
  ['predictions', 'workers/src/predictions/predictions-cli.ts'],
  ['bikes', 'workers/src/bikes/bikes-cli.ts'],
];

/**
 * What `make dev` runs. `lite` (for `make lite`, on a laptop short of memory)
 * serves the built web app with `vite preview` instead of the dev server, and
 * starts each TypeScript process with node directly instead of through
 * npx/npm, which each keep a wrapper process alive. `viteBin` is the path to
 * vite's command-line script (only used when `lite`).
 */
export function devProcs(opts: { workers: boolean; lite: boolean; viteBin?: string }): DevProc[] {
  const ts = (file: string) =>
    opts.lite ? ['node', '--import', 'tsx', file] : ['npx', 'tsx', file];
  const web = opts.lite
    ? [
        'node',
        opts.viteBin ?? 'web/node_modules/.bin/vite',
        'preview',
        '--config',
        'web/vite.config.ts',
      ]
    : ['npm', 'run', 'dev', '-w', 'web'];
  return [
    { name: 'api', cmd: ts('api/src/server.ts') },
    { name: 'web', cmd: web },
    ...(opts.workers ? WORKERS.map(([name, file]) => ({ name, cmd: ts(file) })) : []),
  ];
}
