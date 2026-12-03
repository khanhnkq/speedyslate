import { describe, expect, it } from 'vitest';
import { BoundingBox, DialogueItem } from '../../src/shared/types';
import { BubbleAggregator } from '../../src/worker/bubble-aggregator';
import { BorderlessTextGate } from '../../src/worker/borderless-text-gate';
import { PagePixelBuffer } from '../../src/worker/bubble-wall-detector';
import {
  areSameTiltStacked,
  checkHorizontalLineStacking,
  effectiveLineHeight,
  hasRimStraddleSeparation
} from '../../src/worker/line-grouping-utils';

let seq = 0;
function item(text: string, box: BoundingBox, extra: Partial<DialogueItem> = {}): DialogueItem {
  return { id: `task2-${seq++}`, originalText: text, box, ...extra };
}

function buffer(width: number, height: number, fill = 255): PagePixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([fill, fill, fill, 255], i);
  return { data, width, height };
}

function paintRect(img: PagePixelBuffer, x0: number, y0: number, w: number, h: number, luma: number): void {
  for (let y = y0; y < y0 + h && y < img.height; y++) {
    for (let x = x0; x < x0 + w && x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = luma;
      img.data[i + 1] = luma;
      img.data[i + 2] = luma;
    }
  }
}

function tiltedBox(x: number, y: number, width: number, height = 45): BoundingBox {
  return {
    x, y, width, height, angleDeg: 6,
    quad: [[x, y], [x + width, y + 6], [x + width, y + 14], [x, y + 20]]
  };
}

describe('Phase 3 Task 2 — tilted grouping', () => {
  it('never lets effective height exceed a sub-6px box', () => {
    const box: BoundingBox = {
      x: 10,
      y: 10,
      width: 40,
      height: 4,
      quad: [[10, 10], [50, 10], [50, 13.5], [10, 13.5]]
    };
    expect(effectiveLineHeight(box)).toBe(4);
  });

  it('groups four 20px true-height tilted lines despite inflated AABBs', () => {
    const texts = ['THE USERS WILL', 'BE DISAPPOINTED', 'IF YOU DONT COME', 'AFTER GIVING SUCH'];
    const items = texts.map((text, i) => item(text, tiltedBox(100, 50 + i * 20, 220, 42 + i)));
    expect(items.every((d) => effectiveLineHeight(d.box) === 20)).toBe(true);
    expect(checkHorizontalLineStacking(items[0].box, items[1].box, false, false).ok).toBe(true);
    expect(areSameTiltStacked(items[0].box, items[3].box)).toBe(true);

    const out = BubbleAggregator.aggregateDialogues(items, 500, 220);
    expect(out).toHaveLength(1);
    expect(out[0].lineBoxes).toHaveLength(4);
    expect(out[0].originalText).toBe(texts.join(' '));
  });

  it('does not merge two horizontally separated tilted bubbles', () => {
    const items = [
      item('LEFT LINE', tiltedBox(50, 50, 180, 45)),
      item('RIGHT LINE', tiltedBox(400, 50, 180, 45))
    ];
    const out = BubbleAggregator.aggregateDialogues(items, 700, 200);
    expect(out).toHaveLength(2);
  });
});

describe('Phase 3 Task 2 — overlap deduplication', () => {
  it('keeps disjoint text at IoU 0.50 but dedups duplicate text and high-IoU boxes', () => {
    const disjoint = [
      item('ALPHA', { x: 100, y: 100, width: 200, height: 200 }),
      item('ZZZZ', { x: 100, y: 100, width: 100, height: 200 })
    ];
    expect(BubbleAggregator.aggregateDialogues(disjoint, 1000, 1000)).toHaveLength(2);

    const duplicateMid = [
      item('SAME LINE', { x: 100, y: 100, width: 200, height: 200 }),
      item('same line', { x: 100, y: 100, width: 100, height: 200 })
    ];
    expect(BubbleAggregator.aggregateDialogues(duplicateMid, 1000, 1000)).toHaveLength(1);

    const highIou = [
      item('FIRST TEXT', { x: 100, y: 100, width: 200, height: 200 }),
      item('COMPLETELY DIFFERENT', { x: 100, y: 100, width: 150, height: 200 })
    ];
    expect(BubbleAggregator.aggregateDialogues(highIou, 1000, 1000)).toHaveLength(1);
  });
});

