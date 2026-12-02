import { BoundingBox } from '../shared/types';

export interface PagePixelBuffer {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

type PaperPolarity = 'light' | 'dark' | 'unknown';

/**
 * Detects physical speech-bubble walls (borders, panel gutters, pinched figure-8 waists,
 * or opposite-polarity backgrounds) between adjacent text lines or vertical columns.
 */
export class BubbleWallDetector {
  /** Returns true if a horizontal wall or opposite-polarity background separates boxA and boxB. */
  public static hasHorizontalWallBetween(img: PagePixelBuffer, boxA: BoundingBox, boxB: BoundingBox): boolean {
    const [topBox, botBox] = boxA.y <= boxB.y ? [boxA, boxB] : [boxB, boxA];
    const gapY0 = Math.floor(topBox.y + topBox.height);
    const gapY1 = Math.ceil(botBox.y);
    if (gapY1 - gapY0 < 4) return false;

    const shared = this.resolveSharedPaperLuma(img, topBox, botBox);
    if (typeof shared === 'boolean') return shared;

    if (gapY1 - gapY0 >= 16) {
      const unionStart = Math.max(0, Math.floor(Math.min(topBox.x, botBox.x)));
      const unionEnd = Math.min(img.width - 1, Math.ceil(Math.max(topBox.x + topBox.width, botBox.x + botBox.width)) - 1);
      if (unionEnd >= unionStart && this.hasWideGapCurve(
        img, shared.paperLuma, unionStart, unionEnd, gapY0 + 1, gapY1 - 2
      )) return true;
    }

    const span = this.computeProbeSpan(topBox.x, topBox.width, botBox.x, botBox.width, img.width);
    return span ? this.scanGapForWall(img, shared.paperLuma, shared.isLightPair, span[0], span[1], gapY0 + 1, gapY1 - 2, true) : false;
  }

