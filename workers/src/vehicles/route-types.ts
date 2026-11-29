// PLAN 3.3: can one V3 stream filter several route types? The worker asks for
// filter[route_type]=0,1,3 on one connection. This counts what came back by
// GTFS route_type, so a check can tell whether every asked-for type arrived.

export interface RouteTypeCoverage {
  /** Vehicles per GTFS route_type that was asked for. */
  counts: Map<number, number>;
  /** Asked-for route types with no vehicle. */
  missing: number[];
  /** Vehicles whose route is not in the active GTFS import, or has no route. */
  unknownRoute: number;
  /** Vehicles on a route type that was not asked for (the filter leaked). */
  unexpected: number;
}

export function routeTypeCoverage(
  vehicleRouteIds: (string | null)[],
  routeTypeById: ReadonlyMap<string, number>,
  asked: readonly number[],
): RouteTypeCoverage {
  const counts = new Map<number, number>(asked.map((t) => [t, 0]));
  let unknownRoute = 0;
  let unexpected = 0;
  for (const id of vehicleRouteIds) {
    const type = id === null ? undefined : routeTypeById.get(id);
    if (type === undefined) unknownRoute++;
    else if (counts.has(type)) counts.set(type, (counts.get(type) ?? 0) + 1);
    else unexpected++;
  }
  const missing = asked.filter((t) => (counts.get(t) ?? 0) === 0);
  return { counts, missing, unknownRoute, unexpected };
}
