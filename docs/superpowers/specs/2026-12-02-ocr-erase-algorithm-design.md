# SpeedySlate OCR & Text-Erase Algorithmic Upgrade — Design Spec

**Date:** 2026-12-02  
**Status:** Approved (Approach B — Pure Algorithmic, 0 MB extra ONNX models)  
**Benchmark Dataset:** 10 webtoon strips (`720×13,290..14,000px`) from `love-quest-chapter-1` stored in `test-harness/images/page-1.jpg`..`page-10.jpg`

---

## 1. Intent & Why

Both active WebGPU OCR presets (`ppocr-v6-multilingual` and `ppocr-v5-english-fast`) share the same detector (`ch_PP-OCRv4_det`) and post-processing/erasing pipeline (`SfxGate` → `LineSegmenter` → `ChamberGapScanner` → `PaddleRecEngine` → `EraseMasker` / `BubbleFiller` / `InpaintSolver`).

Empirical baseline evaluation across all 10 webtoon strips (`test-harness/results.json` & `test-harness/results_ppocr-v5-english-fast.json`) plus visual side-by-side inspection exposed 5 systemic algorithmic failures:

1. **Flat-fill destroys background artwork & borders** (`flat: 240`, `bubble: 39`, `telea: 8`): `EraseMasker.buildPatch` filters out dark outliers (`|luma - localBg| <= 38`) when checking whether the surround ring is flat paper. Consequently, text crossing staircase railings, panel frames (`Bye~` on `page-3`), or hair/wall gradients (`What's with the mascot costume...?` on `page-9`) is misclassified as `'flat'` and stamped with a solid block that severs background linework.
2. **64% of enclosed speech bubbles abort `BubbleFiller`** (`38` used `bubble` vs `67` fell back to per-line `flat` despite having a valid `chamberBox`): `BubbleFiller` aborts on `touchesCropEdge > 2` (tail touching ±16px crop) or `openClipContacts > 4`, and uses a single constant RGB instead of handling subtle pastel/gradient interiors.
3. **Multi-line tilted (5–14°) and tight-spaced bubbles collapse into gibberish**: `LineSegmenter` only projects at 0° with a strict ink floor (`max(4, 3% * w)`), and `PolygonDeskew.shouldWarp` requires `>= 10°`. Tilted multi-line blocks (`page-3` `"THE USERS WILL BE DISAPPOINTED..."` → `"Nt"`, `page-6` `"I'M SORRY. I DIDN'T MEAN IT THAT WAY."` → `"M s it y ti dint"`, `page-6` missing `"I-IT'S"`) and tight lines (`page-2` `"EACH OF THE TEAM / MEMBERS MAINTAINS THEIR"` → `"Memeachomtneateayheir"`) fail to split and deskew.
4. **Borderless outlined (`fuchidori`) dialogue is dropped while SFX/shirt prints/borders leak through**: `SfxGate` pre-OCR blocks outlined floating dialogue on art (`"I really don't wanna go."`, `"Sorry, AD..."`), while Korean SFX (`어-색` → `"o-y"`, `탓-탓` → `"EF"`), low-contrast shirt logos (`"Wo"`, `"ering"`), sweat drops (`"3"`), and figure-8 bubble divider walls (`page-9` `"一二"`, which then erases the divider wall!) pass through.
5. **Telea 4px diffusion cannot reconnect structural lines across text masks**: Even when `'flat'` is avoided, isotropic 4px Telea FMM blurs across severed straight lines (railings, panel edges, wall seams).

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **0 MB model footprint increase**: Pure TypeScript/Canvas/TypedArray algorithms running inside the existing Web Worker.
- **3-Tier Text Erasing**:
  - Tier 1 (Clean Bubbles): Raise chamber-detected `bubble` patch utilization from `38/105 (36%)` to `>= 80%`, supporting subtle gradient/pastel bubbles via 2D linear color-plane fitting without bleeding outside borders.
  - Tier 2 (Mask & Shield): Never run `'flat'` when the unfiltered surround ring contains dark artwork/edges; shield continuous through-strokes (railings, panel borders, figure-8 walls) passing across `innerRect`; tightly capture `fuchidori` (dark stroke + bright halo) along tilted quads.
  - Tier 3 (Structure-Preserving Inpaint): Reconnect matching structural edges crossing the erase mask before Telea FMM fills residual regions.
