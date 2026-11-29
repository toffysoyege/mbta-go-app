// The contextual info panel (frontend refinement): what the rider selected on
// the map or in the Places list. Desktop: a compact card at the bottom left of
// the map. Phone: a bottom sheet that collapses to its title. One panel at a
// time; Close (or Escape, or Clear selection) dismisses it.
//
// Data honesty: only what our backend has. Upcoming arrivals at a station are
// not collected (predictions are fetched only for trips riders follow), so the
// panel says so instead of guessing.

import { useEffect, useState, type ReactNode } from 'react';
import type { PlacePage as PlacePageData } from '../api';
import { Button } from '../components/ui/button';
import { CloseIcon } from '../components/CloseIcon';
import { LineBadge } from '../components/LineBadge';
import { cn } from '../lib/utils';
import { freshness, freshnessLabel } from '../live/freshness';
import { alertsFor, type ServiceAlert } from '../map/alert-badges';
import { routeLabel } from '../map/station-popup';
import type { SelectedVehicle } from '../map/vehicles';
import { PlacePage } from '../places/PlacePage';
import type { Selection } from './selection';

export interface PanelEndpoint {
  name: string;
  lon: number;
  lat: number;
}

export interface InfoPanelProps {
  selection: Exclude<Selection, null>;
  alerts: ServiceAlert[];
  /** The selected vehicle's latest data (null once it is gone). */
  vehicle: SelectedVehicle | null;
  onClose: () => void;
  onDirectionsTo: (e: PanelEndpoint) => void;
  onDirectionsFrom: (e: PanelEndpoint) => void;
  /** A place page loaded (to center the map on it). */
  onPlaceLoaded: (p: PlacePageData) => void;
}

const minutesAgo = (iso: string | null) => {
  if (!iso) return null;
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return m < 1 ? 'just now' : `${m} min ago`;
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border/70 py-2 text-[13px] last:border-b-0">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right">{children}</span>
    </div>
  );
}