describe('Phase 3 Task 2 — rim straddle separation', () => {
  it('separates taller shifted rim-straddling text but preserves normal multiline bubbles', () => {
    const top = { x: 35, y: 68, width: 161, height: 26 };
    const bottom = { x: 106, y: 105, width: 156, height: 46 };
    const rim = buffer(300, 220);
    for (let x = 35; x <= 105; x++) {
      paintRect(rim, x, 120 + (x % 5 === 0 ? 2 : 0), 1, 4, 45);
    }

    expect(hasRimStraddleSeparation(rim, top, bottom)).toBe(true);
    expect(hasRimStraddleSeparation(rim, bottom, top)).toBe(true);
    const out = BubbleAggregator.aggregateDialogues([
      item('CUTE, SOOHYUN.', top),
      item('Mamoomam dolls~', bottom)
    ], 300, 220, undefined, rim);
    expect(out).toHaveLength(2);

    const same = [
      item('LINE ONE', { x: 35, y: 68, width: 161, height: 26 }),
      item('LINE TWO', { x: 35, y: 105, width: 161, height: 26 })
    ];
    expect(BubbleAggregator.aggregateDialogues(same, 400, 300, undefined, rim)).toHaveLength(1);

    const tallerNoRim = buffer(300, 220);
    expect(hasRimStraddleSeparation(tallerNoRim, top, bottom)).toBe(false);
    expect(BubbleAggregator.aggregateDialogues([
      item('CUTE, SOOHYUN.', top),
      item('Mamoomam dolls~', bottom)
    ], 300, 220, undefined, tallerNoRim)).toHaveLength(1);
  });
});

describe('Phase 3 Task 2 — Latin-page CJK SFX gate', () => {
  it('filters single-character CJK SFX after noisy multi-character CJK lines are removed', () => {
    const rawPage = [
      item('Hello world', { x: 0, y: 0, width: 100, height: 20 }),
      item('COME HERE NOW', { x: 0, y: 30, width: 100, height: 20 }),
      item('Goodbye friend', { x: 0, y: 60, width: 100, height: 20 }),
      item('가나다', { x: 150, y: 0, width: 20, height: 20 }),
      item('人', { x: 150, y: 10, width: 20, height: 20 }),
      item('石.', { x: 150, y: 40, width: 20, height: 20 })
    ];
    const filteredPage = rawPage.filter((candidate) => candidate.originalText !== '가나다');
    const cjkSfx = filteredPage.filter((candidate) => candidate.originalText === '人' || candidate.originalText === '石.');

    expect(cjkSfx).toHaveLength(2);
    expect(cjkSfx.map((candidate) => BorderlessTextGate.isPageScriptSfxOutlier(candidate, filteredPage))).toEqual([
      true,
      true
    ]);
  });

  it('drops 1-2 char CJK SFX on Latin pages but keeps CJK manga pages', () => {
    const latinPage = [
      item('Hello world', { x: 0, y: 0, width: 100, height: 20 }),
      item('COME HERE NOW', { x: 0, y: 30, width: 100, height: 20 }),
      item('Goodbye friend', { x: 0, y: 60, width: 100, height: 20 }),
      item('人', { x: 150, y: 10, width: 20, height: 20 }),
      item('石.', { x: 150, y: 40, width: 20, height: 20 })
    ];
    expect(BorderlessTextGate.isPageScriptSfxOutlier(latinPage[3], latinPage)).toBe(true);
    expect(BorderlessTextGate.isPageScriptSfxOutlier(latinPage[4], latinPage)).toBe(true);

    const cjkPage = [
      item('こんにちは', { x: 0, y: 0, width: 100, height: 20 }),
      item('大丈夫', { x: 0, y: 30, width: 100, height: 20 }),
      item('人', { x: 150, y: 10, width: 20, height: 20 })
    ];
    expect(BorderlessTextGate.isPageScriptSfxOutlier(cjkPage[2], cjkPage)).toBe(false);
  });
});
