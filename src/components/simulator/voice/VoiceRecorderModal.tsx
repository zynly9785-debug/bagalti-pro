/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * One-tap Voice Recorder modal (zero pre-entry fields required!).
 * Supports Android native MediaRecorder (via VoiceLedgerPlugin) and Browser MediaRecorder
 * with pause/resume, live timer, recording indicator, storage/permission errors,
 * and immediate post-recording choices (play, transcribe/enter text, save for later, delete).
 */

import React, { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  Mic,
  Square,
  Pause,
  Play,
  Trash2,
  X,
  FileText,
  BookmarkCheck,
  AlertTriangle,
} from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext.tsx';
import {
  buildAutoRecordingTitle,
  deleteVoiceRecording,
  getVoiceSettings,
  saveWebAudioBlob,
  upsertVoiceRecording,
} from '../../../services/voiceLedgerStore.ts';
import { formatBytesAr, formatDurationAr, getNativeVoicePlugin } from '../../../services/voiceAiEngine.ts';
import type { VoiceRecording } from '../../../types/voiceLedger.ts';

interface VoiceRecorderModalProps {
  storeId: number;
  isOpen: boolean;
  onClose: () => void;
  onSaved: (recording: VoiceRecording, nextAction?: 'transcribe' | 'later') => void;
}

type Phase = 'idle' | 'recording' | 'paused' | 'stopped';

