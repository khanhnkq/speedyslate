import { describe, expect, it } from 'vitest';
import { BubbleGeometry } from '../../src/content/overlay/bubble-geometry';
import { DialogueItem } from '../../src/shared/types';
import { computeCurvedBorderShield } from '../../src/worker/border-shield';
import { EraseMasker } from '../../src/worker/erase-masker';
import * as FuchidoriMask from '../../src/worker/fuchidori-mask';
import { RecCropCleaner } from '../../src/worker/rec-crop-cleaner';
import { TextAutoFitter } from '../../src/content/overlay/text-auto-fitter';

function grayImage(width: number, height: number, value: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data.set([value, value, value, 255], i * 4);
  }
  return data;
}

function setGray(data: Uint8ClampedArray, width: number, x: number, y: number, value: number): void {
  data.set([value, value, value, 255], (y * width + x) * 4);
}

function dialogueAt(y: number, height: number): DialogueItem {
  return {
    id: `line-${y}`,
    box: { x: 120, y, width: 120, height },
    originalText: 'webtoon dialogue'
  };
}

describe('full-page visual defect regressions', () => {
  it('keeps adjacent short bubbles pixel-calibrated on a tall webtoon strip', () => {
    const first = BubbleGeometry.computeCoordinates(dialogueAt(44, 53), 720, 13535);
    const second = BubbleGeometry.computeCoordinates(dialogueAt(102, 52), 720, 13535);
    const firstTop = (first.topPct / 100) * 13535;
    const secondTop = (second.topPct / 100) * 13535;
    const firstCenter = firstTop + first.pixelHeight / 2;

    expect(Math.abs(firstCenter - 70.5)).toBeLessThanOrEqual(2);
    expect(first.pixelHeight).toBeLessThanOrEqual(70);
    expect(secondTop).toBeGreaterThanOrEqual(firstTop + first.pixelHeight);
  });

  it('erases dark-ink white-halo text over a coat without masking distant sky or coat', () => {
    const width = 100;
    const height = 48;
    const data = grayImage(width, height, 105);
    for (let y = 12; y <= 34; y++) {
      for (let x = 70; x < width; x++) setGray(data, width, x, y, 238);
    }

    const darkLetters: Array<[number, number]> = [];
    for (let y = 18; y <= 31; y++) {
      for (const x of [20, 21, 22, 30, 31, 32, 40, 41, 42, 48, 49]) {
        darkLetters.push([x, y]);
      }
    }
    for (const [x, y] of darkLetters) setGray(data, width, x, y, 24);
    for (const [x, y] of darkLetters) {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 12 && nx < 64 && ny >= 12 && ny < 36 && data[(ny * width + nx) * 4] > 80) {
            setGray(data, width, nx, ny, 225);
          }
        }
      }
    }
    for (let y = 18; y <= 31; y++) {
      for (let x = 58; x <= 63; x++) setGray(data, width, x, y, 238);
    }

    const extractDarkBgMask = Reflect.get(FuchidoriMask, 'extractDarkBgFuchidoriMask') as
      | ((lumas: Uint8Array, localBg: number, innerRect: { x0: number; y0: number; x1: number; y1: number }, w: number, h: number, boxH: number) => Uint8Array | null)
      | undefined;
    expect(extractDarkBgMask).toBeTypeOf('function');
    const lumas = new Uint8Array(width * height);
    for (let i = 0; i < lumas.length; i++) lumas[i] = data[i * 4];
    const extracted = extractDarkBgMask!(
      lumas,
      105,
      { x0: 12, y0: 12, x1: 65, y1: 36 },
      width,
      height,
      24
    );
    expect(extracted).not.toBeNull();
    expect(extracted![24 * width + 21]).toBe(1);
    expect(extracted![24 * width + 24]).toBe(1);
    expect(extracted![24 * width + 14]).toBe(0);
    expect(extracted![24 * width + 90]).toBe(0);

    const patch = EraseMasker.buildPatch(
      { data, width, height } as ImageData,
      0,
      0,
      undefined,
      undefined,
      undefined,
      undefined,
      { x0: 12, y0: 12, x1: 65, y1: 36 }
    );

    expect(patch).not.toBeNull();
    const pixels = patch!.pixels as Uint8ClampedArray;
    expect(pixels[(24 * width + 21) * 4 + 3]).toBeGreaterThan(0);
    expect(pixels[(24 * width + 24) * 4 + 3]).toBeGreaterThan(0);
    expect(pixels[(24 * width + 14) * 4 + 3]).toBe(0);
    expect(pixels[(24 * width + 90) * 4 + 3]).toBe(0);
  });

  it('shields a thin top-entering rim without allowing erasure to notch it', () => {
    const width = 100;
    const height = 48;
    const data = grayImage(width, height, 250);
    const lumas = new Uint8Array(width * height).fill(250);
    const innerRect = { x0: 15, y0: 6, x1: 75, y1: 35 };
    const rimPixels: Array<[number, number]> = [];

    for (let x = 4; x <= 41; x++) {
      const centerY = Math.round((x - 4) * 0.3);
      for (let dy = 0; dy < 3; dy++) {
        const y = centerY + dy;
        if (y >= height) continue;
        setGray(data, width, x, y, 25);
        lumas[y * width + x] = 25;
        rimPixels.push([x, y]);
      }
    }
    for (let y = 14; y <= 25; y++) {
      for (let x = 45; x <= 47; x++) {
        setGray(data, width, x, y, 20);
        lumas[y * width + x] = 20;
      }
    }
    const textMap = new Float32Array(width * height);
    for (let y = 14; y <= 25; y++) {
      for (let x = 45; x <= 47; x++) textMap[y * width + x] = 0.9;
    }

    const direct = computeCurvedBorderShield(
      lumas,
      textMap,
      250,
      width,
      height,
      innerRect
    );
    const rimInside = rimPixels.find(([x, y]) =>
      x >= innerRect.x0 && x < innerRect.x1 && y >= innerRect.y0 && y < innerRect.y1
    );
    expect(rimInside).toBeDefined();
    expect(direct.shield[rimInside![1] * width + rimInside![0]]).toBe(1);

    const patch = EraseMasker.buildPatch(
      { data, width, height } as ImageData,
      0,
      0,
      '#fafafa',
      textMap,
      width,
      undefined,
      innerRect
    );
    expect(patch).not.toBeNull();
    const pixels = patch!.pixels as Uint8ClampedArray;
    expect(pixels[(rimInside![1] * width + rimInside![0]) * 4 + 3]).toBe(0);
    expect(pixels[(20 * width + 46) * 4 + 3]).toBeGreaterThan(0);
  });

  it('extracts white-halo lettering and retains adjacent anti-aliased edges', () => {
    const width = 40;
    const height = 24;
    const data = grayImage(width, height, 45);
    for (let y = 4; y <= 19; y++) {
      for (let x = 12; x <= 27; x++) {
        if (x === 12 || x === 27 || y === 4 || y === 19) setGray(data, width, x, y, 250);
      }
    }
    for (let y = 5; y <= 18; y++) {
      for (let x = 13; x <= 26; x++) setGray(data, width, x, y, 20);
    }
    setGray(data, width, 14, 10, 130);
    setGray(data, width, 15, 10, 180);
    setGray(data, width, 16, 10, 190);

    expect(RecCropCleaner.cleanCropToMask({ data, width, height })).toBe(true);

    expect(data[(10 * width + 14) * 4]).toBe(130);
    expect(data[(10 * width + 15) * 4]).toBe(180);
    expect(data[(10 * width + 16) * 4]).toBe(255);
  });

  it('does not report fuchidori extraction for normal or dark-bubble crops', () => {
    const normal = grayImage(40, 24, 245);
    for (let y = 8; y <= 15; y++) {
      for (let x = 10; x <= 25; x++) setGray(normal, 40, x, y, 35);
    }
    const darkBubble = grayImage(40, 24, 25);
    for (let y = 8; y <= 15; y++) {
      for (let x = 10; x <= 25; x++) setGray(darkBubble, 40, x, y, 245);
    }

    expect(RecCropCleaner.cleanCropToMask({ data: normal, width: 40, height: 24 })).toBe(false);
    expect(RecCropCleaner.cleanCropToMask({ data: darkBubble, width: 40, height: 24 })).toBe(false);
  });

  it('tightens extracted fuchidori crops to ink bounds with clean white padding', () => {
    const width = 140;
    const height = 48;
    const data = grayImage(width, height, 255);
    for (let y = 12; y <= 34; y++) {
      for (let x = 20; x <= 120; x++) {
        if ((x + y) % 4 !== 0) setGray(data, width, x, y, 20);
      }
    }

    const tightened = RecCropCleaner.tightenToInkBounds({ data, width, height }, 6, 4);

    expect(tightened).not.toBeNull();
    expect(tightened!.height).toBe(31);
    expect(tightened!.width / tightened!.height).toBeGreaterThan(width / height);
    for (let y = 0; y < tightened!.height; y++) {
      for (let x = 0; x < tightened!.width; x++) {
        if (x >= 6 && x < tightened!.width - 6 && y >= 4 && y < tightened!.height - 4) continue;
        expect(tightened!.data[(y * tightened!.width + x) * 4]).toBe(255);
      }
    }
  });

  it('keeps compact one-line dialogue readable without loosening chamber fits', () => {
    const short = TextAutoFitter.fitScaledDialogue(60, 30, 'Oh.');
    const compact = TextAutoFitter.fitScaledDialogue(160, 34, 'Mamoomam...?');

    expect(short.fontSize).toBeGreaterThanOrEqual(13);
    expect(compact.fontSize).toBeGreaterThanOrEqual(13);
    expect(short.lines).toHaveLength(1);
    expect(compact.lines).toHaveLength(1);

    const widthProfile = [0.35, 0.55, 0.75, 0.9, 1, 1, 1, 1, 0.9, 0.75, 0.55, 0.35];
    const chamber = TextAutoFitter.fitScaledDialogue(
      180,
      110,
      'A thoughtful line through a tall hexagonal chamber.',
      { widthProfile, measureWidth: (text, fontPx) => text.length * fontPx * 0.56 }
    );
    expect(chamber.lines.length * chamber.fontSize * 1.26).toBeLessThanOrEqual(106);
    expect(chamber.lines.length).toBeGreaterThan(1);
  });
});
