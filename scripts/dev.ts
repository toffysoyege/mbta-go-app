// `make dev`: runs the API, the web dev server, and the four live workers
// together, and starts any of them again if it exits (scripts/supervise.ts).
// Ctrl+C stops them all. `make dev DEV_ARGS=--no-workers` runs only the API
// and the web server. Run it in your own terminal so the app does not depend
// on any other session; open http://127.0.0.1:5173/. `make lite` (--lite) is
// the same on a laptop short of memory: the built web app, no npx/npm wrappers.
//
// Logs: the API's per-request lines are left out to keep the output readable;
// warnings and errors are kept.

import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { devProcs, nextFailureCount, prefixLines, restartDelayMs } from './supervise.js';

interface Proc {
  name: string;
  cmd: string[];
  /** Hide routine lines (the API logs every request at level 30). */
  quiet?: (line: string) => boolean;
}

const workers = !process.argv.includes('--no-workers');
// `make lite`: the built web app and no npx/npm wrappers (scripts/supervise.ts).
const lite = process.argv.includes('--lite');
// vite as the web workspace resolves it (npm may hoist it or not).
const viteBin = lite
  ? join(
      dirname(createRequire(join(process.cwd(), 'web/package.json')).resolve('vite/package.json')),
      'bin/vite.js',
    )
  : undefined;
const procs: Proc[] = devProcs({ workers, lite, ...(viteBin ? { viteBin } : {}) }).map((p) =>
  p.name === 'api' ? { ...p, quiet: (l: string) => l.includes('"level":30') } : p,
);

let stopping = false;
const running = new Map<string, ChildProcess>();

function start(p: Proc, failures: number): void {
  if (stopping) return;
  const startedAt = Date.now();
  const [cmd, ...args] = p.cmd as [string, ...string[]];
  // Its own process group, so a stop reaches npx's children too.
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  running.set(p.name, child);
  for (const stream of [child.stdout, child.stderr]) {
    let carry = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      const out = prefixLines(p.name, chunk, carry);
      carry = out.carry;
      for (const line of out.lines) if (!p.quiet?.(line)) console.log(line);
    });
  }
  child.on('exit', (code, signal) => {
    running.delete(p.name);
    if (stopping) return;
    const n = nextFailureCount(failures, Date.now() - startedAt);
    const wait = restartDelayMs(n);
    console.log(
      `[dev] ${p.name} exited (${signal ?? `code ${code}`}); starting it again in ${wait / 1000} s`,
    );
    setTimeout(() => start(p, n), wait);
  });
}

function stopAll(): void {
  if (stopping) return;
  stopping = true;
  console.log('[dev] stopping everything');
  for (const child of running.values()) {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  setTimeout(() => process.exit(0), 1_500);
}
process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);

// make phone serves HTTPS on the local network (WEB_HTTPS=1); say the right address.
const url = `${process.env['WEB_HTTPS'] === '1' ? 'https' : 'http'}://127.0.0.1:${process.env['WEB_PORT'] ?? '5173'}/`;
console.log(
  `[dev] starting ${procs.map((p) => p.name).join(', ')}; open ${url} (Ctrl+C stops all)`,
);
for (const p of procs) start(p, 0);
