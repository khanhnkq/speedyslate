import { describe, expect, it } from 'vitest';
import { StructureInpaint } from '../../src/worker/structure-inpaint';

function fixture(w: number, h: number, bg = 205) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([bg, bg, bg, 255], i * 4);
  const mask = new Uint8Array(w * h), dil = new Uint8Array(w * h);
  return { data, mask, dil, w, h };
}
function line(f: ReturnType<typeof fixture>, x: number, y: number, rgb = 35) {
  const p = (y * f.w + x) * 4;
  f.data.set([rgb, rgb, rgb, 255], p);
}
function setMask(f: ReturnType<typeof fixture>, x0: number, y0: number, x1: number, y1: number) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * f.w + x; f.mask[i] = 1; f.dil[i] = 1;
  }
}
function lum(f: ReturnType<typeof fixture>, x: number, y: number, pixels: Uint8ClampedArray) {
  const i = (y * f.w + x) * 4;
  return (pixels[i] * 299 + pixels[i + 1] * 587 + pixels[i + 2] * 114) / 1000;
}

describe('StructureInpaint directional seam reconstruction', () => {
  it('bridges a vertical dark railing and preserves adjacent wall', () => {
    const f = fixture(80, 64);
    for (let y = 4; y < 60; y++) for (let x = 37; x <= 40; x++) line(f, x, y);
    setMask(f, 28, 22, 52, 42);
    const out = StructureInpaint.inpaintWithStructure(f.data, f.mask, f.dil, f.w, f.h);
    expect(out.bridgeCount).toBeGreaterThanOrEqual(1);
    for (let y = 23; y < 41; y++) expect(lum(f, 38, y, out.pixels)).toBeLessThanOrEqual(75);
    expect(lum(f, 30, 32, out.pixels)).toBeGreaterThanOrEqual(185);
    expect(lum(f, 46, 32, out.pixels)).toBeGreaterThanOrEqual(185);
  });

  it('bridges a slanted railing', () => {
    const f = fixture(96, 70);
    for (let y = 4; y < 66; y++) {
      const x = Math.round(34 + (y - 4) * 0.325);
      for (let dx = -1; dx <= 2; dx++) line(f, x + dx, y);
    }
    setMask(f, 37, 24, 51, 46);
    const out = StructureInpaint.inpaintWithStructure(f.data, f.mask, f.dil, f.w, f.h);
    expect(out.bridgeCount).toBeGreaterThanOrEqual(1);
    for (let y = 25; y < 45; y++) expect(lum(f, Math.round(34 + (y - 4) * 0.325), y, out.pixels)).toBeLessThanOrEqual(85);
  });

  it('bridges a horizontal panel border', () => {
    const f = fixture(90, 60);
    for (let y = 29; y <= 31; y++) for (let x = 3; x < 87; x++) line(f, x, y, 10);
    setMask(f, 30, 21, 58, 41);
    const out = StructureInpaint.inpaintWithStructure(f.data, f.mask, f.dil, f.w, f.h);
    expect(out.bridgeCount).toBeGreaterThanOrEqual(1);
    for (let x = 31; x < 57; x++) expect(lum(f, x, 30, out.pixels)).toBeLessThanOrEqual(75);
  });

  it('reconnects a 1px high contrast comic frame through the text mask', () => {
    const f = fixture(90, 60, 220);
    for (let x = 3; x < 87; x++) line(f, x, 30, 20);
    setMask(f, 30, 22, 58, 39);
    const out = StructureInpaint.inpaintWithStructure(f.data, f.mask, f.dil, f.w, f.h);
    expect(out.bridgeCount).toBeGreaterThanOrEqual(1);
    expect(lum(f, 44, 30, out.pixels)).toBeLessThanOrEqual(85);
  });

  it('does not extend an unmatched line across the mask', () => {
    const f = fixture(70, 60);
    for (let y = 3; y < 22; y++) for (let x = 33; x <= 36; x++) line(f, x, y);
    setMask(f, 24, 22, 48, 42);
    const out = StructureInpaint.inpaintWithStructure(f.data, f.mask, f.dil, f.w, f.h);
    expect(out.bridgeCount).toBe(0);
    expect(lum(f, 34, 31, out.pixels)).toBeGreaterThanOrEqual(165);
  });

  it('handles a 160x64 crossing-line patch quickly', () => {
    const f = fixture(160, 64);
    for (let y = 1; y < 63; y++) for (let x = 78; x <= 81; x++) line(f, x, y);
    for (let y = 30; y <= 32; y++) for (let x = 1; x < 159; x++) line(f, x, y);
    setMask(f, 68, 20, 92, 44);
    StructureInpaint.inpaintWithStructure(f.data, f.mask, f.dil, f.w, f.h);
    StructureInpaint.inpaintWithStructure(f.data, f.mask, f.dil, f.w, f.h);
    const start = performance.now();
    const out = StructureInpaint.inpaintWithStructure(f.data, f.mask, f.dil, f.w, f.h);
    expect(out.bridgeCount).toBeGreaterThanOrEqual(1);
    expect(performance.now() - start).toBeLessThan(15);
  });

  it('does not bridge disconnected dots separated by grey pixels', () => {
    const f = fixture(64, 64);
    for (const y of [19, 21, 42, 44]) for (let x = 29; x <= 32; x++) line(f, x, y);
    for (let x = 29; x <= 32; x++) { line(f, x, 20, 150); line(f, x, 43, 150); }
    setMask(f, 20, 22, 44, 42);
    const out = StructureInpaint.inpaintWithStructure(f.data, f.mask, f.dil, f.w, f.h);
    expect(out.bridgeCount).toBe(0);
  });

  it('handles masks touching every image edge with valid pixels', () => {
    const f = fixture(32, 28);
    setMask(f, 0, 0, 5, 7); setMask(f, 27, 0, 32, 7);
    setMask(f, 0, 21, 5, 28); setMask(f, 27, 21, 32, 28);
    const out = StructureInpaint.inpaintWithStructure(f.data, f.mask, f.dil, f.w, f.h);
    expect(out.pixels).toHaveLength(f.w * f.h * 4);
    for (let i = 0; i < out.pixels.length; i += 4) {
      expect(Number.isFinite(out.pixels[i])).toBe(true);
      expect(Number.isFinite(out.pixels[i + 1])).toBe(true);
      expect(Number.isFinite(out.pixels[i + 2])).toBe(true);
      expect(out.pixels[i + 3]).toBeGreaterThanOrEqual(0);
      expect(out.pixels[i + 3]).toBeLessThanOrEqual(255);
    }
  });
});
