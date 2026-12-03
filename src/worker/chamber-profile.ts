import { BoundingBox } from '../shared/types';

export interface SafeChamberGeometry {
  safeTextBox: BoundingBox;
  widthProfile: number[];
}

export function extractSafeChamberGeometry(
  solid: Uint8Array,
  distToEdge: Int32Array,
  w: number,
  h: number,
  cropOriginX: number,
  cropOriginY: number,
  chamberBox: BoundingBox,
  safeMarginPx = 5
): SafeChamberGeometry {
  const bx0 = Math.max(0, Math.floor(chamberBox.x - cropOriginX));
  const by0 = Math.max(0, Math.floor(chamberBox.y - cropOriginY));
  const bx1 = Math.min(w - 1, Math.ceil(chamberBox.x + chamberBox.width - cropOriginX) - 1);
  const by1 = Math.min(h - 1, Math.ceil(chamberBox.y + chamberBox.height - cropOriginY) - 1);
  const fallback = (): SafeChamberGeometry => {
    const mx = Math.max(3, chamberBox.width * 0.08);
    const my = Math.max(3, chamberBox.height * 0.08);
    return {
      safeTextBox: { x: chamberBox.x + mx, y: chamberBox.y + my,
        width: Math.max(1, chamberBox.width - mx * 2), height: Math.max(1, chamberBox.height - my * 2) },
      widthProfile: new Array(12).fill(1)
    };
  };
  if (bx1 < bx0 || by1 < by0) return fallback();

  const select = (margin: number): boolean[] => {
    const threshold = margin * 3;
    const pixels = new Array((bx1 - bx0 + 1) * (by1 - by0 + 1)).fill(false);
    let count = 0;
    for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
      const i = y * w + x;
      const ok = solid[i] === 1 && distToEdge[i] >= threshold;
      pixels[(y - by0) * (bx1 - bx0 + 1) + x - bx0] = ok;
      if (ok) count++;
    }
    return count >= 24 ? pixels : [];
  };
  let chosen = select(safeMarginPx);
  if (!chosen.length) chosen = select(2);
  if (!chosen.length) chosen = select(0);
  if (!chosen.length) return fallback();

  const rowL: number[] = [], rowR: number[] = [], rowW: number[] = [];
  let maxRowW = 0;
  const bw = bx1 - bx0 + 1;
  for (let y = by0; y <= by1; y++) {
    let left = bx1 + 1, right = bx0 - 1;
    for (let x = bx0; x <= bx1; x++) if (chosen[(y - by0) * bw + x - bx0]) {
      left = Math.min(left, x); right = Math.max(right, x);
    }
    const width = right >= left ? right - left + 1 : 0;
    rowL.push(left); rowR.push(right); rowW.push(width); maxRowW = Math.max(maxRowW, width);
  }
  const minWidth = Math.max(12, Math.floor(maxRowW * 0.45));
  let bestStart = -1, bestEnd = -1, runStart = -1;
  for (let y = 0; y <= rowW.length; y++) {
    if (y < rowW.length && rowW[y] >= minWidth) { if (runStart < 0) runStart = y; }
    else if (runStart >= 0) {
      if (bestStart < 0 || y - runStart > bestEnd - bestStart + 1) { bestStart = runStart; bestEnd = y - 1; }
      runStart = -1;
    }
  }
  if (bestStart < 0 || bestEnd - bestStart + 1 < 14 || Math.max(...rowW.slice(bestStart, bestEnd + 1)) < 16) return fallback();
  let sx0 = bx1, sx1 = bx0;
  for (let y = bestStart; y <= bestEnd; y++) { sx0 = Math.min(sx0, rowL[y]); sx1 = Math.max(sx1, rowR[y]); }
  const box: BoundingBox = { x: cropOriginX + sx0, y: cropOriginY + by0 + bestStart,
    width: sx1 - sx0 + 1, height: bestEnd - bestStart + 1 };
  const profile = Array.from({ length: 12 }, (_, k) => {
    const y0 = bestStart + Math.floor(k * (bestEnd - bestStart + 1) / 12);
    const y1 = bestStart + Math.max(Math.floor(k * (bestEnd - bestStart + 1) / 12), Math.ceil((k + 1) * (bestEnd - bestStart + 1) / 12) - 1);
    let width = Infinity;
    for (let y = y0; y <= Math.min(bestEnd, y1); y++) width = Math.min(width, rowW[y]);
    const ratio = Math.max(0.2, Math.min(1, width / Math.max(1, box.width)));
    return Math.round(ratio * 1000) / 1000;
  });
  return { safeTextBox: box, widthProfile: profile };
}
