import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, NON_WEBGPU_MODEL_NOTES, OCR_MODEL_PRESETS } from '../../src/shared/presets';

describe('OCR_MODEL_PRESETS', () => {
  it('only ships Full-WebGPU .onnx presets in priority order and documents removed non-GPU models', () => {
    const ids = OCR_MODEL_PRESETS.map((p) => p.id);
    expect(ids).toEqual(['ppocr-v6-multilingual', 'ppocr-v5-english-fast']);
    expect(DEFAULT_SETTINGS.activeOcrModelId).toBe('ppocr-v6-multilingual');
    expect(OCR_MODEL_PRESETS[0].recommended).toBe(true);

    for (const preset of OCR_MODEL_PRESETS) {
      expect(preset.supportsWebGpu).toBe(true);
      expect(preset.files.detUrl.endsWith('.onnx')).toBe(true);
      expect(preset.files.recUrl.endsWith('.onnx')).toBe(true);
      expect(preset.files.detUrl.includes('.ort')).toBe(false);
      expect(preset.files.detUrl.includes('detector-v4-s_int8.onnx')).toBe(false);
      expect(preset.id.startsWith('comic-')).toBe(false);
    }

    expect(NON_WEBGPU_MODEL_NOTES.map((n) => n.id)).toEqual([
      'comic-manga-manhwa',
      'comic-manga-cjk'
    ]);
  });
});
