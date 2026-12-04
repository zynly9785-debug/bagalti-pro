/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Capacitor } from '@capacitor/core';
import { BarcodeFormat as NativeBarcodeFormat, BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';

export const SUPPORTED_BARCODE_FORMATS = [
  BarcodeFormat.EAN_13,
  BarcodeFormat.EAN_8,
  BarcodeFormat.UPC_A,
  BarcodeFormat.UPC_E,
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.QR_CODE,
];

const NATIVE_FORMATS = [
  NativeBarcodeFormat.Ean13,
  NativeBarcodeFormat.Ean8,
  NativeBarcodeFormat.UpcA,
  NativeBarcodeFormat.UpcE,
  NativeBarcodeFormat.Code128,
  NativeBarcodeFormat.Code39,
  NativeBarcodeFormat.QrCode,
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
    try { navigator.vibrate(55); } catch { /* ignore vibration block */ }
  }
  if (!soundEnabled || typeof window === 'undefined') return;
  try {
    const AudioContextCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return;
    if (!audioCtx) audioCtx = new AudioContextCtor();
    if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => undefined);
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1180, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.14, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.11);
    osc.connect(gain); gain.connect(audioCtx.destination); osc.start(); osc.stop(audioCtx.currentTime + 0.12);
  } catch { /* ignore audio block */ }
}

export function playScanAlertBeep(soundEnabled = true): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try { navigator.vibrate([40, 40, 40]); } catch { /* ignore */ }
  }
  if (!soundEnabled || typeof window === 'undefined') return;
  try {
    const AudioContextCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return;
    if (!audioCtx) audioCtx = new AudioContextCtor();
    if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => undefined);
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.18);
    osc.connect(gain); gain.connect(audioCtx.destination); osc.start(); osc.stop(audioCtx.currentTime + 0.19);
  } catch { /* ignore audio block */ }
}

export function createConfiguredReader(scanIntervalMs = 190): BrowserMultiFormatReader {
  const hints = new Map<DecodeHintType, unknown>();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, SUPPORTED_BARCODE_FORMATS);
  hints.set(DecodeHintType.TRY_HARDER, true);
  return new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: scanIntervalMs, delayBetweenScanSuccess: 300 });
}

function mapCameraErrorToArabic(error: unknown): string {
  const msg = error instanceof Error ? `${error.name} ${error.message}` : String(error || '');
  if (/NotAllowed|Permission|denied/i.test(msg)) return 'تعذر الوصول إلى الكاميرا. امنح التطبيق صلاحية الكاميرا من إعدادات الهاتف ثم أعد المحاولة.';
  if (/NotFound|device|no camera/i.test(msg)) return 'لم يتم العثور على كاميرا في هذا الجهاز. أدخل الباركود يدوياً أو استخدم ماسحاً خارجياً.';
  if (/NotReadable|TrackStartError|in use/i.test(msg)) return 'الكاميرا مستخدمة في تطبيق آخر. أغلق التطبيق الآخر ثم أعد المحاولة.';
  return 'تعذر تشغيل ماسح الكاميرا. تحقق من الأذونات وحاول مجدداً.';
}

async function startNativeBarcodeScanner(options: StartBarcodeScannerOptions): Promise<BarcodeScannerSession> {
  const permission = await BarcodeScanner.requestPermissions();
  if (permission.camera !== 'granted' && permission.camera !== 'limited') {
    throw new Error('إذن الكاميرا مرفوض. اسمح للتطبيق باستخدام الكاميرا من إعدادات الهاتف ثم أعد المحاولة.');
  }

  let stopped = false;
  let listener: { remove: () => Promise<void> } | null = null;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    document.body.classList.remove('barcode-scanner-native-active');
    if (listener) void listener.remove().catch(() => undefined);
    listener = null;
    void BarcodeScanner.stopScan().catch(() => undefined);
  };

  try {
    document.body.classList.add('barcode-scanner-native-active');
    listener = await BarcodeScanner.addListener('barcodesScanned', (event) => {
      const barcode = event.barcodes.find((item) => item.rawValue?.trim() || item.displayValue?.trim());
      const value = barcode?.rawValue?.trim() || barcode?.displayValue?.trim();
      if (!value || stopped) return;
      stop();
      options.onDetected(value);
    });
    await BarcodeScanner.startScan({ formats: NATIVE_FORMATS, lensFacing: 'BACK', resolution: 2 });
    if (!stopped) options.onReady?.();
  } catch (error) {
    stop();
    throw new Error(mapCameraErrorToArabic(error));
  }

  return {
    stop,
    isTorchSupported: () => true,
    toggleTorch: async (enabled: boolean) => {
      try {
        if (enabled) await BarcodeScanner.enableTorch();
        else await BarcodeScanner.disableTorch();
        return true;
      } catch { return false; }
    },
  };
}

