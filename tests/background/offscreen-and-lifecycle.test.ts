import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/presets';

const getModelStatusMock = vi.fn();
const getModelBuffersMock = vi.fn();
const deleteModelMock = vi.fn();
const storageGetMock = vi.fn();
const onMessageListeners: Array<(msg: any) => any> = [];

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      onMessage: {
        addListener: (fn: (msg: any) => any) => onMessageListeners.push(fn)
      },
      sendMessage: vi.fn(),
      getURL: (p: string) => `chrome-extension://test/${p}`,
      getPlatformInfo: vi.fn().mockResolvedValue({})
    },
    storage: {
      local: {
        get: (...args: any[]) => storageGetMock(...args),
        set: vi.fn().mockResolvedValue(undefined)
      }
    },
    declarativeNetRequest: {
      getDynamicRules: vi.fn().mockResolvedValue([]),
      updateDynamicRules: vi.fn().mockResolvedValue(undefined)
    }
  }
}));

vi.mock('../../src/shared/model-db', () => ({
  ModelDbService: {
    getModelStatus: (...args: any[]) => getModelStatusMock(...args),
    getModelBuffers: (...args: any[]) => getModelBuffersMock(...args),
    deleteModel: (...args: any[]) => deleteModelMock(...args)
  }
}));

describe('Offscreen non-blocking status & failure cleanup (P2-2, P2-3)', () => {
  const origWorker = (globalThis as any).Worker;
  const origSelf = (globalThis as any).self;

  let workerInstances: any[];

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    onMessageListeners.length = 0;
    workerInstances = [];

    (globalThis as any).self = { addEventListener: vi.fn() };
    (globalThis as any).Worker = class {
      onmessage: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      postMessage = vi.fn();
      terminate = vi.fn();
      constructor() {
        workerInstances.push(this);
      }
    };

    getModelStatusMock.mockResolvedValue({ id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 });
    getModelBuffersMock.mockResolvedValue({
      detBuffer: new ArrayBuffer(8),
      recBuffer: new ArrayBuffer(8),
      keysText: 'a\nb'
    });
  });

  afterEach(() => {
    (globalThis as any).Worker = origWorker;
    (globalThis as any).self = origSelf;
  });

  it('answers OFFSCREEN_GET_STATUS immediately without queueing behind slow OFFSCREEN_INIT_MODEL (P2-3)', async () => {
    await import('../../src/offscreen/offscreen');
    const listener = onMessageListeners[onMessageListeners.length - 1];

    // Start slow INIT_MODEL that does not reply yet
    const initPromise = listener({
      target: 'OFFSCREEN_OCR',
      action: 'OFFSCREEN_INIT_MODEL',
      modelId: 'ppocr-v6-multilingual',
      useWebGpu: true
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(workerInstances).toHaveLength(1);

    // OFFSCREEN_GET_STATUS must resolve immediately while INIT_MODEL is still pending
    const statusResult = await Promise.race([
      listener({ target: 'OFFSCREEN_OCR', action: 'OFFSCREEN_GET_STATUS' }),
      new Promise((r) => setTimeout(() => r('TIMED_OUT'), 50))
    ]);

    expect(statusResult).not.toBe('TIMED_OUT');
    expect(statusResult).toMatchObject({ success: true, backend: 'idle', initializing: true });

    // Finish INIT_MODEL cleanly
    const reqId = workerInstances[0].postMessage.mock.calls[0][0]._reqId;
    workerInstances[0].onmessage?.({
      data: { _reqId: reqId, type: 'INIT_RESULT', success: true, backend: 'webgpu' }
    });
    expect(await initPromise).toEqual({ success: true, backend: 'webgpu' });
  });

  it('clears stale offscreen model/backend state when a re-init fails (P2-2)', async () => {
    await import('../../src/offscreen/offscreen');
    const listener = onMessageListeners[onMessageListeners.length - 1];

    // First init succeeds
    const init1 = listener({
      target: 'OFFSCREEN_OCR',
      action: 'OFFSCREEN_INIT_MODEL',
      modelId: 'ppocr-v6-multilingual',
      useWebGpu: true
    });
    await new Promise((r) => setTimeout(r, 20));
    const req1 = workerInstances[0].postMessage.mock.calls[0][0]._reqId;
    workerInstances[0].onmessage?.({
      data: { _reqId: req1, type: 'INIT_RESULT', success: true, backend: 'webgpu' }
    });
    expect(await init1).toEqual({ success: true, backend: 'webgpu' });

    // Second init (backend switch) fails inside worker
    const init2 = listener({
      target: 'OFFSCREEN_OCR',
      action: 'OFFSCREEN_INIT_MODEL',
      modelId: 'ppocr-v6-multilingual',
      useWebGpu: false
    });
    await new Promise((r) => setTimeout(r, 20));
    const req2 = workerInstances[0].postMessage.mock.calls[1][0]._reqId;
    workerInstances[0].onmessage?.({
      data: { _reqId: req2, type: 'ERROR', success: false, error: 'WASM init boom' }
    });
    expect(await init2).toMatchObject({ success: false });

    const status = await listener({ target: 'OFFSCREEN_OCR', action: 'OFFSCREEN_GET_STATUS' });
    expect(status).toMatchObject({ success: true, backend: 'idle', modelId: null, useWebGpu: null });
  });
});

