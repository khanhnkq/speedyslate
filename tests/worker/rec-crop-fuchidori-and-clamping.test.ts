import { describe, expect, it } from 'vitest';
import * as RecCropCleanerModule from '../../src/worker/rec-crop-cleaner';
import { ColorSampler } from '../../src/worker/color-sampler';
import { PaddleRecEngine } from '../../src/worker/paddle-rec';

const { RecCropCleaner } = RecCropCleanerModule;

function setGray(data: Uint8ClampedArray, width: number, x: number, y: number, value: number): void {
  const p = (y * width + x) * 4;
  data[p] = value;
  data[p + 1] = value;
  data[p + 2] = value;
  data[p + 3] = 255;
}

function makeFuchidoriCrop(): { data: Uint8ClampedArray; width: number; height: number } {
  const width = 40;
  const height = 24;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const value = i < width * height * 0.6
        ? 80 + ((x * 37 + y * 53 + x * y * 17) % 111)
        : 205;
      setGray(data, width, x, y, value);
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x < 2 || x >= width - 2 || y < 2 || y >= height - 2) setGray(data, width, x, y, 130);
    }
  }
  for (let y = 6; y <= 17; y++) {
    for (let x = 17; x <= 20; x++) {
      setGray(data, width, x, y, 20);
    }
  }
  for (let y = 4; y <= 19; y++) {
    for (let x = 15; x <= 22; x++) {
      if (x < 17 || x > 20 || y < 6 || y > 17) setGray(data, width, x, y, 250);
    }
  }

  return { data, width, height };
}

