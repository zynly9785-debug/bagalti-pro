/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * AI Models Manager modal (إدارة نماذج الذكاء الاصطناعي).
 * Shows real sizes, licenses, pinned SHA-256 verification status, live download
 * progress bar, integrity check button, RAM/storage requirements, and verified
 * runtime JNI status for both libbaqalaty_whisper.so and libbaqalaty_llama.so.
 */

import React, { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  X,
  Cpu,
  HardDrive,
  Download,
  Pause,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  FlaskConical,
  ShieldCheck,
  FolderOpen,
} from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext.tsx';
import {
  PINNED_NATIVE_ENGINES,
  PUBLIC_AUDIO_DISPLAY_PATH,
  VOICE_MODEL_CATALOG,
  formatBytesAr,
  getNativeVoicePlugin,
  getVoiceDeviceCapabilities,
  loadVoiceModelStatuses,
  runOfflineExtractorSelfTest,
} from '../../../services/voiceAiEngine.ts';
import type {
  VoiceAiModelSpec,
  VoiceDeviceCapabilities,
  VoiceModelRuntimeStatus,
} from '../../../types/voiceLedger.ts';

interface VoiceModelsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const VoiceModelsModal: React.FC<VoiceModelsModalProps> = ({ isOpen, onClose }) => {
  const { theme, isDarkMode } = useTheme();
  const [caps, setCaps] = useState<VoiceDeviceCapabilities | null>(null);
  const [statuses, setStatuses] = useState<Record<string, VoiceModelRuntimeStatus>>({});
  const [busyModelId, setBusyModelId] = useState<string | null>(null);
  const [messageAr, setMessageAr] = useState<string | null>(null);
  const [errorAr, setErrorAr] = useState<string | null>(null);
  const [confirmDeleteSpec, setConfirmDeleteSpec] = useState<VoiceAiModelSpec | null>(null);
  const [selfTestResult, setSelfTestResult] = useState<ReturnType<typeof runOfflineExtractorSelfTest> | null>(null);

  const isNative = Capacitor.isNativePlatform();

  useEffect(() => {
    if (!isOpen) return;
    setErrorAr(null);
    setMessageAr(null);
    getVoiceDeviceCapabilities().then(setCaps);
    loadVoiceModelStatuses().then(setStatuses);

    let subHandle: { remove: () => Promise<void> } | null = null;
    if (isNative) {
      getNativeVoicePlugin()
        .addListener('modelDownloadProgress', (ev) => {
          setStatuses((prev) => {
            const cur = prev[ev.modelId];
            if (!cur) return prev;
            return {
              ...prev,
              [ev.modelId]: {
                ...cur,
                state:
                  ev.status === 'paused'
                    ? 'paused'
                    : ev.status === 'verifying'
                      ? 'verifying'
                      : 'downloading',
                progress_percent: typeof ev.progress === 'number' ? Math.round(ev.progress) : cur.progress_percent,
                downloaded_bytes: ev.downloadedBytes ?? cur.downloaded_bytes,
                total_bytes: ev.totalBytes || cur.total_bytes,
                updated_at: new Date().toISOString(),
              },
            };
          });
        })
        .then((h) => { subHandle = h; })
        .catch(() => { /* ignore */ });
    }
    return () => {
      if (subHandle) {
        subHandle.remove().catch(() => { /* ignore */ });
      }
    };
  }, [isOpen, isNative]);

  if (!isOpen) return null;

  const installedBytes = Object.values(statuses).reduce(
    (sum, s) => sum + (s.state === 'installed' ? s.downloaded_bytes : 0),
    0,
  );
  const lowRamWarning = caps?.total_ram_mb !== null && caps?.total_ram_mb !== undefined && caps.total_ram_mb < 6000;

