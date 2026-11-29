// The latest state per vehicle, applying V3 stream events (SPEC 12):
// reset = replace all; add/update = upsert only if newer; remove = delete.
// Every change is reported so later layers (Redis, PostgreSQL, WebSocket)
// can follow along.

import type { Vehicle } from './normalize.js';

export type VehicleChange =
  | { type: 'reset'; vehicles: Vehicle[] }
  | { type: 'upsert'; vehicle: Vehicle }
  | { type: 'remove'; vehicleId: string };

export class VehicleState {
  private readonly vehicles = new Map<string, Vehicle>();

  get size(): number {
    return this.vehicles.size;
  }

  get(id: string): Vehicle | undefined {
    return this.vehicles.get(id);
  }

  all(): Vehicle[] {
    return [...this.vehicles.values()];
  }

  reset(vehicles: Vehicle[]): VehicleChange {
    this.vehicles.clear();
    for (const v of vehicles) {
      const have = this.vehicles.get(v.vehicleId);
      if (!have || isNewer(v, have)) this.vehicles.set(v.vehicleId, v);
    }
    return { type: 'reset', vehicles: this.all() };
  }

  /** Applies the vehicle only when it is newer than what we hold; returns null otherwise. */
  upsert(v: Vehicle): VehicleChange | null {
    const have = this.vehicles.get(v.vehicleId);
    if (have && !isNewer(v, have)) return null;
    this.vehicles.set(v.vehicleId, v);
    return { type: 'upsert', vehicle: v };
  }

  remove(id: string): VehicleChange | null {
    return this.vehicles.delete(id) ? { type: 'remove', vehicleId: id } : null;
  }
}

/** Strictly newer by the feed's own updated_at; equal times are duplicates. */
export function isNewer(a: Vehicle, b: Vehicle): boolean {
  return Date.parse(a.updatedAt) > Date.parse(b.updatedAt);
}
