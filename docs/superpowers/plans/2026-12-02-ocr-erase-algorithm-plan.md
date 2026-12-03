# SpeedySlate OCR & Text-Erase Algorithmic Upgrade — Implementation Plan

> **For agentic workers:** Implement via Orca orchestration: Codex (`--agent codex --model gpt-6-luna --effort medium`) executes each task using TDD; Codex (`--agent codex --model gpt-5.6-terra --effort high`) audits each task and sends Luna back to fix any failure until PASS; the coordinator performs the final E2E benchmark & visual audit before accepting. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Improve OCR detection/recognition accuracy and text-erasing visual quality across both WebGPU presets (`ppocr-v6-multilingual`, `ppocr-v5-english-fast`) using pure 0 MB algorithms, verified against 10 real webtoon strips (`test-harness/images/page-1.jpg`..`page-10.jpg`) before acceptance.

**Architecture:** Upgrade the worker pipeline in 6 modular, SRP-compliant layers: (1) automated 10-page E2E benchmark & visual crop harness, (2) tilt-aware/valley-based line splitting with 5° deskew, (3) borderless outlined-dialogue recovery with smart post-OCR noise/wall gating, (4) strict flat-ring guard + through-stroke shield + fuchidori-tight masking, (5) structure-preserving directional seam inpainting before Telea FMM, and (6) chamber-anchored `BubbleFiller` with 2D linear color-plane fitting.

**Tech Stack:** TypeScript 5.7, Vitest 5.1, Vite 6.1, ONNX Runtime Web (WebGPU), OffscreenCanvas, Node.js E2E CDP harness (`test-harness/`).

**Spec:** `docs/superpowers/specs/2026-12-02-ocr-erase-algorithm-design.md`

## Global Constraints

- Every source file in `src/` MUST stay strictly `<= 500` lines (proactively split helpers before 420 lines).
- Zero new runtime dependencies and 0 MB extra ONNX models.
- AMO review compliance: no `eval()`, no `new Function()`, no remote code execution; `npm run build:chrome` and `npm run build:firefox` must pass.
- All 202 existing unit tests (`npm test`) and `npm run type-check` must remain green at every task boundary.
- Both WebGPU presets (`ppocr-v6-multilingual` and `ppocr-v5-english-fast`) must pass the 10-page E2E benchmark gate before final acceptance.

## Review Focus

1. **Inverted dark bubbles (white text on black/navy bubble)**: `TiltedLineSplitter`, `FuchidoriMask.refineFuchidoriMask`, and `PlaneFitFill` must preserve light-on-dark polarity without inverting the mask into the bubble background — pinned by tests in Tasks 2, 4, and 6.
2. **Short valid 1–2 letter dialogue inside bubbles (`"OH."`, `"AH"`, `"NO"`, `"I"` inside a sentence)**: `BorderlessTextGate` and `OcrNoiseFilter` must never drop genuine short dialogue inside enclosed bubbles or merge-recovered `"I"` — pinned by tests in Task 3.
3. **Bubble wall tangent to text (welded glyph touching oval outline)**: `Through-Stroke Shield` and chamber-anchored `BubbleFiller` must shield the outer bubble rim while still erasing glyph strokes welded to its inner face — pinned by tests in Tasks 4 and 6.
4. **Diagonal railing / angled panel frame crossing a text box**: `StructureInpaint` must reconnect both vertical/slanted (up to ~28° from vertical) and horizontal structural lines without smearing across empty background when no opposite-side match exists — pinned by tests in Task 5.
5. **CJK pages / legitimate CJK vertical or horizontal dialogue (`ppocr-v6-multilingual`)**: Script-mismatch filtering in `ChamberGapScanner` and `BorderlessTextGate` must only suppress isolated CJK noise inside a Latin-dominant bubble/cluster or low-confidence borderless SFX, never suppressing real Japanese/Korean/Chinese dialogue bubbles — pinned by tests in Task 3.

---