- **Tilt-Aware & Valley-Based OCR Pipeline**:
  - Split both tight horizontal lines and tilted (`5°–14°`) multi-line bubbles, deskewing at `>= 5°` before CTC recognition.
  - Recover borderless `fuchidori` dialogue while suppressing Korean/noise SFX hallucinations, low-contrast shirt text, sweat-drop artifacts, and figure-8 border false positives.
- **Gate Before Apply**: Every task passes TDD unit tests (`vitest`) + `tsc --noEmit` + dual build (`build:chrome`, `build:firefox`), AND the full 10-image E2E benchmark across both WebGPU presets (`ppocr-v6-multilingual` & `ppocr-v5-english-fast`) passes objective metrics + visual proof before final acceptance.

### Non-Goals
- Adding ONNX inpainting models (LaMa/MI-GAN) or switching away from WebGPU PaddleOCR presets.
- Changing translation providers, popup UI, or extension permissions.
- Translating pure stylized SFX when `translateSfx === false`.

### Anti-Goals (Failure Conditions Even If Tests Pass)
- Breaking any of the existing 202 unit tests (39 test files) or introducing bubble-border bleed.
- Violating `AGENTS.md` file size cap (`<= 500 lines` per file; proactively split when approaching 400 lines) or AMO review compliance (no `eval`, no `new Function`, no remote code, readable output).
- Regressing WebGPU page processing latency by >25% on 720×14000px webtoon strips.

---

## 3. Global Constraints

- **File Size Limit**: Every source file strictly `<= 500` lines (target `< 420` lines via modular SRP helpers).
- **Zero New Runtime Dependencies**: Pure TypeScript + standard browser APIs (`OffscreenCanvas`, `Uint8Array`, `Float32Array`, `Int32Array`).
- **AMO Compliance**: No `eval()`, no `new Function()`, no remote script loading; both `npm run build:chrome` and `npm run build:firefox` must succeed cleanly.
- **Dual-Preset Parity**: All improvements must work identically and pass benchmark gates on both `ppocr-v6-multilingual` and `ppocr-v5-english-fast`.
- **Single Responsibility**: New algorithms live in dedicated focused worker modules (`tilted-line-splitter.ts`, `fuchidori-mask.ts`, `structure-inpaint.ts`, `plane-fit-fill.ts`, `borderless-text-gate.ts`).

---

## 4. Approaches Considered

### Approach A — Targeted Threshold Patching (Rejected)
Patch thresholds inside existing `EraseMasker`, `BubbleFiller`, `LineSegmenter`, and `SfxGate` without adding directional inpainting, tilted projection splitting, or 2D plane-fit fill. Faster to implement, but leaves Telea 4px blurring severed railings/frames and cannot reliably split tilted 4-line bubbles or handle gradient bubbles.

### Approach B — 3-Tier Eraser + Rotation-Aware OCR Pipeline (Selected)
Decompose the upgrade into 6 cleanly bounded algorithmic modules + quantitative benchmark harness:
1. **Benchmark Harness Upgrade** (`test-harness/eval_benchmark.mjs`, `test-harness/run_e2e.mjs`, `test-harness/app_src.ts`): Full-height strip capture / crop audit + automated metric gate comparing against baseline.
2. **Tilted & Valley Line Splitting + 5° Deskew** (`src/worker/tilted-line-splitter.ts`, `line-segmenter.ts`, `polygon-deskew.ts`, `paddle-det.ts`, `ocr.worker.ts`).
3. **Borderless Outlined Dialogue Recovery & Noise/Wall Suppression** (`src/worker/borderless-text-gate.ts`, `sfx-gate.ts`, `chamber-gap-scanner.ts`, `bubble-wall-detector.ts`, `ocr-noise-filter.ts`, `ocr.worker.ts`).
4. **Strict Flat-Ring Guard, Through-Stroke Shield & Fuchidori-Tight Mask** (`src/worker/fuchidori-mask.ts`, `border-shield.ts`, `erase-masker.ts`).
5. **Structure-Preserving Directional Seam Inpaint** (`src/worker/structure-inpaint.ts`, `inpaint-solver.ts`, `erase-masker.ts`).
6. **Chamber-Anchored BubbleFiller + 2D Linear Plane-Fit Fill** (`src/worker/plane-fit-fill.ts`, `bubble-filler.ts`, `erase-pipeline.ts`).

---

## 5. Architecture & Module Specifications

