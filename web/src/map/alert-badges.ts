// Service alerts on the map: a small amber warning badge beside every station
// named by an active MBTA alert (from /api/alerts, which `make alerts` fills),
// refreshed every minute. The alerts themselves are passed on to the panels
// and the trip cards; nothing here is guessed.

import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { MARKER_IMAGES } from './marker-icons';
import { STATIONS_SOURCE } from './transit-layers';

export const ALERT_STATIONS_SOURCE = 'alert-stations';
const REFRESH_MS = 60_000;

export interface ServiceAlert {
  alert_id: string;
  effect: string | null;
  severity: number | null;
  header: string | null;
  description: string | null;
  url: string | null;
  updated_at: string | null;
  received_at: string;
  routes: string[];
  stations: string[];
}

export interface AlertsData {
  checked_at: string | null;
  alerts: ServiceAlert[];
}

/** Alerts about this route or this station. */
export function alertsFor(
  alerts: ServiceAlert[],
  q: { routes?: string[]; station?: string | null },
): ServiceAlert[] {
  const routes = new Set(q.routes ?? []);
  return alerts.filter(
    (a) =>
      (q.station ? a.stations.includes(q.station) : false) || a.routes.some((r) => routes.has(r)),
  );
}

export function attachAlertBadges(
  map: MapLibreMap,
  visible: () => boolean,
  onData: (d: AlertsData) => void,
): () => void {
  map.addSource(ALERT_STATIONS_SOURCE, {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  map.addLayer({
    id: 'station-alerts',
    type: 'symbol',
    source: ALERT_STATIONS_SOURCE,
    layout: {
      visibility: visible() ? 'visible' : 'none',
      'icon-image': MARKER_IMAGES.alert,
      // Up and to the right of the station dot, so the dot stays visible.
      'icon-offset': [9, -9],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  });

  const abort = new AbortController();
  const load = async () => {
    try {
      const res = await fetch('/api/alerts', { signal: abort.signal });
      if (!res.ok) return;
      const body = (await res.json()) as AlertsData;
      onData(body);
      const stationIds = new Set(body.alerts.flatMap((a) => a.stations));
      const stations = map.getSource<GeoJSONSource>(STATIONS_SOURCE)?.serialize().data as
        { features?: { properties: { stop_id: string }; geometry: unknown }[] } | undefined;
      const features = (stations?.features ?? [])
        .filter((f) => stationIds.has(f.properties.stop_id))
        .map((f) => ({
          type: 'Feature' as const,
          geometry: f.geometry as GeoJSON.Point,
          properties: { stop_id: f.properties.stop_id },
        }));
      map
        .getSource<GeoJSONSource>(ALERT_STATIONS_SOURCE)
        ?.setData({ type: 'FeatureCollection', features });
    } catch {
      // Keep the last badges.
    }
  };
  void load();
  const timer = setInterval(() => void load(), REFRESH_MS);
  return () => {
    abort.abort();
    clearInterval(timer);
  };
}
