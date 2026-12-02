import { describe, expect, it } from 'vitest';
import { evaluateResults } from '../../test-harness/eval_benchmark.mjs';

function makePages() {
  const pages = Array.from({ length: 10 }, (_, index) => ({
    fileName: `page-${index + 1}.jpg`,
    timings: { detMs: 4000, recMs: 3000 },
    bubbles: Array.from({ length: 5 }, () => ({
      hasChamber: true,
      isOval: true,
      patchKinds: ['bubble'],
      patchRingOutliers: [0.01]
    })),
    rawLines: [] as Array<{ text: string; conf: number; box: { x: number; y: number; width: number; height: number } }>
  }));
  const add = (page: number, text: string, x: number, y: number, conf = 0.95) => {
    pages[page - 1].rawLines.push({ text, conf, box: { x, y, width: 100, height: 30 } });
  };
  add(2, 'EACH OF THE TEAM', 20, 5120); add(2, 'MEMBERS MAINTAINS THEIR INDIVIDUALITY', 20, 5200);
  add(3, 'THE USERS WILL BE DISAPPOINTED', 20, 4580); add(3, 'SAY GOODBYE', 20, 4660);
  add(3, 'Sorry, AD...', 20, 4890);
  add(6, "IT'S VERY CUTE", 40, 5950); add(6, 'SORRY, I DIDN\'T MEAN IT THAT WAY', 380, 5980);
  add(9, "...OH, MAMOOMAM...", 60, 7200); add(9, "WHAT'S WITH THE MASCOT COSTUME?", 60, 7400);
  add(10, 'KOREAN SFX', 40, 1100);
  add(1, 'SOME OTHER TEXT', 40, 3800);
  pages[5].bubbles.push({ originalText: 'OH, THIS IS CUTE, SOOHYUN.', box: { x: 20, y: 80, width: 240, height: 60 }, hasChamber: false, isOval: null, patchKinds: [], patchRingOutliers: [] });
  pages[8].bubbles.push({ originalText: '...OH, MAMOOMAM...', box: { x: 60, y: 7180, width: 200, height: 50 } });
  return pages;
}

