// Picks searchable places out of the OpenStreetMap extract (PLAN item 2.5).
// osmium filters the clipped extract by tag and exports GeoJSON; classify()
// decides each feature's category, or drops it.

export const PLACE_CATEGORIES = [
  'neighborhood',
  'town',
  'park',
  'museum',
  'attraction',
  'university',
  'hospital',
  'library',
  'venue',
  'airport',
] as const;
export type PlaceCategory = (typeof PLACE_CATEGORIES)[number];

export type Tags = Record<string, string | undefined>;

/** The osmium tags-filter expressions: every tag classify() can accept. */
export const OSM_FILTERS = [
  'n/place=suburb,neighbourhood,quarter,city,town,village',
  'nwr/tourism=museum,attraction,zoo,aquarium,theme_park',
  'nwr/leisure=park,stadium',
  'nwr/amenity=university,college,hospital,library,theatre,arts_centre',
  'nwr/aeroway=aerodrome',
];

export function classify(tags: Tags): PlaceCategory | null {
  if (!tags['name']?.trim()) return null;
  const place = tags['place'];
  if (place === 'suburb' || place === 'neighbourhood' || place === 'quarter') {
    return 'neighborhood';
  }
  if (place === 'city' || place === 'town' || place === 'village') return 'town';
  const tourism = tags['tourism'];
  if (tourism === 'museum') return 'museum';
  if (tourism && ['attraction', 'zoo', 'aquarium', 'theme_park'].includes(tourism)) {
    return 'attraction';
  }
  const amenity = tags['amenity'];
  if (amenity === 'university' || amenity === 'college') return 'university';
  if (amenity === 'hospital') return 'hospital';
  if (amenity === 'library') return 'library';
  if (amenity === 'theatre' || amenity === 'arts_centre') return 'venue';
  const leisure = tags['leisure'];
  if (leisure === 'stadium') return 'venue';
  if (leisure === 'park') return 'park';
  // Only public airports with an IATA code, not helipads or private strips.
  if (tags['aeroway'] === 'aerodrome' && tags['iata']) return 'airport';
  return null;
}

/** Smallest park area kept, in square meters; smaller ones are pocket parks and playgrounds. */
export const MIN_PARK_AREA_M2 = 10_000;

export function osmiumFilterArgs(input: string, output: string): string[] {
  return ['tags-filter', input, ...OSM_FILTERS, '--overwrite', '--output', output];
}

export function osmiumExportArgs(input: string, output: string): string[] {
  return [
    'export',
    input,
    '--geometry-types=point,polygon',
    '--attributes=type,id',
    '--output-format=geojsonseq',
    '--overwrite',
    '--output',
    output,
  ];
}

export interface OsmFeature {
  /** "node/123", "way/456", or "relation/789". */
  ref: string;
  name: string;
  category: PlaceCategory;
  /** GeoJSON geometry, a Point or (Multi)Polygon. */
  geometry: unknown;
}

/** Parses one GeoJSON Text Sequence line from osmium export, or null if it is not a place. */
export function parseFeatureLine(line: string): OsmFeature | null {
  // GeoJSON Text Sequences (RFC 8142) start each record with an RS character.
  const RS = String.fromCharCode(0x1e);
  const text = (line.startsWith(RS) ? line.slice(1) : line).trim();
  if (!text) return null;
  const f = JSON.parse(text) as {
    geometry?: unknown;
    properties?: Record<string, unknown>;
  };
  const props = f.properties ?? {};
  const tags: Tags = {};
  for (const [k, v] of Object.entries(props)) if (typeof v === 'string') tags[k] = v;
  const category = classify(tags);
  const type = props['@type'];
  const id = props['@id'];
  if (category === null || typeof type !== 'string' || id === undefined || !f.geometry) {
    return null;
  }
  return {
    ref: `${type}/${String(id)}`,
    name: (tags['name'] ?? '').trim(),
    category,
    geometry: f.geometry,
  };
}
