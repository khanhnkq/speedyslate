import { BoundingBox } from '../shared/types';
import { PagePixelBuffer } from './bubble-wall-detector';

export function effectiveLineHeight(box: BoundingBox): number {
  if (box.height <= 0) return 0;
  if (box.quad && box.quad.length === 4) {
    const h = Math.hypot(
      box.quad[3][0] - box.quad[0][0],
      box.quad[3][1] - box.quad[0][1]
    );
    if (Number.isFinite(h) && h > 0) {
      return Math.min(box.height, Math.max(Math.min(6, box.height), h));
    }
  }
  return box.height;
}

export function areSameTiltStacked(a: BoundingBox, b: BoundingBox): boolean {
  return typeof a.angleDeg === 'number'
    && typeof b.angleDeg === 'number'
    && Math.abs(a.angleDeg) >= 3
    && Math.abs(b.angleDeg) >= 3
    && a.angleDeg * b.angleDeg > 0
    && Math.abs(a.angleDeg - b.angleDeg) <= 6;
}

export function checkHorizontalLineStacking(
  lastBox: BoundingBox,
  candBox: BoundingBox,
  sameCluster: boolean,
  hasPageImg: boolean
): { ok: boolean; needsTightAlign: boolean } {
  if (areSameTiltStacked(lastBox, candBox)) {
    const effLast = effectiveLineHeight(lastBox);
    const effCand = effectiveLineHeight(candBox);
    const hRatio = Math.min(effLast, effCand) / Math.max(1, Math.max(effLast, effCand));
    if (hRatio < 0.38) return { ok: false, needsTightAlign: false };
    const dy = (candBox.y + candBox.height * 0.5) - (lastBox.y + lastBox.height * 0.5);
    const lineMaxH = Math.max(effLast, effCand);
    if (dy < lineMaxH * 0.35 || dy > lineMaxH * 2.65) {
      return { ok: false, needsTightAlign: false };
    }
    const needsTightAlign = dy > lineMaxH * 1.85;
    if (needsTightAlign && !hasPageImg && !sameCluster) {
      return { ok: false, needsTightAlign: false };
    }
    return { ok: true, needsTightAlign };
  }

  const hRatio = Math.min(lastBox.height, candBox.height)
    / Math.max(1, Math.max(lastBox.height, candBox.height));
  if (hRatio < 0.38) return { ok: false, needsTightAlign: false };
  const lineMaxH = Math.max(lastBox.height, candBox.height);
  const verticalGap = candBox.y - (lastBox.y + lastBox.height);
  if (verticalGap < -lastBox.height * 0.5 || verticalGap > lineMaxH * 2.65) {
    return { ok: false, needsTightAlign: false };
  }
  const needsTightAlign = verticalGap > lineMaxH * 1.85;
  if (needsTightAlign && !hasPageImg && !sameCluster) {
    return { ok: false, needsTightAlign: false };
  }
  return { ok: true, needsTightAlign };
}

function pixelLuma(data: Uint8ClampedArray, width: number, x: number, y: number): number {
  const i = (y * width + x) * 4;
  return (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
}

export function hasRimStraddleSeparation(
  pageImg: PagePixelBuffer,
  topBox: BoundingBox,
  botBox: BoundingBox
): boolean {
  [topBox, botBox] = topBox.y <= botBox.y ? [topBox, botBox] : [botBox, topBox];
  const topH = effectiveLineHeight(topBox);
  const botH = effectiveLineHeight(botBox);
  const tallMismatch = botH >= topH * 1.45 || topH >= botH * 1.45;
  const topCx = topBox.x + topBox.width * 0.5;
  const botCx = botBox.x + botBox.width * 0.5;
  const shiftRatio = Math.abs(botCx - topCx)
    / Math.max(1, Math.min(topBox.width, botBox.width));
  if (!tallMismatch || shiftRatio < 0.30) return false;

  const left0 = topBox.x;
  const left1 = Math.min(topBox.x + topBox.width, botBox.x);
  const right0 = Math.max(topBox.x, botBox.x + botBox.width);
  const right1 = topBox.x + topBox.width;
  const leftW = left1 - left0 + 1;
  const rightW = right1 - right0 + 1;
  const useLeft = leftW >= rightW;
  let fx0 = useLeft ? left0 : right0;
  let fx1 = useLeft ? left1 : right1;
  fx0 = Math.max(0, Math.floor(fx0));
  fx1 = Math.min(pageImg.width - 1, Math.ceil(fx1));
  const flankW = fx1 - fx0 + 1;
  if (flankW < 20) return false;

  const tx0 = Math.max(0, Math.floor(topBox.x));
  const tx1 = Math.min(pageImg.width - 1, Math.ceil(topBox.x + topBox.width) - 1);
  const ty0 = Math.max(0, Math.floor(topBox.y));
  const ty1 = Math.min(pageImg.height - 1, Math.ceil(topBox.y + topBox.height) - 1);
  const lumas: number[] = [];
  for (let y = ty0; y <= ty1; y++) {
    for (let x = tx0; x <= tx1; x++) lumas.push(pixelLuma(pageImg.data, pageImg.width, x, y));
  }
  if (lumas.length === 0) return false;
  lumas.sort((a, b) => a - b);
  const p75 = lumas[Math.floor((lumas.length - 1) * 0.75)];
  if (p75 < 195) return false;

  const y0 = Math.max(0, Math.floor(topBox.y + topBox.height));
  const y1 = Math.min(pageImg.height - 1, Math.ceil(botBox.y + botBox.height));
  let rimCols = 0;
  for (let x = fx0; x <= fx1; x++) {
    let darkRun = 0;
    let foundThinRun = false;
    for (let y = y0; y <= y1; y++) {
      if (pixelLuma(pageImg.data, pageImg.width, x, y) <= 110) {
        darkRun++;
      } else {
        if (darkRun >= 1 && darkRun <= 8) foundThinRun = true;
        darkRun = 0;
      }
    }
    if (darkRun >= 1 && darkRun <= 8) foundThinRun = true;
    if (foundThinRun) rimCols++;
  }
  return rimCols / flankW >= 0.55;
}
