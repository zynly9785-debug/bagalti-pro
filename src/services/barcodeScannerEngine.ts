/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { normalizeBarcode } from '../utils/appRules.ts';

export const SUPPORTED_BARCODE_FORMATS = [
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.ITF,
  BarcodeFormat.CODABAR,
  BarcodeFormat.QR_CODE,
  BarcodeFormat.DATA_MATRIX,
];

const NATIVE_DETECTOR_FORMATS = [
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'code_128',
  'code_39',
  'itf',
  'codabar',
  'qr_code',
  'data_matrix',
];

export interface BarcodeScannerSession {
  stop: () => void;
  toggleTorch: (enabled: boolean) => Promise<boolean>;
  isTorchSupported: () => boolean;
}

export interface StartBarcodeScannerOptions {
  videoElement: HTMLVideoElement;
  onDetected: (barcode: string) => void;
  onCameraError?: (arabicMessage: string) => void;
  onReady?: () => void;
  continuous?: boolean;
  scanIntervalMs?: number;
}

let audioCtx: AudioContext | null = null;

export function playScanBeep(soundEnabled = true): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(55);
    } catch {
      // ignore vibration block
    }
  }
  if (!soundEnabled || typeof window === 'undefined') return;
  try {
    const AudioContextCtor =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return;
    if (!audioCtx) audioCtx = new AudioContextCtor();
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => undefined);
    }
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1180, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.14, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.11);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.12);
  } catch {
    // ignore audio block
  }
}

export function playScanAlertBeep(soundEnabled = true): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([40, 40, 40]);
    } catch {
      // ignore
    }
  }
  if (!soundEnabled || typeof window === 'undefined') return;
  try {
    const AudioContextCtor =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return;
    if (!audioCtx) audioCtx = new AudioContextCtor();
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => undefined);
    }
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.19);
  } catch {
    // ignore
  }
}

export function createConfiguredReader(scanIntervalMs = 190): BrowserMultiFormatReader {
  const hints = new Map<DecodeHintType, unknown>();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, SUPPORTED_BARCODE_FORMATS);
  hints.set(DecodeHintType.TRY_HARDER, true);
  return new BrowserMultiFormatReader(hints, {
    delayBetweenScanAttempts: scanIntervalMs,
    delayBetweenScanSuccess: 300,
  });
}

function mapCameraErrorToArabic(error: unknown): string {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error || '');
  if (/NotAllowed|Permission|denied/i.test(msg)) {
    return 'إذن الكاميرا مرفوض. اسمح للتطبيق بالوصول إلى الكاميرا من إعدادات الهاتف ثم أعد المحاولة.';
  }
  if (/NotFound|Requested device not found|no camera|DevicesNotFound/i.test(msg)) {
    return 'لم يتم العثور على كاميرا متصلة في هذا الجهاز. يمكنك إدخال الباركود يدوياً أو عبر ماسح خارجي.';
  }
  if (/NotReadable|TrackStartError|in use/i.test(msg)) {
    return 'الكاميرا مستخدمة حالياً في تطبيق آخر أو نافذة أخرى. أغلقها ثم أعد المحاولة.';
  }
  return 'تعذر تشغيل الكاميرا. تحقق من الأذونات أو أدخل الباركود يدوياً.';
}

async function applyOptimalTrackConstraints(videoElement: HTMLVideoElement): Promise<void> {
  try {
    const stream = videoElement.srcObject as MediaStream | null;
    const track = stream?.getVideoTracks()?.[0];
    if (!track || typeof track.applyConstraints !== 'function') return;
    const caps = (typeof track.getCapabilities === 'function' ? track.getCapabilities() : {}) as Record<string, unknown>;
    const advanced: Record<string, unknown> = {};
    if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
      advanced.focusMode = 'continuous';
    }
    if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes('continuous')) {
      advanced.exposureMode = 'continuous';
    }
    if (Array.isArray(caps.whiteBalanceMode) && caps.whiteBalanceMode.includes('continuous')) {
      advanced.whiteBalanceMode = 'continuous';
    }
    if (Object.keys(advanced).length > 0) {
      await track.applyConstraints({ advanced: [advanced as MediaTrackConstraintSet] });
    }
  } catch {
    // Graceful no-op when camera driver does not support advanced constraints
  }
}

type NativeBarcodeDetector = {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
};

async function tryCreateNativeDetector(): Promise<NativeBarcodeDetector | null> {
  try {
    const Ctor = (
      window as unknown as {
        BarcodeDetector?: (new (opts?: { formats?: string[] }) => NativeBarcodeDetector) & {
          getSupportedFormats?: () => Promise<string[]>;
        };
      }
    ).BarcodeDetector;
    if (!Ctor) return null;
    let formats = NATIVE_DETECTOR_FORMATS;
    if (typeof Ctor.getSupportedFormats === 'function') {
      const supported = await Ctor.getSupportedFormats();
      const filtered = NATIVE_DETECTOR_FORMATS.filter((f) => supported.includes(f));
      if (filtered.length === 0) return null;
      formats = filtered;
    }
    return new Ctor({ formats });
  } catch {
    return null;
  }
}

