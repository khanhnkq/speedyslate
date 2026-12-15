import browser from 'webextension-polyfill';
import { ModelDbService } from '../shared/model-db';
import { DialogueItem, OcrBackend } from '../shared/types';
import { BubbleAggregator } from '../worker/bubble-aggregator';
import { DebugLogger } from '../shared/debug-logger';
import { encodeErasePatches } from '../shared/erase-codec';
import type { WorkerMessageIn, WorkerMessageOut } from '../worker/ocr.worker';
import { ensureOffscreen, isOffscreenOpen, sendToOffscreen } from './offscreen-bridge';

/**
 * OcrWorkerClient — Hybrid OCR Orchestrator:
 * - Chrome MV3 (Service Worker): Uses Chrome Offscreen Document to host the Dedicated Worker + WebGPU.
 * - Firefox MV3 (Background Scripts): Directly spawns Dedicated Worker (worker.js).
 */
export class OcrWorkerClient {
  private worker: Worker | null = null;
  public currentModelId: string | null = null;
  public initializingModelId: string | null = null;
  private initMutex: Promise<void> = Promise.resolve();
  private stateEpoch = 0;
  private pendingCallbacks = new Map<string, {
    resolve: (v: any) => void;
    reject: (e: Error) => void;
  }>();
  private requestCounter = 0;

  /** Which ONNX backend is currently active inside the worker. */
  public activeBackend: OcrBackend | null = null;
  private lastRequestedUseWebGpu: boolean | null = null;

  /** True if running inside a Service Worker (Chrome), false if Event/Background Page (Firefox). */
  private get isServiceWorker(): boolean {
    return typeof Worker === 'undefined';
  }

  private clearCachedState(): void {
    this.currentModelId = null;
    this.activeBackend = null;
    this.lastRequestedUseWebGpu = null;
  }

  /**
   * Synchronize backend status with the live Offscreen Document (Chrome MV3)
   * so Service Worker restarts and offscreen Worker crashes are reflected accurately.
   */
  async syncBackendStatus(): Promise<OcrBackend | 'idle'> {
    if (!this.isServiceWorker) {
      return this.activeBackend ?? 'idle';
    }

    const open = await isOffscreenOpen();
    if (!open) {
      this.clearCachedState();
      return 'idle';
    }

    try {
      const resp: any = await sendToOffscreen({
        target: 'OFFSCREEN_OCR',
        action: 'OFFSCREEN_GET_STATUS'
      }, 1);

      if (resp?.success && (resp.backend === 'webgpu' || resp.backend === 'wasm')) {
        this.activeBackend = resp.backend as OcrBackend;
        if (resp.modelId) this.currentModelId = resp.modelId;
        if (typeof resp.useWebGpu === 'boolean') this.lastRequestedUseWebGpu = resp.useWebGpu;
        return this.activeBackend;
      }

      if (resp?.success && resp.backend === 'idle') {
        this.clearCachedState();
        return 'idle';
      }
    } catch {
      // Offscreen document may be closing or not ready yet
    }
    return this.activeBackend ?? 'idle';
  }

  private nextReqId(): string {
    return `client_${++this.requestCounter}_${Date.now()}`;
  }

  /** Direct Worker mode for Firefox / Window environments. */
  private getWorker(): Worker {
    if (this.worker) return this.worker;

    const workerUrl = browser.runtime.getURL('worker.js');
    this.worker = new Worker(workerUrl, { type: 'module' });

    this.worker.onmessage = (e: MessageEvent<WorkerMessageOut & { _reqId?: string }>) => {
      const { _reqId, ...msg } = e.data as any;

      if (_reqId && this.pendingCallbacks.has(_reqId)) {
        const { resolve, reject } = this.pendingCallbacks.get(_reqId)!;
        this.pendingCallbacks.delete(_reqId);
        if (msg.type === 'ERROR') {
          DebugLogger.error('OcrWorkerClient:DirectWorkerMsg', msg.error || 'Worker error');
          reject(new Error(msg.error || 'Worker error'));
        } else {
          resolve(msg);
        }
      }
    };

    this.worker.onerror = (e) => {
      console.error('[OcrWorkerClient] Direct Worker crashed:', e);
      DebugLogger.error('OcrWorkerClient:DirectWorkerCrash', e.message || 'Worker crash', e);
      for (const [, cb] of this.pendingCallbacks) {
        cb.reject(new Error(`Worker crashed: ${e.message}`));
      }
      this.pendingCallbacks.clear();
      this.worker = null;
      this.clearCachedState();
    };

    return this.worker;
  }

