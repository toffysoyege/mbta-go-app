// postJson never turns a cancelled or unreadable answer into an empty result
// (an empty "plan" once crashed the Directions panel after End trip).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, planTrip } from './api';

const at = { lon: -71.06, lat: 42.35 };
const rider = { category: 'adult' as const, pass: null };
afterEach(() => vi.unstubAllGlobals());

function stubFetch(json: () => Promise<unknown>, ok = true, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok, status, headers: new Headers(), json })),
  );
}

describe('postJson', () => {
  it('rejects an unreadable answer instead of returning an empty plan', async () => {
    stubFetch(() => Promise.reject(new SyntaxError('Unexpected end of JSON')));
    await expect(planTrip(at, at, rider)).rejects.toBeInstanceOf(ApiError);
  });

  it('keeps a cancelled request cancelled', async () => {
    const abort = new AbortController();
    abort.abort();
    const err = new DOMException('aborted', 'AbortError');
    stubFetch(() => Promise.reject(err));
    await expect(planTrip(at, at, rider, abort.signal)).rejects.toBe(err);
  });

  it("passes the server's own error message on", async () => {
    stubFetch(async () => ({ error: 'Trip planning is temporarily unavailable' }), false, 503);
    await expect(planTrip(at, at, rider)).rejects.toThrow(
      'Trip planning is temporarily unavailable',
    );
  });
});
