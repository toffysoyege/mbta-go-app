import {
  addProtocol,
  Map as MapLibreMap,
  LngLatBounds,
  Popup,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
  type GeoJSONSourceSpecification,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Protocol } from 'pmtiles';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../components/ui/button';
import { interfaceColors, markerColors, PARK_STREET } from '../theme';
import { basemapStyle, MAP_BOUNDS } from './style';
import { addMarkerImages, MARKER_IMAGES } from './marker-icons';
import {
  LINES_SOURCE,
  prepareStations,
  setNetworkFaded,
  STATIONS_SOURCE,
  transitLayers,
} from './transit-layers';
import { attachVehicles, type TripVehicleListener, type VehiclesHandle } from './vehicles';
import {
  ROUTE_SOURCE,
  ROUTE_STOPS_SOURCE,
  routeData,
  routeIdsOf,
  routeLayers,
  routeStopsData,
  alternativesPaint,
} from './route-layer';
import { decodePolyline } from './polyline';
import { MAX_PINS } from './pins';
import { attachStationSelect } from './station-popup';
import { attachAlertBadges, type AlertsData } from './alert-badges';
import { attachBikeDocks, type BikeDocksData } from './bike-docks';
import { applyLayers, type LayerVisibility, DEFAULT_LAYERS } from './layers';
import { addSelectionLayer, setSelectionPoint } from './selection';
import { MapControls } from './MapControls';
import type { Selection } from '../info/selection';
import type { SelectedVehicle } from './vehicles';
import type { PlanLeg } from '../api';
import {
  LIMITED_MESSAGE,
  noteDataSource,
  OUT_OF_DATE_MESSAGE,
  useDataSource,
} from '../data-source';
import { healthBanners, useHealth } from '../health';

// MapLibre 6 finds its worker next to its own module, which breaks once Vite
// pre-bundles it; point it at the file Vite serves instead (same origin).
setWorkerUrl(workerUrl);

let protocolAdded = false;

export const PINS_SOURCE = 'place-pins';
export const ENDS_SOURCE = 'trip-ends';

type Ends = MapViewProps['ends'];

function endsData(ends: Ends): GeoJSONSourceSpecification['data'] {
  const points = [
    ends?.from ? { at: ends.from, role: 'from', color: markerColors.start } : null,
    ends?.to ? { at: ends.to, role: 'to', color: markerColors.destination } : null,
  ].filter((p) => p !== null);
  return {
    type: 'FeatureCollection',
    features: points.map((p) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.at.lon, p.at.lat] },
      properties: { role: p.role, color: p.color },
    })),
  };
}

export interface Pin {
  id: string;
  name: string;
  lon: number;
  lat: number;
}

async function getJson(
  path: string,
  signal: AbortSignal,
): Promise<GeoJSONSourceSpecification['data']> {
  const res = await fetch(path, { signal });
  noteDataSource(path, res);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as GeoJSONSourceSpecification['data'];
}

function pinData(pins: Pin[]): GeoJSONSourceSpecification['data'] {
  return {
    type: 'FeatureCollection',
    features: pins.slice(0, MAX_PINS).map((p) => ({
      type: 'Feature',
      id: p.id,
      geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: { id: p.id, name: p.name },
    })),
  };
}

const ALTERNATIVES_SOURCE = 'trip-alternatives';
const SELECTED_PLACE_SOURCE = 'selected-place';

function pointData(at: [number, number] | null): GeoJSONSourceSpecification['data'] {
  return {
    type: 'FeatureCollection',
    features: at
      ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: at }, properties: {} }]
      : [],
  };
}

function setAlternativesPaint(map: MapLibreMap, routeOpen: boolean): void {
  if (!map.getLayer('trip-alternatives')) return;
  const paint = alternativesPaint(routeOpen);
  map.setPaintProperty('trip-alternatives', 'line-color', paint['line-color']);
  map.setPaintProperty('trip-alternatives', 'line-width', paint['line-width']);
  map.setPaintProperty('trip-alternatives', 'line-opacity', paint['line-opacity']);
}

const ME_SOURCE = 'my-location';

function meData(at: { lon: number; lat: number } | null): GeoJSONSourceSpecification['data'] {
  return {
    type: 'FeatureCollection',
    features: at
      ? [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [at.lon, at.lat] },
            properties: {},
          },
        ]
      : [],
  };
}

