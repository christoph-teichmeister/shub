// A bot's one colour: picked by the user, else the one behind the figure of its avatar.
import { contrastRatio } from './tokens/contrast.ts';

export const BOT_COLORS = [
  ['Blue', '#2563eb'],
  ['Violet', '#7c3aed'],
  ['Pink', '#db2777'],
  ['Red', '#dc2626'],
  ['Orange', '#c2410c'],
  ['Green', '#15803d'],
  ['Teal', '#0f766e'],
] as const;

/** One brightness for every colour, so white on the profile's stage stays readable on a pale one too. */
export function evened(r: number, g: number, b: number): string {
  const k = Math.min(2, 100 / Math.max(1, 0.21 * r + 0.72 * g + 0.07 * b));
  const lit = (v: number) =>
    Math.min(255, Math.round(v * k))
      .toString(16)
      .padStart(2, '0');
  return `#${lit(r)}${lit(g)}${lit(b)}`;
}

export const evenedHex = (hex: string): string =>
  evened(...([1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]));

/** White or black, whichever reads better on `hex`: one of the two always passes WCAG AA. */
export const textOn = (hex: string): string =>
  contrastRatio('#fff', hex)! >= contrastRatio('#000', hex)! ? '#fff' : '#000';

/** The colour behind the figure: the pixel at the top of the picture. None where that is see-through. */
export function pictureColor(img: HTMLImageElement): string | undefined {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 16;
  const g = canvas.getContext('2d');
  if (!g) return;
  g.drawImage(img, 0, 0, 16, 16);
  const [r, green, b, a] = g.getImageData(8, 1, 1, 1).data;
  return a > 200 ? evened(r, green, b) : undefined;
}
