/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Main Hub Screen for Baqalaty Pro Smart Voice Ledger (دفتر التسجيلات الصوتية الذكي).
 * Designed for fast one-handed grocery shop usage: prominent 1-tap "تسجيل جديد" button,
 * live pending counter, category filters, recordings library with expandable drafts,
 * quick manual-text entry for environments without a mic/Whisper binary, and direct
 * access to AI Models Manager and Voice Settings.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Mic,
  FilePlus2,
  Clock,
  Cpu,
  Settings2,
  Play,
  Trash2,
  ChevronDown,
  ChevronUp,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Edit3,
  FolderOpen,
  Brain,
} from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { formatCurrency } from '../../../utils/pureLogic.ts';
import {
  buildAutoRecordingTitle,
  deleteVoiceRecording,
  getVoiceDrafts,
  getVoicePendingCount,
  getVoiceRecordings,
  getVoiceSettings,
  migrateLegacyNativeRecordings,
  subscribeVoiceLedger,
  updateVoiceRecordingCategory,
  upsertVoiceRecording,
} from '../../../services/voiceLedgerStore.ts';
import { formatBytesAr, formatDurationAr } from '../../../services/voiceAiEngine.ts';
import {
  VOICE_CATEGORY_LABELS_AR,
  VOICE_DRAFT_STATUS_AR,
  VOICE_OPERATION_LABELS_AR,
  type VoiceDraft,
  type VoiceRecording,
  type VoiceRecordingCategory,
} from '../../../types/voiceLedger.ts';
import { VoiceRecorderModal } from './VoiceRecorderModal.tsx';
import { VoiceTranscriptModal } from './VoiceTranscriptModal.tsx';
import { VoiceDraftEditorModal } from './VoiceDraftEditorModal.tsx';
import { VoiceModelsModal } from './VoiceModelsModal.tsx';
import { VoiceSettingsModal } from './VoiceSettingsModal.tsx';
import { VoiceMemoryModal } from './VoiceMemoryModal.tsx';
import { VoiceCleanupModal } from './VoiceCleanupModal.tsx';
import {
  evaluateAudioCleanupPolicy,
  getUnresolvedUnknownTermsCount,
  subscribeVoiceMemory,
} from '../../../services/voiceStoreMemory.ts';

interface VoiceLedgerScreenProps {
  storeId: number;
  initialPanel?: 'models' | 'settings' | 'pending';
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
}

const DRAFT_BADGE_STYLE: Record<VoiceDraft['status'], string> = {
  new: 'bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200',
  needs_review: 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200',
  editing: 'bg-sky-100 text-sky-800 dark:bg-sky-900/50 dark:text-sky-200',
  needs_data: 'bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-200',
  conflict: 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200',
  ready: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200',
  approved: 'bg-[#0B3D2E] text-[#f5e3b3]',
  cancelled: 'bg-gray-200 text-gray-600 dark:bg-slate-700 dark:text-slate-300',
};

