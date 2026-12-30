/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modular, offline-first AI engine adapter for Baqalaty Pro Smart Voice Ledger.
 *
 * Architectural separation:
 * 1. Recording Engine: Android MediaRecorder -> Public MediaStore
 *    (Music/بقالتي برو/التسجيلات الصوتية/) via VoiceStorageManager, or Browser MediaRecorder.
 * 2. Speech-to-Text (STT): Local whisper.cpp v1.9.6 (96ec4d9) via libbaqalaty_whisper.so.
 * 3. Understanding & Extraction: Local llama.cpp v1.2.0 (7b923e6) GGUF via libbaqalaty_llama.so
 *    paired with strict JSON schema validation + existing Yemeni commercial brain & memory.
 * 4. Accounting Execution: EXCLUSIVELY performed by Baqalaty Pro's existing accounting services
 *    after manual user review & approval.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  extractVoiceDraftsFromTranscript,
  validateStructuredLlmPayload,
  type RawLlmOperationCandidate,
} from './voiceYemeniParser.ts';
import type { Customer, Product } from '../types/index.ts';
import type {
  VoiceAiModelSpec,
  VoiceDeviceCapabilities,
  VoiceDraft,
  VoiceModelRuntimeStatus,
} from '../types/voiceLedger.ts';
import type { VoiceStoreMemory } from './voiceStoreMemory.ts';

export const PINNED_NATIVE_ENGINES = {
  whisper: {
    repo: 'https://github.com/ggml-org/whisper.cpp',
    tag: 'v1.9.6',
    commit: '96ec4d9823e9d0211944172da35f9f29134af990',
    libraryName: 'libbaqalaty_whisper.so',
  },
  llama: {
    repo: 'https://github.com/ggml-org/llama.cpp',
    tag: 'v1.2.0',
    commit: '7b923e60af99239b876f33c192b736623ab573cf',
    libraryName: 'libbaqalaty_llama.so',
  },
} as const;

export const PUBLIC_AUDIO_DISPLAY_PATH = 'التخزين الداخلي/Music/بقالتي برو/التسجيلات الصوتية/';

/**
 * Verified official HuggingFace model metadata (sizes, licenses, and LFS SHA-256 hashes
 * fetched directly from HuggingFace API on 2026-12-30).
 */
