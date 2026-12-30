/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Settings modal for Smart Voice Ledger (إعدادات دفتر التسجيلات الصوتية).
 * Manual approval toggle is permanently LOCKED ON as a mandatory accounting safeguard.
 */

import React, { useEffect, useState } from 'react';
import { X, Settings2, Lock, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { getVoiceSettings, saveVoiceSettings } from '../../../services/voiceLedgerStore.ts';
import {
  VOICE_CATEGORY_LABELS_AR,
  type VoiceLedgerSettings,
  type VoiceRecordingCategory,
} from '../../../types/voiceLedger.ts';

interface VoiceSettingsModalProps {
  storeId: number;
  isOpen: boolean;
  onClose: () => void;
}

export const VoiceSettingsModal: React.FC<VoiceSettingsModalProps> = ({
  storeId,
  isOpen,
  onClose,
}) => {
  const { theme, isDarkMode } = useTheme();
  const [settings, setSettings] = useState<VoiceLedgerSettings>(() => getVoiceSettings(storeId));
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setSettings(getVoiceSettings(storeId));
      setSavedNotice(false);
    }
  }, [isOpen, storeId]);

  if (!isOpen) return null;

  const update = (patch: Partial<VoiceLedgerSettings>) => {
    const next = saveVoiceSettings(storeId, patch);
    setSettings(next);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1800);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="إعدادات دفتر التسجيلات الصوتية"
      dir="rtl"
    >
      <div className={`w-full max-w-md max-h-[90vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden ${theme.cardBg}`}>
        <div className="flex items-center justify-between bg-[#0B3D2E] px-4 py-3 text-white shrink-0">
          <div className="flex items-center gap-2">
            <Settings2 className="h-5 w-5 text-[#C9A961]" />
            <h2 className="text-sm font-bold">إعدادات دفتر التسجيلات الصوتية</h2>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-white/80 hover:bg-white/15" aria-label="إغلاق">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto flex-1 text-xs">
          {savedNotice && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/40 p-2 text-emerald-800 dark:text-emerald-200 font-bold flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4" />
              <span>تم حفظ الإعدادات</span>
            </div>
          )}

          {/* LOCKED mandatory manual approval invariant */}
          <div className={`rounded-xl border border-[#C9A961] p-3 space-y-1 ${isDarkMode ? 'bg-amber-950/25' : 'bg-amber-50/80'}`}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-bold text-[#0B3D2E] dark:text-[#C9A961]">
                <Lock className="h-4 w-4" />
                <span>الموافقة اليدوية قبل الاعتماد المحاسبي</span>
              </div>
              <input
                type="checkbox"
                checked
                disabled
                aria-label="الموافقة اليدوية مفعلة دائماً"
                className="h-4 w-4 accent-[#0B3D2E] opacity-75 cursor-not-allowed"
              />
            </div>
            <p className={`text-[10px] leading-relaxed ${theme.textMuted}`}>
              مفعّلة دائماً ولا يمكن تعطيلها لحماية المخزون والديون وصافي الأرباح من أي خطأ آلي.
            </p>
          </div>

          <div className="space-y-1">
            <label className="font-bold">جودة التسجيل الصوتي</label>
            <select
              value={settings.audio_quality}
              onChange={(e) => update({ audio_quality: e.target.value as VoiceLedgerSettings['audio_quality'] })}
              className={`w-full rounded-xl border px-3 py-2.5 text-xs ${theme.inputBg}`}
            >
              <option value="low">منخفضة (24kbps — أصغر حجماً)</option>
              <option value="medium">متوسطة (32kbps — متوازنة وموصى بها)</option>
              <option value="high">عالية (64kbps — أوضح مع الضوضاء)</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="font-bold">التصنيف الافتراضي للتسجيل الجديد</label>
            <select
              value={settings.default_category}
              onChange={(e) => update({ default_category: e.target.value as VoiceRecordingCategory })}
              className={`w-full rounded-xl border px-3 py-2.5 text-xs ${theme.inputBg}`}
            >
              {(Object.keys(VOICE_CATEGORY_LABELS_AR) as VoiceRecordingCategory[]).map((cat) => (
                <option key={cat} value={cat}>{VOICE_CATEGORY_LABELS_AR[cat]}</option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="font-bold">نمط تسمية التسجيلات تلقائياً</label>
            <select
              value={settings.naming_pattern}
              onChange={(e) => update({ naming_pattern: e.target.value as VoiceLedgerSettings['naming_pattern'] })}
              className={`w-full rounded-xl border px-3 py-2.5 text-xs ${theme.inputBg}`}
            >
              <option value="auto_datetime">بالتاريخ والوقت</option>
              <option value="auto_sequence">ترقيم متسلسل (#1، #2...)</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="font-bold">الحذف التلقائي للتسجيلات المعتمدة فقط</label>
            <select
              value={settings.auto_delete_approved_days === null ? 'never' : String(settings.auto_delete_approved_days)}
              onChange={(e) => update({
                auto_delete_approved_days: e.target.value === 'never' ? null : Number(e.target.value),
              })}
              className={`w-full rounded-xl border px-3 py-2.5 text-xs ${theme.inputBg}`}
            >
              <option value="never">عدم الحذف تلقائياً (موصى به)</option>
              <option value="7">بعد 7 أيام من الاعتماد</option>
              <option value="30">بعد 30 يوماً من الاعتماد</option>
              <option value="90">بعد 90 يوماً من الاعتماد</option>
            </select>
            <p className={`text-[10px] ${theme.textMuted}`}>
              ملاحظة أمان: التسجيلات غير المعالجة أو المعلّقة لا تُحذف تلقائياً أبداً.
            </p>
          </div>

          {/* Toggles */}
          <label className="flex items-center justify-between gap-2 rounded-xl border p-3 cursor-pointer">
            <span className="font-bold">استخراج عدة عمليات من التسجيل الواحد</span>
            <input
              type="checkbox"
              checked={settings.extract_multiple_operations}
              onChange={(e) => update({ extract_multiple_operations: e.target.checked })}
              className="h-4 w-4 accent-[#0B3D2E]"
            />
          </label>

          <label className="flex items-center justify-between gap-2 rounded-xl border p-3 cursor-pointer">
            <span className="font-bold">الاحتفاظ بالنص الأصلي بعد التعديل</span>
            <input
              type="checkbox"
              checked={settings.keep_original_transcript}
              onChange={(e) => update({ keep_original_transcript: e.target.checked })}
              className="h-4 w-4 accent-[#0B3D2E]"
            />
          </label>

          <label className="flex items-center justify-between gap-2 rounded-xl border p-3 cursor-pointer">
            <span className="font-bold">الاحتفاظ بالتسجيل الصوتي بعد اعتماد المسودات</span>
            <input
              type="checkbox"
              checked={settings.keep_audio_after_approval}
              onChange={(e) => update({ keep_audio_after_approval: e.target.checked })}
              className="h-4 w-4 accent-[#0B3D2E]"
            />
          </label>

          {/* Local storage warning */}
          <div className="rounded-xl border border-amber-400/50 bg-amber-50/70 dark:bg-amber-950/30 p-3 flex items-start gap-2 text-[11px] leading-relaxed">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
            <span>
              التسجيلات الصوتية تُحفظ محلياً داخل التطبيق فقط (ولا تُرفع إلى Google Drive تلقائياً للحفاظ على توافق النسخ الاحتياطي). قد يؤدي حذف التطبيق إلى فقدان الصوتيات غير المعتمدة.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
