import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendMessageMock = vi.fn();

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      sendMessage: (...args: any[]) => sendMessageMock(...args),
      getURL: (p: string) => `chrome-extension://test/${p}`
    },
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({}),
        set: vi.fn().mockResolvedValue(undefined)
      }
    }
  }
}));

import { OcrWorkerClient } from '../../src/background/ocr-worker-client';

describe('OcrWorkerClient WebGPU auto-detection & Service Worker resync', () => {
  const originalWorker = (globalThis as any).Worker;
  const originalChrome = (globalThis as any).chrome;

  beforeEach(() => {
    vi.clearAllMocks();
    // Simulate Chrome MV3 Service Worker (no global Worker constructor)
    (globalThis as any).Worker = undefined;
  });

  afterEach(() => {
    (globalThis as any).Worker = originalWorker;
    (globalThis as any).chrome = originalChrome;
  });

  it('hydrates WebGPU backend from an already-running Offscreen Document after Service Worker restart', async () => {
    (globalThis as any).chrome = {
      runtime: { id: 'speedyslate-test-env', getURL: (p: string) => `chrome-extension://test/${p}` },
      offscreen: {
        hasDocument: vi.fn().mockResolvedValue(true),
        createDocument: vi.fn().mockResolvedValue(undefined)
      }
    };

    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.target === 'OFFSCREEN_OCR' && msg.action === 'OFFSCREEN_GET_STATUS') {
        return {
          success: true,
          backend: 'webgpu',
          modelId: 'ppocr-v6-multilingual',
          useWebGpu: true
        };
      }
      return { success: false };
    });

    const client = new OcrWorkerClient();
    expect(client.activeBackend).toBeNull();

    const backend = await (client as any).syncBackendStatus();
    expect(backend).toBe('webgpu');
    expect(client.activeBackend).toBe('webgpu');
    expect(client.currentModelId).toBe('ppocr-v6-multilingual');
  });

  it('re-initializes WebGPU when Chrome closes the Offscreen Document behind a live Service Worker', async () => {
    let offscreenOpen = true;
    const createDocument = vi.fn().mockImplementation(async () => {
      offscreenOpen = true;
    });

    (globalThis as any).chrome = {
      runtime: { id: 'speedyslate-test-env', getURL: (p: string) => `chrome-extension://test/${p}` },
      offscreen: {
        hasDocument: vi.fn().mockImplementation(async () => offscreenOpen),
        createDocument
      }
    };

    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.target === 'OFFSCREEN_OCR' && msg.action === 'OFFSCREEN_INIT_MODEL') {
        return { success: true, backend: msg.useWebGpu ? 'webgpu' : 'wasm' };
      }
      return { success: true };
    });

    const client = new OcrWorkerClient();
    const first = await client.ensureModelLoaded('ppocr-v6-multilingual', true);
    expect(first).toBe('webgpu');
    expect(sendMessageMock).toHaveBeenCalledTimes(1);

    // Chrome reclaims idle Offscreen Document
    offscreenOpen = false;

    const second = await client.ensureModelLoaded('ppocr-v6-multilingual', true);
    expect(second).toBe('webgpu');
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
  });

  it('respects explicit non-WebGPU preference changes and preserves graceful WASM fallback without redundant reloads', async () => {
    (globalThis as any).chrome = {
      runtime: { id: 'speedyslate-test-env', getURL: (p: string) => `chrome-extension://test/${p}` },
      offscreen: {
        hasDocument: vi.fn().mockResolvedValue(true),
        createDocument: vi.fn().mockResolvedValue(undefined)
      }
    };

    // Case A: WebGPU available -> switch explicitly to WASM (useWebGpu = false)
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.target === 'OFFSCREEN_OCR' && msg.action === 'OFFSCREEN_INIT_MODEL') {
        return { success: true, backend: msg.useWebGpu ? 'webgpu' : 'wasm' };
      }
      return { success: true, dialogues: [], width: 100, height: 100 };
    });

    const client = new OcrWorkerClient();
    expect(await client.ensureModelLoaded('ppocr-v6-multilingual', true)).toBe('webgpu');
    expect(await client.ensureModelLoaded('ppocr-v6-multilingual', false)).toBe('wasm');
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
    expect(sendMessageMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: 'OFFSCREEN_OCR',
        action: 'OFFSCREEN_INIT_MODEL',
        useWebGpu: false
      })
    );

    // Case B: Hardware genuinely lacks WebGPU -> graceful fallback to WASM, cached on subsequent calls
    sendMessageMock.mockClear();
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.target === 'OFFSCREEN_OCR' && msg.action === 'OFFSCREEN_INIT_MODEL') {
        return { success: true, backend: 'wasm' };
      }
      return { success: true, dialogues: [], width: 100, height: 100 };
    });

    const fallbackClient = new OcrWorkerClient();
    expect(await fallbackClient.ensureModelLoaded('ppocr-v6-multilingual', true)).toBe('wasm');
    expect(await fallbackClient.ensureModelLoaded('ppocr-v6-multilingual', true)).toBe('wasm');
    expect(sendMessageMock).toHaveBeenCalledTimes(1);

    await fallbackClient.runOcr({ imageUrl: 'https://example.com/1.jpg' });
    expect(sendMessageMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        target: 'OFFSCREEN_OCR',
        action: 'OFFSCREEN_PROCESS_IMAGE',
        useWebGpu: true
      })
    );
  });

  it('retries OFFSCREEN_INIT_MODEL when a freshly created Offscreen Document listener is still registering', async () => {
    let offscreenOpen = false;
    (globalThis as any).chrome = {
      runtime: { id: 'speedyslate-test-env', getURL: (p: string) => `chrome-extension://test/${p}` },
      offscreen: {
        hasDocument: vi.fn().mockImplementation(async () => offscreenOpen),
        createDocument: vi.fn().mockImplementation(async () => {
          offscreenOpen = true;
        })
      }
    };

    let attempts = 0;
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.target === 'OFFSCREEN_OCR' && msg.action === 'OFFSCREEN_INIT_MODEL') {
        attempts++;
        if (attempts === 1) {
          throw new Error('Could not establish connection. Receiving end does not exist.');
        }
        return { success: true, backend: 'webgpu' };
      }
      return { success: true };
    });

    const client = new OcrWorkerClient();
    const backend = await client.ensureModelLoaded('ppocr-v6-multilingual', true);
    expect(backend).toBe('webgpu');
    expect(attempts).toBe(2);
  });
});
