import { BoundingBox, DialogueItem } from '../shared/types';
import { PagePixelBuffer } from './bubble-wall-detector';
import { SfxGate } from './sfx-gate';

const CJK = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/g;
const luma = (d: Uint8ClampedArray, i: number) => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;

/** Filters non-bubble OCR candidates using their visual stroke and script context. */
export class BorderlessTextGate {
  public static isPageScriptSfxOutlier(item: DialogueItem, pageItems: DialogueItem[]): boolean {
    const text = item.originalText.trim();
    const cjkCount = (text.match(CJK) || []).length;
    const latinCount = (text.match(/[A-Za-z]/g) || []).length;
    if (cjkCount < 1 || cjkCount > 2 || latinCount > 0) return false;

    let latinLines = 0;
    let multiCjkLines = 0;
    for (const pageItem of pageItems) {
      if (pageItem === item) continue;
      const t = pageItem.originalText.trim();
      const cjk = (t.match(CJK) || []).length;
      if (
        (((t.match(/[A-Za-z]{2,}/g) || []).length >= 2)
          || ((t.match(/[A-Za-z]/g) || []).length >= 4))
        && cjk === 0
      ) {
        latinLines++;
      }
      if (cjk >= 2 && (t.match(/[A-Za-z]/g) || []).length === 0) {
        multiCjkLines++;
      }
    }
    return latinLines >= 3 && multiCjkLines === 0;
  }

  public static isPlausibleBorderlessDialogue(img: PagePixelBuffer, box: BoundingBox): boolean {
    const effH = box.quad
      ? Math.hypot(box.quad[3][0] - box.quad[0][0], box.quad[3][1] - box.quad[0][1])
      : (box.width / Math.max(1, box.height) >= 2.8 ? box.height * 0.55 : box.height);
    if (effH < 10 || effH > 56 || box.height > 95 || box.width < 36 ||
      (box.width / Math.max(1, box.height) < 1.45 && box.height > 36) ||
      SfxGate.isTiltedQuad(box, 20) || this.isLowContrastPrintedArt(img, box)) return false;
    const { data, width, height } = img;
    const x0 = Math.max(0, Math.floor(box.x)), x1 = Math.min(width - 1, Math.ceil(box.x + box.width) - 1);
    const y0 = Math.max(0, Math.floor(box.y)), y1 = Math.min(height - 1, Math.ceil(box.y + box.height) - 1);
    let dark = 0, bright = 0, absDark = 0, absBright = 0, transitions = 0, previous = 0, n = 0;
    const local: number[] = [];
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) local.push(luma(data, (y * width + x) * 4));
    if (local.length < 40) return false;
    const sorted = local.slice().sort((a, b) => a - b), mid = sorted[sorted.length >> 1];
    const brightThresh = mid >= 195 ? Math.min(244, mid + 14) : Math.min(244, mid + 36);
    const darkThresh = Math.max(45, mid - 42);
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
      const v = luma(data, (y * width + x) * 4);
      if (v <= darkThresh) dark++;
      if (v >= brightThresh) bright++;
      if (v <= 75) absDark++;
      if (v >= 225) absBright++;
      const cls = v <= darkThresh ? 1 : v >= brightThresh ? 2 : 0;
      if (cls && previous && cls !== previous) transitions++;
      if (cls) previous = cls;
      n++;
    }
    const df = dark / n, bf = bright / n;
    const absDarkFrac = absDark / n, absBrightFrac = absBright / n;
    return (df > 0.025 && bf > 0.025) ||
      (absDarkFrac >= 0.03 && absBrightFrac >= 0.03 && transitions >= 4) ||
      (transitions >= Math.max(4, box.width * 0.04) && df > 0.04 && bf > 0.04);
  }

  public static isLowContrastPrintedArt(img: PagePixelBuffer, box: BoundingBox): boolean {
    const { data, width, height } = img;
    const x0 = Math.max(0, Math.floor(box.x)), x1 = Math.min(width - 1, Math.ceil(box.x + box.width) - 1);
    const y0 = Math.max(0, Math.floor(box.y)), y1 = Math.min(height - 1, Math.ceil(box.y + box.height) - 1);
    const vals: number[] = [];
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) vals.push(luma(data, (y * width + x) * 4));
    if (!vals.length) return false;
    vals.sort((a, b) => a - b);
    const q = (p: number) => vals[Math.floor((vals.length - 1) * p)];
    return q(0.5) < 95 && q(0.9) - q(0.1) < 75 && q(0.9) < 175;
  }

  public static shouldKeepBorderlessItem(img: PagePixelBuffer, item: DialogueItem, inCleanBubble: boolean): boolean {
    const text = item.originalText.trim(), conf = item.confidence ?? 0;
    if (!text) return false;
    const cjkCount = (text.match(CJK) || []).length;
    if ((item.box.height >= 60 && conf < 0.72 && text.length <= 5) ||
        (/^[a-zA-Z0-9]{1,2}\s*[-–—]\s*[a-zA-Z0-9]{1,2}$/.test(text) && conf < 0.75)) return false;
    if (inCleanBubble) {
      if (cjkCount || /\b(OH\.?|AH|NO|YES|OK|\.\.\.)\b/i.test(text)) return true;
      return !/^(?:\d|[Ddw])$/i.test(text) || Boolean(item.box.kind === 'dialogue' && /^(?:OH\.?|AH|NO|YES|OK)$/i.test(text));
    }
    if (this.isLowContrastPrintedArt(img, item.box)) return false;
    if (!/\s/.test(text) && /^[a-z]+$/.test(text) && text.length <= 5 &&
      (conf < 0.90 || item.box.x <= 16 || item.box.x + item.box.width >= img.width - 16)) return false;
    if (/^[A-Z][a-z]+[~!?….,]+$/.test(text) && text.length <= 5 && conf >= 0.78) return true;
    if (/^[\w]{1,2}$/u.test(text)) return false;
    if (text.length <= 5 && (conf < 0.78 || /^[a-zA-Z0-9]\s*[-–—]\s*[a-zA-Z0-9]$/.test(text) || (cjkCount && /[A-Za-z]/.test(text) && conf < 0.80))) return false;
    if (cjkCount && cjkCount <= 3 && conf < 0.78) return false;
    if (cjkCount >= 2 && conf >= 0.78) return true;
    const words = text.match(/[A-Za-z]{2,}/g) || [];
    if (words.length >= 2) return conf >= 0.45;
    return (text.match(/[A-Za-z]/g) || []).length >= 4 && conf >= 0.72 && /^[A-Za-z][A-Za-z'~,.!?… -]*$/.test(text);
  }

  public static isScriptMismatch(text: string, siblingTexts: string[]): boolean {
    if (!siblingTexts.length) return false;
    const cjk = (text.match(CJK) || []).length;
    const latin = (text.match(/[A-Za-z]{2,}/g) || []).length > 0;
    if (cjk && !latin) return siblingTexts.some(s => (s.match(/[A-Za-z]{2,}/g) || []).length > 0 && !(s.match(CJK) || []).length);
    if (latin && !cjk) return siblingTexts.some(s => (s.match(CJK) || []).length > 0 && !(s.match(/[A-Za-z]{2,}/g) || []).length);
    return false;
  }
}
