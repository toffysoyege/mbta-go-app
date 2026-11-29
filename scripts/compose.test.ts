import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface ComposeService {
  image?: string;
  healthcheck?: { test?: unknown };
  restart?: string;
  ports?: string[];
}

interface ComposeFile {
  services?: Record<string, ComposeService>;
}

const composePath = fileURLToPath(new URL('../docker-compose.yml', import.meta.url));
const compose = parse(readFileSync(composePath, 'utf8')) as ComposeFile;
const services = compose.services ?? {};

describe('docker-compose.yml', () => {
  it('pins the versions from the spec', () => {
    expect(services['postgres']?.image).toMatch(/^postgis\/postgis:16-3(\.\d+)?$/);
    expect(services['redis']?.image).toMatch(/^redis:7(\.|-|$)/);
    expect(services['otp']?.image).toBe('opentripplanner/opentripplanner:2.10.0');
  });

  it('restarts a service the system kills, but not one stopped on purpose', () => {
    for (const name of ['postgres', 'redis', 'otp']) {
      expect(services[name]?.restart, name).toBe('unless-stopped');
    }
  });

  it('gives every service a health check', () => {
    for (const name of ['postgres', 'redis', 'otp']) {
      expect(services[name]?.healthcheck?.test, name).toBeDefined();
    }
  });

  it('binds published ports to localhost only', () => {
    for (const [name, service] of Object.entries(services)) {
      for (const port of service.ports ?? []) {
        expect(port, name).toMatch(/^127\.0\.0\.1:/);
      }
    }
  });
});
