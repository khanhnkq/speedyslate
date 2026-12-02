import { describe, expect, it } from 'vitest';
import { BorderlessTextGate as Gate } from '../../src/worker/borderless-text-gate';
import { DialogueItem } from '../../src/shared/types';

function image(w = 180, h = 60, fill = 180) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set([fill, fill, fill, 255], i);
  return { data, width: w, height: h };
}
function item(text: string, confidence = 0.9, box = { x: 0, y: 0, width: 60, height: 24 }): DialogueItem {
  return { id: text, originalText: text, confidence, box };
}

describe('BorderlessTextGate', () => {
  it('admits outlined black text with a white halo on a light-grey wall', () => {
    const img = image(100, 24, 222);
    for (let y = 5; y < 19; y++) for (let x = 8; x < 92; x++) {
      const edge = (x % 11 < 2 && y % 6 < 4) || (x % 17 < 3 && y % 8 < 5);
      const halo = (x % 11 < 4 && y % 6 < 6) || (x % 17 < 5 && y % 8 < 7);
      if (edge) img.data.set([15, 15, 15, 255], (y * img.width + x) * 4);
      else if (halo) img.data.set([252, 252, 252, 255], (y * img.width + x) * 4);
    }
    expect(Gate.isPlausibleBorderlessDialogue(img, { x: 0, y: 0, width: 100, height: 24 })).toBe(true);
  });
  it('admits outlined dialogue over lined art and retains dialogue text', () => {
    const img = image();
    for (let y = 15; y < 40; y++) for (let x = 5; x < 175; x++) {
      const v = (x % 9 < 3 && y % 5 === 0) ? 15 : (x % 7 < 2 ? 248 : 180);
      img.data.set([v, v, v, 255], (y * img.width + x) * 4);
    }
    const b = { x: 0, y: 14, width: 180, height: 28 };
    expect(Gate.isPlausibleBorderlessDialogue(img, b)).toBe(true);
    expect(Gate.shouldKeepBorderlessItem(img, item("don't wanna go.", 0.9, b), false)).toBe(true);
    expect(Gate.shouldKeepBorderlessItem(img, item('Sorry, AD...', 0.9, b), false)).toBe(true);
  });

  it('rejects short borderless noise and low contrast clothing print', () => {
    const dark = image(120, 50, 35);
    for (const t of ['o-y', 'EF', '3', '9']) expect(Gate.shouldKeepBorderlessItem(image(), item(t, t === 'o-y' ? 0.52 : t === 'EF' ? 0.67 : t === '3' ? 0.73 : 0.97), false)).toBe(false);
    expect(Gate.isLowContrastPrintedArt(dark, { x: 0, y: 0, width: 120, height: 50 })).toBe(true);
    expect(Gate.shouldKeepBorderlessItem(dark, item('Wo', 0.95, { x: 0, y: 0, width: 120, height: 50 }), false)).toBe(false);
    expect(Gate.shouldKeepBorderlessItem(dark, item('ering', 0.95, { x: 0, y: 0, width: 120, height: 50 }), false)).toBe(false);
  });

  it('rejects clipped lowercase fragments while keeping punctuated dialogue', () => {
    const img = image(180, 60);
    expect(Gate.shouldKeepBorderlessItem(img, item('ering', 0.77, { x: 8, y: 8, width: 44, height: 20 }), false)).toBe(false);
    expect(Gate.shouldKeepBorderlessItem(img, item('Bye~', 0.8, { x: 30, y: 8, width: 44, height: 20 }), false)).toBe(true);
    expect(Gate.shouldKeepBorderlessItem(img, item('Sorry, AD...', 0.9, { x: 30, y: 8, width: 100, height: 20 }), false)).toBe(true);
  });

  it('admits wide tilted outlined dialogue and rejects giant short hallucinations in clean bubbles', () => {
    const img = image(320, 100, 180);
    for (let y = 12; y < 70; y++) for (let x = 5; x < 310; x++) {
      const v = (x % 8 < 2 || y % 7 === 0) ? 15 : (x % 6 < 2 ? 248 : 180);
      img.data.set([v, v, v, 255], (y * img.width + x) * 4);
    }
    const box = { x: 4, y: 8, width: 306, height: 77 };
    expect(Gate.isPlausibleBorderlessDialogue(img, box)).toBe(true);
    for (const text of ['o-y', 'o1-4y']) {
      expect(Gate.shouldKeepBorderlessItem(image(260, 140), item(text, 0.52, { x: 8, y: 8, width: 220, height: 120 }), true)).toBe(false);
    }
  });

  it('keeps short enclosed dialogue and genuine CJK dialogue', () => {
    for (const t of ['OH.', 'AH', 'NO']) expect(Gate.shouldKeepBorderlessItem(image(), item(t), true)).toBe(true);
    expect(Gate.shouldKeepBorderlessItem(image(), item('なにこれ？', 0.9), false)).toBe(true);
    expect(Gate.shouldKeepBorderlessItem(image(), item('괜찮아?', 0.9), false)).toBe(true);
    expect(Gate.isScriptMismatch('一二', ['...OH,', 'MAMOOMAM...?'])).toBe(true);
    expect(Gate.isScriptMismatch('なにこれ？', [])).toBe(false);
    expect(Gate.isScriptMismatch('なにこれ？', ['あれは？'])).toBe(false);
  });
});
