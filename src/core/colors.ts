import type { ColorName, InkColor } from './types';

/** RGB (0..255) -> HSV with h in degrees [0,360), s and v in [0,1]. */
export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max === 0 ? 0 : d / max, max / 255];
}

/** Maps a hue (degrees) to a colour name. Boundaries chosen for typical marker/pen colours. */
export function hueToColorName(h: number): ColorName {
  if (h >= 345 || h < 12) return 'red';
  if (h < 40) return 'orange';
  if (h < 72) return 'yellow';
  if (h < 170) return 'green';
  if (h < 197) return 'cyan';
  if (h < 258) return 'blue';
  if (h < 292) return 'purple';
  return 'pink';
}

/** Classifies an RGB triple as a named colour (assumes it is reasonably saturated). */
export function classifyRgb(r: number, g: number, b: number): ColorName {
  const [h] = rgbToHsv(r, g, b);
  return hueToColorName(h);
}

/** Like classifyRgb but with neutral classes for low-saturation / very dark / very light colours. */
export function classifyInk(r: number, g: number, b: number): InkColor {
  const [h, s, v] = rgbToHsv(r, g, b);
  if (v < 0.28) return 'black';
  if (s < 0.22) return v > 0.85 ? 'white' : v < 0.45 ? 'black' : 'gray';
  return hueToColorName(h);
}

/**
 * Does a detected colour satisfy a requested colour?
 * People say "blue" for cyan-ish too, and "pink" for light reds/magentas, so match loosely
 * but never across clearly different families.
 */
export function colorMatches(requested: ColorName, found: ColorName): boolean {
  if (requested === found) return true;
  switch (requested) {
    case 'blue':
      return found === 'cyan';
    case 'cyan':
      return found === 'blue';
    default:
      return false;
  }
}

/** Words people use for each colour, longest first within a family so phrases win over single words. */
export const COLOR_WORDS: Array<{ words: string[]; color: ColorName }> = [
  { words: ['red', 'crimson', 'scarlet'], color: 'red' },
  { words: ['orange'], color: 'orange' },
  { words: ['yellow', 'amber', 'gold', 'golden'], color: 'yellow' },
  { words: ['green', 'lime'], color: 'green' },
  { words: ['cyan', 'teal', 'turquoise', 'aqua'], color: 'cyan' },
  { words: ['blue', 'navy', 'azure'], color: 'blue' },
  { words: ['purple', 'violet', 'lavender'], color: 'purple' },
  { words: ['pink', 'magenta', 'rose'], color: 'pink' },
];

export function colorFromWord(word: string): ColorName | null {
  for (const c of COLOR_WORDS) if (c.words.includes(word)) return c.color;
  return null;
}
