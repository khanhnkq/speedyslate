import { describe, expect, it } from 'vitest';
import { ExemplarInpaint } from '../../src/worker/exemplar-inpaint';
import { InpaintSolver } from '../../src/worker/inpaint-solver';
import { StructureInpaint } from '../../src/worker/structure-inpaint';

function texture(w: number, h: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = ((x + y) % 6 < 3) ? 60 : 210, p = (y * w + x) * 4;
    data[p] = data[p + 1] = data[p + 2] = v; data[p + 3] = 255;
  }
  return data;
}
function maskRect(w: number, h: number, x0: number, y0: number, x1: number, y1: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[y * w + x] = 1;
  return mask;
}
function mae(actual: Uint8ClampedArray, expected: Uint8ClampedArray, mask: Uint8Array, w: number): number {
  let sum = 0, count = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) { sum += Math.abs(actual[i * 4] - expected[i * 4]); count++; }
  return sum / count;
}
function gradientVariance(data: Uint8ClampedArray, mask: Uint8Array, w: number): number {
  const values: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i] && i % w + 1 < w && mask[i + 1]) values.push(data[(i + 1) * 4] - data[i * 4]);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
}

describe('ExemplarInpaint', () => {
  it('reconstructs crisp diagonal stripes more sharply than Telea', () => {
    const w = 56, h = 48, data = texture(w, h), mask = maskRect(w, h, 18, 16, 38, 32);
    const exemplar = ExemplarInpaint.inpaint(data, mask, w, h), telea = InpaintSolver.teleaInpaint(data, mask, mask, w, h, 3);
    expect(exemplar.filledByExemplar).toBe(true);
    expect(mae(exemplar.pixels, data, mask, w)).toBeLessThan(20);
    expect(mae(exemplar.pixels, data, mask, w)).toBeLessThan(mae(telea, data, mask, w));
    expect(Math.abs(gradientVariance(exemplar.pixels, mask, w) - gradientVariance(data, mask, w)))
      .toBeLessThan(Math.abs(gradientVariance(telea, mask, w) - gradientVariance(data, mask, w)));
  });

  it('does not sample invalid sibling ink', () => {
    const w = 40, h = 36, data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([220, 220, 220, 255], i * 4);
    for (let y = 25; y < 32; y++) for (let x = 10; x < 30; x++) data.set([0, 0, 0, 255], (y * w + x) * 4);
    const mask = maskRect(w, h, 12, 15, 28, 24), invalid = maskRect(w, h, 8, 24, 32, 33);
    const result = ExemplarInpaint.inpaint(data, mask, w, h, invalid);
    expect(result.filledByExemplar).toBe(true);
    for (let i = 0; i < mask.length; i++) if (mask[i]) expect(result.pixels[i * 4]).toBeGreaterThanOrEqual(180);
  });

  it('falls back for crops without enough valid source patches', () => {
    const w = 12, h = 12, data = texture(w, h), mask = new Uint8Array(w * h).fill(1);
    for (let i = 0; i < 20; i++) mask[i] = 0;
    expect(ExemplarInpaint.inpaint(data, mask, w, h).filledByExemplar).toBe(false);
    const result = StructureInpaint.inpaintWithStructure(data, mask, mask, w, h);
    expect(result.pixels.length).toBe(w * h * 4);
    expect(result.pixels.every(Number.isFinite)).toBe(true);
  });

  it('stays within the patch-match time budget on a large crop', () => {
    const w = 160, h = 64, data = texture(w, h), mask = maskRect(w, h, 60, 24, 100, 54);
    ExemplarInpaint.inpaint(data, mask, w, h);
    const start = performance.now(); ExemplarInpaint.inpaint(data, mask, w, h);
    expect(performance.now() - start).toBeLessThan(35);
  });
});
