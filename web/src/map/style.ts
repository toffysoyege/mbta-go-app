// MapLibre style for the self-hosted basemap (PLAN 2.1, 2.2). Every URL in the
// style points at our own origin: the web app never calls a third party.
//
// Colors follow the prototype (live-t-map.html): light gray land, pale blue
// water, soft green parks, white roads with a light casing, and quiet gray
// labels, so the T line colors stay the only strong color (SPEC section 9).
// Labels use the self-hosted Protomaps fonts (PLAN 6.8); label layers that
// need sprite icons (points of interest, one-way arrows) are left out.

import { layers, namedFlavor, type Flavor } from '@protomaps/basemaps';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { mapColors, PARK_STREET } from '../theme';
import { glyphsUrl } from './fonts-manifest';

export const BASEMAP_SOURCE = 'protomaps';
export const BASEMAP_PATH = '/tiles/boston.pmtiles';

/** Greater Boston, the same box the tiles and the OTP graph cover. */
export const MAP_BOUNDS: [[number, number], [number, number]] = [
  [-71.33, 42.08],
  [-70.81, 42.62],
];

/** The prototype's palette on top of the Protomaps "light" flavor. */
export function prototypeFlavor(): Flavor {
  const road = mapColors.road;
  const casing = mapColors['road-casing'];
  return {
    ...namedFlavor('light'),
    background: mapColors.land,
    earth: mapColors.land,
    water: mapColors.water,
    park_a: mapColors.park,
    park_b: mapColors.park,
    wood_a: mapColors.park,
    wood_b: mapColors.park,
    scrub_a: mapColors.park,
    scrub_b: mapColors.park,
    zoo: mapColors.park,
    glacier: mapColors.land,
    sand: '#EEEDE6',
    beach: '#EEEDE6',
    hospital: '#EEEFF2',
    industrial: '#EDEEF1',
    school: '#EEEFF2',
    military: '#EDEEF1',
    pedestrian: '#EFF0F3',
    aerodrome: '#ECEDF0',
    runway: '#E4E6EA',
    pier: mapColors.land,
    buildings: '#E7E9ED',
    railway: '#D9DCE1',
    boundaries: '#C9CDD3',
    other: road,
    minor_service: road,
    minor_a: road,
    minor_b: road,
    link: road,
    major: road,
    highway: road,
    minor_service_casing: casing,
    minor_casing: casing,
    link_casing: casing,
    major_casing_early: casing,
    major_casing_late: casing,
    highway_casing_early: casing,
    highway_casing_late: casing,
    bridges_other: road,
    bridges_minor: road,
    bridges_link: road,
    bridges_major: road,
    bridges_highway: road,
    bridges_other_casing: casing,
    bridges_minor_casing: casing,
    bridges_link_casing: casing,
    bridges_major_casing: casing,
    bridges_highway_casing: casing,
    tunnel_other: '#F7F8F9',
    tunnel_minor: '#F7F8F9',
    tunnel_link: '#F7F8F9',
    tunnel_major: '#F7F8F9',
    tunnel_highway: '#F7F8F9',
    roads_label_minor: mapColors.label,
    roads_label_minor_halo: road,
    roads_label_major: mapColors.label,
    roads_label_major_halo: road,
    ocean_label: mapColors['water-ink'],
    subplace_label: mapColors.label,
    subplace_label_halo: road,
    city_label: '#6B7280',
    city_label_halo: road,
    state_label: mapColors.label,
    state_label_halo: road,
    country_label: mapColors.label,
    address_label: mapColors.label,
    address_label_halo: road,
  };
}

/** Label layers that are only icons from a sprite sheet we do not ship. */
const ICON_LAYERS = new Set(['pois', 'roads_oneway', 'roads_shields', 'address_label']);

/** Keeps a label layer's text and drops its sprite icon (town dots at low zoom). */
function withoutIcons(l: LayerSpecification): LayerSpecification {
  if (l.type !== 'symbol' || !l.layout || !('icon-image' in l.layout)) return l;
  const layout = Object.fromEntries(
    Object.entries(l.layout).filter(([k]) => !k.startsWith('icon-')),
  ) as typeof l.layout;
  return { ...l, layout };
}

export function basemapStyle(origin: string): StyleSpecification {
  return {
    version: 8,
    glyphs: glyphsUrl(origin),
    sources: {
      [BASEMAP_SOURCE]: {
        type: 'vector',
        url: `pmtiles://${origin}${BASEMAP_PATH}`,
        attribution:
          '<a href="https://openstreetmap.org/copyright">© OpenStreetMap contributors</a>, ' +
          '<a href="https://protomaps.com">Protomaps</a>',
      },
    },
    layers: layers(BASEMAP_SOURCE, prototypeFlavor(), { lang: 'en' })
      .filter((l) => !ICON_LAYERS.has(l.id))
      .map(withoutIcons),
    center: PARK_STREET,
    zoom: 13,
  };
}

/** Every URL a style would make the browser fetch, for the same-origin test. */
export function styleUrls(style: StyleSpecification): string[] {
  const urls: string[] = [];
  if (style.glyphs) urls.push(style.glyphs);
  if (typeof style.sprite === 'string') urls.push(style.sprite);
  else if (Array.isArray(style.sprite)) urls.push(...style.sprite.map((s) => s.url));
  for (const src of Object.values(style.sources)) {
    if ('url' in src && typeof src.url === 'string') urls.push(src.url);
    if ('tiles' in src && Array.isArray(src.tiles)) urls.push(...src.tiles);
    if ('data' in src && typeof src.data === 'string') urls.push(src.data);
  }
  return urls;
}
