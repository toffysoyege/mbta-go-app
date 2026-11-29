// A place page (SPEC 8): the nearest station and the walk, the lines there,
// Directions, and Start here.

import { useEffect, useState } from 'react';
import { getPlace, PLACE_CATEGORY_SINGULAR, type PlacePage as PlacePageData } from '../api';
import { Button } from '../components/ui/button';
import { CloseIcon } from '../components/CloseIcon';
import { LineBadge } from '../components/LineBadge';
import { formatWalk } from '../format';

export interface PlacePageProps {
  placeId: string;
  onBack: () => void;
  onLoaded: (page: PlacePageData) => void;
  onDirections: (page: PlacePageData) => void;
  onStartHere: (page: PlacePageData) => void;
}

export function PlacePage({
  placeId,
  onBack,
  onLoaded,
  onDirections,
  onStartHere,
}: PlacePageProps) {
  const [page, setPage] = useState<PlacePageData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    setPage(null);
    setFailed(false);
    getPlace(placeId, abort.signal)
      .then((p) => {
        setPage(p);
        onLoaded(p);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, [placeId, onLoaded]);

  const station = page?.nearest_station ?? null;

  // One header row (title, category, Close), as in the other panels.
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <header className="flex items-start justify-between gap-2 px-4 pt-5 md:pt-3.5">
        <div className="min-w-0">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            {page ? PLACE_CATEGORY_SINGULAR[page.place.place_category] : 'Place'}
          </p>
          {page && (
            <h2 className="truncate text-lg font-semibold leading-tight tracking-tight">
              {page.place.place_name}
            </h2>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="relative z-20 -mr-2 -mt-1 h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
          onClick={onBack}
          aria-label="Close details"
        >
          <CloseIcon />
        </Button>
      </header>
      {failed && (
        <p className="px-4 pb-4 pt-2 text-sm text-muted-foreground">
          This place is unavailable right now.
        </p>
      )}
      {!failed && !page && (
        <div className="space-y-2 px-4 pb-4 pt-2" aria-label="Loading">
          <div className="h-5 w-2/3 animate-pulse rounded bg-muted" />
          <div className="h-16 animate-pulse rounded-md bg-muted" />
        </div>
      )}
      {page && (
        <article className="space-y-3 px-4 pb-4 pt-3">
          <section
            aria-label="Nearest station"
            className="rounded-md border border-border bg-card px-3 py-2.5"
          >
            <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Nearest station
            </h3>
            {station ? (
              <>
                <p className="mt-1 truncate text-sm font-semibold">{station.stop_name}</p>
                <p className="text-[13px] text-muted-foreground" data-testid="walk">
                  {formatWalk(station.walk, station.straight_line_m)}
                </p>
                <ul className="mt-2 flex flex-wrap gap-1" aria-label="Lines">
                  {station.routes.map((r) => (
                    <li key={r.route_id}>
                      <LineBadge color={r.route_color}>{r.route_long_name ?? r.route_id}</LineBadge>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted-foreground">No subway station found.</p>
            )}
          </section>

          <div className="grid grid-cols-2 gap-2">
            <Button size="sm" onClick={() => onDirections(page)}>
              Directions
            </Button>
            <Button size="sm" variant="outline" onClick={() => onStartHere(page)}>
              Start here
            </Button>
          </div>

          <p className="text-[11px] text-muted-foreground">
            Place data © OpenStreetMap contributors
            {page.place.place_source_updated_at
              ? `, as of ${new Date(page.place.place_source_updated_at).toLocaleDateString('en-US')}`
              : ''}
            .
          </p>
        </article>
      )}
    </div>
  );
}
