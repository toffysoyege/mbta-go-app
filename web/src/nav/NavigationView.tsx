// The navigation view (PLAN 5.2, SPEC 8 "Prompts", SPEC-DETAILED "Navigation
// view"). The panel shows the current instruction in large text, the legs,
// and progress as a segmented bar; the prompt bar at the bottom of the map
// holds the taps for this state plus Pause and End trip, so they stay
// visible with the list hidden or the map expanded.

import { useEffect, useState } from 'react';
import { Button } from '../components/ui/button';
import { legColor, legTitle } from '../directions/trip-view';
import { formatClock } from '../format';
import { cn } from '../lib/utils';
import {
  arrivalEstimate,
  countdownText,
  freshnessText,
  legLiveTimes,
  timeNote,
  transferAtRisk,
} from './live-times';
import { currentLeg, isActive, type NavEvent, type NavState } from './machine';
import { progress, promptFor } from './prompts';
import { useTripPredictions } from './useTripPredictions';
import type { GpsHint } from './gps';

export interface NavigationProps {
  state: NavState;
  destinationName: string | null;
  dispatch: (e: NavEvent) => void;
  /** After Arrived or End trip: back to planning. */
  onDone: () => void;
  /** SPEC-DETAILED: no live position for the rider's vehicle; nothing scheduled is drawn instead. */
  vehicleUnavailable?: boolean;
  /** PLAN 5.5: "Location in use" while watching; "Location unavailable" when denied or lost. */
  locationBadge?: 'in_use' | 'unavailable' | null;
}

/** GPS suggests; the rider still taps (PLAN 5.5). */
const HINT_TEXT: Record<GpsHint, string> = {
  at_stop: "Looks like you're at the stop.",
  at_destination: "Looks like you've arrived.",
  off_route: 'You seem to be off the route.',
};

/** A clock that re-renders every few seconds, for countdowns and ages. */
function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

const LIVE_STATES = ['waiting', 'boarding', 'riding'];

function LiveTimes({
  state,
  nowMs,
  dispatch,
}: {
  state: NavState;
  nowMs: number;
  dispatch: (e: NavEvent) => void;
}) {
  const leg = currentLeg(state);
  const following = LIVE_STATES.includes(state.status) && leg?.transit === true;
  const answer = useTripPredictions(following ? state.record.trip_id : null, following, nowMs);
  if (!following || !leg) return null;
  const legs = state.itinerary?.legs ?? [];
  const i = state.record.leg_index;
  const times = legLiveTimes(leg, answer);
  const riding = state.status === 'riding';
  const shown = riding ? times.arrive : times.depart;
  const arrival = arrivalEstimate(legs, i, answer);
  const fresh = freshnessText(answer);
  const nextChange = legs.slice(i + 1).find((l) => l.transit);
  // The server's clock for the countdown, when we have it.
  const serverNow = answer ? Date.parse(answer.as_of) : nowMs;
  return (
    <div aria-label="Live times" role="group" className="space-y-1 text-sm">
      {shown.cancelled || times.depart.cancelled ? (
        <p role="alert" className="font-medium">
          {riding
            ? 'This trip no longer stops at your exit stop.'
            : 'This trip is cancelled at this stop.'}
        </p>
      ) : (
        <p data-testid="live-time">
          {riding
            ? `Arrive ${leg.to.name ?? 'at your stop'} ${formatClock(shown.time)}`
            : `${countdownText(shown.time, serverNow)}, ${formatClock(shown.time)}`}
          {' · '}
          <span data-testid="time-note">{timeNote(shown)}</span>
        </p>
      )}
      <p className="text-xs text-muted-foreground" data-testid="arrival-estimate">
        Arrive about {formatClock(arrival.time)} (
        {arrival.source === 'live' ? 'live estimate' : 'scheduled'}){fresh ? ` · ${fresh}` : ''}
      </p>
      {riding && transferAtRisk(legs, i, answer) && nextChange && (
        <p role="alert" className="text-xs font-medium">
          Running late: you may miss your change to the {legTitle(nextChange)}.{' '}
          <Button variant="outline" size="sm" onClick={() => dispatch({ type: 'reroute_request' })}>
            Find a new route
          </Button>
        </p>
      )}
    </div>
  );
}