export const VoiceRecorderModal: React.FC<VoiceRecorderModalProps> = ({
  storeId,
  isOpen,
  onClose,
  onSaved,
}) => {
  const { isDarkMode, theme } = useTheme();
  const [phase, setPhase] = useState<Phase>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [errorAr, setErrorAr] = useState<string | null>(null);
  const [savedRec, setSavedRec] = useState<VoiceRecording | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const accumulatedMsRef = useRef<number>(0);
  const webRecorderRef = useRef<MediaRecorder | null>(null);
  const webStreamRef = useRef<MediaStream | null>(null);
  const webChunksRef = useRef<Blob[]>([]);
  const activeRecIdRef = useRef<string>('');
  const activeStartedIsoRef = useRef<string>('');
  const nativeFileNameRef = useRef<string>('');
  const isNative = Capacitor.isNativePlatform();

  useEffect(() => {
    if (!isOpen) {
      cleanupActiveStreams();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      setPhase('idle');
      setElapsedMs(0);
      setErrorAr(null);
      setSavedRec(null);
      setShowDeleteConfirm(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => () => {
    cleanupActiveStreams();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const startTimer = () => {
    stopTimer();
    startedAtRef.current = Date.now();
    timerRef.current = window.setInterval(() => {
      setElapsedMs(accumulatedMsRef.current + (Date.now() - startedAtRef.current));
    }, 200);
  };

  const cleanupActiveStreams = () => {
    stopTimer();
    if (webRecorderRef.current && webRecorderRef.current.state !== 'inactive') {
      try { webRecorderRef.current.stop(); } catch { /* ignore */ }
    }
    webRecorderRef.current = null;
    if (webStreamRef.current) {
      webStreamRef.current.getTracks().forEach((t) => t.stop());
      webStreamRef.current = null;
    }
  };

  const handleStart = async () => {
    setErrorAr(null);
    const settings = getVoiceSettings(storeId);
    const recId = `vrec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    activeRecIdRef.current = recId;
    activeStartedIsoRef.current = new Date().toISOString();
    accumulatedMsRef.current = 0;
    setElapsedMs(0);

    if (isNative) {
      try {
        const plugin = getNativeVoicePlugin();
        const perm = await plugin.requestAudioPermission();
        if (perm.state !== 'granted') {
          setErrorAr('لم يتم منح صلاحية الميكروفون. اسمح للتطبيق باستخدام الميكروفون من إعدادات الهاتف.');
          return;
        }
        const fileName = `${recId}.m4a`;
        nativeFileNameRef.current = fileName;
        await plugin.startRecording({
          fileName,
          quality: settings.audio_quality,
          format: settings.audio_format === 'wav' ? 'm4a' : settings.audio_format,
        });
        setPhase('recording');
        startTimer();
      } catch (err) {
        setErrorAr(err instanceof Error ? err.message : 'تعذر بدء التسجيل الصوتي على الجهاز.');
      }
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErrorAr('المتصفح الحالي لا يدعم التسجيل المباشر من الميكروفون. يمكنك استخدام زر "إدخال نص تجريبي / يدوي" من شاشة الدفتر.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      webStreamRef.current = stream;
      webChunksRef.current = [];
      const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      webRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          webChunksRef.current.push(ev.data);
        }
      };
      recorder.onerror = () => {
        setErrorAr('انقطع التسجيل الصوتي بسبب خطأ في الميكروفون.');
        cleanupActiveStreams();
        setPhase('idle');
      };

      recorder.start(250);
      setPhase('recording');
      startTimer();
    } catch (err) {
      cleanupActiveStreams();
      const msg = err instanceof Error ? err.message : '';
      if (msg.toLowerCase().includes('denied') || msg.toLowerCase().includes('permission')) {
        setErrorAr('تم رفض صلاحية الميكروفون. يمكنك السماح بها من إعدادات المتصفح أو إدخال النص يدوياً.');
      } else {
        setErrorAr('لا يوجد ميكروفون متاح حالياً. يمكنك استخدام خيار إدخال النص يدوياً في دفتر التسجيلات.');
      }
    }
  };

  const handlePause = async () => {
    if (phase !== 'recording') return;
    stopTimer();
    accumulatedMsRef.current += Date.now() - startedAtRef.current;
    setElapsedMs(accumulatedMsRef.current);

    if (isNative) {
      try {
        await getNativeVoicePlugin().pauseRecording();
        setPhase('paused');
      } catch {
        setErrorAr('تعذر الإيقاف المؤقت.');
        startTimer();
      }
      return;
    }

    if (webRecorderRef.current && webRecorderRef.current.state === 'recording') {
      try {
        webRecorderRef.current.pause();
        setPhase('paused');
      } catch {
        setErrorAr('المتصفح لا يدعم الإيقاف المؤقت لهذا التنسيق.');
        startTimer();
      }
    }
  };

  const handleResume = async () => {
    if (phase !== 'paused') return;
    if (isNative) {
      try {
        await getNativeVoicePlugin().resumeRecording();
        setPhase('recording');
        startTimer();
      } catch {
        setErrorAr('تعذر استئناف التسجيل.');
      }
      return;
    }
    if (webRecorderRef.current && webRecorderRef.current.state === 'paused') {
      try {
        webRecorderRef.current.resume();
        setPhase('recording');
        startTimer();
      } catch {
        setErrorAr('تعذر استئناف التسجيل.');
      }
    }
  };

  const finalizeRecording = async () => {
    if (phase !== 'recording' && phase !== 'paused') return;
    if (phase === 'recording') {
      accumulatedMsRef.current += Date.now() - startedAtRef.current;
    }
    stopTimer();
    const durationMs = Math.max(500, accumulatedMsRef.current);
    const settings = getVoiceSettings(storeId);
    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10);
    const title = buildAutoRecordingTitle(storeId, now);

    if (isNative) {
      try {
        const res = await getNativeVoicePlugin().stopRecording();
        const rec: VoiceRecording = {
          id: activeRecIdRef.current,
          store_id: storeId,
          title,
          date: dateStr,
          started_at: activeStartedIsoRef.current,
          ended_at: now.toISOString(),
          duration_ms: res.durationMs || durationMs,
          file_size_bytes: res.fileSizeBytes,
          file_path: res.audioPath || nativeFileNameRef.current,
          display_path: res.displayPath,
          storage_location: res.storageLocation,
          mime_type: res.mimeType || 'audio/mp4',
          category: settings.default_category,
          recording_status: 'completed',
          transcription_status: 'pending',
          original_transcript: '',
          edited_transcript: '',
          transcript_error: null,
          extraction_error: null,
          draft_count: 0,
          approved_count: 0,
          pending_review_count: 0,
          created_at: now.toISOString(),
          updated_at: now.toISOString(),
        };
        const persisted = upsertVoiceRecording(rec);
        setSavedRec(persisted);
        setElapsedMs(persisted.duration_ms);
        setPhase('stopped');
      } catch (err) {
        setErrorAr(err instanceof Error ? err.message : 'تعذر حفظ التسجيل الصوتي.');
        setPhase('idle');
      }
      return;
    }

    const recorder = webRecorderRef.current;
    if (!recorder) return;

    await new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
      try { recorder.stop(); } catch { resolve(); }
    });
    if (webStreamRef.current) {
      webStreamRef.current.getTracks().forEach((t) => t.stop());
      webStreamRef.current = null;
    }
    webRecorderRef.current = null;

    const mimeType = recorder.mimeType || 'audio/webm';
    const blob = new Blob(webChunksRef.current, { type: mimeType });
    if (blob.size < 64) {
      setErrorAr('التسجيل قصير جداً أو لم يُلتقط أي صوت.');
      setPhase('idle');
      return;
    }
    const storedInIdb = await saveWebAudioBlob(activeRecIdRef.current, blob);
    const localUrl = URL.createObjectURL(blob);
    setPreviewUrl(localUrl);

    const rec: VoiceRecording = {
      id: activeRecIdRef.current,
      store_id: storeId,
      title,
      date: dateStr,
      started_at: activeStartedIsoRef.current,
      ended_at: now.toISOString(),
      duration_ms: durationMs,
      file_size_bytes: blob.size,
      file_path: storedInIdb ? `idb:${activeRecIdRef.current}` : '',
      mime_type: mimeType,
      category: settings.default_category,
      recording_status: 'completed',
      transcription_status: 'pending',
      original_transcript: '',
      edited_transcript: '',
      transcript_error: null,
      extraction_error: null,
      draft_count: 0,
      approved_count: 0,
      pending_review_count: 0,
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      has_web_audio: storedInIdb,
    };
    const persisted = upsertVoiceRecording(rec);
    setSavedRec(persisted);
    setElapsedMs(durationMs);
    setPhase('stopped');
  };

  const handleCancelUnfinished = async () => {
    if (isNative && (phase === 'recording' || phase === 'paused')) {
      try { await getNativeVoicePlugin().cancelRecording(); } catch { /* ignore */ }
    }
    cleanupActiveStreams();
    onClose();
  };

  const handleDeleteSaved = async () => {
    if (!savedRec) return;
    await deleteVoiceRecording(storeId, savedRec.id);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setSavedRec(null);
    setShowDeleteConfirm(false);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="تسجيل صوتي جديد"
      dir="rtl"
    >
      <div className={`w-full max-w-sm rounded-2xl border shadow-2xl overflow-hidden ${theme.cardBg}`}>
        {/* Header */}
        <div className="flex items-center justify-between bg-[#0B3D2E] px-4 py-3 text-white">
          <div className="flex items-center gap-2">
            <Mic className="h-5 w-5 text-[#C9A961]" />
            <h2 className="text-sm font-bold">تسجيل صوتي سريع</h2>
          </div>
          <button
            type="button"
            onClick={phase === 'recording' || phase === 'paused' ? handleCancelUnfinished : onClose}
            className="rounded-lg p-1.5 text-white/80 hover:bg-white/15"
            aria-label="إغلاق"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {errorAr && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-red-400/50 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-800 dark:text-red-200"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorAr}</span>
            </div>
          )}

          {/* Status Indicator & Timer */}
          <div className={`rounded-2xl border p-5 text-center space-y-2 ${isDarkMode ? 'bg-slate-900/50 border-slate-700' : 'bg-emerald-50/60 border-emerald-200/80'}`}>
            <div className="flex items-center justify-center gap-2 text-xs font-bold">
              {phase === 'recording' && (
                <>
                  <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse" />
                  <span className="text-red-600 dark:text-red-400">جارٍ التسجيل... تحدث بحرية</span>
                </>
              )}
              {phase === 'paused' && (
                <>
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
                  <span className="text-amber-700 dark:text-amber-300">متوقف مؤقتاً</span>
                </>
              )}
              {phase === 'stopped' && (
                <span className="text-emerald-700 dark:text-emerald-300">تم حفظ التسجيل بنجاح</span>
              )}
              {phase === 'idle' && (
                <span className={theme.textMuted}>اضغط الزر وابدأ فوراً دون إدخال أي بيانات</span>
              )}
            </div>

            <div className="font-mono text-3xl font-extrabold tracking-wider text-[#0B3D2E] dark:text-[#C9A961]">
              {formatDurationAr(elapsedMs)}
            </div>

            {savedRec && (
              <div className={`text-[11px] space-y-0.5 ${theme.textMuted}`}>
                <p>{savedRec.title} — {formatBytesAr(savedRec.file_size_bytes)}</p>
                {savedRec.display_path && (
                  <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 break-all">
                    المسار: {savedRec.display_path}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Idle controls */}
          {phase === 'idle' && (
            <button
              type="button"
              onClick={handleStart}
              className="w-full min-h-[54px] rounded-xl bg-[#0B3D2E] hover:bg-[#0e4d3a] text-white font-bold text-sm flex items-center justify-center gap-2.5 shadow-md active:scale-[0.99] transition"
            >
              <Mic className="h-5 w-5 text-[#C9A961]" />
              <span>ابدأ التسجيل الآن</span>
            </button>
          )}

          {/* Active recording controls */}
          {(phase === 'recording' || phase === 'paused') && (
            <div className="grid grid-cols-2 gap-2.5">
              {phase === 'recording' ? (
                <button
                  type="button"
                  onClick={handlePause}
                  className="min-h-[50px] rounded-xl border border-amber-500/50 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 font-bold text-xs flex items-center justify-center gap-2"
                >
                  <Pause className="h-4 w-4" />
                  <span>إيقاف مؤقت</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleResume}
                  className="min-h-[50px] rounded-xl border border-emerald-600/50 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 font-bold text-xs flex items-center justify-center gap-2"
                >
                  <Play className="h-4 w-4" />
                  <span>استكمال</span>
                </button>
              )}

              <button
                type="button"
                onClick={finalizeRecording}
                className="min-h-[50px] rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs flex items-center justify-center gap-2"
              >
                <Square className="h-4 w-4" />
                <span>إنهاء وحفظ</span>
              </button>
            </div>
          )}

          {/* Post-recording options */}
          {phase === 'stopped' && savedRec && (
            <div className="space-y-3">
              {previewUrl && (
                <audio controls src={previewUrl} className="w-full h-10" aria-label="معاينة التسجيل" />
              )}

              <button
                type="button"
                onClick={() => onSaved(savedRec, 'transcribe')}
                className="w-full min-h-[48px] rounded-xl bg-[#0B3D2E] hover:bg-[#0e4d3a] text-white font-bold text-xs flex items-center justify-center gap-2"
              >
                <FileText className="h-4 w-4 text-[#C9A961]" />
                <span>تحويل إلى نص وتحليل العمليات</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onSaved(savedRec, 'later')}
                  className="min-h-[44px] rounded-xl border border-[#C9A961]/60 bg-amber-50/50 dark:bg-amber-950/20 text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <BookmarkCheck className="h-4 w-4 text-[#C9A961]" />
                  <span>حفظ لوقت لاحق</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(true)}
                  className="min-h-[44px] rounded-xl border border-red-400/50 text-red-600 dark:text-red-400 text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>حذف التسجيل</span>
                </button>
              </div>

              {showDeleteConfirm && (
                <div className="rounded-xl border border-red-400 bg-red-50 dark:bg-red-950/40 p-3 space-y-2 text-xs">
                  <p className="font-bold text-red-800 dark:text-red-200">هل أنت متأكد من حذف هذا التسجيل الصوتي؟</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleDeleteSaved}
                      className="rounded-lg bg-red-600 py-2 font-bold text-white"
                    >
                      نعم، حذف
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDeleteConfirm(false)}
                      className="rounded-lg border py-2 font-bold"
                    >
                      تراجع
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <p className={`text-[10px] leading-relaxed ${theme.textMuted}`}>
            يُحفظ التسجيل محلياً على جهازك فقط. لن تتأثر المبيعات أو المخزون أو الديون حتى تراجع العمليات وتعتمدها بنفسك.
          </p>
        </div>
      </div>
    </div>
  );
};
