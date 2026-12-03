import { PixelRegion } from './color-sampler';
import { BoundingBox } from '../shared/types';

export interface InkBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export function computeClampedVerticalCrop(
  box: BoundingBox,
  padY: number,
  boxes: readonly BoundingBox[],
  canvasHeight: number
): { readTop: number; readBot: number; synthPadT: number; synthPadB: number } {
  const { y: by, height: bh0 } = box;
  const isHorizontal = box.width >= bh0 && Math.abs(box.angleDeg ?? 0) < 5;
  const desiredPadY = isHorizontal && bh0 <= 14 ? Math.max(padY, 4) : padY;
  let nearestAbove = -Infinity;
  let nearestBelow = Infinity;

  for (const other of boxes) {
    if (
      other === box ||
      (other.x === box.x && other.y === box.y && other.width === box.width && other.height === box.height) ||
      Math.abs(other.angleDeg ?? 0) >= 5
    ) continue;
    const xOverlap = Math.max(0, Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x));
    if (xOverlap < Math.min(box.width, other.width) * 0.25) continue;

    const otherBottom = other.y + other.height;
    if (otherBottom <= by + 2 && otherBottom > nearestAbove) nearestAbove = otherBottom;
    if (other.y >= by + bh0 - 2 && other.y < nearestBelow) nearestBelow = other.y;
  }

  const readTop = Math.max(0, nearestAbove > -Infinity
    ? Math.max(by - desiredPadY, Math.floor((nearestAbove + by) / 2))
    : by - desiredPadY);
  const readBot = Math.min(canvasHeight, nearestBelow < Infinity
    ? Math.min(by + bh0 + desiredPadY, Math.ceil((by + bh0 + nearestBelow) / 2))
    : by + bh0 + desiredPadY);

  return {
    readTop,
    readBot,
    synthPadT: Math.max(0, desiredPadY - (by - readTop)),
    synthPadB: Math.max(0, desiredPadY - (readBot - (by + bh0)))
  };
}

interface OtsuResult {
  otsuT: number;
  textIsDark: boolean;
  bgMean: number;
  lumas: Uint8Array;
  hist: Int32Array;
}

/**
 * Pure pixel-level helpers for preparing OCR recognition crops:
 * Otsu background/ink separation, horizontal/vertical ink-bound tightening,
 * border-wall masking in added padding, and halftone despeckle cleaning.
 */
export class RecCropCleaner {
  private static analyzeOtsu(img: PixelRegion): OtsuResult {
    const data = img.data;
    const total = img.width * img.height;
    const lumas = new Uint8Array(total);
    const hist = new Int32Array(256);

    for (let i = 0; i < total; i++) {
      const p = i * 4;
      const li = ((data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000) | 0;
      lumas[i] = li;
      hist[li]++;
    }

    let sumAll = 0;
    for (let t = 0; t < 256; t++) sumAll += t * hist[t];
    let sumB = 0;
    let wB = 0;
    let maxVar = -1;
    let bestStart = 128;
    let bestEnd = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sumAll - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > maxVar + 1e-6) {
        maxVar = v;
        bestStart = t;
        bestEnd = t;
      } else if (Math.abs(v - maxVar) <= 1e-6) {
        bestEnd = t;
      }
    }
    const otsuT = (bestStart + bestEnd) >> 1;

    let below = 0;
    for (let t = 0; t <= otsuT; t++) below += hist[t];
    const textIsDark = below <= total / 2;

    let bgSum = 0;
    let bgCount = 0;
    for (let i = 0; i < total; i++) {
      const isText = textIsDark ? lumas[i] <= otsuT : lumas[i] > otsuT;
      if (!isText) {
        bgSum += lumas[i];
        bgCount++;
      }
    }

