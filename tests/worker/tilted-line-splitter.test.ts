import { describe, expect, it } from 'vitest';
import { TiltedLineSplitter } from '../../src/worker/tilted-line-splitter';
import { PaddleDetEngine } from '../../src/worker/paddle-det';
import { BoundingBox } from '../../src/shared/types';
import { PolygonDeskew } from '../../src/worker/polygon-deskew';
import { LineSegmenter } from '../../src/worker/line-segmenter';
import { ComicDetEngine } from '../../src/worker/comic-det';

function makeBlock(lines: number, angle: number, darkText = true) {
  const width = 190, height = lines * 22 + 20;
  const bg = darkText ? 255 : 20, ink = darkText ? 15 : 245;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([bg,bg,bg,255], i*4);
  const rad = angle * Math.PI / 180;
  for (let line = 0; line < lines; line++) {
    const cy = 12 + line * 22;
    for (let gx = 18; gx < width - 18; gx += 13) {
      for (let gy = -5; gy <= 5; gy++) for (let gx2 = 0; gx2 < 7; gx2++) {
        const u = gx + gx2 - width/2, v = gy + cy - height/2;
        const x = Math.round(width/2 + u*Math.cos(rad) - v*Math.sin(rad));
        const y = Math.round(height/2 + u*Math.sin(rad) + v*Math.cos(rad));
        if (x >= 0 && x < width && y >= 0 && y < height) data.set([ink,ink,ink,255], (y*width+x)*4);
      }
    }
  }
  return { data, width, height };
}
const whole = (img: {width:number;height:number}): BoundingBox => ({x:0,y:0,width:img.width,height:img.height});

