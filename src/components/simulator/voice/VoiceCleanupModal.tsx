/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Eligible Audio Cleanup Modal (Section 32 of spec).
 * - Never auto-deletes approved audio files without explicit user approval.
 * - Never lists recordings that still have pending/unapproved drafts.
 * - Retains approved audio for 5 full days after approval.
 * - Deletes audio ONLY — preserves transcripts and all accounting records 100% intact.
 * - Reports local vs Google Drive deletion status honestly and independently.
 */

import React, { useMemo, useState } from 'react';
import { X, Trash2, ShieldCheck, AlertTriangle } from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { evaluateAudioCleanupPolicy } from '../../../services/voiceStoreMemory.ts';
import { deleteRecordingAudioOnly } from '../../../services/voiceLedgerStore.ts';
import { formatBytesAr } from '../../../services/voiceAiEngine.ts';
import type { VoiceRecording } from '../../../types/voiceLedger.ts';

interface VoiceCleanupModalProps {
  storeId: number;
  isOpen: boolean;
  recordings: VoiceRecording[];
  onClose: () => void;
  onCleaned: (messageAr: string) => void;
}

export const VoiceCleanupModal: React.FC<VoiceCleanupModalProps> = ({
  storeId,
  isOpen,
  recordings,
  onClose,
  onCleaned,
}) => {
  const { theme } = useTheme();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const report = useMemo(
    () => evaluateAudioCleanupPolicy(recordings),
    [recordings],
  );

  if (!isOpen) return null;

  const toggle = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleDeleteSelected = async () => {
    if (busy || selectedIds.length === 0) return;
    setBusy(true);
    let okLocal = 0;
    let failedLocal = 0;
    let driveIssues = 0;
    for (const id of selectedIds) {
      const res = await deleteRecordingAudioOnly(storeId, id);
      if (res.localDeleted) okLocal++;
      else failedLocal++;
      if (res.driveStatus === 'delete_failed') driveIssues++;
    }
    setBusy(false);
    setSelectedIds([]);
    const parts = [`تم حذف الصوت من الجهاز لـ ${okLocal} تسجيل مع بقاء جميع النصوص والعمليات المحاسبية.`];
    if (failedLocal > 0) parts.push(`تعذر حذف ${failedLocal} ملف محلياً.`);
    if (driveIssues > 0) parts.push(`تعذر حذف ${driveIssues} ملف من Google Drive (مستقل عن الحذف المحلي).`);
    onCleaned(parts.join(' '));
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="تنظيف التسجيلات الصوتية المعتمدة"
      dir="rtl"
    >
      <div className={`w-full max-w-sm max-h-[88vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden ${theme.cardBg}`}>
        <div className="flex items-center justify-between bg-[#0B3D2E] px-4 py-3 text-white shrink-0">
          <div className="flex items-center gap-2">
            <Trash2 className="h-4 w-4 text-[#C9A961]" />
            <h2 className="text-sm font-extrabold">تنظيف التسجيلات المؤهلة</h2>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-white/80 hover:bg-white/15" aria-label="إغلاق">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto flex-1 text-xs">
          <div className={`rounded-xl border p-2.5 text-[11px] flex items-start gap-2 ${theme.secondaryBox}`}>
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />
            <span>
              تُعرض هنا فقط التسجيلات المعتمدة بالكامل التي مضى عليها <strong>5 أيام كاملة</strong>. لا تُحذف أي ملفات تلقائياً، وتبقى النصوص والعمليات المحاسبية محفوظة تماماً.
            </span>
          </div>

          {report.protectedWithPendingDrafts > 0 && (
            <p className={`text-[10px] flex items-center gap-1 ${theme.textMuted}`}>
              <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
              <span>هناك {report.protectedWithPendingDrafts} تسجيل محمي من الحذف لوجود مسودات معلّقة.</span>
            </p>
          )}

          {report.eligibleForDeletion.length === 0 ? (
            <p className={`text-center py-6 text-[11px] ${theme.textMuted}`}>
              لا توجد تسجيلات صوتية معتمدة أتمّت مدة 5 أيام ومؤهلة للحذف حالياً.
            </p>
          ) : (
            <div className="space-y-2">
              {report.eligibleForDeletion.map((rec) => {
                const checked = selectedIds.includes(rec.id);
                return (
                  <label
                    key={rec.id}
                    className={`flex items-start gap-2.5 rounded-xl border p-2.5 cursor-pointer ${checked ? 'border-red-500 bg-red-50/40 dark:bg-red-950/25' : theme.secondaryBox}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(rec.id)}
                      className="mt-1 accent-red-600"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-bold truncate">{rec.title}</p>
                      <p className={`text-[10px] font-mono ${theme.textMuted}`}>
                        {rec.date} • {rec.approved_count} عملية معتمدة {rec.file_size_bytes > 0 ? `• ${formatBytesAr(rec.file_size_bytes)}` : ''}
                      </p>
                      <p className="text-[9px] opacity-75">
                        المسار المحلي: بقالتي برو/التسجيلات الصوتية/ • سحابة Drive: {rec.drive_audio_status === 'uploaded' ? 'مرفوع' : 'غير مرفوع'}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <div className={`p-3 border-t grid grid-cols-2 gap-2 shrink-0 ${theme.borderColor}`}>
          <button
            type="button"
            disabled={busy || selectedIds.length === 0}
            onClick={handleDeleteSelected}
            className="min-h-[42px] rounded-xl bg-red-600 text-white font-bold text-xs disabled:opacity-40"
          >
            {busy ? 'جارٍ الحذف...' : `حذف الصوت (${selectedIds.length})`}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] rounded-xl border font-bold text-xs"
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
};
