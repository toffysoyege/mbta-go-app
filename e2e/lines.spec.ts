// PLAN 2.4: the map draws the real route lines and stations from our API.
// Needs the GTFS import in the local database (make import).

import { expect, test } from '@playwright/test';

interface MapHandle {
  loaded(): boolean;
  isSourceLoaded(id: string): boolean;
  getLayer(id: string): unknown;
  querySourceFeatures(id: string): { properties: Record<string, unknown> }[];
}

test('draws the Red Line branches, a bus route, and stations', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const lines = page.waitForResponse((r) => r.url().endsWith('/api/map/lines'));
  await page.goto('/');
  const body = (await (await lines).json()) as {
    features: { properties: { route_id: string; route_type: number; drawn_because: string } }[];
  };
  const red = body.features.filter((f) => f.properties.route_id === 'Red');
  expect(red.length).toBeGreaterThanOrEqual(4); // two branches, both directions
  expect(red.every((f) => f.properties.drawn_because === 'canonical')).toBe(true);
  const buses = body.features.filter((f) => f.properties.route_type === 3);
  expect(buses.some((f) => f.properties.drawn_because === 'typical')).toBe(true);

  await page.waitForFunction(
    () => {
      const map = (window as unknown as { __liveTMap?: MapHandle }).__liveTMap;
      return (
        map?.getLayer('stations') !== undefined &&
        map.isSourceLoaded('transit-lines') &&
        map.isSourceLoaded('transit-stations')
      );
    },
    undefined,
    { timeout: 30_000 },
  );

  // Around Park Street both the Red Line and bus lines are in view.
  const shown = await page.evaluate(() => {
    const map = (window as unknown as { __liveTMap: MapHandle }).__liveTMap;
    const ids = new Set(
      map.querySourceFeatures('transit-lines').map((f) => f.properties['route_id']),
    );
    const types = new Set(
      map.querySourceFeatures('transit-lines').map((f) => f.properties['route_type']),
    );
    const stations = map
      .querySourceFeatures('transit-stations')
      .map((f) => f.properties['stop_name']);
    return { red: ids.has('Red'), bus: types.has(3), parkStreet: stations.includes('Park Street') };
  });
  expect(shown).toEqual({ red: true, bus: true, parkStreet: true });
  await expect(page.getByText('Route lines unavailable')).toHaveCount(0);
  expect(errors).toEqual([]);

  await page.screenshot({ path: 'test-results/lines.png' });
});

// PLAN 6.5 (MVP acceptance): tapping a station shows its name and lines; Park
// Street has the Red Line and all four Green Line routes.
test('tapping Park Street shows its name, the Red Line, and the four Green Line routes', async ({
  page,
}) => {
  await page.goto('/');
  await page.waitForFunction(
    () => {
      const map = (window as unknown as { __liveTMap?: MapHandle }).__liveTMap;
      return map?.getLayer('stations') !== undefined && map.isSourceLoaded('transit-stations');
    },
    undefined,
    { timeout: 30_000 },
  );
  // Centre the map on Park Street, close in, and tap the station dot.
  const point = await page.evaluate(async () => {
    const map = (
      window as unknown as {
        __liveTMap: MapHandle & {
          jumpTo(o: { center: [number, number]; zoom: number }): void;
          once(ev: string, cb: () => void): void;
          project(c: [number, number]): { x: number; y: number };
        };
      }
    ).__liveTMap;
    const park = map
      .querySourceFeatures('transit-stations')
      .find((f) => f.properties['stop_name'] === 'Park Street') as unknown as
      { geometry: { coordinates: [number, number] } } | undefined;
    if (!park) return null;
    const at = park.geometry.coordinates;
    await new Promise<void>((resolve) => {
      map.once('idle', () => resolve());
      map.jumpTo({ center: at, zoom: 16 });
    });
    return map.project(at);
  });
  expect(point).not.toBeNull();
  const box = await page.getByTestId('map').boundingBox();
  await page.mouse.click((box?.x ?? 0) + (point?.x ?? 0), (box?.y ?? 0) + (point?.y ?? 0));

  // The info panel (frontend refinement) shows the station's name and lines.
  const panel = page.getByTestId('info-panel');
  await expect(panel).toContainText('Park Street');
  await expect(panel.getByRole('list', { name: 'Lines' }).getByRole('listitem')).toHaveText([
    'Red Line',
    'Green Line B',
    'Green Line C',
    'Green Line D',
    'Green Line E',
  ]);
  // No arrival times are invented: the panel says they are not available.
  await expect(panel).toContainText('Not available for stations yet');
  await page.getByRole('button', { name: 'Close details' }).click();
  await expect(panel).toHaveCount(0);
});
