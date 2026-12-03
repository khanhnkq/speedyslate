export interface WallBounds {
  rowWallLeft: Int16Array;
  rowWallRight: Int16Array;
  colWallTop: Int16Array;
  colWallBot: Int16Array;
}

export interface FlatRingEval {
  flat: { r: number; g: number; b: number; std: number } | null;
  outlierRatio: number;
}

import { ColorPlane, PlaneFitFill } from './plane-fit-fill';
import { InnerTextRect } from './border-shield';

export function buildSiblingMask(w: number, h: number, siblingBoxes?: InnerTextRect[], innerRect?: InnerTextRect): Uint8Array | undefined {
  if (!siblingBoxes?.length) return undefined;
  const mask = new Uint8Array(w * h);
  for (const sb of siblingBoxes) {
    const x0 = Math.max(0, sb.x0 - 2), y0 = Math.max(0, sb.y0 - 2);
    const x1 = Math.min(w, sb.x1 + 2), y1 = Math.min(h, sb.y1 + 2);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (innerRect && x > innerRect.x0 && x < innerRect.x1 && y > innerRect.y0 && y < innerRect.y1) continue;
      mask[y * w + x] = 1;
    }
  }
  return mask;
}

export function evaluatePlaneRing(data: Uint8ClampedArray, dil: Uint8Array, ringOuter: Uint8Array, borderShield: Uint8Array, walls: WallBounds, w: number, h: number, siblingMask?: Uint8Array): { plane: ColorPlane; outlierRatio: number } | null {
  const ringMask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (ringOuter[i] && !dil[i] && !borderShield[i] && !siblingMask?.[i] && x > walls.rowWallLeft[y] && x < walls.rowWallRight[y] && y > walls.colWallTop[x] && y < walls.colWallBot[x]) ringMask[i] = 1;
  }
  const plane = PlaneFitFill.fitColorPlane(data, ringMask, w, h);
  if (!plane || plane.rmse > 8.5) return null;
  let n = 0, outliers = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!ringMask[i]) continue;
    n++; const p = i * 4;
    const r = plane.r0 + plane.rx * x + plane.ry * y, g = plane.g0 + plane.gx * x + plane.gy * y, b = plane.b0 + plane.bx * x + plane.by * y;
    if (Math.max(Math.abs(data[p] - r), Math.abs(data[p + 1] - g), Math.abs(data[p + 2] - b)) > 22) outliers++;
  }
  const outlierRatio = n ? outliers / n : 1;
  return outlierRatio < 0.04 ? { plane, outlierRatio } : null;
}

export function evaluateFlatRing(
  data: Uint8ClampedArray, lumas: Uint8Array, dil: Uint8Array, ringOuter: Uint8Array,
  borderShield: Uint8Array, walls: WallBounds, w: number, h: number, siblingMask?: Uint8Array
): FlatRingEval {
  const inds: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (ringOuter[i] && !dil[i] && !borderShield[i] && !siblingMask?.[i] && x > walls.rowWallLeft[y] && x < walls.rowWallRight[y] && y > walls.colWallTop[x] && y < walls.colWallBot[x]) inds.push(i);
  }
  if (inds.length < 12) return { flat: null, outlierRatio: 1 };
  const vals = inds.map(i => lumas[i]).sort((a, b) => a - b);
  const med = vals[vals.length >> 1];
  let outliers = 0, sl = 0, sql = 0, sr = 0, sg = 0, sb = 0, sqr = 0, sqg = 0, sqb = 0, edges = 0, edgeN = 0;
  const ringSet = new Uint8Array(w * h);
  for (const i of inds) ringSet[i] = 1;
  for (const i of inds) {
    const l = lumas[i], p = i * 4, r = data[p], g = data[p + 1], b = data[p + 2];
    if (Math.abs(l - med) > 24) outliers++;
    sl += l; sql += l * l; sr += r; sg += g; sb += b; sqr += r * r; sqg += g * g; sqb += b * b;
    const x = i % w, y = (i / w) | 0;
    for (const j of [x + 1 < w ? i + 1 : -1, y + 1 < h ? i + w : -1]) if (j >= 0 && ringSet[j]) { edgeN++; if (Math.abs(l - lumas[j]) > 18) edges++; }
  }
  const n = inds.length, mean = sl / n;
  const std = Math.sqrt(Math.max(0, sql / n - mean * mean));
  const maxRgbStd = Math.max(...[[sr, sqr], [sg, sqg], [sb, sqb]].map(([sum, sq]) => Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2))));
  const outlierRatio = outliers / n, edgeRatio = edgeN ? edges / edgeN : 1;
  if (outlierRatio < 0.03 && std < 4 && maxRgbStd < 6 && edgeRatio < 0.05) return { flat: { r: sr / n, g: sg / n, b: sb / n, std }, outlierRatio };
  return { flat: null, outlierRatio };
}

