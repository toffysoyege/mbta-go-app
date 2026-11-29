// PLAN 6.6: the "Leave at" picker. MBTA times are Boston times, so the
// picker's value (YYYY-MM-DDTHH:mm, as <input type="datetime-local"> gives it)
// is read as Boston local time whatever time zone the device is in, and sent
// to /api/plan as an ISO time with Boston's offset that day (EST or EDT).

export const BOSTON_TZ = 'America/New_York';

const parts = (d: Date) => {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: BOSTON_TZ,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return {
    y: Number(p['year']),
    mo: Number(p['month']),
    d: Number(p['day']),
    h: Number(p['hour']),
    mi: Number(p['minute']),
  };
};

/** Boston's offset from UTC at this instant, in minutes (-300 EST, -240 EDT). */
export function bostonOffsetMinutes(at: Date): number {
  const p = parts(at);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
  return Math.round((asUtc - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The picker value for an instant: its Boston date and time. */
export function bostonInputValue(at: Date): string {
  const p = parts(at);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/**
 * The ISO time, with Boston's offset, for a picker value read as Boston local
 * time; null when the value is empty or malformed.
 */
export function bostonInputToIso(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  // Guess with the offset at that wall time read as UTC, then correct once:
  // the guess can be an hour off only across a daylight-saving change.
  let offset = bostonOffsetMinutes(new Date(wall));
  offset = bostonOffsetMinutes(new Date(wall - offset * 60_000));
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
