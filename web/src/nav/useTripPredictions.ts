// Polls our API (never the MBTA) every 15 s for the rider's current trip_id
// while `active` (Waiting, Boarding, Riding; not Paused). A failed poll keeps
// the last answer, which then ages on the server's clock until it is no
// longer live and the schedule shows. Resume starts again with a poll at once.

import { useEffect, useState } from 'react';
import { POLL_MS, type PredictionsAnswer } from './live-times';

interface Held {
  answer: PredictionsAnswer;
  /** Local clock when it arrived, to age as_of between polls. */
  localAt: number;
}

export function useTripPredictions(tripId: string | null, active: boolean, nowMs: number) {
  const [held, setHeld] = useState<Held | null>(null);

  useEffect(() => {
    setHeld(null);
    if (!tripId || !active) return;
    let stopped = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/trips/${encodeURIComponent(tripId)}/predictions`);
        if (!res.ok) return;
        const answer = (await res.json()) as PredictionsAnswer;
        if (!stopped) setHeld({ answer, localAt: Date.now() });
      } catch {
        // Keep the last answer; it ages out by itself.
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [tripId, active]);

  if (!held) return null;
  // as_of moved forward by the time since it arrived: age is still on the server's clock.
  const asOf = Date.parse(held.answer.as_of) + Math.max(0, nowMs - held.localAt);
  return { ...held.answer, as_of: new Date(asOf).toISOString() };
}
