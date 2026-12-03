import { ErasePatch } from '../shared/types';
import { computeCurvedBorderShield, InnerTextRect } from './border-shield';
import {
  buildDarkProximityMask,
  fillEnclosedBrightCores,
  filterMask,
  resolveInnerLocalBg
} from './erase-mask-utils';
import { InpaintSolver } from './inpaint-solver';
import { PolygonDeskew } from './polygon-deskew';
import {
  buildSiblingMask,
  evaluateFlatRing,
  evaluatePlaneRing,
  extractDarkBgFuchidoriMask,
  refineFuchidoriMask
} from './fuchidori-mask';
import { PlaneFitFill } from './plane-fit-fill';
import { StructureInpaint } from './structure-inpaint';

export type { InnerTextRect };

export interface ErasePatchDbg extends ErasePatch {
  dbg?: { path: string; risky?: number; std?: number; guided?: boolean; tmMax?: number; coversLineInk?: boolean; ringOutlierRatio?: number; structureBridges?: number };
}

/**
 * EraseMasker: Clean-room stroke-level text eraser combining localized Otsu
 * binarization inside the text bounding region, border-stroke exclusion,
 * circular disk halo dilation (3..5px to swallow anti-aliased fringes and
 * artist outlines), and Telea Fast Marching Method (FMM) inpainting.
 */
