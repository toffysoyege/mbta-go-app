import { describe, expect, it } from 'vitest';
import {
  classify,
  OSM_FILTERS,
  osmiumExportArgs,
  osmiumFilterArgs,
  parseFeatureLine,
} from './osm-places.js';

describe('classify', () => {
  it('maps OpenStreetMap tags to place categories', () => {
    expect(classify({ name: 'Jamaica Plain', place: 'neighbourhood' })).toBe('neighborhood');
    expect(classify({ name: 'Back Bay', place: 'suburb' })).toBe('neighborhood');
    expect(classify({ name: 'Somerville', place: 'city' })).toBe('town');
    expect(classify({ name: 'Museum of Fine Arts', tourism: 'museum' })).toBe('museum');
    expect(classify({ name: 'New England Aquarium', tourism: 'aquarium' })).toBe('attraction');
    expect(classify({ name: 'Harvard University', amenity: 'university' })).toBe('university');
    expect(classify({ name: 'Mass General', amenity: 'hospital' })).toBe('hospital');
    expect(classify({ name: 'Boston Public Library', amenity: 'library' })).toBe('library');
    expect(classify({ name: 'Fenway Park', leisure: 'stadium' })).toBe('venue');
    expect(classify({ name: 'Boston Common', leisure: 'park' })).toBe('park');
    expect(classify({ name: 'Logan', aeroway: 'aerodrome', iata: 'BOS' })).toBe('airport');
  });

  it('drops unnamed features, private airstrips, and anything else', () => {
    expect(classify({ leisure: 'park' })).toBeNull();
    expect(classify({ name: '  ', leisure: 'park' })).toBeNull();
    expect(classify({ name: 'Helipad', aeroway: 'aerodrome' })).toBeNull();
    expect(classify({ name: 'Main Street', highway: 'residential' })).toBeNull();
  });

  it('only accepts tags the osmium filter lets through', () => {
    const filtered = OSM_FILTERS.join(' ');
    for (const tag of ['place=', 'tourism=', 'leisure=', 'amenity=', 'aeroway=']) {
      expect(filtered).toContain(tag);
    }
  });
});

describe('osmium arguments', () => {
  it('filters by tag, then exports points and polygons with their OSM ids', () => {
    expect(osmiumFilterArgs('in.pbf', 'out.pbf').slice(0, 2)).toEqual(['tags-filter', 'in.pbf']);
    const exp = osmiumExportArgs('f.pbf', 'p.geojsonseq');
    expect(exp).toContain('--geometry-types=point,polygon');
    expect(exp).toContain('--attributes=type,id');
    expect(exp).toContain('--output-format=geojsonseq');
  });
});

describe('parseFeatureLine', () => {
  const line = (props: Record<string, unknown>, rs = true) =>
    `${rs ? '\u001e' : ''}${JSON.stringify({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [-71.0656, 42.355] },
      properties: props,
    })}`;

  it('reads a GeoJSON Text Sequence record from osmium export', () => {
    expect(
      parseFeatureLine(
        line({ '@type': 'node', '@id': 42, name: ' Boston Common ', leisure: 'park' }),
      ),
    ).toEqual({
      ref: 'node/42',
      name: 'Boston Common',
      category: 'park',
      geometry: { type: 'Point', coordinates: [-71.0656, 42.355] },
    });
    expect(
      parseFeatureLine(line({ '@type': 'way', '@id': 7, name: 'X', tourism: 'museum' }, false))
        ?.ref,
    ).toBe('way/7');
  });

  it('skips blank lines, non-places, and records without an id', () => {
    expect(parseFeatureLine('')).toBeNull();
    expect(
      parseFeatureLine(line({ '@type': 'way', '@id': 1, name: 'Road', highway: 'primary' })),
    ).toBeNull();
    expect(parseFeatureLine(line({ name: 'Boston Common', leisure: 'park' }))).toBeNull();
  });
});
