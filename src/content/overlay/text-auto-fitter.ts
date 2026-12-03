import { OverlayStyler } from './overlay-styler';

export type WidthMeasurer = (text: string, fontPx: number) => number;

const COMIC_FONT_STACK = "'SpeedySlateComic', 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif";

/**
 * TextAutoFitter: Fits translated dialogue inside rectangular or elliptical
 * comic speech bubbles using real Canvas 2D `measureText` (with pure-math
 * fallback in headless Node), rendered CSS display scaling, and elliptical
 * chord width budgets so glyphs never overflow speech bubble borders.
 */
export class TextAutoFitter {
  private static measureCtx: CanvasRenderingContext2D | null | undefined;

  private static sampleProfileWidth(profile: number[], fracY: number): number {
    if (!profile.length) return 1;
    const pos = Math.max(0, Math.min(1, fracY)) * (profile.length - 1);
    return Math.min(profile[Math.floor(pos)] ?? 1, profile[Math.ceil(pos)] ?? 1);
  }

  private static getDefaultMeasurer(): WidthMeasurer {
    if (this.measureCtx === undefined) {
      try {
        if (typeof document !== 'undefined') {
          const c = document.createElement('canvas');
          this.measureCtx = c.getContext('2d');
        } else {
          this.measureCtx = null;
        }
      } catch {
        this.measureCtx = null;
      }
    }

    const ctx = this.measureCtx;
    if (ctx) {
      return (text: string, fontPx: number) => {
        ctx.font = `600 ${fontPx}px ${COMIC_FONT_STACK}`;
        // 1.08 safety multiplier absorbs font-swap metric variance (Patrick Hand vs fallback)
        return ctx.measureText(text).width * 1.08;
      };
    }

    return (text: string, fontPx: number) => {
      let units = 0;
      for (const ch of text) {
        if (ch === ' ') units += 0.32;
        else if (/[\u3000-\u9FFF\uAC00-\uD7AF]/.test(ch)) units += 1.02;
        else if (/\p{Lu}/u.test(ch)) units += 0.66;
        else units += 0.56;
      }
      return units * fontPx;
    };
  }

  public static getLongestWordLength(text: string): number {
    if (!text) return 0;
    const words = text.split(/\s+/);
    let maxLen = 0;
    for (const w of words) {
      const clean = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (clean.length > maxLen) maxLen = clean.length;
    }
    return maxLen;
  }

  public static computeOptimalFontSize(
    boxWidthPx: number,
    boxHeightPx: number,
    text: string
  ): number {
    return this.fitDialogue(boxWidthPx, boxHeightPx, text).fontSize;
  }

  /**
   * Computes CSS font-size, wrapped lines, and pixel padding scaled to the actual
   * rendered DOM width of the comic image (`renderedWidth / naturalWidth`).
   */
  public static fitScaledDialogue(
    naturalBoxWidthPx: number,
    naturalBoxHeightPx: number,
    text: string,
    opts?: {
      naturalWidth?: number;
      renderedWidth?: number;
      elliptical?: boolean;
      widthProfile?: number[];
      measureWidth?: WidthMeasurer;
    }
  ): { fontSize: number; lines: string[]; padX: number; padY: number } {
    const natW = opts?.naturalWidth && opts.naturalWidth > 0 ? opts.naturalWidth : 0;
    const renW = opts?.renderedWidth && opts.renderedWidth > 0 ? opts.renderedWidth : 0;
    const scale = natW > 0 && renW > 0 ? renW / natW : 1;

    const cssW = naturalBoxWidthPx * scale;
    const cssH = naturalBoxHeightPx * scale;
    const elliptical = Boolean(opts?.elliptical);

    const { padX, padY } = OverlayStyler.computePaddingPx(cssW, cssH, elliptical);
    const innerW = Math.max(14, cssW - padX * 2);
    const innerH = Math.max(12, cssH - padY * 2);

    const res = this.fitDialogue(innerW, innerH, text, {
      elliptical,
      widthProfile: opts?.widthProfile,
      measureWidth: opts?.measureWidth,
      minFontPx: 7.5,
      maxFontPx: 22
    });
    return { fontSize: res.fontSize, lines: res.lines, padX, padY };
  }

  /**
   * Computes CSS font-size scaled to the actual rendered DOM width of the comic
   * image (`renderedWidth / naturalWidth`), deducting elliptical safe padding.
   */
  public static computeScaledFontSize(
    naturalBoxWidthPx: number,
    naturalBoxHeightPx: number,
    text: string,
    opts?: {
      naturalWidth?: number;
      renderedWidth?: number;
      elliptical?: boolean;
      widthProfile?: number[];
      measureWidth?: WidthMeasurer;
    }
  ): number {
    return this.fitScaledDialogue(naturalBoxWidthPx, naturalBoxHeightPx, text, opts).fontSize;
  }