    return {
      otsuT,
      textIsDark,
      bgMean: bgCount > 0 ? bgSum / bgCount : 255,
      lumas,
      hist
    };
  }

  /**
   * Computes background luma standard deviation on the uncleaned crop
   * so downstream confidence gating knows whether the line sits on flat
   * bubble paper or textured art/foliage.
   */
  public static measureBgLumaStd(img: PixelRegion): number {
    const total = img.width * img.height;
    if (total === 0 || img.data.length < total * 4) return 0;
    const { otsuT, textIsDark, lumas } = this.analyzeOtsu(img);
    let lSum = 0;
    let lSq = 0;
    let bgCount = 0;
    for (let i = 0; i < total; i++) {
      const isText = textIsDark ? lumas[i] <= otsuT : lumas[i] > otsuT;
      if (isText) continue;
      lSum += lumas[i];
      lSq += lumas[i] * lumas[i];
      bgCount++;
    }
    if (bgCount === 0) return 0;
    const mean = lSum / bgCount;
    return Math.sqrt(Math.max(0, lSq / bgCount - mean * mean));
  }

  /**
   * Extends a page-edge-clipped crop (e.g. y=0 top-sliced line) by clamping
   * and replicating edge rows/columns into the clipped margin so sliced stems
   * aren't severed by artificial white borders while keeping symmetric padding.
   */
  public static padClippedImageData(
    src: PixelRegion,
    padL: number,
    padT: number,
    padR: number,
    padB: number
  ): { data: Uint8ClampedArray; width: number; height: number } {
    const sw = src.width;
    const sh = src.height;
    const dw = sw + padL + padR;
    const dh = sh + padT + padB;
    const out = new Uint8ClampedArray(dw * dh * 4);
    for (let y = 0; y < dh; y++) {
      const sy = Math.max(0, Math.min(sh - 1, y - padT));
      for (let x = 0; x < dw; x++) {
        const sx = Math.max(0, Math.min(sw - 1, x - padL));
        const sp = (sy * sw + sx) * 4;
        const dp = (y * dw + x) * 4;
        out[dp] = src.data[sp];
        out[dp + 1] = src.data[sp + 1];
        out[dp + 2] = src.data[sp + 2];
        out[dp + 3] = src.data[sp + 3];
      }
    }
    return { data: out, width: dw, height: dh };
  }

  /**
   * Finds the tight bounding box of actual glyph ink inside a detected line box.
   * Strips wide horizontal bubble margins so PP-OCRv4 rec isn't fed 50-100px
   * of empty whitespace on either side of short words like "HOME." or "HERE.".
   */
  public static findInkBounds(img: PixelRegion): InkBounds | null {
    const w = img.width;
    const h = img.height;
    if (w < 12 || h < 8 || img.data.length < w * h * 4) return null;

    const { otsuT, textIsDark, bgMean, lumas } = this.analyzeOtsu(img);
    if (otsuT < 20 || otsuT > 235) return null;

    const colCnt = new Int32Array(w);
    const rowCnt = new Int32Array(h);
    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const l = lumas[rowOff + x];
        const isInk = textIsDark
          ? l <= otsuT && bgMean - l > 40
          : l > otsuT && l - bgMean > 40;
        if (isInk) {
          colCnt[x]++;
          rowCnt[y]++;
        }
      }
    }

    let minX = w;
    let maxX = -1;
    for (let x = 0; x < w; x++) {
      if (colCnt[x] >= 2) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }

    let minY = h;
    let maxY = -1;
    for (let y = 0; y < h; y++) {
      if (rowCnt[y] >= 2) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }

    if (maxX <= minX + 6 || maxY <= minY + 4) return null;
    return { minX, maxX, minY, maxY };
  }

  public static tightenToInkBounds(img: PixelRegion, padX: number, padY: number): PixelRegion | null {
    const bounds = this.findInkBounds(img); if (!bounds) return null;
    const inkH = bounds.maxY - bounds.minY + 1; if (inkH >= img.height * 0.85) return null;
    const px = Math.max(0, Math.floor(padX)), py = Math.max(0, Math.floor(padY)), width = bounds.maxX - bounds.minX + 1 + px * 2, height = inkH + py * 2, data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0; y < inkH; y++) data.set(img.data.subarray(((bounds.minY + y) * img.width + bounds.minX) * 4, ((bounds.minY + y) * img.width + bounds.maxX + 1) * 4), ((y + py) * width + px) * 4);
    return { data, width, height };
  }
  /**
   * Repaints tall border-connected wall segments that fall strictly inside the
   * left/right added padding strips (never touching interior glyph bounds or
   * top/bottom glyph ascenders/descenders).
   */
  public static maskBorderWallsInPadding(
    img: PixelRegion,
    padL: number,
    padR: number
  ): void {
    const w = img.width;
    const h = img.height;
    const data = img.data;
    if (w < 12 || h < 8 || data.length < w * h * 4) return;

    const safeL = Math.max(0, Math.min(w - 1, padL - 2));
    const safeR = Math.max(safeL + 1, Math.min(w, w - Math.max(0, padR - 2)));
    if (safeL === 0 && safeR === w) return;

    const { otsuT, textIsDark, lumas } = this.analyzeOtsu(img);
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let lSum = 0;
    let bgCount = 0;
    const total = w * h;
    for (let i = 0; i < total; i++) {
      const isText = textIsDark ? lumas[i] <= otsuT : lumas[i] > otsuT;
      if (isText) continue;
      const p = i * 4;
      rSum += data[p];
      gSum += data[p + 1];
      bSum += data[p + 2];
      lSum += lumas[i];
      bgCount++;
    }
    if (bgCount === 0) return;

    const bgR = Math.round(rSum / bgCount);
    const bgG = Math.round(gSum / bgCount);
    const bgB = Math.round(bSum / bgCount);
    const bgL = lSum / bgCount;

    const clearEdgeStrip = (xStart: number, xEnd: number) => {
      for (let x = xStart; x < xEnd; x++) {
        let darkCount = 0;
        for (let y = 0; y < h; y++) {
          if (Math.abs(lumas[y * w + x] - bgL) > 45) darkCount++;
        }
        // Only repaint columns that look like a continuous vertical bubble wall
        if (darkCount >= h * 0.65) {
          for (let y = 0; y < h; y++) {
            const p = (y * w + x) * 4;
            data[p] = bgR;
            data[p + 1] = bgG;
            data[p + 2] = bgB;
          }
        }
      }
    };

    if (safeL > 0) clearEdgeStrip(0, safeL);
    if (safeR < w) clearEdgeStrip(safeR, w);
  }

  /**
   * Otsu-binarizes a crop and repaints every background pixel with the mean
   * background color when background variance is high (screentone/art noise).
   * Preserves thin 1px glyph tips (requires >= 2 neighbors rather than 3).
   */
  public static cleanCropToMask(img: PixelRegion): boolean {
    const data = img.data;
    const w = img.width;
    const h = img.height;
    const total = w * h;
    if (total === 0 || data.length < total * 4) return false;

    const { otsuT, textIsDark, lumas, hist } = this.analyzeOtsu(img);

    let below = 0;
    for (let t = 0; t <= otsuT; t++) below += hist[t];
    if (otsuT < 20 || otsuT > 235) return false;
    const minority = Math.min(below, total - below);

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let lSum = 0;
    let lSq = 0;
    let bgCount = 0;
    for (let i = 0; i < total; i++) {
      const isText = textIsDark ? lumas[i] <= otsuT : lumas[i] > otsuT;
      if (isText) continue;
      const p = i * 4;
      rSum += data[p];
      gSum += data[p + 1];
      bSum += data[p + 2];
      lSum += lumas[i];
      lSq += lumas[i] * lumas[i];
      bgCount++;
    }
    if (bgCount === 0) return false;

    const bgLumaStd = Math.sqrt(Math.max(0, lSq / bgCount - (lSum / bgCount) ** 2));
    if (this.isDarkInkInWhiteHalo(img, lumas)) return true;
    if (minority < total * 0.02 || minority > total * 0.45) return false;
    if (bgLumaStd <= 30) return false;

    const bgR = rSum / bgCount;
    const bgG = gSum / bgCount;
    const bgB = bSum / bgCount;

    const textMask = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      textMask[i] = (textIsDark ? lumas[i] <= otsuT : lumas[i] > otsuT) ? 1 : 0;
    }

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (textMask[i]) {
          let n = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const nx = x + dx;
              const ny = y + dy;
              if (nx >= 0 && nx < w && ny >= 0 && ny < h && textMask[ny * w + nx]) n++;
            }
          }
          if (n >= 2) continue;
        }
        const p = i * 4;
        data[p] = bgR;
        data[p + 1] = bgG;
        data[p + 2] = bgB;
      }
    }
    return false;
  }

  private static isDarkInkInWhiteHalo(img: PixelRegion, lumas: Uint8Array): boolean {
    const { width: w, height: h, data } = img;
    const ringCounts = new Int32Array(256);
    let ringCount = 0;
    let whiteHaloCount = 0;
    const total = w * h;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (x < 2 || x >= w - 2 || y < 2 || y >= h - 2) {
          ringCounts[lumas[i]]++;
          ringCount++;
        }
        if (lumas[i] >= 195) whiteHaloCount++;
      }
    }

    if (ringCount === 0 || whiteHaloCount < total * 0.05) return false;
    const lowerMid = (ringCount - 1) >> 1;
    const upperMid = ringCount >> 1;
    let lower = 0;
    let upper = 0;
    let lowerSet = false;
    let cumulative = 0;
    for (let value = 0; value < ringCounts.length; value++) {
      cumulative += ringCounts[value];
      if (cumulative > lowerMid && !lowerSet) {
        lower = value;
        lowerSet = true;
      }
      if (cumulative > upperMid) {
        upper = value;
        break;
      }
    }
    const ringMedian = (lower + upper) / 2;
    if (ringMedian >= 190) return false;

    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    const enqueue = (i: number) => {
      if (visited[i] || lumas[i] >= 195) return;
      visited[i] = 1;
      queue[tail++] = i;
    };

    for (let y = 0; y < h; y++) {
      enqueue(y * w);
      if (w > 1) enqueue(y * w + w - 1);
    }
    for (let x = 1; x < w - 1; x++) {
      enqueue(x);
      if (h > 1) enqueue((h - 1) * w + x);
    }

    while (head < tail) {
      const i = queue[head++];
      const x = i % w;
      const y = (i / w) | 0;
      if (x > 0) enqueue(i - 1);
      if (x + 1 < w) enqueue(i + 1);
      if (y > 0) enqueue(i - w);
      if (y + 1 < h) enqueue(i + w);
    }

    const enclosed = new Uint8Array(total);
    let enclosedDarkCount = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!visited[i] && lumas[i] <= 85) {
          enclosed[i] = 1;
          enclosedDarkCount++;
        }
      }
    }
    if (enclosedDarkCount < total * 0.025 || enclosedDarkCount < whiteHaloCount * 0.25) return false;

    const keep = new Uint8Array(total);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (visited[i] || lumas[i] >= 190) continue;
        let hasEnclosedNeighbor = false;
        for (let dy = -1; dy <= 1 && !hasEnclosedNeighbor; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && nx < w && ny >= 0 && ny < h && enclosed[ny * w + nx]) {
              hasEnclosedNeighbor = true;
              break;
            }
          }
        }
        if (hasEnclosedNeighbor) keep[i] = 1;
      }
    }

    for (let i = 0; i < total; i++) {
      const p = i * 4;
      if (keep[i]) continue;
      data[p] = 255;
      data[p + 1] = 255;
      data[p + 2] = 255;
      data[p + 3] = 255;
    }
    return true;
  }
}
