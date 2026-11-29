// PLAN 6.8: the basemap label fonts, self-hosted from protomaps/basemaps-assets
// at a pinned commit (SIL Open Font License, fonts/OFL.txt there). Only the
// glyph ranges Boston's labels need: Basic Latin, Latin-1, Latin Extended A
// and B, and General Punctuation (curly quotes, dashes). scripts/fetch-fonts.ts
// downloads them into web/public/fonts and checks them against
// fonts-checksums.json.

export const FONTS_COMMIT = '028c18f713baecad011301ff7a69acc39bcc2ae7';

export const FONT_STACKS = ['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'] as const;
export const GLYPH_RANGES = ['0-255', '256-511', '512-767', '8192-8447'] as const;

/** Paths under web/public/fonts, as the style asks for them, plus the license. */
export const FONT_FILES: string[] = [
  ...FONT_STACKS.flatMap((stack) => GLYPH_RANGES.map((r) => `${stack}/${r}.pbf`)),
  'OFL.txt',
];

/** The style's glyphs URL on our own origin. */
export const glyphsUrl = (origin: string) => `${origin}/fonts/{fontstack}/{range}.pbf`;

// Repository paths, for the script and the checksum test (Node only).
export const FONTS_DIR = 'web/public/fonts';
export const FONT_CHECKSUMS_PATH = 'web/src/map/fonts-checksums.json';
