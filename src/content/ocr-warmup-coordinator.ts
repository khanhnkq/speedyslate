import { ExtensionSettings } from '../shared/types';
import { ModelMissingBanner } from './missing-banner';
import { SafeMessenger } from './safe-messenger';

const WARMUP_COOLDOWN_MS = 30_000;

export interface OcrWarmupCoordinatorDeps {
  hasEligibleImages: () => boolean;
  getSettings: () => ExtensionSettings | undefined;
  onLog: (message: string, isError?: boolean) => void;
}

export class OcrWarmupCoordinator {
  public isModelReady = false;
  private inFlight: Promise<void> | null = null;
  private lastWarmupAt = 0;
  private lastLoggedBackend: 'webgpu' | 'wasm' | null = null;
  private pageShowListener: ((e: PageTransitionEvent) => void) | null = null;

  constructor(private readonly deps: OcrWarmupCoordinatorDeps) {}

  public attachPageShow(): void {
    if (this.pageShowListener) return;
    this.pageShowListener = (e: PageTransitionEvent) => {
      if (e.persisted) {
        this.trigger(true);
      }
    };
    window.addEventListener('pageshow', this.pageShowListener);
  }

  public detach(): void {
    if (this.pageShowListener) {
      window.removeEventListener('pageshow', this.pageShowListener);
      this.pageShowListener = null;
    }
    this.inFlight = null;
    this.lastWarmupAt = 0;
    this.lastLoggedBackend = null;
  }

  public async checkModelStatus(showBannerIfMissing: boolean): Promise<boolean> {
    try {
      const resp: any = await SafeMessenger.send({ action: 'CHECK_MODEL_STATUS' });
      if (resp?.success && resp.status?.status === 'ready') {
        this.isModelReady = true;
        this.deps.onLog('Model OCR da san sang');
        this.trigger();
      } else {
        this.isModelReady = false;
        this.deps.onLog('Chua tai model OCR. Mo popup tien ich de tai (~10MB)', true);
        if (showBannerIfMissing) {
          ModelMissingBanner.show();
        }
      }
    } catch (err: any) {
      this.deps.onLog(`Loi kiem tra model: ${err.message}`, true);
    }
    return this.isModelReady;
  }

  public trigger(force: boolean = false): void {
    if (
      !this.isModelReady ||
      !this.deps.hasEligibleImages() ||
      this.deps.getSettings()?.translationMode === 'vision_ai' ||
      this.inFlight
    ) {
      return;
    }

    const now = Date.now();
    if (!force && this.lastWarmupAt > 0 && now - this.lastWarmupAt < WARMUP_COOLDOWN_MS) {
      return;
    }

    this.lastWarmupAt = now;
    this.inFlight = SafeMessenger.send({ action: 'WARMUP_OCR' })
      .then((resp: any) => {
        if (resp?.backend === 'webgpu' || resp?.backend === 'wasm') {
          if (this.lastLoggedBackend !== resp.backend) {
            this.lastLoggedBackend = resp.backend;
            this.deps.onLog(`Model OCR da san sang (${resp.backend === 'webgpu' ? 'WebGPU' : 'WASM'})`);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        this.inFlight = null;
      });
  }
}
