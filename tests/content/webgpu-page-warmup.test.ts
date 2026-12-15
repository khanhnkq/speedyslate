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
  const classes = new Set<string>();
  return {
    tagName: tag.toUpperCase(),
    id: '', className: '', innerHTML: '', textContent: '', title: '', alt: '',
    src: '', currentSrc: '', complete: true,
    naturalWidth: 0, naturalHeight: 0, width: 0, height: 0,
    style: {
      setProperty(k: string, v: string) { (this as any)[k] = v; },
      removeProperty(k: string) { delete (this as any)[k]; }
    } as Record<string, any>,
    dataset: {} as Record<string, string>,
    parentElement: null as any, parentNode: null as any, children: [] as any[],
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      contains: (c: string) => classes.has(c)
    },
    appendChild(child: any) {
      child.parentElement = this;
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(newNode: any, refNode: any) {
      newNode.parentElement = this;
      newNode.parentNode = this;
      const idx = this.children.indexOf(refNode);
      if (idx === -1) this.children.push(newNode);
      else this.children.splice(idx, 0, newNode);
      return newNode;
    },
    remove() {}, setAttribute() {}, getAttribute: () => null, closest: () => null, contains: () => false,
    compareDocumentPosition: () => 4,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }),
    addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => []
  };
}

function makeComicImage(src = 'https://cdn.example.com/ch1/page-1.jpg'): any {
  const container = makeFakeElement('div');
  const img = makeFakeElement('img');
  img.src = src;
  img.currentSrc = src;
  img.naturalWidth = 800;
  img.naturalHeight = 1200;
  img.width = 800;
  img.height = 1200;
  img.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 1200, width: 800, height: 1200 });
  container.appendChild(img);
  return img;
}

