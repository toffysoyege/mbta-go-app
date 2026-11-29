import { describe, expect, it } from 'vitest';
import { carSize, iconRotation, vehicleIconName } from './vehicle-icons';

describe('vehicle icons (prototype cars)', () => {
  it('names one icon per color, kind, and rider', () => {
    expect(vehicleIconName('#DA291C', 'train', false)).toBe('veh|#DA291C|train|other');
    expect(vehicleIconName('#FFC72C', 'bus', true)).toBe('veh|#FFC72C|bus|mine');
  });

  it("turns the east-facing car to the feed's bearing, north being 0", () => {
    expect(iconRotation(90)).toBe(0); // heading east: as drawn
    expect(iconRotation(0)).toBe(270); // north
    expect(iconRotation(180)).toBe(90); // south
    expect(iconRotation(270)).toBe(180); // west
    expect(iconRotation(null)).toBe(0); // unknown heading: drawn as is
  });

  it("uses the prototype's car sizes, a bus shorter than a train, the rider's larger", () => {
    expect(carSize('train', false)).toEqual({ w: 30, h: 13 });
    expect(carSize('bus', false)).toEqual({ w: 22, h: 13 });
    expect(carSize('train', true).w).toBeGreaterThan(30);
  });
});
