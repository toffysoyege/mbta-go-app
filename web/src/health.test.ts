import { afterEach, describe, expect, it } from 'vitest';
import { currentDataSource, noteHealthDataSource, resetDataSource } from './data-source';
import { healthBanners, HEALTH_MESSAGES, type Health } from './health';

const healthy: Health = {
  checked_at: '2026-11-28T15:00:00Z',
  status: 'ok',
  services: { postgres: 'ok', redis: 'ok', otp: 'ok', geocoder: 'ok' },
  feeds: {
    vehicles: { received_at: '2026-11-28T14:59:55Z', age_s: 5, status: 'live' },
    alerts: { received_at: '2026-11-28T14:59:00Z', age_s: 60, status: 'live' },
  },
  gtfs: { feed_version: 'Fall 2026' },
  data_source: 'db',
};

describe('health banners (6.2)', () => {
  afterEach(() => resetDataSource());

  it('shows nothing when everything is up, or before the first answer', () => {
    expect(healthBanners(healthy)).toEqual([]);
    expect(healthBanners(null)).toEqual([]);
  });

  it('names OTP down, the geocoder down, and alerts not fresh', () => {
    const h: Health = {
      ...healthy,
      services: { ...healthy.services, otp: 'down', geocoder: 'down' },
      feeds: { ...healthy.feeds, alerts: { received_at: null, age_s: null, status: 'unknown' } },
    };
    expect(healthBanners(h)).toEqual([
      HEALTH_MESSAGES.otp,
      HEALTH_MESSAGES.geocoder,
      HEALTH_MESSAGES.alerts,
    ]);
  });

  it('says nothing about a geocoder that is not configured (off)', () => {
    const h: Health = { ...healthy, services: { ...healthy.services, geocoder: 'off' } };
    expect(healthBanners(h)).toEqual([]);
  });

  it("feeds PostgreSQL's state into the data source, and clears it when back", () => {
    noteHealthDataSource('none');
    expect(currentDataSource()).toBe('none');
    noteHealthDataSource('memory');
    expect(currentDataSource()).toBe('memory');
    noteHealthDataSource('db');
    expect(currentDataSource()).toBe('db');
  });
});
