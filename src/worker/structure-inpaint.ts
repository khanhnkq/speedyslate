import { featherTeleaAlpha } from './erase-mask-utils';
import { InpaintSolver } from './inpaint-solver';

interface Run { pos: number; cross: number; width: number; r: number; g: number; b: number }
interface Corridor { a: Run; b: Run; axis: boolean }

/** Reconstructs matched structural strokes over a clean Telea background. */
export class StructureInpaint {
  public static inpaintWithStructure(
    data: Uint8ClampedArray, mask: Uint8Array, dil: Uint8Array,
    w: number, h: number, teleaRadius = 4
  ): { pixels: Uint8ClampedArray; bridgeCount: number } {
    const bgData = new Uint8ClampedArray(data);
    const corridors: Corridor[] = [];
    corridors.push(...StructureInpaint.findCorridors(data, bgData, dil, w, h, false));
    corridors.push(...StructureInpaint.findCorridors(data, bgData, dil, w, h, true));
    const pixels = InpaintSolver.teleaInpaint(bgData, dil, dil, w, h, teleaRadius);
    for (const corridor of corridors) StructureInpaint.paintCorridor(pixels, dil, w, h, corridor);
    featherTeleaAlpha(pixels, mask, w, h);
    return { pixels, bridgeCount: corridors.length };
  }

  /** axis=false detects top/bottom runs; axis=true detects left/right runs. */
  private static findCorridors(data: Uint8ClampedArray, bgData: Uint8ClampedArray,
    dil: Uint8Array, w: number, h: number, axis: boolean): Corridor[] {
    const span = axis ? w : h, cross = axis ? h : w;
    const idx = (p: number, c: number): number => axis ? c * w + p : p * w + c;
    const rgb = (p: number, c: number): [number, number, number] => {
      const q = idx(p, c) * 4;
      return [data[q], data[q + 1], data[q + 2]];
    };
    const luma = (p: number, c: number): number => {
      const [r, g, b] = rgb(p, c);
      return (r * 299 + g * 587 + b * 114) / 1000;
    };
    const groups: Run[][] = [];
    for (const side of [-1, 1]) {
      const boundary: { p: number; c: number; l: number }[] = [];
      const bgChannels: [number, number, number][] = [];
      for (let p = 0; p < span; p++) for (let c = 0; c < cross; c++) {
        const i = idx(p, c), inward = p - side;
        if (inward < 0 || inward >= span || dil[i] || !dil[idx(inward, c)]) continue;
        boundary.push({ p, c, l: luma(p, c) }); bgChannels.push(rgb(p, c));
      }
      if (boundary.length < 6) { groups.push([]); continue; }
      const median = (values: number[]): number => {
        values.sort((a, b) => a - b); return values[values.length >> 1];
      };
      const bg = [0, 1, 2].map(ch => median(bgChannels.map(v => v[ch])));
      const bgLuma = bg[0] * 0.299 + bg[1] * 0.587 + bg[2] * 0.114;
      boundary.sort((a, b) => a.c - b.c || a.p - b.p);
      const runs: Run[] = [];
      let run: typeof boundary = [];
      const flush = (): void => {
        if (run.length < 2 || run.length > 14) { run = []; return; }
        const pos = Math.round(run.reduce((s, v) => s + v.p, 0) / run.length);
        const center = run.reduce((s, v) => s + v.c, 0) / run.length;
        const colors = run.map(v => rgb(v.p, v.c));
        const r = colors.reduce((s, v) => s + v[0], 0) / colors.length;
        const g = colors.reduce((s, v) => s + v[1], 0) / colors.length;
        const b = colors.reduce((s, v) => s + v[2], 0) / colors.length;
        // Neutralize every detected endpoint, including unmatched strokes, before Telea.
        for (const px of run) {
          const q = idx(px.p, px.c) * 4;
          bgData[q] = bg[0]; bgData[q + 1] = bg[1]; bgData[q + 2] = bg[2];
        }
        const continuation = pos + side * 2;
        if (continuation >= 0 && continuation < span) {
          const c = Math.max(0, Math.min(cross - 1, Math.round(center)));
          const o = rgb(continuation, c);
          if (Math.hypot(o[0] - r, o[1] - g, o[2] - b) < 38)
            runs.push({ pos, cross: center, width: run.length, r, g, b });
        }
        run = [];
      };
      for (const px of boundary) {
        if (Math.abs(px.l - bgLuma) <= 32) { flush(); continue; }
        const prev = run[run.length - 1];
        if (prev && (px.c - prev.c > 2 || Math.abs(px.p - prev.p) > 2)) flush();
        run.push(px);
      }
      flush(); groups.push(runs);
    }
    const [negative, positive] = groups;
    const used = new Uint8Array(positive.length), matched: Corridor[] = [];
    for (const a of negative) {
      let best = -1, bestScore = Infinity;
      for (let j = 0; j < positive.length; j++) {
        if (used[j]) continue;
        const b = positive[j], distance = b.pos - a.pos;
        const slope = Math.abs(a.cross - b.cross) <= distance * 0.55;
        const color = Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
        const widthRatio = Math.min(a.width, b.width) / Math.max(a.width, b.width);
        if (distance <= 1 || !slope || color >= 42 || widthRatio < 0.5) continue;
        const score = color + Math.abs(a.cross - b.cross) * 2 + Math.abs(a.width - b.width);
        if (score < bestScore) { best = j; bestScore = score; }
      }
      if (best >= 0) { used[best] = 1; matched.push({ a, b: positive[best], axis }); }
    }
    return matched;
  }

  private static paintCorridor(pixels: Uint8ClampedArray, dil: Uint8Array,
    w: number, h: number, corridor: Corridor): void {
    const { a, b, axis } = corridor, distance = b.pos - a.pos;
    const span = axis ? w : h, cross = axis ? h : w;
    const idx = (p: number, c: number): number => axis ? c * w + p : p * w + c;
    for (let p = a.pos + 1; p < b.pos; p++) {
      const t = (p - a.pos) / distance, center = a.cross + (b.cross - a.cross) * t;
      const half = Math.max(0.5, (a.width * (1 - t) + b.width * t) * 0.5);
      const color = [a.r * (1 - t) + b.r * t, a.g * (1 - t) + b.g * t, a.b * (1 - t) + b.b * t];
      for (let c = Math.max(0, Math.floor(center - half - 0.5)); c <= Math.min(cross - 1, Math.ceil(center + half + 0.5)); c++) {
        const i = idx(p, c);
        if (!dil[i]) continue;
        const d = Math.abs(c - center), alpha = d <= half - 0.5 ? 1 : Math.max(0, Math.min(1, half + 0.5 - d));
        const q = i * 4;
        for (let ch = 0; ch < 3; ch++) pixels[q + ch] = color[ch] * alpha + pixels[q + ch] * (1 - alpha);
        pixels[q + 3] = 255;
      }
    }
    void span; void h;
  }
}