async function applyOptimalTrackConstraints(videoElement: HTMLVideoElement): Promise<void> {
  try {
    const stream = videoElement.srcObject as MediaStream | null;
    const track = stream?.getVideoTracks()?.[0];
    if (!track || typeof track.applyConstraints !== 'function') return;
    const caps = (typeof track.getCapabilities === 'function' ? track.getCapabilities() : {}) as Record<string, unknown>;
    const advanced: Record<string, unknown> = {};
    if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) advanced.focusMode = 'continuous';
    if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes('continuous')) advanced.exposureMode = 'continuous';
    if (Array.isArray(caps.whiteBalanceMode) && caps.whiteBalanceMode.includes('continuous')) advanced.whiteBalanceMode = 'continuous';
    if (Object.keys(advanced).length) await track.applyConstraints({ advanced: [advanced as MediaTrackConstraintSet] });
  } catch { /* camera constraints are optional */ }
}

function enhanceVideoFrameToCanvas(video: HTMLVideoElement, canvas: HTMLCanvasElement): boolean {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return false;
  const sw = Math.max(160, Math.floor(vw * 0.84));
  const sh = Math.max(120, Math.floor(vh * 0.58));
  canvas.width = sw; canvas.height = sh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.filter = 'contrast(1.45) grayscale(1) brightness(1.06)';
  ctx.drawImage(video, Math.floor((vw - sw) / 2), Math.floor((vh - sh) / 2), sw, sh, 0, 0, sw, sh);
  ctx.filter = 'none';
  return true;
}

export async function startUnifiedBarcodeScanner(options: StartBarcodeScannerOptions): Promise<BarcodeScannerSession> {
  const { videoElement, onDetected, onCameraError, onReady, continuous = true, scanIntervalMs = 190 } = options;

  if (Capacitor.isNativePlatform()) {
    // The POS embeds a live preview, which competes with the native camera session.
    // On Android, scan only after an explicit tap in the scanner modal.
    if (continuous) {
      const message = 'اضغط زر «ماسح» لفتح ماسح الهاتف وقراءة الباركود.';
      onCameraError?.(message);
      throw new Error(message);
    }
    return startNativeBarcodeScanner(options);
  }

  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    const message = 'هذا المتصفح لا يدعم الوصول إلى الكاميرا. أدخل الباركود يدوياً أو استخدم ماسحاً خارجياً.';
    onCameraError?.(message);
    throw new Error(message);
  }

  let stopped = false;
  let controls: IScannerControls | null = null;
  let enhanceTimer: number | null = null;
  const canvas = document.createElement('canvas');
  const reader = createConfiguredReader(scanIntervalMs);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (enhanceTimer !== null) window.clearInterval(enhanceTimer);
    enhanceTimer = null;
    try { controls?.stop(); } catch { /* ignore */ }
    controls = null;
    const stream = videoElement.srcObject as MediaStream | null;
    stream?.getTracks().forEach((track) => { try { track.stop(); } catch { /* ignore */ } });
    videoElement.srcObject = null;
  };
  const emit = (raw: string) => {
    const value = raw.trim();
    if (!value || stopped) return;
    if (!continuous) stop();
    onDetected(value);
  };

  try {
    controls = await reader.decodeFromConstraints({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    }, videoElement, (result, scanError) => {
      if (stopped) return;
      if (result) { emit(result.getText()); return; }
      if (scanError && !['NotFoundException', 'ChecksumException', 'FormatException'].includes(scanError.name) && /permission|camera|device|media|constraint/i.test(`${scanError.name} ${scanError.message}`)) {
        onCameraError?.(mapCameraErrorToArabic(scanError));
      }
    });
    if (stopped) { stop(); return { stop, toggleTorch: async () => false, isTorchSupported: () => false }; }
    await applyOptimalTrackConstraints(videoElement);
    onReady?.();
    enhanceTimer = window.setInterval(() => {
      if (stopped || videoElement.readyState < 2) return;
      try {
        if (enhanceVideoFrameToCanvas(videoElement, canvas)) {
          const result = reader.decodeFromCanvas(canvas);
          if (result) emit(result.getText());
        }
      } catch { /* expected for frames without a readable barcode */ }
    }, 480);
  } catch (error) {
    stop();
    const message = mapCameraErrorToArabic(error);
    onCameraError?.(message);
    throw new Error(message);
  }

  return {
    stop,
    isTorchSupported: () => Boolean(controls?.switchTorch),
    toggleTorch: async (enabled: boolean) => {
      if (!controls?.switchTorch) return false;
      try { await controls.switchTorch(enabled); return true; } catch { return false; }
    },
  };
}

export async function decodeBarcodeFromImageFile(file: File): Promise<string> {
  const reader = createConfiguredReader(150);
  const imageUrl = URL.createObjectURL(file);
  try {
    try {
      const result = await reader.decodeFromImageUrl(imageUrl);
      const value = result.getText().trim();
      if (value) return value;
    } catch { /* retry via enhanced canvas */ }

    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر تحميل الصورة'));
      el.src = imageUrl;
    });
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / Math.max(img.width || 1, img.height || 1));
    canvas.width = Math.max(100, Math.round(img.width * scale));
    canvas.height = Math.max(100, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('تعذر معالجة الصورة');
    ctx.filter = 'contrast(1.5) grayscale(1)';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const result = reader.decodeFromCanvas(canvas);
    const text = result.getText().trim();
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
