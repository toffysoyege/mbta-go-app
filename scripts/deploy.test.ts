// The production setup keeps the privacy and safety rules (PLAN 6.5c,
// SPEC-DETAILED "Reverse proxy and server logs"): only the proxy is public,
// IPs are truncated, query strings are dropped, logs are kept 14 days, every
// service restarts by itself, and OTP stays 2.10.0.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Service {
  image?: string;
  ports?: string[];
  restart?: string;
  command?: string[];
}
// merge: the app services share settings through a YAML anchor (<<: *app).
const compose = parse(readFileSync('docker-compose.prod.yml', 'utf8'), { merge: true }) as {
  services: Record<string, Service>;
};
const caddy = readFileSync('deploy/Caddyfile', 'utf8');
const dockerfile = readFileSync('Dockerfile', 'utf8');
const dockerignore = readFileSync('.dockerignore', 'utf8');

describe('production stack', () => {
  it('publishes ports only on the reverse proxy', () => {
    const published = Object.entries(compose.services)
      .filter(([, s]) => (s.ports ?? []).length > 0)
      .map(([name]) => name);
    expect(published).toEqual(['web']);
  });

  it('restarts every long-running service, and pins OTP 2.10.0', () => {
    for (const [name, s] of Object.entries(compose.services)) {
      expect(s.restart, name).toBe(name === 'migrate' ? 'no' : 'unless-stopped');
    }
    expect(compose.services['otp']?.image).toBe('opentripplanner/opentripplanner:2.10.0');
    // Serves a graph built beforehand; never builds on start.
    expect(compose.services['otp']?.command).toEqual(['--load', '--serve']);
  });

  it('runs the API and all four live workers', () => {
    const cmd = (n: string) => compose.services[n]?.command?.join(' ') ?? '';
    expect(cmd('api')).toMatch(/api\/src\/server\.ts/);
    for (const w of [
      'vehicles/stream-cli',
      'alerts/alerts-cli',
      'predictions/predictions-cli',
      'bikes/bikes-cli',
    ]) {
      expect(
        Object.values(compose.services).some((s) => s.command?.join(' ').includes(w)),
        w,
      ).toBe(true);
    }
  });
});

describe('reverse proxy logs (Caddyfile)', () => {
  it('truncates client IPs to /24 (IPv4) and /48 (IPv6)', () => {
    for (const field of ['request>remote_ip', 'request>client_ip']) {
      expect(caddy).toMatch(new RegExp(`${field} ip_mask \\{\\s*ipv4 24\\s*ipv6 48\\s*\\}`));
    }
  });

  it('drops query strings and identifying headers, and keeps logs 14 days', () => {
    expect(caddy).toMatch(/request>uri regexp "\\\?\.\*\$" ""/);
    for (const h of ['Cookie', 'Authorization', 'X-Forwarded-For', 'Referer'])
      expect(caddy).toContain(`request>headers>${h} delete`);
    expect(caddy).toMatch(/roll_keep_for 336h/);
  });

  it('sends the API, the live socket, and tiles to the API, and serves the built app', () => {
    expect(caddy).toMatch(/handle \/api\/\* \{\s*reverse_proxy api:3000/);
    expect(caddy).toMatch(/handle \/tiles\/\* \{\s*reverse_proxy api:3000/);
    expect(caddy).toMatch(/try_files \{path\} \/index\.html/);
  });
});

describe('image', () => {
  it('pins Node 20 and Caddy 2.8, and never copies secrets or local data into the build', () => {
    expect(dockerfile).toMatch(/^FROM node:20\.\d+\.\d+-bookworm-slim AS app$/m);
    expect(dockerfile).toMatch(/^FROM caddy:2\.8\.\d+-alpine AS web$/m);
    for (const p of ['.env', 'node_modules', 'data', 'otp', '.git']) {
      expect(dockerignore.split('\n'), p).toContain(p);
    }
  });
});
