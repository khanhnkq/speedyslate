import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendMessageMock = vi.fn();
const getModelStatusMock = vi.fn();
const getModelBuffersMock = vi.fn();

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

vi.mock('../../src/shared/model-db', () => ({
  ModelDbService: {
    getModelStatus: (...args: any[]) => getModelStatusMock(...args),
    getModelBuffers: (...args: any[]) => getModelBuffersMock(...args)
  }
}));

import { OcrWorkerClient } from '../../src/background/ocr-worker-client';

describe('OcrWorkerClient WebGPU auto-detection, concurrency & Firefox safety', () => {
  const originalWorker = (globalThis as any).Worker;
  const originalChrome = (globalThis as any).chrome;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as any).Worker = undefined;
  });

  afterEach(() => {
    (globalThis as any).Worker = originalWorker;
    (globalThis as any).chrome = originalChrome;
  });

  it('prefers chrome.runtime.getContexts over deprecated hasDocument and hydrates WebGPU after SW restart', async () => {
    const getContexts = vi.fn().mockResolvedValue([{ contextType: 'OFFSCREEN_DOCUMENT' }]);
    const hasDocument = vi.fn().mockResolvedValue(false);

    (globalThis as any).chrome = {
      runtime: {
        id: 'speedyslate-test-env',
        getURL: (p: string) => `chrome-extension://test/${p}`,
        getContexts
      },
      offscreen: {
        hasDocument,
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
    const backend = await client.syncBackendStatus();
    expect(backend).toBe('webgpu');
    expect(client.activeBackend).toBe('webgpu');
    expect(client.currentModelId).toBe('ppocr-v6-multilingual');
    expect(getContexts).toHaveBeenCalledTimes(1);
    expect(hasDocument).not.toHaveBeenCalled();
  });

  it('falls back to chrome.offscreen.hasDocument when chrome.runtime.getContexts is absent', async () => {
    const hasDocument = vi.fn().mockResolvedValue(true);
    (globalThis as any).chrome = {
      runtime: { id: 'speedyslate-test-env', getURL: (p: string) => `chrome-extension://test/${p}` },
      offscreen: { hasDocument, createDocument: vi.fn().mockResolvedValue(undefined) }
    };

    sendMessageMock.mockResolvedValue({
      success: true,
      backend: 'webgpu',
      modelId: 'ppocr-v6-multilingual',
      useWebGpu: true
    });

    const client = new OcrWorkerClient();
    expect(await client.syncBackendStatus()).toBe('webgpu');
    expect(hasDocument).toHaveBeenCalledTimes(1);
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
    expect(await client.ensureModelLoaded('ppocr-v6-multilingual', true)).toBe('webgpu');

    offscreenOpen = false;
    expect(await client.ensureModelLoaded('ppocr-v6-multilingual', true)).toBe('webgpu');
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
  });

  it('respects explicit non-WebGPU changes and preserves hardware WASM fallback without redundant reloads', async () => {
    (globalThis as any).chrome = {
      runtime: { id: 'speedyslate-test-env', getURL: (p: string) => `chrome-extension://test/${p}` },
      offscreen: {
        hasDocument: vi.fn().mockResolvedValue(true),
        createDocument: vi.fn().mockResolvedValue(undefined)
      }
    };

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
      expect.objectContaining({ target: 'OFFSCREEN_OCR', action: 'OFFSCREEN_PROCESS_IMAGE', useWebGpu: true })
    );
  });

  it('retries OFFSCREEN_INIT_MODEL when freshly created Offscreen listener is still registering', async () => {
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
        if (attempts === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
        return { success: true, backend: 'webgpu' };
      }
      return { success: true };
    });

    const client = new OcrWorkerClient();
    expect(await client.ensureModelLoaded('ppocr-v6-multilingual', true)).toBe('webgpu');
    expect(attempts).toBe(2);
  });

  it('serializes concurrent ensureModelLoaded calls without double-init and invalidates stale epoch on reset (P1-3)', async () => {
    (globalThis as any).chrome = {
      runtime: { id: 'speedyslate-test-env', getURL: (p: string) => `chrome-extension://test/${p}` },
      offscreen: {
        hasDocument: vi.fn().mockImplementation(async () => {
          await new Promise((r) => setTimeout(r, 15));
          return true;
        }),
        createDocument: vi.fn().mockResolvedValue(undefined)
      }
    };

    let initCalls = 0;
    let resolveFirst!: (v: any) => void;
    sendMessageMock.mockImplementation((msg: any) => {
      if (msg.action === 'OFFSCREEN_INIT_MODEL') {
        initCalls++;
        if (initCalls === 1) {
          return new Promise((r) => {
            resolveFirst = r;
          });
        }
        return Promise.resolve({ success: true, backend: 'webgpu' });
      }
      return Promise.resolve({ success: true });
    });

    const client = new OcrWorkerClient();
    const p1 = client.ensureModelLoaded('ppocr-v6-multilingual', true);
    const p2 = client.ensureModelLoaded('ppocr-v6-multilingual', true);

    await new Promise((r) => setTimeout(r, 40));
    expect(initCalls).toBe(1);
    expect((client as any).initializingModelId).toBe('ppocr-v6-multilingual');

    resolveFirst({ success: true, backend: 'webgpu' });
    expect(await Promise.all([p1, p2])).toEqual(['webgpu', 'webgpu']);
    expect(initCalls).toBe(1);

    // Epoch invalidation: reset mid-init prevents stale commit
    initCalls = 0;
    let resolveStale!: (v: any) => void;
    sendMessageMock.mockImplementation((msg: any) => {
      if (msg.action === 'OFFSCREEN_INIT_MODEL') {
        initCalls++;
        return new Promise((r) => {
          resolveStale = r;
        });
      }
      return Promise.resolve({ success: true });
    });

    const staleInit = client.ensureModelLoaded('ppocr-v5-english-fast', true);
    await new Promise((r) => setTimeout(r, 35));
    await client.resetForBackendChange();
    resolveStale({ success: true, backend: 'webgpu' });
    await staleInit.catch(() => {});

    expect(client.currentModelId).toBeNull();
    expect(client.activeBackend).toBeNull();

    // Reset while Offscreen Document is being created must not dispatch superseded OFFSCREEN_INIT_MODEL
    let resolveCreate!: () => void;
    (globalThis as any).chrome = {
      runtime: { id: 'speedyslate-test-env', getURL: (p: string) => `chrome-extension://test/${p}` },
      offscreen: {
        hasDocument: vi.fn().mockResolvedValue(false),
        createDocument: vi.fn().mockImplementation(() => new Promise<void>((r) => { resolveCreate = r; }))
      }
    };
    sendMessageMock.mockClear();
    sendMessageMock.mockResolvedValue({ success: true, backend: 'webgpu' });

    const createRaceInit = client.ensureModelLoaded('ppocr-v6-multilingual', true);
    await new Promise((r) => setTimeout(r, 20));
    await client.resetForBackendChange();
    resolveCreate();
    await expect(createRaceInit).rejects.toThrow(/reset/i);
    expect(sendMessageMock.mock.calls.filter(([m]) => m?.action === 'OFFSCREEN_INIT_MODEL')).toHaveLength(0);
  });

  it('clears stale state on failed re-init and detects offscreen worker crash via syncBackendStatus (P2-2)', async () => {
    (globalThis as any).chrome = {
      runtime: { id: 'speedyslate-test-env', getURL: (p: string) => `chrome-extension://test/${p}` },
      offscreen: {
        hasDocument: vi.fn().mockResolvedValue(true),
        createDocument: vi.fn().mockResolvedValue(undefined)
      }
    };

    let offscreenBackend: string = 'webgpu';
    let failInit = false;
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'OFFSCREEN_INIT_MODEL') {
        if (failInit) return { success: false, error: 'ONNX load failed' };
        return { success: true, backend: 'webgpu' };
      }
      if (msg.action === 'OFFSCREEN_GET_STATUS') {
        return { success: true, backend: offscreenBackend, modelId: offscreenBackend === 'idle' ? null : 'ppocr-v6-multilingual' };
      }
      return { success: true };
    });

    const client = new OcrWorkerClient();
    expect(await client.ensureModelLoaded('ppocr-v6-multilingual', true)).toBe('webgpu');

    // Dedicated worker crashed inside live Offscreen Document
    offscreenBackend = 'idle';
    expect(await client.syncBackendStatus()).toBe('idle');
    expect(client.activeBackend).toBeNull();
    expect(client.currentModelId).toBeNull();

    // Reload then fail re-init on backend switch -> stale state must be cleared
    offscreenBackend = 'webgpu';
    expect(await client.ensureModelLoaded('ppocr-v6-multilingual', true)).toBe('webgpu');
    failInit = true;
    await expect(client.ensureModelLoaded('ppocr-v6-multilingual', false)).rejects.toThrow('ONNX load failed');
    expect(client.activeBackend).toBeNull();
    expect(client.currentModelId).toBeNull();
  });

  it('rejects pending direct-worker callbacks on Firefox resetForBackendChange without deadlocking (P1-2)', async () => {
    const workers: any[] = [];
    class FakeWorker {
      onmessage: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      terminated = false;
      postMessage = vi.fn();
      terminate = vi.fn(() => {
        this.terminated = true;
      });
      constructor() {
        workers.push(this);
      }
    }

    (globalThis as any).Worker = FakeWorker;
    getModelStatusMock.mockResolvedValue({ id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 });
    getModelBuffersMock.mockResolvedValue({
      detBuffer: new ArrayBuffer(8),
      recBuffer: new ArrayBuffer(8),
      keysText: 'a\nb'
    });

    const client = new OcrWorkerClient();

    // Start first init (never replies before reset)
    const firstInit = client.ensureModelLoaded('ppocr-v6-multilingual', true);
    await new Promise((r) => setTimeout(r, 20));
    expect(workers).toHaveLength(1);

    // User toggles WebGPU / deletes model mid-init
    await client.resetForBackendChange();
    await expect(firstInit).rejects.toThrow(/reset/i);
    expect(workers[0].terminated).toBe(true);

    // Subsequent ensureModelLoaded MUST NOT deadlock and completes cleanly on a fresh Worker
    const secondInit = client.ensureModelLoaded('ppocr-v6-multilingual', false);
    await new Promise((r) => setTimeout(r, 20));
    expect(workers).toHaveLength(2);
    const reqId = workers[1].postMessage.mock.calls[0][0]._reqId;
    workers[1].onmessage?.({ data: { _reqId: reqId, type: 'INIT_RESULT', success: true, backend: 'wasm' } });

    expect(await secondInit).toBe('wasm');
    expect(client.activeBackend).toBe('wasm');
  });
});
