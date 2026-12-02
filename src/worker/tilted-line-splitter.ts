import { BoundingBox } from '../shared/types';
import { Quad4 } from './polygon-deskew';

type Band = { startY: number; height: number };

/** Projection helpers for separating touching and tilted text lines. */
export class TiltedLineSplitter {
  static findValleySplitRows(rowInk: Int32Array, h: number, minLineH = 10): Band[] {
    const n = Math.min(h, rowInk.length);
    if (n < minLineH * 2) return [];
    const active = rowInk.slice(0, n);
    const max = Math.max(...active);
    if (max < 4) return [];
    // Use a low floor to discover candidate peaks; each valley is then tested
    // against the smaller neighboring peak, so a long line cannot hide a short one.
    const threshold = 2;
    const peaks: Band[] = [];
    let start = -1;
    for (let y = 0; y <= n; y++) {
      const on = y < n && active[y] > threshold;
      if (on && start < 0) start = y;
      if (!on && start >= 0) {
        if (y - start >= minLineH) peaks.push({ startY: start, height: y - start });
        start = -1;
      }
    }
    if (peaks.length < 2) return [];
    // Confirm each gap against its own neighboring peak heights.
    const out: Band[] = [];
    let bandStart = peaks[0].startY;
    for (let i = 1; i < peaks.length; i++) {
      const prevEnd = peaks[i - 1].startY + peaks[i - 1].height;
      const gap = peaks[i].startY - prevEnd;
      const leftPeak = Math.max(...active.slice(peaks[i - 1].startY, prevEnd));
      const rightPeak = Math.max(...active.slice(peaks[i].startY, peaks[i].startY + peaks[i].height));
      const localPeak = Math.min(leftPeak, rightPeak);
      const valleyThreshold = Math.max(2, Math.floor(localPeak * 0.14));
      const valley = gap >= 0 && Array.from(active.slice(prevEnd, peaks[i].startY)).some(v => v <= valleyThreshold);
      if (gap >= 0 && gap <= minLineH * 2 && valley) {
        out.push({ startY: bandStart, height: prevEnd - bandStart });
        bandStart = peaks[i].startY;
      } else {
        out.push({ startY: bandStart, height: prevEnd - bandStart });
        bandStart = peaks[i].startY;
      }
    }
    const last = peaks[peaks.length - 1];
    out.push({ startY: bandStart, height: last.startY + last.height - bandStart });
    return out.length > 1 ? out.filter(b => b.height >= minLineH) : [];
  }

  static splitTiltedLines(
    img: { data: Uint8ClampedArray; width: number; height: number }, box: BoundingBox,
    otsuT: number, textIsDark: boolean, canvasW: number, canvasH: number
  ): BoundingBox[] | null {
    const x0 = 0, y0 = 0;
    const x1 = Math.min(img.width, box.width), y1 = Math.min(img.height, box.height);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const points: { x: number; y: number }[] = [];
    const margin = (x1 - x0) * 0.06;
    for (let y = y0; y < y1; y++) for (let x = Math.ceil(x0 + margin); x < x1 - margin; x++) {
      const p = (y * img.width + x) * 4;
      const lum = (img.data[p] * 299 + img.data[p + 1] * 587 + img.data[p + 2] * 114) / 1000;
      if (textIsDark ? lum <= otsuT : lum > otsuT) points.push({ x, y });
    }
    if (points.length < 20) return null;
    const angles = [-14,-12,-10,-8,-6,-4,0,4,6,8,10,12,14];
    let best: { angle: number; bands: Band[]; score: number; bounds: { u0:number;u1:number;v0:number;v1:number }[] } | null = null;
    let scoreAtZero = 0;
    for (const angle of angles) {
      const rad = angle * Math.PI / 180, sin = Math.sin(rad), cos = Math.cos(rad);
      const vals = points.map(p => ({ p, v: (p.x-cx)*(-sin)+(p.y-cy)*cos }));
      const lo = Math.floor(Math.min(...vals.map(v=>v.v))), hi = Math.ceil(Math.max(...vals.map(v=>v.v)));
      const ink = new Int32Array(hi-lo+1);
      for (const q of vals) ink[Math.round(q.v)-lo]++;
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
        return {u0:Math.min(...us)-3,u1:Math.max(...us)+3,v0:Math.min(...vs)-2,v1:Math.max(...vs)+2};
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
      return {x:left,y:top,width:right-left,height:bottom-top,confidence:box.confidence,kind:box.kind,quad,angleDeg:best!.angle};
    }).sort((a,b)=>a.y-b.y);
  }
}
