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
  return pages;
}

describe('evaluateResults', () => {
  it('fails baseline-like OCR, flat-on-textured patches, and performance', () => {
    const pages = makePages();
    pages[2].rawLines.push({ text: 'NT', conf: 0.5, box: { x: 20, y: 4600, width: 40, height: 20 } });
    pages[8].rawLines.push({ text: '一二', conf: 0.6, box: { x: 20, y: 7200, width: 40, height: 20 } });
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
});