export function NavigationPanel({
  state,
  destinationName,
  vehicleUnavailable,
  locationBadge,
  dispatch,
}: NavigationProps) {
  const prompt = promptFor(state, destinationName);
  const legs = state.itinerary?.legs ?? [];
  const segments = progress(state);
  const nowMs = useNow(5_000);
  return (
    <section aria-label="Navigation" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
      <div>
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          {state.status === 'paused' ? 'Paused' : 'Trip in progress'}
        </p>
        <h2 className="mt-1 text-xl font-semibold leading-snug" data-testid="nav-instruction">
          {prompt?.title}
        </h2>
        {prompt?.detail && <p className="mt-1 text-sm text-muted-foreground">{prompt.detail}</p>}
      </div>
      <LiveTimes state={state} nowMs={nowMs} dispatch={dispatch} />
      {vehicleUnavailable && (
        <p className="text-xs text-muted-foreground" data-testid="vehicle-unavailable">
          Vehicle position unavailable
        </p>
      )}
      {locationBadge && (
        <p className="text-xs" data-testid="location-badge">
          {locationBadge === 'in_use' ? 'Location in use' : 'Location unavailable'}
        </p>
      )}
      <ol aria-label="Trip progress" className="flex gap-1">
        {segments.map((s, i) => {
          const color = legs[i] ? legColor(legs[i]) : null;
          return (
            <li
              key={i}
              data-state={s}
              aria-label={`Leg ${i + 1}: ${s}`}
              className={cn(
                'h-1.5 flex-1 rounded-full',
                s === 'ahead' ? 'bg-muted' : color ? '' : 'bg-foreground',
                s === 'current' && 'ring-1 ring-foreground ring-offset-1',
              )}
              style={s !== 'ahead' && color ? { background: color } : undefined}
            />
          );
        })}
      </ol>
      <ol aria-label="Legs" className="space-y-2 text-sm">
        {legs.map((l, i) => (
          <li
            key={i}
            className={cn(
              'flex items-baseline justify-between gap-2',
              segments[i] === 'done' && 'text-muted-foreground line-through',
              segments[i] === 'current' && 'font-medium',
            )}
          >
            <span>
              {l.transit ? legTitle(l) : 'Walk'}
              {l.to.name ? ` to ${l.to.name}` : ''}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {formatClock(l.end_estimated ?? l.end_scheduled)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Taps that start a reroute; shown only once the app can carry one out. */
const REROUTE_EVENTS = new Set(['next_one', 'missed_it', 'try_again', 'reroute_request']);

export function PromptBar({
  state,
  destinationName,
  dispatch,
  onDone,
  rerouteEnabled = false,
  hint = null,
}: NavigationProps & { rerouteEnabled?: boolean; hint?: GpsHint | null }) {
  const full = promptFor(state, destinationName);
  const prompt = full && {
    ...full,
    actions: full.actions.filter((a) => rerouteEnabled || !REROUTE_EVENTS.has(a.event.type)),
  };
  // Every active state, rerouting included (MVP: Pause, Resume, End from every active state).
  const canPause = isActive(state.status) || state.status === 'rerouting';
  return (
    <div
      role="region"
      aria-label="Trip prompt"
      className="pointer-events-auto absolute inset-x-3 bottom-3 z-10 rounded-lg border border-border bg-card p-3"
    >
      <p className="text-sm font-medium" data-testid="prompt-title">
        {prompt?.title}
      </p>
      {hint && (
        <p className="mt-1 text-xs text-muted-foreground" data-testid="gps-hint">
          {HINT_TEXT[hint]}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {hint === 'off_route' && rerouteEnabled && (
          <Button size="sm" variant="outline" onClick={() => dispatch({ type: 'reroute_request' })}>
            Reroute
          </Button>
        )}
        {prompt?.actions.map((a) => (
          <Button key={a.label} size="sm" onClick={() => dispatch(a.event)}>
            {a.label}
          </Button>
        ))}
        {state.status === 'arrived' && (
          <Button size="sm" onClick={onDone}>
            Plan a new trip
          </Button>
        )}
        <span className="flex-1" />
        {canPause && (
          <Button variant="outline" size="sm" onClick={() => dispatch({ type: 'pause' })}>
            Pause
          </Button>
        )}
        {(canPause || state.status === 'paused') && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              dispatch({ type: 'end' });
              onDone();
            }}
          >
            End trip
          </Button>
        )}
      </div>
    </div>
  );
}
