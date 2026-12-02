import { BoundingBox } from '../shared/types';
import { Quad4 } from './polygon-deskew';

type Band = { startY: number; height: number };

/** Projection helpers for separating touching and tilted text lines. */
export class TiltedLineSplitter {
  static findValleySplitRows(rowInk: Int32Array, h: number, minLineH = 10): Band[] {
    const n = Math.min(h, rowInk.length);
    if (n < minLineH * 2) return [];
    let firstActive = 0;
    while (firstActive < n && rowInk[firstActive] < 2) firstActive++;
    let lastActive = n - 1;
    while (lastActive >= firstActive && rowInk[lastActive] < 2) lastActive--;
    if (lastActive - firstActive + 1 < minLineH * 2) return [];

    const candidates: number[] = [];
    const radius = minLineH * 2;
    const minimumRadius = Math.max(3, Math.floor(minLineH * 0.6));
    for (let y = firstActive + minLineH; y <= lastActive - minLineH; y++) {
      const leftStart = Math.max(firstActive, y - radius);
      const rightEnd = Math.min(lastActive, y + radius);
      const minLeftStart = Math.max(firstActive, y - minimumRadius);
      const minRightEnd = Math.min(lastActive, y + minimumRadius);
      let leftPeak = 0, rightPeak = 0, isMinimum = true;
      for (let row = leftStart; row < y; row++) {
        leftPeak = Math.max(leftPeak, rowInk[row]);
        if (row >= minLeftStart && rowInk[row] < rowInk[y]) isMinimum = false;
      }
      for (let row = y + 1; row <= rightEnd; row++) {
        rightPeak = Math.max(rightPeak, rowInk[row]);
        if (row <= minRightEnd && rowInk[row] < rowInk[y]) isMinimum = false;
      }
      const localPeak = Math.min(leftPeak, rightPeak);
      if (isMinimum && localPeak >= 4 && rowInk[y] <= Math.max(2, Math.floor(localPeak * 0.14))) candidates.push(y);
    }
    if (!candidates.length) return [];

    // Collapse each contiguous valley run to its lowest row, then use that row
    // as the cut so valley ink itself is excluded from both resulting bands.
    const cuts: number[] = [];
    for (let i = 0; i < candidates.length;) {
      let end = i + 1;
      while (end < candidates.length && candidates[end] === candidates[end - 1] + 1) end++;
      let best = candidates[i];
      for (let j = i + 1; j < end; j++) if (rowInk[candidates[j]] < rowInk[best]) best = candidates[j];
      cuts.push(best);
      i = end;
    }
    const bands: Band[] = [];
    let bandStart = firstActive;
    for (const cut of cuts) {
      const height = cut - bandStart;
      if (height >= minLineH && Math.max(...rowInk.slice(bandStart, cut)) >= 4) bands.push({ startY: bandStart, height });
      bandStart = cut + 1;
    }
    const height = lastActive + 1 - bandStart;
    if (height >= minLineH && Math.max(...rowInk.slice(bandStart, lastActive + 1)) >= 4) bands.push({ startY: bandStart, height });
    return bands.length > 1 ? bands : [];
  }

