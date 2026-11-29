// PLAN 6.8: self-host the basemap label fonts. Downloads the Protomaps glyph
// ranges the map needs from protomaps/basemaps-assets at a pinned commit into
// web/public/fonts/, and checks every file against FONT_CHECKSUMS. With
// --write-checksums it records the checksums instead (only when changing the
// pin). The fonts are under the SIL Open Font License (fonts/OFL.txt there).
//
//   npx tsx scripts/fetch-fonts.ts [--write-checksums]

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  FONT_CHECKSUMS_PATH,
  FONT_FILES,
  FONTS_COMMIT,
  FONTS_DIR,
} from '../web/src/map/fonts-manifest.js';

const write = process.argv.includes('--write-checksums');
const base = `https://raw.githubusercontent.com/protomaps/basemaps-assets/${FONTS_COMMIT}/fonts`;
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

const known: Record<string, string> = write
  ? {}
  : (JSON.parse(await readFile(FONT_CHECKSUMS_PATH, 'utf8')) as Record<string, string>);
const found: Record<string, string> = {};
let bad = 0;
for (const file of FONT_FILES) {
  const res = await fetch(`${base}/${file.split('/').map(encodeURIComponent).join('/')}`);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  const body = new Uint8Array(await res.arrayBuffer());
  const sum = sha256(body);
  found[file] = sum;
  if (!write && known[file] !== sum) {
    console.error(`checksum mismatch: ${file}`);
    bad++;
    continue;
  }
  const out = join(FONTS_DIR, file);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, body);
  console.log(`${file}  ${body.length} bytes`);
}
if (write) {
  await writeFile(FONT_CHECKSUMS_PATH, JSON.stringify(found, null, 2) + '\n');
  console.log(`wrote ${FONT_CHECKSUMS_PATH}`);
}
if (bad) process.exit(1);
