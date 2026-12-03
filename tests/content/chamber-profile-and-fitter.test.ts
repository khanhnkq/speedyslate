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
function polygonInteriorWidth(kind: 'hex' | 'diamond', y: number): number {
  const points = kind === 'hex' ? [[180,20],[300,60],[300,140],[180,180],[60,140],[60,60]] : [[180,20],[330,100],[180,180],[30,100]];
  const xs: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i], [x2, y2] = points[(i + 1) % points.length];
    if ((y1 <= y && y < y2) || (y2 <= y && y < y1)) xs.push(x1 + (y - y1) * (x2 - x1) / (y2 - y1));
  }
  return Math.max(...xs) - Math.min(...xs);
}
function expectPolygonFit(kind: 'hex' | 'diamond', safe: { x: number; y: number; width: number; height: number }, lines: string[], fontSize: number) {
  const padY = 2, lineH = fontSize * 1.24, innerH = Math.max(12, safe.height - padY * 2);
  const startY = safe.y + padY + (innerH - lines.length * lineH) / 2;
  lines.forEach((line, idx) => {
    const yTop = startY + idx * lineH, yMid = yTop + lineH * 0.5, yBot = yTop + lineH;
    for (const y of [yTop, yMid, yBot]) {
      const width = measure(line, fontSize), interior = polygonInteriorWidth(kind, y);
      const leftEdge = (360 - interior) / 2, rightEdge = leftEdge + interior;
      const trueLeftAtY = leftEdge, trueRightAtY = rightEdge;
      const textLeft = (360 - width) / 2, textRight = textLeft + width;
      expect(textLeft - trueLeftAtY).toBeGreaterThanOrEqual(4);
      expect(trueRightAtY - textRight).toBeGreaterThanOrEqual(4);
    }
  });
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
    expectPolygonFit('hex', chamber!.safeTextBox!, fit.lines, fit.fontSize);
  });

  it('uses the measured diamond silhouette for safe wraps', () => {
    const chamber = extract('diamond');
    expect(chamber).not.toBeNull();
    expect(chamber!.widthProfile).toHaveLength(12);
    const fit = TextAutoFitter.fitDialogue(chamber!.safeTextBox!.width, chamber!.safeTextBox!.height,
      'A diamond has narrow walls near its top and bottom.', { widthProfile: chamber!.widthProfile, measureWidth: measure });
    expectPolygonFit('diamond', chamber!.safeTextBox!, fit.lines, fit.fontSize);
  });

  it('splits unbreakable words to fit every shaped chord', () => {
    const widthProfile = Array(12).fill(0.2);
    const fit = TextAutoFitter.fitDialogue(100, 100, 'supercalifragilisticexpialidocious', { widthProfile, measureWidth: measure });
    const limit = (100 - 4) * 0.2;
    expect(fit.lines.length).toBeGreaterThan(1);
    fit.lines.forEach((line) => expect(measure(line, fit.fontSize)).toBeLessThanOrEqual(limit));
  });

  it('tightens elliptical fallback chords at top and bottom', () => {
    const fit = TextAutoFitter.fitDialogue(160, 160, 'I extraordinary conversation continues onward while thoughtful readers consider everything carefully because every member of the group brings a unique perspective and contributes meaningfully to shared work today I',
      { elliptical: true, measureWidth: measure });
    expect(fit.lines.length).toBeGreaterThanOrEqual(3);
    const top = measure(fit.lines[0], fit.fontSize);
    const middle = measure(fit.lines[Math.floor(fit.lines.length / 2)], fit.fontSize);
    const bottom = measure(fit.lines[fit.lines.length - 1], fit.fontSize);
    expect(top).toBeLessThan(middle * 0.92);
    expect(bottom).toBeLessThan(middle * 0.92);
    expect(top).toBeLessThan(middle * 0.55);
    expect(bottom).toBeLessThan(middle * 0.55);
  });
});