function alternativesData(options: PlanLeg[][]): GeoJSONSourceSpecification['data'] {
  return {
    type: 'FeatureCollection',
    features: options.flatMap((legs) =>
      legs
        .filter((l) => l.geometry)
        .map((l) => ({
          type: 'Feature' as const,
          geometry: { type: 'LineString' as const, coordinates: decodePolyline(l.geometry ?? '') },
          properties: {},
        })),
    ),
  };
}

export interface MapViewProps {
  /** Place pins, filtered together with the Places list (SPEC 8). */
  pins?: Pin[];
  /** Fly here when it changes, such as when a place page opens. */
  focus?: { lon: number; lat: number } | null;
  onPinClick?: (id: string) => void;
  /** The trip's start and destination, drawn as A and B. */
  ends?: {
    from: { lon: number; lat: number } | null;
    to: { lon: number; lat: number } | null;
  } | null;
  /** A pin dropped by right-click, to use as the start or the destination. */
  onDropPin?: (which: 'from' | 'to', at: { lon: number; lat: number }) => void;
  /** Legs of the trip option the rider opened, drawn on the map. */
  route?: PlanLeg[] | null;
  /** The rider's trip_id to follow and highlight (PLAN 5.3c), or null. */
  followTripId?: string | null;
  /** The followed trip's vehicle, with its age on the server's clock. */
  onTripVehicle?: TripVehicleListener;
  /** Controls drawn over the map (Expand, Hide list). */
  children?: ReactNode;
  /** Which layers to show (Layers menu). */
  layers?: LayerVisibility;
  onLayers?: (v: LayerVisibility) => void;
  /** Bluebikes docks and their layer toggle, once the server says they are enabled. */
  bikesEnabled?: boolean;
  /** The selected thing, ringed on the map; taps on the map select. */
  selection?: Selection;
  onSelect?: (s: Selection) => void;
  /** Where a selected place is, for its ring. */
  selectedPlaceAt?: [number, number] | null;
  /** The selected vehicle's latest data, for the info panel. */
  onSelectedVehicle?: (v: SelectedVehicle | null) => void;
  /** Active alerts, for the panels and the trip cards. */
  onAlerts?: (a: AlertsData) => void;
  /** The rider's location, once shared (Use my location); drawn as a dot. */
  myLocation?: { lon: number; lat: number } | null;
  /** The My location button: ask for the location (only on this tap). */
  onLocate?: () => void;
  /** The other trip options, drawn faintly under the open one. */
  alternatives?: PlanLeg[][];
  /** The info panel, drawn over the bottom of the map. */
  panel?: ReactNode;
}

/** Re-center shows once the rider has panned the target this far off center. */
export const RECENTER_PX = 80;
const DEFAULT_ZOOM = 13;