### Task 1: Automated 10-Page Benchmark Evaluator & Diagnostic Telemetry

**Files:**
- Modify: `src/worker/erase-masker.ts:15-17` (extend `ErasePatchDbg.dbg` with `ringOutlierRatio?: number; structureBridges?: number`)
- Modify: `test-harness/app_src.ts:91-106` (export `patchRingOutliers` and `patchBridges` in `summarySnapshot`)
- Modify: `test-harness/run_e2e.mjs:235-248` (add optional `--crops` / tiled full-height PNG support so regions at `y >= 8000` are also capturable)
- Create: `test-harness/eval_benchmark.mjs`
- Test: `tests/worker/eval-benchmark.test.ts` (unit test the benchmark scoring logic exported from `test-harness/eval_benchmark.mjs`)

**Interfaces:**
- Consumes: `test-harness/results.json`, `test-harness/results_ppocr-v5-english-fast.json`
- Produces: `evaluateResults(pages, presetId): { passed: boolean; metrics: BenchmarkMetrics; checks: CheckResult[] }` in `test-harness/eval_benchmark.mjs`; CLI `node test-harness/eval_benchmark.mjs <jsonPath> [--preset=<id>]` returning exit code 0 on pass, 1 on fail (plus `--baseline` report mode).

- [ ] **Step 1: Write failing unit test for benchmark evaluator**

