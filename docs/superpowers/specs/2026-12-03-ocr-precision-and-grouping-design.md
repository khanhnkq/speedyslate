# SpeedySlate Phase 3: OCR Precision, Tilted Grouping & Rim Separation — Design Spec

**Date:** 2026-12-03
**Status:** Approved (Pure Algorithmic, 0 MB extra ONNX models, AMO-compliant)

## 1. Problems Targeted (Directly Observed on 10-Page Dual-Preset E2E)
1. **Tightly stacked small lines bleed into each other during OCR rec (`page-2-team-members`)**:
   - In `page-2` hexagon (`y=5189..5225`), lines are `8px` tall with only a `2px` vertical gap (`y=5198..5199`).
   - `PaddleRecEngine.prepareCrop` adds `padY = 3px` unconditionally, pulling the top rows of `MEMBERS MAINTAINS THEIR` into `EACH OF THE TEAM`, causing both v6 (`EALHUFTHETEAM`) and v5 (`EALHUF IHE`) to misread line 1.
2. **Fuchidori dark-ink-in-white-halo text destroyed by Otsu cleaning (`page-3-sorry-ad`)**:
   - `Sorry, AD...` (`x=106, y=5052, w=134, h=43`) is black lettering inside a white halo over a dark coat (`otsuT=145`, `belowFrac=0.678`, `bgStd=35.9`).
   - `RecCropCleaner.cleanCropToMask` infers `textIsDark = false` and paints all dark pixels (including the black letters) with brown coat average, leaving only puffy white halo blobs (`v6` drops it completely; `v5` reads `Sory AD..`).
3. **Tilted multi-line bubble splits line 1 and deletes line 3 (`page-3` `THE USERS WILL BE...`)**:
   - At `angleDeg = 6`, axis-aligned `box.height` inflates from `~20px` to `42–49px`.
   - `BubbleAggregator.groupHorizontalLines` checks `verticalGap < -lastBox.height * 0.5`, rejecting stacked tilted lines (`verticalGap = -26`, `-29`). Then `deduped` deletes middle line 3 (`COME AFTER GIVING SUCH`) because its AABB overlaps bubble `2+4` with `IoU = 0.49 > 0.45`.
4. **Outside handwritten text straddling bubble rim merges into speech bubble (`page-6-shirt-logo-and-bubble`)**:
   - `Mamoomam dolls~` (`x=106..262, y=105..151, h=46`) straddles the bottom-right rim of the `OH, THIS IS CUTE, SOOHYUN.` (`h=26`) bubble. Because the dark rim lies inside `botBox` (`y=103..140`) rather than inside the white gap `y=95..103`, `BubbleWallDetector.hasHorizontalWallBetween` misses it and merges them into one cluster, breaking both benchmark separation and bubble chamber extraction.
5. **Single-character CJK SFX hallucinations on Latin-dominant pages (`page-10` `人`, `石.`)**:
   - On `ppocr-v6-multilingual`, untranslated Korean SFX (`슥`, `음...`) on pale backgrounds pass `inCleanBubble` as 1-char CJK (`人`, `石.`) despite every dialogue line on the page being Latin.

## 2. Architecture (2 Modular Algorithmic Tasks + Independent Copilot Audit Gate)
- **Task 1 (`src/worker/rec-crop-cleaner.ts`, `src/worker/paddle-rec.ts`)**:
  - Sibling-aware vertical crop clamping in `PaddleRecEngine.prepareCrop`: pass `boxes`, clamp vertical pixel read strictly to the midpoint between horizontally-overlapping vertically-adjacent sibling boxes, and synthesize clean local background paper padding (`>= 4px` for tiny `bh0 <= 14` lines) so neighboring ink never enters the rec crop.
  - Fuchidori dark-ink-in-white-halo extraction in `RecCropCleaner.cleanCropToMask`: when a crop has high background variance, a dark/mid outer ring (`ringMedian < 190`), dark ink cores (`luma <= 70`, `>= 2%` of pixels), and bright white halos (`luma >= 210`, `>= 5%` of pixels) bordering `>= 45%` of dark core pixels within Chebyshev distance `<= 4`, output crisp halo-bordered dark strokes on pure white (`255,255,255`) so `ColorSampler` does not invert the letters.
- **Task 2 (`src/worker/line-grouping-utils.ts`, `src/worker/bubble-aggregator.ts`, `src/worker/borderless-text-gate.ts`, `src/worker/ocr.worker.ts`)**:
  - Extract `src/worker/line-grouping-utils.ts` (keeping `bubble-aggregator.ts <= 495` lines):
    - `effectiveLineHeight(box)` from `quad` perpendicular edge.
    - Same-tilt stacked-line grouping via center-to-center `dy` against `effH` (`0.35 * effH .. 2.65 * effH`), plus `deduped` protection against deleting disjoint-text lines when `IoU <= 0.72` and `lcsRatio < 0.35`.
    - `hasRimStraddleSeparation(pageImg, topBox, botBox)` detecting when a taller or horizontally shifted `botBox` straddles a curved dark bubble rim separating it from `topBox`'s clean flat interior.
  - Add `BorderlessTextGate.isPageScriptSfxOutlier(item, pageItems)` and wire into `ocr.worker.ts` (`!translateSfx`): drop standalone 1–2 char CJK-only items on pages with `>= 3` Latin dialogue lines and `0` multi-char (`>= 2`) CJK lines.

## 3. Global Constraints
- Every file in `src/` strictly `<= 500` lines (`bubble-aggregator.ts <= 495`, `paddle-rec.ts <= 495`).
- Zero new runtime dependencies, 0 MB extra ONNX models, AMO-compliant (no remote code, no eval).
- All existing 282 tests + new TDD tests + `type-check` + `build:chrome` + `build:firefox` + 10-page dual-preset E2E (`12/12` benchmark PASS on both `ppocr-v6-multilingual` and `ppocr-v5-english-fast`, `ovalBubbleFillRate >= 80%`, `flatOnTexturedCount === 0`, perf within budget) must pass.
