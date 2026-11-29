// What the rider has selected on the map or in a list: one thing at a time,
// shown in the info panel and ringed on the map (frontend refinement). A new
// selection replaces the old one; Clear selection or Escape removes it.

import type { BikeDockProps } from '../map/bike-docks';
import type { SelectedStation } from '../map/station-popup';

export type Selection =
  | { kind: 'place'; id: string; name?: string }
  | { kind: 'station'; station: SelectedStation }
  | { kind: 'vehicle'; vehicleId: string }
  | { kind: 'bike'; dock: BikeDockProps; at: [number, number] }
  | null;

/** Two selections are the same thing (so a repeat tap does not reload the panel). */
export function sameSelection(a: Selection, b: Selection): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'place':
      return a.id === (b as typeof a).id;
    case 'station':
      return a.station.stop_id === (b as typeof a).station.stop_id;
    case 'vehicle':
      return a.vehicleId === (b as typeof a).vehicleId;
    case 'bike':
      return a.dock.station_id === (b as typeof a).dock.station_id;
  }
}