function applyLuminanceContrast(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  try {
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    const factor = 1.45;
    for (let i = 0; i < data.length; i += 4) {
      const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const boosted = Math.max(0, Math.min(255, (luma - 128) * factor + 128));
      data[i] = boosted;
      data[i + 1] = boosted;
      data[i + 2] = boosted;
    }
    ctx.putImageData(imageData, 0, 0);
  } catch {
    // Fallback gracefully if canvas pixels are tainted or memory constrained
  }
}

function enhanceVideoFrameToCanvas(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  passIndex: number,
): boolean {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) return false;

  const fullFrame = passIndex % 3 === 1;
  const applyContrast = passIndex % 3 === 2;

  const sw = fullFrame ? vw : Math.max(160, Math.floor(vw * 0.86));
  const sh = fullFrame ? vh : Math.max(120, Math.floor(vh * 0.62));
  const sx = fullFrame ? 0 : Math.floor((vw - sw) / 2);
  const sy = fullFrame ? 0 : Math.floor((vh - sh) / 2);

  const scale = Math.min(1, 960 / Math.max(sw, sh));
  const dw = Math.max(120, Math.round(sw * scale));
  const dh = Math.max(90, Math.round(sh * scale));

  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, dw, dh);
  if (applyContrast) {
    applyLuminanceContrast(ctx, dw, dh);
  }
  return true;
}

function safeStopControls(controls: IScannerControls | null): void {
  if (!controls) return;
  try {
    const maybePromise = controls.stop() as unknown;
    if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
      void (maybePromise as Promise<unknown>).catch(() => undefined);
    }
  } catch {
    // ignore synchronous stop error
  }
}

function isConstraintRejection(error: unknown): boolean {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error || '');
  return /OverconstrainedError|ConstraintNotSatisfied|NotFoundError/i.test(msg);
}