export const VoiceLedgerScreen: React.FC<VoiceLedgerScreenProps> = ({
  storeId,
  initialPanel,
  onNavigate,
}) => {
  const { theme, isDarkMode } = useTheme();
  const [recordings, setRecordings] = useState<VoiceRecording[]>([]);
  const [drafts, setDrafts] = useState<VoiceDraft[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'pending' | VoiceRecordingCategory>(
    initialPanel === 'pending' ? 'pending' : 'all',
  );
  const [expandedRecId, setExpandedRecId] = useState<string | null>(null);
  const [toastAr, setToastAr] = useState<string | null>(null);

  const [isRecorderOpen, setIsRecorderOpen] = useState(false);
  const [transcriptTarget, setTranscriptTarget] = useState<VoiceRecording | null>(null);
  const [draftTarget, setDraftTarget] = useState<VoiceDraft | null>(null);
  const [isModelsOpen, setIsModelsOpen] = useState(initialPanel === 'models');
  const [isSettingsOpen, setIsSettingsOpen] = useState(initialPanel === 'settings');
  const [isMemoryOpen, setIsMemoryOpen] = useState(false);
  const [isCleanupOpen, setIsCleanupOpen] = useState(false);
  const [unknownCount, setUnknownCount] = useState(0);
  const [confirmDeleteRec, setConfirmDeleteRec] = useState<VoiceRecording | null>(null);

  const refresh = () => {
    setRecordings(getVoiceRecordings(storeId));
    setDrafts(getVoiceDrafts(storeId));
    setPendingCount(getVoicePendingCount(storeId));
    setUnknownCount(getUnresolvedUnknownTermsCount(storeId));
  };

  useEffect(() => {
    refresh();
    migrateLegacyNativeRecordings(storeId).then((res) => {
      if (res.migratedCount > 0) {
        refresh();
        showToast(`تم ترحيل ${res.migratedCount} تسجيل قديم بأمان إلى مجلد الموسيقى العام بعد التحقق من SHA-256.`);
      }
    });
    const unsubLedger = subscribeVoiceLedger(refresh);
    const unsubMem = subscribeVoiceMemory(() => setUnknownCount(getUnresolvedUnknownTermsCount(storeId)));
    return () => {
      unsubLedger();
      unsubMem();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);

  const cleanupReport = useMemo(
    () => evaluateAudioCleanupPolicy(recordings),
    [recordings],
  );

  const showToast = (msg: string) => {
    setToastAr(msg);
    window.setTimeout(() => {
      setToastAr((prev) => (prev === msg ? null : prev));
    }, 4000);
  };

  const filteredRecordings = useMemo(() => {
    if (categoryFilter === 'all') return recordings;
    if (categoryFilter === 'pending') {
      return recordings.filter((r) => r.pending_review_count > 0 || r.draft_count === 0);
    }
    return recordings.filter((r) => r.category === categoryFilter);
  }, [recordings, categoryFilter]);

  const handleCreateManualNote = () => {
    const now = new Date();
    const settings = getVoiceSettings(storeId);
    const rec: VoiceRecording = {
      id: `vrec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      store_id: storeId,
      title: buildAutoRecordingTitle(storeId, now),
      date: now.toISOString().slice(0, 10),
      started_at: now.toISOString(),
      ended_at: now.toISOString(),
      duration_ms: 0,
      file_size_bytes: 0,
      file_path: '',
      mime_type: 'text/plain',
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
    const saved = upsertVoiceRecording(rec);
    setExpandedRecId(saved.id);
    setTranscriptTarget(saved);
  };

  const handleDeleteRec = async (rec: VoiceRecording) => {
    const res = await deleteVoiceRecording(storeId, rec.id);
    setConfirmDeleteRec(null);
    if (res.keptApprovedDrafts > 0) {
      showToast(`تم حذف التسجيل الصوتي مع الإبقاء على ${res.keptApprovedDrafts} سجل محاسبي معتمد دون أي تأثير.`);
    } else {
      showToast('تم حذف التسجيل الصوتي ومسوداته غير المعتمدة.');
    }
  };

  return (
    <div className={`min-h-full pb-24 ${theme.screenBg}`} dir="rtl">
      {/* Header */}
      <div className="bg-[#0B3D2E] text-white px-4 pt-3 pb-4 rounded-b-3xl shadow-md">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="rounded-xl bg-white/10 p-2 hover:bg-white/20 shrink-0"
              aria-label="الرجوع للرئيسية"
            >
              <ArrowRight className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm font-extrabold truncate">دفتر التسجيلات الصوتية الذكي</h1>
              <p className="text-[10px] text-white/75 truncate">
                سجّل بحرية • راجع كل عملية • لا يُعتمد أي قيد تلقائياً
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setIsMemoryOpen(true)}
              className="relative rounded-xl bg-white/10 p-2 hover:bg-white/20"
              title="ذاكرة المساعد الذكي"
              aria-label="ذاكرة المساعد الذكي"
            >
              <Brain className="h-4 w-4 text-[#C9A961]" />
              {unknownCount > 0 && (
                <span className="absolute -top-1 -left-1 min-w-[16px] h-[16px] rounded-full bg-amber-500 text-[#0B3D2E] text-[9px] font-extrabold flex items-center justify-center px-1">
                  {unknownCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setIsModelsOpen(true)}
              className="rounded-xl bg-white/10 p-2 hover:bg-white/20"
              title="إدارة نماذج الذكاء الاصطناعي"
              aria-label="إدارة نماذج الذكاء الاصطناعي"
            >
              <Cpu className="h-4 w-4 text-[#C9A961]" />
            </button>
            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              className="rounded-xl bg-white/10 p-2 hover:bg-white/20"
              title="إعدادات التسجيل"
              aria-label="إعدادات التسجيل"
            >
              <Settings2 className="h-4 w-4 text-[#C9A961]" />
            </button>
          </div>
        </div>

        {/* Primary 1-tap actions */}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setIsRecorderOpen(true)}
            className="min-h-[48px] rounded-xl bg-[#C9A961] hover:bg-[#d4b66f] text-[#0B3D2E] font-extrabold text-xs flex items-center justify-center gap-2 shadow-sm active:scale-[0.99] transition"
          >
            <Mic className="h-4 w-4" />
            <span>تسجيل جديد</span>
          </button>
          <button
            type="button"
            onClick={handleCreateManualNote}
            className="min-h-[48px] rounded-xl bg-white/12 hover:bg-white/20 border border-white/20 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition"
          >
            <FilePlus2 className="h-4 w-4 text-[#C9A961]" />
            <span>إدخال نص للتحليل</span>
          </button>
        </div>
      </div>

      <div className="p-3 space-y-3">
        {/* Toast feedback */}
        {toastAr && (
          <div
            role="status"
            className="rounded-xl border border-emerald-500/50 bg-emerald-50 dark:bg-emerald-950/50 px-3 py-2.5 text-xs font-bold text-emerald-900 dark:text-emerald-100 flex items-center gap-2 shadow-sm"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{toastAr}</span>
          </div>
        )}

        {/* Quick bar for Smart Memory & Eligible Cleanup */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setIsMemoryOpen(true)}
            className={`flex-1 min-h-[36px] rounded-xl border px-3 text-[11px] font-bold flex items-center justify-center gap-1.5 ${theme.secondaryBox}`}
          >
            <Brain className="h-3.5 w-3.5 text-[#C9A961]" />
            <span>ذاكرة المساعد</span>
            {unknownCount > 0 && (
              <span className="rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 px-1.5 py-0.5 text-[9px]">
                {unknownCount} غير مفهومة
              </span>
            )}
          </button>
          {cleanupReport.eligibleForDeletion.length > 0 && (
            <button
              type="button"
              onClick={() => setIsCleanupOpen(true)}
              className="min-h-[36px] rounded-xl border border-amber-500/60 bg-amber-50/70 dark:bg-amber-950/35 px-3 text-[11px] font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5 shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>تنظيف ({cleanupReport.eligibleForDeletion.length})</span>
            </button>
          )}
        </div>

        {/* Filter chips */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`shrink-0 rounded-full px-3 py-1.5 text-[11px] font-bold border transition ${categoryFilter === 'all' ? 'bg-[#0B3D2E] text-white border-[#0B3D2E]' : theme.secondaryBox}`}
          >
            الكل ({recordings.length})
          </button>
          <button
            type="button"
            onClick={() => setCategoryFilter('pending')}
            className={`shrink-0 rounded-full px-3 py-1.5 text-[11px] font-bold border flex items-center gap-1.5 transition ${categoryFilter === 'pending' ? 'bg-amber-600 text-white border-amber-600' : 'border-amber-400/60 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'}`}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>المعلقة ({pendingCount})</span>
          </button>
          {(Object.keys(VOICE_CATEGORY_LABELS_AR) as VoiceRecordingCategory[]).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`shrink-0 rounded-full px-3 py-1.5 text-[11px] font-bold border transition ${categoryFilter === cat ? 'bg-[#0B3D2E] text-white border-[#0B3D2E]' : theme.secondaryBox}`}
            >
              {VOICE_CATEGORY_LABELS_AR[cat]}
            </button>
          ))}
        </div>

        {/* Recordings list */}
        {filteredRecordings.length === 0 ? (
          <div className={`rounded-2xl border border-dashed p-6 text-center space-y-2 ${theme.secondaryBox}`}>
            <FolderOpen className="h-10 w-10 mx-auto text-[#C9A961] opacity-80" />
            <p className="text-xs font-bold">لا توجد تسجيلات في هذا التصنيف حالياً</p>
            <p className={`text-[11px] leading-relaxed ${theme.textMuted}`}>
              اضغط «تسجيل جديد» لحفظ صوتك فوراً دون إدخال بيانات مسبقة، أو «إدخال نص للتحليل» لتجربة استخراج عدة عمليات من جملة واحدة.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredRecordings.map((rec) => {
              const recDrafts = drafts.filter((d) => d.recording_id === rec.id);
              const isExpanded = expandedRecId === rec.id || recDrafts.some((d) => d.status !== 'approved' && d.status !== 'cancelled');
              const transcriptPreview = (rec.edited_transcript || rec.original_transcript || '').trim();

              return (
                <div key={rec.id} className={`rounded-2xl border overflow-hidden shadow-xs ${theme.cardBg}`}>
                  <div className="p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-xs font-extrabold truncate">{rec.title}</h3>
                        <p className={`text-[10px] font-mono mt-0.5 ${theme.textMuted}`}>
                          {rec.date}
                          {rec.duration_ms > 0 ? ` • ${formatDurationAr(rec.duration_ms)}` : ''}
                          {rec.file_size_bytes > 0 ? ` • ${formatBytesAr(rec.file_size_bytes)}` : ''}
                        </p>
                      </div>
                      <select
                        value={rec.category}
                        onChange={(e) => updateVoiceRecordingCategory(storeId, rec.id, e.target.value as VoiceRecordingCategory)}
                        aria-label="تصنيف التسجيل"
                        className={`rounded-lg border px-2 py-1 text-[10px] font-bold ${theme.inputBg}`}
                      >
                        {(Object.keys(VOICE_CATEGORY_LABELS_AR) as VoiceRecordingCategory[]).map((cat) => (
                          <option key={cat} value={cat}>{VOICE_CATEGORY_LABELS_AR[cat]}</option>
                        ))}
                      </select>
                    </div>

                    {transcriptPreview && (
                      <div className={`rounded-lg px-2.5 py-1.5 overflow-hidden ${isDarkMode ? 'bg-slate-900/50' : 'bg-gray-50'}`}>
                        <p className="text-[11px] leading-snug line-clamp-2">{transcriptPreview}</p>
                      </div>
                    )}

                    {/* Counters */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                      <span className="rounded-full bg-gray-100 dark:bg-slate-800 px-2 py-0.5">
                        المسودات: {recDrafts.length}
                      </span>
                      {rec.pending_review_count > 0 && (
                        <span className="rounded-full bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 px-2 py-0.5">
                          بانتظار المراجعة: {rec.pending_review_count}
                        </span>
                      )}
                      {rec.approved_count > 0 && (
                        <span className="rounded-full bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200 px-2 py-0.5">
                          معتمدة: {rec.approved_count}
                        </span>
                      )}
                    </div>

                    {/* Recording action bar */}
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => setTranscriptTarget(rec)}
                        className="flex-1 min-h-[36px] rounded-xl bg-[#0B3D2E] hover:bg-[#0e4d3a] text-white text-[11px] font-bold flex items-center justify-center gap-1.5"
                      >
                        {rec.has_web_audio || (rec.file_path && !rec.file_path.startsWith('idb:')) ? (
                          <Play className="h-3.5 w-3.5 text-[#C9A961]" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5 text-[#C9A961]" />
                        )}
                        <span>{transcriptPreview ? 'النص وإعادة التحليل' : 'تشغيل / تحليل'}</span>
                      </button>

                      {recDrafts.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setExpandedRecId(expandedRecId === rec.id ? null : rec.id)}
                          className="min-h-[36px] rounded-xl border px-2.5 text-[11px] font-bold flex items-center gap-1"
                          aria-label="عرض المسودات"
                        >
                          {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setConfirmDeleteRec(rec)}
                        className="min-h-[36px] rounded-xl border border-red-400/50 px-2.5 text-red-600 dark:text-red-400"
                        aria-label="حذف التسجيل"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Nested independent drafts */}
                  {isExpanded && recDrafts.length > 0 && (
                    <div className={`border-t p-2.5 space-y-2 ${isDarkMode ? 'bg-slate-900/35 border-slate-700' : 'bg-emerald-50/35 border-emerald-100'}`}>
                      {recDrafts.map((d, i) => {
                        const errCount = d.validation_issues.filter((x) => x.severity === 'error').length;
                        return (
                          <div key={d.id} className={`rounded-xl border p-2.5 space-y-1.5 ${theme.cardBg}`}>
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-mono text-[10px] opacity-60">#{i + 1}</span>
                                <span className="text-xs font-extrabold truncate">
                                  {VOICE_OPERATION_LABELS_AR[d.operation_type]}
                                  {d.product_name_matched ? ` — ${d.product_name_matched}` : d.product_name_raw ? ` — ${d.product_name_raw}` : ''}
                                </span>
                              </div>
                              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-bold ${DRAFT_BADGE_STYLE[d.status]}`}>
                                {VOICE_DRAFT_STATUS_AR[d.status]}
                              </span>
                            </div>

                            <div className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] ${theme.textMuted}`}>
                              {d.customer_name_matched && <span>العميل: <strong>{d.customer_name_matched}</strong></span>}
                              {!d.customer_name_matched && d.customer_name_raw && (
                                <span className="text-amber-700 dark:text-amber-300 font-bold">
                                  ذُكر: {d.customer_name_raw}
                                </span>
                              )}
                              {d.quantity !== null && <span>الكمية: <strong className="font-mono">{d.quantity}</strong> {d.unit}</span>}
                              {d.operation_type !== 'note' && (
                                <span>الإجمالي: <strong className="font-mono text-[#0B3D2E] dark:text-[#C9A961]">{formatCurrency(d.total_amount)}</strong></span>
                              )}
                              {d.operation_type !== 'note' && <span>{d.payment_method}</span>}
                            </div>

                            {errCount > 0 && d.status !== 'approved' && d.status !== 'cancelled' && (
                              <p className="text-[10px] font-bold text-red-700 dark:text-red-300 flex items-center gap-1">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>{d.validation_issues.find((x) => x.severity === 'error')?.message_ar}</span>
                              </p>
                            )}

                            <button
                              type="button"
                              onClick={() => setDraftTarget(d)}
                              className="w-full min-h-[34px] rounded-lg border border-[#C9A961]/60 bg-amber-50/50 dark:bg-amber-950/20 text-[11px] font-bold flex items-center justify-center gap-1.5"
                            >
                              <Edit3 className="h-3.5 w-3.5 text-[#C9A961]" />
                              <span>{d.status === 'approved' ? 'عرض التفاصيل والسجل' : 'مراجعة وتعديل واعتماد'}</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Delete Recording Confirmation */}
      {confirmDeleteRec && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4" dir="rtl" role="dialog" aria-modal="true">
          <div className={`w-full max-w-xs rounded-2xl border p-4 space-y-3 shadow-2xl ${theme.cardBg}`}>
            <h3 className="text-sm font-extrabold text-red-700 dark:text-red-300">تأكيد حذف التسجيل</h3>
            <p className="text-xs leading-relaxed">
              هل تريد حذف «{confirmDeleteRec.title}»؟ سيتم حذف الصوت والمسودات غير المعتمدة فقط.
              {confirmDeleteRec.approved_count > 0 && (
                <strong className="block mt-1 text-emerald-700 dark:text-emerald-300">
                  لن تُحذف أو تُعدّل السجلات المحاسبية المعتمدة ({confirmDeleteRec.approved_count}).
                </strong>
              )}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleDeleteRec(confirmDeleteRec)}
                className="min-h-[42px] rounded-xl bg-red-600 text-xs font-bold text-white"
              >
                نعم، حذف
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteRec(null)}
                className="min-h-[42px] rounded-xl border text-xs font-bold"
              >
                تراجع
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modals */}
      <VoiceRecorderModal
        storeId={storeId}
        isOpen={isRecorderOpen}
        onClose={() => setIsRecorderOpen(false)}
        onSaved={(rec, nextAction) => {
          setIsRecorderOpen(false);
          refresh();
          setExpandedRecId(rec.id);
          if (nextAction === 'transcribe') {
            setTranscriptTarget(rec);
          } else {
            showToast('تم حفظ التسجيل لوقت لاحق في دفتر الصوت.');
          }
        }}
      />

      <VoiceTranscriptModal
        storeId={storeId}
        recording={transcriptTarget}
        onClose={() => setTranscriptTarget(null)}
        onUpdated={(msg) => {
          refresh();
          if (transcriptTarget) setExpandedRecId(transcriptTarget.id);
          showToast(msg);
        }}
      />

      <VoiceDraftEditorModal
        storeId={storeId}
        draft={draftTarget}
        onClose={() => setDraftTarget(null)}
        onChanged={(msg) => {
          refresh();
          showToast(msg);
        }}
      />

      <VoiceModelsModal isOpen={isModelsOpen} onClose={() => setIsModelsOpen(false)} />
      <VoiceSettingsModal storeId={storeId} isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
      <VoiceMemoryModal
        storeId={storeId}
        isOpen={isMemoryOpen}
        onClose={() => setIsMemoryOpen(false)}
        onNotice={(msg) => showToast(msg)}
      />
      <VoiceCleanupModal
        storeId={storeId}
        isOpen={isCleanupOpen}
        recordings={recordings}
        onClose={() => setIsCleanupOpen(false)}
        onCleaned={(msg) => {
          refresh();
          showToast(msg);
        }}
      />
    </div>
  );
};
