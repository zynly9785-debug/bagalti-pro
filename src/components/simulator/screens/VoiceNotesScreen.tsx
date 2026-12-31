/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FastForward,
  LoaderCircle,
  Mic,
  Pause,
  Play,
  Plus,
  Receipt,
  Rewind,
  ShoppingCart,
  Square,
  Trash2,
  Users,
} from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { useVoiceRecorder } from '../../../context/VoiceRecorderContext.tsx';
import { db } from '../../../db/sqlite-simulation.ts';
import { getVoiceAudioBlob, type VoiceNoteRecord } from '../../../services/voiceNotesStore.ts';
import {
  formatDuration,
  parseVoiceCommand,
  VOICE_CATEGORY_META,
  type VoiceNoteCategory,
} from '../../../utils/voiceParser.ts';

interface VoiceNotesScreenProps {
  storeId: number;
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
}

type FilterMode = 'all' | 'pending' | 'completed';

const SPEED_OPTIONS = [1, 1.25, 1.5] as const;
const CATEGORY_KEYS: VoiceNoteCategory[] = ['order', 'expense', 'sale', 'low_stock', 'general'];

function formatNoteDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('ar-YE', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

interface AudioClipPlayerProps {
  noteId: string;
  durationSec: number;
  isDarkMode: boolean;
}

const AudioClipPlayer: React.FC<AudioClipPlayerProps> = ({
  noteId,
  durationSec,
  isDarkMode,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [totalTime, setTotalTime] = useState(durationSec || 0);
  const [speedIdx, setSpeedIdx] = useState(0);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setLoading(true);
    setLoadFailed(false);
    setIsPlaying(false);
    setCurrentTime(0);

    void getVoiceAudioBlob(noteId)
      .then((blob) => {
        if (!active) return;
        if (!blob || blob.size === 0) {
          setLoadFailed(true);
          setLoading(false);
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setAudioUrl(objectUrl);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setLoadFailed(true);
        setLoading(false);
      });

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [noteId]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play().catch(() => setLoadFailed(true));
    } else {
      audio.pause();
    }
  };

  const skip = (delta: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const cap = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : totalTime;
    const next = Math.max(0, Math.min(cap || 0, audio.currentTime + delta));
    audio.currentTime = next;
    setCurrentTime(next);
  };

  const cycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % SPEED_OPTIONS.length;
    setSpeedIdx(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEED_OPTIONS[nextIdx];
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-dashed border-gray-300 dark:border-white/15 px-3 py-2 text-xs text-gray-500 dark:text-gray-400">
        <LoaderCircle className="h-4 w-4 animate-spin" />
        <span>جارٍ تحميل المقطع الصوتي…</span>
      </div>
    );
  }

  if (loadFailed || !audioUrl) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
        <AlertCircle className="h-4 w-4 shrink-0" />
        <span>المقطع الصوتي غير متوفر في ذاكرة هذا المتصفح.</span>
      </div>
    );
  }

  const sliderMax = totalTime > 0 ? totalTime : 1;

  return (
    <div
      className={`rounded-xl border p-2.5 space-y-2 ${
        isDarkMode
          ? 'border-emerald-900/60 bg-[#0D1A15]'
          : 'border-emerald-900/10 bg-[#FAF8F3]'
      }`}
    >
      <audio
        ref={audioRef}
        src={audioUrl}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) {
            setTotalTime(d);
          }
          e.currentTarget.playbackRate = SPEED_OPTIONS[speedIdx];
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          setCurrentTime(0);
        }}
      />

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={isPlaying ? 'إيقاف التشغيل مؤقتاً' : 'تشغيل التسجيل الصوتي'}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0B3D2E] text-[#F5D989] hover:brightness-110 active:scale-95 transition"
        >
          {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>

        <button
          type="button"
          onClick={() => skip(-5)}
          aria-label="إرجاع 5 ثوانٍ"
          className={`flex h-9 items-center gap-0.5 rounded-lg border px-2 text-[10px] font-bold transition ${
            isDarkMode
              ? 'border-white/15 bg-white/5 text-gray-200 hover:bg-white/10'
              : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-100'
          }`}
        >
          <Rewind className="h-3 w-3" />
          <span>5ث</span>
        </button>

        <button
          type="button"
          onClick={() => skip(5)}
          aria-label="تقديم 5 ثوانٍ"
          className={`flex h-9 items-center gap-0.5 rounded-lg border px-2 text-[10px] font-bold transition ${
            isDarkMode
              ? 'border-white/15 bg-white/5 text-gray-200 hover:bg-white/10'
              : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-100'
          }`}
        >
          <span>5ث</span>
          <FastForward className="h-3 w-3" />
        </button>

        <div className="min-w-0 flex-1 px-1" dir="ltr">
          <input
            type="range"
            min={0}
            max={sliderMax}
            step={0.1}
            value={Math.min(currentTime, sliderMax)}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (audioRef.current) audioRef.current.currentTime = next;
              setCurrentTime(next);
            }}
            aria-label="شريط تقدم التسجيل الصوتي"
            className="h-1.5 w-full cursor-pointer accent-[#0B3D2E] dark:accent-[#C9A961]"
          />
          <div className="mt-0.5 flex justify-between font-mono text-[10px] tabular-nums text-gray-500 dark:text-gray-400">
            <span>{formatDuration(currentTime)}</span>
            <span>{formatDuration(totalTime)}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={cycleSpeed}
          aria-label={`تغيير سرعة التشغيل (الحالية ${SPEED_OPTIONS[speedIdx]}x)`}
          className={`flex h-9 min-w-[42px] shrink-0 items-center justify-center rounded-lg border font-mono text-[11px] font-bold transition ${
            isDarkMode
              ? 'border-[#C9A961]/40 bg-[#C9A961]/10 text-[#F5D989]'
              : 'border-[#0B3D2E]/20 bg-white text-[#0B3D2E]'
          }`}
        >
          {SPEED_OPTIONS[speedIdx]}x
        </button>
      </div>
    </div>
  );
};

