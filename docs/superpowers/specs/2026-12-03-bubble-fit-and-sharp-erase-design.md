# SpeedySlate Phase 2: Real-Shape Bubble Fitting & Sharp Algorithmic Text Erasing — Design Spec

**Date:** 2026-12-03  
**Status:** Approved (Pure Algorithmic, 0 MB extra ONNX models)

## 1. Problems Targeted
1. **Text overflowing non-rectangular / pointed speech bubbles** (e.g., hexagonal bubble on `page-2` where lines 1 and 4 pierce the angled top/bottom corners):
   - `BubbleGeometry` uses outer bounding `chamberBox` with 5–6% inset, reaching pointed vertices.
   - `TextAutoFitter` assumes `Math.max(0.55, Math.sqrt(1 - 0.75 * normY^2))` — overestimating top/bottom chord width on hexagons, diamonds, and spiky bubbles, and maximizing font size to 100% height.
2. **Blurry / smudged text erasure** (`telea: 64` across 10 pages):
   - Adjacent text lines' dark ink enters `ringOuter` and `KNOWN` pixels of neighboring line crops, pulling grey ink smudges into Telea and pushing near-flat chat/narration boxes (`0.4%–1.8%` outliers) out of flat fill into blurry Telea.
   - `EraseMasker` lacks a 2D linear color-plane fill (`'plane'`) for smooth gradients/chat boxes.
   - Isotropic Telea FMM (`radius = 3`) smears sharp artwork/texture/hair/gradients instead of copying real local texture.

## 2. Architecture (3 Modular Algorithmic Layers + Benchmark Gate)
- **Layer A (`src/worker/chamber-profile.ts`, `bubble-chamber.ts`, `bubble-geometry.ts`, `text-auto-fitter.ts`, `overlay-renderer.ts`)**:
  - Extract `safeTextBox` (eroded by `>= 5px` via `distToEdge` and trimmed at pointed tips where row width `< 45%` of max interior width) + 12-bin normalized `chamberProfile` from the actual bubble mask `solid`.
  - Fit every wrapped line against `Math.min(profileAt(lineTop), profileAt(lineBot))` with vertical breathing room (`<= 84%` usable height).
- **Layer B (`src/worker/erase-pipeline.ts`, `fuchidori-mask.ts`, `erase-masker.ts`)**:
  - Pass overlapping `siblingBoxes` into `EraseMasker.buildPatch` to mask out adjacent lines' ink from ring statistics and inpaint `KNOWN` donors.
  - Add 2D linear `PlaneFitFill` tier (`dbg.path = 'plane'`) between `'flat'` and inpainting when `rmse <= 8.5` and `planeOutlierRatio < 0.04` (sharp gradient/chat box fill with zero blur, while still blocking structured railings/frames!).
- **Layer C (`src/worker/exemplar-inpaint.ts`, `structure-inpaint.ts`)**:
  - Implement a fast 0-MB Criminisi priority exemplar patch-match (`5×5` patches, local search radius `18px`, edge-gradient priority `C(p) * D(p)`, respecting `siblingMask` and `borderShield`) for textured/art backgrounds (`maskArea >= 48`), compositing matched structural corridors (`StructureInpaint`) cleanly on top and falling back to Telea only when valid `5×5` known source patches are unavailable.

## 3. Global Constraints
- Every file in `src/` strictly `<= 500` lines (keep `bubble-aggregator.ts <= 495`).
- Zero new runtime dependencies, 0 MB extra ONNX models, AMO-compliant.
- All existing 270+ tests + new TDD tests + Chrome/Firefox builds + 10-page dual-preset E2E must pass.