describe('recognition crop fuchidori cleanup and sibling clamping', () => {
  it('keeps dark fuchidori ink on a pure-white background', () => {
    const crop = makeFuchidoriCrop();

    RecCropCleaner.cleanCropToMask(crop);

    const core = (6 * crop.width + 17) * 4;
    expect(crop.data[core]).toBeLessThanOrEqual(85);
    const sample = ColorSampler.analyzeRegion(crop);
    expect(sample.isDark).toBe(false);
    for (let y = 0; y < crop.height; y++) {
      for (let x = 0; x < crop.width; x++) {
        const p = (y * crop.width + x) * 4;
        if (x >= 17 && x <= 20 && y >= 6 && y <= 17) {
          expect(crop.data[p]).toBeLessThanOrEqual(85);
        } else {
          expect(crop.data[p]).toBe(255);
          expect(crop.data[p + 1]).toBe(255);
          expect(crop.data[p + 2]).toBe(255);
        }
      }
    }
  });

  it('extracts dark ink from a low-variance dark coat while preserving plain white bubble text', () => {
    const width = 40;
    const height = 24;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) setGray(data, width, i % width, Math.floor(i / width), 45);
    for (let y = 5; y <= 18; y++) {
      for (let x = 5; x <= 34; x++) setGray(data, width, x, y, 250);
    }
    for (let y = 8; y <= 15; y++) {
      for (let x = 15; x <= 18; x++) setGray(data, width, x, y, 20);
    }
    const crop = { data, width, height };
    expect(RecCropCleaner.measureBgLumaStd(crop)).toBeLessThan(20);

    RecCropCleaner.cleanCropToMask(crop);

    expect(crop.data[(10 * width + 15) * 4]).toBe(20);
    expect(crop.data[0]).toBe(255);
    expect(ColorSampler.analyzeRegion(crop).isDark).toBe(false);

    const bubbleWidth = 32;
    const bubbleHeight = 20;
    const bubble = new Uint8ClampedArray(bubbleWidth * bubbleHeight * 4);
    for (let i = 0; i < bubbleWidth * bubbleHeight; i++) {
      setGray(bubble, bubbleWidth, i % bubbleWidth, Math.floor(i / bubbleWidth), 45);
    }
    for (let y = 7; y <= 12; y++) {
      for (let x = 12; x <= 20; x++) setGray(bubble, bubbleWidth, x, y, 245);
    }
    const before = new Uint8ClampedArray(bubble);
    RecCropCleaner.cleanCropToMask({ data: bubble, width: bubbleWidth, height: bubbleHeight });
    expect(bubble).toEqual(before);
  });

  it('preserves white text on a uniform dark bubble', () => {
    const width = 32;
    const height = 20;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const p = i * 4;
      data[p] = 45;
      data[p + 1] = 45;
      data[p + 2] = 45;
      data[p + 3] = 255;
    }
    for (let y = 7; y <= 12; y++) {
      for (let x = 12; x <= 20; x++) setGray(data, width, x, y, 245);
    }
    const before = new Uint8ClampedArray(data);

    RecCropCleaner.cleanCropToMask({ data, width, height });

    expect(data).toEqual(before);
  });

  it('leaves bright-paper white text with a dark outline untouched', () => {
    const width = 32;
    const height = 20;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const p = i * 4;
      data[p] = 150;
      data[p + 1] = 150;
      data[p + 2] = 150;
      data[p + 3] = 255;
    }
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (x < 2 || x >= width - 2 || y < 2 || y >= height - 2) setGray(data, width, x, y, 250);
      }
    }
    for (let y = 6; y <= 13; y++) {
      for (let x = 11; x <= 21; x++) {
        if (x === 11 || x === 21 || y === 6 || y === 13) setGray(data, width, x, y, 25);
        else setGray(data, width, x, y, 245);
      }
    }

    RecCropCleaner.cleanCropToMask({ data, width, height });

    expect(ColorSampler.analyzeRegion({ data, width, height }).luma).toBeGreaterThan(190);
    expect(data[(6 * width + 11) * 4]).toBeGreaterThan(85);
  });

  it('clamps tight sibling lines, synthesizes headroom, and leaves isolated lines unchanged', () => {
    type Crop = { readTop: number; readBot: number; synthPadT: number; synthPadB: number };
    type ComputeCrop = (
      box: { x: number; y: number; width: number; height: number; angleDeg?: number },
      padY: number,
      boxes: Array<{ x: number; y: number; width: number; height: number; angleDeg?: number }>,
      canvasHeight: number
    ) => Crop;
    const computeCrop = Reflect.get(RecCropCleanerModule, 'computeClampedVerticalCrop') as ComputeCrop | undefined;
    expect(computeCrop).toBeTypeOf('function');
    if (!computeCrop) return;

    const target = { x: 10, y: 100, width: 100, height: 10 };
    const siblings = [
      { x: 10, y: 88, width: 100, height: 10 },
      target,
      { x: 10, y: 112, width: 100, height: 10 },
      { x: 10, y: 70, width: 100, height: 10, angleDeg: 8 }
    ];
    const clamped = computeCrop(target, 3, siblings, 300);
    expect(clamped).toEqual({ readTop: 99, readBot: 111, synthPadT: 3, synthPadB: 3 });

    const isolated = computeCrop(target, 3, [target], 300);
    expect(isolated).toEqual({ readTop: 96, readBot: 114, synthPadT: 0, synthPadB: 0 });
    expect(computeCrop(target, 3, [
      target,
      { x: 10, y: 88, width: 100, height: 10, angleDeg: 8 }
    ], 300)).toEqual(isolated);
  });

  it('reads only between sibling midpoints and fills synthetic padding with local paper color', async () => {
    const originalOffscreen = globalThis.OffscreenCanvas;
    const originalImageData = globalThis.ImageData;
    const reads: Array<{ y: number; height: number }> = [];
    const cropPuts: Array<{ data: Uint8ClampedArray; width: number; height: number } | undefined> = [];
    let activeRead = -1;
    let source: MockCanvas;

    class MockCanvas {
      constructor(public width: number, public height: number) {}

      getContext() {
        return {
          drawImage: (image: unknown, ...args: number[]) => {
            if (image === source) {
              reads.push({ y: args[1], height: args[3] });
              activeRead = reads.length - 1;
            }
          },
          getImageData: (_x: number, _y: number, width: number, height: number) => {
            const data = new Uint8ClampedArray(width * height * 4);
            for (let i = 0; i < width * height; i++) {
              const p = i * 4;
              data[p] = data[p + 1] = data[p + 2] = 150;
              data[p + 3] = 255;
            }
            return { data, width, height };
          },
          putImageData: (image: { data: Uint8ClampedArray; width: number; height: number }) => {
            cropPuts[activeRead] = image;
          }
        };
      }
    }

    (globalThis as unknown as { OffscreenCanvas: typeof OffscreenCanvas }).OffscreenCanvas =
      MockCanvas as unknown as typeof OffscreenCanvas;
    (globalThis as unknown as { ImageData: typeof ImageData }).ImageData = class {
      constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
    } as unknown as typeof ImageData;

    try {
      source = new MockCanvas(160, 220);
      const session = {
        inputNames: ['x'],
        outputNames: ['out'],
        run: async () => ({
          out: { data: new Float32Array([0.1, 0.9, 0.1, 0.9, 0.1, 0.9]), dims: [3, 1, 2], dispose: () => {} }
        })
      };
      const engine = new PaddleRecEngine(
        session as unknown as ConstructorParameters<typeof PaddleRecEngine>[0],
        'A'
      );
      await engine.recognizeBoxes(source as unknown as OffscreenCanvas, [
        { x: 10, y: 88, width: 100, height: 10 },
        { x: 10, y: 100, width: 100, height: 10 },
        { x: 10, y: 112, width: 100, height: 10 }
      ]);

      const target = reads[1];
      expect(target).toMatchObject({ y: 99, height: 12 });
      const padded = cropPuts[1]!;
      expect(padded.height).toBe(18);
      expect(padded.data[0]).toBe(150);
      expect(padded.data[3 * padded.width * 4]).toBe(150);
      expect(padded.data[(padded.height - 1) * padded.width * 4]).toBe(150);
    } finally {
      globalThis.OffscreenCanvas = originalOffscreen;
      globalThis.ImageData = originalImageData;
    }
  });
});