function Unavailable({ children }: { children: ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>;
}

function SectionTitle({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <h3 className="mb-1.5 mt-4 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
      {children}
      {count !== undefined && count > 0 && (
        <span className="rounded-full bg-[#D97706]/10 px-1.5 text-[10px] font-semibold tabular-nums text-[#B45309]">
          {count}
        </span>
      )}
    </h3>
  );
}

/** "DELAY" -> "Delay", "ELEVATOR_CLOSURE" -> "Elevator closure". */
const effectLabel = (effect: string | null) => {
  if (!effect) return 'Alert';
  const words = effect.replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function AlertList({ alerts }: { alerts: ServiceAlert[] }) {
  if (!alerts.length) return <p className="text-[13px] text-muted-foreground">No active alerts.</p>;
  return (
    <ul aria-label="Service alerts" className="space-y-1.5">
      {alerts.map((a) => (
        <li
          key={a.alert_id}
          className="flex gap-2 rounded-md border border-[#D97706]/30 bg-[#D97706]/5 px-2.5 py-2 text-[13px] leading-snug"
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0">
            <path d="M8 1.5l7 12.5H1z" fill="#D97706" />
            <path d="M8 6v4M8 11.6v.4" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <span className="min-w-0">
            <span className="block font-medium text-[#92400E]">{effectLabel(a.effect)}</span>
            {a.header ?? 'No details given.'}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Plan from here / Directions to here, the same in every panel. */
function EndpointActions({ onFrom, onTo }: { onFrom: () => void; onTo: () => void }) {
  return (
    <div className="mt-4 grid grid-cols-2 gap-2">
      <Button size="sm" onClick={onFrom}>
        Plan from here
      </Button>
      <Button size="sm" variant="outline" onClick={onTo}>
        Directions to here
      </Button>
    </div>
  );
}

function StationBody({
  station,
  alerts,
  onTo,
  onFrom,
}: {
  station: Extract<Selection, { kind: 'station' }>['station'];
  alerts: ServiceAlert[];
  onTo: () => void;
  onFrom: () => void;
}) {
  const [platforms, setPlatforms] = useState<string[] | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    setPlatforms(null);
    fetch(`/api/stops/${encodeURIComponent(station.stop_id)}`, { signal: abort.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { children?: { stop_platform_code: string | null }[] } | null) => {
        const codes = [
          ...new Set(
            (b?.children ?? []).map((c) => c.stop_platform_code).filter((c): c is string => !!c),
          ),
        ];
        setPlatforms(codes);
      })
      .catch(() => setPlatforms([]));
    return () => abort.abort();
  }, [station.stop_id]);
  const here = alertsFor(alerts, {
    station: station.stop_id,
    routes: station.routes.map((r) => r.route_id),
  });
  return (
    <>
      <ul aria-label="Lines" className="mt-2 flex flex-wrap gap-1">
        {station.routes.map((r) => (
          <li key={r.route_id}>
            <LineBadge color={r.route_color}>{routeLabel(r.route_id)}</LineBadge>
          </li>
        ))}
      </ul>
      <div className="mt-3">
        <Row label="Platforms">
          {platforms === null ? (
            <Unavailable>Loading…</Unavailable>
          ) : platforms.length ? (
            platforms.join(', ')
          ) : (
            <Unavailable>Not listed</Unavailable>
          )}
        </Row>
        <Row label="Upcoming arrivals">
          <Unavailable>Not available for stations yet</Unavailable>
        </Row>
      </div>
      <SectionTitle count={here.length}>Service alerts</SectionTitle>
      <AlertList alerts={here} />
      <EndpointActions onFrom={onFrom} onTo={onTo} />
    </>
  );
}

const STATUS_WORD = {
  STOPPED_AT: 'Stopped at',
  INCOMING_AT: 'Arriving at',
  IN_TRANSIT_TO: 'Next stop',
} as const;

function VehicleBody({ v, alerts }: { v: SelectedVehicle | null; alerts: ServiceAlert[] }) {
  const tripId = v?.vehicle.trip_id ?? null;
  const [trip, setTrip] = useState<
    | {
        headsign: string | null;
        stops: Map<string, string>;
      }
    | null
    | 'none'
  >(null);
  useEffect(() => {
    if (!tripId) {
      setTrip('none');
      return;
    }
    const abort = new AbortController();
    setTrip(null);
    fetch(`/api/trips/${encodeURIComponent(tripId)}/stops`, { signal: abort.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          b: {
            trip_headsign?: string | null;
            stops?: { stop_id: string; stop_name: string }[];
          } | null,
        ) =>
          setTrip(
            b
              ? {
                  headsign: b.trip_headsign ?? null,
                  stops: new Map((b.stops ?? []).map((s) => [s.stop_id, s.stop_name])),
                }
              : 'none',
          ),
      )
      .catch(() => setTrip('none'));
    return () => abort.abort();
  }, [tripId]);
  if (!v) {
    return (
      <p className="text-[13px] text-muted-foreground">
        This vehicle's position is no longer reported.
      </p>
    );
  }
  const veh = v.vehicle;
  const stopName =
    veh.stop_id && trip && trip !== 'none' ? (trip.stops.get(veh.stop_id) ?? null) : null;
  const here = alertsFor(alerts, { routes: veh.route_id ? [veh.route_id] : [] });
  const live = freshness(v.ageS) === 'live';
  return (
    <>
      <p className="mt-0.5 text-sm" data-testid="vehicle-toward">
        {trip === null ? (
          <Unavailable>Loading destination…</Unavailable>
        ) : trip !== 'none' && trip.headsign ? (
          <>
            <span className="text-muted-foreground">Toward </span>
            <span className="font-medium">{trip.headsign}</span>
          </>
        ) : (
          <Unavailable>Destination not in the schedule</Unavailable>
        )}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="rounded-md bg-muted px-3 py-2">
          <div className="text-[11px] text-muted-foreground">
            {veh.current_status ? STATUS_WORD[veh.current_status] : 'Next stop'}
          </div>
          <div className="truncate text-sm font-medium">
            {stopName ?? <Unavailable>Unknown</Unavailable>}
          </div>
        </div>
        <div className="rounded-md bg-muted px-3 py-2">
          <div className="text-[11px] text-muted-foreground">Direction</div>
          <div className="truncate text-sm font-medium">
            {veh.direction_id === null ? (
              <Unavailable>Unknown</Unavailable>
            ) : veh.direction_id === 0 ? (
              'Outbound (0)'
            ) : (
              'Inbound (1)'
            )}
          </div>
        </div>
      </div>
      <div className="mt-2">
        <Row label="Position">
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              className={cn(
                'h-2 w-2 shrink-0 rounded-full',
                live ? 'bg-foreground' : 'border border-muted-foreground',
              )}
            />
            <span className={live ? undefined : 'text-muted-foreground'}>
              {freshnessLabel(v.ageS)}
            </span>
          </span>
        </Row>
        <Row label="Reported">
          <span className="tabular-nums">
            {new Date(veh.updated_at).toLocaleTimeString('en-US', {
              timeZone: 'America/New_York',
            })}{' '}
            <span className="text-muted-foreground">(MBTA), received </span>
            {new Date(veh.received_at).toLocaleTimeString('en-US', {
              timeZone: 'America/New_York',
            })}
          </span>
        </Row>
      </div>
      <SectionTitle count={here.length}>Service alerts</SectionTitle>
      <AlertList alerts={here} />
    </>
  );
}

function BikeBody({
  dock,
  onTo,
  onFrom,
}: {
  dock: Extract<Selection, { kind: 'bike' }>['dock'];
  onTo: () => void;
  onFrom: () => void;
}) {
  const count = (v: number | null) =>
    v === null ? (
      <span className="text-sm font-normal text-muted-foreground">Unknown</span>
    ) : (
      String(v)
    );
  const yesNo = (v: boolean | null) =>
    v === null ? <Unavailable>Unknown</Unavailable> : v ? 'Yes' : 'No';
  return (
    <>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="rounded-md bg-muted px-3 py-2">
          <div className="text-[11px] text-muted-foreground">Bikes</div>
          <div className="text-xl font-semibold tabular-nums leading-tight">
            {count(dock.bikes)}
          </div>
          {dock.ebikes ? (
            <div className="text-[11px] text-muted-foreground">
              {dock.ebikes} e-bike{dock.ebikes === 1 ? '' : 's'}
            </div>
          ) : null}
        </div>
        <div className="rounded-md bg-muted px-3 py-2">
          <div className="text-[11px] text-muted-foreground">Free docks</div>
          <div className="text-xl font-semibold tabular-nums leading-tight">
            {count(dock.docks)}
          </div>
        </div>
      </div>
      <div className="mt-2">
        <Row label="Renting">{yesNo(dock.is_renting)}</Row>
        <Row label="Returning">{yesNo(dock.is_returning)}</Row>
        <Row label="Updated">
          {minutesAgo(dock.last_reported) ?? <Unavailable>Unknown</Unavailable>}
        </Row>
      </div>
      <EndpointActions onFrom={onFrom} onTo={onTo} />
    </>
  );
}

export function InfoPanel({
  selection,
  alerts,
  vehicle,
  onClose,
  onDirectionsTo,
  onDirectionsFrom,
  onPlaceLoaded,
}: InfoPanelProps) {
  // Phone: the sheet opens collapsed to its title (a peek), so the map stays
  // the main surface; a tap on the handle or title expands it.
  const isPhone = () => window.matchMedia?.('(max-width: 767.98px)').matches ?? false;
  const [collapsed, setCollapsed] = useState(isPhone);
  useEffect(() => setCollapsed(isPhone()), [selection]);

  let title = '';
  let kind = '';
  let swatch: string | null = null;
  let body: ReactNode = null;
  if (selection.kind === 'station') {
    const s = selection.station;
    const at = { name: s.name, lon: s.at[0], lat: s.at[1] };
    title = s.name;
    kind = 'Station';
    body = (
      <StationBody
        station={s}
        alerts={alerts}
        onTo={() => onDirectionsTo(at)}
        onFrom={() => onDirectionsFrom(at)}
      />
    );
  } else if (selection.kind === 'vehicle') {
    title = vehicle ? vehicle.routeName : 'Vehicle';
    kind = vehicle?.vehicle.label ? `Vehicle ${vehicle.vehicle.label}` : 'Live vehicle';
    swatch = vehicle?.color ?? null;
    body = <VehicleBody v={vehicle} alerts={alerts} />;
  } else if (selection.kind === 'bike') {
    const d = selection.dock;
    const at = { name: d.name ?? 'Bluebikes dock', lon: selection.at[0], lat: selection.at[1] };
    title = d.name ?? 'Bluebikes dock';
    kind = 'Bluebikes dock';
    swatch = 'var(--marker-bluebikes)';
    body = (
      <BikeBody dock={d} onTo={() => onDirectionsTo(at)} onFrom={() => onDirectionsFrom(at)} />
    );
  }

  return (
    <section
      aria-label={selection.kind === 'place' ? 'Place' : 'Details'}
      data-testid="info-panel"
      className={cn(
        'pointer-events-auto absolute z-20 flex flex-col overflow-hidden border border-border bg-card',
        // Phone: a bottom sheet over the lower part of the map.
        'inset-x-0 bottom-0 max-h-[55%] rounded-t-xl',
        // Desktop: a compact card at the bottom left.
        'md:bottom-4 md:left-4 md:right-auto md:max-h-[calc(100%-2rem)] md:w-[360px] md:rounded-lg',
      )}
    >
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        aria-label={collapsed ? 'Expand details' : 'Collapse details'}
        aria-expanded={!collapsed}
        className={cn(
          'flex w-full shrink-0 flex-col items-center gap-1 px-4 pt-1.5 text-left md:hidden',
          // Expanded, the grabber lies over the header's top edge instead of
          // taking its own 44 px row; Close sits above it.
          !collapsed && 'absolute inset-x-0 top-0 z-10 h-11 justify-start',
        )}
      >
        <span aria-hidden className="h-1.5 w-10 rounded-full bg-border" />
        {collapsed && (
          <span className="w-full truncate pb-2 text-sm font-semibold">
            {selection.kind === 'place' ? (selection.name ?? 'Place') : title}
          </span>
        )}
      </button>
      {selection.kind === 'place' ? (
        <div className={cn('min-h-0 flex-1 overflow-y-auto', collapsed && 'max-md:hidden')}>
          <PlacePage
            placeId={selection.id}
            onBack={onClose}
            onLoaded={onPlaceLoaded}
            onDirections={(p) =>
              onDirectionsTo({ name: p.place.place_name, lon: p.place.lon, lat: p.place.lat })
            }
            onStartHere={(p) =>
              onDirectionsFrom({ name: p.place.place_name, lon: p.place.lon, lat: p.place.lat })
            }
          />
        </div>
      ) : (
        <>
          <header
            className={cn(
              'flex items-start justify-between gap-2 px-4 pt-5 md:pt-3.5',
              collapsed && 'max-md:hidden',
            )}
          >
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                {kind}
              </p>
              <div className="flex items-center gap-2">
                {swatch && (
                  <span
                    aria-hidden
                    className="h-3 w-3 shrink-0 rounded-sm"
                    style={{ background: swatch }}
                  />
                )}
                <h2 className="truncate text-lg font-semibold leading-tight tracking-tight">
                  {title}
                </h2>
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="relative z-20 -mr-2 -mt-1 h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={onClose}
              aria-label="Close details"
            >
              <CloseIcon />
            </Button>
          </header>
          <div
            className={cn('min-h-0 flex-1 overflow-y-auto px-4 pb-4', collapsed && 'max-md:hidden')}
          >
            {body}
          </div>
        </>
      )}
    </section>
  );
}
