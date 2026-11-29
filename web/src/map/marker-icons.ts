// Map marker images in the prototype's style (live-t-map.html), drawn once on
// a canvas at 2x and added to the map: the purple place pin, the A and B trip
// pins, the white label pill behind station names (stretchable, so it fits
// any name), the dark pill behind "Your train", and the dashed ring around
// the rider's vehicle.

import type { Map as MapLibreMap, StyleImageMetadata } from 'maplibre-gl';
import { interfaceColors, markerColors, transitColors } from '../theme';

const RATIO = 2;

export const MARKER_IMAGES = {
  place: 'marker-place',
  /** The selected place: the same pin, larger, with a dark edge. */
  placeSelected: 'marker-place-selected',
  start: 'marker-a',
  destination: 'marker-b',
  pill: 'label-pill',
  pillStrong: 'label-pill-strong',
  pillDark: 'label-pill-dark',
  /** Behind bus route numbers: bus yellow, and Silver Line gray. */
  pillBus: 'label-pill-bus',
  pillSilver: 'label-pill-silver',
  mineRing: 'mine-ring',
  /** A Bluebikes dock: a white bicycle on the Bluebikes blue. */
  bikeDock: 'bike-dock',
  /** A station with an active service alert: a small amber warning triangle. */
  alert: 'alert-badge',
} as const;

/**
 * Head radius of a place pin, and of the selected one: larger and edged in
 * dark like the selection ring, so it needs no ring of its own.
 */
export const PLACE_PIN_R = 10;
export const PLACE_PIN_SELECTED_R = 14;

/** Amber for alerts only: the one non-transit accent on the map. */
export const ALERT_COLOR = '#D97706';

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w * RATIO;
  c.height = h * RATIO;
  const ctx = c.getContext('2d');
  if (ctx) ctx.scale(RATIO, RATIO);
  return { c, ctx };
}

/** The prototype's teardrop, tip at (0, 0), head radius r. */
function teardrop(ctx: CanvasRenderingContext2D, r: number) {
  const k = r / 11;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-3 * k, -6 * k, -11 * k, -11 * k, -11 * k, -19 * k);
  ctx.arc(0, -19 * k, 11 * k, Math.PI, 0);
  ctx.bezierCurveTo(11 * k, -11 * k, 3 * k, -6 * k, 0, 0);
  ctx.closePath();
}

/** outlined: a dark edge outside the white one, for the selected place. */
function pin(color: string, r: number, letter: string | null, outlined = false) {
  const pad = outlined ? 3 : 0;
  const w = Math.ceil(r * 2 + 6 + pad * 2);
  const h = Math.ceil((r / 11) * 30 + 4 + pad * 2);
  const { c, ctx } = canvas(w, h);
  if (!ctx) return null;
  ctx.translate(w / 2, h - 2 - pad);
  teardrop(ctx, r);
  ctx.lineJoin = 'round';
  if (outlined) {
    ctx.lineWidth = 7;
    ctx.strokeStyle = interfaceColors.foreground;
    ctx.stroke();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  } else {
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = letter ? 2.5 : 2;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
  }
  const cy = -19 * (r / 11);
  if (letter) {
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(r)}px 'Geist Variable', system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, 0, cy + 1);
  } else {
    ctx.beginPath();
    ctx.arc(0, cy, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
  }
  return ctx.getImageData(0, 0, c.width, c.height);
}

/** A rounded rectangle that MapLibre stretches to fit the text (icon-text-fit). */
function pill(fill: string, stroke: string | null) {
  const s = 20;
  const { c, ctx } = canvas(s, s);
  if (!ctx) return null;
  ctx.beginPath();
  ctx.roundRect(1, 1, s - 2, s - 2, 5);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
  const meta: Partial<StyleImageMetadata> = {
    pixelRatio: RATIO,
    stretchX: [[7 * RATIO, 13 * RATIO]],
    stretchY: [[7 * RATIO, 13 * RATIO]],
    content: [6 * RATIO, 5 * RATIO, 14 * RATIO, 15 * RATIO],
  };
  return { img: ctx.getImageData(0, 0, c.width, c.height), meta };
}

