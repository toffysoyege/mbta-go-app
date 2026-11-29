// A place page (SPEC 8): the nearest station and the walk, the lines there,
// Directions, and Start here.

import { useEffect, useState } from 'react';
import { getPlace, PLACE_CATEGORY_SINGULAR, type PlacePage as PlacePageData } from '../api';
import { Button } from '../components/ui/button';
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

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="border-b border-border p-3">
        <Button variant="ghost" size="sm" onClick={onBack} aria-label="Close details">
          ✕ Close
        </Button>
      </div>
      {failed && (
        <p className="p-3 text-sm text-muted-foreground">This place is unavailable right now.</p>
      )}
      {!failed && !page && <p className="p-3 text-sm text-muted-foreground">Loading…</p>}
      {page && (
        <article className="space-y-4 p-3">
          <header>
            <h2 className="text-lg font-semibold tracking-tight">{page.place.place_name}</h2>
            <p className="text-sm text-muted-foreground">
              {PLACE_CATEGORY_SINGULAR[page.place.place_category]}
            </p>
          </header>

          <section
            aria-label="Nearest station"
            className="rounded-md border border-border bg-card p-3"
          >
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Nearest station
            </h3>
            {station ? (
              <>
                <p className="mt-1 text-sm font-medium">{station.stop_name}</p>
                <p className="text-sm text-muted-foreground" data-testid="walk">
                  {formatWalk(station.walk, station.straight_line_m)}
                </p>
                <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Lines">
                  {station.routes.map((r) => (
                    <li
                      key={r.route_id}
                      className="flex items-center gap-1.5 rounded-md border border-border px-2 py-0.5 text-xs"
                    >
                      <span
                        aria-hidden
                        className="h-2.5 w-2.5 rounded-full"
                        style={{
                          background: r.route_color
                            ? `#${r.route_color}`
                            : 'var(--muted-foreground)',
                        }}
                      />
                      {r.route_long_name ?? r.route_id}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted-foreground">No subway station found.</p>
            )}
          </section>

          <div className="flex gap-2">
            <Button onClick={() => onDirections(page)}>Directions</Button>
            <Button variant="outline" onClick={() => onStartHere(page)}>
              Start here
            </Button>
          </div>

          <p className="text-xs text-muted-foreground">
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
