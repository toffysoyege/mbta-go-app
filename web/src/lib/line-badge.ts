// Line badges (frontend polish): a route's name on its own GTFS route_color,
// with text that stays readable on it. Bus yellow (#FFC72C) and other light
// colors take dark text; the subway colors take white. A missing or malformed
// color falls back to a neutral outline badge, never a guessed line color.

import { interfaceColors } from '../theme';

const HEX = /^#?([0-9A-Fa-f]{6})$/;

/** "#DA291C" for "DA291C" or "#da291c"; null when the feed gives no usable color. */
export function normalizeColor(color: string | null | undefined): string | null {
  const m = HEX.exec(color ?? '');
  return m?.[1] ? `#${m[1].toUpperCase()}` : null;
}

/** WCAG relative luminance of a #RRGGBB color. */
function luminance(hex: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r = 0, g = 0, b = 0] = ch.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Dark text on light colors (bus yellow), white on the line colors, as the
 * MBTA's own signs do (white on orange and silver too, for recognition).
 */
export function textOn(hex: string): string {
  return luminance(hex) > 0.5 ? interfaceColors.foreground : '#FFFFFF';
}

/** Inline style for a filled line badge, or null for a neutral outline badge. */
export function lineBadgeStyle(
  color: string | null | undefined,
): { background: string; color: string } | null {
  const hex = normalizeColor(color);
  return hex ? { background: hex, color: textOn(hex) } : null;
}
