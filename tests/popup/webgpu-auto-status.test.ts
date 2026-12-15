import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/presets';

const sendMessageMock = vi.fn();
const storageGetMock = vi.fn();
const storageSetMock = vi.fn();
const getAllDownloadedModelsMock = vi.fn();
const downloadModelMock = vi.fn();

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      sendMessage: (...args: any[]) => sendMessageMock(...args),
      getURL: (p: string) => `chrome-extension://test/${p}`
    },
    storage: {
      local: {
        get: (...args: any[]) => storageGetMock(...args),
        set: (...args: any[]) => storageSetMock(...args)
      }
    },
    tabs: {
      query: vi.fn().mockResolvedValue([{ id: 1, url: 'https://mangadex.org/chapter/1' }]),
      sendMessage: vi.fn().mockResolvedValue(undefined)
    }
  }
}));

vi.mock('../../src/shared/model-db', () => ({
  ModelDbService: {
    getAllDownloadedModels: (...args: any[]) => getAllDownloadedModelsMock(...args),
    downloadModel: (...args: any[]) => downloadModelMock(...args)
  }
}));

vi.mock('../../src/shared/translation-db', () => ({
  TranslationCacheDb: {
    getCacheStats: vi.fn().mockResolvedValue({ count: 0 }),
    clearAllCache: vi.fn().mockResolvedValue(undefined)
  }
}));

function makeEl(id = '', tag = 'div'): any {
  const listeners = new Map<string, Function[]>();
  const classes = new Set<string>();
  return {
    id, tagName: tag.toUpperCase(), className: '', innerHTML: '', textContent: '', value: '',
    checked: false, disabled: false, style: {} as Record<string, string>, children: [] as any[],
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      toggle: (c: string, f?: boolean) => { (f ?? !classes.has(c)) ? classes.add(c) : classes.delete(c); },
      contains: (c: string) => classes.has(c)
    },
    appendChild(child: any) { this.children.push(child); return child; },
    getAttribute: (name: string) => (name === 'data-tab' ? id : null),
    closest: () => null,
    querySelector: (sel: string) => {
      if (!sel.includes('download')) return null;
      if (!listeners.has('__dlBtn')) {
        const btn = makeEl('', 'button');
        listeners.set('__dlBtn', [() => btn]);
      }
      return listeners.get('__dlBtn')![0]();
    },
    querySelectorAll: () => [],
    addEventListener(type: string, fn: Function) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    async dispatch(type: string, event: any = {}) {
      for (const fn of listeners.get(type) ?? []) await fn({ target: this, stopPropagation() {}, ...event });
    },
    focus() {}
  };
}