  private sendMessageDirect(msg: WorkerMessageIn & { _reqId: string }, transfer?: Transferable[]): Promise<WorkerMessageOut> {
    return new Promise((resolve, reject) => {
      this.pendingCallbacks.set(msg._reqId, { resolve, reject });
      if (transfer && transfer.length > 0) {
        this.getWorker().postMessage(msg, transfer);
      } else {
        this.getWorker().postMessage(msg);
      }
    });
  }

  private async isCachedModelStillLive(modelId: string, useWebGpu: boolean): Promise<boolean> {
    if (this.currentModelId !== modelId || !this.activeBackend || this.lastRequestedUseWebGpu !== useWebGpu) {
      return false;
    }
    if (this.isServiceWorker && !(await isOffscreenOpen())) {
      this.clearCachedState();
      return false;
    }
    return true;
  }

  private async runModelInit(modelId: string, useWebGpu: boolean): Promise<OcrBackend> {
    const epoch = this.stateEpoch;
    this.initializingModelId = modelId;
    try {
      let backend: OcrBackend;

      if (this.isServiceWorker) {
        await ensureOffscreen();
        if (epoch !== this.stateEpoch) {
          throw new Error('OCR worker reset for backend change');
        }
        const resp: any = await sendToOffscreen({
          target: 'OFFSCREEN_OCR',
          action: 'OFFSCREEN_INIT_MODEL',
          modelId,
          useWebGpu
        });

        if (!resp?.success) {
          throw new Error(resp?.error || 'Khởi tạo OCR trong offscreen thất bại');
        }
        backend = resp.backend as OcrBackend;
      } else {
        const status = await ModelDbService.getModelStatus(modelId);
        if (status.status !== 'ready') {
          throw new Error(`Model OCR "${modelId}" chưa được tải. Vui lòng mở popup tiện ích để tải model.`);
        }

        const buffers = await ModelDbService.getModelBuffers(modelId);
        if (epoch !== this.stateEpoch) {
          throw new Error('OCR worker reset for backend change');
        }

        const result = await this.sendMessageDirect({
          _reqId: this.nextReqId(),
          type: 'INIT_MODEL',
          modelId,
          detBuffer: buffers.detBuffer,
          det2Buffer: buffers.det2Buffer,
          recBuffer: buffers.recBuffer,
          keysText: buffers.keysText,
          useWebGpu
        } as any);

        if (!result.success) {
          throw new Error(`Worker INIT_MODEL thất bại: ${(result as any).error}`);
        }
        backend = (result as any).backend || (useWebGpu ? 'webgpu' : 'wasm');
      }

      if (epoch !== this.stateEpoch) {
        throw new Error('OCR worker reset during initialization');
      }

      this.currentModelId = modelId;
      this.activeBackend = backend;
      this.lastRequestedUseWebGpu = useWebGpu;
      return backend;
    } catch (err: any) {
      if (epoch === this.stateEpoch) {
        this.clearCachedState();
      }
      DebugLogger.error('OcrWorkerClient:ensureModelLoaded', err.message, err);
      throw err;
    } finally {
      if (epoch === this.stateEpoch) {
        this.initializingModelId = null;
      }
    }
  }

