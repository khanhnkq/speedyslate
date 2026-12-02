import { describe, expect, it } from 'vitest';
import { evaluateFlatRing, refineFuchidoriMask } from '../../src/worker/fuchidori-mask';
import { EraseMasker } from '../../src/worker/erase-masker';
import { computeCurvedBorderShield } from '../../src/worker/border-shield';

function flatImage(w: number, h: number, v: number) {
  const data = new Uint8ClampedArray(w * h * 4), lumas = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) { data.set([v, v, v, 255], i * 4); lumas[i] = v; }
  return { data, lumas };
}

describe('strict ring and fuchidori masks', () => {
  it('keeps dark railing outliers in flat-ring statistics', () => {
    const w = 16, h = 16, { data, lumas } = flatImage(w, h, 205);
    const ring = new Uint8Array(w * h).fill(1), dil = new Uint8Array(w * h), shield = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) { const i = y * w + 7; lumas[i] = 35; data.set([35, 35, 35, 255], i * 4); }
    const walls = { rowWallLeft: new Int16Array(h).fill(-1), rowWallRight: new Int16Array(h).fill(w), colWallTop: new Int16Array(w).fill(-1), colWallBot: new Int16Array(w).fill(h) };
    const got = evaluateFlatRing(data, lumas, dil, ring, shield, walls, w, h);
    expect(got.flat).toBeNull(); expect(got.outlierRatio).toBeGreaterThanOrEqual(0.03);
  });

  it('captures dark glyph and connected white halo while keeping distant paper clear', () => {
    const w = 31, h = 31, lumas = new Uint8Array(w * h).fill(180), raw = new Uint8Array(w * h), inside = new Uint8Array(w * h).fill(1), shield = new Uint8Array(w * h);
    for (let y = 10; y <= 20; y++) for (let x = 10; x <= 20; x++) {
      const d = Math.hypot(x - 15, y - 15);
      if (d <= 2) { raw[y * w + x] = 1; lumas[y * w + x] = 80; }
      else if (d <= 7) lumas[y * w + x] = 255;
    }
    const out = refineFuchidoriMask(raw, lumas, 180, true, inside, shield, w, h, 40);
    expect(out.isFuchidori).toBe(true);
    expect(out.mask[15 * w + 15]).toBe(1); expect(out.mask[15 * w + 20]).toBe(1);
    expect(out.mask[15 * w + 23]).toBe(0);
  });

  it('does not invert dark bubble paper and allows a clean dark ring', () => {
    const w = 20, h = 20, { data, lumas } = flatImage(w, h, 25), raw = new Uint8Array(w * h), inside = new Uint8Array(w * h).fill(1), shield = new Uint8Array(w * h);
    expect(refineFuchidoriMask(raw, lumas, 25, false, inside, shield, w, h, 20)).toEqual({ mask: raw, isFuchidori: false });
    const ring = new Uint8Array(w * h).fill(1), dil = new Uint8Array(w * h);
    const walls = { rowWallLeft: new Int16Array(h).fill(-1), rowWallRight: new Int16Array(h).fill(w), colWallTop: new Int16Array(w).fill(-1), colWallBot: new Int16Array(w).fill(h) };
    const ev = evaluateFlatRing(data, lumas, dil, ring, shield, walls, w, h);
    expect(ev.flat).not.toBeNull(); expect(ev.outlierRatio).toBeLessThan(0.03);
  });

  it('keeps an axis-aligned erase box out of unrelated art while erasing ink', () => {
    const w = 80, h = 50, { data } = flatImage(w, h, 220);
    for (let y = 20; y < 27; y++) for (let x = 20; x < 42; x++) if (x % 4 < 2) data.set([20, 20, 20, 255], (y * w + x) * 4);
    for (let y = 5; y < 45; y++) data.set([0, 0, 0, 255], (y * w + 65) * 4);
    const patch = EraseMasker.buildPatch({ data, width: w, height: h } as ImageData, 0, 0, undefined, undefined, undefined, [[18, 18], [45, 20], [43, 30], [16, 28]], { x0: 15, y0: 15, x1: 48, y1: 33 });
    expect(patch).not.toBeNull();
    expect(patch!.pixels[(24 * w + 30) * 4 + 3]).toBe(255);
    expect(patch!.pixels[(24 * w + 65) * 4 + 3]).toBe(0);
  });

  it('shields a thin vertical through-stroke without moving the text wall bounds', () => {
    const w = 40, h = 50, lumas = new Uint8Array(w * h).fill(205), tm = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 18; x < 22; x++) lumas[y * w + x] = 35;
    for (let x = 18; x < 22; x++) for (let y = 20; y < 30; y++) tm[y * w + x] = 0.8;
    const result = computeCurvedBorderShield(lumas, tm, 205, w, h, { x0: 10, y0: 16, x1: 30, y1: 34 });
    expect(result.shield[5 * w + 19]).toBe(1);
    expect(result.shield[24 * w + 19]).toBe(0);
    expect(result.rowWallLeft[24]).toBe(-1);
    expect(result.rowWallRight[24]).toBe(w);
  });

  it('erases text and halo while preserving a railing crossing a grey wall, including near the inner edge', () => {
    const w = 76, h = 64, { data, lumas } = flatImage(w, h, 205);
    const put = (x: number, y: number, value: number) => {
      const i = y * w + x; lumas[i] = value; data.set([value, value, value, 255], i * 4);
    };
    for (let y = 0; y < h; y++) for (let x = 21; x < 25; x++) put(x, y, 35);
    // A compact dark glyph with a white fuchidori outline, welded across the railing.
    for (let y = 26; y <= 38; y++) for (let x = 23; x <= 39; x++) {
      const d = Math.min(Math.hypot(x - 29, y - 32), Math.hypot(x - 36, y - 32));
      if (d <= 1.5 || (y >= 31 && y <= 33 && x >= 28 && x <= 37)) put(x, y, 30);
      else if (d <= 3.5 || (y >= 29 && y <= 35 && x >= 26 && x <= 39)) put(x, y, 255);
    }
    for (let y = 25; y <= 42; y++) for (let x = 17; x <= 19; x++) put(x, y, 155);
    for (let y = 29; y <= 35; y++) for (let x = 57; x < 63; x++) put(x, y, (x + y) % 2 ? 145 : 245);
    for (let y = 20; y <= 45; y++) for (let x = 40; x <= 57; x++) put(x, y, (x + y) % 2 ? 188 : 222);
    for (let y = 14; y < 18; y++) for (let x = 28; x < 50; x++) put(x, y, (x + y) % 2 ? 170 : 235);
    const patch = EraseMasker.buildPatch({ data, width: w, height: h } as ImageData, 0, 0, undefined, undefined, undefined, undefined, { x0: 20, y0: 18, x1: 58, y1: 46 });
    expect(patch).not.toBeNull();
    expect(patch!.dbg?.path).not.toBe('flat');
    expect(typeof patch!.dbg?.ringOutlierRatio).toBe('number');
    expect(Number.isFinite(patch!.dbg!.ringOutlierRatio!)).toBe(true);
    for (let y = 8; y < 20; y++) for (let x = 21; x < 25; x++) expect(patch!.pixels[(y * w + x) * 4 + 3]).toBe(0);
    expect(patch!.pixels[(32 * w + 29) * 4 + 3]).toBe(255);
  });

  it('erases a glyph welded to an oval bubble rim while preserving the curved rim', () => {
    const w = 96, h = 80, { data, lumas } = flatImage(w, h, 205);
    const put = (x: number, y: number, value: number) => {
      const i = y * w + x; lumas[i] = value; data.set([value, value, value, 255], i * 4);
    };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const d = Math.hypot((x - 48) / 47, (y - 40) / 39);
      if (d < 0.91) put(x, y, 255);
      else if (d <= 0.98) put(x, y, 20);
    }
    // Right side of a glyph directly joins the oval's inner edge.
    for (let y = 29; y <= 43; y++) for (let x = 82; x <= 92; x++) {
      if ((x >= 86 && x <= 88) || (y >= 35 && y <= 37 && x >= 83 && x <= 91)) put(x, y, 25);
    }
    const patch = EraseMasker.buildPatch({ data, width: w, height: h } as ImageData, 0, 0, '#ffffff', undefined, undefined, undefined, { x0: 20, y0: 19, x1: 94, y1: 59 });
    expect(patch).not.toBeNull();
    expect(patch!.pixels[(36 * w + 93) * 4 + 3]).toBe(0);
    expect(patch!.pixels[(36 * w + 87) * 4 + 3]).toBe(255);
  });
});
