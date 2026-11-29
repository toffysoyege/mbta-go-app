// Vehicles glide between positions instead of jumping (SPEC-DETAILED, "The map
// animates between positions instead of jumping"). Pure: no map or DOM here.
//
// When a vehicle gets a new position, it moves in a straight line from where it
// is drawn now to the new point. The glide lasts as long as the gap between its
// last two updates (clamped), so a vehicle updated every 10 s keeps moving
// instead of hopping and then sitting still. A jump longer than SNAP_M (a data
// glitch, or a vehicle reappearing far away) and the reduced-motion setting
// place it at once.

export type LonLat = [number, number];

export const GLIDE = {
  /** Glide length for a vehicle's first move, before we know its update rhythm. */
  firstMs: 2_000,
  minMs: 1_000,
  maxMs: 10_000,
  /** Farther than this in one update: place it, don't glide. */
  snapM: 2_000,
};

interface Track {
  from: LonLat;
  to: LonLat;
  startMs: number;
  durMs: number;
}

/** Distance in meters on a sphere, enough to decide whether to snap. */
export function metersBetween(a: LonLat, b: LonLat): number {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Vehicles redraw at most this often. Every redraw repaints the whole map
 * (about three frames). Redrawing on every animation frame kept the page's
 * main thread 100% busy with ~360 live vehicles where Chrome draws the map
 * without a GPU (common on Linux, ~180 ms a frame), and the page stopped
 * responding. A train moves about a pixel per second at city zoom, so two
 * redraws a second still look continuous; slower devices redraw less often.
 */
export const DRAW_INTERVAL_MS = 500;

/** Repaints slower than these (median, ms) lower the redraw rate. */
export const SLOW_FRAME_MS = 50;
export const VERY_SLOW_FRAME_MS = 120;

/** The redraw interval for a device whose map frames take frameMs (null: not measured yet). */
export function drawIntervalFor(frameMs: number | null): number {
  if (frameMs === null || frameMs <= SLOW_FRAME_MS) return DRAW_INTERVAL_MS;
  if (frameMs <= VERY_SLOW_FRAME_MS) return 1_000;
  return 2_500;
}

/** How long to wait before the next redraw, given when the last one ran. */
export function nextDrawDelay(
  lastDrawMs: number,
  nowMs: number,
  intervalMs = DRAW_INTERVAL_MS,
): number {
  return Math.max(0, lastDrawMs + intervalMs - nowMs);
}

/**
 * The median time between back-to-back map frames: about what one frame
 * costs. Gaps over a second are idle time, not frame cost, and are ignored.
 */
export class FrameMeter {
  private gaps: number[] = [];
  private last: number | null = null;

  frame(nowMs: number): void {
    if (this.last !== null) {
      const gap = nowMs - this.last;
      if (gap < 1_000) {
        this.gaps.push(gap);
        if (this.gaps.length > 30) this.gaps.shift();
      }
    }
    this.last = nowMs;
  }

  /** null until there are enough frames to judge. */
  medianMs(): number | null {
    if (this.gaps.length < 8) return null;
    const sorted = [...this.gaps].sort((a, b) => a - b);
    return sorted[sorted.length >> 1] ?? null;
  }
}

export class Glide {
  private tracks = new Map<string, Track>();

  constructor(private readonly reducedMotion: () => boolean = () => false) {}

  /** Records where a vehicle should be; starts a glide if the point changed. */
  set(id: string, to: LonLat, nowMs: number): void {
    const t = this.tracks.get(id);
    if (!t) {
      this.tracks.set(id, { from: to, to, startMs: nowMs, durMs: 0 });
      return;
    }
    if (t.to[0] === to[0] && t.to[1] === to[1]) return;
    const here = this.position(id, nowMs) ?? to;
    if (this.reducedMotion() || metersBetween(here, to) > GLIDE.snapM) {
      this.tracks.set(id, { from: to, to, startMs: nowMs, durMs: 0 });
      return;
    }
    // The previous glide's start is when the previous update arrived.
    const gap = t.durMs === 0 && t.from === t.to ? GLIDE.firstMs : nowMs - t.startMs;
    const durMs = Math.min(GLIDE.maxMs, Math.max(GLIDE.minMs, gap));
    this.tracks.set(id, { from: here, to, startMs: nowMs, durMs });
  }

  /** Where to draw the vehicle now, or null if it is unknown. */
  position(id: string, nowMs: number): LonLat | null {
    const t = this.tracks.get(id);
    if (!t) return null;
    if (t.durMs === 0 || nowMs >= t.startMs + t.durMs) return t.to;
    const k = Math.max(0, (nowMs - t.startMs) / t.durMs);
    return [t.from[0] + (t.to[0] - t.from[0]) * k, t.from[1] + (t.to[1] - t.from[1]) * k];
  }

  /** Whether any vehicle is still moving, so the map needs another frame. */
  moving(nowMs: number): boolean {
    for (const t of this.tracks.values())
      if (t.durMs > 0 && nowMs < t.startMs + t.durMs) return true;
    return false;
  }

  /** Forgets vehicles that are no longer drawn. */
  keepOnly(ids: Set<string>): void {
    for (const id of this.tracks.keys()) if (!ids.has(id)) this.tracks.delete(id);
  }
}