export class EraseMasker {
  public static buildPatch(
    img: ImageData,
    x: number,
    y: number,
    bgHex?: string,
    textMap?: Float32Array,
    textMapW?: number,
    localQuad?: [number, number][],
    innerRect?: InnerTextRect,
    siblingBoxes?: InnerTextRect[]
  ): ErasePatchDbg | null {
    const w = img.width;
    const h = img.height;
    const total = w * h;
    if (total < 16) return null;
    const data = img.data;

    // 1. Luminance buffer & Otsu threshold computed strictly over the inner text box
    const lumas = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      const p = i * 4;
      lumas[i] = ((data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000) | 0;
    }

    const rx0 = innerRect ? Math.max(0, Math.min(w - 1, innerRect.x0)) : 0;
    const ry0 = innerRect ? Math.max(0, Math.min(h - 1, innerRect.y0)) : 0;
    const rx1 = innerRect ? Math.max(rx0 + 1, Math.min(w, innerRect.x1)) : w;
    const ry1 = innerRect ? Math.max(ry0 + 1, Math.min(h, innerRect.y1)) : h;
    const boxH = Math.max(8, ry1 - ry0);

    const hist = new Int32Array(256);
    let boxTotal = 0;
    for (let yy = ry0; yy < ry1; yy++) {
      for (let xx = rx0; xx < rx1; xx++) {
        hist[lumas[yy * w + xx]]++;
        boxTotal++;
      }
    }
    if (boxTotal < 8) return null;

    let sumAll = 0;
    for (let t = 0; t < 256; t++) sumAll += t * hist[t];
    let sumB = 0;
    let wB = 0;
    let maxVar = -1;
    let otsuT = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = boxTotal - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sumAll - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > maxVar) {
        maxVar = v;
        otsuT = t;
      }
    }

    // 2. Determine text region (`inside`) and background polarity
    const tm = new Float32Array(total);
    let tmMax = 0;
    let mapCoverage = 0;
    if (textMap && textMapW) {
      for (let i = 0; i < total; i++) {
        const gy = y + ((i / w) | 0);
        const gx = x + (i % w);
        const v = textMap[gy * textMapW + gx] || 0;
        tm[i] = v;
        if (v > tmMax) tmMax = v;
        if (v > 0.25) mapCoverage++;
      }
    }
    const guidedActive = mapCoverage > total * 0.01;

    const inside = new Uint8Array(total);
    if (innerRect) {
      // Inner text box is explicitly known (crop has +12px clean context padding):
      // cover the full inner text box so word-end letters missed by shrunk DBNet
      // centerlines are NEVER left behind!
      for (let yy = ry0; yy < ry1; yy++) {
        inside.fill(1, yy * w + rx0, yy * w + rx1);
      }
    } else if (guidedActive) {
      const mapExpand = Math.max(4, Math.min(10, Math.round(h * 0.16)));
      for (let i = 0; i < total; i++) inside[i] = tm[i] > 0.10 ? 1 : 0;
      EraseMasker.dilateBox(inside, w, h, mapExpand);
    } else {
      inside.fill(1);
    }

    // Sample local background luma: when innerRect is known, use dominant mode inside innerRect
    // (with fuchidori halo/fill protection) so bloated boxes never hijack localBg; otherwise sample surround.
    const bgRgb = EraseMasker.hexToRgb(bgHex);
    const nearDark = innerRect ? buildDarkProximityMask(lumas, w, h, 75, 5) : undefined;
    let localBg: number;
    if (innerRect && nearDark) {
      localBg = resolveInnerLocalBg(lumas, nearDark, w, h, rx0, ry0, rx1, ry1);
    } else {
      const bgSamples: number[] = [];
      for (let yy = ry0; yy < ry1; yy++) {
        for (let xx = rx0; xx < rx1; xx++) {
          if (yy === ry0 || yy === ry1 - 1 || xx === rx0 || xx === rx1 - 1) {
            bgSamples.push(lumas[yy * w + xx]);
          }
        }
      }
      bgSamples.sort((a, b) => a - b);
      localBg = bgSamples.length > 8
        ? bgSamples[(bgSamples.length * 0.6) | 0]
        : bgRgb
          ? (bgRgb[0] * 299 + bgRgb[1] * 587 + bgRgb[2] * 114) / 1000
          : 240;
    }
    const isBgLight = localBg > 127;

    // 3. Identify continuous bubble/panel border strokes connected to the outer crop boundary
    // AND build a per-row/per-col wall-bounded `inside` mask so trailing letters inside
    // curved/slanted bubbles are caught without ever crossing a bubble border!
    const { shield: borderShield, rowWallLeft, rowWallRight, colWallTop, colWallBot } =
      computeCurvedBorderShield(lumas, tm, localBg, w, h, innerRect, nearDark);

    if (innerRect) {
      inside.fill(0);
      for (let yy = ry0; yy < ry1; yy++) {
        const effX0 = Math.max(rowWallLeft[yy] + 1, Math.max(0, rx0 - 5));
        const effX1 = Math.min(rowWallRight[yy], Math.min(w, rx1 + 6));
        for (let xx = effX0; xx < effX1; xx++) {
          const i = yy * w + xx;
          if (yy > colWallTop[xx] && yy < colWallBot[xx] && !borderShield[i]) inside[i] = 1;
        }
      }
      if (!EraseMasker.hasAny(inside)) {
        for (let yy = ry0; yy < ry1; yy++) {
          for (let xx = rx0; xx < rx1; xx++) {
            const i = yy * w + xx;
            if (!borderShield[i] && xx > rowWallLeft[yy] && xx < rowWallRight[yy] && yy > colWallTop[xx] && yy < colWallBot[xx]) inside[i] = 1;
          }
        }
      }
    }

    if (localQuad && localQuad.length === 4) {
      const unit = (a: [number, number], b: [number, number], fallback: [number, number]): [number, number] => {
        const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
        return len > 1e-6 ? [dx / len, dy / len] : fallback;
      };
      const u = unit(localQuad[0], localQuad[1], [1, 0]);
      const v = unit(localQuad[0], localQuad[3], [0, 1]);
      const offsets: [number, number][] = [
        [-u[0] - v[0], -u[1] - v[1]],
        [u[0] - v[0], u[1] - v[1]],
        [u[0] + v[0], u[1] + v[1]],
        [-u[0] + v[0], -u[1] + v[1]]
      ];
      const expandedQuad = localQuad.map(([qx, qy], i) => [qx + offsets[i][0] * 4, qy + offsets[i][1] * 4] as [number, number]);
      for (let i = 0; i < total; i++) {
        if (inside[i] && !PolygonDeskew.pointInQuad(i % w, (i / w) | 0, expandedQuad)) inside[i] = 0;
      }
    }

    // 4. Extract raw glyph strokes strictly inside `inside` and outside `borderShield`
    const raw = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      if (!inside[i] || borderShield[i]) continue;
      const l = lumas[i];
      const byOtsu = isBgLight
        ? l <= Math.min(localBg - 18, Math.max(otsuT, localBg - 28))
        : l >= Math.max(localBg + 18, Math.min(otsuT + 1, localBg + 28));
      if (byOtsu || Math.abs(l - localBg) > 26) raw[i] = 1;
    }

    if (innerRect) {
      fillEnclosedBrightCores(raw, lumas, localBg, otsuT, inside, borderShield, w, h);
      EraseMasker.completeClippedStrokes(
        raw, lumas, localBg, otsuT, isBgLight, w, h, rx0, ry0, rx1, ry1, boxH,
        borderShield, rowWallLeft, rowWallRight, colWallTop, colWallBot, nearDark
      );
    }

    const darkBgFuchidoriMask = innerRect && localBg <= 135
      ? extractDarkBgFuchidoriMask(lumas, localBg, innerRect, w, h, boxH)
      : null;
    const filtered = filterMask(raw, w, h, total, true) ?? (EraseMasker.hasAny(raw) ? raw : null);
    if (!filtered && !darkBgFuchidoriMask) return null;
    const refined = darkBgFuchidoriMask
      ? { mask: darkBgFuchidoriMask, isFuchidori: true }
      : refineFuchidoriMask(filtered!, lumas, localBg, isBgLight, inside, borderShield, w, h, boxH);
    const mask = refined.mask;

    // 5. Circular disk dilation (radius 3..5px) swallows 100% of anti-aliased grey
    // fringes AND artist white/black halos (`fuchidori`), blocked by `borderShield`
    const dilRadius = Math.max(3, InpaintSolver.computeDilationRadius(boxH));
    const dil = EraseMasker.dilateDisk(mask, w, h, refined.isFuchidori ? Math.min(2, dilRadius) : dilRadius);
    // Clip `dil` strictly inside per-row/per-col wall bounds and outside `borderShield`
    if (!darkBgFuchidoriMask) {
      for (let yy = 0; yy < h; yy++) {
        const wl = rowWallLeft[yy], wr = rowWallRight[yy];
        for (let xx = 0; xx < w; xx++) {
          const i = yy * w + xx;
          if (borderShield[i] || xx <= wl || xx >= wr || yy <= colWallTop[xx] || yy >= colWallBot[xx]) dil[i] = 0;
        }
      }
    }
    if (!EraseMasker.hasAny(dil)) return null;

    // 6. Check immediate surround ring (`dil + 3px`) for uniform flat paper:
    // filter out border/neighbor-line ink outliers (`|luma - localBg| <= 35`) so
    // lines near a bubble wall still get spotless uniform paper fill instead of grey Telea streaks!
    const ringOuter = EraseMasker.dilateDisk(dil, w, h, 3);
    const siblingMask = buildSiblingMask(w, h, siblingBoxes, innerRect);
    const flatEval = evaluateFlatRing(data, lumas, dil, ringOuter, borderShield, { rowWallLeft, rowWallRight, colWallTop, colWallBot }, w, h, siblingMask);
    if (flatEval.flat) {
          const out = new Uint8ClampedArray(total * 4);
          const { r, g, b, std } = flatEval.flat;
          for (let i = 0; i < total; i++) {
            if (!dil[i]) continue;
            const p = i * 4;
            out[p] = r; out[p + 1] = g; out[p + 2] = b; out[p + 3] = 255;
          }
          return { x, y, width: w, height: h, pixels: out, dbg: { path: 'flat', std, guided: guidedActive, tmMax, ringOutlierRatio: flatEval.outlierRatio, structureBridges: 0 } };
    }

    const planeEval = evaluatePlaneRing(data, dil, ringOuter, borderShield, { rowWallLeft, rowWallRight, colWallTop, colWallBot }, w, h, siblingMask);
    if (planeEval) {
      const out = new Uint8ClampedArray(total * 4);
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
        const i = yy * w + xx; if (!dil[i]) continue;
        const [r, g, b] = PlaneFitFill.samplePlaneRgb(planeEval.plane, xx, yy), p = i * 4;
        out[p] = r; out[p + 1] = g; out[p + 2] = b; out[p + 3] = 255;
      }
      const maskSafe = new Uint8Array(total);
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
        const i = yy * w + xx; if (!mask[i]) continue;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = xx + dx, ny = yy + dy;
          if (nx >= 0 && nx < w && ny >= 0 && ny < h) maskSafe[ny * w + nx] = 1;
        }
      }
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
        const i = yy * w + xx;
        if (dil[i] && !maskSafe[i] && (xx === 0 || xx === w - 1 || yy === 0 || yy === h - 1 || !dil[i - 1] || !dil[i + 1] || !dil[i - w] || !dil[i + w])) out[i * 4 + 3] = 190;
      }
      return { x, y, width: w, height: h, pixels: out, dbg: { path: 'plane', std: planeEval.plane.rmse, guided: guidedActive, tmMax, ringOutlierRatio: flatEval.outlierRatio, structureBridges: 0 } };
    }
    const { pixels: inpainted, bridgeCount, usedExemplar } = StructureInpaint.inpaintWithStructure(data, mask, dil, w, h, 3, siblingMask);
    return {
      x,
      y,
      width: w,
      height: h,
      pixels: inpainted,
      dbg: { path: usedExemplar ? 'exemplar' : 'telea', guided: guidedActive, tmMax, ringOutlierRatio: flatEval.outlierRatio, structureBridges: bridgeCount }
    };
  }

  private static completeClippedStrokes(
    raw: Uint8Array,
    lumas: Uint8Array,
    localBg: number,
    otsuT: number,
    isBgLight: boolean,
    w: number,
    h: number,
    rx0: number,
    ry0: number,
    rx1: number,
    ry1: number,
    boxH: number,
    borderShield: Uint8Array,
    rowWallLeft: Int16Array,
    rowWallRight: Int16Array,
    colWallTop: Int16Array,
    colWallBot: Int16Array,
    nearDark?: Uint8Array
  ): void {
    const maxExtend = Math.min(18, Math.round(boxH * 0.75));
    if (maxExtend <= 0) return;
    const maxWidth = Math.max(8, Math.round(boxH * 2.5));
    const maxAdded = 400;
    const haloExtend = Math.min(4, maxExtend);

    const runDir = (seedY: number, isUp: boolean): void => {
      const minY = isUp ? Math.max(0, seedY - maxExtend) : seedY;
      const maxY = isUp ? seedY : Math.min(h - 1, seedY + maxExtend);
      const visited = new Uint8Array(w * h);
      const q = new Int32Array(w * h);

      for (let sx = rx0; sx < rx1; sx++) {
        const seedIdx = seedY * w + sx;
        if (!raw[seedIdx] || visited[seedIdx]) continue;
        let qh = 0, qt = 0, added = 0;
        let compMinX = sx, compMaxX = sx;
        visited[seedIdx] = 1;
        q[qt++] = seedIdx;

        while (qh < qt) {
          const ci = q[qh++];
          const cx = ci % w;
          const cy = (ci / w) | 0;

          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < minY || ny > maxY) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = cx + dx;
              if (nx < 0 || nx >= w) continue;
              const ni = ny * w + nx;
              if (visited[ni]) continue;
              if (
                borderShield[ni] ||
                nx <= rowWallLeft[ny] ||
                nx >= rowWallRight[ny] ||
                ny <= colWallTop[nx] ||
                ny >= colWallBot[nx]
              ) {
                continue;
              }
              if (ny === seedY) {
                if (!raw[ni]) continue;
              } else {
                const l = lumas[ni];
                const darkThresh = Math.min(localBg - 32, Math.max(otsuT, localBg - 48));
                const samePolarity = isBgLight ? l <= darkThresh : l >= localBg + 26;
                const isHalo = isBgLight && nearDark && nearDark[ni] &&
                  Math.abs(ny - seedY) <= haloExtend && l >= localBg + 26;
                if (!samePolarity && !isHalo) continue;
                const nextMinX = Math.min(compMinX, nx);
                const nextMaxX = Math.max(compMaxX, nx);
                if (!isHalo && (nextMaxX - nextMinX + 1 > maxWidth || added >= maxAdded)) continue;
                if (added >= maxAdded * 2) continue;
                compMinX = nextMinX;
                compMaxX = nextMaxX;
                if (!raw[ni]) {
                  raw[ni] = 1;
                  added++;
                }
              }
              visited[ni] = 1;
              q[qt++] = ni;
            }
          }
        }
      }
    };

    runDir(ry0, true);
    runDir(ry1 - 1, false);
  }

  private static dilateDisk(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
    const out = new Uint8Array(w * h);
    const r2 = radius * radius;
    for (let yy = 0; yy < h; yy++) {
      for (let xx = 0; xx < w; xx++) {
        if (!src[yy * w + xx]) continue;
        const y0 = Math.max(0, yy - radius);
        const y1 = Math.min(h - 1, yy + radius);
        const x0 = Math.max(0, xx - radius);
        const x1 = Math.min(w - 1, xx + radius);
        for (let ny = y0; ny <= y1; ny++) {
          const dy = ny - yy;
          for (let nx = x0; nx <= x1; nx++) {
            const dx = nx - xx;
            if (dx * dx + dy * dy <= r2) out[ny * w + nx] = 1;
          }
        }
      }
    }
    return out;
  }

  private static dilateBox(buf: Uint8Array, w: number, h: number, iters: number): void {
    for (let it = 0; it < iters; it++) {
      const prev = buf.slice();
      for (let yy = 0; yy < h; yy++) {
        for (let xx = 0; xx < w; xx++) {
          const i = yy * w + xx;
          if (prev[i]) continue;
          if (
            (xx > 0 && prev[i - 1]) ||
            (xx < w - 1 && prev[i + 1]) ||
            (yy > 0 && prev[i - w]) ||
            (yy < h - 1 && prev[i + w])
          ) {
            buf[i] = 1;
          }
        }
      }
    }
  }

  private static hasAny(buf: Uint8Array): boolean {
    for (let i = 0; i < buf.length; i++) if (buf[i]) return true;
    return false;
  }

  private static hexToRgb(hex?: string): [number, number, number] | null {
    if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
    return [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16)
    ];
  }
}