Create `tests/worker/eval-benchmark.test.ts` testing `evaluateResults`:
- Fails on baseline-like mock data (low `ovalBubbleFillRate = 0.36`, `"NT"` at page-3 y=4600, `"一二"` at page-9 y=7200, `ringOutlierRatio = 0.15` on a `'flat'` patch).
- Passes when all regression checks, `ovalBubbleFillRate >= 0.80`, `flatOnTexturedCount === 0`, and timing budgets are satisfied.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/worker/eval-benchmark.test.ts`
Expected: FAIL with module not found (`test-harness/eval_benchmark.mjs`).

- [ ] **Step 3: Implement `ErasePatchDbg` telemetry fields, `app_src.ts` snapshot fields, `run_e2e.mjs` full-height crop/tile capture, and `test-harness/eval_benchmark.mjs`**

- In `src/worker/erase-masker.ts`, add optional `ringOutlierRatio?: number` and `structureBridges?: number` to `ErasePatchDbg['dbg']`.
- In `test-harness/app_src.ts`, add `patchRingOutliers` and `patchBridges` arrays to `summarySnapshot`.
- In `test-harness/run_e2e.mjs`, keep fast 8000px full-page PNG capture and also capture lower-page strip (`y=7500..height`) as `<name>_part2.png` whenever `res.height > 8000`, so `y > 8000` regions are visually inspectable.
- In `test-harness/eval_benchmark.mjs`, export `evaluateResults(pages, presetId)` implementing every check listed in Spec §5.1, plus a CLI entrypoint printing a clear tabular report.

- [ ] **Step 4: Run tests & baseline report**

Run: `npx vitest run tests/worker/eval-benchmark.test.ts && node test-harness/eval_benchmark.mjs test-harness/results.json --report-only`
Expected: Unit test PASS; baseline report runs cleanly and lists the exact baseline failures we observed.

- [ ] **Step 5: Verify type-check and commit**

Run: `npm run type-check`
Commit changes for Task 1.

---

### Task 2: Tilt-Aware & Valley-Based Line Splitting + 5° Deskew

**Files:**
- Create: `src/worker/tilted-line-splitter.ts` (`<= 280` lines)
- Modify: `src/worker/polygon-deskew.ts:15-19` (`shouldWarp` threshold `>= 5`)
- Modify: `src/worker/line-segmenter.ts` (integrate `findValleySplitRows` and `splitTiltedLines`; keep `<= 420` lines)
- Modify: `src/worker/paddle-det.ts:150-229` (allow merging compatible-tilt adjacent words and short-token horizontal merge like `"I"` + `"really"`)
- Modify: `src/worker/ocr.worker.ts:269-277` (trigger `LineSegmenter.segmentLines` at `b.height >= 36`)
- Test: `tests/worker/tilted-line-splitter.test.ts`
- Test: `tests/worker/polygon-deskew.test.ts` (verify/update threshold assertions if any pin `10°`)

**Interfaces:**
- Consumes: `PolygonDeskew.minAreaQuad`, `PolygonDeskew.shouldWarp`, `ImageUtils.clampBox`
- Produces:
  - `TiltedLineSplitter.findValleySplitRows(rowInk: Int32Array, h: number, minLineH?: number): { startY: number; height: number }[]`
  - `TiltedLineSplitter.splitTiltedLines(img: { data: Uint8ClampedArray; width: number; height: number }, box: BoundingBox, otsuT: number, textIsDark: boolean, canvasW: number, canvasH: number): BoundingBox[] | null`
  - `PolygonDeskew.shouldWarp(angleDeg?: number): boolean` returning `Math.abs(angleDeg) >= 5`

- [ ] **Step 1: Write failing unit tests in `tests/worker/tilted-line-splitter.test.ts`**

Tests must cover:
1. Synthetic 4-line text block tilted at `+7°` (mimicking `page-3` `"THE USERS..."`): `splitTiltedLines` returns 4 distinct line boxes, each carrying `quad` and `angleDeg` within `±3°` of `+7°`.
2. Synthetic 2-line text block tilted at `-8°` (mimicking `page-6` `"I'M SORRY..."`): returns 2 line boxes with `angleDeg` within `±3°` of `-8°`.
3. Tight horizontal 2-line block with 1–2px descender bridge (mimicking `page-2` `"EACH OF THE TEAM / MEMBERS..."`): `findValleySplitRows` splits cleanly into 2 bands.
4. Inverted dark bubble (white text tilted at `+6°` on black background — Review Focus #1): splits into 2 clean bands with `textIsDark = false`.
5. Clean single-line horizontal box: returns `null` (does not over-split a single line).
6. `PaddleDetEngine` horizontal merge: merges `"I"` (`14×26`) + `"really"` (`64×26`) separated by `26px` gap on same baseline, AND merges two boxes both tilted at `-6°`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/worker/tilted-line-splitter.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `TiltedLineSplitter` and wire into `LineSegmenter`, `PolygonDeskew`, `PaddleDetEngine`, and `ocr.worker.ts`**

- Implement `src/worker/tilted-line-splitter.ts` per Spec §5.2 (`findValleySplitRows` + angle sweep `[-14..+14]` step `2°` projecting ink onto rotated Y' axis and mapping each band's ink bounds back to page-space `Quad4`).
- Update `PolygonDeskew.shouldWarp` to `Math.abs(angleDeg) >= 5`.
- Update `LineSegmenter.segmentLines` to try valley splitting when standard thresholding returns 1 tall band (`h >= 34`), and call `TiltedLineSplitter.splitTiltedLines` when `h >= 42` still yields 1 band.
- Update `PaddleDetEngine.mergeHorizontalBoxes` to allow compatible-tilt pairs (`Math.abs(angA - angB) <= 6 && Math.abs(angA) <= 18`) and narrow-token gap tolerance (`1.25 * maxH` when `min(wA, wB) <= maxH * 0.9`).
- Lower `ocr.worker.ts:271` threshold from `b.height >= 42` to `b.height >= 36`.

- [ ] **Step 4: Run unit tests & full suite**

Run: `npx vitest run tests/worker/tilted-line-splitter.test.ts tests/worker/polygon-deskew.test.ts && npm test`
Expected: ALL PASS, every touched file `<= 450` lines.

- [ ] **Step 5: Commit Task 2**

---

### Task 3: Borderless Outlined Dialogue Recovery & Smart Post-OCR Noise / Wall Gating

**Files:**
- Create: `src/worker/borderless-text-gate.ts` (`<= 240` lines)
- Modify: `src/worker/sfx-gate.ts` (keep `<= 430` lines; export shared helpers or delegate borderless dialogue checks cleanly)
- Modify: `src/worker/chamber-gap-scanner.ts` (reject figure-8 thin horizontal divider wall bridges)
- Modify: `src/worker/bubble-wall-detector.ts` (detect thin 2–3px dark speech-bubble outlines spanning the gap between adjacent bubbles/external text)
- Modify: `src/worker/ocr.worker.ts` (raise pre-OCR tilt cutoff to `20°`, route borderless `fuchidori` dialogue candidates through OCR, apply `BorderlessTextGate.shouldKeepBorderlessItem` + gap-box script mismatch check post-OCR)
- Test: `tests/worker/borderless-text-gate.test.ts`
- Test: `tests/worker/chamber-gap-scanner.test.ts` & `tests/worker/bubble-wall-detector.test.ts`

**Interfaces:**
- Consumes: `PagePixelBuffer`, `BoundingBox`, `DialogueItem`, `SfxGate.hasFlatNeutralInterior`, `SfxGate.isCleanFlatBackground`
- Produces:
  - `BorderlessTextGate.isPlausibleBorderlessDialogue(pageImg: PagePixelBuffer, box: BoundingBox): boolean`
  - `BorderlessTextGate.shouldKeepBorderlessItem(pageImg: PagePixelBuffer, item: DialogueItem, hasChamber: boolean): boolean`
  - `BorderlessTextGate.isScriptMismatch(text: string, siblingTexts: string[]): boolean`

- [ ] **Step 1: Write failing unit tests in `tests/worker/borderless-text-gate.test.ts` + extend gap/wall tests**

Tests must cover:
1. Outlined (`fuchidori`) horizontal text on grey textured/lined art (`height = 28`, `width = 180`, mimicking `"don't wanna go."` / `"Sorry, AD..."`): `isPlausibleBorderlessDialogue` returns `true`; `shouldKeepBorderlessItem` keeps `"don't wanna go."` and `"Sorry, AD..."`.
2. Short low-confidence/artifact borderless noise (`"o-y"` conf `0.52`, `"EF"` conf `0.67`, `"3"` conf `0.73`, `"9"` conf `0.97`, `"Wo"` on dark low-contrast fabric): `shouldKeepBorderlessItem` returns `false`.
3. Short valid dialogue inside an enclosed bubble (`"OH."`, `"AH"`, `"NO"` with `hasChamber = true` — Review Focus #2): `shouldKeepBorderlessItem` returns `true`.
4. Genuine CJK dialogue (`"なにこれ？"`, `"괜찮아?"` with `siblingTexts` also CJK or `conf >= 0.78` — Review Focus #5): NOT dropped; isolated CJK `"一二"` recovered as a `gapBox` inside an English cluster (`["...OH,", "MAMOOMAM...?"]`): `isScriptMismatch` returns `true` and drops it.
5. `ChamberGapScanner` figure-8 test: two vertically stacked bubbles separated by a 2–3px curved horizontal black outline — `recoverMissedLines` does NOT emit a box on the divider outline.
6. `BubbleWallDetector`: detects a 2px black bubble outline between two lines 14px apart (`hasHorizontalWallBetween` returns `true`), preventing `...OH,` / `MAMOOMAM...?` wall erasure and `"OH, THIS IS CUTE"` / external `"Mamoomam dolls~"` over-merging.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/worker/borderless-text-gate.test.ts tests/worker/chamber-gap-scanner.test.ts tests/worker/bubble-wall-detector.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `BorderlessTextGate` and update `chamber-gap-scanner.ts`, `bubble-wall-detector.ts`, and `ocr.worker.ts`**

Follow Spec §5.3 exactly. Keep every file `< 440` lines.

- [ ] **Step 4: Run unit tests & full suite**

Run: `npx vitest run tests/worker/borderless-text-gate.test.ts tests/worker/sfx-gate.test.ts tests/worker/chamber-gap-scanner.test.ts tests/worker/bubble-wall-detector.test.ts && npm test`
Expected: ALL PASS.

- [ ] **Step 5: Commit Task 3**

---

### Task 4: Strict Flat-Ring Guard, Through-Stroke Shield & Fuchidori-Tight Mask

**Files:**
- Create: `src/worker/fuchidori-mask.ts` (`<= 240` lines)
- Modify: `src/worker/border-shield.ts` (add `shieldThroughStrokes`, keep `<= 390` lines)
- Modify: `src/worker/erase-masker.ts` (integrate `evaluateFlatRing`, `refineFuchidoriMask`, expanded quad clip, and emit `dbg.ringOutlierRatio`; keep `<= 430` lines)
- Test: `tests/worker/fuchidori-and-through-stroke.test.ts`

**Interfaces:**
- Consumes: `InnerTextRect`, `BorderShieldResult`, `buildDarkProximityMask`
- Produces:
  - `evaluateFlatRing(data: Uint8ClampedArray, lumas: Uint8Array, dil: Uint8Array, borderShield: Uint8Array, walls: WallBounds, w: number, h: number): { r: number; g: number; b: number; std: number; outlierRatio: number } | null`
  - `refineFuchidoriMask(raw: Uint8Array, lumas: Uint8Array, localBg: number, isBgLight: boolean, inside: Uint8Array, borderShield: Uint8Array, w: number, h: number, boxH: number): { mask: Uint8Array; isFuchidori: boolean }`
  - `computeCurvedBorderShield(...)` now also shields continuous thin-to-medium through-strokes crossing `innerRect` from opposite crop edges.

- [ ] **Step 1: Write failing unit tests in `tests/worker/fuchidori-and-through-stroke.test.ts`**

Tests must cover:
1. **Railing crossing text on flat grey wall** (mimicking user's screenshot `"really"` over dark vertical staircase bar):
   - `evaluateFlatRing` returns `null` (does NOT classify as `'flat'`), and `EraseMasker.buildPatch` outputs `dbg.path !== 'flat'` (takes inpaint path).
   - `computeCurvedBorderShield` shields the vertical railing pixels outside the text's white halo (railing above/below and non-overlapping pixels are NOT erased).
2. **Dark text with 5px white `fuchidori` halo on grey/gradient background**:
   - `refineFuchidoriMask` marks both dark glyph core and surrounding bright white halo pixels (`alpha = 255` after patch), without expanding unnecessarily into grey background pixels beyond the halo.
3. **Dark bubble (white text on dark background — Review Focus #1)**:
   - `refineFuchidoriMask` does NOT invert or eat dark background; clean flat dark bubble still takes `'flat'` with `std < 10`.
4. **Welded glyph touching oval bubble rim (Review Focus #3)**:
   - Outer oval border stays shielded (`alpha = 0` on border), while glyph strokes inside the bubble are fully erased.
5. **Tilted `localQuad` with trailing punctuation (`...?`)**:
   - Patch covers trailing punctuation inside the expanded quad without painting an axis-aligned rectangle over surrounding hair/wall.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/worker/fuchidori-and-through-stroke.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/worker/fuchidori-mask.ts`, update `src/worker/border-shield.ts` and `src/worker/erase-masker.ts`**