### 5.1 Quantitative Benchmark Gate (`test-harness/eval_benchmark.mjs`)
Evaluates `results.json` and `results_ppocr-v5-english-fast.json` against baseline thresholds:
- `ovalBubbleFillRate`: fraction of `hasChamber === true` bubbles whose `patchKinds` includes `'bubble'` — target `>= 0.80` (baseline `0.362`).
- `knownRegressionChecks` on the 10 Love Quest pages:
  - `page-2` (`y≈5180`): contains `"EACH OF THE TEAM"` and `"MEMBERS"` and `"INDIVIDUALITY"` (no `"MEMEACH..."`).
  - `page-3` (`y≈4600`): contains `"USERS"` and `"DISAPPOINTED"` and `"GOODBYE"` (no `"NT"`).
  - `page-3` (`y≈4850..5050`): recovers `"Sorry, AD..."` (case-insensitive substring `"sorry"` + `"ad"`).
  - `page-6` (`y≈5950..6080`): left bubble contains `"IT'S"` + `"VERY CUTE"`, right bubble contains `"SORRY"` + `"MEAN IT THAT WAY"` (no `"M S IT Y TI DINT"`), sweat drop `"3"` suppressed.
  - `page-9` (`y≈7180..7460`): no `"一二"` / CJK artifact in `...OH,` / `MAMOOMAM...?`; `"What's with the mascot costume"` recognized cleanly (no `"eotcosues"`).
  - `page-10` (`y≈1100..1280`): Korean SFX `어-색` not emitted as `"o-y"`.
  - `page-1` (`y≈3800`): Korean SFX `탓-탓` not emitted as `"EF"`; single-digit noise `"5"`, `"9"` suppressed.
  - `page-6` (`y≈510..660`): low-contrast shirt logo `"WO"` / `"ering"` suppressed; `"Mamoomam"` separated from top bubble `"OH, THIS IS CUTE, SOOHYUN."`.
- `maxFlatOnArtViolations`: 0 boxes with high surround edge-ratio using `'flat'` patch (surfaced via `dbg.ringOutlierRatio`).
- `perfBudget`: median `detMs + recMs` per 720×14000px strip within `+25%` of baseline (`<= 10.5s` for v6, `<= 8.5s` for v5).
- Visual crop sheet generator: renders before/after PNG strips for all key regression areas so the final auditor can visually verify every fix.

### 5.2 Tilted & Valley Line Splitting + 5° Deskew
- **`PolygonDeskew.shouldWarp(angleDeg)`**: lower threshold from `10` to `5` degrees.
- **`PaddleDetEngine.mergeHorizontalBoxes`**: allow merging two adjacent words when both share a compatible tilt (`|angleA - angleB| <= 6°` and `|angle| <= 18°`), computing the merged quad/angle; also allow slightly wider horizontal gap (`1.25 * maxH`) when one box is a narrow single-character/short token (`width <= height * 0.9`, e.g., `"I"` next to `"really"`).
- **`TiltedLineSplitter` (`src/worker/tilted-line-splitter.ts`)**:
  - `findValleySplitRows(rowInk: Int32Array, h: number, minLineH = 10)`: detects local minima where `rowInk[y] <= Math.max(2, localPeak * 0.14)` separating peaks of height `>= 10px` (solves tight horizontal lines like `page-2` `"EACH OF THE TEAM / MEMBERS..."`).
  - `splitTiltedLines(imgData, box, otsuT, textIsDark, canvasW, canvasH)`: scans angles `[-14, -12, ..., -4, 4, ..., +14]` degrees. At each angle `θ`, projects ink onto the rotated `y' = (x - cx)*(-sin θ) + (y - cy)*cos θ` axis, scores separation by `(zeroAndValleyBins / activeSpan) * bandCountBonus`. If best `|θ| >= 4°` yields `>= 2` clean bands while 0° yielded 1, projects each band back to page-space `Quad4` + `angleDeg = θ` + tight axis-aligned `BoundingBox`.
- **`ocr.worker.ts`**: invoke `LineSegmenter.segmentLines` for `b.height >= 36` (down from `42`), preserving `quad` and `angleDeg` on output lines so `PaddleRecEngine` warps them horizontal via `PolygonDeskew.warpQuadToHorizontal`.