  const handleDownload = async (spec: VoiceAiModelSpec) => {
    if (!spec.download_url || !spec.file_name) return;
    setErrorAr(null);
    setMessageAr(null);
    if (!isNative) {
      setErrorAr(
        'تنزيل ملفات النماذج الكبيرة (.bin / .gguf) مع التحقق التلقائي من بصمة SHA-256 يعمل على جهاز Android داخل التطبيق المثبت (APK) فقط.',
      );
      return;
    }
    setBusyModelId(spec.id);
    setStatuses((prev) => ({
      ...prev,
      [spec.id]: {
        ...(prev[spec.id] || {
          model_id: spec.id,
          progress_percent: 0,
          downloaded_bytes: 0,
          total_bytes: spec.size_bytes,
          error_ar: null,
          verified_sha256: false,
          updated_at: new Date().toISOString(),
        }),
        state: 'downloading',
        error_ar: null,
      },
    }));
    try {
      const res = await getNativeVoicePlugin().downloadModel({
        modelId: spec.id,
        url: spec.download_url,
        fileName: spec.file_name,
        expectedSha256: spec.sha256 ?? undefined,
        expectedSizeBytes: spec.size_bytes,
      });
      const refreshed = await loadVoiceModelStatuses();
      setStatuses(refreshed);
      if (res.status === 'paused') {
        setMessageAr('تم إيقاف التحميل مؤقتاً مع إمكانية الاستكمال.');
      } else {
        setMessageAr(`تم تنزيل "${spec.name_ar}" والتحقق من سلامة SHA-256 بنجاح.`);
      }
    } catch (err) {
      setErrorAr(err instanceof Error ? err.message : 'تعذر تحميل النموذج.');
      const refreshed = await loadVoiceModelStatuses();
      setStatuses(refreshed);
    } finally {
      setBusyModelId(null);
    }
  };

  const handleVerify = async (spec: VoiceAiModelSpec) => {
    if (!isNative || !spec.file_name) return;
    setErrorAr(null);
    setMessageAr(null);
    try {
      const res = await getNativeVoicePlugin().verifyModelIntegrity({
        fileName: spec.file_name,
        expectedSha256: spec.sha256 ?? undefined,
      });
      if (res.valid) {
        setMessageAr(`الملف "${spec.file_name}" سليم وبصمة SHA-256 مطابقة.`);
        setStatuses((prev) => ({
          ...prev,
          [spec.id]: { ...prev[spec.id], verified_sha256: true },
        }));
      } else {
        setErrorAr(`تحقق السلامة فشل للنموذج "${spec.name_ar}" (${res.reason || 'SHA-256 غير مطابق'}). يُنصح بحذفه وإعادة تنزيله.`);
      }
    } catch (err) {
      setErrorAr(err instanceof Error ? err.message : 'تعذر فحص سلامة النموذج.');
    }
  };

