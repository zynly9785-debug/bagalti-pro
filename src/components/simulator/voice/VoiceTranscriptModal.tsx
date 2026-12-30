/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Audio playback + local Whisper STT + local llama.cpp GGUF analysis + editable transcript.
 * Supports listening alongside the text, live native inference status with cancellation,
 * preserving the original transcript, and running grounded offline extraction through
 * Baqalaty Pro's existing Yemeni commercial brain & accounting validation.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  X,
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Sparkles,
  Save,
  AlertTriangle,
  Cpu,
  StopCircle,
} from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { db } from '../../../db/sqlite-simulation.ts';
import {
  getVoiceSettings,
  loadWebAudioBlob,
  runGroundedLocalLlmDraftExtraction,
  runOfflineExtractionForRecording,
  saveEditedTranscript,
  upsertVoiceRecording,
} from '../../../services/voiceLedgerStore.ts';
import {
  buildLocalLlmExtractionPrompt,
  formatDurationAr,
  getModelSpecById,
  getNativeVoicePlugin,
  parseAndValidateLocalLlmOutput,
} from '../../../services/voiceAiEngine.ts';
import { loadStoreVoiceMemory } from '../../../services/voiceStoreMemory.ts';
import type { VoiceRecording } from '../../../types/voiceLedger.ts';

interface VoiceTranscriptModalProps {
  storeId: number;
  recording: VoiceRecording | null;
  onClose: () => void;
  onUpdated: (messageAr: string) => void;
}

const STAGE_LABELS_AR: Record<string, string> = {
  loading_model: 'جارٍ تحميل النموذج في الذاكرة...',
  decoding_audio: 'جارٍ فك ترميز الصوت إلى PCM 16kHz...',
  transcribing: 'جارٍ تحويل التسجيل إلى نص عربي...',
  generating: 'جارٍ تحليل النص عبر نموذج GGUF المحلي...',
};