interface VoiceNoteCardProps {
  note: VoiceNoteRecord;
  isDarkMode: boolean;
  products: ReturnType<typeof db.getProducts>;
  customers: ReturnType<typeof db.getCustomers>;
  onUpdate: (
    id: string,
    patch: Partial<Omit<VoiceNoteRecord, 'id' | 'store_id' | 'created_at'>>,
  ) => void;
  onToggleDone: (id: string) => void;
  onDelete: (id: string) => Promise<void>;
  onNavigate: (screen: string) => void;
}

const VoiceNoteCard: React.FC<VoiceNoteCardProps> = ({
  note,
  isDarkMode,
  products,
  customers,
  onUpdate,
  onToggleDone,
  onDelete,
  onNavigate,
}) => {
  const { theme } = useTheme();
  const [titleDraft, setTitleDraft] = useState(note.title);
  const [transcriptDraft, setTranscriptDraft] = useState(note.transcript);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setTitleDraft(note.title);
  }, [note.title]);

  useEffect(() => {
    setTranscriptDraft(note.transcript);
  }, [note.transcript]);

  const parsed = useMemo(() => {
    if (!transcriptDraft.trim()) return null;
    return parseVoiceCommand(transcriptDraft, products, customers);
  }, [transcriptDraft, products, customers]);

  const handleSaveText = () => {
    const nextTitle = titleDraft.trim() || note.title;
    onUpdate(note.id, {
      title: nextTitle,
      transcript: transcriptDraft.trim(),
    });
  };

  const hasUnsaved =
    titleDraft.trim() !== note.title.trim() || transcriptDraft.trim() !== note.transcript.trim();

  return (
    <article
      className={`rounded-2xl border p-3.5 space-y-2.5 transition-colors ${theme.cardBg} ${
        note.is_completed ? 'opacity-75' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <input
            type="text"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={handleSaveText}
            aria-label={`عنوان التسجيل: ${note.title}`}
            className={`w-full rounded-lg border border-transparent bg-transparent px-1 py-0.5 text-sm font-extrabold outline-none focus:border-[#C9A961] focus:bg-black/5 dark:focus:bg-white/5 ${theme.textPrimary}`}
          />
          <p className={`flex flex-wrap items-center gap-1.5 px-1 text-[11px] ${theme.textSecondary}`}>
            <span>{formatNoteDate(note.created_at)}</span>
            {note.duration_sec > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{formatDuration(note.duration_sec)}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className={note.is_completed ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-amber-700 dark:text-amber-300 font-bold'}>
              {note.is_completed ? 'تم الإدخال' : 'قيد المراجعة'}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => onToggleDone(note.id)}
          aria-label={note.is_completed ? 'إعادة التسجيل لقائمة المراجعة' : 'تعليم التسجيل كتم الإدخال'}
          className={`flex min-h-[36px] shrink-0 items-center gap-1 rounded-xl border px-2.5 py-1 text-[11px] font-bold transition whitespace-nowrap ${
            note.is_completed
              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
              : isDarkMode
                ? 'border-white/15 bg-white/5 text-gray-200 hover:bg-emerald-950/60'
                : 'border-gray-200 bg-white text-gray-700 hover:bg-emerald-50 hover:text-[#0B3D2E]'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>{note.is_completed ? 'تم الإدخال' : 'تحديد كمنفّذ'}</span>
        </button>
      </div>

      {note.has_audio && (
        <AudioClipPlayer noteId={note.id} durationSec={note.duration_sec} isDarkMode={isDarkMode} />
      )}

      <div className="space-y-1.5">
        <label className={`block text-[11px] font-bold ${theme.textSecondary}`}>
          ملاحظات التفريغ أو تفاصيل الطلب (اختياري):
        </label>
        <textarea
          rows={2}
          value={transcriptDraft}
          onChange={(e) => setTranscriptDraft(e.target.value)}
          onBlur={handleSaveText}
          placeholder="اكتب هنا الأصناف أو المصروف أو اسم العميل أثناء الاستماع للتسجيل…"
          className={`w-full resize-y rounded-xl border p-2.5 text-xs outline-none focus:border-[#C9A961] ${theme.inputBg}`}
        />
        {parsed && (
          <p className={`text-[11px] font-semibold ${isDarkMode ? 'text-[#E5C878]' : 'text-[#0B3D2E]'}`}>
            {parsed.summaryAr}
          </p>
        )}
        {hasUnsaved && (
          <button
            type="button"
            onClick={handleSaveText}
            className="rounded-lg bg-[#0B3D2E] px-3 py-1 text-[11px] font-bold text-[#F5D989]"
          >
            حفظ الملاحظة
          </button>
        )}
      </div>

      <div className="space-y-2 border-t pt-2.5 border-gray-100 dark:border-white/10">
        <div className="flex flex-wrap items-center gap-1">
          {CATEGORY_KEYS.map((cat) => {
            const active = note.category === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => onUpdate(note.id, { category: cat })}
                className={`rounded-lg border px-2 py-1 text-[10px] font-bold transition whitespace-nowrap ${
                  active
                    ? 'border-[#0B3D2E] bg-[#0B3D2E] text-[#F5D989] dark:border-[#C9A961]'
                    : isDarkMode
                      ? 'border-white/10 bg-white/5 text-gray-300 hover:bg-white/10'
                      : 'border-gray-200 bg-gray-50 text-gray-600 hover:bg-gray-100'
                }`}
              >
                {VOICE_CATEGORY_META[cat].shortLabel}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onNavigate('pos')}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-[#0B3D2E] dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
            >
              <ShoppingCart className="h-3.5 w-3.5" />
              <span>البيع POS</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('expenses')}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
            >
              <Receipt className="h-3.5 w-3.5" />
              <span>المصروفات</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('customers')}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-xl border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-bold text-sky-900 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200"
            >
              <Users className="h-3.5 w-3.5" />
              <span>العملاء</span>
            </button>
          </div>

          {confirmDelete ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void onDelete(note.id)}
                className="min-h-[34px] rounded-xl bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white"
              >
                تأكيد الحذف
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="min-h-[34px] rounded-xl border border-gray-300 px-2 py-1 text-[11px] font-bold text-gray-700 dark:border-white/20 dark:text-gray-200"
              >
                تراجع
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label={`حذف التسجيل ${note.title}`}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-xl px-2 py-1 text-[11px] font-bold text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>حذف</span>
            </button>
          )}
        </div>
      </div>
    </article>
  );
};

export const VoiceNotesScreen: React.FC<VoiceNotesScreenProps> = ({ storeId, onNavigate }) => {
  const { isDarkMode, theme } = useTheme();
  const {
    status,
    elapsedSeconds,
    error,
    notes,
    pendingCount,
    startRecording,
    pauseRecording,
    resumeRecording,
    stopAndSaveRecording,
    saveManualNote,
    updateNoteDetails,
    toggleNoteCompleted,
    removeNote,
  } = useVoiceRecorder();

  const [filter, setFilter] = useState<FilterMode>('all');
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualText, setManualText] = useState('');

  const products = useMemo(() => db.getProducts(storeId), [storeId]);
  const customers = useMemo(() => db.getCustomers(storeId), [storeId]);

  const filteredNotes = useMemo(() => {
    if (filter === 'pending') return notes.filter((n) => !n.is_completed);
    if (filter === 'completed') return notes.filter((n) => n.is_completed);
    return notes;
  }, [filter, notes]);

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim() && !manualText.trim()) return;
    await saveManualNote(manualTitle, manualText);
    setManualTitle('');
    setManualText('');
    setShowManualForm(false);
  };

  const isRecordingActive = status === 'recording' || status === 'paused' || status === 'saving';

  return (
    <div className={`flex-1 flex flex-col overflow-hidden transition-colors duration-300 ${theme.screenBg}`}>
      {/* Header */}
      <div className="bg-[#0B3D2E] text-white px-3.5 py-3 flex items-center justify-between shadow-md border-b border-[#C9A961]/30">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => onNavigate('dashboard')}
            aria-label="العودة للرئيسية"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 hover:bg-white/20"
          >
            <ArrowRight className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <h2 className="text-sm font-black leading-tight truncate">التسجيلات الصوتية</h2>
            <p className="text-[11px] text-emerald-100/80">
              {pendingCount} قيد المراجعة · {notes.length} الإجمالي
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowManualForm((prev) => !prev)}
          className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-xl border border-white/20 bg-white/10 px-2.5 text-[11px] font-bold hover:bg-white/20 whitespace-nowrap"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>ملاحظة سريعة</span>
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        {/* Recorder Hero Panel */}
        <section
          className={`rounded-2xl border p-4 text-center space-y-2.5 ${
            isRecordingActive
              ? 'border-red-300 bg-red-50/90 dark:border-red-800 dark:bg-red-950/50'
              : `${theme.cardBg}`
          }`}
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0B3D2E] text-[#F5D989] shadow-sm">
            <Mic className="h-6 w-6" />
          </div>
          <div>
            <h3 className={`text-sm font-black ${theme.textPrimary}`}>
              {status === 'recording'
                ? 'التسجيل جارٍ الآن'
                : status === 'paused'
                  ? 'التسجيل متوقف مؤقتاً'
                  : status === 'saving'
                    ? 'جارٍ حفظ التسجيل…'
                    : 'سجّل صوتك وقت زحمة الزبائن'}
            </h3>
            <p className={`mt-0.5 text-[11px] leading-5 ${theme.textSecondary}`}>
              {isRecordingActive
                ? 'انتقل بحرية إلى البيع POS أو المخزون أو العملاء — سيستمر التسجيل في الشريط السفلي.'
                : 'شغّل المسجل وسجّل الطلبات أو المصروفات، وتابع عملك في أي شاشة دون انقطاع، ثم عد هنا للاستماع وإدخال البيانات.'}
            </p>
          </div>

          {isRecordingActive && (
            <p className="font-mono text-2xl font-black tabular-nums text-[#7A1D1D] dark:text-red-300">
              {formatDuration(elapsedSeconds)}
            </p>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-300 bg-red-50 p-2.5 text-right text-xs font-bold text-red-800 dark:border-red-800 dark:bg-red-950/60 dark:text-red-200"
            >
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">
            {!isRecordingActive ? (
              <button
                type="button"
                onClick={() => void startRecording()}
                className="inline-flex min-h-[46px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl bg-[#0B3D2E] px-5 py-2.5 text-xs font-black text-[#F5D989] shadow-md hover:brightness-110 active:scale-[0.98] transition"
              >
                <Mic className="h-4 w-4" />
                <span>بدء التسجيل الصوتي الآن</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={status === 'saving'}
                  onClick={status === 'recording' ? pauseRecording : resumeRecording}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#C9A961] bg-white px-4 text-xs font-bold text-[#0B3D2E] dark:bg-[#14231D] dark:text-[#F5D989]"
                >
                  {status === 'recording' ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  <span>{status === 'recording' ? 'إيقاف مؤقت' : 'استئناف'}</span>
                </button>
                <button
                  type="button"
                  disabled={status === 'saving'}
                  onClick={() => void stopAndSaveRecording()}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#7A1D1D] px-4 text-xs font-black text-white shadow-sm hover:brightness-110 disabled:opacity-60"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>إيقاف وحفظ التسجيل</span>
                </button>
              </>
            )}
          </div>
        </section>

        {/* Manual Note Form (Fallback / Quick Text Note) */}
        {showManualForm && (
          <form onSubmit={(e) => void handleManualSubmit(e)} className={`rounded-2xl border p-3.5 space-y-2.5 ${theme.cardBg}`}>
            <h3 className={`text-xs font-black ${theme.textPrimary}`}>إضافة ملاحظة نصية سريعة</h3>
            <input
              type="text"
              value={manualTitle}
              onChange={(e) => setManualTitle(e.target.value)}
              placeholder="عنوان مختصر (اختياري)"
              className={`w-full rounded-xl border p-2.5 text-xs outline-none focus:border-[#C9A961] ${theme.inputBg}`}
            />
            <textarea
              rows={2}
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              placeholder="مثال: فاتورة كهرباء 5000 أو طلب العميل أحمد 2 حليب"
              className={`w-full rounded-xl border p-2.5 text-xs outline-none focus:border-[#C9A961] ${theme.inputBg}`}
              required
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="flex-1 min-h-[40px] rounded-xl bg-[#0B3D2E] text-xs font-bold text-[#F5D989]"
              >
                حفظ الملاحظة
              </button>
              <button
                type="button"
                onClick={() => setShowManualForm(false)}
                className={`min-h-[40px] rounded-xl border px-3 text-xs font-bold ${theme.borderColor} ${theme.textPrimary}`}
              >
                إلغاء
              </button>
            </div>
          </form>
        )}

        {/* Filter Segmented Control */}
        <div
          role="tablist"
          aria-label="تصفية التسجيلات الصوتية"
          className={`grid grid-cols-3 gap-1 rounded-xl p-1 ${
            isDarkMode ? 'bg-white/5' : 'bg-black/5'
          }`}
        >
          {(
            [
              ['all', `الكل (${notes.length})`],
              ['pending', `قيد المراجعة (${pendingCount})`],
              ['completed', `تم الإدخال (${notes.length - pendingCount})`],
            ] as const
          ).map(([id, label]) => {
            const active = filter === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(id)}
                className={`min-h-[36px] rounded-lg px-2 py-1 text-[11px] font-bold transition whitespace-nowrap ${
                  active
                    ? 'bg-[#0B3D2E] text-[#F5D989] shadow-sm'
                    : isDarkMode
                      ? 'text-gray-300 hover:bg-white/5'
                      : 'text-gray-700 hover:bg-white/70'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Notes List */}
        {filteredNotes.length === 0 ? (
          <div className={`rounded-2xl border p-6 text-center space-y-1.5 ${theme.cardBg}`}>
            <Mic className={`mx-auto h-7 w-7 ${theme.textMuted}`} />
            <p className={`text-xs font-bold ${theme.textPrimary}`}>
              {notes.length === 0
                ? 'لا توجد تسجيلات صوتية محفوظة بعد'
                : 'لا توجد تسجيلات في هذا التصنيف حالياً'}
            </p>
            <p className={`text-[11px] ${theme.textSecondary}`}>
              {notes.length === 0
                ? 'اضغط على «بدء التسجيل الصوتي الآن» لتسجيل طلبات الزبائن وحفظها محلياً دون إنترنت.'
                : 'جرّب اختيار «الكل» لعرض جميع التسجيلات المحفوظة.'}
            </p>
          </div>
        ) : (
          <div className="space-y-3 pb-3">
            {filteredNotes.map((note) => (
              <VoiceNoteCard
                key={note.id}
                note={note}
                isDarkMode={isDarkMode}
                products={products}
                customers={customers}
                onUpdate={updateNoteDetails}
                onToggleDone={toggleNoteCompleted}
                onDelete={removeNote}
                onNavigate={(screen) => onNavigate(screen)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
