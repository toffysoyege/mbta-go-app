// The browser's position watch during a trip (PLAN 5.5). It starts only after
// the rider taps Start (never on page load), stops on Pause and when the trip
// ends, and keeps readings in memory only: nothing is stored or sent, except
// as the start of a reroute while walking.

import { useEffect, useState } from 'react';
import { addReading, checkLoss, GPS_RULES, startGps, type GpsState } from './gps';

export interface GpsView {
  state: GpsState | null;
  /** The browser refused location, or has none. */
  denied: boolean;
  /** Watching now: the "Location in use" badge. */
  watching: boolean;
}

export function useGps(active: boolean): GpsView {
  const [state, setState] = useState<GpsState | null>(null);
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    if (!active) {
      // Paused or ended: stop using position and forget it.
      setState(null);
      return;
    }
    if (!('geolocation' in navigator)) {
      setDenied(true);
      return;
    }
    setDenied(false);
    setState(startGps(Date.now()));
    const id = navigator.geolocation.watchPosition(
      (pos) =>
        setState((s) =>
          s
            ? addReading(s, {
                lon: pos.coords.longitude,
                lat: pos.coords.latitude,
                accuracy_m: pos.coords.accuracy,
                at_ms: Date.now(),
              }).state
            : s,
        ),
      (err) => {
        if (err.code === 1) setDenied(true); // PERMISSION_DENIED
      },
      { enableHighAccuracy: true, maximumAge: 0 },
    );
    const loss = setInterval(
      () => setState((s) => (s ? checkLoss(s, Date.now()) : s)),
      GPS_RULES.minIntervalMs,
    );
    return () => {
      navigator.geolocation.clearWatch(id);
      clearInterval(loss);
    };
  }, [active]);

  return { state, denied, watching: active && !denied && state !== null };
}