### 5.3 Borderless Outlined Dialogue Recovery & Smart Post-OCR Gating
- **`ocr.worker.ts` pre-OCR filter**:
  - Raise `isTiltedQuad` pre-filter cutoff from `12°` to `20°` (only extreme diagonal SFX `>20°` dropped pre-OCR).
  - Introduce `BorderlessTextGate.isPlausibleBorderlessDialogueBox(fullPageImg, box)` (`src/worker/borderless-text-gate.ts`): allows through `fuchidori`-outlined horizontal text lines (`aspect >= 1.45` or `height <= 46`, having bright halo + dark ink, NOT giant display SFX `height > 58`) for OCR inspection, tagging them with `kind: 'free'` when background is non-flat.
- **Post-OCR `BorderlessTextGate.shouldKeepBorderlessItem(pageImg, item)`**:
  - Keeps borderless (`kind === 'free'` or non-flat background) items that decode as real dialogue: `>= 2` alphabetic words or `>= 4` letters with high confidence (`>= 0.78`) and valid word structure (not CJK-fragment hallucination on non-CJK page, not random punctuation/mixed noise like `"o-y"`, `"EF"`, `"Wo"`, `"ering"`).
  - Rejects:
    - Standalone 1–2 char non-dialogue tokens on non-flat/no-chamber regions (`"3"`, `"5"`, `"9"`, `"D"`, `"K"`, `"w"`, `"EF"`, `"LA"`, `"WO"`) unless inside an enclosed speech bubble chamber or merged into a sentence.
    - Low-contrast printed-on-artwork/clothing text (`bgLuma < 80` with low ink contrast `< 65` like grey `"LAYER WORKS"` / `"Wo"` / `"ering"` on black T-shirts).
    - Short (`<= 4` chars) low-confidence (`< 0.72`) or hyphenated 1-char fragments (`"o-y"`) sitting on a `fuchidori` Korean SFX stroke.
- **`ChamberGapScanner` figure-8 border wall rejection**:
  - In `buildBandBox`: compute whether ink pixels form a thin continuous horizontal bridge (`thickness <= 6px`, spanning `>= 75%` of chamber width and touching both left and right dark walls). If so, reject as a figure-8 bubble divider wall (fixes `page-9` `"一二"` destroying the divider).
  - In `ocr.worker.ts`: reject any `gapBox` whose recognized script contradicts its cluster's dominant script (e.g., CJK `"一二"` recovered inside an English Latin bubble cluster).
- **`BubbleWallDetector` thin-border sensitivity**:
  - Detect 1–3px dark speech-bubble outline strokes separating adjacent lines (e.g. `...OH,` above `MAMOOMAM...?` on `page-9`, and `"OH, THIS IS CUTE, SOOHYUN."` above external `"Mamoomam dolls~"` on `page-6`) by checking max-dark-run across the probe span in addition to the 60% row ratio.

### 5.4 Strict Flat-Ring Guard, Through-Stroke Shield & Fuchidori-Tight Mask
- **`FuchidoriMask` (`src/worker/fuchidori-mask.ts`)**:
  - `evaluateFlatRing(data, lumas, dil, borderShield, walls, w, h)`: inspects **ALL** pixels in `ringOuter \ dil` inside walls (NO outlier filtering!). Returns flat RGB only if:
    - `nTotal >= 12`
    - fraction of pixels with `|luma - med| > 24` is `< 0.03`
    - `lumaStd < 10`, `maxRgbStd < 11`, and neighbor `edgeRatio < 0.05`.
    - Otherwise returns `null`, forcing structural inpainting.
  - `refineFuchidoriMask(raw, lumas, localBg, inside, borderShield, w, h, boxH)`: when text has a bright white outline (`fuchidori`) around dark strokes on mid/dark/textured background (`localBg <= 230`), seeds from dark glyph cores inside `inside` and grows strictly through contiguous bright-halo pixels (`luma >= Math.max(localBg + 18, 200)`) up to `haloMaxR = Math.min(7, Math.max(4, Math.round(boxH * 0.18)))`, swallowing 100% of the white outline while leaving untouched background art outside the halo!
- **`BorderShield` (`src/worker/border-shield.ts`) — Through-Stroke Shield**:
  - `shieldThroughStrokes(...)`: traces dark 8-connected components touching BOTH opposite crop edges (`(touchTop && touchBot)` or `(touchLeft && touchRight)`) that pass through `innerRect` with consistent thin-to-medium stroke width (`median row/col thickness <= 12px` outside text core) and continue outside the text halo. Protects staircase railings, panel frame borders (`Bye~`), and figure-8 bubble walls from being added to `raw` or `dil` (except the tiny intersection where text ink directly overlaps the railing, which Tier 3 reconnects!).
