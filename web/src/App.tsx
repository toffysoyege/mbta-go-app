import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  getConfig,
  type LonLat,
  type PlacePage as PlacePageData,
  type PlaceResult,
  type PlanLeg,
} from './api';
import { Button } from './components/ui/button';
import { DirectionsTab, loadRider, type Endpoint } from './directions/DirectionsTab';
import { useReroute } from './nav/useReroute';
import { latestPosition, walkingHint } from './nav/gps';
import { useGps } from './nav/useGps';
import { cn } from './lib/utils';
import { MapView, type Pin } from './map/MapView';
import { InfoPanel } from './info/InfoPanel';
import { ErrorBoundary } from './components/ErrorBoundary';
import { sameSelection, type Selection } from './info/selection';
import type { ServiceAlert } from './map/alert-badges';
import { loadLayers, saveLayers, type LayerVisibility } from './map/layers';
import type { SelectedVehicle } from './map/vehicles';
import { isActive, navReducer, selectRoute, type NavEvent, type NavState } from './nav/machine';
import { NavigationPanel, PromptBar } from './nav/NavigationView';
import { boardingEvent, followedTripId, vehicleUnavailable } from './nav/vehicle-match';
import type { LiveVehicle } from '../../shared/live-protocol';
import { PlacesTab } from './places/PlacesTab';
import { sendTripMetric, tripMetric, tripStart, type TripStart } from './nav/trip-metric';

type Tab = 'places' | 'directions';

/** Navigation for the active trip, or null while planning (PLAN 5.2). */
type NavAction = NavEvent | { type: 'begin'; state: NavState } | { type: 'clear' };
function appNavReducer(state: NavState | null, action: NavAction): NavState | null {
  if (action.type === 'begin') return action.state;
  if (action.type === 'clear') return null;
  if (!state) return state;
  const next = navReducer(state, action);
  return next.status === 'cancelled' ? null : next;
}