export const VoiceTranscriptModal: React.FC<VoiceTranscriptModalProps> = ({
  storeId,
  recording,
  onClose,
  onUpdated,
}) => {
  const { theme, isDarkMode } = useTheme();
  const [text, setText] = useState('');
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [noticeAr, setNoticeAr] = useState<string | null>(null);
  const [errorAr, setErrorAr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyStageAr, setBusyStageAr] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!recording) return;
    setText(recording.edited_transcript || recording.original_transcript || '');
    setNoticeAr(null);
    setErrorAr(null);
    setBusy(false);
    setBusyStageAr(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(recording.duration_ms / 1000);

    let revoked = false;
    let objectUrl: string | null = null;

    const loadAudio = async () => {
      if (Capacitor.isNativePlatform() && recording.file_path && !recording.file_path.startsWith('idb:')) {
        try {
          const res = await getNativeVoicePlugin().readAudioBase64({ audioPath: recording.file_path });
          if (!revoked && res.base64) {
            setAudioUrl(`data:${recording.mime_type || 'audio/mp4'};base64,${res.base64}`);
          }
        } catch {
          if (!revoked) setAudioUrl(null);
        }
      } else if (recording.has_web_audio || recording.file_path.startsWith('idb:')) {
        const blob = await loadWebAudioBlob(recording.id);
        if (!revoked && blob) {
          objectUrl = URL.createObjectURL(blob);
          setAudioUrl(objectUrl);
        }
      } else {
        setAudioUrl(null);
      }
    };
    loadAudio();

    let subHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      getNativeVoicePlugin()
        .addListener('inferenceState', (ev) => {
          if (!revoked) {
            setBusyStageAr(STAGE_LABELS_AR[ev.stage] || 'جارٍ المعالجة المحلية...');
          }
        })
        .then((h) => { subHandle = h; })
        .catch(() => { /* ignore */ });
    }

    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (subHandle) {
        subHandle.remove().catch(() => { /* ignore */ });
      }
    };
  }, [recording]);

  if (!recording) return null;

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    if (el.paused) {
      el.play().catch(() => setErrorAr('تعذر تشغيل الملف الصوتي.'));
    } else {
      el.pause();
    }
  };

  const seekBy = (deltaSec: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, Math.min(el.duration || duration || 0, el.currentTime + deltaSec));
  };

  const handleCancelInference = async () => {
    try {
      await getNativeVoicePlugin().cancelInference();
      setBusyStageAr('جارٍ الإلغاء...');
    } catch { /* ignore */ }
  };

  const handleNativeWhisperAttempt = async () => {
    setBusy(true);
    setBusyStageAr('جارٍ التحقق من محرك Whisper...');
    setErrorAr(null);
    setNoticeAr(null);
    try {
      if (Capacitor.isNativePlatform() && recording.file_path && !recording.file_path.startsWith('idb:')) {
        const settings = getVoiceSettings(storeId);
        const spec = getModelSpecById(settings.selected_stt_model_id);
        const res = await getNativeVoicePlugin().transcribeLocal({
          audioPath: recording.file_path,
          modelId: settings.selected_stt_model_id,
          modelFileName: spec?.file_name || 'ggml-base-q5_1.bin',
          language: 'ar',
        });
        if (res.ok && res.text !== undefined) {
          const updated: VoiceRecording = {
            ...recording,
            original_transcript: recording.original_transcript || res.text,
            edited_transcript: res.text,
            transcription_status: 'completed',
            transcript_error: null,
          };
          upsertVoiceRecording(updated);
          setText(res.text);
          const sec = res.durationMs ? ` (${(res.durationMs / 1000).toFixed(1)} ث)` : '';
          setNoticeAr(`تم تحويل التسجيل الصوتي إلى نص محلياً${sec}. راجع النص وعدّله عند الحاجة قبل التحليل.`);
        } else {
          setErrorAr(res.messageAr || 'تعذر تحويل الصوت محلياً.');
        }
      } else {
        setErrorAr(
          'محرك تحويل الصوت المحلي (libbaqalaty_whisper.so) يعمل داخل تطبيق Android المثبت (APK). في معاينة المتصفح يمكنك إدخال/لصق النص أدناه ثم تحليل العمليات دون إنترنت.',
        );
      }
    } catch (err) {
      setErrorAr(err instanceof Error ? err.message : 'تعذر تشغيل التحويل المحلي.');
    } finally {
      setBusy(false);
      setBusyStageAr(null);
    }
  };

  const handleLocalLlmExtract = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setErrorAr('أدخل نص التسجيل أو حوّله من الصوت أولاً.');
      return;
    }
    const settings = getVoiceSettings(storeId);
    const llmSpec = getModelSpecById(settings.selected_llm_model_id);
    if (!Capacitor.isNativePlatform() || !llmSpec || llmSpec.builtin || !llmSpec.file_name) {
      handleSaveAndExtract();
      return;
    }

    setBusy(true);
    setBusyStageAr('جارٍ تجهيز سياق المتجر لنموذج GGUF...');
    setErrorAr(null);
    setNoticeAr(null);
    try {
      saveEditedTranscript(storeId, recording.id, trimmed);
      const products = db.getProducts(storeId);
      const customers = db.getCustomers(storeId);
      const storeMemory = loadStoreVoiceMemory(storeId);
      const prompt = buildLocalLlmExtractionPrompt({
        transcript: trimmed,
        products,
        customers,
        storeMemory,
        todayDate: recording.date,
      });
      const res = await getNativeVoicePlugin().analyzeWithLocalLlm({
        prompt,
        modelId: llmSpec.id,
        modelFileName: llmSpec.file_name,
        maxTokens: 512,
        nCtx: 2048,
        temperature: 0.05,
      });
      if (!res.ok || !res.rawText) {
        setErrorAr(res.messageAr || 'تعذر تشغيل نموذج GGUF المحلي.');
        return;
      }
      const validated = parseAndValidateLocalLlmOutput(res.rawText);
      if (!validated.valid || validated.items.length === 0) {
        setErrorAr(
          `${validated.error || 'مخرجات النموذج اللغوي غير مطابقة للمخطط.'} يمكنك المتابعة بمحرك الفهم اليمني المدمج.`,
        );
        return;
      }
      const drafts = runGroundedLocalLlmDraftExtraction(storeId, recording.id, validated.items, trimmed);
      const sec = res.durationMs ? ` خلال ${(res.durationMs / 1000).toFixed(1)} ث` : '';
      onUpdated(`تم التحليل بنموذج ${llmSpec.name_ar}${sec} واستخراج ${drafts.length} مسودة للمراجعة اليدوية.`);
      onClose();
    } catch (err) {
      setErrorAr(err instanceof Error ? err.message : 'تعذر تحليل النص عبر النموذج اللغوي.');
    } finally {
      setBusy(false);
      setBusyStageAr(null);
    }
  };

  const handleSaveTextOnly = () => {
    setErrorAr(null);
    saveEditedTranscript(storeId, recording.id, text);
    setNoticeAr('تم حفظ النص المعدّل مع الاحتفاظ بالنص الأصلي.');
  };

  const handleSaveAndExtract = () => {
    setErrorAr(null);
    const trimmed = text.trim();
    if (!trimmed) {
      setErrorAr('أدخل نص التسجيل أو صحّحه أولاً قبل التحليل.');
      return;
    }
    try {
      saveEditedTranscript(storeId, recording.id, trimmed);
      const drafts = runOfflineExtractionForRecording(storeId, recording.id, trimmed);
      onUpdated(`تم استخراج ${drafts.length} مسودة مستقلة للمراجعة اليدوية — لم يُعتمد أي قيد محاسبي تلقائياً.`);
      onClose();
    } catch (err) {
      setErrorAr(err instanceof Error ? err.message : 'تعذر تحليل النص.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="النص والتسجيل الصوتي"
      dir="rtl"
    >
      <div className={`w-full max-w-md max-h-[90vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden ${theme.cardBg}`}>
        {/* Header */}
        <div className="flex items-center justify-between bg-[#0B3D2E] px-4 py-3 text-white shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm font-bold truncate">{recording.title}</h2>
            <p className="text-[11px] text-white/75 truncate">
              {recording.date} • {formatDurationAr(recording.duration_ms)}
              {recording.storage_location === 'mediastore' ? ' • محفوظ في مجلد عام' : ''}
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-white/80 hover:bg-white/15" aria-label="إغلاق">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          {recording.display_path && (
            <p className={`text-[10px] break-all px-2 py-1 rounded-lg ${isDarkMode ? 'bg-slate-900/50 text-emerald-300' : 'bg-emerald-50 text-emerald-800'}`}>
              الموقع: {recording.display_path}
            </p>
          )}

          {/* Audio player */}
          {audioUrl ? (
            <div className={`rounded-xl border p-3 space-y-2 ${isDarkMode ? 'bg-slate-900/50 border-slate-700' : 'bg-emerald-50/50 border-emerald-200'}`}>
              <audio
                ref={audioRef}
                src={audioUrl}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => setIsPlaying(false)}
                onTimeUpdate={(e) => setCurrentTime((e.target as HTMLAudioElement).currentTime)}
                onLoadedMetadata={(e) => {
                  const d = (e.target as HTMLAudioElement).duration;
                  if (Number.isFinite(d) && d > 0) setDuration(d);
                }}
              />
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span>{formatDurationAr(currentTime * 1000)}</span>
                <span>{formatDurationAr(duration * 1000)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(1, duration)}
                step={0.1}
                value={Math.min(currentTime, Math.max(1, duration))}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (audioRef.current) audioRef.current.currentTime = v;
                  setCurrentTime(v);
                }}
                aria-label="شريط تقديم الصوت"
                className="w-full accent-[#0B3D2E]"
              />
              <div className="flex items-center justify-center gap-2">
                <button type="button" onClick={() => seekBy(-5)} className="rounded-lg border px-2.5 py-1.5 text-[11px] font-bold flex items-center gap-1">
                  <RotateCcw className="h-3.5 w-3.5" /> -5ث
                </button>
                <button
                  type="button"
                  onClick={togglePlay}
                  className="rounded-xl bg-[#0B3D2E] text-white px-4 py-1.5 text-xs font-bold flex items-center gap-1.5"
                >
                  {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  <span>{isPlaying ? 'إيقاف' : 'تشغيل'}</span>
                </button>
                <button type="button" onClick={() => seekBy(5)} className="rounded-lg border px-2.5 py-1.5 text-[11px] font-bold flex items-center gap-1">
                  +5ث <RotateCw className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div className={`rounded-xl border border-dashed p-3 text-[11px] ${theme.textMuted}`}>
              هذا السجل لا يحتوي على ملف صوت قابل للتشغيل هنا (أو أُدخل كنص مباشر). يمكنك كتابة/تعديل النص وتحليل العمليات فوراً.
            </div>
          )}

          {/* Local Whisper trigger + cancel button */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleNativeWhisperAttempt}
              className="flex-1 rounded-xl border border-[#C9A961]/60 bg-amber-50/50 dark:bg-amber-950/20 px-3 py-2 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Cpu className="h-4 w-4 text-[#C9A961]" />
              <span>{busy ? (busyStageAr || 'جارٍ المعالجة...') : 'تحويل الصوت محلياً (Whisper)'}</span>
            </button>
            {busy && Capacitor.isNativePlatform() && (
              <button
                type="button"
                onClick={handleCancelInference}
                className="rounded-xl border border-red-400 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs font-bold text-red-700 dark:text-red-300 flex items-center gap-1"
                aria-label="إلغاء المعالجة"
              >
                <StopCircle className="h-4 w-4" />
                <span>إلغاء</span>
              </button>
            )}
          </div>

          {errorAr && (
            <div role="alert" className="rounded-xl border border-amber-400/60 bg-amber-50 dark:bg-amber-950/40 p-2.5 text-[11px] text-amber-900 dark:text-amber-100 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorAr}</span>
            </div>
          )}
          {noticeAr && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/40 p-2.5 text-[11px] text-emerald-800 dark:text-emerald-200 font-bold">
              {noticeAr}
            </div>
          )}

          {/* Original transcript reference */}
          {recording.original_transcript && recording.original_transcript !== text && (
            <div className={`rounded-xl border p-2.5 text-[11px] space-y-1 ${isDarkMode ? 'bg-slate-900/40 border-slate-700' : 'bg-gray-50 border-gray-200'}`}>
              <p className="font-bold opacity-75">النص الأصلي المحفوظ:</p>
              <p className="leading-relaxed">{recording.original_transcript}</p>
            </div>
          )}

          {/* Editable transcript */}
          <div className="space-y-1.5">
            <label htmlFor="voice-transcript-textarea" className="block text-xs font-bold">
              نص التسجيل (يمكنك التعديل بحرية):
            </label>
            <textarea
              id="voice-transcript-textarea"
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="مثال: بعت لأحمد ثلاثة كراتين زيت الكرتون بألفين وأربعمائة ريال نقداً، وبعدها أخذ محمد كيسين سكر بألف ريال للكيس على الحساب، ودفعت خمسمائة ريال أجرة نقل"
              className={`w-full rounded-xl border p-3 text-xs leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#0B3D2E]/40 ${theme.inputBg}`}
            />
          </div>
        </div>

        {/* Footer actions */}
        <div className={`p-3 border-t grid grid-cols-2 gap-2 shrink-0 ${theme.borderColor}`}>
          <button
            type="button"
            disabled={busy}
            onClick={handleSaveTextOnly}
            className="min-h-[44px] rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            <span>حفظ النص فقط</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleLocalLlmExtract}
            className="min-h-[44px] rounded-xl bg-[#0B3D2E] hover:bg-[#0e4d3a] text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4 text-[#C9A961]" />
            <span>تحليل واستخراج المسودات</span>
          </button>
        </div>
      </div>
    </div>
  );
};
