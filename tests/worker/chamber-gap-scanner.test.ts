import { describe, expect, it } from 'vitest';
import { ChamberGapScanner } from '../../src/worker/chamber-gap-scanner';
import { BoundingBox } from '../../src/shared/types';

describe('ChamberGapScanner.recoverMissedLines', () => {
  it('rejects divider bridges only when a thin stroke covers 75% and touches both ends', () => {
    const call = (inkColumns: number[]) => {
      const w = 100, h = 24, lumas = new Uint8Array(w * h).fill(180);
      for (const x of inkColumns) {
        const y = 10 + Math.round(2 * Math.sin((x - 10) / 79 * Math.PI));
        lumas[y * w + x] = 10;
      }
      return (ChamberGapScanner as any).isDividerWallBridge(lumas, w, h, 0, 0, 8, 12, 10, 89, 180) as boolean;
    };
    expect(call(Array.from({ length: 40 }, (_, i) => i + 10))).toBe(false);
    expect(call(Array.from({ length: 80 }, (_, i) => i + 10))).toBe(true);
  });

  it('recovers unread text bands above and below detected lines inside the same white speech bubble', () => {
    const w = 120;
    const h = 220;
    const data = new Uint8ClampedArray(w * h * 4).fill(180); // grey outside

    // Tall narrow speech bubble x=25..95, y=15..200 with black border (15) and white paper (252)
    for (let y = 15; y <= 200; y++) {
      for (let x = 25; x <= 95; x++) {
        const border = x === 25 || x === 95 || y === 15 || y === 200;
        const v = border ? 15 : 252;
        data.set([v, v, v, 255], (y * w + x) * 4);
      }
    }

    const drawLine = (y0: number, y1: number, x0: number, x1: number) => {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x += 3) {
          data.set([12, 12, 12, 255], (y * w + x) * 4);
          data.set([12, 12, 12, 255], (y * w + x + 1) * 4);
        }
      }
    };

    // Line 1 (TOP — missed by DBNet, e.g. "Don't"): y=26..37
    drawLine(26, 37, 40, 78);
    // Line 2 (DETECTED): y=55..70
    drawLine(55, 70, 35, 85);
    // Line 3 (DETECTED): y=85..100
    drawLine(85, 100, 42, 76);
    // Line 4 (BOTTOM — missed by DBNet, touching walls like "breathing"): y=120..135
    drawLine(120, 135, 26, 94);
    // Line 5 (BOTTOM — missed by DBNet, "is ragged."): y=150..165
    drawLine(150, 165, 26, 94);

    const existing: BoundingBox[] = [
      { x: 34, y: 54, width: 52, height: 18, kind: 'dialogue' },
      { x: 40, y: 84, width: 38, height: 18, kind: 'dialogue' }
    ];

    const recovered = ChamberGapScanner.recoverMissedLines({ data, width: w, height: h }, existing);
    expect(recovered.length).toBe(3); // recovers top line + 2 bottom lines!
    expect(recovered.some((b) => b.y <= 28 && b.y + b.height >= 36)).toBe(true);
    expect(recovered.some((b) => b.y <= 122 && b.y + b.height >= 134)).toBe(true);
    expect(recovered.some((b) => b.y <= 152 && b.y + b.height >= 164)).toBe(true);
  });

  it('does not recover a curved thin figure-8 divider as a text line', () => {
    const w = 150, h = 210;
    const data = new Uint8ClampedArray(w * h * 4).fill(180);
    for (let y = 12; y <= 198; y++) for (let x = 25; x <= 125; x++) {
      const border = x === 25 || x === 125 || y === 12 || y === 198;
      const v = border ? 12 : 252;
      data.set([v, v, v, 255], (y * w + x) * 4);
    }
    // Thin, smooth divider crossing the chamber; its arc spans more than 8 rows.
    for (let x = 29; x <= 121; x++) {
      const cy = 103 + Math.round(5 * Math.sin((x - 29) / 92 * Math.PI));
      for (let y = cy; y <= cy + 2; y++) data.set([8, 8, 8, 255], (y * w + x) * 4);
    }
    const existing: BoundingBox[] = [
      { x: 48, y: 45, width: 55, height: 16, kind: 'dialogue' },
      { x: 42, y: 150, width: 68, height: 16, kind: 'dialogue' }
    ];
    const recovered = ChamberGapScanner.recoverMissedLines({ data, width: w, height: h }, existing);
    expect(recovered.some(b => b.y >= 98 && b.y <= 114)).toBe(false);
  });
});
