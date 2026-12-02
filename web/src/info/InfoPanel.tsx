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
import { cn } from '../lib/utils';
import { freshnessLabel } from '../live/freshness';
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
    <div className="flex justify-between gap-3 border-b border-border py-1.5 text-[13px] last:border-b-0">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}

function Unavailable({ children }: { children: ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>;
}

function AlertList({ alerts }: { alerts: ServiceAlert[] }) {
  if (!alerts.length) return <p className="text-[13px] text-muted-foreground">No active alerts.</p>;
  return (
    <ul aria-label="Service alerts" className="space-y-1.5">
      {alerts.map((a) => (
        <li
          key={a.alert_id}
          className="rounded-md border border-[#D97706]/40 bg-[#D97706]/5 px-2 py-1.5 text-[13px]"
        >
          <span className="font-medium">
            {a.effect ? a.effect.replace(/_/g, ' ').toLowerCase() : 'alert'}:{' '}
          </span>
          {a.header ?? 'No details given.'}
        </li>
      ))}
    </ul>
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
      <ul aria-label="Lines" className="mt-1 flex flex-wrap gap-1.5">
        {station.routes.map((r) => (
          <li
            key={r.route_id}
            className="flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs"
          >
            <span
              aria-hidden
              className="h-2.5 w-2.5 rounded-full"
              style={{
                background: /^[0-9A-Fa-f]{6}$/.test(r.route_color ?? '')
                  ? `#${r.route_color ?? ''}`
                  : 'var(--muted-foreground)',
              }}
            />
            {routeLabel(r.route_id)}
          </li>
        ))}
      </ul>
      <div className="mt-2">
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
      <h3 className="mb-1 mt-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Service alerts
      </h3>
      <AlertList alerts={here} />
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button size="sm" onClick={onFrom}>
          Plan from here
        </Button>
        <Button size="sm" variant="outline" onClick={onTo}>
          Directions to here
        </Button>
      </div>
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
  return (
    <>
      <div className="mt-1">
        <Row label="Toward">
          {trip === null ? (
            <Unavailable>Loading…</Unavailable>
          ) : trip !== 'none' && trip.headsign ? (
            trip.headsign
          ) : (
            <Unavailable>Not in the schedule</Unavailable>
          )}
        </Row>
        <Row label="Direction">
          {veh.direction_id === null ? (
            <Unavailable>Unknown</Unavailable>
          ) : veh.direction_id === 0 ? (
            'Outbound (0)'
          ) : (
            'Inbound (1)'
          )}
        </Row>
        <Row label={veh.current_status ? STATUS_WORD[veh.current_status] : 'Next stop'}>
          {stopName ?? <Unavailable>Unknown</Unavailable>}
        </Row>
        <Row label="Position">{freshnessLabel(v.ageS)}</Row>
        <Row label="Reported">
          {new Date(veh.updated_at).toLocaleTimeString('en-US', { timeZone: 'America/New_York' })}{' '}
          (MBTA), received{' '}
          {new Date(veh.received_at).toLocaleTimeString('en-US', { timeZone: 'America/New_York' })}
        </Row>
      </div>
      <h3 className="mb-1 mt-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Service alerts
      </h3>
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
  const n = (v: number | null) => (v === null ? <Unavailable>Unknown</Unavailable> : String(v));
  return (
    <>
      <div className="mt-1">
        <Row label="Bikes">
          {n(dock.bikes)}
          {dock.ebikes ? ` (${dock.ebikes} e-bike${dock.ebikes === 1 ? '' : 's'})` : ''}
        </Row>
        <Row label="Free docks">{n(dock.docks)}</Row>
        <Row label="Renting">
          {dock.is_renting === null ? (
            <Unavailable>Unknown</Unavailable>
          ) : dock.is_renting ? (
            'Yes'
          ) : (
            'No'
          )}
        </Row>
        <Row label="Returning">
          {dock.is_returning === null ? (
            <Unavailable>Unknown</Unavailable>
          ) : dock.is_returning ? (
            'Yes'
          ) : (
            'No'
          )}
        </Row>
        <Row label="Updated">
          {minutesAgo(dock.last_reported) ?? <Unavailable>Unknown</Unavailable>}
        </Row>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button size="sm" onClick={onFrom}>
          Plan from here
        </Button>
        <Button size="sm" variant="outline" onClick={onTo}>
          Directions to here
        </Button>
      </div>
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
  let subtitle: ReactNode = null;
  let body: ReactNode = null;
  if (selection.kind === 'station') {
    const s = selection.station;
    const at = { name: s.name, lon: s.at[0], lat: s.at[1] };
    title = s.name;
    subtitle = 'Station';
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
    subtitle = vehicle ? (
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden
          className="h-2.5 w-2.5 rounded-full"
          style={{ background: vehicle.color }}
        />
        {vehicle.vehicle.label ? `Vehicle ${vehicle.vehicle.label}` : 'Live vehicle'}
      </span>
    ) : (
      'Vehicle'
    );
    body = <VehicleBody v={vehicle} alerts={alerts} />;
  } else if (selection.kind === 'bike') {
    const d = selection.dock;
    const at = { name: d.name ?? 'Bluebikes dock', lon: selection.at[0], lat: selection.at[1] };
    title = d.name ?? 'Bluebikes dock';
    subtitle = 'Bluebikes dock';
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
        className="flex w-full shrink-0 flex-col items-center gap-1 px-4 pt-1.5 text-left md:hidden"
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
              'flex items-start justify-between gap-2 px-4 pb-1 pt-2 md:pt-3',
              collapsed && 'max-md:hidden',
            )}
          >
            <div className="min-w-0">
              <h2 className="truncate text-base font-semibold leading-tight">{title}</h2>
              <p className="text-xs text-muted-foreground">{subtitle}</p>
            </div>
            <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close details">
              ✕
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
