// Live vehicles on the map (PLAN 3.7). Positions come over our own WebSocket;
// age is measured from the feed's updated_at on the server's clock:
// under 60 s drawn normally, then faded with "Last seen", hidden after 5 min.
// Vehicles glide between positions (glide.ts) and point where they head
// (vehicle-icons.ts).

import {
  type ExpressionSpecification,
  type GeoJSONSource,
  type Map as MapLibreMap,
} from 'maplibre-gl';
import {
  FALLBACK_PATH,
  FALLBACK_POLL_MS,
  LIVE_PATH,
  type LiveVehicle,
} from '../../../shared/live-protocol';
import { interfaceColors, transitColors } from '../theme';
import { LiveClient, type SocketLike } from '../live/client';
import { ageSeconds, feedDown, freshness } from '../live/freshness';
import { drawIntervalFor, FrameMeter, Glide, nextDrawDelay } from './glide';
import { MARKER_IMAGES } from './marker-icons';
import { routeNumberColor, routeNumberPill } from './transit-layers';
import { attachVehicleIcons, iconRotation, vehicleIconName } from './vehicle-icons';

export const VEHICLES_SOURCE = 'vehicles';
const BUS_CLUSTERS_SOURCE = 'vehicle-bus-clusters';
/**
 * Each bus is drawn from this zoom; below it, buses group into quiet count
 * bubbles and lone buses are small dots, so the default city view (zoom 13)
 * reads as the subway with buses around it, not a field of yellow cars.
 */
export const BUS_DETAIL_ZOOM = 13.5;
/** Bus route numbers show from this zoom (and on the selected bus at any zoom). */
export const ROUTE_LABEL_ZOOM = 15;

interface RouteInfo {
  color: string;
  name: string;
  /** A bus (GTFS route_type 3, not the Silver Line), drawn smaller than trains. */
  bus: boolean;
  /** The number riders know a bus route by ("1", "39", "SL1"); null for trains. */
  number: string | null;
  silver: boolean;
}

async function loadRoutes(signal: AbortSignal): Promise<Map<string, RouteInfo>> {
  const res = await fetch('/api/routes?type=0,1,3', { signal });
  if (!res.ok) throw new Error(`/api/routes: HTTP ${res.status}`);
  const body = (await res.json()) as {
    routes: {
      route_id: string;
      route_short_name: string | null;
      route_long_name: string | null;
      route_color: string | null;
      route_type: number;
    }[];
  };
  return new Map(
    body.routes.map((r) => [
      r.route_id,
      {
        color: r.route_color ? `#${r.route_color}` : interfaceColors['muted-foreground'],
        // Buses go by number ("Route 1", "SL1"); trains by line ("Green Line E").
        name:
          r.route_type === 3
            ? r.route_short_name?.startsWith('SL')
              ? `Silver Line ${r.route_short_name}`
              : `Route ${r.route_short_name ?? r.route_id}`
            : (r.route_long_name ?? r.route_short_name ?? r.route_id),
        // The Silver Line is a bus in GTFS but is drawn like rapid transit (SPEC 9).
        bus: r.route_type === 3 && r.route_color?.toUpperCase() !== '7C878E',
        number: r.route_type === 3 ? r.route_short_name : null,
        silver: r.route_color?.toUpperCase() === '7C878E',
      },
    ]),
  );
}

export interface VehiclesHandle {
  live: LiveClient;
  /**
   * Follow the rider's trip (PLAN 5.3c): it is subscribed wherever it is, it
   * is the only vehicle drawn (SPEC 8, "show only your vehicle"), and
   * highlighted. null goes back to every vehicle in view.
   */
  setTrip(tripId: string | null): void;
  /**
   * PLAN 6.7: while a trip option is open, draw only its routes' vehicles
   * (subscribed wherever they are). null goes back to every vehicle in view.
   */
  setRoutes(routeIds: string[] | null): void;
  /** Layers menu: draw trains and buses or not. The rider's own vehicle always shows. */
  setKinds(kinds: { trains: boolean; buses: boolean }): void;
  /** The vehicle in the info panel: labelled, ringed, and reported as it moves. null clears it. */
  setSelected(vehicleId: string | null): void;
  stop(): void;
}

/** The selected vehicle as the info panel shows it; null once it is gone or too old. */
export interface SelectedVehicle {
  vehicle: LiveVehicle;
  ageS: number;
  routeName: string;
  color: string;
}

export interface VehicleSelectOptions {
  /** A tap on a vehicle. */
  onSelect?: (vehicleId: string) => void;
  /** The selected vehicle's latest data, whenever it changes. */
  onSelectedVehicle?: (v: SelectedVehicle | null) => void;
  /** Where the selected vehicle is drawn now, for the selection ring. */
  onSelectedPosition?: (at: [number, number] | null) => void;
}

