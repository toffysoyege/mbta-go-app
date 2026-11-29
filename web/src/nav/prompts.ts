// What the navigation view says and which taps it offers in each state
// (PLAN 5.2, SPEC 8 "Prompts", SPEC-DETAILED "Navigation view"). Pure, so the
// wording is tested. Every transition here is a rider tap; vehicle data only
// moves Waiting to Boarding, and GPS never confirms anything.

import type { PlanLeg } from '../api';
import { legName, legTitle } from '../directions/trip-view';
import { currentLeg, type NavEvent, type NavState } from './machine';

export interface PromptAction {
  label: string;
  event: NavEvent;
}

export interface Prompt {
  /** The current instruction, in large text. */
  title: string;
  detail: string | null;
  actions: PromptAction[];
}

const stopName = (name: string | null) => name ?? 'the stop';

/** "train" for rail, "bus" for buses. */
export function vehicleWord(l: PlanLeg): string {
  return l.mode === 'BUS' ? 'bus' : 'train';
}

function nextRide(state: NavState): PlanLeg | null {
  const legs = state.itinerary?.legs ?? [];
  return legs.slice(state.record.leg_index + 1).find((l) => l.transit) ?? null;
}

/**
 * The Bluebikes leg in the current stretch between rides (or to the
 * destination), if the rider bikes part of it (PLAN 7.1).
 */
export function bikeInStretch(state: NavState): PlanLeg | null {
  const legs = state.itinerary?.legs ?? [];
  for (const l of legs.slice(state.record.leg_index)) {
    if (l.transit) return null;
    if (l.rented_bike) return l;
  }
  return null;
}

const bikeDetail = (b: PlanLeg) =>
  `Pick up a Bluebikes bike at ${b.from.name ?? 'the station'}, dock it at ${b.to.name ?? 'the station'}`;

function stopsLeft(l: PlanLeg): string | null {
  if (l.stops_count === null) return null;
  return l.stops_count === 1 ? '1 stop' : `${l.stops_count} stops`;
}

const REROUTE_REASON = {
  walking: 'From where you are',
  waiting: 'From your stop',
  next_one: 'Skipping that vehicle, from your stop',
  riding: "From your vehicle's next stop",
  missed_transfer: 'From your transfer stop',
} as const;

export function promptFor(state: NavState, destinationName: string | null): Prompt | null {
  if (state.status === 'rerouting') {
    return {
      title: 'Finding a new route…',
      detail: state.reroute ? REROUTE_REASON[state.reroute.kind] : null,
      actions: [],
    };
  }
  const base = basePrompt(state, destinationName);
  // SPEC-DETAILED: if OTP is unavailable, the rider keeps the current leg and can Try again.
  if (base && state.reroute?.error) {
    return {
      ...base,
      detail: `${state.reroute.error}. You keep your current route.`,
      actions: [...base.actions, { label: 'Try again', event: { type: 'try_again' } }],
    };
  }
  return base;
}

function basePrompt(state: NavState, destinationName: string | null): Prompt | null {
  const leg = currentLeg(state);
  switch (state.status) {
    case 'rerouting':
      return null;
    case 'route_selected': {
      const first = state.itinerary?.legs[0];
      return {
        title: first && !first.transit ? 'Ready to go' : 'Ready to ride',
        detail: null,
        actions: [
          {
            label: first && !first.transit ? 'Start walking' : 'Start riding',
            event: { type: 'start' },
          },
        ],
      };
    }
    case 'walking_to_stop':
    case 'transfer': {
      if (!leg) return null;
      const ride = nextRide(state);
      const bike = bikeInStretch(state);
      if (bike) {
        // Walk to a dock, bike, dock, then walk to the stop for the next ride.
        const stop = stopName(ride?.from.name ?? null);
        return {
          title: `Bike to ${stop}`,
          detail: [bikeDetail(bike), ride ? `For the ${legTitle(ride)}` : null]
            .filter(Boolean)
            .join(' · '),
          actions: [{ label: "I'm here", event: { type: 'im_here' } }],
        };
      }
      const to = stopName(leg.to.name);
      return {
        title: state.status === 'transfer' ? `Change at ${to}` : `Walk to ${to}`,
        detail: ride ? `For the ${legTitle(ride)}` : null,
        actions: [{ label: "I'm here", event: { type: 'im_here' } }],
      };
    }
    case 'waiting': {
      if (!leg) return null;
      return {
        title: `Wait for the ${legTitle(leg)}`,
        detail: `At ${stopName(leg.from.name)}`,
        actions: [
          { label: `I'm on the ${vehicleWord(leg)}`, event: { type: 'im_on' } },
          { label: 'Next one', event: { type: 'next_one' } },
        ],
      };
    }
    case 'boarding': {
      if (!leg) return null;
      // SPEC 8: "Your Red Line train is at Park Street. Are you on it?"
      return {
        title: `Your ${legName(leg)} ${vehicleWord(leg)} is at ${stopName(leg.from.name)}. Are you on it?`,
        detail: leg.headsign ? `Toward ${leg.headsign}` : null,
        actions: [
          { label: `I'm on the ${vehicleWord(leg)}`, event: { type: 'im_on' } },
          { label: 'Next one', event: { type: 'next_one' } },
        ],
      };
    }
    case 'riding': {
      if (!leg) return null;
      const stops = stopsLeft(leg);
      return {
        title: `Ride to ${stopName(leg.to.name)}`,
        detail: [legTitle(leg), stops].filter(Boolean).join(' · '),
        actions: [
          { label: 'I got off', event: { type: 'got_off' } },
          { label: 'I missed it', event: { type: 'missed_it' } },
        ],
      };
    }
    case 'walking_to_destination': {
      const bike = bikeInStretch(state);
      const where = destinationName ?? leg?.to.name ?? 'your destination';
      return {
        title: bike ? `Bike to ${where}` : `Walk to ${where}`,
        detail: bike ? bikeDetail(bike) : null,
        actions: [{ label: 'Arrived', event: { type: 'arrived' } }],
      };
    }
    case 'arrived':
      return { title: 'You have arrived', detail: null, actions: [] };
    case 'paused':
      return {
        title: 'Trip paused',
        detail: 'Prompts and location are off until you resume.',
        actions: [{ label: 'Resume', event: { type: 'resume' } }],
      };
    case 'cancelled':
      return null;
  }
}

/** One segment per leg for the progress bar: done, current, or ahead. */
export function progress(state: NavState): ('done' | 'current' | 'ahead')[] {
  const legs = state.itinerary?.legs ?? [];
  const at = state.status === 'arrived' ? legs.length : state.record.leg_index;
  return legs.map((_, i) => (i < at ? 'done' : i === at ? 'current' : 'ahead'));
}
