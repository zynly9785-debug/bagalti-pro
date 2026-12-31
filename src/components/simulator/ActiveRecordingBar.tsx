/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  LoaderCircle,
  Mic,
  Pause,
  Play,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useVoiceRecorder } from '../../context/VoiceRecorderContext.tsx';
import { formatDuration } from '../../utils/voiceParser.ts';

interface ActiveRecordingBarProps {
  onOpenVoiceNotes: () => void;
  isOnVoiceNotesScreen?: boolean;
}

export const ActiveRecordingBar: React.FC<ActiveRecordingBarProps> = ({
  onOpenVoiceNotes,
  isOnVoiceNotesScreen = false,
}) => {
  const {
    status,
    elapsedSeconds,
    error,
    notice,
    pauseRecording,
    resumeRecording,
    stopAndSaveRecording,
    cancelRecording,
    clearFeedback,
  } = useVoiceRecorder();

  const [confirmCancel, setConfirmCancel] = useState(false);

  const isActive = status === 'recording' || status === 'paused' || status === 'saving';

  if (!isActive) {
    if (!error && !notice) return null;

    const isError = Boolean(error);
    return (
      <div
        role={isError ? 'alert' : 'status'}
        className={`shrink-0 flex items-center justify-between gap-2 border-t px-3 py-2 text-xs font-bold ${
          isError
            ? 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/90 dark:text-red-100'
            : 'border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/90 dark:text-emerald-100'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isError ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
          )}
          <span className="truncate">{error || notice}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!isError && !isOnVoiceNotesScreen && (
            <button
              type="button"
              onClick={() => {
                clearFeedback();
                onOpenVoiceNotes();
              }}
              className="rounded-lg bg-[#0B3D2E] px-2 py-1 text-[11px] font-bold text-[#F5D989] whitespace-nowrap"
            >
              عرض
            </button>
          )}
          <button
            type="button"
            onClick={clearFeedback}
            aria-label="إغلاق التنبيه"
            className="flex h-7 w-7 items-center justify-center rounded-lg hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <section
      aria-label="شريط التسجيل الصوتي النشط"
      className={`shrink-0 border-t px-2.5 py-1.5 text-white shadow-lg transition-colors ${
        status === 'paused'
          ? 'border-[#C9A961]/70 bg-[#5A4414]'
          : 'border-red-300/40 bg-[#7A1D1D]'
      }`}
    >
      {confirmCancel ? (
        <div className="flex min-h-[44px] items-center justify-between gap-2 text-xs">
          <span className="font-bold">إلغاء وحذف هذا التسجيل؟</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setConfirmCancel(false);
                cancelRecording();
              }}
              className="min-h-[36px] rounded-xl bg-white px-3 py-1 text-xs font-extrabold text-[#7A1D1D] whitespace-nowrap"
            >
              نعم، إلغاء
            </button>
            <button
              type="button"
              onClick={() => setConfirmCancel(false)}
              className="min-h-[36px] rounded-xl border border-white/30 bg-white/10 px-3 py-1 text-xs font-bold text-white whitespace-nowrap"
            >
              تراجع
            </button>
          </div>
        </div>
      ) : (
        <div className="flex min-h-[44px] items-center justify-between gap-2">
          <button
            type="button"
            onClick={onOpenVoiceNotes}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-1.5 py-1 text-right hover:bg-white/10 transition"
            title="فتح شاشة التسجيلات الصوتية"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/15">
              {status === 'saving' ? (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              ) : (
                <Mic className="h-4 w-4 text-[#F5D989]" />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[11px] font-extrabold leading-tight">
                  {status === 'recording'
                    ? 'يسجّل الآن'
                    : status === 'paused'
                      ? 'متوقف مؤقتاً'
                      : 'جارٍ الحفظ...'}
                </span>
                <span aria-hidden="true" className="text-white/50">·</span>
                <span className="font-mono text-xs font-black tabular-nums text-[#F5D989]">
                  {formatDuration(elapsedSeconds)}
                </span>
              </div>
              <p className="truncate text-[10px] text-white/80">
                يمكنك التنقل بين الشاشات والتسجيل مستمر
              </p>
            </div>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {status !== 'saving' && (
              <button
                type="button"
                onClick={status === 'recording' ? pauseRecording : resumeRecording}
                aria-label={status === 'recording' ? 'إيقاف مؤقت للتسجيل' : 'استئناف التسجيل'}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15 text-white hover:bg-white/25 active:scale-95 transition"
              >
                {status === 'recording' ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              </button>
            )}

            <button
              type="button"
              disabled={status === 'saving'}
              onClick={() => void stopAndSaveRecording()}
              aria-label="إيقاف وحفظ التسجيل الصوتي"
              className="flex h-10 items-center gap-1 rounded-xl bg-[#C9A961] px-2.5 text-xs font-black text-[#0B3D2E] hover:bg-[#dec17a] active:scale-95 transition disabled:opacity-60 whitespace-nowrap"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>حفظ</span>
            </button>

            {status !== 'saving' && (
              <button
                type="button"
                onClick={() => setConfirmCancel(true)}
                aria-label="إلغاء التسجيل"
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-black/20 text-white/90 hover:bg-black/35 active:scale-95 transition"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
