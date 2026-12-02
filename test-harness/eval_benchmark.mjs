import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const textOf = (item) => String(item?.text ?? item?.originalText ?? '');
const boxOf = (item) => item?.box ?? item?.boxRect ?? {};
const center = (item) => {
  const box = boxOf(item);
  return { x: Number(box.x ?? 0) + Number(box.width ?? 0) / 2, y: Number(box.y ?? 0) + Number(box.height ?? 0) / 2 };
};
const linesOf = (page) => Array.isArray(page.rawLines) ? page.rawLines : (page.bubbles ?? []);
const inRegion = (item, y0, y1) => {
  const y = center(item).y;
  return y >= y0 && y <= y1;
};
const regionText = (page, y0, y1, predicate = () => true) => linesOf(page)
  .filter((item) => inRegion(item, y0, y1) && predicate(item))
  .map(textOf).join(' ').toUpperCase();
const hasAll = (text, ...needles) => needles.every((needle) => text.includes(needle));
const pageByNumber = (pages, number) => pages.find((page) => new RegExp(`page-${number}(?:\\.|$)`, 'i').test(page.fileName ?? page.name ?? ''));
const check = (checks, name, passed, detail) => checks.push({ name, passed: Boolean(passed), detail });

export function evaluateResults(pages, presetId = 'ppocr-v6-multilingual') {
  const checks = [];
  const allBubbles = pages.flatMap((page) => page.bubbles ?? []);
  const ovalBubbles = allBubbles.filter((bubble) => bubble.hasChamber && bubble.isOval === true);
  const ovalWithBubblePatch = ovalBubbles.filter((bubble) => (bubble.patchKinds ?? []).includes('bubble')).length;
  const ovalBubbleFillRate = ovalBubbles.length ? ovalWithBubblePatch / ovalBubbles.length : 0;
  let flatOnTexturedCount = 0;
  let missingRingTelemetryCount = 0;
  for (const bubble of allBubbles) {
    (bubble.patchKinds ?? []).forEach((kind, index) => {
      if (kind !== 'flat') return;
      const ratio = bubble.patchRingOutliers?.[index];
      if (typeof ratio !== 'number' || !Number.isFinite(ratio)) missingRingTelemetryCount++;
      else if (ratio >= 0.03) flatOnTexturedCount++;
    });
  }
  const validPageTimes = pages.map((page) => {
    const detMs = page.timings?.detMs;
    const recMs = page.timings?.recMs;
    return typeof detMs === 'number' && Number.isFinite(detMs) && detMs >= 0 &&
      typeof recMs === 'number' && Number.isFinite(recMs) && recMs >= 0 ? detMs + recMs : null;
  });
  const missingTimingCount = validPageTimes.filter((duration) => duration === null).length;
  const pageTimes = validPageTimes.filter((duration) => duration !== null).sort((a, b) => a - b);
  const middle = Math.floor(pageTimes.length / 2);
  const medianPageMs = pageTimes.length ? (pageTimes.length % 2 ? pageTimes[middle] : (pageTimes[middle - 1] + pageTimes[middle]) / 2) : 0;
  const metrics = { totalBubbles: allBubbles.length, ovalWithChamber: ovalBubbles.length, ovalWithBubblePatch, ovalBubbleFillRate, flatOnTexturedCount, missingRingTelemetryCount, medianPageMs };

  check(checks, 'ovalBubbleFillRate', ovalBubbleFillRate >= 0.80, `${ovalWithBubblePatch}/${ovalBubbles.length} oval chamber bubbles use bubble patches (${(ovalBubbleFillRate * 100).toFixed(1)}%; target >= 80%)`);
  check(checks, 'flatOnTexturedCount', flatOnTexturedCount === 0 && missingRingTelemetryCount === 0, `${flatOnTexturedCount} flat patches have ringOutlierRatio >= 0.03; ${missingRingTelemetryCount} flat patches lack finite ring telemetry (both targets 0)`);
  const budget = presetId === 'ppocr-v5-english-fast' ? 8500 : 10500;
  const timingDataValid = pages.length > 0 && missingTimingCount === 0;
  check(checks, 'perfBudget', timingDataValid && medianPageMs <= budget, timingDataValid
    ? `median ${medianPageMs.toFixed(0)}ms (budget ${budget}ms for ${presetId})`
    : `missing or invalid timings on ${missingTimingCount} of ${pages.length} pages; perf budget requires non-empty pages and finite non-negative detMs and recMs`);

  const p2 = pageByNumber(pages, 2);
  const p2Text = p2 ? regionText(p2, 5050, 5350) : '';
  check(checks, 'page-2-team-members', Boolean(p2 && hasAll(p2Text, 'EACH OF THE TEAM', 'MEMBERS', 'INDIVIDUALITY') && !p2Text.includes('MEMEACH')), p2 ? `region text: ${p2Text || '(empty)'}` : 'page-2 missing');

  const p3 = pageByNumber(pages, 3);
  const p3a = p3 ? regionText(p3, 4500, 4800) : '';
  const p3Noise = /\bNT\b/i.test(p3a);
  check(checks, 'page-3-users-goodbye', Boolean(p3 && hasAll(p3a, 'USERS', 'DISAPPOINTED', 'GOODBYE') && !p3Noise), p3 ? `region text: ${p3a || '(empty)'}; NT token: ${p3Noise}` : 'page-3 missing');
  const p3b = p3 ? regionText(p3, 4800, 5100) : '';
  check(checks, 'page-3-sorry-ad', Boolean(p3 && hasAll(p3b, 'SORRY', 'AD')), p3 ? `region text: ${p3b || '(empty)'}` : 'page-3 missing');

  const p6 = pageByNumber(pages, 6);
  const p6Region = p6 ? linesOf(p6).filter((item) => inRegion(item, 5900, 6100)) : [];
  const leftText = p6Region.filter((item) => center(item).x < 320).map(textOf).join(' ').toUpperCase();
  const rightText = p6Region.filter((item) => center(item).x >= 320).map(textOf).join(' ').toUpperCase();
  const digitNoise = p6 ? linesOf(p6).some((item) => center(item).x < 100 && center(item).y >= 5900 && center(item).y <= 6100 && /^\s*3\s*$/.test(textOf(item))) : false;
  const malformedRight = /m\s*s\s*it\s*y\s*ti\s*dint/i.test(p6Region.map(textOf).join(' '));
  check(checks, 'page-6-separated-dialogue', Boolean(p6 && hasAll(leftText, "IT'S", 'VERY CUTE') && hasAll(rightText, 'SORRY', 'MEAN IT THAT WAY') && !malformedRight && !digitNoise), p6 ? `left: ${leftText || '(empty)'}; right: ${rightText || '(empty)'}; malformed phrase: ${malformedRight}; standalone 3: ${digitNoise}` : 'page-6 missing');

  const p9 = pageByNumber(pages, 9);
  const p9TargetBubbles = p9 ? (p9.bubbles ?? []).filter((item) => inRegion(item, 7120, 7340) && center(item).x < 350) : [];
  const p9BubbleText = p9TargetBubbles.map(textOf).join(' ');
  const cjk = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(p9BubbleText);
  const hasExpectedBubble = /OH|MAMOOMAM/i.test(p9BubbleText);
  check(checks, 'page-9-cjk-artifact', Boolean(p9 && p9TargetBubbles.length > 0 && hasExpectedBubble && !cjk), p9 ? `${p9TargetBubbles.length} target bubbles; expected OH/MAMOOMAM: ${hasExpectedBubble}; CJK present: ${cjk}; text: ${p9BubbleText || '(empty)'}` : 'page-9 missing');
  const handwritingItems = p9 ? linesOf(p9).filter((item) => inRegion(item, 7320, 7480)) : [];
  const handwriting = handwritingItems.map(textOf).join(' ').toUpperCase();
  const cleanHandwriting = /WHAT'?S\s+WITH\s+THE\s+MASCOT\s+COSTUME/i.test(handwriting);
  const malformedHandwriting = /eotcosues/i.test(handwriting);
  check(checks, 'page-9-handwritten', Boolean(p9 && cleanHandwriting && !malformedHandwriting), p9 ? `handwritten region: ${handwriting || '(empty)'}; malformed eotcosues: ${malformedHandwriting}` : 'page-9 missing');

  const p10 = pageByNumber(pages, 10);
  const p10items = p10 ? linesOf(p10).filter((item) => inRegion(item, 1080, 1290)) : [];
  const isP10Bad = (item) => /o-y/i.test(textOf(item)) || /[\uAC00-\uD7AF]/.test(textOf(item)) ||
    (Number(item.conf ?? item.confidence ?? 1) < 0.72 && textOf(item).trim().length <= 5);
  const p10BadItems = p10items.filter(isP10Bad);
  check(checks, 'page-10-korean-sfx', Boolean(p10 && p10BadItems.length === 0), p10 ? `hallucinated short SFX: ${p10BadItems.map(textOf).join(', ') || 'none'}` : 'page-10 missing');

  const p1 = pageByNumber(pages, 1);
  const p1items = p1 ? linesOf(p1).filter((item) => inRegion(item, 3750, 3900)) : [];
  const p1Noise = p1 ? linesOf(p1).filter((item) => /^\s*[59]\s*$/.test(textOf(item))) : [];
  const p1Bad = p1items.some((item) => /\bEF\b/i.test(textOf(item))) || p1Noise.length > 0;
  check(checks, 'page-1-no-sfx-noise', Boolean(p1 && !p1Bad), p1 ? `noise boxes: ${p1items.filter((item) => /\bEF\b/i.test(textOf(item)) || /^\s*[59]\s*$/.test(textOf(item))).map(textOf).join(', ') || 'none'}` : 'page-1 missing');

  const p6shirt = p6 ? linesOf(p6).filter((item) => inRegion(item, 450, 700)) : [];
  const shirtNoise = p6shirt.some((item) => /\bWO\b|\bERING\b/i.test(textOf(item)));
  const topBubbles = p6 ? (p6.bubbles ?? []).filter((item) => center(item).y < 180 && center(item).x < 300).map(textOf) : [];
  const topBubble = topBubbles.join(' ').toUpperCase();
  const topBubbleHasCute = topBubbles.some((text) => /CUTE|SOOHYUN/i.test(text));
  const topBubbleMergedOutsideText = topBubbles.some((text) => /MAMOOMAM/i.test(text));
  check(checks, 'page-6-shirt-logo-and-bubble', Boolean(p6 && !shirtNoise && topBubbleHasCute && !topBubbleMergedOutsideText && !/mamoom/i.test(topBubble || '')), p6 ? `shirt false positive: ${shirtNoise}; top-left: ${topBubble || '(empty)'}` : 'page-6 missing');
  return { passed: checks.every((result) => result.passed), metrics, checks };
}

function printReport(result) {
  console.log(`Benchmark ${result.passed ? 'PASS' : 'FAIL'}`);
  console.log(`Metrics: ${JSON.stringify(result.metrics)}`);
  for (const item of result.checks) console.log(`${item.passed ? 'PASS' : 'FAIL'} ${item.name}: ${item.detail}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const jsonPath = args.find((arg) => !arg.startsWith('--'));
  const presetId = args.find((arg) => arg.startsWith('--preset='))?.slice('--preset='.length) ?? 'ppocr-v6-multilingual';
  if (!jsonPath) {
    console.error('Usage: node test-harness/eval_benchmark.mjs <resultsJsonPath> [--preset=<id>] [--report-only]');
    process.exit(1);
  }
  try {
    const result = evaluateResults(JSON.parse(fs.readFileSync(jsonPath, 'utf8')), presetId);
    printReport(result);
    if (!args.includes('--report-only') && !result.passed) process.exitCode = 1;
  } catch (error) {
    console.error(`Unable to evaluate ${jsonPath}: ${error.message}`);
    process.exit(1);
  }
}
