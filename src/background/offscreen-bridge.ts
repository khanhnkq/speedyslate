import browser from 'webextension-polyfill';
import { DebugLogger } from '../shared/debug-logger';

declare const chrome: any;

let offscreenCreatingPromise: Promise<void> | null = null;

/**
 * Check if the Offscreen Document is already open in Chrome.
 * Prefers chrome.runtime.getContexts before falling back to deprecated chrome.offscreen.hasDocument.
 */
export async function isOffscreenOpen(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.offscreen) return false;
  try {
    if (typeof chrome.runtime?.getContexts === 'function') {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT']
      });
      return Array.isArray(contexts) && contexts.length > 0;
    }
    if ('hasDocument' in chrome.offscreen && typeof chrome.offscreen.hasDocument === 'function') {
      return await chrome.offscreen.hasDocument();
    }
  } catch {
    // ignore
  }
  return false;
}

export async function ensureOffscreen(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.offscreen) return;
  if (await isOffscreenOpen()) return;

  if (offscreenCreatingPromise) return offscreenCreatingPromise;

  offscreenCreatingPromise = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: 'src/offscreen/offscreen.html',
        reasons: ['WORKERS'],
        justification: 'Run PaddleOCR in Dedicated Worker with WebGPU/WASM'
      });
    } catch (e: any) {
      if (!e.message?.includes('Only a single offscreen document may be created')) {
        console.error('[OcrWorkerClient] Offscreen creation error:', e);
        DebugLogger.error('OcrWorkerClient:OffscreenCreate', e.message, e);
      }
    } finally {
      offscreenCreatingPromise = null;
    }
  })();

  return offscreenCreatingPromise;
}

export async function sendToOffscreen(payload: Record<string, any>, retries = 2): Promise<any> {
  let lastError: any;
  for (let attempt = 0; attempt <= retries; attempt++) {
    lastError = undefined;
    try {
      const resp = await browser.runtime.sendMessage(payload);
      if (resp !== undefined) return resp;
    } catch (err: any) {
      lastError = err;
      const msg = err?.message || '';
      if (!msg.includes('Receiving end does not exist') && !msg.includes('Could not establish connection')) {
        throw err;
      }
    }
    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
    }
  }
  if (lastError) throw lastError;
  return undefined;
}
