import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/presets';

const sendMessageMock = vi.fn();
const storageGetMock = vi.fn();
const storageSetMock = vi.fn();
const getAllDownloadedModelsMock = vi.fn();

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
    getAllDownloadedModels: (...args: any[]) => getAllDownloadedModelsMock(...args)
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
    id,
    tagName: tag.toUpperCase(),
    className: '',
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    style: {} as Record<string, string>,
    children: [] as any[],
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      toggle: (c: string, force?: boolean) => {
        if (force === true) classes.add(c);
        else if (force === false) classes.delete(c);
        else if (classes.has(c)) classes.delete(c);
        else classes.add(c);
      },
      contains: (c: string) => classes.has(c)
    },
    appendChild(child: any) {
      this.children.push(child);
      return child;
    },
    getAttribute: (name: string) => (name === 'data-tab' ? id : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type: string, fn: Function) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch(type: string) {
      for (const fn of listeners.get(type) ?? []) fn({ target: this });
    },
    focus() {}
  };
}

describe('Popup automatic WebGPU detection without clicking engine', () => {
  const origWindow = (globalThis as any).window;
  const origDocument = (globalThis as any).document;

  let elements: Map<string, any>;
  let domReadyHandlers: Function[];
  let unloadHandlers: Function[];

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    elements = new Map<string, any>();
    domReadyHandlers = [];
    unloadHandlers = [];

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
      new Map([['ppocr-v6-multilingual', { ready: true, sizeBytes: 25 * 1024 * 1024 }]])
    );
  });

  afterEach(() => {
    for (const fn of unloadHandlers) fn();
    (globalThis as any).window = origWindow;
    (globalThis as any).document = origDocument;
  });

  it('auto-warms OCR and renders WebGPU badge on popup open when backend starts idle (zero engine clicks)', async () => {
    let warmed = false;
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'GET_OCR_STATUS') {
        return { success: true, backend: warmed ? 'webgpu' : 'idle' };
      }
      if (msg.action === 'WARMUP_OCR') {
        warmed = true;
        return { success: true, backend: 'webgpu' };
      }
      if (msg.action === 'GET_DEBUG_LOGS') {
        return { success: true, logs: [] };
      }
      return { success: true };
    });

    await import('../../src/popup/popup');
    for (const fn of domReadyHandlers) fn();
    await new Promise((r) => setTimeout(r, 60));

    const actions = sendMessageMock.mock.calls.map(([m]) => m?.action);
    expect(actions).toContain('WARMUP_OCR');
    expect(elements.get('ocr-backend-badge').textContent).toBe('WebGPU');
  });

  it('shows WASM (CPU) when user explicitly disabled WebGPU without overriding preference', async () => {
    storageGetMock.mockResolvedValue({
      speedyslate_settings: {
        ...DEFAULT_SETTINGS,
        translationMode: 'hybrid_ocr',
        useWebGpu: false,
        activeOcrModelId: 'ppocr-v6-multilingual'
      }
    });

    let warmed = false;
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'GET_OCR_STATUS') {
        return { success: true, backend: warmed ? 'wasm' : 'idle' };
      }
      if (msg.action === 'WARMUP_OCR') {
        warmed = true;
        return { success: true, backend: 'wasm' };
      }
      if (msg.action === 'GET_DEBUG_LOGS') {
        return { success: true, logs: [] };
      }
      return { success: true };
    });

    await import('../../src/popup/popup');
    for (const fn of domReadyHandlers) fn();
    await new Promise((r) => setTimeout(r, 60));

    expect(elements.get('toggle-webgpu').checked).toBe(false);
    expect(elements.get('ocr-backend-badge').textContent).toBe('WASM (CPU)');
  });

  it('does NOT auto-warm OCR in popup when translationMode is vision_ai', async () => {
    storageGetMock.mockResolvedValue({
      speedyslate_settings: {
        ...DEFAULT_SETTINGS,
        translationMode: 'vision_ai',
        useWebGpu: true,
        activeOcrModelId: 'ppocr-v6-multilingual'
      }
    });

    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'GET_OCR_STATUS') return { success: true, backend: 'idle' };
      if (msg.action === 'GET_DEBUG_LOGS') return { success: true, logs: [] };
      return { success: true };
    });

    await import('../../src/popup/popup');
    for (const fn of domReadyHandlers) fn();
    await new Promise((r) => setTimeout(r, 60));

    const actions = sendMessageMock.mock.calls.map(([m]) => m?.action);
    expect(actions).not.toContain('WARMUP_OCR');
    expect(elements.get('ocr-backend-badge').textContent).toBe('Chưa nạp');
  });
});
