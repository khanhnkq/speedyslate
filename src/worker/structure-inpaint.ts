import { featherTeleaAlpha } from './erase-mask-utils';
import { InpaintSolver } from './inpaint-solver';
import { ExemplarInpaint } from './exemplar-inpaint';

interface Run { pos: number; cross: number; width: number; r: number; g: number; b: number }
interface Corridor { a: Run; b: Run; axis: boolean }

/** Reconstructs matched structural strokes over a clean Telea background. */
export class StructureInpaint {
  public static inpaintWithStructure(data: Uint8ClampedArray, mask: Uint8Array, dil: Uint8Array,
    w: number, h: number, teleaRadius = 3, siblingMask?: Uint8Array): { pixels: Uint8ClampedArray; bridgeCount: number; usedExemplar: boolean } {
    const bgData = new Uint8ClampedArray(data);
    if (siblingMask) {
      const ring = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x; if (dil[i]) { ring[i] = 1; continue; }
        for (let dy = -3; dy <= 3 && !ring[i]; dy++) for (let dx = -3; dx <= 3; dx++) {
          const nx = x + dx, ny = y + dy;
          if (dx * dx + dy * dy <= 9 && nx >= 0 && nx < w && ny >= 0 && ny < h && dil[ny * w + nx]) { ring[i] = 1; break; }
        }
      }
      const channels = [[], [], []] as number[][];
      for (let i = 0; i < w * h; i++) if (ring[i] && !dil[i] && !siblingMask[i]) {
        const p = i * 4; channels[0].push(data[p]); channels[1].push(data[p + 1]); channels[2].push(data[p + 2]);
      }
      const med = channels.map(values => { values.sort((a, b) => a - b); return values.length ? values[values.length >> 1] : 220; });
      for (let i = 0; i < w * h; i++) if (siblingMask[i] && !dil[i]) {
        const p = i * 4; bgData[p] = med[0]; bgData[p + 1] = med[1]; bgData[p + 2] = med[2];
      }
    }
    const corridors = [
      ...StructureInpaint.findCorridors(bgData, bgData, dil, w, h, false, teleaRadius),
      ...StructureInpaint.findCorridors(bgData, bgData, dil, w, h, true, teleaRadius),
    ];
    const invalidSource = new Uint8Array(w * h);
    let maskArea = 0;
    for (let i = 0; i < invalidSource.length; i++) {
      if (dil[i]) maskArea++;
      if (siblingMask?.[i] || bgData[i * 4] !== data[i * 4] || bgData[i * 4 + 1] !== data[i * 4 + 1] || bgData[i * 4 + 2] !== data[i * 4 + 2]) invalidSource[i] = 1;
    }
    let lumaSum = 0, lumaSqSum = 0, bgCount = 0;
    const nearDil = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (dil[y * w + x]) {
      for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
        if (dx * dx + dy * dy > 36) continue;
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && nx < w && ny >= 0 && ny < h) nearDil[ny * w + nx] = 1;
      }
    }
    for (let i = 0; i < nearDil.length; i++) if (nearDil[i] && !dil[i] && !invalidSource[i]) {
      const p = i * 4, lum = bgData[p] * 0.299 + bgData[p + 1] * 0.587 + bgData[p + 2] * 0.114;
      lumaSum += lum; lumaSqSum += lum * lum; bgCount++;
    }
    const bgStd = bgCount ? Math.sqrt(Math.max(0, lumaSqSum / bgCount - (lumaSum / bgCount) ** 2)) : 0;
    const exemplar = maskArea >= 48 && bgStd > 8 ? ExemplarInpaint.inpaint(bgData, dil, w, h, invalidSource) : null;
    const usedExemplar = !!exemplar?.filledByExemplar;
    const pixels = usedExemplar ? exemplar!.pixels : InpaintSolver.teleaInpaint(bgData, dil, dil, w, h, teleaRadius);
    for (const corridor of corridors) StructureInpaint.paintCorridor(pixels, dil, w, h, corridor);
    featherTeleaAlpha(pixels, mask, w, h);
    return { pixels, bridgeCount: corridors.length, usedExemplar };
  }

  /** axis=false detects top/bottom runs; axis=true detects left/right runs. */
  private static findCorridors(data: Uint8ClampedArray, bgData: Uint8ClampedArray,
    dil: Uint8Array, w: number, h: number, axis: boolean, teleaRadius: number): Corridor[] {
    const span = axis ? w : h, cross = axis ? h : w;
    const idx = (p: number, c: number): number => axis ? c * w + p : p * w + c;
    const sides: Run[][] = [];
    for (const side of [-1, 1]) {
      // Two slots per cross coordinate retain both known rings without per-pixel objects.
      const boundary = new Int16Array(cross * 2); boundary.fill(-1);
      const bgR = new Uint8Array(cross * 2), bgG = new Uint8Array(cross * 2), bgB = new Uint8Array(cross * 2);
      const strokeR = new Uint8Array(cross * 2), strokeG = new Uint8Array(cross * 2), strokeB = new Uint8Array(cross * 2);
      const strokeP = new Int16Array(cross * 2); strokeP.fill(-1);
      const bgHist = [new Int32Array(256), new Int32Array(256), new Int32Array(256)];
      let bgCount = 0;
      for (let c = 0; c < cross; c++) for (let d = 1; d <= 2; d++) {
        let edge = -1;
        if (side < 0) {
          for (let q = 0; q < span && !dil[idx(q, c)]; q++) edge = q;
          edge++;
        } else {
          for (let q = span - 1; q >= 0 && !dil[idx(q, c)]; q--) edge = q;
          edge--;
        }
        const outside = edge + side * d;
        if (edge < 0 || edge >= span || outside < 0 || outside >= span || dil[idx(outside, c)]) continue;
        const slot = c * 2 + d - 1, q = idx(outside, c) * 4;
        boundary[slot] = outside;
        bgR[slot] = data[q]; bgG[slot] = data[q + 1]; bgB[slot] = data[q + 2];
        bgHist[0][data[q]]++; bgHist[1][data[q + 1]]++; bgHist[2][data[q + 2]]++; bgCount++;
      }
      if (bgCount < 6) { sides.push([]); continue; }
      const bg = bgHist.map(hist => StructureInpaint.histMedian(hist, bgCount));
      const bgLuma = bg[0] * 0.299 + bg[1] * 0.587 + bg[2] * 0.114;
      const runs: Run[] = [];
      let active = false, sumP = 0, sumC = 0, sumR = 0, sumG = 0, sumB = 0, count = 0, lastP = -1, runC0 = 0, runC1 = 0;
      const flush = (): void => {
        if (count >= 2 && count <= 28) {
          const pos = Math.round(sumP / count), center = sumC / count;
          // Require a contiguous two-pixel outward continuation, on every sampled core column.
          let continuation = true;
          const centerColumn = Math.round(sumC / count);
          const c0 = Math.max(0, centerColumn - 1), c1 = Math.min(cross - 1, centerColumn + 1);
          for (let c = c0; c <= c1 && continuation; c++) {
            let foundCore = false;
            for (let s = 0; s < 2; s++) {
              const slot = c * 2 + s, coreP = strokeP[slot];
              if (coreP < 0) continue;
              foundCore = true;
              let previous = coreP, previousC = c;
              for (let d = 1; d <= 2; d++) {
                let matchedC = -1;
                for (let lateral = Math.max(0, previousC - 1); lateral <= Math.min(cross - 1, previousC + 1); lateral++) {
                  const outP = previous + side;
                  if (outP < 0 || outP >= span || dil[idx(outP, lateral)]) continue;
                  const q = idx(outP, lateral) * 4;
                  if (Math.hypot(data[q] - sumR / count, data[q + 1] - sumG / count, data[q + 2] - sumB / count) < 38) { matchedC = lateral; break; }
                }
                if (matchedC < 0) { continuation = false; break; }
                previous += side; previousC = matchedC;
              }
            }
            if (!foundCore && c === centerColumn) continuation = false;
          }
          const runWidth = count / 2;
          if (continuation && (runWidth > 1 || Math.abs((sumR / count * 0.299 + sumG / count * 0.587 + sumB / count * 0.114) - bgLuma) > 48)) {
            runs.push({ pos, cross: center, width: runWidth, r: sumR / count, g: sumG / count, b: sumB / count });
          }
          // Neutralize the detected endpoint and its outward Telea sampling neighborhood.
          for (let c = runC0; c <= runC1; c++) for (let s = 0; s < 2; s++) {
            const slot = c * 2 + s, p = boundary[slot];
            if (p < 0) continue;
            for (let d = 0; d <= teleaRadius; d++) {
              const outP = p + side * d;
              if (outP < 0 || outP >= span || dil[idx(outP, c)]) continue;
              const q = idx(outP, c) * 4; bgData[q] = bg[0]; bgData[q + 1] = bg[1]; bgData[q + 2] = bg[2];
            }
          }
        }
        active = false; sumP = sumC = sumR = sumG = sumB = count = 0; lastP = -1; runC0 = 0; runC1 = 0;
      };
      for (let c = 0; c < cross; c++) {
        let cLuma = 0, cCount = 0, cP = -1, cR = 0, cG = 0, cB = 0;
        for (let s = 0; s < 2; s++) {
          const slot = c * 2 + s, p = boundary[slot];
          if (p < 0) continue;
          const q = idx(p, c) * 4;
          cLuma += (data[q] * 299 + data[q + 1] * 587 + data[q + 2] * 114) / 1000;
          cR += data[q]; cG += data[q + 1]; cB += data[q + 2]; cP = p; cCount++;
          strokeP[slot] = p; strokeR[slot] = data[q]; strokeG[slot] = data[q + 1]; strokeB[slot] = data[q + 2];
        }
        if (!cCount || Math.abs(cLuma / cCount - bgLuma) <= 32) { flush(); continue; }
        if (active && (c - lastP > 2 || Math.abs(cP - sumP / count) > 2)) flush();
        if (!active) { active = true; runC0 = c; }
        runC1 = c;
        sumP += cP * cCount; sumC += c * cCount; sumR += cR; sumG += cG; sumB += cB; count += cCount; lastP = c;
      }
      flush(); sides.push(runs);
    }
    const [negative, positive] = sides, used = new Uint8Array(positive.length), matched: Corridor[] = [];
    let start = 0;
    for (const a of negative) {
      const maxDx = Math.max(0, (span - a.pos) * 0.55);
      while (start < positive.length && positive[start].cross < a.cross - maxDx) start++;
      let best = -1, bestScore = Infinity;
      for (let j = start; j < positive.length && positive[j].cross <= a.cross + maxDx; j++) {
        if (used[j]) continue;
        const b = positive[j], distance = b.pos - a.pos;
        const color = Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
        const widthRatio = Math.min(a.width, b.width) / Math.max(a.width, b.width);
        if (distance <= 1 || Math.abs(a.cross - b.cross) > distance * 0.55 || color >= 42 || widthRatio < 0.5) continue;
        const score = color + Math.abs(a.cross - b.cross) * 2 + Math.abs(a.width - b.width);
        if (score < bestScore) { best = j; bestScore = score; }
      }
      if (best >= 0) { used[best] = 1; matched.push({ a, b: positive[best], axis }); }
    }
    return matched;
  }

  private static histMedian(histogram: Int32Array, count: number): number {
    const target = count >> 1; let cumulative = 0;
    for (let i = 0; i < histogram.length; i++) { cumulative += histogram[i]; if (cumulative > target) return i; }
    return 0;
  }

  private static paintCorridor(pixels: Uint8ClampedArray, dil: Uint8Array, w: number, h: number, corridor: Corridor): void {
    const { a, b, axis } = corridor, distance = b.pos - a.pos, cross = axis ? h : w;
    const idx = (p: number, c: number): number => axis ? c * w + p : p * w + c;
    for (let p = a.pos + 1; p < b.pos; p++) {
      const t = (p - a.pos) / distance, center = a.cross + (b.cross - a.cross) * t;
      const half = Math.max(0.5, (a.width * (1 - t) + b.width * t) * 0.5);
      const r = a.r * (1 - t) + b.r * t, g = a.g * (1 - t) + b.g * t, blue = a.b * (1 - t) + b.b * t;
      for (let c = Math.max(0, Math.floor(center - half - 0.5)); c <= Math.min(cross - 1, Math.ceil(center + half + 0.5)); c++) {
        const i = idx(p, c); if (!dil[i]) continue;
        const d = Math.abs(c - center), alpha = d <= half - 0.5 ? 1 : Math.max(0, Math.min(1, half + 0.5 - d)), q = i * 4;
        pixels[q] = r * alpha + pixels[q] * (1 - alpha); pixels[q + 1] = g * alpha + pixels[q + 1] * (1 - alpha);
        pixels[q + 2] = blue * alpha + pixels[q + 2] * (1 - alpha); pixels[q + 3] = 255;
      }
    }
    void h;
  }
}
