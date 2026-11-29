// Map controls under MapLibre's zoom buttons (frontend refinement): the Layers
// menu, My location, Fit route (when a trip option is open), and Clear
// selection (when something is selected). Compact square buttons in the same
// flat style as the zoom buttons; the Layers menu is a small card of switches.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '../lib/utils';
import { LAYER_GROUPS, type LayerGroup, type LayerVisibility } from './layers';

export interface MapControlsProps {
  layers: LayerVisibility;
  onLayers: (v: LayerVisibility) => void;
  bikesEnabled: boolean;
  bikesStatus?: 'ok' | 'stale' | 'unknown';
  onLocate?: () => void;
  onFitRoute?: () => void;
  onClearSelection?: () => void;
}

function Ctl({
  label,
  onClick,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      {...(pressed !== undefined ? { 'aria-expanded': pressed } : {})}
      className={cn(
        'grid h-9 w-9 place-items-center rounded-md border border-border bg-card text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        pressed && 'bg-muted',
      )}
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="h-[18px] w-[18px] fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]"
      >
        {children}
      </svg>
    </button>
  );
}

/** Why a layer cannot be turned on, or null when it can. */
function unavailable(id: LayerGroup, bikesEnabled: boolean): string | null {
  if (id === 'parking') return 'No parking data yet';
  if (id === 'bikes' && !bikesEnabled) return 'Not available';
  return null;
}

export function MapControls({
  layers,
  onLayers,
  bikesEnabled,
  bikesStatus,
  onLocate,
  onFitRoute,
  onClearSelection,
}: MapControlsProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // Close the menu on Escape or a tap elsewhere.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  return (
    <div
      ref={box}
      className="absolute right-[10px] top-[86px] z-10 flex flex-col items-end gap-1.5"
      data-testid="map-controls"
    >
      <Ctl label="Layers" onClick={() => setOpen((o) => !o)} pressed={open}>
        <path d="M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5" />
      </Ctl>
      {open && (
        <div
          role="group"
          aria-label="Map layers"
          className="w-52 rounded-lg border border-border bg-card p-1.5 text-sm"
        >
          {LAYER_GROUPS.map(({ id, label }) => {
            const why = unavailable(id, bikesEnabled);
            const on = why === null && layers[id];
            return (
              <label
                key={id}
                className={cn(
                  'flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted',
                  why && 'cursor-not-allowed text-muted-foreground hover:bg-transparent',
                )}
              >
                <span>
                  {label}
                  {why && <span className="block text-xs">{why}</span>}
                  {id === 'bikes' && on && bikesStatus === 'stale' && (
                    <span className="block text-xs text-muted-foreground">
                      Counts over 15 min old
                    </span>
                  )}
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={on}
                  disabled={why !== null}
                  onChange={(e) => onLayers({ ...layers, [id]: e.target.checked })}
                  className="h-4 w-4 accent-[var(--foreground)]"
                />
              </label>
            );
          })}
        </div>
      )}
      {onLocate && (
        <Ctl label="My location" onClick={onLocate}>
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </Ctl>
      )}
      {onFitRoute && (
        <Ctl label="Fit route" onClick={onFitRoute}>
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
        </Ctl>
      )}
      {onClearSelection && (
        <Ctl label="Clear selection" onClick={onClearSelection}>
          <path d="M6 6l12 12M18 6L6 18" />
        </Ctl>
      )}
    </div>
  );
}
