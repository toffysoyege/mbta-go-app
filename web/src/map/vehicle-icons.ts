// Vehicle markers in the prototype's style (live-t-map.html): a train is a
// rounded car in its line color with a white edge, a window, and a headlight
// at the front; a bus is a shorter car. Icons are drawn facing east and the
// layer turns them by the feed's bearing (north is 0), so the headlight leads.
// The rider's own vehicle is larger. Icons are drawn on demand, one per color,
// kind, and size, at 2x.

import type { Map as MapLibreMap } from 'maplibre-gl';

const PREFIX = 'veh|';
const RATIO = 2;

export type VehicleKind = 'train' | 'bus';

export function vehicleIconName(color: string, kind: VehicleKind, mine: boolean): string {
  return `${PREFIX}${color}|${kind}|${mine ? 'mine' : 'other'}`;
}

function parseName(name: string): { color: string; kind: VehicleKind; mine: boolean } | null {
  if (!name.startsWith(PREFIX)) return null;
  const [color, kind, who] = name.slice(PREFIX.length).split('|');
  if (!color || (kind !== 'train' && kind !== 'bus')) return null;
  return { color, kind, mine: who === 'mine' };
}

/** The icon is drawn facing east; MapLibre turns it clockwise from there. */
export function iconRotation(bearing: number | null): number {
  return bearing === null ? 0 : (((bearing - 90) % 360) + 360) % 360;
}

/** Car size in CSS pixels, before the white edge: the prototype's 30x13 and 22x13. */
export function carSize(kind: VehicleKind, mine: boolean): { w: number; h: number } {
  const s = mine ? 1.25 : 1;
  return kind === 'train' ? { w: 30 * s, h: 13 * s } : { w: 22 * s, h: 13 * s };
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

export function drawVehicleIcon(name: string): ImageData | null {
  const p = parseName(name);
  if (!p) return null;
  const { w, h } = carSize(p.kind, p.mine);
  const edge = 2;
  const cw = Math.ceil(w + edge * 2);
  const ch = Math.ceil(h + edge * 2);
  const canvas = document.createElement('canvas');
  canvas.width = cw * RATIO;
  canvas.height = ch * RATIO;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(RATIO, RATIO);
  // Work in the prototype's coordinates: the car centered on (0, 0), facing +x.
  ctx.translate(cw / 2, ch / 2);
  const k = w / (p.kind === 'train' ? 30 : 22);
  ctx.scale(k, k);

  if (p.kind === 'train') {
    roundRect(ctx, -15, -6.5, 30, 13, 4);
    ctx.fillStyle = p.color;
    ctx.fill();
    ctx.lineWidth = edge / k;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    roundRect(ctx, -10, -3, 15, 6, 1.5);
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-2.5, -3);
    ctx.lineTo(-2.5, 3);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = p.color;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(11, 0, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = '#FFE39A';
    ctx.fill();
  } else {
    roundRect(ctx, -11, -6.5, 22, 13, 3);
    ctx.fillStyle = p.color;
    ctx.fill();
    ctx.lineWidth = edge / k;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    roundRect(ctx, -7, -3, 11, 5, 1);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(8, 0, 1.6, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
  }
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** Draws vehicle icons the first time the map asks for them. */
export function attachVehicleIcons(map: MapLibreMap): void {
  map.on('styleimagemissing', (e: { id: string }) => {
    if (map.hasImage(e.id)) return;
    const img = drawVehicleIcon(e.id);
    if (img) map.addImage(e.id, img, { pixelRatio: RATIO });
  });
}