Follow Spec §5.4 strictly. Ensure `ringOutlierRatio` is computed over ALL pixels in `ringOuter \ dil` inside walls (never discarding dark outliers before variance/outlier check!).

- [ ] **Step 4: Run tests & existing erase regression suite**

Run: `npx vitest run tests/worker/fuchidori-and-through-stroke.test.ts tests/worker/erase-bleed.test.ts tests/worker/erase-outline-regression.test.ts tests/worker/curved-border-shield.test.ts tests/worker/seam-and-feather.test.ts && npm test`
Expected: ALL PASS.

- [ ] **Step 5: Commit Task 4**

---

### Task 5: Structure-Preserving Directional Seam Inpaint

**Files:**
- Create: `src/worker/structure-inpaint.ts` (`<= 280` lines)
- Modify: `src/worker/erase-masker.ts` (call `StructureInpaint.inpaintWithStructure` on non-flat path; record `dbg.structureBridges`)
- Test: `tests/worker/structure-inpaint.test.ts`

**Interfaces:**
- Consumes: `InpaintSolver.teleaInpaint`, `featherTeleaAlpha`
- Produces:
  - `StructureInpaint.inpaintWithStructure(data: Uint8ClampedArray, mask: Uint8Array, dil: Uint8Array, w: number, h: number, teleaRadius?: number): { pixels: Uint8ClampedArray; bridgeCount: number }`