describe('Popup automatic WebGPU detection, sequencing & polling lifecycle', () => {
  const origWindow = (globalThis as any).window;
  const origDocument = (globalThis as any).document;

  let elements: Map<string, any>;
  let domReadyHandlers: Function[];
  let unloadHandlers: Function[];
  let pagehideHandlers: Function[];

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    elements = new Map<string, any>();
    domReadyHandlers = [];
    unloadHandlers = [];
    pagehideHandlers = [];

    const getOrCreate = (id: string) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    };

    (globalThis as any).document = {
      getElementById: (id: string) => getOrCreate(id),
      createElement: (tag: string) => makeEl('', tag),
      querySelectorAll: () => [],
      addEventListener: (type: string, fn: Function) => {
        if (type === 'DOMContentLoaded') domReadyHandlers.push(fn);
      }
    };

    (globalThis as any).window = {
      addEventListener: (type: string, fn: Function) => {
        if (type === 'unload') unloadHandlers.push(fn);
        if (type === 'pagehide') pagehideHandlers.push(fn);
      }
    };

    storageGetMock.mockResolvedValue({
      speedyslate_settings: {
        ...DEFAULT_SETTINGS,
        translationMode: 'hybrid_ocr',
        useWebGpu: true,
        activeOcrModelId: 'ppocr-v6-multilingual'
      }
    });

    getAllDownloadedModelsMock.mockResolvedValue(
      new Map([
        ['ppocr-v6-multilingual', { ready: true, sizeBytes: 25 * 1024 * 1024 }],
        ['ppocr-v5-english-fast', { ready: true, sizeBytes: 12 * 1024 * 1024 }]
      ])
    );
  });

  afterEach(() => {
    for (const fn of unloadHandlers) fn();
    for (const fn of pagehideHandlers) fn();
    vi.useRealTimers();
    (globalThis as any).window = origWindow;
    (globalThis as any).document = origDocument;
  });

  it('auto-warms OCR and renders WebGPU badge on popup open without clicking engine', async () => {
    let warmed = false;
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'GET_OCR_STATUS') return { success: true, backend: warmed ? 'webgpu' : 'idle' };
      if (msg.action === 'WARMUP_OCR') {
        warmed = true;
        return { success: true, backend: 'webgpu' };
      }
      if (msg.action === 'GET_DEBUG_LOGS') return { success: true, logs: [] };
      return { success: true };
    });

    await import('../../src/popup/popup');
    for (const fn of domReadyHandlers) fn();
    await new Promise((r) => setTimeout(r, 60));

    expect(sendMessageMock.mock.calls.map(([m]) => m?.action)).toContain('WARMUP_OCR');
    expect(elements.get('ocr-backend-badge').textContent).toBe('WebGPU');
  });

  const resetSubCase = () => {
    for (const fn of unloadHandlers) fn();
    for (const fn of pagehideHandlers) fn();
    vi.resetModules();
    vi.clearAllMocks();
    domReadyHandlers = [];
    unloadHandlers = [];
    pagehideHandlers = [];
    elements.clear();
  };

  it('respects explicit useWebGpu: false and does NOT auto-warm when model is undownloaded or mode is vision_ai', async () => {
    // 1) Undownloaded model gate
    getAllDownloadedModelsMock.mockResolvedValue(new Map());
    sendMessageMock.mockImplementation(async (msg: any) =>
      msg.action === 'GET_OCR_STATUS' ? { success: true, backend: 'idle' } : { success: true, logs: [] }
    );
    await import('../../src/popup/popup');
    for (const fn of domReadyHandlers) fn();
    await new Promise((r) => setTimeout(r, 40));
    expect(sendMessageMock.mock.calls.map(([m]) => m?.action)).not.toContain('WARMUP_OCR');
    expect(elements.get('ocr-backend-badge').textContent).toBe('Chưa nạp');

    // 2) vision_ai suppression with ready downloaded model
    resetSubCase();
    getAllDownloadedModelsMock.mockResolvedValue(
      new Map([['ppocr-v6-multilingual', { ready: true, sizeBytes: 25 * 1024 * 1024 }]])
    );
    storageGetMock.mockResolvedValue({
      speedyslate_settings: { ...DEFAULT_SETTINGS, translationMode: 'vision_ai', useWebGpu: true }
    });
    sendMessageMock.mockImplementation(async (msg: any) =>
      msg.action === 'GET_OCR_STATUS' ? { success: true, backend: 'idle' } : { success: true, logs: [] }
    );
    await import('../../src/popup/popup');
    for (const fn of domReadyHandlers) fn();
    await new Promise((r) => setTimeout(r, 40));
    expect(sendMessageMock.mock.calls.map(([m]) => m?.action)).not.toContain('WARMUP_OCR');
    expect(elements.get('ocr-backend-badge').textContent).toBe('Chưa nạp');

    // 3) Explicit useWebGpu: false
    resetSubCase();
    getAllDownloadedModelsMock.mockResolvedValue(
      new Map([['ppocr-v6-multilingual', { ready: true, sizeBytes: 25 * 1024 * 1024 }]])
    );
    storageGetMock.mockResolvedValue({
      speedyslate_settings: { ...DEFAULT_SETTINGS, translationMode: 'hybrid_ocr', useWebGpu: false }
    });
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'GET_OCR_STATUS') return { success: true, backend: 'idle' };
      if (msg.action === 'WARMUP_OCR') return { success: true, backend: 'wasm' };
      return { success: true, logs: [] };
    });
    await import('../../src/popup/popup');
    for (const fn of domReadyHandlers) fn();
    await new Promise((r) => setTimeout(r, 40));
    expect(elements.get('toggle-webgpu').checked).toBe(false);
    expect(elements.get('ocr-backend-badge').textContent).toBe('WASM (CPU)');

    // 4) Disposed popup mid-poll must not trigger WARMUP_OCR or GET_DEBUG_LOGS after GET_OCR_STATUS resolves
    resetSubCase();
    let resolveInFlightStatus!: (v: any) => void;
    getAllDownloadedModelsMock.mockResolvedValue(
      new Map([['ppocr-v6-multilingual', { ready: true, sizeBytes: 25 * 1024 * 1024 }]])
    );
    storageGetMock.mockResolvedValue({
      speedyslate_settings: { ...DEFAULT_SETTINGS, translationMode: 'hybrid_ocr', useWebGpu: true }
    });
    sendMessageMock.mockImplementation((msg: any) =>
      msg.action === 'GET_OCR_STATUS'
        ? new Promise((r) => { resolveInFlightStatus = r; })
        : Promise.resolve({ success: true, logs: [] })
    );
    await import('../../src/popup/popup');
    for (const fn of domReadyHandlers) fn();
    await new Promise((r) => setTimeout(r, 30));
    sendMessageMock.mockClear();
    for (const fn of pagehideHandlers) fn();
    resolveInFlightStatus({ success: true, backend: 'idle' });
    await new Promise((r) => setTimeout(r, 30));
    expect(sendMessageMock.mock.calls.map(([m]) => m?.action)).not.toContain('WARMUP_OCR');
    expect(sendMessageMock.mock.calls.map(([m]) => m?.action)).not.toContain('GET_DEBUG_LOGS');
  });

  it('does NOT drop a forced model switch during in-flight auto-warmup and protects webgpuToggle from stale warmup results (P1-4)', async () => {
    let resolveAutoWarmup!: (v: any) => void;
    let resolveForcedWarmup!: (v: any) => void;
    let warmupCalls = 0;

    sendMessageMock.mockImplementation((msg: any) => {
      if (msg.action === 'GET_OCR_STATUS') return Promise.resolve({ success: true, backend: 'idle' });
      if (msg.action === 'GET_DEBUG_LOGS') return Promise.resolve({ success: true, logs: [] });
      if (msg.action === 'WARMUP_OCR') {
        warmupCalls++;
        if (warmupCalls === 1) {
          return new Promise((r) => {
            resolveAutoWarmup = r;
          });
        }
        return new Promise((r) => {
          resolveForcedWarmup = r;
        });
      }
      if (msg.action === 'SET_WEBGPU') {
        return Promise.resolve({ success: true, backend: 'wasm' });
      }
      return Promise.resolve({ success: true });
    });

    await import('../../src/popup/popup');
    for (const fn of domReadyHandlers) fn();
    await new Promise((r) => setTimeout(r, 50));

    // Auto-warmup #1 is in flight
    expect(warmupCalls).toBe(1);
    expect(elements.get('ocr-backend-badge').textContent).toBe('Đang nạp…');

    // User clicks the second model card while auto-warmup is still in flight -> MUST NOT be dropped!
    const cards = elements.get('ocr-model-cards').children;
    expect(cards.length).toBeGreaterThanOrEqual(2);
    await cards[1].dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    expect(warmupCalls).toBe(2);

    // User toggles WebGPU off while both WARMUP_OCR calls are still pending
    elements.get('toggle-webgpu').checked = false;
    await elements.get('toggle-webgpu').dispatch('change');
    expect(elements.get('ocr-backend-badge').textContent).toBe('WASM (CPU)');

    // Stale WARMUP_OCR #1 and #2 resolve late with 'webgpu' -> MUST NOT overwrite 'WASM (CPU)'!
    resolveAutoWarmup({ success: true, backend: 'webgpu' });
    resolveForcedWarmup({ success: true, backend: 'webgpu' });
    await new Promise((r) => setTimeout(r, 30));
    expect(elements.get('ocr-backend-badge').textContent).toBe('WASM (CPU)');
  });

  it('prevents overlapping polls during slow GET_OCR_STATUS, preserves loading badge, stops on pagehide, and avoids error loops (P1-4)', async () => {
    vi.useFakeTimers();

    let statusCalls = 0;
    let resolveSlowStatus!: (v: any) => void;
    let warmupCalls = 0;

    sendMessageMock.mockImplementation((msg: any) => {
      if (msg.action === 'GET_DEBUG_LOGS') return Promise.resolve({ success: true, logs: [] });
      if (msg.action === 'GET_OCR_STATUS') {
        statusCalls++;
        if (statusCalls === 1) return Promise.resolve({ success: true, backend: 'idle' });
        return new Promise((r) => {
          resolveSlowStatus = r;
        });
      }
      if (msg.action === 'WARMUP_OCR') {
        warmupCalls++;
        return Promise.reject(new Error('GPU init failed'));
      }
      return Promise.resolve({ success: true });
    });

    await import('../../src/popup/popup');
    for (const fn of domReadyHandlers) fn();
    await vi.advanceTimersByTimeAsync(50);

    // Failed WARMUP_OCR sets idle and does NOT loop
    expect(warmupCalls).toBe(1);
    expect(elements.get('ocr-backend-badge').textContent).toBe('Chưa nạp');

    // Advance 9s while poll #2 is hung -> MUST NOT overlap into poll #3/#4
    await vi.advanceTimersByTimeAsync(9500);
    expect(statusCalls).toBe(2);

    // Resolve slow poll #2 while SET_WEBGPU toggle is loading -> poll MUST preserve loading badge
    let resolveToggle!: (v: any) => void;
    sendMessageMock.mockImplementationOnce((msg: any) =>
      msg.action === 'SET_WEBGPU'
        ? new Promise((r) => {
            resolveToggle = r;
          })
        : Promise.resolve({ success: true })
    );
    elements.get('toggle-webgpu').checked = false;
    const togglePromise = elements.get('toggle-webgpu').dispatch('change');
    await vi.advanceTimersByTimeAsync(10);
    expect(elements.get('ocr-backend-badge').textContent).toBe('Đang nạp…');

    resolveSlowStatus({ success: true, backend: 'webgpu' });
    await vi.advanceTimersByTimeAsync(20);
    expect(elements.get('ocr-backend-badge').textContent).toBe('Đang nạp…');
    expect(warmupCalls).toBe(1); // still no retry loop!

    resolveToggle({ success: true, backend: 'wasm' });
    await togglePromise;
    expect(elements.get('ocr-backend-badge').textContent).toBe('WASM (CPU)');

    expect(pagehideHandlers.length).toBeGreaterThan(0);
    for (const fn of pagehideHandlers) fn();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(statusCalls).toBe(2);
  });

  it('sends only a single WARMUP_OCR upon model download completion and marks activeModelReady first (P2-4)', async () => {
    let downloaded = false;
    getAllDownloadedModelsMock.mockImplementation(async () =>
      downloaded
        ? new Map([['ppocr-v6-multilingual', { ready: true, sizeBytes: 25 * 1024 * 1024 }]])
        : new Map()
    );
    downloadModelMock.mockImplementation(async () => {
      downloaded = true;
    });

    const { ModelHubController } = await import('../../src/popup/model-hub-controller');
    const container = makeEl('ocr-model-cards');
    const storageLabel = makeEl('model-storage-used');
    const statusBadge = makeEl('model-status-badge');

    let readyDuringCallback = false;
    const onSelected = vi.fn().mockImplementation(async () => {
      readyDuringCallback = hub.isActiveModelReady();
      await sendMessageMock({ action: 'WARMUP_OCR', force: true });
    });

    const hub = new ModelHubController(container, storageLabel, statusBadge, 'ppocr-v6-multilingual', onSelected);
    await hub.render();

    const dlBtn = container.children[0].querySelector('[data-action="download"]');
    await dlBtn.dispatch('click');

    expect(readyDuringCallback).toBe(true);
    expect(onSelected).toHaveBeenCalledTimes(1);
    expect(sendMessageMock.mock.calls.filter(([m]) => m?.action === 'WARMUP_OCR')).toHaveLength(1);
  });
});
