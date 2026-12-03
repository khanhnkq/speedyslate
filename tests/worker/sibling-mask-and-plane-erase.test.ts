import { describe, expect, it } from 'vitest';
import { EraseMasker } from '../../src/worker/erase-masker';
import { evaluatePlaneRing, buildSiblingMask } from '../../src/worker/fuchidori-mask';
import { StructureInpaint } from '../../src/worker/structure-inpaint';

function image(w: number, h: number, color: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([...color(x, y), 255], (y * w + x) * 4);
  return data;
}
function ink(data: Uint8ClampedArray, w: number, x0: number, y0: number, x1: number, y1: number): void {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if ((x + y) % 3 !== 0) data.set([20, 20, 20, 255], (y * w + x) * 4);
}

describe('sibling exclusion and plane erase', () => {
  it('keeps adjacent sibling ink out of clean flat ring statistics', () => {
    const w = 90, h = 54, data = image(w, h, () => [244, 236, 216]);
    ink(data, w, 24, 20, 60, 29); ink(data, w, 24, 34, 60, 42);
    const inner = { x0: 22, y0: 18, x1: 62, y1: 31 };
    const patch = EraseMasker.buildPatch({ data, width: w, height: h } as ImageData, 0, 0, undefined, undefined, undefined, undefined, inner, [{ x0: 22, y0: 32, x1: 62, y1: 45 }]);
    expect(patch?.dbg?.path).toBe('flat');
    const p = ((24 * w + 40) * 4);
    expect(patch!.pixels[p]).toBeCloseTo(244, 0); expect(patch!.pixels[p + 1]).toBeCloseTo(236, 0); expect(patch!.pixels[p + 2]).toBeCloseTo(216, 0);
  });

  it('uses a plane for smooth RGB gradients', () => {
    const w = 96, h = 58, data = image(w, h, (_x, y) => [248 - y * 0.58, 236 - y * 0.66, 240 - y * 0.52]);
    for (let yy = 24; yy < 33; yy++) for (let xx = 31; xx < 65; xx++) if ((xx + yy) % 2 === 0) data.set([8, 8, 8, 255], (yy * w + xx) * 4);
    const patch = EraseMasker.buildPatch({ data, width: w, height: h } as ImageData, 0, 0, undefined, undefined, undefined, undefined, { x0: 26, y0: 21, x1: 70, y1: 36 });
    expect(patch?.dbg?.path).toBe('plane');
    for (const [x, y] of [[46, 24], [46, 32]]) {
      const p = (y * w + x) * 4;
      const expected = [248 - y * 0.58, 236 - y * 0.66, 240 - y * 0.52];
      for (let c = 0; c < 3; c++) expect(Math.abs(patch!.pixels[p + c] - expected[c])).toBeLessThanOrEqual(5);
    }
  });

  it('rejects planes whose ring crosses a dark railing', () => {
    const w = 80, h = 50, data = image(w, h, (_x, y) => [248 - y * 0.58, 236 - y * 0.66, 240 - y * 0.52]);
    for (let y = 0; y < h; y++) for (let x = 38; x < 43; x++) data.set([15, 15, 15, 255], (y * w + x) * 4);
    const dil = new Uint8Array(w * h), ring = new Uint8Array(w * h), shield = new Uint8Array(w * h);
    const inner = { x0: 18, y0: 18, x1: 62, y1: 31 };
    for (let y = 17; y < 32; y++) for (let x = 15; x < 65; x++) ring[y * w + x] = 1;
    const glyphPixel = (x: number, y: number): boolean => {
      // Repeated compact strokes form a wide line of text across the railing.
      const local = (x - 22) % 9;
      return (local <= 1 && y >= 21 && y <= 28) || (local >= 5 && local <= 6 && y >= 21 && y <= 28) ||
        (y >= 24 && y <= 25 && local >= 1 && local <= 5);
    };
    for (let y = 21; y <= 28; y++) for (let x = 22; x <= 58; x++) if (glyphPixel(x, y)) {
      data.set([8, 8, 8, 255], (y * w + x) * 4);
    }
    for (let y = 20; y <= 29; y++) for (let x = 21; x <= 59; x++) {
      if (glyphPixel(x, y)) continue;
      let nearText = false;
      for (let dy = -1; dy <= 1 && !nearText; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (glyphPixel(x + dx, y + dy)) { nearText = true; break; }
      }
      if (nearText) data.set([255, 255, 255, 255], (y * w + x) * 4);
    }
    for (let y = 20; y <= 29; y++) for (let x = 21; x <= 59; x++) dil[y * w + x] = 1;
    const walls = { rowWallLeft: new Int16Array(h).fill(-1), rowWallRight: new Int16Array(h).fill(w), colWallTop: new Int16Array(w).fill(-1), colWallBot: new Int16Array(w).fill(h) };
    expect(evaluatePlaneRing(data, dil, ring, shield, walls, w, h)).toBeNull();
    const patch = EraseMasker.buildPatch({ data, width: w, height: h } as ImageData, 0, 0, undefined, undefined, undefined, undefined, inner);
    expect(patch).not.toBeNull();
    expect(patch?.dbg?.path).not.toBe('flat');
    expect(patch?.dbg?.path).not.toBe('plane');
    expect(patch?.dbg?.structureBridges).toBeGreaterThanOrEqual(1);
  });

  it('neutralizes sibling ink as a known inpaint donor', () => {
    const w = 45, h = 40, data = image(w, h, () => [205, 205, 205]);
    ink(data, w, 0, 22, 45, 29);
    const mask = new Uint8Array(w * h), dil = new Uint8Array(w * h), sibling = buildSiblingMask(w, h, [{ x0: 15, y0: 22, x1: 30, y1: 30 }], { x0: 17, y0: 10, x1: 28, y1: 21 })!;
    for (let y = 15; y < 22; y++) for (let x = 19; x < 25; x++) { mask[y * w + x] = 1; dil[y * w + x] = 1; }
    const noSibling = StructureInpaint.inpaintWithStructure(data, mask, dil, w, h, 3);
    const { pixels } = StructureInpaint.inpaintWithStructure(data, mask, dil, w, h, 3, sibling);
    const p = (20 * w + 22) * 4;
    expect(noSibling.pixels[p]).toBeLessThan(140);
    expect(pixels[p]).toBeGreaterThanOrEqual(190); expect(pixels[p + 1]).toBeGreaterThanOrEqual(190); expect(pixels[p + 2]).toBeGreaterThanOrEqual(190);
  });
});
