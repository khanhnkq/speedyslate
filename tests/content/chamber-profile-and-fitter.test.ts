import { describe, expect, it } from 'vitest';
import { BubbleChamberExtractor } from '../../src/worker/bubble-chamber';
import { TextAutoFitter } from '../../src/content/overlay/text-auto-fitter';

const measure = (s: string, px: number) => s.length * px * 0.56;
function drawPolygon(kind: 'hex' | 'diamond'): Uint8ClampedArray {
  const w = 360, h = 200, data = new Uint8ClampedArray(w * h * 4);
  const points = kind === 'hex' ? [[180,20],[300,60],[300,140],[180,180],[60,140],[60,60]] : [[180,20],[330,100],[180,180],[30,100]];
  const inside = (x: number, y: number) => {
    let c = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i], [xj, yj] = points[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inP = inside(x, y), rim = !inP && inside(x - 2, y) || !inP && inside(x + 2, y) || !inP && inside(x, y - 2) || !inP && inside(x, y + 2);
    const ink = inP && x > 115 && x < 245 && y > 75 && y < 125 && ((x + y) % 11 < 2);
    const v = rim || ink ? 15 : inP ? 250 : 255;
    data.set([v, v, v, 255], (y * w + x) * 4);
  }
  return data;
}
function extract(kind: 'hex' | 'diamond') {
  const text = kind === 'hex' ? { x: 140, y: 86, width: 80, height: 28 } : { x: 145, y: 86, width: 70, height: 28 };
  return BubbleChamberExtractor.extractChamber({ data: drawPolygon(kind), width: 360, height: 200 }, 0, 0, text);
}

describe('real chamber shape fitting', () => {
  it('trims hexagon vertices and fits each wrapped line to its conservative profile', () => {
    const chamber = extract('hex');
    expect(chamber).not.toBeNull();
    expect(chamber!.safeTextBox!.y).toBeGreaterThan(chamber!.chamberBox.y + 12);
    expect(chamber!.safeTextBox!.y + chamber!.safeTextBox!.height).toBeLessThan(chamber!.chamberBox.y + chamber!.chamberBox.height - 12);
    expect(chamber!.widthProfile).toHaveLength(12);
    expect(chamber!.widthProfile![0]).toBeLessThan(chamber!.widthProfile![5]);
    expect(chamber!.widthProfile![11]).toBeLessThan(chamber!.widthProfile![5]);
    const fit = TextAutoFitter.fitScaledDialogue(chamber!.safeTextBox!.width, chamber!.safeTextBox!.height,
      'Each of the team members maintains their own individuality.', { widthProfile: chamber!.widthProfile, measureWidth: measure });
    expect(fit.lines.length).toBeGreaterThan(1);
    fit.lines.forEach((line, i) => {
      const frac = (i + 0.5) / fit.lines.length;
      const bin = Math.min(11, Math.floor(frac * 12));
      expect(measure(line, fit.fontSize)).toBeLessThanOrEqual(chamber!.safeTextBox!.width * chamber!.widthProfile![bin] - 8);
    });
  });

  it('uses the measured diamond silhouette for safe wraps', () => {
    const chamber = extract('diamond');
    expect(chamber).not.toBeNull();
    expect(chamber!.widthProfile).toHaveLength(12);
    const fit = TextAutoFitter.fitDialogue(chamber!.safeTextBox!.width, chamber!.safeTextBox!.height,
      'A diamond has narrow walls near its top and bottom.', { widthProfile: chamber!.widthProfile, measureWidth: measure });
    fit.lines.forEach((line, i) => expect(measure(line, fit.fontSize)).toBeLessThanOrEqual(
      (chamber!.safeTextBox!.width - 4) * chamber!.widthProfile![Math.min(11, Math.floor(((i + 0.5) / fit.lines.length) * 12))]));
  });

  it('tightens elliptical fallback chords at top and bottom', () => {
    const fit = TextAutoFitter.fitDialogue(160, 160, 'I extraordinary conversation continues onward while thoughtful readers consider everything carefully because every member of the group brings a unique perspective and contributes meaningfully to shared work today I',
      { elliptical: true, measureWidth: measure });
    expect(fit.lines.length).toBeGreaterThanOrEqual(3);
    const top = measure(fit.lines[0], fit.fontSize);
    const middle = measure(fit.lines[Math.floor(fit.lines.length / 2)], fit.fontSize);
    const bottom = measure(fit.lines[fit.lines.length - 1], fit.fontSize);
    expect(top).toBeLessThan(middle * 0.55);
    expect(bottom).toBeLessThan(middle * 0.55);
  });
});