describe('Background handlers: DELETE_MODEL during in-flight warmup & strict force flag (P1-3)', () => {
  const origWorker = (globalThis as any).Worker;
  const origSelf = (globalThis as any).self;
  let workerInstances: any[];

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    onMessageListeners.length = 0;
    workerInstances = [];

    (globalThis as any).self = { addEventListener: vi.fn() };
    (globalThis as any).Worker = class {
      onmessage: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      postMessage = vi.fn();
      terminate = vi.fn();
      constructor() {
        workerInstances.push(this);
      }
    };

    getModelStatusMock.mockResolvedValue({ id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 });
    getModelBuffersMock.mockResolvedValue({
      detBuffer: new ArrayBuffer(8),
      recBuffer: new ArrayBuffer(8),
      keysText: 'a\nb'
    });
    deleteModelMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    (globalThis as any).Worker = origWorker;
    (globalThis as any).self = origSelf;
  });

  it('resets worker when DELETE_MODEL runs during an in-flight WARMUP_OCR and enforces strict boolean force', async () => {
    storageGetMock.mockResolvedValue({
      speedyslate_settings: { ...DEFAULT_SETTINGS, translationMode: 'vision_ai', useWebGpu: true }
    });

    await import('../../src/background/index');
    const listener = onMessageListeners[onMessageListeners.length - 1];

    // Non-boolean truthy force must NOT bypass vision_ai guard
    const skipped = await listener({ action: 'WARMUP_OCR', force: 'yes' });
    expect(skipped).toEqual({ success: true, backend: 'idle' });
    expect(workerInstances).toHaveLength(0);

    // Switch to hybrid_ocr, start in-flight WARMUP_OCR, then DELETE_MODEL before init finishes
    storageGetMock.mockResolvedValue({
      speedyslate_settings: { ...DEFAULT_SETTINGS, translationMode: 'hybrid_ocr', useWebGpu: true }
    });

    const warmupPromise = listener({ action: 'WARMUP_OCR' });
    await new Promise((r) => setTimeout(r, 25));
    expect(workerInstances).toHaveLength(1);

    const delResp = await listener({ action: 'DELETE_MODEL', modelId: 'ppocr-v6-multilingual' });
    expect(delResp).toEqual({ success: true });
    expect(workerInstances[0].terminate).toHaveBeenCalledTimes(1);

    await warmupPromise;
    const status = await listener({ action: 'GET_OCR_STATUS' });
    expect(status).toEqual({ success: true, backend: 'idle' });
  });
});