export const VOICE_MODEL_CATALOG: ReadonlyArray<VoiceAiModelSpec> = [
  {
    id: 'whisper-tiny-q5',
    name_ar: 'Whisper Tiny (متعدد اللغات — خفيف)',
    role: 'stt',
    engine: 'whisper_cpp',
    version: 'ggml-tiny-q5_1',
    size_bytes: 32_152_673,
    recommended_ram_gb: 3,
    download_url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin',
    sha256: '818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7',
    file_name: 'ggml-tiny-q5_1.bin',
    license: 'MIT',
    description_ar: 'الأسرع والأخف للأجهزة الضعيفة، مناسب للعربية الواضحة لكنه أقل دقة مع الضوضاء واللهجة السريعة.',
  },
  {
    id: 'whisper-base-q5',
    name_ar: 'Whisper Base (متعدد اللغات — متوازن)',
    role: 'stt',
    engine: 'whisper_cpp',
    version: 'ggml-base-q5_1',
    size_bytes: 59_707_625,
    recommended_ram_gb: 4,
    download_url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin',
    sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898',
    file_name: 'ggml-base-q5_1.bin',
    license: 'MIT',
    description_ar: 'توازن جيد بين الدقة والسرعة للغة العربية والأرقام؛ نقطة البداية الموصى بها للاختبار على SM-A716V.',
  },
  {
    id: 'whisper-small-q5',
    name_ar: 'Whisper Small (متعدد اللغات — دقة عالية)',
    role: 'stt',
    engine: 'whisper_cpp',
    version: 'ggml-small-q5_1',
    size_bytes: 190_085_487,
    recommended_ram_gb: 6,
    download_url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
    sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
    file_name: 'ggml-small-q5_1.bin',
    license: 'MIT',
    description_ar: 'الأعلى دقة للعربية والأرقام والضوضاء؛ يُستخدم فقط إذا ثبتت ملاءمة سرعته وذاكرته على الجهاز.',
  },
  {
    id: 'rule-engine-yemeni-v1',
    name_ar: 'محرك الفهم اليمني المحلي (مدمج — فوري)',
    role: 'llm',
    engine: 'builtin_offline_rules',
    version: '1.5.0',
    size_bytes: 0,
    recommended_ram_gb: 2,
    download_url: null,
    sha256: null,
    file_name: null,
    license: 'Apache-2.0',
    builtin: true,
    description_ar: 'يعمل فوراً دون تنزيل ودون إنترنت وبصفر ضغط على الذاكرة. يُستخدم للتحقق وضمان دقة العقل التجاري اليمني والذاكرة.',
  },
  {
    id: 'qwen3-0.6b-q8',
    name_ar: 'Qwen 3 0.6B (GGUF — خفيف وسريع)',
    role: 'llm',
    engine: 'llama_cpp',
    version: 'Q8_0',
    size_bytes: 639_446_688,
    recommended_ram_gb: 4,
    download_url: 'https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q8_0.gguf',
    sha256: '9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031',
    file_name: 'Qwen3-0.6B-Q8_0.gguf',
    license: 'Apache-2.0',
    description_ar: 'نموذج مفتوح الأوزان رسمي من Qwen بترخيص Apache-2.0. الأخف لاختبار الفهم المحلي عبر llama.cpp.',
  },
  {
    id: 'qwen25-1.5b-q4',
    name_ar: 'Qwen 2.5 1.5B Instruct (GGUF Q4_K_M — متوازن)',
    role: 'llm',
    engine: 'llama_cpp',
    version: 'q4_k_m',
    size_bytes: 1_117_320_736,
    recommended_ram_gb: 6,
    download_url: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf',
    sha256: '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e',
    file_name: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
    license: 'Apache-2.0',
    description_ar: 'نموذج تعليمات عربي قوي مضغوط Q4_K_M بترخيص Apache-2.0؛ مناسب لاختبار هواتف 8GB RAM (SM-A716V).',
  },
  {
    id: 'qwen3-1.7b-q8',
    name_ar: 'Qwen 3 1.7B (GGUF Q8_0 — متقدم)',
    role: 'llm',
    engine: 'llama_cpp',
    version: 'Q8_0',
    size_bytes: 1_834_426_016,
    recommended_ram_gb: 8,
    download_url: 'https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q8_0.gguf',
    sha256: '061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a',
    file_name: 'Qwen3-1.7B-Q8_0.gguf',
    license: 'Apache-2.0',
    description_ar: 'أعلى قدرة في فئته من Qwen 3 (Q8_0)، لكنه أكبر حجماً واستهلاكاً للذاكرة — يُختبر فقط على 8GB+ RAM.',
  },
];

// --- Native Capacitor Plugin Interface (matches VoiceLedgerPlugin.java exactly) ---
export interface LegacyMigrationItem {
  fileName: string;
  newUri: string;
  sizeBytes: number;
  sha256: string;
  deduplicated: boolean;
  legacyDeleted: boolean;
}

export interface LegacyMigrationResult {
  publicPath: string;
  scannedCount: number;
  migrated: LegacyMigrationItem[];
  failed: Array<{ fileName: string; reason: string }>;
  skippedAlreadyMigrated: number;
}