function ring() {
  const s = 50;
  const { c, ctx } = canvas(s, s);
  if (!ctx) return null;
  ctx.beginPath();
  ctx.arc(s / 2, s / 2, 22, 0, Math.PI * 2);
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = interfaceColors.foreground;
  ctx.stroke();
  return ctx.getImageData(0, 0, c.width, c.height);
}

function bikeDock() {
  const s = 22;
  const { c, ctx } = canvas(s, s);
  if (!ctx) return null;
  ctx.beginPath();
  ctx.arc(s / 2, s / 2, s / 2 - 1, 0, Math.PI * 2);
  ctx.fillStyle = markerColors.bluebikes;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();
  // A bicycle: two wheels, a frame, a seat post, and handlebars.
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const x of [6.5, 15.5]) {
    ctx.beginPath();
    ctx.arc(x, 13.5, 3, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(6.5, 13.5);
  ctx.lineTo(9.5, 8.5);
  ctx.lineTo(13.5, 8.5);
  ctx.lineTo(15.5, 13.5);
  ctx.moveTo(9.5, 8.5);
  ctx.lineTo(11, 13.5);
  ctx.lineTo(13.5, 8.5);
  ctx.moveTo(8.5, 7);
  ctx.lineTo(10.5, 7);
  ctx.moveTo(13.5, 8.5);
  ctx.lineTo(14, 6.5);
  ctx.stroke();
  return ctx.getImageData(0, 0, c.width, c.height);
}

function alertBadge() {
  const s = 14;
  const { c, ctx } = canvas(s, s);
  if (!ctx) return null;
  ctx.beginPath();
  ctx.moveTo(s / 2, 1);
  ctx.lineTo(s - 1, s - 1.5);
  ctx.lineTo(1, s - 1.5);
  ctx.closePath();
  ctx.fillStyle = ALERT_COLOR;
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = '#FFFFFF';
  ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(s / 2 - 0.75, 4.5, 1.5, 4.5);
  ctx.fillRect(s / 2 - 0.75, 10, 1.5, 1.5);
  return ctx.getImageData(0, 0, c.width, c.height);
}

export function addMarkerImages(map: MapLibreMap): void {
  const add = (id: string, img: ImageData | null, meta: Partial<StyleImageMetadata> = {}) => {
    if (img && !map.hasImage(id)) map.addImage(id, img, { pixelRatio: RATIO, ...meta });
  };
  add(MARKER_IMAGES.place, pin(markerColors.place, PLACE_PIN_R, null));
  add(MARKER_IMAGES.placeSelected, pin(markerColors.place, PLACE_PIN_SELECTED_R, null, true));
  add(MARKER_IMAGES.start, pin(markerColors.start, 15, 'A'));
  add(MARKER_IMAGES.destination, pin(markerColors.destination, 15, 'B'));
  for (const [id, p] of [
    [MARKER_IMAGES.pill, pill('rgba(255,255,255,0.88)', null)],
    [MARKER_IMAGES.pillStrong, pill('#FFFFFF', interfaceColors.foreground)],
    [MARKER_IMAGES.pillDark, pill(interfaceColors.foreground, null)],
    [MARKER_IMAGES.pillBus, pill(transitColors.bus, 'rgba(23,23,23,0.35)')],
    [MARKER_IMAGES.pillSilver, pill(transitColors.silver, '#FFFFFF')],
  ] as const) {
    if (p) add(id, p.img, p.meta);
  }
  add(MARKER_IMAGES.mineRing, ring());
  add(MARKER_IMAGES.bikeDock, bikeDock());
  add(MARKER_IMAGES.alert, alertBadge());
}
