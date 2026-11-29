// The Directions tab (SPEC 8, SPEC-DETAILED "Frontend requirements", PLAN 4.5):
// From and To with suggestions, swap, Clear route, a preference control that
// re-sorts without a new request, up to five comparison cards, and route
// details. Bluebikes and Drive and park toggles stay hidden behind their gates.

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  ApiError,
  getConfig,
  planTrip,
  type PlanLeg,
  type PlanResponse,
  type Preference,
  type RankedOption,
  type Rider,
} from '../api';
import { Button } from '../components/ui/button';
import { LineBadge } from '../components/LineBadge';
import { formatClock, formatDistance } from '../format';
import { cn } from '../lib/utils';
import type { TripStartInfo } from '../nav/trip-metric';
import { bostonInputToIso, bostonInputValue } from './depart-time';
import { EndpointInput } from './EndpointInput';
import { alertsFor, type ServiceAlert } from '../map/alert-badges';
import {
  bikeCounts,
  legColor,
  legEnd,
  legName,
  legStart,
  legTitle,
  statusLabel,
  stepText,
  noRoutesText,
  stopsText,
  timeLabel,
  transfers,
} from './trip-view';

export interface Endpoint {
  name: string;
  lon: number;
  lat: number;
}

export interface DirectionsTabProps {
  from: Endpoint | null;
  to: Endpoint | null;
  onFrom: (e: Endpoint | null) => void;
  onTo: (e: Endpoint | null) => void;
  /** The legs of the option the rider opened, or null, for the map. */
  onRouteOpen?: (legs: PlanLeg[] | null) => void;
  /** The rider taps Start on an opened option (PLAN 5.2), with what trip_metrics needs (6.3). */
  onStart?: (option: RankedOption, info: TripStartInfo) => void;
  /** Every option on screen, for the map to draw faintly behind the open one. */
  onOptions?: (options: PlanLeg[][]) => void;
  /** Active service alerts, shown on the options whose routes they name. */
  alerts?: ServiceAlert[];
}

const PREFS: { id: Preference; label: string }[] = [
  { id: 'fastest', label: 'Fastest' },
  { id: 'cheapest', label: 'Cheapest' },
  { id: 'least_walking', label: 'Least walking' },
  { id: 'fewest_transfers', label: 'Fewest transfers' },
  { id: 'balanced', label: 'Balanced' },
];
const MAX_CARDS = 5;

/** The fare profile lives in the browser only and goes with each request (SPEC-DETAILED). */
export function loadRider(): Rider {
  try {
    const r = JSON.parse(localStorage.getItem('fareProfile') ?? 'null') as Rider | null;
    if (r && (r.category === 'adult' || r.category === 'reduced')) return r;
  } catch {
    // fall through to the default
  }
  return { category: 'adult', pass: null };
}