  const handlePause = async (spec: VoiceAiModelSpec) => {
    if (!isNative) return;
    try {
      await getNativeVoicePlugin().pauseModelDownload({ modelId: spec.id });
    } catch { /* ignore */ }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteSpec?.file_name) {
      setConfirmDeleteSpec(null);
      return;
    }
    setErrorAr(null);
    try {
      const res = await getNativeVoicePlugin().deleteModel({ fileName: confirmDeleteSpec.file_name });
      const refreshed = await loadVoiceModelStatuses();
      setStatuses(refreshed);
      setMessageAr(`تم حذف النموذج وتحرير ${formatBytesAr(res.freedBytes)} من المساحة.`);
    } catch (err) {
      setErrorAr(err instanceof Error ? err.message : 'تعذر حذف النموذج.');
    } finally {
      setConfirmDeleteSpec(null);
    }
  };

  const handleRunSelfTest = () => {
    const res = runOfflineExtractorSelfTest();
    setSelfTestResult(res);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="إدارة نماذج الذكاء الاصطناعي"
      dir="rtl"
    >
      <div className={`w-full max-w-md max-h-[90vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden ${theme.cardBg}`}>
        {/* Header */}
        <div className="flex items-center justify-between bg-[#0B3D2E] px-4 py-3 text-white shrink-0">
          <div className="flex items-center gap-2">
            <Cpu className="h-5 w-5 text-[#C9A961]" />
            <h2 className="text-sm font-bold">إدارة نماذج الذكاء الاصطناعي</h2>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-white/80 hover:bg-white/15" aria-label="إغلاق">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          {/* Device capabilities summary */}
          <div className={`rounded-xl border p-3 text-xs space-y-1.5 ${isDarkMode ? 'bg-slate-900/50 border-slate-700' : 'bg-emerald-50/60 border-emerald-200'}`}>
            <div className="flex items-center gap-2 font-bold text-[#0B3D2E] dark:text-[#C9A961]">
              <HardDrive className="h-4 w-4" />
              <span>حالة الجهاز والمكتبات الأصلية</span>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div>
                <span className={theme.textMuted}>المساحة المتاحة: </span>
                <strong className="font-mono">
                  {caps?.free_storage_mb !== null && caps?.free_storage_mb !== undefined
                    ? formatBytesAr(caps.free_storage_mb * 1024 * 1024)
                    : 'غير محددة'}
                </strong>
              </div>
              <div>
                <span className={theme.textMuted}>الرام الكلية: </span>
                <strong className="font-mono">
                  {caps?.total_ram_mb ? `${(caps.total_ram_mb / 1024).toFixed(1)} GB` : 'غير محددة'}
                </strong>
              </div>
              <div>
                <span className={theme.textMuted}>Whisper JNI: </span>
                <strong className={caps?.native_whisper_runtime_linked ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}>
                  {caps?.native_whisper_runtime_linked
                    ? `متصل (${caps.native_whisper_version || PINNED_NATIVE_ENGINES.whisper.tag})`
                    : 'غير محمّل هنا'}
                </strong>
              </div>
              <div>
                <span className={theme.textMuted}>llama.cpp JNI: </span>
                <strong className={caps?.native_llama_runtime_linked ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}>
                  {caps?.native_llama_runtime_linked
                    ? `متصل (${caps.native_llama_version || PINNED_NATIVE_ENGINES.llama.tag})`
                    : 'غير محمّل هنا'}
                </strong>
              </div>
              <div>
                <span className={theme.textMuted}>المستخدم للنماذج: </span>
                <strong className="font-mono">{formatBytesAr(installedBytes)}</strong>
              </div>
            </div>
            <p className={`text-[10px] flex items-center gap-1 pt-0.5 ${theme.textMuted}`}>
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#C9A961]" />
              <span>مجلد التسجيلات العام: {caps?.public_audio_path || PUBLIC_AUDIO_DISPLAY_PATH}</span>
            </p>
            {lowRamWarning && (
              <p className="text-[11px] font-bold text-amber-700 dark:text-amber-300 flex items-center gap-1 pt-1">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                الذاكرة أقل من 6GB — يُنصح بـ Whisper Tiny/Base وQwen3 0.6B وتجنب النماذج الكبيرة.
              </p>
            )}
          </div>

          {/* Honest runtime note */}
          <div className="rounded-xl border border-[#C9A961]/60 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-[11px] text-amber-950 dark:text-amber-100 leading-relaxed">
            <p className="font-bold mb-0.5 flex items-center gap-1">
              <ShieldCheck className="h-3.5 w-3.5 text-[#C9A961]" />
              شفافية التشغيل المحلي والمجاني
            </p>
            لا اشتراكات ولا مفاتيح API ولا إرسال للصوت خارج الهاتف. النماذج تُنزّل من HuggingFace مع تحقق SHA-256 وتُحفظ خارج APK، ويعمل Whisper وllama.cpp بالتتابع لتفادي الضغط على الرام.
          </div>

          {/* Live self test */}
          <div className={`rounded-xl border p-3 space-y-2 ${isDarkMode ? 'bg-slate-900/40 border-slate-700' : 'bg-white border-gray-200'}`}>
            <button
              type="button"
              onClick={handleRunSelfTest}
              className="w-full min-h-[42px] rounded-xl bg-[#0B3D2E] hover:bg-[#0e4d3a] text-white text-xs font-bold flex items-center justify-center gap-2"
            >
              <FlaskConical className="h-4 w-4 text-[#C9A961]" />
              <span>اختبار محرك الفهم المحلي (بدون لمس بيانات المتجر)</span>
            </button>
            {selfTestResult && (
              <div className={`rounded-lg p-2.5 text-[11px] font-bold ${selfTestResult.ok ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200' : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-200'}`}>
                {selfTestResult.summaryAr}
              </div>
            )}
          </div>

          {errorAr && (
            <div role="alert" className="rounded-xl border border-red-400/50 bg-red-50 dark:bg-red-950/40 p-2.5 text-[11px] text-red-800 dark:text-red-200">
              {errorAr}
            </div>
          )}
          {messageAr && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/40 p-2.5 text-[11px] font-bold text-emerald-800 dark:text-emerald-200">
              {messageAr}
            </div>
          )}

          {/* Models list */}
          <div className="space-y-2.5">
            {VOICE_MODEL_CATALOG.map((spec) => {
              const st = statuses[spec.id];
              const isInstalled = spec.builtin || st?.state === 'installed';
              const isDownloading = busyModelId === spec.id || st?.state === 'downloading' || st?.state === 'verifying';
              const isPaused = st?.state === 'paused';

              return (
                <div key={spec.id} className={`rounded-xl border p-3 space-y-2 ${theme.secondaryBox}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-xs font-bold leading-snug">{spec.name_ar}</h3>
                      <p className={`text-[10px] mt-0.5 leading-relaxed ${theme.textMuted}`}>{spec.description_ar}</p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${isInstalled ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200' : 'bg-gray-200 text-gray-700 dark:bg-slate-700 dark:text-slate-200'}`}>
                      {isInstalled ? 'جاهز' : st?.state === 'verifying' ? 'جارٍ التحقق...' : isDownloading ? `${st?.progress_percent || 0}%` : isPaused ? 'متوقف مؤقتاً' : 'غير منزّل'}
                    </span>
                  </div>

                  <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] ${theme.textMuted}`}>
                    <span>الحجم: <strong>{spec.builtin ? 'مدمج (0 م.ب)' : formatBytesAr(spec.size_bytes)}</strong></span>
                    <span>الرام: <strong>{spec.recommended_ram_gb}GB</strong></span>
                    <span>الترخيص: <strong className="font-mono">{spec.license || 'MIT'}</strong></span>
                    <span>الإصدار: <strong className="font-mono">{spec.version}</strong></span>
                  </div>

                  {spec.sha256 && (
                    <p className={`text-[9px] font-mono break-all opacity-75 ${theme.textMuted}`}>
                      SHA-256: {spec.sha256.slice(0, 16)}…{spec.sha256.slice(-8)}
                      {st?.verified_sha256 ? ' ✓' : ''}
                    </p>
                  )}

                  {isDownloading && (
                    <div className="w-full h-1.5 rounded-full bg-gray-200 dark:bg-slate-700 overflow-hidden">
                      <div
                        className="h-full bg-[#C9A961] transition-all"
                        style={{ width: `${Math.min(100, Math.max(2, st?.progress_percent || 0))}%` }}
                      />
                    </div>
                  )}

                  {!spec.builtin && (
                    <div className="flex items-center gap-2 pt-1">
                      {!isInstalled && !isDownloading && (
                        <button
                          type="button"
                          onClick={() => handleDownload(spec)}
                          className="flex-1 min-h-[38px] rounded-lg bg-[#0B3D2E] text-white text-[11px] font-bold flex items-center justify-center gap-1.5"
                        >
                          <Download className="h-3.5 w-3.5 text-[#C9A961]" />
                          <span>{isPaused ? 'استكمال التحميل' : 'تنزيل اختياري'}</span>
                        </button>
                      )}
                      {isDownloading && (
                        <button
                          type="button"
                          onClick={() => handlePause(spec)}
                          className="flex-1 min-h-[38px] rounded-lg border border-amber-500 text-amber-800 dark:text-amber-200 text-[11px] font-bold flex items-center justify-center gap-1.5"
                        >
                          <Pause className="h-3.5 w-3.5" />
                          <span>إيقاف مؤقت</span>
                        </button>
                      )}
                      {isInstalled && isNative && (
                        <button
                          type="button"
                          onClick={() => handleVerify(spec)}
                          className="flex-1 min-h-[38px] rounded-lg border border-emerald-500/60 text-emerald-800 dark:text-emerald-200 text-[11px] font-bold flex items-center justify-center gap-1.5"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>فحص SHA-256</span>
                        </button>
                      )}
                      {(isInstalled || isPaused) && isNative && (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSpec(spec)}
                          className="min-h-[38px] rounded-lg border border-red-400/60 px-3 text-[11px] font-bold text-red-600 dark:text-red-400 flex items-center gap-1"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>حذف</span>
                        </button>
                      )}
                    </div>
                  )}

                  {spec.builtin && (
                    <div className="flex items-center gap-1.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>مفعّل افتراضياً ويعمل دون إنترنت الآن</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {confirmDeleteSpec && (
            <div className="rounded-xl border border-red-400 bg-red-50 dark:bg-red-950/40 p-3 text-xs space-y-2">
              <p className="font-bold text-red-800 dark:text-red-200">
                حذف نموذج «{confirmDeleteSpec.name_ar}»؟ لن تتأثر تسجيلاتك أو بيانات المتجر.
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={handleConfirmDelete} className="rounded-lg bg-red-600 py-2 font-bold text-white">
                  نعم، حذف
                </button>
                <button type="button" onClick={() => setConfirmDeleteSpec(null)} className="rounded-lg border py-2 font-bold">
                  تراجع
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