export function MapView({
  pins = [],
  focus = null,
  route = null,
  ends = null,
  onDropPin,
  onPinClick,
  followTripId = null,
  onTripVehicle,
  children,
  layers = DEFAULT_LAYERS,
  onLayers,
  bikesEnabled = false,
  selection = null,
  onSelect,
  selectedPlaceAt = null,
  onSelectedVehicle,
  onAlerts,
  myLocation = null,
  onLocate,
  alternatives = [],
  panel,
}: MapViewProps) {
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const selectedVehicleRef = useRef(onSelectedVehicle);
  selectedVehicleRef.current = onSelectedVehicle;
  const alertsRef = useRef(onAlerts);
  alertsRef.current = onAlerts;
  const [loaded, setLoaded] = useState(false);
  const [bikeDocks, setBikeDocks] = useState<BikeDocksData | null>(null);
  const followRef = useRef(followTripId);
  followRef.current = followTripId;
  const tripVehicleRef = useRef(onTripVehicle);
  tripVehicleRef.current = onTripVehicle;
  const routeRef = useRef<PlanLeg[] | null>(route);
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const pinsRef = useRef<Pin[]>(pins);
  const clickRef = useRef(onPinClick);
  const dropRef = useRef(onDropPin);
  const endsRef = useRef(ends);
  // Where Re-center returns to: the open place, else Park Street.
  const targetRef = useRef<{ center: [number, number]; zoom: number }>({
    center: PARK_STREET,
    zoom: DEFAULT_ZOOM,
  });
  const [linesUnavailable, setLinesUnavailable] = useState(false);
  const [offCenter, setOffCenter] = useState(false);
  const [feedIsDown, setFeedDown] = useState(false);
  // PLAN 6.1c: Redis down on the server; vehicles come from PostgreSQL every 15 s.
  const [liveDelayed, setLiveDelayed] = useState(false);
  // PLAN 6.1d-3 and 6.1e: answers from the API's in-memory copy, or from no copy.
  const dataSource = useDataSource();
  // PLAN 6.2: /api/health every 60 s for OTP, the geocoder, alerts, and PostgreSQL.
  const health = useHealth();
  const vehiclesRef = useRef<VehiclesHandle | null>(null);
  const cleanupsRef = useRef<(() => void)[]>([]);
  const meRef = useRef(myLocation);
  const alternativesRef = useRef(alternatives);
  clickRef.current = onPinClick;
  dropRef.current = onDropPin;

  /** Fit the open trip option on screen (also the Fit route button). */
  const fitRoute = (legs: PlanLeg[] | null) => {
    const map = mapRef.current;
    const coords = (legs ?? []).flatMap((l) => (l.geometry ? decodePolyline(l.geometry) : []));
    const first = coords[0];
    if (!map || !first) return;
    const b = coords.reduce((acc, c) => acc.extend(c), new LngLatBounds(first, first));
    map.fitBounds(b, { padding: 60, maxZoom: 16 });
  };

  const recenter = () => {
    mapRef.current?.flyTo({ ...targetRef.current });
    setOffCenter(false);
  };

  useEffect(() => {
    if (!container.current) return;
    if (!protocolAdded) {
      addProtocol('pmtiles', new Protocol().tile);
      protocolAdded = true;
    }
    const map = new MapLibreMap({
      container: container.current,
      style: basemapStyle(window.location.origin),
      maxBounds: [
        [MAP_BOUNDS[0][0] - 0.2, MAP_BOUNDS[0][1] - 0.2],
        [MAP_BOUNDS[1][0] + 0.2, MAP_BOUNDS[1][1] + 0.2],
      ],
      minZoom: 9,
      maxZoom: 18,
      attributionControl: { compact: true },
      // No label fade: with live vehicles the labels are placed again on every
      // redraw, and a 300 ms fade each time kept the map repainting nonstop.
      fadeDuration: 0,
    });
    mapRef.current = map;
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    // Exposed for the Playwright checks.
    (window as unknown as { __liveTMap?: MapLibreMap }).__liveTMap = map;

    const abort = new AbortController();
    const cleanups: (() => void)[] = [];
    cleanupsRef.current = cleanups;
    map.on('load', () => {
      addMarkerImages(map);
      map.addSource(PINS_SOURCE, {
        type: 'geojson',
        data: pinData(pinsRef.current),
        // Overlapping place pins group into a count bubble until zoom 15.
        cluster: true,
        clusterMaxZoom: 14,
        clusterRadius: 30,
      });
      Promise.all([
        getJson('/api/map/lines', abort.signal),
        getJson('/api/map/stations', abort.signal),
      ])
        .then(([lines, stations]) => {
          map.addSource(LINES_SOURCE, { type: 'geojson', data: lines });
          map.addSource(STATIONS_SOURCE, { type: 'geojson', data: prepareStations(stations) });
          for (const layer of transitLayers()) map.addLayer(layer);
          // Tap a station for its name, lines, and alerts in the info panel.
          attachStationSelect(map, (station) => selectRef.current?.({ kind: 'station', station }));
          cleanups.push(
            attachAlertBadges(
              map,
              () => layersRef.current.stations,
              (a) => alertsRef.current?.(a),
            ),
          );
        })
        .catch((err: unknown) => {
          if (abort.signal.aborted) return;
          console.warn('route lines unavailable', err);
          setLinesUnavailable(true);
        })
        .finally(() => {
          if (abort.signal.aborted) return;
          // The other trip options, faint, under the open one.
          map.addSource(ALTERNATIVES_SOURCE, {
            type: 'geojson',
            data: alternativesData(alternativesRef.current),
          });
          map.addLayer(
            {
              id: 'trip-alternatives',
              type: 'line',
              source: ALTERNATIVES_SOURCE,
              layout: { 'line-cap': 'round', 'line-join': 'round' },
              paint: alternativesPaint((routeRef.current?.length ?? 0) > 0),
              // Under the network: where an option rides a line, the line's own
              // color shows; the gray marks walks and the parts off the network.
            },
            map.getLayer('bus-lines') ? 'bus-lines' : undefined,
          );
          // Live vehicles above the lines and stations (PLAN 3.7), pins on top.
          map.addSource(ROUTE_SOURCE, { type: 'geojson', data: routeData(routeRef.current) });
          map.addSource(ROUTE_STOPS_SOURCE, {
            type: 'geojson',
            data: routeStopsData(routeRef.current),
          });
          for (const layer of routeLayers()) map.addLayer(layer);
          setNetworkFaded(map, (routeRef.current?.length ?? 0) > 0);
          // Start (A) and destination (B) markers, SPEC 9 colors.
          map.addSource(ENDS_SOURCE, { type: 'geojson', data: endsData(endsRef.current) });
          // The prototype's A and B pins, tip on the point.
          map.addLayer({
            id: 'trip-ends',
            type: 'symbol',
            source: ENDS_SOURCE,
            layout: {
              'icon-image': [
                'match',
                ['get', 'role'],
                'from',
                MARKER_IMAGES.start,
                MARKER_IMAGES.destination,
              ],
              'icon-anchor': 'bottom',
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
            },
          });
          vehiclesRef.current = attachVehicles(
            map,
            setFeedDown,
            (v, age) => tripVehicleRef.current?.(v, age),
            setLiveDelayed,
            {
              onSelect: (vehicleId) => selectRef.current?.({ kind: 'vehicle', vehicleId }),
              onSelectedVehicle: (v) => selectedVehicleRef.current?.(v),
              onSelectedPosition: (at) => setSelectionPoint(map, at),
            },
          );
          vehiclesRef.current.setKinds({
            trains: layersRef.current.trains,
            buses: layersRef.current.buses,
          });
          vehiclesRef.current.setTrip(followRef.current);
          vehiclesRef.current.setRoutes(routeIdsOf(routeRef.current));
          (window as unknown as { __liveTMapLive?: unknown }).__liveTMapLive =
            vehiclesRef.current.live;
          // The prototype's purple place pins, tip on the place.
          map.addLayer({
            id: 'place-clusters',
            type: 'circle',
            source: PINS_SOURCE,
            filter: ['has', 'point_count'],
            paint: {
              'circle-color': markerColors.place,
              'circle-radius': 12,
              'circle-stroke-color': '#FFFFFF',
              'circle-stroke-width': 2,
            },
          });
          map.addLayer({
            id: 'place-cluster-count',
            type: 'symbol',
            source: PINS_SOURCE,
            filter: ['has', 'point_count'],
            layout: {
              'text-field': ['get', 'point_count_abbreviated'],
              'text-font': ['Noto Sans Medium'],
              'text-size': 11,
              'text-allow-overlap': true,
            },
            paint: { 'text-color': '#FFFFFF' },
          });
          map.addLayer({
            id: 'place-pins',
            type: 'symbol',
            source: PINS_SOURCE,
            filter: ['!', ['has', 'point_count']],
            layout: {
              'icon-image': MARKER_IMAGES.place,
              'icon-anchor': 'bottom',
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
            },
          });
          // The selected place: a larger pin on top of the others (drawn even
          // when it is not among the first MAX_PINS), ringed at its head.
          map.addSource(SELECTED_PLACE_SOURCE, { type: 'geojson', data: pointData(null) });
          map.addLayer({
            id: 'place-pin-selected',
            type: 'symbol',
            source: SELECTED_PLACE_SOURCE,
            layout: {
              'icon-image': MARKER_IMAGES.placeSelected,
              'icon-anchor': 'bottom',
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
            },
          });
          // The rider's location once shared: a dark dot with a white edge.
          map.addSource(ME_SOURCE, { type: 'geojson', data: meData(meRef.current) });
          map.addLayer({
            id: 'my-location',
            type: 'circle',
            source: ME_SOURCE,
            paint: {
              'circle-radius': 7,
              'circle-color': interfaceColors.foreground,
              'circle-stroke-color': '#FFFFFF',
              'circle-stroke-width': 3,
            },
          });
          addSelectionLayer(map);
          applyLayers(map, layersRef.current);
          setLoaded(true);
        });
    });
    // Right-click (or a long press, where the browser maps it to one) drops a
    // pin that can be the trip's start or destination (PLAN 4.5b-3).
    const pinPopup = new Popup({ closeButton: true, offset: 4 });
    map.on('contextmenu', (e) => {
      const at = { lon: e.lngLat.lng, lat: e.lngLat.lat };
      const box = document.createElement('div');
      box.className = 'flex gap-2 pr-4';
      for (const [label, which] of [
        ['From here', 'from'],
        ['To here', 'to'],
      ] as const) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.className = 'h-7 rounded-md border border-border bg-card px-2 text-xs hover:bg-muted';
        b.onclick = () => {
          pinPopup.remove();
          dropRef.current?.(which, at);
        };
        box.appendChild(b);
      }
      pinPopup.setLngLat(e.lngLat).setDOMContent(box).addTo(map);
    });
    map.on('click', 'place-pins', (e) => {
      const id: unknown = e.features?.[0]?.properties['id'];
      if (typeof id === 'string') clickRef.current?.(id);
    });
    // A place bubble opens up: zoom in on it.
    map.on('click', 'place-clusters', (e) => {
      const f = e.features?.[0];
      if (!f) return;
      map.easeTo({
        center: (f.geometry as unknown as { coordinates: [number, number] }).coordinates,
        zoom: map.getZoom() + 2,
      });
    });
    map.on('mouseenter', 'place-pins', () => {
      map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', 'place-pins', () => {
      map.getCanvas().style.cursor = '';
    });

    // Only moves the rider makes (drag, wheel, pinch, keys) can put the map
    // off center; our own flyTo calls have no originalEvent.
    map.on('moveend', (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return;
      const here = map.project(targetRef.current.center);
      const mid = { x: map.getCanvas().clientWidth / 2, y: map.getCanvas().clientHeight / 2 };
      setOffCenter(Math.hypot(here.x - mid.x, here.y - mid.y) > RECENTER_PX);
    });

    // Layout changes (Expand, Hide list, the phone sheet) resize the map.
    const resize = new ResizeObserver(() => map.resize());
    resize.observe(container.current);

    return () => {
      abort.abort();
      for (const c of cleanups) c();
      vehiclesRef.current?.stop();
      vehiclesRef.current = null;
      resize.disconnect();
      mapRef.current = null;
      map.remove();
    };
  }, []);

  useEffect(() => {
    pinsRef.current = pins;
    mapRef.current?.getSource<GeoJSONSource>(PINS_SOURCE)?.setData(pinData(pins));
  }, [pins]);

  useEffect(() => {
    endsRef.current = ends;
    mapRef.current?.getSource<GeoJSONSource>(ENDS_SOURCE)?.setData(endsData(ends));
  }, [ends]);

  // Layers menu: show and hide groups; trains and buses are filtered in vehicles.ts.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    applyLayers(map, layers);
    vehiclesRef.current?.setKinds({ trains: layers.trains, buses: layers.buses });
  }, [layers, loaded]);

  // Bluebikes docks, once the server says Bluebikes are enabled.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded || !bikesEnabled || map.getSource('bike-docks')) return;
    cleanupsRef.current.push(
      attachBikeDocks(
        map,
        () => layersRef.current.bikes,
        setBikeDocks,
        (dock, at) => selectRef.current?.({ kind: 'bike', dock, at }),
      ),
    );
  }, [bikesEnabled, loaded]);

  // The selection ring: a vehicle's follows it as it moves (vehicles.ts).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loaded) return;
    vehiclesRef.current?.setSelected(selection?.kind === 'vehicle' ? selection.vehicleId : null);
    const placeAt = selection?.kind === 'place' ? selectedPlaceAt : null;
    const at =
      selection?.kind === 'station'
        ? selection.station.at
        : selection?.kind === 'bike'
          ? selection.at
          : placeAt;
    // A selected place is its own larger, dark-edged pin; the ring skips it.
    if (selection?.kind !== 'vehicle') setSelectionPoint(map, at, placeAt ? 'place' : 'other');
    map.getSource<GeoJSONSource>(SELECTED_PLACE_SOURCE)?.setData(pointData(placeAt));
    // The small pin under the selected one is hidden, so only one pin shows.
    if (map.getLayer('place-pins')) {
      map.setFilter(
        'place-pins',
        selection?.kind === 'place'
          ? ['all', ['!', ['has', 'point_count']], ['!=', ['get', 'id'], selection.id]]
          : ['!', ['has', 'point_count']],
      );
    }
  }, [selection, selectedPlaceAt, loaded]);

  useEffect(() => {
    meRef.current = myLocation;
    mapRef.current?.getSource<GeoJSONSource>(ME_SOURCE)?.setData(meData(myLocation));
  }, [myLocation]);

  useEffect(() => {
    alternativesRef.current = alternatives;
    mapRef.current
      ?.getSource<GeoJSONSource>(ALTERNATIVES_SOURCE)
      ?.setData(alternativesData(alternatives));
    // Comparing options with none open: fit them all on screen.
    if (!routeRef.current?.length && alternatives.length) fitRoute(alternatives.flat());
  }, [alternatives]);

  // Follow the rider's own vehicle (PLAN 5.3c).
  useEffect(() => vehiclesRef.current?.setTrip(followTripId), [followTripId]);

  // The open trip option, drawn over everything but the pins (PLAN 4.5b). While
  // it is open the rest of the network fades and only its routes' vehicles
  // show (PLAN 6.7); after Start, followTripId narrows that to the rider's own.
  useEffect(() => {
    routeRef.current = route;
    const map = mapRef.current;
    const source = map?.getSource<GeoJSONSource>(ROUTE_SOURCE);
    if (!map || !source) return;
    source.setData(routeData(route));
    map.getSource<GeoJSONSource>(ROUTE_STOPS_SOURCE)?.setData(routeStopsData(route));
    setNetworkFaded(map, (route?.length ?? 0) > 0);
    setAlternativesPaint(map, (route?.length ?? 0) > 0);
    vehiclesRef.current?.setRoutes(routeIdsOf(route));
    fitRoute(route);
  }, [route]);

  useEffect(() => {
    if (!focus) return;
    targetRef.current = { center: [focus.lon, focus.lat], zoom: 15 };
    mapRef.current?.flyTo({ ...targetRef.current });
    setOffCenter(false);
  }, [focus]);

  return (
    <div className="relative h-full w-full">
      <div ref={container} className="h-full w-full" data-testid="map" />
      <div className="pointer-events-none absolute left-3 right-14 top-3 flex flex-col items-start gap-2">
        <div className="pointer-events-auto flex gap-2">{children}</div>
        {feedIsDown && (
          <div
            role="status"
            className="pointer-events-auto rounded-md border border-border bg-card px-3 py-2 text-sm"
          >
            Live times unavailable, showing schedules.
          </div>
        )}
        {liveDelayed && (
          <div
            role="status"
            className="pointer-events-auto rounded-md border border-border bg-card px-3 py-2 text-sm"
          >
            Live map updates delayed
          </div>
        )}
        {linesUnavailable && (
          <div
            role="status"
            className="pointer-events-auto rounded-md border border-border bg-card px-3 py-2 text-sm"
          >
            Route lines unavailable
          </div>
        )}
        {healthBanners(health).map((message) => (
          <div
            key={message}
            role="status"
            className="pointer-events-auto rounded-md border border-border bg-card px-3 py-2 text-sm"
          >
            {message}
          </div>
        ))}
        {dataSource !== 'db' && (
          <div
            role="status"
            className="pointer-events-auto rounded-md border border-border bg-card px-3 py-2 text-sm"
          >
            {dataSource === 'none' ? LIMITED_MESSAGE : OUT_OF_DATE_MESSAGE}
          </div>
        )}
      </div>
      <MapControls
        layers={layers}
        bikesEnabled={bikesEnabled}
        {...(bikeDocks ? { bikesStatus: bikeDocks.status } : {})}
        onLayers={(v) => onLayers?.(v)}
        {...(onLocate ? { onLocate } : {})}
        {...(route && route.length ? { onFitRoute: () => fitRoute(route) } : {})}
        {...(selection ? { onClearSelection: () => onSelect?.(null) } : {})}
      />
      {panel}
      {offCenter && (
        <Button
          variant="outline"
          size="sm"
          onClick={recenter}
          className="absolute bottom-8 left-1/2 -translate-x-1/2"
        >
          Re-center
        </Button>
      )}
    </div>
  );
}
