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

describe('recognition crop fuchidori cleanup and sibling clamping', () => {
  it('extracts dark ink from a low-variance dark coat while preserving plain white bubble text', () => {
    const width = 40;
    const height = 24;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) setGray(data, width, i % width, Math.floor(i / width), 45);
    for (let y = 4; y <= 19; y++) {
      for (let x = 13; x <= 26; x++) {
        if (x === 13 || x === 26 || y === 4 || y === 19) setGray(data, width, x, y, 250);
      }
    }
    for (let y = 5; y <= 18; y++) {
      for (let x = 14; x <= 25; x++) setGray(data, width, x, y, 20);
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
    const width = 40;
    const height = 24;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      setGray(data, width, i % width, Math.floor(i / width), 20);
    }
    for (let stroke = 0; stroke < 6; stroke++) {
      for (let y = 5; y <= 18; y++) {
        for (let x = 3 + stroke * 5; x < 5 + stroke * 5; x++) setGray(data, width, x, y, 250);
      }
    }
    const before = new Uint8ClampedArray(data);

    RecCropCleaner.cleanCropToMask({ data, width, height });

    expect(data).toEqual(before);
  });

  it('preserves multi-letter white text with closed counters on a dark bubble', () => {
    const width = 80;
    const height = 16;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      setGray(data, width, i % width, Math.floor(i / width), 30);
    }
    const glyphs: Record<string, string[]> = {
      H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
      E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
      L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
      O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
    };
    let cursor = 2;
    for (const letter of 'HELLO HELLO') {
      if (letter === ' ') {
        cursor += 3;
        continue;
      }
      for (let y = 0; y < glyphs[letter].length; y++) {
        for (let x = 0; x < glyphs[letter][y].length; x++) {
          if (glyphs[letter][y][x] !== '1') continue;
          setGray(data, width, cursor + x, 4 + y, 250);
        }
      }
      cursor += 6;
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

  it('extracts dark ink enclosed by a white halo and whitens border-connected coat', () => {
    const width = 40;
    const height = 24;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) setGray(data, width, i % width, Math.floor(i / width), 45);
    for (let y = 4; y <= 19; y++) {
      for (let x = 12; x <= 27; x++) {
        if (x === 12 || x === 27 || y === 4 || y === 19) setGray(data, width, x, y, 250);
      }
    }
    for (let y = 5; y <= 18; y++) {
      for (let x = 13; x <= 26; x++) setGray(data, width, x, y, 20);
    }
    const crop = { data, width, height };

    RecCropCleaner.cleanCropToMask(crop);

    expect(crop.data[(10 * width + 15) * 4]).toBe(20);
    expect(crop.data[0]).toBe(255);
    expect(crop.data[(4 * width + 12) * 4]).toBe(255);
  });

  it('preserves anti-aliased ink edges inside a white halo and whitens outside background', () => {
    const width = 40;
    const height = 24;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) setGray(data, width, i % width, Math.floor(i / width), 45);
    for (let y = 4; y <= 19; y++) {
      for (let x = 12; x <= 27; x++) {
        if (x === 12 || x === 27 || y === 4 || y === 19) setGray(data, width, x, y, 250);
      }
    }
    for (let y = 5; y <= 18; y++) {
      for (let x = 13; x <= 26; x++) setGray(data, width, x, y, 20);
    }
    setGray(data, width, 14, 10, 130);
    const crop = { data, width, height };

    RecCropCleaner.cleanCropToMask(crop);

    expect(crop.data[(10 * width + 14) * 4]).toBe(130);
    expect(crop.data[0]).toBe(255);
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
    let paperValue = 150;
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
              data[p] = data[p + 1] = data[p + 2] = paperValue;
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

      paperValue = 30;
      reads.length = 0;
      cropPuts.length = 0;
      await engine.recognizeBoxes(source as unknown as OffscreenCanvas, [
        { x: 10, y: 88, width: 100, height: 10 },
        { x: 10, y: 100, width: 100, height: 10 },
        { x: 10, y: 112, width: 100, height: 10 }
      ]);
      const darkPadding = cropPuts[1]!;
      expect(darkPadding.data[0]).toBe(30);
      expect(darkPadding.data[3 * darkPadding.width * 4]).toBe(30);
      expect(darkPadding.data[(darkPadding.height - 1) * darkPadding.width * 4]).toBe(30);
    } finally {
      globalThis.OffscreenCanvas = originalOffscreen;
      globalThis.ImageData = originalImageData;
    }
  });
});