  /** Wide inter-box gaps can expose figure-8 walls outside the shared text overlap. */
  private static hasWideGapCurve(
    img: PagePixelBuffer, paperLuma: number, spanStart: number, spanEnd: number, gapStart: number, gapEnd: number
  ): boolean {
    const spanLen = spanEnd - spanStart + 1;
    const g0 = Math.max(0, gapStart), g1 = Math.min(img.height - 1, gapEnd);
    const gapLen = g1 - g0 + 1;
    if (spanLen < 24 || gapLen < 1) return false;
    const mask = new Uint8Array(spanLen * gapLen);
    for (let y = g0; y <= g1; y++) for (let x = spanStart; x <= spanEnd; x++) {
      const value = this.pixelLuma(img.data, img.width, x, y);
      if (Math.abs(value - paperLuma) > 55 && value <= 115) mask[(y - g0) * spanLen + x - spanStart] = 1;
    }
    const visited = new Uint8Array(mask.length);
    const required = Math.max(24, spanLen * 0.40);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || visited[i]) continue;
      const queue = [i];
      visited[i] = 1;
      let minX = i % spanLen, maxX = minX;
      for (let qi = 0; qi < queue.length; qi++) {
        const at = queue[qi], row = Math.floor(at / spanLen), col = at % spanLen;
        minX = Math.min(minX, col); maxX = Math.max(maxX, col);
        for (let dy = -2; dy <= 2; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const ny = row + dy, nx = col + dx;
          if (ny < 0 || ny >= gapLen || nx < 0 || nx >= spanLen) continue;
          const ni = ny * spanLen + nx;
          if (mask[ni] && !visited[ni]) { visited[ni] = 1; queue.push(ni); }
        }
      }
      if (maxX - minX + 1 >= required) return true;
    }
    return false;
  }

  /** Returns true if a vertical wall or opposite-polarity background separates colA and colB. */
  public static hasVerticalWallBetween(img: PagePixelBuffer, colA: BoundingBox, colB: BoundingBox): boolean {
    const [leftCol, rightCol] = colA.x <= colB.x ? [colA, colB] : [colB, colA];
    const gapX0 = Math.floor(leftCol.x + leftCol.width);
    const gapX1 = Math.ceil(rightCol.x);
    if (gapX1 - gapX0 < 4) return false;

    const shared = this.resolveSharedPaperLuma(img, leftCol, rightCol);
    if (typeof shared === 'boolean') return shared;

    const span = this.computeProbeSpan(leftCol.y, leftCol.height, rightCol.y, rightCol.height, img.height);
    return span ? this.scanGapForWall(img, shared.paperLuma, shared.isLightPair, span[0], span[1], gapX0 + 1, gapX1 - 2, false) : false;
  }

  /** Scans gap rows (horizontal) or columns (vertical) for >=60% non-paper pixels across the probe span. */
  private static scanGapForWall(
    img: PagePixelBuffer,
    paperLuma: number,
    isLightPair: boolean,
    spanStart: number,
    spanEnd: number,
    gapStart: number,
    gapEnd: number,
    horizontal: boolean
  ): boolean {
    const spanLen = spanEnd - spanStart + 1;
    const limit = horizontal ? img.height - 1 : img.width - 1;
    const g0 = Math.max(0, gapStart);
    const g1 = Math.min(limit, gapEnd);
    const gapLen = g1 - g0 + 1;
    const strokeMask = new Uint8Array(spanLen * gapLen);
    let maxSpanCols = 0;

    for (let g = g0; g <= g1; g++) {
      let nonPaperCount = 0;
      let darkStrokeCount = 0;
      let sum = 0;
      let sumSq = 0;
      for (let s = spanStart; s <= spanEnd; s++) {
        const luma = horizontal
          ? this.pixelLuma(img.data, img.width, s, g)
          : this.pixelLuma(img.data, img.width, g, s);
        if (Math.abs(luma - paperLuma) > 45) nonPaperCount++;
        const wallStroke = Math.abs(luma - paperLuma) > 55 && (isLightPair ? luma <= 115 : luma >= 150);
        if (luma <= 110) darkStrokeCount++;
        if (wallStroke) strokeMask[(g - g0) * spanLen + (s - spanStart)] = 1;
        sum += luma;
        sumSq += luma * luma;
      }
      if (nonPaperCount / spanLen >= 0.60) {
        if (isLightPair) {
          // Clean uniform light cloud/tint rows (e.g. pale-grey cloud on white panel)
          // lack dark strokes, dark gutters, or high-variance panel art.
          const mean = sum / spanLen;
          const stddev = Math.sqrt(Math.max(0, sumSq / spanLen - mean * mean));
          if (mean >= 155 && stddev <= 25 && darkStrokeCount / spanLen < 0.15) {
            continue;
          }
        }
        return true;
      }
    }
    const visited = new Uint8Array(strokeMask.length);
    for (let i = 0; i < strokeMask.length; i++) {
      if (!strokeMask[i] || visited[i]) continue;
      const queue = [i];
      visited[i] = 1;
      let minCol = i % spanLen, maxCol = minCol;
      for (let qi = 0; qi < queue.length; qi++) {
        const at = queue[qi], row = Math.floor(at / spanLen), col = at % spanLen;
        minCol = Math.min(minCol, col); maxCol = Math.max(maxCol, col);
        for (let dy = -2; dy <= 2; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const ny = row + dy, nx = col + dx;
          if (ny < 0 || ny >= gapLen || nx < 0 || nx >= spanLen) continue;
          const ni = ny * spanLen + nx;
          if (strokeMask[ni] && !visited[ni]) { visited[ni] = 1; queue.push(ni); }
        }
      }
      maxSpanCols = Math.max(maxSpanCols, maxCol - minCol + 1);
    }
    return maxSpanCols >= 12 && maxSpanCols / spanLen >= 0.55;
  }

  /** Resolves shared paper luma; returns true for opposite polarities and false for unknown. */
  private static resolveSharedPaperLuma(
    img: PagePixelBuffer,
    boxA: BoundingBox,
    boxB: BoundingBox
  ): { paperLuma: number; isLightPair: boolean } | boolean {
    const classA = this.classifyPaper(img, boxA);
    const classB = this.classifyPaper(img, boxB);
    if (
      (classA.polarity === 'light' && classB.polarity === 'dark') ||
      (classA.polarity === 'dark' && classB.polarity === 'light')
    ) {
      return true;
    }
    if (classA.polarity === 'unknown' || classB.polarity === 'unknown') return false;
    return {
      paperLuma: (classA.paperLuma + classB.paperLuma) * 0.5,
      isLightPair: classA.polarity === 'light' && classB.polarity === 'light'
    };
  }

  /** Classifies box interior paper polarity via luma p25/p75 histogram quantiles. */
  private static classifyPaper(img: PagePixelBuffer, box: BoundingBox): { polarity: PaperPolarity; paperLuma: number } {
    const x0 = Math.max(0, Math.floor(box.x));
    const y0 = Math.max(0, Math.floor(box.y));
    const x1 = Math.min(img.width - 1, Math.ceil(box.x + box.width) - 1);
    const y1 = Math.min(img.height - 1, Math.ceil(box.y + box.height) - 1);
    if (x1 < x0 || y1 < y0) return { polarity: 'unknown', paperLuma: 128 };

    const step = (x1 - x0 + 1) * (y1 - y0 + 1) > 4000 ? 2 : 1;
    const hist = new Int32Array(256);
    let total = 0;
    for (let y = y0; y <= y1; y += step) {
      for (let x = x0; x <= x1; x += step) {
        hist[this.pixelLuma(img.data, img.width, x, y)]++;
        total++;
      }
    }
    if (total === 0) return { polarity: 'unknown', paperLuma: 128 };

    const p25Target = Math.floor((total - 1) * 0.25);
    const p50Target = Math.floor((total - 1) * 0.5);
    const p75Target = Math.floor((total - 1) * 0.75);
    let p25 = 0;
    let p50 = 128;
    let p75 = 255;
    let seen = 0;
    let foundP25 = false;
    let foundP50 = false;
    for (let l = 0; l < 256; l++) {
      seen += hist[l];
      if (!foundP25 && seen > p25Target) {
        p25 = l;
        foundP25 = true;
      }
      if (!foundP50 && seen > p50Target) {
        p50 = l;
        foundP50 = true;
      }
      if (seen > p75Target) {
        p75 = l;
        break;
      }
    }

    if (p50 >= 160 && p75 >= 195) return { polarity: 'light', paperLuma: p75 };
    if (p50 <= 95 && p25 <= 60) return { polarity: 'dark', paperLuma: p25 };
    return { polarity: 'unknown', paperLuma: p50 };
  }

  /** Computes 15%-inset overlap span (min 8px) or a 16px midpoint band when overlap < 12px. */
  private static computeProbeSpan(
    aStart: number,
    aSize: number,
    bStart: number,
    bSize: number,
    limit: number
  ): [number, number] | null {
    if (limit <= 0) return null;
    const ovStart = Math.max(aStart, bStart);
    const ovEnd = Math.min(aStart + aSize - 1, bStart + bSize - 1);
    const ovWidth = ovEnd - ovStart + 1;

    let s0: number;
    let s1: number;
    if (ovWidth < 12) {
      const mid = (aStart + aSize * 0.5 + (bStart + bSize * 0.5)) * 0.5;
      s0 = Math.round(mid - 8);
      s1 = s0 + 15;
    } else {
      const inset = Math.floor(ovWidth * 0.15);
      s0 = Math.floor(ovStart) + inset;
      s1 = Math.ceil(ovEnd) - inset;
      if (s1 - s0 + 1 < 8) {
        const mid = (ovStart + ovEnd) * 0.5;
        s0 = Math.floor(mid - 3.5);
        s1 = s0 + 7;
      }
    }

    s0 = Math.max(0, s0);
    s1 = Math.min(limit - 1, s1);
    return s1 >= s0 ? [s0, s1] : null;
  }

  private static pixelLuma(data: Uint8ClampedArray, width: number, x: number, y: number): number {
    const idx = (y * width + x) << 2;
    return (data[idx] * 77 + data[idx + 1] * 150 + data[idx + 2] * 29) >> 8;
  }
}
