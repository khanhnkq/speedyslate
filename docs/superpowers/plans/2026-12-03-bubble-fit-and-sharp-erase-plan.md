# SpeedySlate Phase 2: Real-Shape Bubble Fitting & Sharp Algorithmic Text Erasing — Implementation Plan

**Spec:** `docs/superpowers/specs/2026-12-03-bubble-fit-and-sharp-erase-design.md`  
**Execution:** Orca Codex `gpt-6-luna` (`medium`) implements each task (TDD) → independent fresh Codex `gpt-5.6-terra` (`high`) audits & rejects until PASS → Coordinator runs Final Audit + 10-page dual-preset E2E + visual proof.

## Tasks
- **Task A**: Real Chamber Shape Profile (`src/worker/chamber-profile.ts`, `types.ts`, `bubble-chamber.ts`, `erase-pipeline.ts`, `bubble-aggregator.ts`, `bubble-geometry.ts`, `text-auto-fitter.ts`, `overlay-renderer.ts`) + `tests/content/chamber-profile-and-fitter.test.ts`.
- **Task B**: Sibling-Line Ink Exclusion & 2D Plane-Fit Erase Path (`src/worker/erase-pipeline.ts`, `fuchidori-mask.ts`, `erase-masker.ts`) + `tests/worker/sibling-mask-and-plane-erase.test.ts`.
- **Task C**: Sharp Criminisi Exemplar Patch-Match Inpaint (`src/worker/exemplar-inpaint.ts`, `structure-inpaint.ts`, `erase-masker.ts`) + `tests/worker/exemplar-inpaint.test.ts`.
- **Task D**: Final Audit — Full `npm test`, `type-check`, `build:chrome`, `build:firefox`, 10-page dual-preset E2E (`ppocr-v6-multilingual`, `ppocr-v5-english-fast`), and before/after visual crops (hexagon `page-2`, chat `page-2`, wall/hair `page-9`, `page-3`, `page-6`, `page-10`).
