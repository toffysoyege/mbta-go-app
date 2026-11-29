// Theme tokens from docs/SPEC.md section 9 (tweakcn Minimal Neutral, light
// only). index.css defines the same values as CSS variables; a test keeps the
// two in step.

export const interfaceColors = {
  background: '#FAFAFA',
  card: '#FFFFFF',
  foreground: '#171717',
  muted: '#F5F5F5',
  'muted-foreground': '#737373',
  border: '#E5E5E5',
} as const;

export const transitColors = {
  red: '#DA291C',
  orange: '#ED8B00',
  blue: '#003DA5',
  green: '#00843D',
  bus: '#FFC72C',
  silver: '#7C878E',
} as const;

export const markerColors = {
  bluebikes: '#0EA5E9',
  car: '#374151',
  place: '#7C3AED',
  start: '#16A34A',
  destination: '#DC2626',
  walk: '#171717',
} as const;

/** Map surface colors from the prototype (live-t-map.html), also in index.css. */
export const mapColors = {
  land: '#F3F4F6',
  water: '#CFE3F5',
  'water-ink': '#6F94B8',
  park: '#DCEBD5',
  road: '#FFFFFF',
  'road-casing': '#E2E5EA',
  label: '#9CA3AF',
} as const;

/** Radius 8 px, flat: borders, no shadows. */
export const radius = '8px';

/** Park Street, the default map center and distance origin (SPEC section 8). */
export const PARK_STREET: [number, number] = [-71.0624242, 42.3563946];