- [ ] **Step 1: Write failing unit tests in `tests/worker/structure-inpaint.test.ts`**

Tests must cover:
1. **Vertical dark railing (width 4px, RGB 35,35,35) on light grey wall (RGB 205,205,205)** broken by a 24×20 text mask in the middle:
   - `bridgeCount >= 1`.
   - Center pixels along the reconstructed railing column have luma `<= 75` (railing reconnected continuously, NOT blurred to grey ~190!), while background wall pixels 8px left/right of the railing stay `>= 185`.
2. **Slanted railing (~18° from vertical — Review Focus #4)** broken by a text mask:
   - `bridgeCount >= 1`, pixels along the slanted line inside the mask stay dark (`luma <= 85`).
3. **Horizontal black panel border (height 3px)** broken by `"Bye~"` mask:
   - `bridgeCount >= 1`, horizontal border row inside mask stays dark (`luma <= 75`).
4. **Unmatched edge (dark line ends on top of mask, plain grey below — Review Focus #4)**:
   - `bridgeCount === 0` (does NOT hallucinate a false line across the mask); falls back cleanly to Telea FMM.
5. **Performance sanity**: 160×64 patch completes in `< 15ms` in Node/Vitest.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/worker/structure-inpaint.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/worker/structure-inpaint.ts` and wire into `src/worker/erase-masker.ts`**

Follow Spec §5.5:
- Extract dark/high-contrast runs along top/bottom and left/right 2px known rings around `dil`.
- Match opposite-side runs by RGB distance `< 42`, width ratio `>= 0.5`, and alignment slope `<= 0.55`.
- Rasterize interpolated RGB corridors into a working `rgba` buffer and clear those pixels from `remainingMask` before calling `InpaintSolver.teleaInpaint(workRgba, remainingMask, dil, w, h, teleaRadius)`.
- Apply `featherTeleaAlpha(pixels, mask, w, h)`.

- [ ] **Step 4: Run tests & full suite**

Run: `npx vitest run tests/worker/structure-inpaint.test.ts && npm test`
Expected: ALL PASS.

- [ ] **Step 5: Commit Task 5**

---

### Task 6: Chamber-Anchored BubbleFiller + 2D Linear Plane-Fit Fill

**Files:**
- Create: `src/worker/plane-fit-fill.ts` (`<= 160` lines)
- Modify: `src/worker/bubble-filler.ts` (anchor flood & clip to `chamberBox`, use `PlaneFitFill` for subtle gradients/pastel bubbles; keep `<= 390` lines)
- Modify: `src/worker/erase-pipeline.ts` (ensure `chamberBox` is passed cleanly with sufficient crop margin and `coversLineInk` check remains enforced)
- Test: `tests/worker/plane-fit-and-bubble-filler.test.ts`

**Interfaces:**
- Consumes: `BubbleChamberExtractor.extractChamber`, `ErasePatchDbg`
- Produces:
  - `PlaneFitFill.fitColorPlane(data: Uint8ClampedArray, mask: Uint8Array, w: number, h: number): ColorPlane | null`
  - `PlaneFitFill.samplePlaneRgb(plane: ColorPlane, x: number, y: number): [number, number, number]`

- [ ] **Step 1: Write failing unit tests in `tests/worker/plane-fit-and-bubble-filler.test.ts`**

Tests must cover:
1. **Oval speech bubble whose tail reaches the bottom crop edge (`touchesCropEdge > 2`) with valid `chamberBox`**:
   - `BubbleFiller.buildBubblePatch` succeeds (returns non-null `path: 'bubble'`, `coversLineInk: true`), paints inside the oval chamber, and leaves pixels outside the oval border transparent (`alpha === 0`).
2. **Gradient / pastel speech bubble (top RGB `252,238,242` → bottom RGB `224,205,215`)**:
   - `PlaneFitFill.fitColorPlane` fits with `rmse <= 5`; `BubbleFiller.buildBubblePatch` returns a gradient-matched patch whose top and bottom filled colors match the real gradient within `±6` RGB units (no flat band!).
3. **Dark oval bubble (white text on dark charcoal gradient — Review Focus #1)**:
   - `BubbleFiller.buildBubblePatch` returns a valid dark-filled patch preserving outer art.
4. **Open/borderless text on white panel background (no `chamberBox` and leaks to crop edge)**:
   - `BubbleFiller.buildBubblePatch` still returns `null` (zero bleed regression).
5. **Welded glyph touching inner oval border (Review Focus #3)**:
   - Glyph is completely painted (`coversLineInk: true`) while outer dark border remains `alpha === 0`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/worker/plane-fit-and-bubble-filler.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/worker/plane-fit-fill.ts` and update `src/worker/bubble-filler.ts` & `src/worker/erase-pipeline.ts`**

Follow Spec §5.6 strictly. Keep `bubble-filler.ts <= 390` lines.

- [ ] **Step 4: Run tests & full suite**

Run: `npx vitest run tests/worker/plane-fit-and-bubble-filler.test.ts tests/worker/erase-bleed.test.ts tests/worker/bubble-chamber.test.ts tests/worker/gap-and-erase-regression.test.ts && npm test`
Expected: ALL PASS.

- [ ] **Step 5: Commit Task 6**

---

### Task 7: Full 10-Page Dual-Preset E2E Verification, Visual Audit & Proof

**Files:**
- Verify all modified files in `src/worker/` and `test-harness/`
- Output artifacts (gitignored): `test-harness/results.json`, `test-harness/results_ppocr-v5-english-fast.json`, `/tmp/proof/*.png`

- [ ] **Step 1: Build & static verification**

Run: `npm run type-check && npm test && npm run build:chrome && npm run build:firefox`
Expected: 0 TypeScript errors, 100% Vitest pass, both Chrome and Firefox builds succeed, every modified file in `src/` verified `<= 500` lines via `wc -l`.

- [ ] **Step 2: Run 10-page E2E benchmark on BOTH WebGPU presets**

Run:
```bash
node test-harness/run_e2e.mjs --preset=ppocr-v6-multilingual --no-translate
node test-harness/run_e2e.mjs --preset=ppocr-v5-english-fast --no-translate
node test-harness/eval_benchmark.mjs test-harness/results.json --preset=ppocr-v6-multilingual
node test-harness/eval_benchmark.mjs test-harness/results_ppocr-v5-english-fast.json --preset=ppocr-v5-english-fast
```
Expected: BOTH presets exit 0 (PASS on `ovalBubbleFillRate >= 0.80`, `flatOnTexturedCount === 0`, all regression checks, and performance budget).

- [ ] **Step 3: Generate & visually inspect Before/After proof crops**

Generate side-by-side comparison PNGs in `/tmp/proof/` for all 8 critical failure regions (`p2_multiline`, `p3_nt_and_bubbles`, `p6_multiline_erase`, `p6_top_handwritten`, `p9_handwritten_erase`, `p10_oy`, `p1_ef_narration`, `p10_oval_flat`) and visually verify every crop via `read`. If ANY defect remains, loop back to Luna → Terra audit before final approval.

- [ ] **Step 4: Present final audit report & proof to user**