export function App() {
  const [tab, setTab] = useState<Tab>('places');
  // One selection at a time (place, station, vehicle, or Bluebikes dock), shown
  // in the info panel over the map and ringed on it (frontend refinement).
  const [selection, setSelection] = useState<Selection>(null);
  const [selectedPlaceAt, setSelectedPlaceAt] = useState<[number, number] | null>(null);
  const [selectedVehicle, setSelectedVehicle] = useState<SelectedVehicle | null>(null);
  const [alerts, setAlerts] = useState<ServiceAlert[]>([]);
  const [layers, setLayersState] = useState<LayerVisibility>(loadLayers);
  const setLayers = useCallback((v: LayerVisibility) => {
    setLayersState(v);
    saveLayers(v);
  }, []);
  const [bikesEnabled, setBikesEnabled] = useState(false);
  const [options, setOptions] = useState<PlanLeg[][]>([]);
  const select = useCallback((next: Selection) => {
    setSelection((cur) => (sameSelection(cur, next) ? cur : next));
    if (next?.kind !== 'place') setSelectedPlaceAt(null);
    if (next?.kind !== 'vehicle') setSelectedVehicle(null);
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    getConfig(abort.signal)
      .then((c) => setBikesEnabled(c.bikes_enabled))
      .catch(() => setBikesEnabled(false));
    return () => abort.abort();
  }, []);
  const [listed, setListed] = useState<PlaceResult[]>([]);
  const [focus, setFocus] = useState<LonLat | null>(null);
  const [myLocation, setMyLocation] = useState<LonLat | null>(null);
  const [locationMessage, setLocationMessage] = useState<string | null>(null);
  const [from, setFrom] = useState<Endpoint | null>(null);
  const [to, setTo] = useState<Endpoint | null>(null);
  const [routeLegs, setRouteLegs] = useState<PlanLeg[] | null>(null);
  const [nav, navDispatch] = useReducer(appNavReducer, null);
  // The rider's vehicle, matched by trip_id only (PLAN 5.3c).
  const followTrip = nav ? followedTripId(nav) : null;
  const [tripVehicle, setTripVehicle] = useState<{
    vehicle: LiveVehicle | null;
    ageS: number | null;
  }>({ vehicle: null, ageS: null });
  const onTripVehicle = useCallback(
    (vehicle: LiveVehicle | null, ageS: number | null) => setTripVehicle({ vehicle, ageS }),
    [],
  );
  useEffect(() => {
    if (!nav) return;
    const e = boardingEvent(nav, tripVehicle.vehicle, tripVehicle.ageS);
    if (e) navDispatch(e);
  }, [nav, tripVehicle]);
  // PLAN 5.5: location only after Start, never while riding, never when paused.
  const gpsActive =
    nav !== null &&
    ((isActive(nav.status) && nav.status !== 'riding') || nav.status === 'rerouting');
  const gps = useGps(gpsActive);
  const gpsHint = nav && gps.state ? walkingHint(gps.state, nav, to) : null;
  const locationBadge = !gpsActive
    ? null
    : gps.denied || gps.state?.lost
      ? 'unavailable'
      : gps.watching
        ? 'in_use'
        : null;
  // PLAN 5.4c: plan again from the right place when the machine reroutes.
  useReroute({
    nav,
    destination: to,
    rider: loadRider,
    vehicle: tripVehicle,
    position: gps.state ? latestPosition(gps.state) : null,
    dispatch: navDispatch,
  });
  const navigating = nav !== null;
  // PLAN 6.3: one anonymous metric when a trip ends (Arrived then Done, or End trip).
  const metricStart = useRef<TripStart | null>(null);
  const lastNav = useRef<NavState | null>(null);
  useEffect(() => {
    const prev = lastNav.current;
    lastNav.current = nav;
    if (nav !== null || prev === null || metricStart.current === null) return;
    sendTripMetric(tripMetric(metricStart.current, prev));
    metricStart.current = null;
  }, [nav]);
  // SPEC 8: Expand = full screen, Escape exits; Hide list = full map; on a
  // phone the list sits below the map and becomes a sheet when expanded.
  const [expanded, setExpanded] = useState(false);
  const [listHidden, setListHidden] = useState(false);
  const [sheet, setSheet] = useState(false);
  const listShown = !expanded && !listHidden;
  const ends = useMemo(() => ({ from, to }), [from, to]);
  // The trip options on screen besides the open one, drawn faintly (stable, so
  // the map only refits when they change).
  const alternatives = useMemo(
    () => (nav || tab !== 'directions' ? [] : options.filter((o) => o !== routeLegs)),
    [nav, tab, options, routeLegs],
  );

  useEffect(() => {
    if (!expanded && !selection) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Escape closes the info panel first, then leaves full screen.
      if (selection) select(null);
      else setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded, selection, select]);

  // SPEC 8: distances from your location if shared, else the start point, else Park Street.
  const near = myLocation ?? (from ? { lon: from.lon, lat: from.lat } : null);

  // Reset: forget the shared location; distances go back to the start point or Park Street.
  const clearLocation = useCallback(() => {
    setMyLocation(null);
    setLocationMessage(null);
  }, []);

  // Location is asked for only when the rider taps Use my location.
  const useLocation = useCallback(() => {
    if (!('geolocation' in navigator)) {
      setLocationMessage('Location is not available in this browser.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const at = { lon: pos.coords.longitude, lat: pos.coords.latitude };
        setMyLocation(at);
        setFocus(at);
        setLocationMessage(null);
      },
      () => setLocationMessage('Location not shared. Distances stay from Park Street.'),
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }, []);

  const pins: Pin[] = useMemo(
    () => listed.map((p) => ({ id: p.id, name: p.name, lon: p.lon, lat: p.lat })),
    [listed],
  );
  const onPlaceLoaded = useCallback((p: PlacePageData) => {
    setFocus({ lon: p.place.lon, lat: p.place.lat });
    setSelectedPlaceAt([p.place.lon, p.place.lat]);
  }, []);
  // From the info panel: carry the place into Directions, keep it until cleared.
  const directionsTo = useCallback(
    (e: Endpoint) => {
      setTo(e);
      setTab('directions');
      setListHidden(false);
      select(null);
    },
    [select],
  );
  const directionsFrom = useCallback(
    (e: Endpoint) => {
      setFrom(e);
      setTab('directions');
      setListHidden(false);
      select(null);
    },
    [select],
  );

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      {!expanded && (
        <header className="flex h-12 shrink-0 items-center border-b border-border bg-card px-4">
          <h1 className="text-sm font-semibold tracking-tight">Live T map</h1>
        </header>
      )}
      {/* Desktop: list on the left, map on the right. Phone (under 768 px): map
          on top, list below; Expand list turns the list into a sheet. */}
      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
        <aside
          aria-label="List"
          hidden={listShown ? undefined : true}
          className={cn(
            'order-2 flex min-h-0 flex-col border-border bg-card md:order-1 md:w-96 md:shrink-0 md:border-r',
            sheet
              ? 'absolute inset-x-0 bottom-0 z-20 h-[85%] rounded-t-lg border-t md:static md:h-auto md:rounded-none md:border-t-0'
              : 'flex-1 border-t md:flex-none md:border-t-0',
          )}
        >
          <button
            type="button"
            onClick={() => setSheet((s) => !s)}
            aria-expanded={sheet}
            className="flex h-8 shrink-0 flex-col items-center justify-center gap-1 border-b border-border text-xs text-muted-foreground md:hidden"
          >
            <span aria-hidden className="h-1 w-9 rounded-full bg-border" />
            {sheet ? 'Collapse list' : 'Expand list'}
          </button>
          {nav && (
            <NavigationPanel
              state={nav}
              destinationName={to?.name ?? null}
              dispatch={navDispatch}
              onDone={() => navDispatch({ type: 'clear' })}
              vehicleUnavailable={vehicleUnavailable(nav, tripVehicle.vehicle, tripVehicle.ageS)}
              locationBadge={locationBadge}
            />
          )}
          <nav
            hidden={navigating || undefined}
            className="flex border-b border-border"
            role="tablist"
          >
            {(['places', 'directions'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={cn(
                  'h-10 flex-1 text-sm',
                  tab === t ? 'border-b-2 border-foreground font-medium' : 'text-muted-foreground',
                )}
              >
                {t === 'places' ? 'Places' : 'Directions'}
              </button>
            ))}
          </nav>
          <ErrorBoundary key={tab} label={tab === 'places' ? 'Places' : 'Directions'}>
            {!navigating && tab === 'places' && (
              <PlacesTab
                near={near}
                origin={myLocation ? 'location' : from ? 'start' : 'park_street'}
                onClearLocation={clearLocation}
                onResults={setListed}
                onOpen={(id, name) => select({ kind: 'place', id, ...(name ? { name } : {}) })}
                selectedId={selection?.kind === 'place' ? selection.id : null}
                onUseLocation={useLocation}
                locationMessage={locationMessage}
                // Phone: typing opens the list as a sheet, so results stay above the keyboard.
                onSearchFocus={() => {
                  if (window.matchMedia?.('(max-width: 767.98px)').matches) setSheet(true);
                }}
              />
            )}
            {!navigating && tab === 'directions' && (
              <DirectionsTab
                from={from}
                to={to}
                onFrom={setFrom}
                onTo={setTo}
                onRouteOpen={setRouteLegs}
                onOptions={setOptions}
                alerts={alerts}
                onStart={(o, info) => {
                  metricStart.current = tripStart(info, o.itinerary);
                  navDispatch({
                    type: 'begin',
                    // Start is the rider's tap: select the option and start at once.
                    state: navReducer(selectRoute(o.itinerary), { type: 'start' }),
                  });
                }}
              />
            )}
          </ErrorBoundary>
        </aside>
        <main
          className={cn(
            'relative order-1 min-w-0 md:order-2 md:h-auto md:flex-1',
            listShown ? 'h-[55%] shrink-0' : 'flex-1',
          )}
        >
          <MapView
            pins={tab === 'places' ? pins : []}
            route={nav?.itinerary ? nav.itinerary.legs : tab === 'directions' ? routeLegs : null}
            ends={ends}
            onDropPin={(which, at) => {
              const pin = { name: 'Dropped pin', lon: at.lon, lat: at.lat };
              if (which === 'from') setFrom(pin);
              else setTo(pin);
              setTab('directions');
            }}
            focus={focus}
            followTripId={followTrip}
            onTripVehicle={onTripVehicle}
            onPinClick={(id) => {
              setTab('places');
              select({ kind: 'place', id });
            }}
            layers={layers}
            onLayers={setLayers}
            bikesEnabled={bikesEnabled}
            selection={selection}
            onSelect={select}
            selectedPlaceAt={selectedPlaceAt}
            onSelectedVehicle={setSelectedVehicle}
            onAlerts={(a) => setAlerts(a.alerts)}
            myLocation={myLocation}
            onLocate={useLocation}
            alternatives={alternatives}
            panel={
              selection && !nav ? (
                <InfoPanel
                  selection={selection}
                  alerts={alerts}
                  vehicle={selectedVehicle}
                  onClose={() => select(null)}
                  onDirectionsTo={directionsTo}
                  onDirectionsFrom={directionsFrom}
                  onPlaceLoaded={onPlaceLoaded}
                />
              ) : null
            }
          >
            <Button variant="outline" size="sm" onClick={() => setExpanded((e) => !e)}>
              {expanded ? 'Exit full screen' : 'Expand'}
            </Button>
            {!expanded && (
              <Button variant="outline" size="sm" onClick={() => setListHidden((h) => !h)}>
                {listHidden ? 'Show list' : 'Hide list'}
              </Button>
            )}
          </MapView>
          {nav && (
            <PromptBar
              state={nav}
              destinationName={to?.name ?? null}
              dispatch={navDispatch}
              onDone={() => navDispatch({ type: 'clear' })}
              rerouteEnabled
              hint={gpsHint}
            />
          )}
        </main>
      </div>
    </div>
  );
}
