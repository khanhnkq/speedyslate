import { describe, expect, it } from 'vitest';
import { BubbleFiller } from '../../src/worker/bubble-filler';
import { PlaneFitFill } from '../../src/worker/plane-fit-fill';

const W = 120, H = 100;
const lines = [{ x: 47, y: 42, width: 25, height: 22 }];
const chamber = { x: 12, y: 10, width: 96, height: 82 };

function bubble(top: [number, number, number], bottom: [number, number, number], options: { darkText?: boolean; welded?: boolean; tail?: boolean } = {}) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4, t = y / (H - 1);
    const outer = ((x - 60) / 46) ** 2 + ((y - 49) / 36) ** 2;
    const inner = ((x - 60) / 43) ** 2 + ((y - 49) / 33) ** 2;
    const inside = inner < 1;
    const rim = outer < 1 && !inside;
    const bg = inside ? top.map((v, c) => Math.round(v + (bottom[c] - v) * t)) : [235, 235, 235];
    let rgb = rim ? (options.darkText ? [12, 12, 14] : [35, 35, 38]) : bg;
    // A tapered outlined tail widens from the lower oval rim, then narrows to a point.
    if (options.tail && y >= 78) {
      const halfWidth = Math.max(0, (H - 1 - y) * 0.48);
      if (Math.abs(x - 60) <= halfWidth) {
        rgb = Math.abs(Math.abs(x - 60) - halfWidth) < 1.1 ? [35, 35, 38] : [248, 235, 238];
      }
    }
    const text = inside && x >= 49 && x <= 52 && y >= 45 && y <= 56;
    const welded = options.welded && inside && x >= 18 && x <= 24 && y === 49;
    if (text || welded) rgb = options.darkText ? [245, 245, 245] : [0, 0, 0];
    data[p] = rgb[0]; data[p + 1] = rgb[1]; data[p + 2] = rgb[2]; data[p + 3] = 255;
  }
  return { width: W, height: H, data } as ImageData;
}

function openPanel() {
  const w = 80, h = 60, data = new Uint8ClampedArray(w * h * 4);
  data.fill(255);
  for (let y = 20; y < 40; y++) for (let x = 20; x < 60; x++) {
    if ((x + y) % 5 === 0) data[(y * w + x) * 4] = 0;
  }
  return { width: w, height: h, data } as ImageData;
}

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

  it('fills a genuine oval with a pointing tail reaching the crop edge', () => {
    const patch = BubbleFiller.buildBubblePatch(bubble([252, 238, 242], [224, 205, 215], { tail: true }), 0, 0, lines, { x: 14, y: 13, width: 92, height: 85 });
    expect(patch?.dbg.path).toBe('bubble');
    expect(patch?.dbg.coversLineInk).toBe(true);
    expect(patch?.pixels[(49 * W + 50) * 4 + 3]).toBe(255);
    expect(patch?.pixels[(4 * W + 4) * 4 + 3]).toBe(0);
  });

  it('matches pastel bubble gradient in all channels at top and bottom', () => {
    const patch = BubbleFiller.buildBubblePatch(bubble([252, 238, 242], [224, 205, 215]), 0, 0, lines, chamber)!;
    const pixel = (y: number) => [...patch.pixels.slice((y * W + 60) * 4, (y * W + 60) * 4 + 3)];
    const near = (actual: number[], expected: number[]) => actual.forEach((v, i) => expect(Math.abs(v - expected[i])).toBeLessThanOrEqual(6));
    near(pixel(27), [244, 229, 235]);
    near(pixel(71), [232, 214, 222]);
  });

  it('erases white text with dark interior color and leaves bright outer art transparent', () => {
    const patch = BubbleFiller.buildBubblePatch(bubble([45, 45, 48], [22, 22, 25], { darkText: true }), 0, 0, lines, chamber);
    expect(patch?.dbg.path).toBe('bubble');
    const p = (49 * W + 50) * 4;
    expect(patch?.pixels[p + 3]).toBe(255);
    expect(patch?.pixels[p]).toBeLessThan(70);
    expect(patch?.pixels[(4 * W + 4) * 4 + 3]).toBe(0);
  });

  it('rejects a borderless white panel both with and without chamber confinement', () => {
    const img = openPanel();
    const line = [{ x: 20, y: 20, width: 40, height: 20 }];
    expect(BubbleFiller.buildBubblePatch(img, 0, 0, line)).toBeNull();
    expect(BubbleFiller.buildBubblePatch(img, 0, 0, line, { x: 8, y: 8, width: 64, height: 44 })).toBeNull();
  });

  it('erases a glyph welded to the inner oval rim while preserving the outer rim', () => {
    const patch = BubbleFiller.buildBubblePatch(bubble([245, 245, 245], [238, 238, 238], { welded: true }), 0, 0, [{ x: 18, y: 45, width: 35, height: 12 }], chamber);
    expect(patch?.dbg.coversLineInk).toBe(true);
    expect(patch?.pixels[(49 * W + 19) * 4 + 3]).toBe(255);
    expect(patch?.pixels[(49 * W + 24) * 4 + 3]).toBe(255);
    expect(patch?.pixels[(49 * W + 17) * 4 + 3]).toBe(0);
  });
});
