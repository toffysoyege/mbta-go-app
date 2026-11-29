import { describe, expect, it } from 'vitest';
import { lineBadgeStyle, normalizeColor, textOn } from './line-badge';

describe('line badges', () => {
  it('puts white text on the subway colors and dark text on bus yellow', () => {
    for (const c of ['#DA291C', '#ED8B00', '#003DA5', '#00843D', '#7C878E']) {
      expect(textOn(c), c).toBe('#FFFFFF');
    }
    expect(textOn('#FFC72C')).toBe('#171717');
    expect(textOn('#0EA5E9')).toBe('#FFFFFF');
  });

  it('accepts GTFS colors with or without #, and never guesses a missing one', () => {
    expect(normalizeColor('da291c')).toBe('#DA291C');
    expect(normalizeColor('#FFC72C')).toBe('#FFC72C');
    expect(normalizeColor(null)).toBeNull();
    expect(normalizeColor('red')).toBeNull();
    expect(lineBadgeStyle(undefined)).toBeNull();
    expect(lineBadgeStyle('FFC72C')).toEqual({ background: '#FFC72C', color: '#171717' });
  });
});
