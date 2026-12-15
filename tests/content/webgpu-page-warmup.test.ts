import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/presets';

const sendMessageMock = vi.fn();
const storageGetMock = vi.fn();
const onMessageAddListenerMock = vi.fn();

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      sendMessage: (...args: any[]) => sendMessageMock(...args),
      onMessage: { addListener: (...args: any[]) => onMessageAddListenerMock(...args) },
      getURL: (p: string) => `chrome-extension://test/${p}`
    },
    storage: {
      local: {
        get: (...args: any[]) => storageGetMock(...args),
        set: vi.fn().mockResolvedValue(undefined)
      }
    }
  }
}));

function makeFakeElement(tag: string): any {
  const listeners = new Map<string, Function[]>();
  return {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    innerHTML: '',
    textContent: '',
    title: '',
    style: {},
    dataset: {},
    children: [] as any[],
    appendChild(child: any) {
      this.children.push(child);
      return child;
    },
    remove() {},
    setAttribute() {},
    getAttribute: () => null,
    contains: () => false,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }),
    addEventListener(type: string, fn: Function) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener() {},
    querySelectorAll: () => []
  };
}

describe('Content script WebGPU auto-warmup on new page load', () => {
  const origWindow = (globalThis as any).window;
  const origDocument = (globalThis as any).document;
  const origMutationObserver = (globalThis as any).MutationObserver;
  const origIntersectionObserver = (globalThis as any).IntersectionObserver;
  const origSessionStorage = (globalThis as any).sessionStorage;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();

    const body = makeFakeElement('body');
    const head = makeFakeElement('head');

    (globalThis as any).document = {
      readyState: 'complete',
      body,
      head,
      documentElement: body,
      createElement: (tag: string) => makeFakeElement(tag),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    };

    (globalThis as any).window = {
      location: { hostname: 'mangadex.org', href: 'https://mangadex.org/chapter/1' },
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    };

    (globalThis as any).sessionStorage = {
      getItem: vi.fn().mockReturnValue(null),
      setItem: vi.fn()
    };

    (globalThis as any).MutationObserver = class {
      observe() {}
      disconnect() {}
    };

    (globalThis as any).IntersectionObserver = class {
      observe() {}
      disconnect() {}
    };
  });

  afterEach(() => {
    (globalThis as any).window = origWindow;
    (globalThis as any).document = origDocument;
    (globalThis as any).MutationObserver = origMutationObserver;
    (globalThis as any).IntersectionObserver = origIntersectionObserver;
    (globalThis as any).sessionStorage = origSessionStorage;
  });

  it('automatically triggers WARMUP_OCR on fresh page load when model is ready in hybrid_ocr mode', async () => {
    storageGetMock.mockResolvedValue({
      speedyslate_settings: {
        ...DEFAULT_SETTINGS,
        allowAllSites: true,
        translationMode: 'hybrid_ocr',
        useWebGpu: true
      }
    });

    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'CHECK_MODEL_STATUS') {
        return { success: true, status: { id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 } };
      }
      if (msg.action === 'WARMUP_OCR') {
        return { success: true, backend: 'webgpu' };
      }
      return { success: true, translations: {} };
    });

    await import('../../src/content/index');
    await new Promise((r) => setTimeout(r, 50));

    const actions = sendMessageMock.mock.calls.map(([msg]) => msg?.action);
    expect(actions).toContain('CHECK_MODEL_STATUS');
    expect(actions).toContain('WARMUP_OCR');
  });

  it('does NOT auto-warmup OCR on fresh page load when translationMode is vision_ai', async () => {
    storageGetMock.mockResolvedValue({
      speedyslate_settings: {
        ...DEFAULT_SETTINGS,
        allowAllSites: true,
        translationMode: 'vision_ai',
        useWebGpu: true
      }
    });

    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'CHECK_MODEL_STATUS') {
        return { success: true, status: { id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 } };
      }
      return { success: true, translations: {} };
    });

    await import('../../src/content/index');
    await new Promise((r) => setTimeout(r, 50));

    const actions = sendMessageMock.mock.calls.map(([msg]) => msg?.action);
    expect(actions).toContain('CHECK_MODEL_STATUS');
    expect(actions).not.toContain('WARMUP_OCR');
  });

  it('re-triggers WARMUP_OCR when a page is restored from bfcache (pageshow persisted)', async () => {
    const windowListeners = new Map<string, Function[]>();
    (globalThis as any).window.addEventListener = (type: string, fn: Function) => {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    };

    storageGetMock.mockResolvedValue({
      speedyslate_settings: {
        ...DEFAULT_SETTINGS,
        allowAllSites: true,
        translationMode: 'hybrid_ocr',
        useWebGpu: true
      }
    });

    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'CHECK_MODEL_STATUS') {
        return { success: true, status: { id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 } };
      }
      if (msg.action === 'WARMUP_OCR') {
        return { success: true, backend: 'webgpu' };
      }
      return { success: true, translations: {} };
    });

    await import('../../src/content/index');
    await new Promise((r) => setTimeout(r, 50));

    const warmupCountBefore = sendMessageMock.mock.calls.filter(([m]) => m?.action === 'WARMUP_OCR').length;
    expect(warmupCountBefore).toBe(1);

    for (const fn of windowListeners.get('pageshow') ?? []) {
      fn({ persisted: true });
    }
    await new Promise((r) => setTimeout(r, 30));

    const warmupCountAfter = sendMessageMock.mock.calls.filter(([m]) => m?.action === 'WARMUP_OCR').length;
    expect(warmupCountAfter).toBe(2);
  });
});
