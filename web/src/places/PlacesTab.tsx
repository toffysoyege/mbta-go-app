// The Places tab (SPEC 8, PLAN 2.6): search and category chips filter the
// list and the map pins together; cards are sorted by distance from the
// rider's location if shared, else the start point, else Park Street.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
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
  /** The search field got focus (the app opens the phone sheet). */
  onSearchFocus?: () => void;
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
  onSearchFocus,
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

  // Hierarchy (frontend refinement): search with Use my location beside it,
  // one row of category chips that scrolls sideways (All first), the sort
  // line, then the results.
  return (
    <div className="flex min-h-0 flex-1 flex-col max-md:overflow-y-auto">
      <div className="space-y-3 border-b border-border px-4 pb-3 pt-3">
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 fill-none stroke-muted-foreground stroke-2 [stroke-linecap:round]"
            >
              <circle cx="11" cy="11" r="6.5" />
              <path d="M16 16l4.5 4.5" />
            </svg>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search places"
              aria-label="Search places"
              enterKeyHint="search"
              onFocus={onSearchFocus}
              // Search runs as you type; Enter just puts the phone keyboard away.
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="h-10 w-full rounded-md border border-border bg-muted/60 pl-9 pr-3 text-sm outline-none transition-colors placeholder:text-muted-foreground hover:bg-muted focus-visible:border-foreground/30 focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-ring/10"
            />
          </div>
          {origin !== 'location' && (
            <button
              type="button"
              onClick={onUseLocation}
              aria-label="Use my location"
              title="Use my location"
              className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-border bg-card text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <svg
                viewBox="0 0 24 24"
                aria-hidden="true"
                className="h-[18px] w-[18px] fill-none stroke-current stroke-2 [stroke-linecap:round]"
              >
                <circle cx="12" cy="12" r="3" />
                <circle cx="12" cy="12" r="7.5" />
                <path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22" />
              </svg>
            </button>
          )}
        </div>
        {origin === 'location' && (
          // Shared: say so, and let the rider update it or go back (Reset).
          <div
            className="flex items-center gap-2 rounded-md bg-muted px-3 py-1 text-sm"
            data-testid="location-shared"
          >
            <span
              aria-hidden
              className="h-2.5 w-2.5 shrink-0 rounded-full bg-foreground ring-2 ring-card"
            />
            <span className="min-w-0 flex-1 truncate">Using your location</span>
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onUseLocation}>
              Update
            </Button>
            {onClearLocation && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={onClearLocation}
              >
                Reset
              </Button>
            )}
          </div>
        )}
        {locationMessage && <p className="text-xs text-muted-foreground">{locationMessage}</p>}
        <div
          className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-0.5 pr-10 [mask-image:linear-gradient(to_right,black_calc(100%-2.5rem),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          role="group"
          aria-label="Categories"
        >
          <Chip pressed={selected.length === 0} onClick={() => setSelected([])}>
            All
          </Chip>
          {CATEGORIES.map((c) => (
            <Chip key={c} pressed={selected.includes(c)} onClick={() => toggle(c)}>
              {PLACE_CATEGORY_LABELS[c]}
            </Chip>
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
            <span className="tabular-nums">
              {places.length === 1 ? '1 place' : `${places.length} places`}
            </span>
          )}
        </div>
      </div>
      <ul
        className="min-h-0 flex-1 overflow-y-auto max-md:flex-none max-md:overflow-visible"
        aria-label="Places"
      >
        {failed && (
          <li className="px-4 py-6 text-sm text-muted-foreground">
            Places are unavailable right now. Try again in a moment.
          </li>
        )}
        {!failed && !data && (
          <li className="space-y-3 px-4 py-3" aria-hidden>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="space-y-1.5">
                <div className="h-3.5 w-2/3 animate-pulse rounded bg-muted" />
                <div className="h-3 w-1/4 animate-pulse rounded bg-muted" />
              </div>
            ))}
          </li>
        )}
        {!failed && data && places.length === 0 && (
          <li className="px-4 py-6 text-sm text-muted-foreground">
            No places match. Try another search or category.
          </li>
        )}
        {places.map((p) => {
          const isSelected = p.id === selectedId;
          return (
            <li key={p.id} className="border-b border-border/70 last:border-b-0">
              <button
                type="button"
                onClick={() => onOpen(p.id, p.name)}
                aria-current={isSelected ? 'true' : undefined}
                className={cn(
                  'relative flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:bg-muted focus-visible:outline-none',
                  isSelected &&
                    'bg-muted before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-foreground',
                )}
              >
                <span className="min-w-0">
                  <span
                    className={cn(
                      'block truncate text-sm',
                      isSelected ? 'font-semibold' : 'font-medium',
                    )}
                  >
                    {isSelected && (
                      // The selected place's purple pin, as on the map.
                      <svg
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                        className="mr-1 inline-block h-3.5 w-3.5 align-[-2px]"
                      >
                        <path
                          d="M12 22s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"
                          fill="var(--marker-place)"
                        />
                        <circle cx="12" cy="10" r="2.6" fill="#fff" />
                      </svg>
                    )}
                    {p.name}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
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

/** A category chip: pressed chips are filled, like the selected tab's underline. */
function Chip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        pressed
          ? 'border-foreground bg-foreground text-card'
          : 'border-border bg-card text-foreground/80 hover:border-foreground/30 hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}