describe('evaluateResults', () => {
  const expectCheckFailure = (mutate: (pages: ReturnType<typeof makePages>) => void, name: string) => {
    const pages = makePages();
    mutate(pages);
    const result = evaluateResults(pages);
    expect(result.checks.find((item) => item.name === name)?.passed, `${name} should fail`).toBe(false);
  };

  it('fails baseline-like OCR, flat-on-textured patches, and performance', () => {
    const pages = makePages();
    pages[2].rawLines.push({ text: 'NT', conf: 0.5, box: { x: 20, y: 4600, width: 40, height: 20 } });
    pages[8].rawLines.push({ text: '一二', conf: 0.6, box: { x: 20, y: 7200, width: 40, height: 20 } });
    pages[8].bubbles.push({ originalText: '一二 MAMOOMAM', box: { x: 20, y: 7190, width: 180, height: 30 } });
    for (const bubble of pages.flatMap((page) => page.bubbles).slice(0, 32)) bubble.patchKinds = ['flat'];
    pages[0].bubbles[0].patchRingOutliers = [0.15];
    pages.forEach((page) => { page.timings = { detMs: 8000, recMs: 4000 }; });
    const result = evaluateResults(pages, 'ppocr-v6-multilingual');
    expect(result.passed).toBe(false);
    expect(result.metrics.ovalBubbleFillRate).toBeLessThan(0.8);
    expect(result.metrics.flatOnTexturedCount).toBe(1);
    expect(result.checks.some((item) => item.name === 'page-3-users-goodbye' && !item.passed)).toBe(true);
    expect(result.checks.some((item) => item.name === 'page-9-cjk-artifact' && !item.passed)).toBe(true);
  });

  it('passes when regression checks and preset performance budget are met', () => {
    const result = evaluateResults(makePages(), 'ppocr-v6-multilingual');
    expect(result.checks.filter((item) => !item.passed)).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.metrics.ovalBubbleFillRate).toBe(1);
    expect(result.metrics.medianPageMs).toBe(7000);
    expect(result.checks.every((item) => item.passed)).toBe(true);
  });

  it('fails flat patches with missing or invalid ring telemetry', () => {
    expectCheckFailure((pages) => { pages[0].bubbles[0].patchKinds = ['flat']; pages[0].bubbles[0].patchRingOutliers = [null]; }, 'flatOnTexturedCount');
    expectCheckFailure((pages) => { pages[0].bubbles[0].patchKinds = ['flat']; pages[0].bubbles[0].patchRingOutliers = [Number.NaN]; }, 'flatOnTexturedCount');
    expectCheckFailure((pages) => { pages[0].bubbles[0].patchKinds = ['flat']; delete (pages[0].bubbles[0] as { patchRingOutliers?: number[] }).patchRingOutliers; }, 'flatOnTexturedCount');
  });

  it('fails empty, missing, and partial page timings', () => {
    expect(evaluateResults([]).checks.find((item) => item.name === 'perfBudget')?.passed).toBe(false);
    expectCheckFailure((pages) => { delete (pages[0] as { timings?: unknown }).timings; }, 'perfBudget');
    expectCheckFailure((pages) => { pages[0].timings = { detMs: 5000 } as { detMs: number; recMs: number }; }, 'perfBudget');
    expectCheckFailure((pages) => { pages[0].timings = {}; }, 'perfBudget');
    expectCheckFailure((pages) => { pages[0].timings = { recMs: 500 } as { detMs: number; recMs: number }; }, 'perfBudget');
  });

  it('rejects NT anywhere in page-3 target text and Sorry/AD outside its band', () => {
    expectCheckFailure((pages) => { pages[2].rawLines.push({ text: 'USERS DISAPPOINTED GOODBYE NT', conf: 0.9, box: { x: 20, y: 4600, width: 200, height: 20 } }); }, 'page-3-users-goodbye');
    expectCheckFailure((pages) => { pages[2].rawLines = pages[2].rawLines.filter((line) => !line.text.includes('Sorry')); pages[2].rawLines.push({ text: 'Sorry, AD...', conf: 0.9, box: { x: 20, y: 5200, width: 120, height: 30 } }); }, 'page-3-sorry-ad');
  });

  it('rejects malformed page-6 OCR and standalone sweat-drop digits', () => {
    expectCheckFailure((pages) => { pages[5].rawLines.push({ text: 'M S IT Y TI DINT', conf: 0.6, box: { x: 120, y: 5980, width: 180, height: 30 } }); }, 'page-6-separated-dialogue');
    expectCheckFailure((pages) => { pages[5].rawLines.push({ text: '3', conf: 0.9, box: { x: 20, y: 5910, width: 20, height: 20 } }); }, 'page-6-separated-dialogue');
    expectCheckFailure((pages) => { pages[5].rawLines.push({ text: '3', conf: 0.9, box: { x: 46, y: 6040, width: 20, height: 20 } }); }, 'page-6-separated-dialogue');
  });

  it.each(['한', 'あ', '一', '\u3400', '\u30A2'])('rejects page-9 script noise in the OH/MAMOOMAM bubble band: %s', (script) => {
    expectCheckFailure((pages) => { pages[8].bubbles.push({ originalText: `${script} MAMOOMAM`, box: { x: 40, y: 7200, width: 180, height: 30 } }); }, 'page-9-cjk-artifact');
  });

  it('rejects missing page-9 bubble text and missing handwritten phrase', () => {
    expectCheckFailure((pages) => { pages[8].bubbles = pages[8].bubbles.filter((bubble) => !String(bubble.originalText ?? '').includes('MAMOOMAM')); }, 'page-9-cjk-artifact');
    expectCheckFailure((pages) => { pages[8].rawLines = pages[8].rawLines.filter((line) => !line.text.includes('MASCOT COSTUME')); }, 'page-9-handwritten');
  });

  it('rejects malformed page-9 handwritten OCR despite a separate clean phrase', () => {
    expectCheckFailure((pages) => { pages[8].rawLines.push({ text: "What'sith eotcosues", conf: 0.6, box: { x: 50, y: 7350, width: 200, height: 30 } }); }, 'page-9-handwritten');
  });

  it.each([
    ['EF', 3800], ['5', 1000], ['9', 9000]
  ])('rejects page-1 noise token %s', (text, y) => {
    expectCheckFailure((pages) => { pages[0].rawLines.push({ text, conf: 0.9, box: { x: 20, y, width: 20, height: 20 } }); }, 'page-1-no-sfx-noise');
  });

  it('rejects page-2 MEMEACH concatenation', () => {
    expectCheckFailure((pages) => { pages[1].rawLines.push({ text: 'MEMEACHOMTNEATEAYHEIR', conf: 0.6, box: { x: 20, y: 5200, width: 220, height: 30 } }); }, 'page-2-team-members');
  });

  it('rejects low-confidence Korean SFX in the page-10 band', () => {
    expectCheckFailure((pages) => { pages[9].rawLines.push({ text: '어색', conf: 0.55, box: { x: 20, y: 1100, width: 40, height: 20 } }); }, 'page-10-korean-sfx');
  });

  it('rejects page-10 o-y hallucination in the narrowed band', () => {
    expectCheckFailure((pages) => { pages[9].rawLines.push({ text: 'o-y', conf: 0.9, box: { x: 20, y: 1137, width: 40, height: 20 } }); }, 'page-10-korean-sfx');
  });
});
