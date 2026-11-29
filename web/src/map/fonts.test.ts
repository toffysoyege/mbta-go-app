// PLAN 6.8: the self-hosted label fonts are exactly the pinned files.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import checksums from './fonts-checksums.json';
import { FONT_FILES, FONT_STACKS, FONTS_COMMIT, FONTS_DIR, GLYPH_RANGES } from './fonts-manifest';

describe('self-hosted label fonts (PLAN 6.8)', () => {
  it('pins one commit of protomaps/basemaps-assets', () => {
    expect(FONTS_COMMIT).toMatch(/^[0-9a-f]{40}$/);
  });

  it('records a checksum for every font range and the license', () => {
    expect(Object.keys(checksums).sort()).toEqual([...FONT_FILES].sort());
    expect(FONT_FILES).toContain('OFL.txt');
    expect(FONT_FILES).toHaveLength(FONT_STACKS.length * GLYPH_RANGES.length + 1);
  });

  it('serves files that match their checksums', () => {
    for (const file of FONT_FILES) {
      const body = readFileSync(join(FONTS_DIR, file));
      const sum = createHash('sha256').update(body).digest('hex');
      expect(sum, file).toBe((checksums as Record<string, string>)[file]);
    }
  });

  it('ships the SIL Open Font License with the fonts', () => {
    expect(readFileSync(join(FONTS_DIR, 'OFL.txt'), 'utf8')).toMatch(/SIL Open Font License/);
  });
});