export function refineFuchidoriMask(
  raw: Uint8Array, lumas: Uint8Array, localBg: number, isBgLight: boolean, inside: Uint8Array,
  borderShield: Uint8Array, w: number, h: number, boxH: number
): { mask: Uint8Array; isFuchidori: boolean } {
  if (!isBgLight || localBg > 232) return { mask: raw, isFuchidori: false };
  const n = w * h, seeds: number[] = [], halo = Math.max(localBg + 20, 210), seedCut = localBg - 28;
  for (let i = 0; i < n; i++) if (inside[i] && raw[i] && lumas[i] <= seedCut) seeds.push(i);
  if (seeds.length < 8) return { mask: raw, isFuchidori: false };
  const haloPixels = new Uint8Array(n); let near = 0;
  for (const i of seeds) {
    const x = i % w, y = (i / w) | 0; let found = false;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
      const j = ny * w + nx;
      if (inside[j] && lumas[j] >= halo) { haloPixels[j] = 1; found = true; }
    }
    if (found) near++;
  }
  let haloCount = 0; for (const v of haloPixels) haloCount += v;
  if (near / seeds.length < 0.18 || haloCount < 12) return { mask: raw, isFuchidori: false };
  const out = raw.slice(), seen = new Uint8Array(n), dist = new Uint8Array(n), q = new Int32Array(n); let head = 0, tail = 0;
  for (const i of seeds) { if (!seen[i]) { seen[i] = 1; q[tail++] = i; out[i] = 1; } }
  const maxR = Math.min(7, Math.max(4, Math.round(boxH * 0.18)));
  while (head < tail) {
    const i = q[head++], x = i % w, y = (i / w) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
      const j = ny * w + nx;
      if (seen[j] || borderShield[j] || !inside[j] || lumas[j] < Math.max(localBg + 18, 200)) continue;
      if (dist[i] + 1 > maxR) continue;
      seen[j] = 1; dist[j] = dist[i] + 1; out[j] = 1; q[tail++] = j;
    }
  }
  return { mask: out, isFuchidori: true };
}

export function extractDarkBgFuchidoriMask(
  lumas: Uint8Array,
  localBg: number,
  innerRect: InnerTextRect | undefined,
  w: number,
  h: number,
  boxH: number
): Uint8Array | null {
  if (!innerRect || localBg > 135 || w <= 0 || h <= 0 || lumas.length < w * h) return null;
  const x0 = Math.max(0, Math.min(w, innerRect.x0));
  const y0 = Math.max(0, Math.min(h, innerRect.y0));
  const x1 = Math.max(x0, Math.min(w, innerRect.x1));
  const y1 = Math.max(y0, Math.min(h, innerRect.y1));
  if (x1 <= x0 || y1 <= y0) return null;
  const total = w * h;
  const seeds: number[] = [], haloPixels = new Uint8Array(total);
  let totalDark = 0, haloSeeds = 0, haloCount = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = y * w + x, luma = lumas[idx];
      if (luma > Math.min(80, localBg - 5)) continue;
      totalDark++;
      let touchesHalo = false;
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < x0 || nx >= x1 || ny < y0 || ny >= y1) continue;
          const neighbor = ny * w + nx;
          if (lumas[neighbor] < 205 || haloPixels[neighbor]) continue;
          haloPixels[neighbor] = 1;
          haloCount++;
          touchesHalo = true;
        }
      }
      if (touchesHalo) { seeds.push(idx); haloSeeds++; }
    }
  }
  if (haloSeeds < 8 || haloCount < 12 || !totalDark || haloSeeds / totalDark < 0.15) return null;
  const darkX0 = Math.max(0, x0 - 2), darkY0 = Math.max(0, y0 - 2);
  const darkX1 = Math.min(w, x1 + 2), darkY1 = Math.min(h, y1 + 2);
  const darkMask = new Uint8Array(total), queue = new Int32Array(total);
  let head = 0, tail = 0;
  for (const idx of seeds) if (!darkMask[idx]) { darkMask[idx] = 1; queue[tail++] = idx; }
  while (head < tail) {
    const idx = queue[head++], x = idx % w, y = (idx / w) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < darkX0 || nx >= darkX1 || ny < darkY0 || ny >= darkY1) continue;
        const next = ny * w + nx;
        if (!darkMask[next] && lumas[next] <= 95) { darkMask[next] = 1; queue[tail++] = next; }
      }
    }
  }
  const out = darkMask.slice(), haloX0 = Math.max(0, x0 - 4), haloY0 = Math.max(0, y0 - 4);
  const haloX1 = Math.min(w, x1 + 4), haloY1 = Math.min(h, y1 + 4);
  const maxR = Math.min(6, Math.max(4, Math.round(boxH * 0.16))), distance = new Int8Array(total).fill(-1);
  head = 0; tail = 0;
  for (let i = 0; i < total; i++) if (darkMask[i]) { distance[i] = 0; queue[tail++] = i; }
  while (head < tail) {
    const idx = queue[head++], x = idx % w, y = (idx / w) | 0;
    const nextDistance = distance[idx] + 1;
    if (nextDistance > maxR) continue;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < haloX0 || nx >= haloX1 || ny < haloY0 || ny >= haloY1) continue;
        const next = ny * w + nx;
        if (distance[next] >= 0 || lumas[next] < 190) continue;
        distance[next] = nextDistance; out[next] = 1; queue[tail++] = next;
      }
    }
  }
  return out;
}