export function DirectionsTab({
  from,
  to,
  onFrom,
  onTo,
  onRouteOpen,
  onStart,
  onOptions,
  alerts = [],
}: DirectionsTabProps) {
  const [pref, setPref] = useState<Preference>('fastest');
  const [rider, setRider] = useState<Rider>(loadRider);
  const [plan, setPlan] = useState<PlanResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  // null: leave now. Set by the Leave at picker (PLAN 6.6), or by
  // "Leave in 1 hour" when no trip was found.
  const [departAt, setDepartAt] = useState<string | null>(null);
  // PLAN 7.1: the Bluebikes toggle appears only when the server says the gates passed.
  const [bikesOffered, setBikesOffered] = useState(false);
  const [bikes, setBikes] = useState(false);

  useEffect(() => localStorage.setItem('fareProfile', JSON.stringify(rider)), [rider]);
  useEffect(() => {
    const abort = new AbortController();
    getConfig(abort.signal)
      .then((c) => setBikesOffered(c.bikes_enabled))
      .catch(() => setBikesOffered(false));
    return () => abort.abort();
  }, []);

  useEffect(() => {
    setPlan(null);
    setOpenId(null);
    setError(null);
    if (!from || !to) return;
    const abort = new AbortController();
    setLoading(true);
    planTrip(from, to, rider, abort.signal, departAt ?? undefined, bikesOffered && bikes)
      // Ignore an answer to a request that was replaced meanwhile.
      .then((p) => {
        if (!abort.signal.aborted) setPlan(p);
      })
      .catch((err: unknown) => {
        if (abort.signal.aborted) return;
        setError(
          err instanceof ApiError ? err.message : 'Trip planning is temporarily unavailable',
        );
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [from, to, rider, departAt, bikes, bikesOffered]);

  // Re-sorting uses the order the API already sent: no new request.
  const cards = useMemo(() => {
    if (!plan) return [];
    // A malformed answer shows no options rather than crashing the panel.
    const byId = new Map((plan.options ?? []).map((o) => [o.itinerary.itinerary_id, o]));
    return (plan.orders?.[pref] ?? [])
      .map((id) => byId.get(id))
      .filter((o): o is RankedOption => o !== undefined)
      .slice(0, MAX_CARDS);
  }, [plan, pref]);
  const open = cards.find((c) => c.itinerary.itinerary_id === openId) ?? null;
  useEffect(() => onRouteOpen?.(open ? open.itinerary.legs : null), [open, onRouteOpen]);
  useEffect(() => onOptions?.(cards.map((c) => c.itinerary.legs)), [cards, onOptions]);
  // The workflow (frontend refinement): start, destination, compare, go.
  const step = !from ? 0 : !to ? 1 : !open ? 2 : 3;

  return (
    <div className="flex min-h-0 flex-1 flex-col max-md:overflow-y-auto">
      <ol
        aria-label="Steps"
        className="flex items-center gap-1 border-b border-border px-3 py-2 text-xs text-muted-foreground"
      >
        {['Start', 'Destination', 'Compare', 'Go'].map((label, i) => (
          <li
            key={label}
            className="flex items-center gap-1"
            aria-current={i === step ? 'step' : undefined}
          >
            {i > 0 && <span aria-hidden>›</span>}
            <span
              className={cn(
                'rounded-full px-2 py-0.5',
                i === step && 'bg-foreground font-medium text-card',
                i < step && 'text-foreground',
              )}
            >
              {i + 1}. {label}
            </span>
          </li>
        ))}
      </ol>
      <div className="space-y-2 border-b border-border p-3">
        <EndpointInput label="From" value={from} onChange={onFrom} />
        <EndpointInput label="To" value={to} onChange={onTo} />
        <div className="flex items-center justify-between gap-2">
          <select
            aria-label="Fare"
            value={rider.pass ?? 'none'}
            onChange={(e) =>
              setRider({
                category: 'adult',
                pass: e.target.value === 'none' ? null : e.target.value,
              })
            }
            className="h-8 rounded-md border border-border bg-card px-2 text-xs"
          >
            <option value="none">Adult fare</option>
            <option value="linkpass_monthly">I have a LinkPass</option>
          </select>
          <div className="flex gap-1">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                onFrom(to);
                onTo(from);
              }}
            >
              Swap
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onFrom(null);
                onTo(null);
              }}
            >
              Clear route
            </Button>
          </div>
        </div>
        {bikesOffered && (
          <div className="flex items-center gap-2 pl-12">
            <Button
              variant={bikes ? 'default' : 'outline'}
              size="sm"
              aria-pressed={bikes}
              onClick={() => setBikes((b) => !b)}
            >
              Bluebikes
            </Button>
          </div>
        )}
        {/* PLAN 6.6: Leave now, or at a chosen Boston time. */}
        <div className="flex items-center gap-2">
          <label htmlFor="leave-at" className="w-10 shrink-0 text-xs text-muted-foreground">
            Leave
          </label>
          <input
            id="leave-at"
            type="datetime-local"
            aria-label="Leave at"
            value={departAt ? bostonInputValue(new Date(departAt)) : ''}
            onChange={(e) => setDepartAt(bostonInputToIso(e.target.value))}
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-card px-2 text-xs"
          />
          <Button
            variant={departAt ? 'outline' : 'default'}
            size="sm"
            aria-pressed={departAt === null}
            onClick={() => setDepartAt(null)}
          >
            Now
          </Button>
        </div>
      </div>

      {open ? (
        <RouteDetails
          option={open}
          onBack={() => setOpenId(null)}
          {...(onStart
            ? {
                onStart: () =>
                  onStart(open, {
                    preference: pref,
                    option_count: cards.length,
                    rank_chosen: cards.indexOf(open) + 1,
                  }),
              }
            : {})}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto max-md:flex-none max-md:overflow-visible">
          {plan && (
            <div
              role="group"
              aria-label="Sort by"
              className="flex flex-wrap gap-1.5 border-b border-border px-3 py-2.5"
            >
              {PREFS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={pref === p.id}
                  onClick={() => setPref(p.id)}
                  className={cn(
                    'h-8 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    pref === p.id
                      ? 'border-foreground bg-foreground text-card'
                      : 'border-border bg-card text-foreground/80 hover:border-foreground/30 hover:text-foreground',
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
          {(!from || !to) && (
            <p className="p-3 text-sm text-muted-foreground">
              Choose where you start and where you are going.
            </p>
          )}
          {departAt && (
            <p className="flex items-center gap-2 px-3 pt-3 text-xs" data-testid="depart-at">
              Leaving at {formatClock(departAt)}
              <Button variant="ghost" size="sm" onClick={() => setDepartAt(null)}>
                Leave now
              </Button>
            </p>
          )}
          {loading && <p className="p-3 text-sm text-muted-foreground">Finding trips…</p>}
          {plan?.bikes?.message && (
            <p role="status" className="px-3 pt-3 text-sm" data-testid="bikes-unavailable">
              {plan.bikes.message}
            </p>
          )}
          {error && (
            <p role="alert" className="p-3 text-sm">
              {error}
            </p>
          )}
          {plan && cards.length === 0 && (
            <div role="status" aria-label="No trips" className="space-y-2 p-3 text-sm">
              <p>{noRoutesText(plan.routing_errors).reason}</p>
              <p className="text-muted-foreground">
                {noRoutesText(plan.routing_errors).suggestion}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setDepartAt(new Date(Date.now() + 3_600_000).toISOString())}
              >
                Leave in 1 hour
              </Button>
            </div>
          )}
          <ul aria-label="Trip options">
            {cards.map((o, i) => (
              <li key={o.itinerary.itinerary_id} className="border-b border-border">
                <OptionCard
                  option={o}
                  pref={pref}
                  recommended={i === 0 && cards.length > 1}
                  alerts={alertsFor(alerts, { routes: optionRoutes(o) })}
                  onOpen={() => setOpenId(o.itinerary.itinerary_id)}
                />
              </li>
            ))}
          </ul>
          {plan && plan.not_available.length > 0 && (
            <div className="p-3">
              <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Not available right now
              </h3>
              <ul className="mt-1 space-y-1 text-sm">
                {plan.not_available.map((n) => (
                  <li key={n.itinerary.itinerary_id}>{n.reason}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const minutes = (s: number) => Math.max(1, Math.round(s / 60));

function WalkIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={cn('fill-none stroke-current stroke-2 [stroke-linecap:round]', className)}
    >
      <circle cx="13" cy="4.5" r="1.8" />
      <path d="M10 21l2-6 3 3v3M9 12l2-4 3 2 2 3M11 8L8 10v3" />
    </svg>
  );
}

/** The legs in order: rides as line badges, walks as a figure and minutes. */
function ModeChips({ option }: { option: RankedOption }) {
  return (
    <span className="flex flex-wrap items-center gap-x-1 gap-y-1" aria-label="Modes">
      {option.itinerary.legs.map((l, i) => (
        <span key={i} className="flex items-center gap-1">
          {i > 0 && (
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
              className="h-3 w-3 fill-none stroke-muted-foreground stroke-[1.5]"
            >
              <path d="M6 4l4 4-4 4" />
            </svg>
          )}
          {l.transit || l.rented_bike ? (
            <LineBadge color={legColor(l)}>{legName(l)}</LineBadge>
          ) : (
            <span className="inline-flex h-5 items-center gap-0.5 text-[11px] text-muted-foreground">
              <WalkIcon className="h-3.5 w-3.5" />
              <span className="sr-only">{legName(l)} </span>
              {minutes(l.duration_s)} min
            </span>
          )}
        </span>
      ))}
    </span>
  );
}

/** Live or Scheduled, with a filled or hollow dot (no new colors). */
function StatusDot({ live }: { live: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle',
        live ? 'bg-foreground' : 'border border-muted-foreground',
      )}
    />
  );
}

/** The routes an option rides, for its alerts. */
const optionRoutes = (o: RankedOption) =>
  o.itinerary.legs.flatMap((l) => (l.transit && l.route_id ? [l.route_id] : []));

function OptionCard({
  option,
  pref,
  recommended = false,
  alerts,
  onOpen,
}: {
  option: RankedOption;
  pref: Preference;
  /** The first card for this preference, when there is a choice. */
  recommended?: boolean;
  alerts: ServiceAlert[];
  onOpen: () => void;
}) {
  const f = option.factors;
  const it = option.itinerary;
  const firstRide = it.legs.find((l) => l.transit);
  const live = option.factors.confidence === 'live';
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'group relative w-full space-y-2 px-4 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:bg-muted focus-visible:outline-none',
        recommended &&
          'before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-foreground',
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="flex items-baseline gap-2">
          <span
            className="text-lg font-semibold tabular-nums tracking-tight"
            data-testid="total-time"
          >
            {f.time_min} min
          </span>
          {recommended && (
            <span className="rounded-full bg-foreground px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-card">
              Recommended
            </span>
          )}
        </span>
        <span
          className={cn(
            'text-sm tabular-nums',
            f.fare.status === 'unknown' ? 'text-muted-foreground' : 'font-medium',
          )}
          data-testid="fare"
          title={f.fare.status === 'estimated' ? 'Estimated fare' : undefined}
        >
          {f.fare.label}
        </span>
      </div>
      <div className="text-xs text-muted-foreground">
        <span className="tabular-nums">
          Leave {formatClock(it.start)}, arrive {formatClock(it.end)}
        </span>
        {firstRide ? (
          <span className={live ? 'text-foreground' : undefined}>
            {' · '}
            <StatusDot live={live} />
            {statusLabel(option)}
          </span>
        ) : (
          ''
        )}
      </div>
      <ModeChips option={option} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        <span>
          {f.transfers === 0
            ? 'No transfers'
            : `${f.transfers} transfer${f.transfers === 1 ? '' : 's'}`}
        </span>
        <span className="inline-flex items-center gap-1">
          <WalkIcon className="h-3 w-3" />
          {formatDistance(f.walk_m)} walking
        </span>
      </div>
      <div className="text-xs font-medium" data-testid="reason">
        {option.reasons[pref]}
      </div>
      {alerts.length > 0 && (
        <span className="block space-y-0.5" data-testid="option-alerts">
          {alerts.slice(0, 2).map((a) => (
            <span
              key={a.alert_id}
              className="flex gap-1.5 rounded bg-[#D97706]/5 px-1.5 py-1 text-xs text-[#92400E]"
            >
              <span aria-hidden className="text-[#D97706]">
                ⚠
              </span>
              <span className="line-clamp-2">{a.header ?? 'Service alert on this route'}</span>
            </span>
          ))}
          {alerts.length > 2 && (
            <span className="block px-1.5 text-xs text-muted-foreground">
              +{alerts.length - 2} more alerts
            </span>
          )}
        </span>
      )}
    </button>
  );
}

/** The rail beside a leg: solid in the line color, dashed for a bike, dotted for a walk. */
function legRail(l: PlanLeg): { className: string; style?: CSSProperties } {
  const color = legColor(l);
  if (l.transit) {
    return {
      className: 'w-1 rounded-full',
      style: { background: color ?? 'var(--muted-foreground)' },
    };
  }
  if (l.rented_bike) {
    return {
      className: 'w-0 border-l-[3px] border-dashed',
      style: { borderColor: color ?? 'var(--muted-foreground)' },
    };
  }
  return { className: 'w-0 border-l-2 border-dotted border-muted-foreground/60' };
}

function RouteDetails({
  option,
  onBack,
  onStart,
}: {
  option: RankedOption;
  onBack: () => void;
  onStart?: () => void;
}) {
  const legs = option.itinerary.legs;
  const f = option.factors;
  const changes = transfers(legs);
  const hasRide = legs.some((l) => l.transit);
  let changeIdx = 0;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto max-md:flex-none max-md:overflow-visible">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <Button variant="ghost" size="sm" className="-ml-1" onClick={onBack}>
          ← Options
        </Button>
        {onStart && (
          <Button size="sm" onClick={onStart}>
            {legs[0] && !legs[0].transit ? 'Start walking' : 'Start riding'}
          </Button>
        )}
      </div>
      {/* The open option at a glance: time, when, fare, and live or scheduled. */}
      <div className="border-b border-border px-4 py-3" data-testid="route-summary">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xl font-semibold tabular-nums tracking-tight">
            {f.time_min} min
          </span>
          <span
            className={cn(
              'text-sm tabular-nums',
              f.fare.status === 'unknown' ? 'text-muted-foreground' : 'font-medium',
            )}
          >
            {f.fare.label}
            {f.fare.status === 'estimated' ? ' (estimated)' : ''}
          </span>
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground">
          <span className="tabular-nums">
            Leave {formatClock(option.itinerary.start)}, arrive {formatClock(option.itinerary.end)}
          </span>
          {hasRide && (
            <span className={f.confidence === 'live' ? 'text-foreground' : undefined}>
              {' · '}
              <StatusDot live={f.confidence === 'live'} />
              {statusLabel(option)}
            </span>
          )}
          {' · '}
          {f.transfers === 0
            ? 'No transfers'
            : `${f.transfers} transfer${f.transfers === 1 ? '' : 's'}`}
        </div>
        {(f.fare.notes ?? []).map((n) => (
          <p key={n} className="mt-1.5 text-xs text-muted-foreground" data-testid="fare-note">
            {n}
          </p>
        ))}
      </div>
      <ol aria-label="Route details" className="px-4 py-3">
        {legs.map((l, i) => {
          const prevRide = legs.slice(0, i).some((x) => x.transit);
          const change = l.transit && prevRide ? changes[changeIdx++] : undefined;
          const rail = legRail(l);
          const color = legColor(l);
          return (
            <li key={i} className="relative pb-4 pl-6 last:pb-0">
              {/* The leg's rail and its start dot. */}
              <span
                aria-hidden
                className={cn('absolute bottom-0 left-[5px] top-3', rail.className)}
                style={rail.style}
              />
              <span
                aria-hidden
                className="absolute left-0 top-[3px] h-3 w-3 rounded-full border-2 bg-card"
                style={{ borderColor: color ?? 'var(--muted-foreground)' }}
              />
              {change && (
                <p
                  className={cn(
                    'mb-1.5 rounded px-1.5 py-1 text-xs',
                    change.tight
                      ? 'bg-[#D97706]/10 font-medium text-[#92400E]'
                      : 'bg-muted text-muted-foreground',
                  )}
                >
                  Change at {change.at}: {change.minutes_available} min to make it
                  {change.walk_m > 0 ? `, ${formatDistance(change.walk_m)} walk` : ''}
                  {change.tight ? '. Tight connection, under 3 minutes.' : ''}
                </p>
              )}
              <p
                className={cn(
                  'text-sm',
                  l.transit || l.rented_bike ? 'font-semibold' : 'font-medium',
                )}
              >
                {legTitle(l)}
              </p>
              {l.transit ? (
                <div className="mt-0.5 space-y-0.5 text-xs text-muted-foreground">
                  <p>
                    {`Board at ${l.from.name ?? 'the stop'}`}
                    {l.from.platform_code ? `, platform ${l.from.platform_code}` : ''}
                    {`, ${formatClock(legStart(l))} (${timeLabel(l)})`}
                  </p>
                  {stopsText(l) && <p>{stopsText(l)}</p>}
                  <p>
                    Get off at {l.to.name ?? 'the stop'}, {formatClock(legEnd(l))}
                  </p>
                </div>
              ) : l.rented_bike ? (
                <div
                  className="mt-0.5 space-y-0.5 text-xs text-muted-foreground"
                  data-testid="bike-leg"
                >
                  <p>Pick up a bike at {l.from.name ?? 'the station'}</p>
                  <p>
                    {`Ride ${formatDistance(l.distance_m)}, about ${minutes(l.duration_s)} min`}
                  </p>
                  <p>Dock it at {l.to.name ?? 'the station'}</p>
                  {bikeCounts(l) && (
                    <p>
                      {bikeCounts(l)}
                      {l.bike?.checked_at ? `, ${updatedAgo(l.bike.checked_at)}` : ''}
                    </p>
                  )}
                </div>
              ) : (
                <div className="mt-0.5 text-xs text-muted-foreground">
                  <p>
                    {`${formatDistance(l.distance_m)}, about ${minutes(l.duration_s)} min`}
                    {l.to.name ? ` to ${l.to.name}` : ''}
                  </p>
                  {l.steps.length > 0 && (
                    <ol aria-label="Walking steps" className="mt-1 list-decimal space-y-0.5 pl-4">
                      {l.steps.map((s, j) => (
                        <li key={j}>{stepText(s)}</li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** "updated 2 min ago" for a bike count our server read (SPEC-DETAILED freshness labels). */
function updatedAgo(iso: string): string {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return min < 1 ? 'updated just now' : `updated ${min} min ago`;
}