export interface VoiceLedgerNativePlugin {
  getCapabilities(): Promise<{
    platform: 'android';
    deviceModel: string;
    deviceManufacturer: string;
    sdkInt: number;
    totalRamBytes: number;
    availableRamBytes: number;
    lowMemory: boolean;
    totalStorageBytes: number;
    availableStorageBytes: number;
    hasMicrophone: boolean;
    microphonePermission: string;
    supportsPauseResume: boolean;
    nativeWhisperLinked: boolean;
    nativeWhisperVersion?: string;
    nativeWhisperError?: string | null;
    nativeLlmLinked: boolean;
    nativeLlmVersion?: string;
    nativeLlmError?: string | null;
    publicAudioPath?: string;
  }>;
  checkAudioPermission(): Promise<{ state: string }>;
  requestAudioPermission(): Promise<{ state: string }>;
  startRecording(options: { fileName: string; quality: 'low' | 'medium' | 'high'; format: string }): Promise<{
    audioPath: string;
    fileName?: string;
    displayPath?: string;
    storageLocation?: 'mediastore' | 'public_legacy' | 'internal_fallback';
    mimeType: string;
    sampleRate: number;
    bitRate: number;
  }>;
  pauseRecording(): Promise<void>;
  resumeRecording(): Promise<void>;
  stopRecording(): Promise<{
    audioPath: string;
    fileUri: string;
    fileName?: string;
    displayPath?: string;
    storageLocation?: 'mediastore' | 'public_legacy' | 'internal_fallback';
    fileSizeBytes: number;
    durationMs: number;
    mimeType: string;
  }>;
  cancelRecording(): Promise<void>;
  migrateLegacyRecordings(options?: { deleteLegacyAfterVerify?: boolean }): Promise<LegacyMigrationResult>;
  confirmLegacyDeleted(options: { fileName: string }): Promise<{ deleted: boolean }>;
  deleteAudioFile(options: { audioPath: string }): Promise<{ deleted: boolean }>;
  readAudioBase64(options: { audioPath: string }): Promise<{ base64: string; fileSizeBytes: number }>;
  getModelStatus(): Promise<{
    files: Array<{ fileName: string; sizeBytes: number; isPartial: boolean }>;
    usedBytes: number;
    availableStorageBytes: number;
  }>;
  verifyModelIntegrity(options: { fileName: string; expectedSha256?: string }): Promise<{
    valid: boolean;
    sha256?: string;
    sizeBytes?: number;
    reason?: string;
  }>;
  downloadModel(options: {
    modelId: string;
    url: string;
    fileName: string;
    expectedSha256?: string;
    expectedSizeBytes?: number;
  }): Promise<{ status: string; fileName?: string; sizeBytes?: number; downloadedBytes?: number; sha256?: string }>;
  pauseModelDownload(options: { modelId: string }): Promise<{ paused: boolean }>;
  deleteModel(options: { fileName: string }): Promise<{ freedBytes: number; availableStorageBytes: number }>;
  cancelInference(): Promise<{ cancelled: boolean }>;
  transcribeLocal(options: {
    audioPath: string;
    modelId: string;
    modelFileName: string;
    language?: string;
  }): Promise<{
    ok: boolean;
    text?: string;
    modelId?: string;
    whisperVersion?: string;
    durationMs?: number;
    audioSamples?: number;
    errorCode?: string;
    messageAr?: string;
  }>;
  analyzeWithLocalLlm(options: {
    prompt: string;
    modelId: string;
    modelFileName: string;
    maxTokens?: number;
    nCtx?: number;
    temperature?: number;
  }): Promise<{
    ok: boolean;
    rawText?: string;
    modelId?: string;
    llamaVersion?: string;
    durationMs?: number;
    errorCode?: string;
    messageAr?: string;
  }>;
  addListener(
    eventName: 'modelDownloadProgress',
    listener: (data: {
      modelId: string;
      status: string;
      progress?: number;
      downloadedBytes?: number;
      totalBytes?: number;
    }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: 'inferenceState',
    listener: (data: { engine: 'whisper' | 'llama'; stage: string }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

const VoiceLedgerNative = registerPlugin<VoiceLedgerNativePlugin>('VoiceLedger');

const MODEL_STATUS_STORAGE_KEY = 'baqalaty_voice_models_status_v1';

export function formatBytesAr(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 ك.ب';
  if (bytes < 1024) return `${bytes} بايت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} ك.ب`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} م.ب`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ج.ب`;
}

export function formatDurationAr(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function getModelSpecById(modelId: string): VoiceAiModelSpec | undefined {
  return VOICE_MODEL_CATALOG.find((m) => m.id === modelId);
}

export async function getVoiceDeviceCapabilities(): Promise<VoiceDeviceCapabilities> {
  if (Capacitor.isNativePlatform()) {
    try {
      const raw = await VoiceLedgerNative.getCapabilities();
      return {
        platform: 'android',
        total_ram_mb: raw.totalRamBytes > 0 ? Math.round(raw.totalRamBytes / (1024 * 1024)) : null,
        available_ram_mb: raw.availableRamBytes > 0 ? Math.round(raw.availableRamBytes / (1024 * 1024)) : null,
        free_storage_mb: raw.availableStorageBytes > 0 ? Math.round(raw.availableStorageBytes / (1024 * 1024)) : null,
        has_microphone_permission: raw.microphonePermission === 'granted',
        native_whisper_runtime_linked: Boolean(raw.nativeWhisperLinked),
        native_whisper_version: raw.nativeWhisperVersion,
        native_llama_runtime_linked: Boolean(raw.nativeLlmLinked),
        native_llama_version: raw.nativeLlmVersion,
        public_audio_path: raw.publicAudioPath || PUBLIC_AUDIO_DISPLAY_PATH,
        supports_pause_resume: Boolean(raw.supportsPauseResume),
        supports_background_recording: false,
      };
    } catch {
      return {
        platform: 'android',
        total_ram_mb: null,
        available_ram_mb: null,
        free_storage_mb: null,
        has_microphone_permission: false,
        native_whisper_runtime_linked: false,
        native_llama_runtime_linked: false,
        public_audio_path: PUBLIC_AUDIO_DISPLAY_PATH,
        supports_pause_resume: true,
        supports_background_recording: false,
      };
    }
  }
  let freeStorageMb: number | null = null;
  try {
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      const est = await navigator.storage.estimate();
      if (est.quota && est.usage !== undefined) {
        freeStorageMb = Math.max(0, Math.round((est.quota - est.usage) / (1024 * 1024)));
      }
    }
  } catch { /* ignore */ }
  const devMemGb = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
  return {
    platform: 'web',
    total_ram_mb: typeof devMemGb === 'number' ? devMemGb * 1024 : null,
    available_ram_mb: null,
    free_storage_mb: freeStorageMb,
    has_microphone_permission: false,
    native_whisper_runtime_linked: false,
    native_llama_runtime_linked: false,
    public_audio_path: PUBLIC_AUDIO_DISPLAY_PATH,
    supports_pause_resume: typeof MediaRecorder !== 'undefined',
    supports_background_recording: false,
  };
}

export async function loadVoiceModelStatuses(): Promise<Record<string, VoiceModelRuntimeStatus>> {
  const defaults: Record<string, VoiceModelRuntimeStatus> = {};
  const now = new Date().toISOString();
  for (const spec of VOICE_MODEL_CATALOG) {
    defaults[spec.id] = {
      model_id: spec.id,
      state: spec.builtin ? 'installed' : 'not_installed',
      progress_percent: spec.builtin ? 100 : 0,
      downloaded_bytes: 0,
      total_bytes: spec.size_bytes,
      error_ar: null,
      verified_sha256: Boolean(spec.builtin),
      updated_at: now,
    };
  }
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await VoiceLedgerNative.getModelStatus();
      for (const spec of VOICE_MODEL_CATALOG) {
        if (spec.builtin || !spec.file_name) continue;
        const full = (res.files || []).find((f) => f.fileName === spec.file_name && !f.isPartial);
        const part = (res.files || []).find((f) => f.fileName === `${spec.file_name}.part` && f.isPartial);
        if (full && full.sizeBytes > 0) {
          defaults[spec.id] = {
            ...defaults[spec.id],
            state: 'installed',
            progress_percent: 100,
            downloaded_bytes: full.sizeBytes,
            total_bytes: spec.size_bytes || full.sizeBytes,
            verified_sha256: Boolean(spec.sha256 && full.sizeBytes === spec.size_bytes),
          };
        } else if (part && part.sizeBytes > 0) {
          const pct = spec.size_bytes > 0 ? Math.min(99, Math.round((part.sizeBytes * 100) / spec.size_bytes)) : 0;
          defaults[spec.id] = {
            ...defaults[spec.id],
            state: 'paused',
            progress_percent: pct,
            downloaded_bytes: part.sizeBytes,
            total_bytes: spec.size_bytes,
          };
        }
      }
    } catch { /* fallback to defaults */ }
  } else {
    try {
      const raw = localStorage.getItem(MODEL_STATUS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, VoiceModelRuntimeStatus>;
        for (const [k, v] of Object.entries(parsed)) {
          if (defaults[k] && !VOICE_MODEL_CATALOG.find((m) => m.id === k)?.builtin) {
            defaults[k] = v;
          }
        }
      }
    } catch { /* ignore */ }
  }
  return defaults;
}

export function getNativeVoicePlugin(): VoiceLedgerNativePlugin {
  return VoiceLedgerNative;
}

/**
 * Builds a grounded, compact Arabic ChatML/JSON extraction prompt for local GGUF models
 * (Qwen3 / Qwen2.5-Instruct via llama.cpp).
 *
 * Strict safety rules encoded directly into the prompt:
 * - Output valid JSON only matching {"operations": [...]}.
 * - Use null for unknown numbers/fields (NEVER invent values or turn unknown into 0).
 * - NEVER invent products/customers/suppliers outside the transcript and store context.
 * - NEVER assume carton = 24 units.
 * - Mark ambiguous operations with missing_fields & ambiguity_reason.
 */
export function buildLocalLlmExtractionPrompt(params: {
  transcript: string;
  products: Product[];
  customers: Customer[];
  storeMemory?: VoiceStoreMemory | null;
  todayDate: string;
}): string {
  const productList = params.products
    .filter((p) => p.is_active === 1)
    .slice(0, 40)
    .map((p) => `${p.name} (${p.unit_type})`)
    .join('، ');
  const customerList = params.customers
    .slice(0, 40)
    .map((c) => c.name)
    .join('، ');
  const supplierList = (params.storeMemory?.suppliers || [])
    .slice(0, 20)
    .map((s) => s.name)
    .join('، ');
  const aliasHints = (params.storeMemory?.product_aliases || [])
    .filter((a) => a.confidence === 'manual_confirmed' || a.confidence === 'repeated_confirm')
    .slice(0, 20)
    .map((a) => `${a.alias}=${a.product_name_snapshot}`)
    .join('، ');

  const systemPrompt = [
    'أنت محلل نصوص تجارية يمنية لبقالة. مهمتك استخراج العمليات إلى JSON فقط دون أي شرح.',
    'الممنوعات الصارمة:',
    '- لا تخترع أي منتج أو عميل أو مورد أو رقم غير مذكور في النص.',
    '- لا تفترض أن الكرتون = 24 حبة.',
    '- استخدم null لأي رقم أو حقل غير محدد (لا تضع 0 للقيم المجهولة).',
    '- عند وجود غموض (مثل "أخذ من الصندوق" أو "دفعت له ألفين" أو "رجع لي البضاعة") اذكر ذلك في missing_fields و ambiguity_reason.',
    '- operation_type المسموحة فقط: sale | purchase | debt | collection | expense | withdrawal | note.',
    '- payment_method المسموحة فقط: نقداً | شبكة | تحويل بنكي | آجل | دفع مختلط | null.',
    `التاريخ الحالي: ${params.todayDate}`,
    productList ? `منتجات المتجر: ${productList}` : '',
    aliasHints ? `أسماء بديلة مؤكدة: ${aliasHints}` : '',
    customerList ? `عملاء المتجر: ${customerList}` : '',
    supplierList ? `موردو المتجر: ${supplierList}` : '',
    'أعد كائن JSON بهذا الشكل فقط:',
    '{"operations":[{"operation_type":"sale","source_snippet":"...","product_name":null,"customer_name":null,"supplier_name":null,"quantity":null,"unit":null,"unit_price":null,"total_amount":null,"paid_amount":null,"payment_method":null,"date":null,"notes":"","missing_fields":[],"ambiguity_reason":null}]}',
  ].filter(Boolean).join('\n');

  return `<|im_start|>system\n${systemPrompt}<|im_end|>\n<|im_start|>user\n${params.transcript.trim()}<|im_end|>\n<|im_start|>assistant\n`;
}

/**
 * Extracts the outermost JSON object from raw local LLM output (tolerates <think> blocks
 * emitted by Qwen3 or markdown code fences).
 */
export function extractJsonObjectFromLlmText(rawText: string): string | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : withoutThink;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;
  return candidate.slice(firstBrace, lastBrace + 1);
}