  /**
   * Ensure the requested model is loaded inside the worker (or offscreen document).
   * Serialized via promise mutex to eliminate async check-then-act races.
   */
  async ensureModelLoaded(modelId: string, useWebGpu = true): Promise<OcrBackend> {
    const prev = this.initMutex;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    this.initMutex = prev.then(() => gate, () => gate);

    await prev;
    try {
      if (await this.isCachedModelStillLive(modelId, useWebGpu)) {
        return this.activeBackend!;
      }
      return await this.runModelInit(modelId, useWebGpu);
    } finally {
      release();
    }
  }

  /**
   * Run OCR on input image. Handles both Chrome Offscreen and Firefox direct Worker.
   */
  async runOcr(params: {
    dataUrl?: string;
    imageUrl?: string;
    width?: number;
    height?: number;
    sourceLang?: string;
    translateSfx?: boolean;
  }): Promise<{ dialogues: DialogueItem[]; width: number; height: number }> {
    try {
      const translateSfx = params.translateSfx ?? false;
      if (this.isServiceWorker) {
        await ensureOffscreen();
        const resp: any = await sendToOffscreen({
          target: 'OFFSCREEN_OCR',
          action: 'OFFSCREEN_PROCESS_IMAGE',
          modelId: this.currentModelId,
          useWebGpu: this.lastRequestedUseWebGpu ?? (this.activeBackend !== 'wasm'),
          dataUrl: params.dataUrl,
          imageUrl: params.imageUrl,
          width: params.width,
          height: params.height,
          sourceLang: params.sourceLang,
          translateSfx
        });

        if (!resp?.success) {
          throw new Error(resp?.error || 'Lỗi nhận diện OCR trong offscreen document');
        }

        return {
          dialogues: resp.dialogues || [],
          width: resp.width || 800,
          height: resp.height || 1200
        };
      } else {
        let blob: Blob;
        if (params.dataUrl) {
          const res = await fetch(params.dataUrl);
          blob = await res.blob();
        } else if (params.imageUrl) {
          const res = await fetch(params.imageUrl);
          blob = await res.blob();
        } else {
          throw new Error('Thiếu ảnh để nhận diện OCR');
        }

        const bitmap = await createImageBitmap(blob);
        const width = bitmap.width || params.width || 800;
        const height = bitmap.height || params.height || 1200;

        const result = await this.sendMessageDirect({
          _reqId: this.nextReqId(),
          type: 'PROCESS_IMAGE',
          imageBitmap: bitmap,
          translateSfx
        } as any, [bitmap]);

        const rawLines = (result as any).dialogues as DialogueItem[];
        const dialogues = BubbleAggregator.aggregateDialogues(rawLines, width, height, params.sourceLang);
        encodeErasePatches(dialogues);

        return { dialogues, width, height };
      }
    } catch (err: any) {
      DebugLogger.error('OcrWorkerClient:runOcr', err.message, err);
      throw err;
    }
  }

  /** Force reload with a different backend preference (invalidates in-flight epoch and clears state). */
  async resetForBackendChange(): Promise<void> {
    this.stateEpoch++;
    this.initializingModelId = null;
    this.clearCachedState();
    if (this.isServiceWorker) {
      try {
        await browser.runtime.sendMessage({
          target: 'OFFSCREEN_OCR',
          action: 'OFFSCREEN_RESET'
        });
      } catch {
        // ignore if offscreen not open
      }
    } else {
      const resetErr = new Error('OCR worker reset for backend change');
      for (const [, cb] of this.pendingCallbacks) {
        cb.reject(resetErr);
      }
      this.pendingCallbacks.clear();
      this.worker?.terminate();
      this.worker = null;
    }
  }

  /** Terminate worker and reset state. */
  terminate(): void {
    this.resetForBackendChange().catch(() => {});
  }
}

export const ocrWorkerClient = new OcrWorkerClient();