describe('Content script WebGPU auto-warmup gates, throttling & HUD dedup', () => {
  const origWindow = (globalThis as any).window;
  const origDocument = (globalThis as any).document;
  const origMutationObserver = (globalThis as any).MutationObserver;
  const origIntersectionObserver = (globalThis as any).IntersectionObserver;
  const origSessionStorage = (globalThis as any).sessionStorage;
  const origNode = (globalThis as any).Node;

  let pageImages: any[];
  let mutationCallbacks: Array<{ cb: Function; target: any }>;
  let windowListeners: Map<string, Function[]>;
  let hudTitleHistory: string[];

  const mockSettings = (overrides: Record<string, any> = {}) => {
    storageGetMock.mockResolvedValue({
      speedyslate_settings: { ...DEFAULT_SETTINGS, allowAllSites: true, translationMode: 'hybrid_ocr', useWebGpu: true, ...overrides }
    });
  };

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    pageImages = [];
    mutationCallbacks = [];
    windowListeners = new Map();
    hudTitleHistory = [];

    const body = makeFakeElement('body');
    const head = makeFakeElement('head');
    (globalThis as any).Node = class { static DOCUMENT_POSITION_FOLLOWING = 4; };
    (globalThis as any).document = {
      readyState: 'complete', body, head, documentElement: body,
      createElement: (tag: string) => {
        const el = makeFakeElement(tag);
        if (tag === 'button') {
          let titleVal = '';
          Object.defineProperty(el, 'title', {
            get: () => titleVal,
            set: (v: string) => {
              titleVal = v;
              if (el.id === 'speedyslate-floating-btn') hudTitleHistory.push(v);
            }
          });
        }
        return el;
      },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: (sel: string) => (sel === 'img' ? pageImages : []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    };
    (globalThis as any).window = {
      location: { hostname: 'mangadex.org', pathname: '/chapter/1', href: 'https://mangadex.org/chapter/1' },
      innerWidth: 1280, innerHeight: 800,
      addEventListener: (type: string, fn: Function) => {
        const list = windowListeners.get(type) ?? [];
        list.push(fn);
        windowListeners.set(type, list);
      },
      removeEventListener: vi.fn()
    };
    (globalThis as any).sessionStorage = { getItem: vi.fn().mockReturnValue(null), setItem: vi.fn() };
    (globalThis as any).MutationObserver = class {
      private cb: Function;
      constructor(cb: Function) { this.cb = cb; }
      observe(target: any) { mutationCallbacks.push({ cb: this.cb, target }); }
      disconnect() {}
    };
    (globalThis as any).IntersectionObserver = class { observe() {} disconnect() {} };
  });

  afterEach(() => {
    vi.useRealTimers();
    (globalThis as any).window = origWindow;
    (globalThis as any).document = origDocument;
    (globalThis as any).MutationObserver = origMutationObserver;
    (globalThis as any).IntersectionObserver = origIntersectionObserver;
    (globalThis as any).sessionStorage = origSessionStorage;
    (globalThis as any).Node = origNode;
  });

  it('triggers WARMUP_OCR on fresh page load when eligible comic images exist and model is ready', async () => {
    pageImages = [makeComicImage()];
    mockSettings();
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'CHECK_MODEL_STATUS') return { success: true, status: { id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 } };
      if (msg.action === 'WARMUP_OCR') return { success: true, backend: 'webgpu' };
      return { success: true, translations: {} };
    });

    await import('../../src/content/index');
    await new Promise((r) => setTimeout(r, 50));

    const actions = sendMessageMock.mock.calls.map(([msg]) => msg?.action);
    expect(actions).toContain('CHECK_MODEL_STATUS');
    expect(actions).toContain('WARMUP_OCR');
  });

  it('does NOT send WARMUP_OCR on 0-image pages or empty subframes (P1-1)', async () => {
    pageImages = [];
    mockSettings();
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'CHECK_MODEL_STATUS') return { success: true, status: { id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 } };
      return { success: true, backend: 'webgpu', translations: {} };
    });

    await import('../../src/content/index');
    await new Promise((r) => setTimeout(r, 50));
    for (const fn of windowListeners.get('pageshow') ?? []) fn({ persisted: true });
    await new Promise((r) => setTimeout(r, 30));

    const actions = sendMessageMock.mock.calls.map(([msg]) => msg?.action);
    expect(actions).toContain('CHECK_MODEL_STATUS');
    expect(actions).not.toContain('WARMUP_OCR');
  });

  it('warms up lazily when SPA panels mount after initial 0-image page load', async () => {
    vi.useFakeTimers();
    pageImages = [];
    mockSettings();
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'CHECK_MODEL_STATUS') return { success: true, status: { id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 } };
      if (msg.action === 'WARMUP_OCR') return { success: true, backend: 'webgpu' };
      return { success: true, translations: {} };
    });

    await import('../../src/content/index');
    await vi.advanceTimersByTimeAsync(50);
    expect(sendMessageMock.mock.calls.filter(([m]) => m?.action === 'WARMUP_OCR')).toHaveLength(0);

    pageImages = [makeComicImage('https://cdn.example.com/spa/page-1.jpg')];
    for (const entry of mutationCallbacks) {
      if (entry.target === (globalThis as any).document.body) entry.cb();
    }
    await vi.advanceTimersByTimeAsync(350);

    expect(sendMessageMock.mock.calls.filter(([m]) => m?.action === 'WARMUP_OCR')).toHaveLength(1);
  });

  it('does NOT send WARMUP_OCR when model is not_downloaded, site is disallowed, or mode is vision_ai', async () => {
    pageImages = [makeComicImage()];

    mockSettings();
    sendMessageMock.mockImplementation(async (msg: any) =>
      msg.action === 'CHECK_MODEL_STATUS'
        ? { success: true, status: { id: 'ppocr-v6-multilingual', status: 'not_downloaded', progressPercent: 0 } }
        : { success: true, translations: {} }
    );
    await import('../../src/content/index');
    await new Promise((r) => setTimeout(r, 40));
    expect(sendMessageMock.mock.calls.map(([m]) => m?.action)).not.toContain('WARMUP_OCR');

    vi.resetModules();
    vi.clearAllMocks();
    mockSettings({ allowAllSites: false, customSites: [] });
    await import('../../src/content/index');
    await new Promise((r) => setTimeout(r, 40));
    expect(sendMessageMock).not.toHaveBeenCalled();

    vi.resetModules();
    vi.clearAllMocks();
    mockSettings({ translationMode: 'vision_ai' });
    sendMessageMock.mockImplementation(async (msg: any) =>
      msg.action === 'CHECK_MODEL_STATUS'
        ? { success: true, status: { id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 } }
        : { success: true, translations: {} }
    );
    await import('../../src/content/index');
    await new Promise((r) => setTimeout(r, 40));
    const actions = sendMessageMock.mock.calls.map(([m]) => m?.action);
    expect(actions).toContain('CHECK_MODEL_STATUS');
    expect(actions).not.toContain('WARMUP_OCR');
  });

  it('throttles repeated scroll/recycle warmups within cooldown, bypasses on pageshow persisted, and deduplicates HUD logs (P2-1)', async () => {
    vi.useFakeTimers();
    const img1 = makeComicImage('https://cdn.example.com/ch1/page-1.jpg');
    pageImages = [img1];
    mockSettings();

    let reportedBackend: 'webgpu' | 'wasm' = 'webgpu';
    sendMessageMock.mockImplementation(async (msg: any) => {
      if (msg.action === 'CHECK_MODEL_STATUS') return { success: true, status: { id: 'ppocr-v6-multilingual', status: 'ready', progressPercent: 100 } };
      if (msg.action === 'WARMUP_OCR') return { success: true, backend: reportedBackend };
      return { success: true, translations: {} };
    });

    await import('../../src/content/index');
    await vi.advanceTimersByTimeAsync(50);
    expect(sendMessageMock.mock.calls.filter(([m]) => m?.action === 'WARMUP_OCR')).toHaveLength(1);

    pageImages = [img1, makeComicImage('https://cdn.example.com/ch1/page-2.jpg')];
    for (const entry of mutationCallbacks) {
      if (entry.target === (globalThis as any).document.body) entry.cb();
    }
    await vi.advanceTimersByTimeAsync(350);

    img1.src = 'https://cdn.example.com/ch1/page-3.jpg';
    img1.currentSrc = img1.src;
    for (const entry of mutationCallbacks) {
      if (entry.target === img1) entry.cb();
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(sendMessageMock.mock.calls.filter(([m]) => m?.action === 'WARMUP_OCR')).toHaveLength(1);
    expect(hudTitleHistory.filter((t) => t.includes('(WebGPU)')).length).toBe(1);

    for (const fn of windowListeners.get('pageshow') ?? []) fn({ persisted: true });
    await vi.advanceTimersByTimeAsync(50);
    expect(sendMessageMock.mock.calls.filter(([m]) => m?.action === 'WARMUP_OCR')).toHaveLength(2);
    expect(hudTitleHistory.filter((t) => t.includes('(WebGPU)')).length).toBe(1);

    reportedBackend = 'wasm';
    await vi.advanceTimersByTimeAsync(31_000);
    pageImages = [...pageImages, makeComicImage('https://cdn.example.com/ch1/page-4.jpg')];
    for (const entry of mutationCallbacks) {
      if (entry.target === (globalThis as any).document.body) entry.cb();
    }
    await vi.advanceTimersByTimeAsync(350);
    expect(sendMessageMock.mock.calls.filter(([m]) => m?.action === 'WARMUP_OCR')).toHaveLength(3);
    expect(hudTitleHistory.filter((t) => t.includes('(WASM)')).length).toBe(1);
  });
});