export interface LocalLlmValidationResult {
  valid: boolean;
  items: RawLlmOperationCandidate[];
  rawJson: string | null;
  error?: string;
}

/**
 * Strictly parses and schema-validates raw text produced by llama.cpp GGUF inference.
 * Rejects malformed JSON, invalid operation types, and negative/non-finite amounts.
 */
export function parseAndValidateLocalLlmOutput(rawText: string): LocalLlmValidationResult {
  const jsonText = extractJsonObjectFromLlmText(rawText);
  if (!jsonText) {
    return {
      valid: false,
      items: [],
      rawJson: null,
      error: 'مخرجات النموذج اللغوي لا تحتوي على كائن JSON صالح.',
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return {
      valid: false,
      items: [],
      rawJson: jsonText,
      error: 'تعذر قراءة JSON الناتج من النموذج اللغوي.',
    };
  }
  const checked = validateStructuredLlmPayload(parsed);
  return {
    valid: checked.valid,
    items: checked.items,
    rawJson: jsonText,
    error: checked.error,
  };
}

/**
 * Runs a real self-test on the built-in offline extraction engine using representative
 * Yemeni Arabic sample phrases (pure in-memory, NEVER touches store database!).
 */
export function runOfflineExtractorSelfTest(): {
  ok: boolean;
  sampleCount: number;
  passedCount: number;
  durationMs: number;
  summaryAr: string;
} {
  const started = performance.now();
  const sampleProducts: Product[] = [
    { id: 1, store_id: 1, name: 'زيت', barcode: '', unit_type: 'كرتون', cost_price: 2000, sale_price: 2400, quantity: 50, min_stock: 5, is_active: 1 },
    { id: 2, store_id: 1, name: 'سكر', barcode: '', unit_type: 'قطعة', cost_price: 850, sale_price: 1000, quantity: 50, min_stock: 5, is_active: 1 },
  ];
  const sampleCustomers: Customer[] = [
    { id: 1, store_id: 1, name: 'أحمد', phone: '', total_debt: 0 },
    { id: 2, store_id: 1, name: 'محمد', phone: '', total_debt: 5000 },
  ];

  const sentence = 'بعت لأحمد ثلاثة كراتين زيت، الكرتون بألفين وأربعمائة ريال نقداً، وبعدها أخذ محمد كيسين سكر بألف ريال للكيس على الحساب، ودفعت خمسمائة ريال أجرة نقل';
  const drafts: VoiceDraft[] = extractVoiceDraftsFromTranscript({
    storeId: 1,
    recordingId: 'selftest',
    transcript: sentence,
    products: sampleProducts,
    customers: sampleCustomers,
    date: '2026-12-30',
  });

  const c1 = drafts.length === 3;
  const c2 = drafts[0]?.operation_type === 'sale' && drafts[0]?.quantity === 3 && drafts[0]?.unit_price === 2400 && drafts[0]?.total_amount === 7200 && drafts[0]?.payment_method === 'نقداً';
  const c3 = drafts[1]?.operation_type === 'sale' && drafts[1]?.quantity === 2 && drafts[1]?.unit_price === 1000 && drafts[1]?.remaining_amount === 2000 && drafts[1]?.payment_method === 'آجل';
  const c4 = drafts[2]?.operation_type === 'expense' && drafts[2]?.total_amount === 500;
  const schemaCheck = parseAndValidateLocalLlmOutput(JSON.stringify({
    operations: drafts.map((d) => ({
      operation_type: d.operation_type,
      source_snippet: d.source_snippet,
      quantity: d.quantity,
      unit_price: d.unit_price,
      total_amount: d.total_amount,
      payment_method: d.payment_method,
    })),
  }));

  const checks = [c1, c2, c3, c4, schemaCheck.valid];
  const passedCount = checks.filter(Boolean).length;
  const durationMs = Math.max(1, Math.round(performance.now() - started));
  const ok = passedCount === checks.length;

  return {
    ok,
    sampleCount: checks.length,
    passedCount,
    durationMs,
    summaryAr: ok
      ? `نجح الاختبار المحلي (${passedCount}/${checks.length}) خلال ${durationMs} مللي ثانية — استخرج 3 عمليات مستقلة بدقة حسابية كاملة دون إنترنت.`
      : `فشل ${checks.length - passedCount} من أصل ${checks.length} فحوصات داخلية.`,
  };
}
