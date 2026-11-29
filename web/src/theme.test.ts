import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FONT_STACKS } from './map/fonts-manifest';
import { basemapStyle, styleUrls } from './map/style';
import { interfaceColors, mapColors, markerColors, radius, transitColors } from './theme';

const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8');
const cssVar = (name: string) =>
  new RegExp(`--${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim().toUpperCase();

describe('Minimal Neutral theme (SPEC section 9)', () => {
  it('uses the spec colors exactly', () => {
    expect(interfaceColors).toEqual({
      background: '#FAFAFA',
      card: '#FFFFFF',
      foreground: '#171717',
      muted: '#F5F5F5',
      'muted-foreground': '#737373',
      border: '#E5E5E5',
    });
    expect(transitColors).toEqual({
      red: '#DA291C',
      orange: '#ED8B00',
      blue: '#003DA5',
      green: '#00843D',
      bus: '#FFC72C',
      silver: '#7C878E',
    });
    expect(markerColors).toEqual({
      bluebikes: '#0EA5E9',
      car: '#374151',
      place: '#7C3AED',
      start: '#16A34A',
      destination: '#DC2626',
      walk: '#171717',
    });
    expect(radius).toBe('8px');
  });

  it('defines the same values as CSS variables in index.css', () => {
    for (const [name, value] of Object.entries(interfaceColors))
      expect(cssVar(name), name).toBe(value);
    for (const [name, value] of Object.entries(transitColors)) {
      expect(cssVar(`transit-${name}`), name).toBe(value);
    }
    for (const [name, value] of Object.entries(markerColors)) {
      expect(cssVar(`marker-${name}`), name).toBe(value);
    }
    for (const [name, value] of Object.entries(mapColors)) {
      expect(cssVar(`map-${name}`), name).toBe(value);
    }
    expect(cssVar('radius')).toBe('8PX');
  });

  it('is light only, flat, and uses Geist', () => {
    expect(css).toMatch(/color-scheme:\s*light only/);
    expect(css).not.toMatch(/prefers-color-scheme|\.dark\b|@custom-variant dark/);
    expect(css).toMatch(/--shadow:\s*none/);
    expect(css).toMatch(/--font-sans:\s*'Geist Variable'/);
    expect(css).toMatch(/@import '@fontsource-variable\/geist'/);
  });

  it('never uses dark: classes in components', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.tsx')) files.push(p);
      }
    };
    walk(new URL('.', import.meta.url).pathname);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\bdark:/);
  });
});

describe('basemapStyle', () => {
  it('only points at our own origin: our glyphs and tiles, no sprites', () => {
    const style = basemapStyle('http://127.0.0.1:5173');
    expect(style.glyphs).toBe('http://127.0.0.1:5173/fonts/{fontstack}/{range}.pbf');
    expect(style.sprite).toBeUndefined();
    expect(styleUrls(style)).toEqual([
      'http://127.0.0.1:5173/fonts/{fontstack}/{range}.pbf',
      'pmtiles://http://127.0.0.1:5173/tiles/boston.pmtiles',
    ]);
  });

  it('labels places and roads in English with the self-hosted fonts, and no icons', () => {
    const style = basemapStyle('http://x');
    const symbols = style.layers.filter((l) => l.type === 'symbol');
    const ids = symbols.map((l) => l.id);
    expect(ids).toEqual(expect.arrayContaining(['places_subplace', 'places_locality']));
    expect(ids.some((id) => id.startsWith('roads_labels'))).toBe(true);
    for (const l of symbols) {
      expect(l.layout && 'icon-image' in l.layout, l.id).toBe(false);
      // text-font can be a list or an expression; check every font it names.
      const named = JSON.stringify(l.layout?.['text-font'] ?? []).match(/Noto Sans [A-Za-z]+/g);
      for (const f of named ?? []) expect(FONT_STACKS as readonly string[], l.id).toContain(f);
    }
  });

  it("draws the prototype's land, water, and parks, and credits OpenStreetMap", () => {
    const style = basemapStyle('http://x');
    const ids = style.layers.map((l) => l.id);
    expect(ids).toEqual(expect.arrayContaining(['background', 'earth', 'water']));
    expect(ids.some((id) => id.startsWith('roads_'))).toBe(true);
    const src = style.sources['protomaps'];
    expect(src && 'attribution' in src ? src.attribution : '').toMatch(/OpenStreetMap/);
    const paint = (id: string) => style.layers.find((l) => l.id === id)?.paint;
    expect(paint('background')).toMatchObject({ 'background-color': mapColors.land });
    expect(paint('water')).toMatchObject({ 'fill-color': mapColors.water });
  });
});