  public static fitDialogue(
    boxWidthPx: number,
    boxHeightPx: number,
    text: string,
    opts?: {
      elliptical?: boolean;
      widthProfile?: number[];
      measureWidth?: WidthMeasurer;
      minFontPx?: number;
      maxFontPx?: number;
    }
  ): { fontSize: number; lines: string[] } {
    const trimmed = text.replace(/\s+/g, ' ').trim();
    if (!trimmed) return { fontSize: 12, lines: [] };

    const measure = opts?.measureWidth ?? this.getDefaultMeasurer();
    const elliptical = Boolean(opts?.elliptical);
    const words = trimmed.split(' ').filter((w) => w.length > 0);

    const availW = Math.max(16, boxWidthPx - 4);
    const rawAvailH = Math.max(14, boxHeightPx - 4);
    const useShape = Boolean(opts?.widthProfile?.length) || elliptical;
    const availH = useShape && rawAvailH >= 48 ? rawAvailH * 0.86 : rawAvailH;
    const lineHeightRatio = 1.26;
    const minFs = opts?.minFontPx ?? 9;
    const capFs = opts?.maxFontPx ?? 26;
    const maxFs = Math.min(capFs, Math.max(minFs, Math.floor(
      rawAvailH < 48 ? (rawAvailH + 1) / lineHeightRatio : availH / (useShape ? 1.9 : 1.75)
    )));

    const lineWidthLimit = (lineIdx: number, totalLines: number, lineH: number): number => {
      if (!useShape) return availW;
      const startY = (availH - totalLines * lineH) * 0.5;
      const topFrac = Math.max(0, Math.min(1, (startY + lineIdx * lineH) / availH));
      const botFrac = Math.max(0, Math.min(1, (startY + (lineIdx + 1) * lineH) / availH));
      const midFrac = (topFrac + botFrac) * 0.5;
      if (opts?.widthProfile?.length) {
        return availW * Math.min(this.sampleProfileWidth(opts.widthProfile, topFrac),
          this.sampleProfileWidth(opts.widthProfile, midFrac), this.sampleProfileWidth(opts.widthProfile, botFrac));
      }
      const ellipseAt = (frac: number) => Math.sqrt(Math.max(0.08, 1 - (2 * frac - 1) ** 2 * 0.92));
      return availW * Math.max(0.32, Math.min(ellipseAt(topFrac), ellipseAt(midFrac), ellipseAt(botFrac)));
    };

    for (let fs = maxFs; fs >= minFs; fs -= 0.5) {
      const lineH = fs * lineHeightRatio;
      const maxLines = Math.max(1, Math.floor((availH + 1) / lineH));

      if (!useShape) {
        const lines = this.wrapGreedy(words, fs, () => availW, measure);
        if (lines && lines.length <= maxLines && lines.length * lineH <= availH + 1) {
          return { fontSize: Number(fs.toFixed(1)), lines };
        }
        continue;
      }

      for (let targetN = 1; targetN <= maxLines; targetN++) {
        const blockH = targetN * lineH;
        if (blockH > availH + 1) break;
        const lines = this.wrapGreedy(words, fs, (lineIdx) => lineWidthLimit(lineIdx, targetN, lineH), measure);
        if (lines && lines.length === targetN) {
          return { fontSize: Number(fs.toFixed(1)), lines };
        }
      }
    }

    for (let fs = minFs - 0.5; fs >= 5.5; fs -= 0.5) {
      const lineH = fs * lineHeightRatio;
      const totalLines = Math.max(1, Math.min(Math.floor((availH + 1) / lineH), words.length));
      const lines = this.wrapGreedy(words, fs, (idx) => lineWidthLimit(idx, totalLines, lineH), measure);
      if (lines && lines.length === totalLines) return { fontSize: Number(fs.toFixed(1)), lines };
    }

    const fs = 5.5;
    const lineH = fs * lineHeightRatio;
    const maxLines = Math.max(1, Math.floor((availH + 1) / lineH));
    for (let totalLines = 1; totalLines <= maxLines; totalLines++) {
      const tightest = Math.min(...Array.from({ length: totalLines }, (_, i) => lineWidthLimit(i, totalLines, lineH)));
      const chunks: string[] = [];
      for (const word of words) {
        let chunk = '';
        for (const char of word) {
          if (chunk && measure(chunk + char, fs) > tightest) { chunks.push(chunk); chunk = ''; }
          chunk += char;
        }
        if (chunk) chunks.push(chunk);
      }
      const lines = this.wrapGreedy(chunks, fs, (idx) => lineWidthLimit(idx, totalLines, lineH), measure);
      if (lines && lines.length === totalLines && lines.every((line, idx) => measure(line, fs) <= lineWidthLimit(idx, totalLines, lineH))) {
        return { fontSize: fs, lines };
      }
    }
    return { fontSize: fs, lines: [trimmed] };
  }

  private static wrapGreedy(
    words: string[],
    fs: number,
    maxWidthForLine: (lineIdx: number) => number,
    measure: WidthMeasurer,
    allowOverflowWord = false
  ): string[] | null {
    const lines: string[] = [];
    let cur = '';

    for (const w of words) {
      const limit = maxWidthForLine(lines.length);
      if (limit <= 0) return null;

      if (!cur) {
        if (!allowOverflowWord && measure(w, fs) > limit) return null;
        cur = w;
        continue;
      }

      const candidate = `${cur} ${w}`;
      if (measure(candidate, fs) <= limit) {
        cur = candidate;
      } else {
        lines.push(cur);
        const nextLimit = maxWidthForLine(lines.length);
        if (nextLimit <= 0 || (!allowOverflowWord && measure(w, fs) > nextLimit)) {
          return null;
        }
        cur = w;
      }
    }

    if (cur) lines.push(cur);
    return lines;
  }
}