export async function startUnifiedBarcodeScanner(
  options: StartBarcodeScannerOptions,
): Promise<BarcodeScannerSession> {
  const {
    videoElement,
    onDetected,
    onCameraError,
    onReady,
    continuous = true,
    scanIntervalMs = 190,
  } = options;

  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    const errMsg = 'هذا المتصفح/النظام لا يدعم الوصول المباشر إلى الكاميرا. يمكنك استخدام الإدخال اليدوي أو ماسح خارجي.';
    onCameraError?.(errMsg);
    throw new Error(errMsg);
  }

  let stopped = false;
  let controls: IScannerControls | null = null;
  let enhanceTimer: number | null = null;
  let nativeTimer: number | null = null;
  let passCounter = 0;
  const offscreenCanvas = document.createElement('canvas');
  const reader = createConfiguredReader(scanIntervalMs);
  const enhanceReader = createConfiguredReader(scanIntervalMs);

  const cleanupResources = () => {
    if (enhanceTimer !== null) {
      window.clearInterval(enhanceTimer);
      enhanceTimer = null;
    }
    if (nativeTimer !== null) {
      window.clearInterval(nativeTimer);
      nativeTimer = null;
    }
    safeStopControls(controls);
    controls = null;
    const stream = videoElement.srcObject as MediaStream | null;
    if (stream) {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
    }
    videoElement.srcObject = null;
  };

  const stop = () => {
    stopped = true;
    cleanupResources();
  };

  const emitCode = (raw: string) => {
    const clean = normalizeBarcode(raw);
    if (!clean || stopped) return;
    if (!continuous) {
      stop();
    }
    onDetected(clean);
  };

  const constraintFallbacks: MediaStreamConstraints[] = [
    {
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    },
    {
      audio: false,
      video: { facingMode: 'environment' },
    },
    {
      audio: false,
      video: true,
    },
  ];

  const startDecodeWithFallback = async (): Promise<IScannerControls> => {
    let lastError: unknown;
    for (let i = 0; i < constraintFallbacks.length; i += 1) {
      if (stopped) {
        throw new Error('Scanner stopped before camera started');
      }
      try {
        return await reader.decodeFromConstraints(
          constraintFallbacks[i],
          videoElement,
          (result, scanError) => {
            if (stopped) return;
            if (result) {
              emitCode(result.getText());
              return;
            }
            if (
              scanError &&
              !['NotFoundException', 'ChecksumException', 'FormatException'].includes(scanError.name)
            ) {
              if (/permission|camera|device|media|constraint/i.test(`${scanError.name} ${scanError.message}`)) {
                onCameraError?.(mapCameraErrorToArabic(scanError));
              }
            }
          },
        );
      } catch (err) {
        lastError = err;
        cleanupResources();
        if (!isConstraintRejection(err) || i === constraintFallbacks.length - 1) {
          throw err;
        }
      }
    }
    throw lastError;
  };

  try {
    const nativeDetectorPromise = tryCreateNativeDetector();
    controls = await startDecodeWithFallback();

    if (stopped) {
      cleanupResources();
      return {
        stop,
        toggleTorch: async () => false,
        isTorchSupported: () => false,
      };
    }

    await applyOptimalTrackConstraints(videoElement);
    if (stopped) {
      cleanupResources();
      return {
        stop,
        toggleTorch: async () => false,
        isTorchSupported: () => false,
      };
    }

    onReady?.();

    const nativeDetector = await nativeDetectorPromise;
    if (stopped) {
      cleanupResources();
      return {
        stop,
        toggleTorch: async () => false,
        isTorchSupported: () => false,
      };
    }

    // Native hardware-accelerated dual scan path if supported by device WebView/Chromium
    if (nativeDetector) {
      nativeTimer = window.setInterval(() => {
        if (stopped || videoElement.readyState < 2 || !videoElement.videoWidth || !videoElement.videoHeight) return;
        void nativeDetector
          .detect(videoElement)
          .then((codes) => {
            if (stopped) return;
            const first = codes.find((c) => typeof c.rawValue === 'string' && normalizeBarcode(c.rawValue).length > 0);
            if (first?.rawValue) emitCode(first.rawValue);
          })
          .catch(() => undefined);
      }, 240);
    }

    // Alternating ROI & full-frame contrast retry via dedicated enhanceReader (never contends with primary reader)
    enhanceTimer = window.setInterval(() => {
      if (stopped || videoElement.readyState < 2) return;
      try {
        const currentPass = passCounter++;
        if (!enhanceVideoFrameToCanvas(videoElement, offscreenCanvas, currentPass)) return;
        const result = enhanceReader.decodeFromCanvas(offscreenCanvas);
        if (result) emitCode(result.getText());
      } catch {
        // Expected on frames without readable code
      }
    }, 420);
  } catch (error) {
    const wasStopped = stopped;
    cleanupResources();
    if (wasStopped) {
      return {
        stop,
        toggleTorch: async () => false,
        isTorchSupported: () => false,
      };
    }
    const arabicError = mapCameraErrorToArabic(error);
    onCameraError?.(arabicError);
    throw new Error(arabicError);
  }

  return {
    stop,
    isTorchSupported: () => {
      if (!controls?.switchTorch) return false;
      const stream = videoElement.srcObject as MediaStream | null;
      const track = stream?.getVideoTracks()?.[0];
      if (!track || typeof track.getCapabilities !== 'function') return Boolean(controls.switchTorch);
      const caps = track.getCapabilities() as { torch?: boolean };
      return caps.torch !== false;
    },
    toggleTorch: async (enabled: boolean) => {
      if (!controls?.switchTorch) return false;
      try {
        await controls.switchTorch(enabled);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export async function decodeBarcodeFromImageFile(file: File): Promise<string> {
  const reader = createConfiguredReader(150);
  const imageUrl = URL.createObjectURL(file);
  try {
    try {
      const result = await reader.decodeFromImageUrl(imageUrl);
      const val = normalizeBarcode(result.getText());
      if (val) return val;
    } catch {
      // Retry via canvas
    }

    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر تحميل الصورة'));
      el.src = imageUrl;
    });

    const canvas = document.createElement('canvas');
    const maxDim = 1280;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    canvas.width = Math.max(100, Math.round(img.width * scale));
    canvas.height = Math.max(100, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('تعذر معالجة الصورة');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    try {
      const plainResult = reader.decodeFromCanvas(canvas);
      const plainText = normalizeBarcode(plainResult.getText());
      if (plainText) return plainText;
    } catch {
      // Retry with software contrast boost
    }

    applyLuminanceContrast(ctx, canvas.width, canvas.height);
    const enhancedResult = reader.decodeFromCanvas(canvas);
    const text = normalizeBarcode(enhancedResult.getText());
    if (!text) throw new Error('لم يُعثر على باركود واضح في الصورة؛ قرّب الرمز وتجنب الوهج.');
    return text;
  } catch (error) {
    if (error instanceof Error && /No MultiFormat Readers|NotFound/i.test(error.message)) {
      throw new Error('لم يُعثر على باركود واضح في الصورة؛ قرّب الرمز وحاول بإضاءة أفضل.');
    }
    throw error instanceof Error ? error : new Error('تعذرت قراءة الباركود من الصورة.');
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}
