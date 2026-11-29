// From / To field (SPEC 8): suggestions come from our own place and station
// search as the rider types; a typed address goes to the geocoder only when
// submitted (Enter), never per keystroke (SPEC 11).

import { useEffect, useState } from 'react';
import {
  ApiError,
  geocodeAddress,
  PLACE_CATEGORY_SINGULAR,
  searchPlaces,
  type PlaceResult,
} from '../api';
import type { Endpoint } from './DirectionsTab';

export interface EndpointInputProps {
  label: 'From' | 'To';
  value: Endpoint | null;
  onChange: (e: Endpoint | null) => void;
}

export function EndpointInput({ label, value, onChange }: EndpointInputProps) {
  const [text, setText] = useState(value?.name ?? '');
  const [suggestions, setSuggestions] = useState<PlaceResult[]>([]);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => setText(value?.name ?? ''), [value]);

  useEffect(() => {
    const q = text.trim();
    if (!open || q.length < 2 || q === value?.name) {
      setSuggestions([]);
      return;
    }
    const abort = new AbortController();
    const t = setTimeout(() => {
      searchPlaces({ q, limit: 6 }, abort.signal)
        .then((r) => setSuggestions(r.results))
        .catch(() => setSuggestions([]));
    }, 200);
    return () => {
      clearTimeout(t);
      abort.abort();
    };
  }, [text, open, value]);

  const pick = (p: { name: string; lon: number; lat: number }) => {
    onChange({ name: p.name, lon: p.lon, lat: p.lat });
    setOpen(false);
    setSuggestions([]);
    setMessage(null);
  };

  const submitAddress = async () => {
    const q = text.trim();
    if (q.length < 3) return;
    if (suggestions[0]) return pick(suggestions[0]);
    try {
      const r = await geocodeAddress(q);
      if (r.results[0]) pick(r.results[0]);
      else setMessage('No address found. Pick a place, station, or drop a pin.');
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Address search unavailable.');
    }
  };

  const id = `endpoint-${label.toLowerCase()}`;
  return (
    <div className="relative">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <span className="w-10 shrink-0 text-xs text-muted-foreground">{label}</span>
        <input
          id={id}
          type="search"
          value={text}
          placeholder="Place, station, or address"
          autoComplete="off"
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            setMessage(null);
            if (value) onChange(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submitAddress();
            if (e.key === 'Escape') setOpen(false);
          }}
          className="h-9 min-w-0 flex-1 rounded-md border border-border bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      {open && suggestions.length > 0 && (
        <ul
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute left-12 right-0 z-30 mt-1 rounded-md border border-border bg-card"
        >
          {suggestions.map((s) => (
            <li key={`${s.kind}-${s.id}`} role="option" aria-selected={false}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s)}
                className="flex w-full justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
              >
                <span className="truncate">{s.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {PLACE_CATEGORY_SINGULAR[s.category]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {message && <p className="ml-12 mt-1 text-xs text-muted-foreground">{message}</p>}
    </div>
  );
}
