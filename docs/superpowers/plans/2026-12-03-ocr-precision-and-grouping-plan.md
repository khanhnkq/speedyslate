# SpeedySlate Phase 3: OCR Precision, Tilted Grouping & Rim Separation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans / TDD workflow. Follow every step, keep all `src/` files `<= 500` lines, and commit cleanly after verification.

**Goal:** Fix all remaining OCR precision, tilted multi-line grouping, rim-straddling separation, and Latin-page CJK SFX hallucination issues so both `ppocr-v6-multilingual` and `ppocr-v5-english-fast` pass 12/12 E2E benchmark checks cleanly.

**Architecture:** Task 1 upgrades recognition crop preparation (`rec-crop-cleaner.ts`, `paddle-rec.ts`) with sibling-line vertical clamping and fuchidori dark-ink-in-white-halo extraction. Task 2 adds `src/worker/line-grouping-utils.ts` for tilted-quad stacking and bubble-rim straddle separation, guards disjoint-text deduplication in `bubble-aggregator.ts`, and filters 1–2 char CJK SFX outliers on Latin-dominant pages via `borderless-text-gate.ts` and `ocr.worker.ts`.

**Tech Stack:** TypeScript, Vitest, Vite (Chrome + Firefox MV3), PaddleOCR ONNX Runtime Web.

**Spec:** `docs/superpowers/specs/2026-12-03-ocr-precision-and-grouping-design.md`

## Global Constraints
- Every file in `src/` strictly `<= 500` lines (`bubble-aggregator.ts <= 495`, `paddle-rec.ts <= 495`).
- Zero new runtime dependencies, 0 MB extra ONNX models, AMO-compliant.
- No regressions in existing 282 unit tests, `type-check`, `build:chrome`, or `build:firefox`.
- Execution: Orca `copilot` worker implements each task (TDD) -> fresh independent Orca `copilot` worker audits & rejects until PASS -> Coordinator runs Final Audit + 10-page dual-preset E2E + visual proof.

## Review Focus
1. Genuine white-text-with-dark-outline on bright backgrounds must NOT be mistaken for dark-ink-in-white-halo fuchidori.
2. Sibling vertical clamping must only clamp horizontally overlapping adjacent lines, never clipping single-line ascenders/descenders or tilted quads.
3. Tilted multi-line grouping must not merge two separate horizontally adjacent tilted bubbles (`page-6-separated-dialogue`).
4. Rim-straddle separation must not split valid multi-line dialogue inside normal speech bubbles or slightly indented bottom lines.
5. Latin-page CJK outlier gate must never drop valid CJK dialogue on Japanese/Korean/Chinese manga pages (where `multiCharCjkLines >= 1`).

---

### Task 1: Tight-Line Sibling Clamping & Fuchidori Dark-Ink-in-White-Halo Rec Cleaning
**Files:**
- Modify: `src/worker/rec-crop-cleaner.ts`
- Modify: `src/worker/paddle-rec.ts`
- Test: `tests/worker/rec-crop-fuchidori-and-clamping.test.ts`

- [ ] **Step 1:** Write failing TDD tests in `tests/worker/rec-crop-fuchidori-and-clamping.test.ts` covering:
  - `RecCropCleaner.cleanCropToMask` on synthetic dark-coat (`luma ~ 60`) + white-halo (`luma ~ 250`) + dark-ink (`luma ~ 20`) crop produces dark ink pixels on bright white (`>= 245`) background instead of wiping dark ink.
  - `RecCropCleaner.cleanCropToMask` on genuine white text on uniform dark bubble (`no dark core inside bright strokes`) preserves original white-on-dark behavior.
  - `RecCropCleaner.cleanCropToMask` on white text with dark outline on light background (`ringMedian >= 190`) does NOT trigger fuchidori dark-ink extraction.
  - Sibling clamping helper (exported pure function `computeClampedVerticalCrop(box, padY, boxes, canvasHeight)`) clamps `readTop` and `readBot` to midpoints when sibling lines sit 2px above/below with horizontal overlap, synthesizes top/bottom clean padding (`>= 4px` for `bh0 <= 14`), and leaves isolated lines untouched.
- [ ] **Step 2:** Run `npx vitest run tests/worker/rec-crop-fuchidori-and-clamping.test.ts` and confirm RED.
- [ ] **Step 3:** Implement fuchidori dark-ink-in-white-halo extraction in `src/worker/rec-crop-cleaner.ts` and sibling-clamped vertical crop + clean paper padding in `src/worker/paddle-rec.ts` (keeping both files `<= 495` lines).
- [ ] **Step 4:** Run targeted test, full `npm test`, `npm run type-check`, `npm run build:chrome`, `npm run build:firefox`.
- [ ] **Step 5:** Commit changes cleanly.

---

### Task 2: Tilted-Line Grouping, Rim-Straddling Separation & Latin-Page CJK SFX Gate
**Files:**
- Create: `src/worker/line-grouping-utils.ts`
- Modify: `src/worker/bubble-aggregator.ts`
- Modify: `src/worker/borderless-text-gate.ts`
- Modify: `src/worker/ocr.worker.ts`
- Test: `tests/worker/tilted-grouping-and-cjk-sfx.test.ts`

- [ ] **Step 1:** Write failing TDD tests in `tests/worker/tilted-grouping-and-cjk-sfx.test.ts` covering:
  - 4 tilted lines (`angleDeg = 6`, inflated AABB `h = 42..49`, true quad height `~20`, pitch `~20px`) group into ONE single bubble preserving all 4 lines in top-to-bottom order (`THE USERS WILL BE DISAPPOINTED IF YOU DON'T COME AFTER GIVING SUCH A CUTE GOODBYE...`).
  - Two horizontally separated tilted bubbles do NOT merge.
  - Disjoint-text overlapping boxes with `IoU = 0.50` are NOT silently dropped by `deduped`.
  - Bubble interior lines (`OH, THIS IS`, `CUTE, SOOHYUN.`, `h=26`) do NOT merge with a taller/shifted rim-straddling line (`Mamoomam dolls~`, `h=46`) when a curved dark bubble rim separates them, while normal multi-line bubbles with shorter/indented last lines still merge.
  - `BorderlessTextGate.isPageScriptSfxOutlier` drops 1–2 char CJK-only items (`人`, `石.`) on a page with `>= 3` Latin dialogue lines and `0` multi-char CJK lines, and keeps CJK items on genuine CJK pages (`multiCharCjkLines >= 1`).
- [ ] **Step 2:** Run `npx vitest run tests/worker/tilted-grouping-and-cjk-sfx.test.ts` and confirm RED.
- [ ] **Step 3:** Implement `src/worker/line-grouping-utils.ts`, wire into `src/worker/bubble-aggregator.ts` (strictly `<= 495` lines), add `isPageScriptSfxOutlier` to `src/worker/borderless-text-gate.ts`, and wire into `src/worker/ocr.worker.ts` (`!translateSfx`).
- [ ] **Step 4:** Run targeted test, full `npm test`, `npm run type-check`, `npm run build:chrome`, `npm run build:firefox`.
- [ ] **Step 5:** Commit changes cleanly.

---

### Task 3: Final Audit & Dual-Preset 10-Page E2E + Visual Proof
- Coordinator runs full `type-check`, `npm test`, `build:chrome`, `build:firefox`, line-count verification (`<= 500`), 10-page dual-preset E2E (`ppocr-v6-multilingual` and `ppocr-v5-english-fast`), `eval_benchmark.mjs` (target 12/12 PASS on both presets), and before/after visual crops.