/** The followed trip's vehicle and its age on the server's clock, or nulls. */
export type TripVehicleListener = (vehicle: LiveVehicle | null, ageS: number | null) => void;

/** Call after the map's load event and the transit layers are added. */
export function attachVehicles(
  map: MapLibreMap,
  onFeedDown: (down: boolean) => void,
  onTripVehicle: TripVehicleListener = () => undefined,
  onDelayed: (delayed: boolean) => void = () => undefined,
  select: VehicleSelectOptions = {},
): VehiclesHandle {
  let trip: string | null = null;
  let kinds = { trains: true, buses: true };
  let selected: string | null = null;
  let lastSelectedKey = '';
  let focusRoutes: Set<string> | null = null;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const glide = new Glide(() => reducedMotion?.matches ?? false);
  let lastMine = '';
  // PLAN 6.1c: with Redis down, the PostgreSQL copy, polled every 15 s.
  let fallback: {
    vehicles: Map<string, LiveVehicle>;
    asOf: string | null;
    offsetMs: number;
  } | null = null;
  let poller: ReturnType<typeof setInterval> | undefined;
  const poll = async () => {
    const b = map.getBounds();
    const params = new URLSearchParams({
      bbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
        .map((n) => n.toFixed(5))
        .join(','),
      ...(trip ? { trip_id: trip } : {}),
    });
    try {
      const res = await fetch(`${FALLBACK_PATH}?${params}`, { signal: abort.signal });
      if (!res.ok) return;
      const body = (await res.json()) as {
        at: string;
        as_of: string | null;
        vehicles: LiveVehicle[];
      };
      if (!live.storeDown) return; // Redis came back meanwhile
      fallback = {
        vehicles: new Map(body.vehicles.map((v) => [v.vehicle_id, v])),
        asOf: body.as_of,
        offsetMs: Date.parse(body.at) - Date.now(),
      };
      render();
    } catch {
      // Keep the last copy; its ages keep growing, so it fades and hides by itself.
    }
  };
  const onStore = (down: boolean) => {
    onDelayed(down);
    clearInterval(poller);
    if (down) {
      void poll();
      poller = setInterval(() => void poll(), FALLBACK_POLL_MS);
    } else {
      fallback = null;
    }
    render();
  };
  const abort = new AbortController();
  let routes = new Map<string, RouteInfo>();
  loadRoutes(abort.signal)
    .then((r) => {
      routes = r;
      render();
    })
    .catch(() => undefined); // colors fall back to gray; positions still show

  map.addSource(VEHICLES_SOURCE, {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });
  attachVehicleIcons(map);
  // The rider's own vehicle: a dashed ring under it (prototype "Your train").
  map.addLayer({
    id: 'vehicles-mine-ring',
    type: 'symbol',
    source: VEHICLES_SOURCE,
    filter: ['get', 'mine'],
    layout: {
      'icon-image': MARKER_IMAGES.mineRing,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  });
  // Zoomed out, buses group into count bubbles; from BUS_DETAIL_ZOOM each bus shows.
  map.addSource(BUS_CLUSTERS_SOURCE, {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    cluster: true,
    clusterMaxZoom: Math.floor(BUS_DETAIL_ZOOM),
    clusterRadius: 36,
  });
  // A lone bus below the detail zoom: a small yellow dot, so no bus vanishes.
  map.addLayer({
    id: 'vehicle-bus-dots',
    type: 'circle',
    source: BUS_CLUSTERS_SOURCE,
    maxzoom: BUS_DETAIL_ZOOM,
    filter: ['!', ['has', 'point_count']],
    paint: {
      'circle-color': transitColors.bus,
      'circle-radius': 3.5,
      'circle-stroke-color': '#FFFFFF',
      'circle-stroke-width': 1,
      'circle-opacity': ['case', ['get', 'stale'], 0.35, 1],
      'circle-stroke-opacity': ['case', ['get', 'stale'], 0.35, 1],
      'circle-pitch-scale': 'viewport',
    },
  });
  // Bubbles stay quiet: a white disc with a thin bus-yellow ring and a small
  // count, below the trains, so they say "buses here" without competing.
  map.addLayer({
    id: 'vehicle-bus-clusters',
    type: 'circle',
    source: BUS_CLUSTERS_SOURCE,
    maxzoom: BUS_DETAIL_ZOOM,
    filter: ['has', 'point_count'],
    paint: {
      'circle-color': interfaceColors.card,
      'circle-opacity': 0.92,
      'circle-radius': ['step', ['get', 'point_count'], 8, 10, 10, 40, 12],
      'circle-stroke-color': transitColors.bus,
      'circle-stroke-width': 2,
      'circle-pitch-scale': 'viewport',
    },
  });
  map.addLayer({
    id: 'vehicle-bus-cluster-count',
    type: 'symbol',
    source: BUS_CLUSTERS_SOURCE,
    maxzoom: BUS_DETAIL_ZOOM,
    filter: ['has', 'point_count'],
    layout: {
      'text-field': ['get', 'point_count_abbreviated'],
      'text-font': ['Noto Sans Medium'],
      'text-size': 9,
      'text-allow-overlap': true,
    },
    paint: { 'text-color': interfaceColors['muted-foreground'] },
  });
  map.addLayer({
    id: 'vehicles-buses',
    type: 'symbol',
    source: VEHICLES_SOURCE,
    minzoom: BUS_DETAIL_ZOOM,
    filter: ['all', ['get', 'bus'], ['!', ['get', 'mine']], ['!', ['get', 'selected']]],
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-rotate': ['get', 'rotate'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
    paint: { 'icon-opacity': ['case', ['get', 'stale'], 0.35, 1] },
  });
  map.addLayer({
    id: 'vehicles',
    type: 'symbol',
    source: VEHICLES_SOURCE,
    // Trains, the rider's own vehicle, and the selected bus at every zoom.
    filter: ['any', ['get', 'mine'], ['get', 'selected'], ['!', ['get', 'bus']]],
    layout: {
      // A train or bus car in its line color, headlight first (vehicle-icons.ts).
      'icon-image': ['get', 'icon'],
      'icon-rotate': ['get', 'rotate'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      // Draw order: trains, the selected vehicle, then the rider's own on top.
      'symbol-sort-key': ['case', ['get', 'mine'], 3, ['get', 'selected'], 2, 1],
    },
    paint: {
      // Faded when the position is more than 60 s old (SPEC-DETAILED freshness).
      'icon-opacity': ['case', ['get', 'stale'], 0.35, 1],
    },
  });
  // Each bus's route number on a pill just above it ("1", "39", "SL1"). Labels
  // that would collide are dropped, so dense areas stay readable; the rider's
  // own vehicle has its "Your bus" label instead.
  const isSilver: ExpressionSpecification = ['==', ['get', 'silver'], true];
  map.addLayer({
    id: 'vehicles-route-labels',
    type: 'symbol',
    source: VEHICLES_SOURCE,
    // Only from street level, so the city view is not a field of numbers;
    // the selected vehicle is labelled at any zoom (below).
    minzoom: ROUTE_LABEL_ZOOM,
    filter: ['all', ['has', 'route_number'], ['!', ['get', 'mine']]],
    layout: {
      'text-field': ['get', 'route_number'],
      'text-font': ['Noto Sans Medium'],
      'text-size': 11,
      'text-offset': [0, -1.55],
      'icon-image': routeNumberPill(isSilver),
      'icon-text-fit': 'both',
      'icon-text-fit-padding': [1, 4, 1, 4],
      'symbol-sort-key': ['case', ['get', 'stale'], 1, 0],
    },
    paint: {
      'text-color': routeNumberColor(isSilver),
      'text-opacity': ['case', ['get', 'stale'], 0.35, 1],
      'icon-opacity': ['case', ['get', 'stale'], 0.35, 1],
    },
  });
  // The selected vehicle's route number, at any zoom.
  map.addLayer({
    id: 'vehicles-selected-label',
    type: 'symbol',
    source: VEHICLES_SOURCE,
    filter: [
      'all',
      ['==', ['get', 'selected'], true],
      ['has', 'route_number'],
      ['!', ['get', 'mine']],
    ],
    layout: {
      'text-field': ['get', 'route_number'],
      'text-font': ['Noto Sans Medium'],
      'text-size': 12,
      'text-offset': [0, -1.6],
      'text-allow-overlap': true,
      'icon-image': routeNumberPill(isSilver),
      'icon-text-fit': 'both',
      'icon-text-fit-padding': [2, 5, 2, 5],
      'icon-allow-overlap': true,
    },
    paint: { 'text-color': routeNumberColor(isSilver) },
  });
  map.addLayer({
    id: 'vehicles-mine-label',
    type: 'symbol',
    source: VEHICLES_SOURCE,
    filter: ['get', 'mine'],
    layout: {
      'text-field': ['get', 'mine_label'],
      'text-font': ['Noto Sans Medium'],
      'text-size': 13,
      'text-offset': [0, -2.6],
      'text-allow-overlap': true,
      'text-ignore-placement': true,
      'icon-image': MARKER_IMAGES.pillDark,
      'icon-text-fit': 'both',
      'icon-text-fit-padding': [2, 6, 2, 6],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
    paint: { 'text-color': interfaceColors.card },
  });

  const origin = window.location.origin.replace(/^http/, 'ws');
  const live = new LiveClient({
    url: `${origin}${LIVE_PATH}`,
    // The browser WebSocket matches SocketLike at runtime; its handler
    // signatures are just more specific than the interface's.
    createSocket: (u) => new WebSocket(u) as unknown as SocketLike,
    onVehicles: () => scheduleRender(),
    onStatus: () => render(),
    onStore,
  });

  let lastDown: boolean | null = null;
  // The latest features, drawn at their gliding positions, at most every
  // DRAW_INTERVAL_MS: one setData redraws every vehicle and its labels.
  let current: { id: string; props: Record<string, unknown> }[] = [];
  let lastDraw = 0;
  // How long this device takes per map frame, to pace the redraws.
  const frames = new FrameMeter();
  const onFrame = () => frames.frame(performance.now());
  map.on('render', onFrame);
  function draw(): void {
    const now = performance.now();
    lastDraw = now;
    const features = current.map(({ id, props }) => ({
      type: 'Feature' as const,
      id,
      geometry: { type: 'Point' as const, coordinates: glide.position(id, now) ?? [0, 0] },
      properties: props,
    }));
    map.getSource<GeoJSONSource>(VEHICLES_SOURCE)?.setData({ type: 'FeatureCollection', features });
    // The bus bubbles only matter zoomed out; skip the work otherwise.
    if (map.getZoom() < BUS_DETAIL_ZOOM + 0.5) {
      map.getSource<GeoJSONSource>(BUS_CLUSTERS_SOURCE)?.setData({
        type: 'FeatureCollection',
        features: features.filter(
          (f) => f.properties['bus'] && !f.properties['mine'] && !f.properties['selected'],
        ),
      });
    }
    if (selected !== null) {
      select.onSelectedPosition?.(glide.position(selected, now));
    }
    if (glide.moving(now)) scheduleDraw();
  }
  let drawFrame = 0;
  let drawTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleDraw(): void {
    if (drawFrame || drawTimer) return;
    // A timer paces the redraws; the animation frame skips them in a hidden tab.
    drawTimer = setTimeout(
      () => {
        drawTimer = undefined;
        drawFrame = requestAnimationFrame(() => {
          drawFrame = 0;
          draw();
        });
      },
      nextDrawDelay(lastDraw, performance.now(), drawIntervalFor(frames.medianMs())),
    );
  }

  function render(): void {
    const fb = live.storeDown ? fallback : null;
    const serverNow = Date.now() + (fb ? fb.offsetMs : live.serverOffsetMs);
    const now = performance.now();
    const next: typeof current = [];
    let mine: LiveVehicle | null = null;
    let mineAge: number | null = null;
    for (const v of (fb ? fb.vehicles : live.vehicles).values()) {
      const age = ageSeconds(v, serverNow);
      const f = freshness(age);
      const isMine = trip !== null && v.trip_id === trip;
      if (isMine && (mineAge === null || age < mineAge)) {
        mine = v;
        mineAge = age;
      }
      if (f === 'hidden') continue; // older than 5 min: not drawn at all
      if (trip !== null && !isMine) continue; // following a trip: only your vehicle
      const routeIsBus = v.route_id ? (routes.get(v.route_id)?.bus ?? false) : false;
      if (!isMine && (routeIsBus ? !kinds.buses : !kinds.trains)) continue; // Layers menu
      // A trip option open: only its routes' vehicles (PLAN 6.7).
      if (trip === null && focusRoutes && !(v.route_id && focusRoutes.has(v.route_id))) continue;
      const route = v.route_id ? routes.get(v.route_id) : undefined;
      const color = route?.color ?? interfaceColors['muted-foreground'];
      glide.set(v.vehicle_id, [v.lon, v.lat], now);
      next.push({
        id: v.vehicle_id,
        props: {
          vehicle_id: v.vehicle_id,
          route_id: v.route_id,
          route_name: route?.name ?? v.route_id ?? 'Unknown route',
          color,
          stale: f === 'stale',
          age_s: age,
          mine: isMine,
          bus: route?.bus ?? false,
          bearing: v.bearing,
          rotate: iconRotation(v.bearing),
          icon: vehicleIconName(color, route?.bus ? 'bus' : 'train', isMine),
          mine_label: route?.bus ? 'Your bus' : 'Your train',
          selected: v.vehicle_id === selected,
          ...(route?.number ? { route_number: route.number, silver: route.silver } : {}),
        },
      });
    }
    current = next;
    glide.keepOnly(new Set(next.map((n) => n.id)));
    // The selected vehicle's latest data for the info panel, when it changes.
    if (selected !== null) {
      const sv = (fb ? fb.vehicles : live.vehicles).get(selected);
      const age = sv ? ageSeconds(sv, serverNow) : null;
      const gone = !sv || age === null || freshness(age) === 'hidden';
      const key = gone
        ? ''
        : `${sv.updated_at}|${sv.stop_id}|${sv.current_status}|${freshness(age)}`;
      if (key !== lastSelectedKey) {
        lastSelectedKey = key;
        if (gone) {
          select.onSelectedVehicle?.(null);
        } else {
          const r = sv.route_id ? routes.get(sv.route_id) : undefined;
          select.onSelectedVehicle?.({
            vehicle: sv,
            ageS: age,
            routeName: r?.name ?? sv.route_id ?? 'Unknown route',
            color: r?.color ?? interfaceColors['muted-foreground'],
          });
        }
      }
    }
    // Tell the app about the rider's vehicle when it changes (or its freshness does).
    const key = mine
      ? `${mine.vehicle_id}|${mine.updated_at}|${mine.stop_id}|${mine.current_status}|${freshness(mineAge ?? 0)}`
      : '';
    if (key !== lastMine) {
      lastMine = key;
      onTripVehicle(mine, mineAge);
    }
    scheduleDraw();
    const down = feedDown({
      status: live.status,
      statusSinceMs: live.statusSince,
      // With Redis down, the PostgreSQL copy's newest time says whether the feed itself is alive.
      asOf: live.storeDown ? (fallback?.asOf ?? live.asOf) : live.asOf,
      nowMs: Date.now(),
      serverNowMs: serverNow,
    });
    if (down !== lastDown) {
      lastDown = down;
      onFeedDown(down);
    }
  }

  // At most one redraw per animation frame, however many deltas arrive.
  let frame = 0;
  function scheduleRender(): void {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  }
  // Ages keep growing without messages, so re-check every 5 s.
  const ticker = setInterval(render, 5000);

  const subscribe = () => {
    const b = map.getBounds();
    live.subscribe({
      bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
      ...(trip ? { trip_id: trip } : {}),
      ...(focusRoutes?.size ? { routes: [...focusRoutes] } : {}),
    });
  };
  map.on('moveend', subscribe);
  subscribe();
  live.start();

  // A tap selects the vehicle; the info panel shows it (no popup).
  for (const layer of ['vehicles', 'vehicles-buses', 'vehicle-bus-dots']) {
    map.on('click', layer, (e) => {
      const id: unknown = e.features?.[0]?.properties['vehicle_id'];
      if (typeof id === 'string') select.onSelect?.(id);
    });
    map.on('mouseenter', layer, () => {
      map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', layer, () => {
      map.getCanvas().style.cursor = '';
    });
  }
  // A bus bubble opens up: zoom in on it.
  map.on('click', 'vehicle-bus-clusters', (e) => {
    const f = e.features?.[0];
    if (!f) return;
    map.easeTo({
      center: (f.geometry as unknown as { coordinates: [number, number] }).coordinates,
      zoom: BUS_DETAIL_ZOOM + 0.5,
    });
  });

  return {
    live,
    setTrip(tripId) {
      if (tripId === trip) return;
      trip = tripId;
      lastMine = '\u0000'; // report again for the new trip
      subscribe();
      render();
    },
    setRoutes(routeIds) {
      const next = routeIds ? new Set(routeIds) : null;
      const same =
        next === focusRoutes ||
        (next &&
          focusRoutes &&
          next.size === focusRoutes.size &&
          [...next].every((r) => focusRoutes?.has(r)));
      if (same) return;
      focusRoutes = next;
      subscribe();
      render();
    },
    setKinds(next) {
      if (next.trains === kinds.trains && next.buses === kinds.buses) return;
      kinds = { ...next };
      render();
    },
    setSelected(vehicleId) {
      if (vehicleId === selected) return;
      selected = vehicleId;
      lastSelectedKey = '\u0000';
      render();
    },
    stop() {
      abort.abort();
      clearInterval(ticker);
      clearInterval(poller);
      if (frame) cancelAnimationFrame(frame);
      if (drawFrame) cancelAnimationFrame(drawFrame);
      clearTimeout(drawTimer);
      map.off('render', onFrame);
      map.off('moveend', subscribe);
      live.stop();
    },
  };
}
