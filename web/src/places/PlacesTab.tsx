// The Places tab (SPEC 8, PLAN 2.6): search and category chips filter the
// list and the map pins together; cards are sorted by distance from the
// rider's location if shared, else the start point, else Park Street.

import { useEffect, useMemo, useState } from 'react';
import {
  PLACE_CATEGORY_LABELS,
  PLACE_CATEGORY_SINGULAR,
  searchPlaces,
  type LonLat,
  type PlaceCategory,
  type PlaceResult,
  type PlacesResponse,
} from '../api';
import { Button } from '../components/ui/button';
import { distanceOrigin, formatDistance } from '../format';
import { cn } from '../lib/utils';

const CATEGORIES = Object.keys(PLACE_CATEGORY_LABELS) as PlaceCategory[];

export interface PlacesTabProps {
  near: LonLat | null;
  onResults: (places: PlaceResult[]) => void;
  onOpen: (id: string, name?: string) => void;
  /** The place shown in the info panel, highlighted in the list. */
  selectedId?: string | null;
  onUseLocation: () => void;
  /** Forget the shared location (Reset): distances go back to the start point or Park Street. */
  onClearLocation?: () => void;
  /** What distances are measured from: the shared location, the trip's start, or Park Street. */
  origin?: 'location' | 'start' | 'park_street';
  locationMessage: string | null;
}

export function PlacesTab({
  near,
  onResults,
  onOpen,
  selectedId = null,
  onUseLocation,
  onClearLocation,
  origin = near ? 'location' : 'park_street',
  locationMessage,
}: PlacesTabProps) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [selected, setSelected] = useState<PlaceCategory[]>([]);
  const [data, setData] = useState<PlacesResponse | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const abort = new AbortController();
    searchPlaces(
      { q: debounced, categories: selected.length ? selected : CATEGORIES, near, limit: 100 },
      abort.signal,
    )
      .then((d) => {
        setData(d);
        setFailed(false);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, [debounced, selected, near]);

  // The Places guide lists places only, nearest first, even while searching.
  const places = useMemo(
    () =>
      (data?.results ?? [])
        .filter((r) => r.kind === 'place')
        .sort((a, b) => a.distance_m - b.distance_m),
    [data],
  );
  useEffect(() => onResults(places), [places, onResults]);

  const toggle = (c: PlaceCategory) =>
    setSelected((s) => (s.includes(c) ? s.filter((x) => x !== c) : [...s, c]));

  // Hierarchy (frontend refinement): search, Use my location, one row of
  // category chips that scrolls sideways, the sort line, then the results.
  return (
    <div className="flex min-h-0 flex-1 flex-col max-md:overflow-y-auto">
      <div className="space-y-2.5 border-b border-border px-3 pb-2.5 pt-3">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search places"
          aria-label="Search places"
          className="h-10 w-full rounded-md border border-border bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        {origin === 'location' ? (
          // Shared: say so, and let the rider update it or go back (Reset).
          <div
            className="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm"
            data-testid="location-shared"
          >
            <span
              aria-hidden
              className="h-2.5 w-2.5 shrink-0 rounded-full bg-foreground ring-2 ring-border"
            />
            <span className="min-w-0 flex-1 truncate">Using your location</span>
            <Button variant="ghost" size="sm" onClick={onUseLocation}>
              Update
            </Button>
            {onClearLocation && (
              <Button variant="ghost" size="sm" onClick={onClearLocation}>
                Reset
              </Button>
            )}
          </div>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="w-full justify-start gap-2"
            onClick={onUseLocation}
          >
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="h-4 w-4 fill-none stroke-current stroke-2 [stroke-linecap:round]"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
            </svg>
            Use my location
          </Button>
        )}
        {locationMessage && <p className="text-xs text-muted-foreground">{locationMessage}</p>}
        <div
          className="-mx-3 flex gap-1.5 overflow-x-auto px-3 pb-0.5 [scrollbar-width:thin]"
          role="group"
          aria-label="Categories"
        >
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={selected.includes(c)}
              onClick={() => toggle(c)}
              className={cn(
                'h-7 shrink-0 rounded-full border px-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                selected.includes(c)
                  ? 'border-foreground bg-primary text-primary-foreground'
                  : 'border-border bg-card hover:bg-muted',
              )}
            >
              {PLACE_CATEGORY_LABELS[c]}
            </button>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span data-testid="distance-origin">
            {data
              ? `Sorted by distance ${
                  data.distance_from === 'near' && origin === 'start'
                    ? 'from your start point'
                    : distanceOrigin(data.distance_from)
                }`
              : 'Loading…'}
          </span>
          {data && !failed && (
            <span>{places.length === 1 ? '1 place' : `${places.length} places`}</span>
          )}
        </div>
      </div>
      <ul
        className="min-h-0 flex-1 overflow-y-auto max-md:flex-none max-md:overflow-visible"
        aria-label="Places"
      >
        {failed && (
          <li className="p-4 text-sm text-muted-foreground">
            Places are unavailable right now. Try again in a moment.
          </li>
        )}
        {!failed && !data && (
          <li className="space-y-2 p-3" aria-hidden>
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded-md bg-muted" />
            ))}
          </li>
        )}
        {!failed && data && places.length === 0 && (
          <li className="p-4 text-sm text-muted-foreground">
            No places match. Try another search or category.
          </li>
        )}
        {places.map((p) => {
          const isSelected = p.id === selectedId;
          return (
            <li key={p.id} className="border-b border-border">
              <button
                type="button"
                onClick={() => onOpen(p.id, p.name)}
                aria-current={isSelected ? 'true' : undefined}
                className={cn(
                  'flex w-full items-baseline justify-between gap-3 border-l-2 px-3 py-2.5 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none',
                  isSelected ? 'border-l-foreground bg-muted' : 'border-l-transparent',
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{p.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {PLACE_CATEGORY_SINGULAR[p.category]}
                  </span>
                </span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {formatDistance(p.distance_m)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
