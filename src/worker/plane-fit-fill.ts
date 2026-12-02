export interface ColorPlane {
  r0: number; rx: number; ry: number;
  g0: number; gx: number; gy: number;
  b0: number; bx: number; by: number;
  rmse: number;
}

/** Fits a least-squares RGB plane to the unmasked (non-ink) samples. */
export class PlaneFitFill {
  public static fitColorPlane(data: Uint8ClampedArray, mask: Uint8Array, w: number, h: number): ColorPlane | null {
    let n = 0, sx = 0, sy = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x] === 1) { n++; sx += x; sy += y; }
    if (n < 24) return null;
    const mx = sx / n, my = sy / n;
    let xx = 0, yy = 0, xy = 0;
    const sums = [0, 0, 0], xSums = [0, 0, 0], ySums = [0, 0, 0], squares = [0, 0, 0];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i] !== 1) continue;
      const dx = x - mx, dy = y - my, p = i * 4;
      xx += dx * dx; yy += dy * dy; xy += dx * dy;
      for (let c = 0; c < 3; c++) { const v = data[p + c]; sums[c] += v; xSums[c] += dx * v; ySums[c] += dy * v; squares[c] += v * v; }
    }
    const det = n * (xx * yy - xy * xy);
    if (!Number.isFinite(det) || Math.abs(det) <= 1e-6) return null;
    const planes: number[][] = [];
    let error = 0;
    for (let c = 0; c < 3; c++) {
      const c0c = sums[c] / n;
      const cx = (xSums[c] * yy - ySums[c] * xy) / (xx * yy - xy * xy);
      const cy = (ySums[c] * xx - xSums[c] * xy) / (xx * yy - xy * xy);
      const origin = c0c - cx * mx - cy * my;
      planes.push([origin, cx, cy]);
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i] !== 1) continue;
      const p = i * 4;
      for (let c = 0; c < 3; c++) {
        const [origin, cx, cy] = planes[c];
        const delta = data[p + c] - origin - cx * x - cy * y;
        error += delta * delta;
      }
    }
    const rmse = Math.sqrt(Math.max(0, error) / (3 * n));
    const values = planes.flat();
    if (!Number.isFinite(rmse) || rmse > 14 || values.some(v => !Number.isFinite(v))) return null;
    return { r0: planes[0][0], rx: planes[0][1], ry: planes[0][2], g0: planes[1][0], gx: planes[1][1], gy: planes[1][2], b0: planes[2][0], bx: planes[2][1], by: planes[2][2], rmse };
  }

  public static samplePlaneRgb(plane: ColorPlane, x: number, y: number): [number, number, number] {
    const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
    return [clamp(plane.r0 + plane.rx * x + plane.ry * y), clamp(plane.g0 + plane.gx * x + plane.gy * y), clamp(plane.b0 + plane.bx * x + plane.by * y)];
  }
}