describe('TiltedLineSplitter', () => {
  it('splits four dark lines tilted +7° with page-space quads', () => {
    const img = makeBlock(4, 7);
    const lines = TiltedLineSplitter.splitTiltedLines(img, whole(img), 100, true, img.width, img.height);
    expect(lines).toHaveLength(4);
    for (const line of lines!) {
      expect(line.quad).toHaveLength(4);
      expect(Math.abs(line.angleDeg! - 7)).toBeLessThanOrEqual(3);
      for (const [x,y] of line.quad!) expect(x >= 0 && x < img.width && y >= 0 && y < img.height).toBe(true);
    }
  });
  it('splits two lines tilted -8°', () => {
    const img = makeBlock(2, -8);
    const lines = TiltedLineSplitter.splitTiltedLines(img, whole(img), 100, true, img.width, img.height);
    expect(lines).toHaveLength(2);
    expect(Math.abs(lines![0].angleDeg! + 8)).toBeLessThanOrEqual(3);
  });
  it('finds two bands separated by a shallow bridge valley', () => {
    const rows = new Int32Array(40).fill(0);
    for (let y=2;y<17;y++) rows[y]=20;
    rows[17]=2; rows[18]=1; rows[19]=2;
    for (let y=20;y<36;y++) rows[y]=19;
    expect(TiltedLineSplitter.findValleySplitRows(rows,40)).toHaveLength(2);
  });
  it('splits unequal-density lines around a one-pixel bridge', () => {
    const rows = new Int32Array(52);
    for (let y = 2; y < 21; y++) rows[y] = 200;
    rows[21] = 2;
    for (let y = 22; y < 37; y++) rows[y] = 16;
    expect(TiltedLineSplitter.findValleySplitRows(rows, rows.length)).toHaveLength(2);
  });
  it('keeps a single line with a shallow mid-stroke dip as one band', () => {
    const rows = new Int32Array(40);
    for (let y = 6; y < 34; y++) rows[y] = 24;
    for (let y = 18; y < 22; y++) rows[y] = 8;
    expect(TiltedLineSplitter.findValleySplitRows(rows, rows.length)).toEqual([]);
  });
  it('splits inverted white text tilted +6°', () => {
    const img = makeBlock(2, 6, false);
    expect(TiltedLineSplitter.splitTiltedLines(img, whole(img), 100, false, img.width, img.height)).toHaveLength(2);
  });
  it('does not split a single horizontal line', () => {
    const rows = new Int32Array(44).fill(0);
    for (let y=10;y<30;y++) rows[y]=25;
    expect(TiltedLineSplitter.findValleySplitRows(rows,44)).toEqual([]);
    const img = makeBlock(1,0);
    expect(TiltedLineSplitter.splitTiltedLines(img,whole(img),100,true,img.width,img.height)).toBeNull();
  });
  it('does not promote fragmented noisy projections into micro-bands', () => {
    const img = makeBlock(1, 14);
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      if ((x * 13 + y * 7) % 31 === 0) img.data[(y * img.width + x) * 4] = 20;
    }
    const result = TiltedLineSplitter.splitTiltedLines(img, whole(img), 100, true, img.width, img.height);
    expect(result === null || result.length < 2).toBe(true);
  });
  it('keeps split quads right-side-up with a nonzero crop origin', () => {
    const img = makeBlock(2, 8);
    const origin = { x: 120, y: 340 };
    const lines = TiltedLineSplitter.splitTiltedLines(img, { ...whole(img), ...origin }, 100, true, 400, 700)!;
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      const localQuad = line.quad!.map(([x, y]) => [x - origin.x, y - origin.y]) as [number,number][];
      const warped = PolygonDeskew.warpQuadToHorizontal(img, localQuad as any)!;
      const darkRows = Array.from({ length: warped.height }, (_, y) => {
        let count = 0;
        for (let x = 0; x < warped.width; x++) if (warped.data[(y * warped.width + x) * 4] < 100) count++;
        return count;
      });
      expect(darkRows.filter(n => n > 0).length).toBeGreaterThan(4);
    }
  });
  it('preserves input angle and emits quads on standard multi-band segmentation', () => {
    const width = 120, height = 70;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) data.set([255,255,255,255], i * 4);
    for (const top of [8, 40]) for (let y = top; y < top + 14; y++) for (let x = 20; x < 100; x++) data.set([10,10,10,255], (y * width + x) * 4);
    const ctx = { getImageData: () => ({ data }) } as any;
    const boxes = LineSegmenter.segmentLines(ctx, { x: 0, y: 0, width, height, confidence: 0.9, angleDeg: -6 }, width, height);
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    for (const box of boxes) { expect(box.angleDeg).toBe(-6); expect(box.quad).toHaveLength(4); }
  });
  it('splits a compact 220×30 two-line box with 9px bands', () => {
    const width = 220, height = 30;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) data.set([255, 255, 255, 255], i * 4);
    for (const [y0, y1] of [[4, 13], [15, 24]]) {
      for (let y = y0; y < y1; y++) for (let x = 8; x < width - 8; x++) data.set([20, 20, 20, 255], (y * width + x) * 4);
    }
    const ctx = { getImageData: () => ({ data }) } as any;
    const boxes = LineSegmenter.segmentLines(ctx, { x: 0, y: 0, width, height, confidence: 0.9 }, width, height);
    expect(boxes).toHaveLength(2);
    expect(boxes.some(box => box.height > 9)).toBe(true);
  });
  it('keeps compact bands separated by one blank row non-overlapping', () => {
    const width = 220, height = 24;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) data.set([255, 255, 255, 255], i * 4);
    for (const [y0, y1] of [[2, 11], [12, 21]]) {
      for (let y = y0; y < y1; y++) for (let x = 8; x < width - 8; x++) data.set([20, 20, 20, 255], (y * width + x) * 4);
    }
    const ctx = { getImageData: () => ({ data }) } as any;
    const parts = LineSegmenter.segmentLines(ctx, { x: 0, y: 0, width, height, confidence: 0.9 }, width, height);
    expect(parts).toHaveLength(2);
    expect(parts[0].y + parts[0].height).toBeLessThanOrEqual(parts[1].y);
  });

  it('keeps all four distinct parallel tilted quads during overlap suppression', () => {
    const img = makeBlock(4, 6);
    const lines = TiltedLineSplitter.splitTiltedLines(img, whole(img), 100, true, img.width, img.height, 6)!;
    expect(lines).toHaveLength(4);
    expect(ComicDetEngine.suppressOverlappingBoxes(lines)).toHaveLength(4);
  });
  it('preserves each split line quad when the source box has a larger parent quad', () => {
    const img = makeBlock(4, 7);
    const parent = {
      ...whole(img), confidence: 0.9, kind: 'dialogue' as const,
      quad: [[0, 0], [img.width - 1, 0], [img.width - 1, img.height - 1], [0, img.height - 1]] as [number, number][]
    };
    const ctx = { getImageData: () => img } as any;
    const parts = LineSegmenter.segmentLines(ctx, parent, img.width, img.height);
    expect(parts).toHaveLength(4);
    const parentVSpan = Math.max(...parent.quad.map(p => p[1])) - Math.min(...parent.quad.map(p => p[1]));
    for (const part of parts) {
      expect(part.quad).toHaveLength(4);
      const partVSpan = Math.max(...part.quad!.map(p => p[1])) - Math.min(...part.quad!.map(p => p[1]));
      expect(partVSpan).toBeLessThan(parentVSpan);
    }
    expect(ComicDetEngine.suppressOverlappingBoxes(parts)).toHaveLength(4);
  });

  it('merges narrow tokens with compatible tilt and rejects incompatible tilt', () => {
    const base = { y:20,height:26,confidence:0.9,kind:'dialogue' as const };
    const merged = PaddleDetEngine.mergeHorizontalBoxes([
      {...base,x:10,width:14,angleDeg:-6}, {...base,x:50,width:64,angleDeg:-6}
    ],300);
    expect(merged).toHaveLength(1);
    expect(merged[0].angleDeg).toBe(-6);
    expect(merged[0].quad).toHaveLength(4);
    const rejected = PaddleDetEngine.mergeHorizontalBoxes([
      {...base,x:10,width:40,angleDeg:-8}, {...base,x:55,width:60,angleDeg:8}
    ],300);
    expect(rejected).toHaveLength(2);
  });
  it('merges a horizontal I with a tilted word into a valid rectifiable quad', () => {
    const base = { y: 20, height: 26, confidence: 0.9, kind: 'dialogue' as const };
    const merged = PaddleDetEngine.mergeHorizontalBoxes([
      { ...base, x: 10, width: 14, angleDeg: 0 }, { ...base, x: 30, width: 80, angleDeg: -6 }
    ], 300);
    expect(merged).toHaveLength(1);
    expect(Math.abs(merged[0].angleDeg!)).toBeGreaterThanOrEqual(5);
    const quad = merged[0].quad!;
    expect(quad).toHaveLength(4);
    for (const [x, y] of quad) {
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(300);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThan(100);
    }
    const [tl, tr, br, bl] = quad;
    expect(tl[0]).toBeLessThan(tr[0]);
    expect(bl[0]).toBeLessThan(br[0]);
    expect(tl[1]).toBeLessThan(bl[1]);
    expect(tr[1]).toBeLessThan(br[1]);
    expect((tl[1] + tr[1]) / 2).toBeLessThan((bl[1] + br[1]) / 2);
    expect((tl[0] + bl[0]) / 2).toBeLessThan((tr[0] + br[0]) / 2);
    expect(Math.hypot(tr[0] - tl[0], tr[1] - tl[1])).toBeGreaterThan(Math.hypot(bl[0] - tl[0], bl[1] - tl[1]));
    expect(tl[0]).toBeLessThan(br[0]);
    expect(bl[0]).toBeLessThan(tr[0]);

    const width = 140, height = 100;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) data.set([255, 255, 255, 255], i * 4);
    for (let y = 23; y < 43; y++) for (let x = 12; x < 108; x++) data.set([20, 20, 20, 255], (y * width + x) * 4);
    const warped = PolygonDeskew.warpQuadToHorizontal({ data, width, height }, quad);
    expect(warped).not.toBeNull();
    expect(warped!.width).toBeGreaterThan(4);
    expect(warped!.height).toBeGreaterThan(4);
  });
});