- **`EraseMasker` (`src/worker/erase-masker.ts`)**:
  - Replace the permissive `ringL` flat-fill check with `FuchidoriMask.evaluateFlatRing`.
  - Apply `FuchidoriMask.refineFuchidoriMask` when bright halo is detected around dark strokes.
  - When `localQuad` is present, expand `localQuad` outward by `4px` along its local axes so clipped trailing punctuation (`...?`) is included without reverting to a bloated axis-aligned box.

### 5.5 Structure-Preserving Directional Seam Inpaint (`src/worker/structure-inpaint.ts`)
- Invoked by `EraseMasker` whenever `evaluateFlatRing` returns `null` (textured art, railings, panel frames, gradients).
- Algorithm (pure TypedArrays, O(maskPerimeter × span), ~1–4ms per patch):
  1. **Edge-Pair Detection**: Scan 2px-thick known bands immediately outside `dil` on top/bottom (for vertical/slanted lines like railings & vertical frame edges) and left/right (for horizontal lines like panel borders & wall trim). Extract strong edge/stroke runs (`|luma - localMedian| > 32` or strong gradient) on opposite sides of the mask.
  2. **Directional Bridge Reconstruction**: For each top-band stroke run centered at `(xTop, yTop)` matched with a bottom-band stroke run `(xBot, yBot)` within `|xTop - xBot| <= spanY * 0.55` and similar RGB (`colorDist < 42`) and similar width (`ratio >= 0.5`):
     - Trace a Bresenham/linear corridor from `(xTop, yTop)` to `(xBot, yBot)` across the mask, linearly interpolating RGB from top & bottom known samples (with width matching the stroke width) and marking those corridor pixels as `KNOWN` seeds for Telea!
     - Repeat symmetrically for horizontal left↔right edges (panel borders under `Bye~`, horizontal wall ledges).
  3. **Residual Telea FMM + Soft Feather**: Run `InpaintSolver.teleaInpaint` on the remaining unseeded mask pixels (now guided by the reconstructed railing/frame corridors as known boundary!), then apply `featherTeleaAlpha`.

### 5.6 Chamber-Anchored BubbleFiller + 2D Linear Plane-Fit Fill
- **`PlaneFitFill` (`src/worker/plane-fit-fill.ts`)**:
  - `fitColorPlane(data, mask, w, h)`: solves 3×3 normal equations (`[1, x, y]`) via closed-form Cramer/Cholesky for R, G, B over non-ink interior pixels. Returns `{ r0, rx, ry, g0, gx, gy, b0, bx, by, rmse }` if `n >= 24 && rmse <= 14`.
  - Paints each pixel `(x, y)` in the bubble paint zone with clamped `r0 + rx*x + ry*y` (matching subtle webtoon bubble gradients & translucent tint seamlessly!). Falls back to constant mean RGB when `stddev < 3`.
- **`BubbleFiller` (`src/worker/bubble-filler.ts`)**:
  - When `chamberBox` is provided (already tail-severed and leak-checked by `BubbleChamberExtractor`):
    - Use `chamberBox` (expanded by `4px` to include inner wall contour) as the flood-fill confinement barrier instead of failing on `touchesCropEdge > 2` caused by the bubble tail extending to the crop edge.
    - Include the full `chamberBox` in `clip` unconditionally (not gated on `touchesCropEdge === 0`), and relax `openClipContacts` when the contact lies strictly on the severed tail neck of `chamberBox`.
    - Use `PlaneFitFill.fitColorPlane` when interior `stddev` is between `3` and `28` (raising pastel/gradient bubble acceptance cleanly).

---

## 6. Execution & Multi-Agent Audit Protocol

- **Implementer**: Orca Codex worker (`--agent codex --model gpt-6-luna --effort medium`) implements each task strictly following TDD (failing test → minimal clean code → passing test).
- **Task Auditor**: Orca Codex worker (`--agent codex --model gpt-5.6-terra --effort high`) audits every completed task against the spec, `AGENTS.md` (`<500` lines, SRP, AMO compliance), and unit tests. Any non-PASS finding is sent directly back to Luna (`gpt-6-luna`) to rework until Terra signs off PASS.
- **Final Auditor (Coordinator)**: Independently runs `npm test`, `npm run type-check`, `npm run build:chrome`, `npm run build:firefox`, runs `test-harness/run_e2e.mjs` + `test-harness/eval_benchmark.mjs` on all 10 images for both WebGPU presets, visually inspects before/after comparison crops of every regression case, and delivers quantitative + visual proof to the user.
