/** Criminisi-lite patch matching for crisp local texture reconstruction. */
export class ExemplarInpaint {
  public static inpaint(bgData: Uint8ClampedArray, dil: Uint8Array, w: number, h: number,
    invalidSource?: Uint8Array): { pixels: Uint8ClampedArray; filledByExemplar: boolean } {
    const n = w * h, R = 2, sourceValid = new Uint8Array(n);
    let sourceCount = 0, maskArea = 0;
    for (let i = 0; i < n; i++) if (dil[i]) maskArea++;
    for (let y = R; y < h - R; y++) for (let x = R; x < w - R; x++) {
      let valid = true;
      for (let dy = -R; dy <= R && valid; dy++) for (let dx = -R; dx <= R; dx++) {
        const i = (y + dy) * w + x + dx;
        if (dil[i] || invalidSource?.[i]) { valid = false; break; }
      }
      if (valid) { sourceValid[y * w + x] = 1; sourceCount++; }
    }
    if (sourceCount < 8) return { pixels: new Uint8ClampedArray(0), filledByExemplar: false };

    const rgb = new Uint8ClampedArray(bgData), filled = new Uint8Array(n), conf = new Float32Array(n);
    const lumaBuf = new Float32Array(n), priorityBuf = new Float32Array(n), confBuf = conf;
    for (let i = 0; i < n; i++) {
      const p = i * 4; lumaBuf[i] = luma(rgb, p);
      if (!dil[i]) { filled[i] = 1; conf[i] = 1; }
    }
    const step = maskArea > 300 ? 2 : 1, maxIters = Math.ceil(maskArea / 4) + 64;
    const patchT = new Int32Array(25), patchD = new Int32Array(25);
    const isFrontier = new Uint8Array(n), frontier = new Int32Array(n);
    let frontierCount = 0, remaining = maskArea;
    const boundaryAt = (p: number): boolean => {
      if (!dil[p] || filled[p]) return false;
      const x = p % w, y = (p / w) | 0;
      return (x > 0 && filled[p - 1] !== 0) || (x + 1 < w && filled[p + 1] !== 0) || (y > 0 && filled[p - w] !== 0) || (y + 1 < h && filled[p + w] !== 0);
    };
    const refresh = (p: number): void => {
      const on = boundaryAt(p);
      if (on && !isFrontier[p]) { isFrontier[p] = 1; frontier[frontierCount++] = p; }
      else if (!on) isFrontier[p] = 0;
    };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) refresh(y * w + x);
    const calcPriority = (p: number): number => {
      const x = p % w, y = (p / w) | 0;
      let sumC = 0, count = 0, gxBest = 0, gyBest = 0, gradBest = -1;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue;
        const i = yy * w + xx; sumC += confBuf[i]; count++;
        if (!filled[i]) continue;
        const left = xx > 0 ? lumaBuf[i - 1] : lumaBuf[i], right = xx + 1 < w ? lumaBuf[i + 1] : left;
        const up = yy > 0 ? lumaBuf[i - w] : lumaBuf[i], down = yy + 1 < h ? lumaBuf[i + w] : up;
        const gx = (right - left) * 0.5, gy = (down - up) * 0.5, g = gx * gx + gy * gy;
        if (g > gradBest) { gradBest = g; gxBest = gx; gyBest = gy; }
      }
      let nx = 0, ny = 0;
      if (x) nx += filled[p - 1] ? 1 : -1; if (x + 1 < w) nx += filled[p + 1] ? -1 : 1;
      if (y) ny += filled[p - w] ? 1 : -1; if (y + 1 < h) ny += filled[p + w] ? -1 : 1;
      const norm = Math.hypot(nx, ny) || 1;
      return (count ? sumC / count : 0) * (0.15 + Math.min(1, Math.abs(-gyBest * ny / norm + gxBest * nx / norm) / 255));
    };
    for (let i = 0; i < frontierCount; i++) priorityBuf[frontier[i]] = calcPriority(frontier[i]);
    for (let iter = 0; iter < maxIters && remaining > 0; iter++) {
      let bestP = -1, bestPriority = -1, bestC = 0, write = 0;
      for (let i = 0; i < frontierCount; i++) {
        const p = frontier[i]; if (!isFrontier[p]) continue;
        frontier[write++] = p;
        if (priorityBuf[p] > bestPriority) { bestPriority = priorityBuf[p]; bestP = p; bestC = confBuf[p]; }
      }
      frontierCount = write;
      if (bestP < 0) break;
      const px = bestP % w, py = (bestP / w) | 0;
      let patchCount = 0;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const tx = px + dx, ty = py + dy;
        if (tx >= 0 && tx < w && ty >= 0 && ty < h) { const ti = ty * w + tx; if (filled[ti]) { patchT[patchCount] = ti * 4; patchD[patchCount++] = dy * w * 4 + dx * 4; } }
      }
      let bx = -1, by = -1, bestSsd = Infinity;
      const search = (x0: number, x1: number, y0: number, y1: number): void => {
        for (let qy = y0; qy <= y1; qy += step) for (let qx = x0; qx <= x1; qx += step) {
          const qi = qy * w + qx; if (!sourceValid[qi]) continue;
          const distancePenalty = 0.15 * ((qx - px) ** 2 + (qy - py) ** 2);
          if (distancePenalty >= bestSsd) continue;
          let ssd = 0;
          for (let k = 0; k < patchCount; k++) {
            const a = patchT[k], b = (qy * w + qx) * 4 + patchD[k];
            const dr = rgb[a] - bgData[b], dg = rgb[a + 1] - bgData[b + 1], db = rgb[a + 2] - bgData[b + 2];
            ssd += dr * dr + dg * dg + db * db; if (ssd >= bestSsd) break;
          }
          ssd += distancePenalty;
          if (ssd < bestSsd) { bestSsd = ssd; bx = qx; by = qy; }
        }
      };
      search(Math.max(R, px - 16), Math.min(w - R - 1, px + 16), Math.max(R, py - 16), Math.min(h - R - 1, py + 16));
      if (bx < 0) search(R, w - R - 1, R, h - R - 1);
      if (bx < 0) break;
      let minX = w, maxX = -1, minY = h, maxY = -1;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const tx = px + dx, ty = py + dy; if (tx < 0 || tx >= w || ty < 0 || ty >= h) continue;
        const ti = ty * w + tx; if (filled[ti]) continue;
        const dst = ti * 4, src = ((by + dy) * w + bx + dx) * 4;
        rgb[dst] = bgData[src]; rgb[dst + 1] = bgData[src + 1]; rgb[dst + 2] = bgData[src + 2]; rgb[dst + 3] = 255;
        lumaBuf[ti] = luma(rgb, dst); filled[ti] = 1; confBuf[ti] = bestC; remaining--;
        minX = Math.min(minX, tx); maxX = Math.max(maxX, tx); minY = Math.min(minY, ty); maxY = Math.max(maxY, ty);
      }
      for (let y = Math.max(0, minY - 1); y <= Math.min(h - 1, maxY + 1); y++) for (let x = Math.max(0, minX - 1); x <= Math.min(w - 1, maxX + 1); x++) refresh(y * w + x);
      for (let i = 0; i < frontierCount; i++) {
        const p = frontier[i], x = p % w, y = (p / w) | 0;
        if (x >= minX - R - 1 && x <= maxX + R + 1 && y >= minY - R - 1 && y <= maxY + R + 1) priorityBuf[p] = calcPriority(p);
      }
    }
    const pixels = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) if (dil[i] && filled[i]) {
      const p = i * 4; pixels[p] = rgb[p]; pixels[p + 1] = rgb[p + 1]; pixels[p + 2] = rgb[p + 2]; pixels[p + 3] = 255;
    }
    if (remaining > 0) return { pixels: new Uint8ClampedArray(0), filledByExemplar: false };
    return { pixels, filledByExemplar: true };
  }
}
function luma(data: Uint8ClampedArray, p: number): number { return data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114; }