  static splitTiltedLines(
    img: { data: Uint8ClampedArray; width: number; height: number }, box: BoundingBox,
    otsuT: number, textIsDark: boolean, canvasW: number, canvasH: number, hintAngleDeg?: number
  ): BoundingBox[] | null {
    const x0 = 0, y0 = 0;
    const x1 = Math.min(img.width, box.width), y1 = Math.min(img.height, box.height);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const points: { x: number; y: number }[] = [];
    const margin = (x1 - x0) * 0.06;
    const histogramPoints: { x: number; y: number }[] = [];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const p = (y * img.width + x) * 4;
      const lum = (img.data[p] * 299 + img.data[p + 1] * 587 + img.data[p + 2] * 114) / 1000;
      if (textIsDark ? lum <= otsuT : lum > otsuT) {
        const point = { x, y }; points.push(point);
        if (x >= Math.ceil(x0 + margin) && x < x1 - margin) histogramPoints.push(point);
      }
    }
    if (points.length < 20) return null;
    const angles = [-14,-12,-10,-8,-6,-4,0,4,6,8,10,12,14];
    if (hintAngleDeg !== undefined && Math.abs(hintAngleDeg) >= 4 && Math.abs(hintAngleDeg) <= 16) {
      const hint = Math.round(hintAngleDeg); if (!angles.includes(hint)) angles.push(hint);
    }
    let best: { angle: number; bands: Band[]; score: number; bounds: { u0:number;u1:number;v0:number;v1:number }[] } | null = null;
    let scoreAtZero = 0;
    for (const angle of angles) {
      const rad = angle * Math.PI / 180, sin = Math.sin(rad), cos = Math.cos(rad);
      const vals = points.map(p => ({ p, v: (p.x-cx)*(-sin)+(p.y-cy)*cos }));
      const lo = Math.floor(Math.min(...vals.map(v=>v.v))), hi = Math.ceil(Math.max(...vals.map(v=>v.v)));
      const ink = new Int32Array(hi-lo+1);
      for (const p of histogramPoints) { const v = (p.x-cx)*(-sin)+(p.y-cy)*cos; ink[Math.round(v)-lo]++; }
      let firstActive = ink.findIndex(count => count > 0);
      let lastActive = ink.length - 1;
      while (lastActive >= 0 && ink[lastActive] === 0) lastActive--;
      const activeSpan = Math.max(1, lastActive - firstActive + 1);
      const zeroAndValleyBins = ink.slice(firstActive, lastActive + 1).reduce((sum, count) => sum + (count <= 2 ? 1 : 0), 0);
      const bands = this.findValleySplitRows(ink, ink.length, 10);
      const scoreMultiplier = Math.min(2.2, 1 + 0.25 * Math.max(0, bands.length - 1));
      const score = (zeroAndValleyBins / activeSpan) * scoreMultiplier;
      if (angle === 0) scoreAtZero = score;
      if (bands.length < 2) continue;
      const maxBandInk = Math.max(...bands.map(b => ink.slice(b.startY, b.startY + b.height).reduce((a,c)=>a+c,0)));
      const substantial = bands.filter(b => b.height >= 10 && ink.slice(b.startY,b.startY+b.height).reduce((a,c)=>a+c,0) >= maxBandInk * 0.12);
      if (substantial.length < 2) continue;
      const bounds = substantial.map(b => {
        const inBand = vals.filter(q => Math.round(q.v)-lo >= b.startY && Math.round(q.v)-lo < b.startY+b.height);
        const us = inBand.map(q => (q.p.x-cx)*cos+(q.p.y-cy)*sin);
        const vs = inBand.map(q => (q.p.x-cx)*(-sin)+(q.p.y-cy)*cos);
        return {u0:Math.min(...us)-5,u1:Math.max(...us)+5,v0:Math.min(...vs)-4,v1:Math.max(...vs)+4};
      });
      if (!best || score > best.score) best = { angle, bands: substantial, score, bounds };
    }
    if (!best || best.angle === 0 || best.bands.length < 2 || best.score <= scoreAtZero * 1.15) return null;
    const rad = best.angle * Math.PI/180, sin = Math.sin(rad), cos = Math.cos(rad);
    return best.bounds.map(b => {
      const corners: [number,number][] = [[b.u0,b.v0],[b.u1,b.v0],[b.u1,b.v1],[b.u0,b.v1]].map(([u,v]) => [
        Math.max(0,Math.min(canvasW-1,box.x+cx+u*cos-v*sin)), Math.max(0,Math.min(canvasH-1,box.y+cy+u*sin+v*cos))
      ]);
      const quad = corners as Quad4, xs=corners.map(p=>p[0]), ys=corners.map(p=>p[1]);
      const left=Math.min(...xs), top=Math.min(...ys), right=Math.max(...xs), bottom=Math.max(...ys);
      return {x:Math.round(left),y:Math.round(top),width:Math.round(right-left),height:Math.round(bottom-top),confidence:box.confidence,kind:box.kind,quad,angleDeg:best!.angle};
    }).sort((a,b)=>a.y-b.y);
  }
}
