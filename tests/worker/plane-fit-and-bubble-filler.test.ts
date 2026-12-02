import { describe, expect, it } from 'vitest';
import { BubbleFiller } from '../../src/worker/bubble-filler';
import { PlaneFitFill } from '../../src/worker/plane-fit-fill';

function bubble(top: [number, number, number], bottom: [number, number, number], welded = false) {
  const w = 120, h = 100, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, t = y / (h - 1);
    const inside = ((x - 60) / 44) ** 2 + ((y - 49) / 34) ** 2 < 1;
    const rim = ((x - 60) / 46) ** 2 + ((y - 49) / 36) ** 2 >= 1 && ((x - 60) / 44) ** 2 + ((y - 49) / 34) ** 2 < 1.15;
    const bg = inside ? top.map((v, c) => Math.round(v + (bottom[c] - v) * t)) : [180, 150, 140];
    data[i] = rim ? 35 : bg[0]; data[i + 1] = rim ? 35 : bg[1]; data[i + 2] = rim ? 35 : bg[2]; data[i + 3] = 255;
    if (inside && ((x > 48 && x < 53 && y > 44 && y < 57) || (welded && x === 16 && y > 48 && y < 53))) { data[i] = data[i + 1] = data[i + 2] = 0; }
  }
  return { width: w, height: h, data } as ImageData;
}
const lines = [{ x: 47, y: 42, width: 25, height: 22 }];
const chamber = { x: 16, y: 15, width: 88, height: 68 };

describe('PlaneFitFill and chamber-anchored BubbleFiller', () => {
  it('fits a linear pastel gradient and samples its endpoints', () => {
    const w = 30, h = 30, data = new Uint8ClampedArray(w * h * 4), mask = new Uint8Array(w * h).fill(1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4, t = y / (h - 1);
      data[p] = 252 - 28 * t; data[p + 1] = 238 - 33 * t; data[p + 2] = 242 - 27 * t; data[p + 3] = 255;
    }
    const plane = PlaneFitFill.fitColorPlane(data, mask, w, h);
    expect(plane?.rmse).toBeLessThanOrEqual(5);
    expect(PlaneFitFill.samplePlaneRgb(plane!, 10, 0)).toEqual([252, 238, 242]);
    expect(PlaneFitFill.samplePlaneRgb(plane!, 10, 29)).toEqual([224, 205, 215]);
  });

  it('fills a chamber even when a severed tail reaches the crop edge', () => {
    const patch = BubbleFiller.buildBubblePatch(bubble([252, 238, 242], [224, 205, 215]), 0, 0, lines, chamber);
    expect(patch?.dbg.path).toBe('bubble');
    expect(patch?.dbg.coversLineInk).toBe(true);
    expect(patch?.pixels[(49 * 120 + 50) * 4 + 3]).toBe(255);
    expect(patch?.pixels[(4 * 120 + 4) * 4 + 3]).toBe(0);
  });

  it('fills pastel bubbles with the local gradient', () => {
    const patch = BubbleFiller.buildBubblePatch(bubble([252, 238, 242], [224, 205, 215]), 0, 0, lines, chamber)!;
    const px = (y: number) => [...patch.pixels.slice((y * 120 + 60) * 4, (y * 120 + 60) * 4 + 3)];
    expect(px(27)[0]).toBeCloseTo(244, 0);
    expect(px(71)[0]).toBeCloseTo(232, 0);
  });

  it('handles dark gradient chambers and leaves outside artwork transparent', () => {
    const patch = BubbleFiller.buildBubblePatch(bubble([45, 45, 48], [22, 22, 25]), 0, 0, lines, chamber);
    expect(patch?.dbg.path).toBe('bubble');
    expect(patch?.pixels[(4 * 120 + 4) * 4 + 3]).toBe(0);
  });

  it('rejects open borderless text on a white panel without a chamber', () => {
    const img = { width: 80, height: 60, data: new Uint8ClampedArray(80 * 60 * 4) } as ImageData;
    img.data.fill(255);
    for (let y = 20; y < 40; y++) for (let x = 20; x < 60; x++) if ((x + y) % 5 === 0) img.data[(y * 80 + x) * 4] = 0;
    expect(BubbleFiller.buildBubblePatch(img, 0, 0, [{ x: 20, y: 20, width: 40, height: 20 }])).toBeNull();
  });

  it('erases a welded glyph while preserving the outside rim', () => {
    const patch = BubbleFiller.buildBubblePatch(bubble([245, 245, 245], [238, 238, 238], true), 0, 0, lines, chamber);
    expect(patch?.dbg.coversLineInk).toBe(true);
    expect(patch?.pixels[(49 * 120 + 60) * 4 + 3]).toBe(255);
    expect(patch?.pixels[(4 * 120 + 4) * 4 + 3]).toBe(0);
  });
});
