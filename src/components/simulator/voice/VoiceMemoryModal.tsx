/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * «ذاكرة المساعد الذكي» Management Screen / Modal (Section 22 of spec).
 * All 7 sections strictly isolated to the active storeId:
 * 1. قاموس منتجاتي
 * 2. قاموس العملاء
 * 3. قاموس الموردين
 * 4. مصطلحاتي التجارية (+ اختيار اللهجة/المنطقة الاختيارية)
 * 5. الكلمات غير المفهومة (+ زر «علّمني هذا المصطلح»)
 * 6. سجل التعلم
 * 7. إعادة ضبط الذاكرة (مع تحذير واضح دون مساس ببيانات المتجر)
 */

import React, { useEffect, useState } from 'react';
import {
  X,
  Brain,
  Plus,
  Trash2,
  CheckCircle2,
  RotateCcw,
  AlertTriangle,
  BookOpenCheck,
  XCircle,
} from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext.tsx';
import {
  YEMENI_REGION_LABELS_AR,
  getLexiconStats,
  type YemeniRegion,
} from '../../../data/yemeniCommercialLexicon.ts';
import {
  VOICE_MEMORY_CONFIDENCE_AR,
  deleteCustomTerm,
  deleteCustomerAlias,
  deleteProductAlias,
  deleteSupplierAlias,
  deleteUnknownTerm,
  loadStoreVoiceMemory,
  resetStoreVoiceMemory,
  setCustomTermConfidence,
  setProductAliasConfidence,
  setStorePreferredRegion,
  subscribeVoiceMemory,
  type VoiceMemoryConfidence,
  type VoiceStoreMemory,
} from '../../../services/voiceStoreMemory.ts';
import { VoiceTeachTermModal, type TeachTargetType } from './VoiceTeachTermModal.tsx';

interface VoiceMemoryModalProps {
  storeId: number;
  isOpen: boolean;
  onClose: () => void;
  onNotice?: (messageAr: string) => void;
}

type MemoryTab =
  | 'products'
  | 'customers'
  | 'suppliers'
  | 'terms'
  | 'unknown'
  | 'log'
  | 'reset';

const CONF_BADGE: Record<VoiceMemoryConfidence, string> = {
  new: 'bg-gray-200 text-gray-800 dark:bg-slate-700 dark:text-slate-200',
  suggested: 'bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200',
  first_confirm: 'bg-sky-100 text-sky-800 dark:bg-sky-900/50 dark:text-sky-200',
  repeated_confirm: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200',
  manual_confirmed: 'bg-[#0B3D2E] text-[#f5e3b3]',
  rejected: 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200',
  corrected: 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200',
};

export const VoiceMemoryModal: React.FC<VoiceMemoryModalProps> = ({
  storeId,
  isOpen,
  onClose,
  onNotice,
}) => {
  const { theme } = useTheme();
  const [tab, setTab] = useState<MemoryTab>('products');
  const [mem, setMem] = useState<VoiceStoreMemory>(() => loadStoreVoiceMemory(storeId));
  const [teachOpen, setTeachOpen] = useState(false);
  const [teachTerm, setTeachTerm] = useState('');
  const [teachTarget, setTeachTarget] = useState<TeachTargetType>('product');
  const [confirmReset, setConfirmReset] = useState(false);
  const [localMsg, setLocalMsg] = useState<string | null>(null);

  const reload = () => setMem(loadStoreVoiceMemory(storeId));

  useEffect(() => {
    if (!isOpen) return;
    reload();
    return subscribeVoiceMemory(reload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, isOpen]);

  if (!isOpen) return null;

  const lexStats = getLexiconStats();
  const unresolvedUnknown = mem.unknown_terms.filter((u) => !u.resolved);

  const notify = (msg: string) => {
    setLocalMsg(msg);
    onNotice?.(msg);
    window.setTimeout(() => setLocalMsg((p) => (p === msg ? null : p)), 3500);
  };

  const openTeach = (target: TeachTargetType, term = '') => {
    setTeachTarget(target);
    setTeachTerm(term);
    setTeachOpen(true);
  };

  const tabs: Array<{ id: MemoryTab; label: string; count?: number }> = [
    { id: 'products', label: 'منتجاتي', count: mem.product_aliases.length },
    { id: 'customers', label: 'العملاء', count: mem.customer_aliases.length },
    { id: 'suppliers', label: 'الموردون', count: mem.supplier_aliases.length },
    { id: 'terms', label: 'مصطلحاتي', count: mem.custom_terms.length },
    { id: 'unknown', label: 'غير مفهومة', count: unresolvedUnknown.length },
    { id: 'log', label: 'سجل التعلم', count: mem.learning_log.length },
    { id: 'reset', label: 'إعادة الضبط' },
  ];

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2.5"
        role="dialog"
        aria-modal="true"
        aria-label="ذاكرة المساعد الذكي"
        dir="rtl"
      >
        <div className={`w-full max-w-md max-h-[92vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden ${theme.cardBg}`}>
          {/* Header */}
          <div className="flex items-center justify-between bg-[#0B3D2E] px-4 py-3 text-white shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Brain className="h-5 w-5 text-[#C9A961] shrink-0" />
              <div className="min-w-0">
                <h2 className="text-sm font-extrabold truncate">ذاكرة المساعد الذكي</h2>
                <p className="text-[10px] text-white/75 truncate">
                  ذاكرة معزولة للمتجر #{storeId} • القاموس اليمني: {lexStats.salesPhrases + lexStats.purchasePhrases + lexStats.debtCollectionPhrases + lexStats.expenseWithdrawalDepositPhrases} عبارة و{lexStats.units} وحدة
                </p>
              </div>
            </div>
            <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-white/80 hover:bg-white/15" aria-label="إغلاق">
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Tabs */}
          <div className={`flex items-center gap-1 overflow-x-auto px-3 py-2 border-b shrink-0 no-scrollbar ${theme.borderColor}`}>
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => { setTab(t.id); setConfirmReset(false); }}
                className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold border transition ${
                  tab === t.id
                    ? (t.id === 'reset' ? 'bg-red-600 text-white border-red-600' : 'bg-[#0B3D2E] text-white border-[#0B3D2E]')
                    : theme.secondaryBox
                }`}
              >
                {t.label}{typeof t.count === 'number' && t.count > 0 ? ` (${t.count})` : ''}
              </button>
            ))}
          </div>

          {/* Body */}
          <div className="p-3.5 space-y-3 overflow-y-auto flex-1 text-xs">
            {localMsg && (
              <div className="rounded-xl border border-emerald-500/50 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-[11px] font-bold text-emerald-800 dark:text-emerald-200 flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{localMsg}</span>
              </div>
            )}

            {/* 1. قاموس منتجاتي */}
            {tab === 'products' && (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => openTeach('product')}
                  className="w-full min-h-[38px] rounded-xl bg-[#0B3D2E] text-white font-bold text-[11px] flex items-center justify-center gap-1.5"
                >
                  <Plus className="h-4 w-4 text-[#C9A961]" />
                  <span>إضافة اسم بديل أو معامل تحويل لمنتج</span>
                </button>
                {mem.product_aliases.length === 0 ? (
                  <p className={`text-center py-6 text-[11px] ${theme.textMuted}`}>
                    لا توجد أسماء بديلة محفوظة للمنتجات بعد. علّم المساعد أسماء مثل «الزيت الأزرق» أو «الكرتون = 12 حبة».
                  </p>
                ) : mem.product_aliases.map((a) => (
                  <div key={a.id} className={`rounded-xl border p-2.5 space-y-1.5 ${theme.secondaryBox}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-extrabold text-xs">«{a.alias}» ← {a.product_name_snapshot}</p>
                        {a.unit_rule && (
                          <p className={`text-[10px] font-mono ${theme.textMuted}`}>
                            1 {a.unit_rule.unit_name} = {a.unit_rule.factor_to_base} {a.unit_rule.base_unit_name || 'وحدة'}
                          </p>
                        )}
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-bold ${CONF_BADGE[a.confidence]}`}>
                        {VOICE_MEMORY_CONFIDENCE_AR[a.confidence]}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {a.confidence !== 'manual_confirmed' && (
                        <button
                          type="button"
                          onClick={() => { setProductAliasConfidence(storeId, a.id, 'manual_confirmed'); notify('تم تأكيد المصطلح يدوياً.'); }}
                          className="rounded-lg bg-emerald-600 text-white px-2 py-1 text-[10px] font-bold flex items-center gap-1"
                        >
                          <CheckCircle2 className="h-3 w-3" /> تأكيد
                        </button>
                      )}
                      {a.confidence !== 'rejected' && (
                        <button
                          type="button"
                          onClick={() => { setProductAliasConfidence(storeId, a.id, 'rejected'); notify('تم رفض المصطلح ولن يُستخدم تلقائياً.'); }}
                          className="rounded-lg border border-amber-400/60 px-2 py-1 text-[10px] font-bold flex items-center gap-1"
                        >
                          <XCircle className="h-3 w-3" /> رفض
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => { deleteProductAlias(storeId, a.id); notify('تم حذف الاسم البديل.'); }}
                        className="ms-auto rounded-lg border border-red-400/50 text-red-600 dark:text-red-400 px-2 py-1 text-[10px] font-bold flex items-center gap-1"
                      >
                        <Trash2 className="h-3 w-3" /> حذف
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* 2. قاموس العملاء */}
            {tab === 'customers' && (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => openTeach('customer')}
                  className="w-full min-h-[38px] rounded-xl bg-[#0B3D2E] text-white font-bold text-[11px] flex items-center justify-center gap-1.5"
                >
                  <Plus className="h-4 w-4 text-[#C9A961]" />
                  <span>ربط لقب أو اسم مختصر بعميل</span>
                </button>
                {mem.customer_aliases.length === 0 ? (
                  <p className={`text-center py-6 text-[11px] ${theme.textMuted}`}>
                    لا توجد ألقاب عملاء محفوظة بعد. مثال: ربط «أبو محمد» بالعميل المسجل «أحمد صالح».
                  </p>
                ) : mem.customer_aliases.map((a) => (
                  <div key={a.id} className={`rounded-xl border p-2.5 flex items-center justify-between gap-2 ${theme.secondaryBox}`}>
                    <div className="min-w-0">
                      <p className="font-extrabold text-xs">«{a.alias}» ← {a.customer_name_snapshot}</p>
                      <span className={`inline-block mt-1 rounded-full px-2 py-0.5 text-[9px] font-bold ${CONF_BADGE[a.confidence]}`}>
                        {VOICE_MEMORY_CONFIDENCE_AR[a.confidence]}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => { deleteCustomerAlias(storeId, a.id); notify('تم حذف لقب العميل.'); }}
                      className="rounded-lg border border-red-400/50 text-red-600 dark:text-red-400 p-1.5"
                      aria-label="حذف"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* 3. قاموس الموردين */}
            {tab === 'suppliers' && (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => openTeach('supplier')}
                  className="w-full min-h-[38px] rounded-xl bg-[#0B3D2E] text-white font-bold text-[11px] flex items-center justify-center gap-1.5"
                >
                  <Plus className="h-4 w-4 text-[#C9A961]" />
                  <span>إضافة مورد أو لقب مورد</span>
                </button>
                {mem.supplier_aliases.length === 0 ? (
                  <p className={`text-center py-6 text-[11px] ${theme.textMuted}`}>
                    لا توجد أسماء موردين محفوظة في ذاكرة الصوت بعد. مثال: «التاجر أبو علي».
                  </p>
                ) : mem.supplier_aliases.map((a) => (
                  <div key={a.id} className={`rounded-xl border p-2.5 flex items-center justify-between gap-2 ${theme.secondaryBox}`}>
                    <div className="min-w-0">
                      <p className="font-extrabold text-xs">«{a.alias}» ← {a.supplier_name_snapshot}</p>
                      <span className={`inline-block mt-1 rounded-full px-2 py-0.5 text-[9px] font-bold ${CONF_BADGE[a.confidence]}`}>
                        {VOICE_MEMORY_CONFIDENCE_AR[a.confidence]}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => { deleteSupplierAlias(storeId, a.id); notify('تم حذف المورد البديل.'); }}
                      className="rounded-lg border border-red-400/50 text-red-600 dark:text-red-400 p-1.5"
                      aria-label="حذف"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* 4. مصطلحاتي التجارية */}
            {tab === 'terms' && (
              <div className="space-y-2.5">
                <div className={`rounded-xl border p-2.5 space-y-1.5 ${theme.secondaryBox}`}>
                  <label className="text-[11px] font-bold">اللهجة / المحافظة (اختياري — عامل مساعد فقط):</label>
                  <select
                    value={mem.preferred_region || ''}
                    onChange={(e) => {
                      const val = (e.target.value || null) as YemeniRegion | null;
                      setStorePreferredRegion(storeId, val);
                      notify('تم تحديث تفضيل اللهجة الاختياري.');
                    }}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-[11px] ${theme.inputBg}`}
                  >
                    <option value="">— غير محدد (افتراضي عام لجميع مناطق اليمن) —</option>
                    {(Object.keys(YEMENI_REGION_LABELS_AR) as YemeniRegion[]).map((r) => (
                      <option key={r} value={r}>{YEMENI_REGION_LABELS_AR[r]}</option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => openTeach('term')}
                  className="w-full min-h-[38px] rounded-xl bg-[#0B3D2E] text-white font-bold text-[11px] flex items-center justify-center gap-1.5"
                >
                  <Plus className="h-4 w-4 text-[#C9A961]" />
                  <span>إضافة مصطلح تجاري خاص</span>
                </button>

                {mem.custom_terms.length === 0 ? (
                  <p className={`text-center py-5 text-[11px] ${theme.textMuted}`}>
                    لا توجد مصطلحات خاصة مضافة بعد.
                  </p>
                ) : mem.custom_terms.map((ct) => (
                  <div key={ct.id} className={`rounded-xl border p-2.5 space-y-1.5 ${theme.secondaryBox}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-extrabold text-xs">«{ct.term}»</p>
                        <p className={`text-[11px] ${theme.textMuted}`}>{ct.meaning_ar}</p>
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-bold ${CONF_BADGE[ct.confidence]}`}>
                        {VOICE_MEMORY_CONFIDENCE_AR[ct.confidence]}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {ct.confidence !== 'manual_confirmed' && (
                        <button
                          type="button"
                          onClick={() => { setCustomTermConfidence(storeId, ct.id, 'manual_confirmed'); notify('تم تأكيد المصطلح.'); }}
                          className="rounded-lg bg-emerald-600 text-white px-2 py-1 text-[10px] font-bold"
                        >
                          تأكيد
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => { deleteCustomTerm(storeId, ct.id); notify('تم حذف المصطلح.'); }}
                        className="ms-auto rounded-lg border border-red-400/50 text-red-600 dark:text-red-400 px-2 py-1 text-[10px] font-bold"
                      >
                        حذف
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* 5. الكلمات غير المفهومة */}
            {tab === 'unknown' && (
              <div className="space-y-2">
                {unresolvedUnknown.length === 0 ? (
                  <p className={`text-center py-6 text-[11px] ${theme.textMuted}`}>
                    لا توجد كلمات غير مفهومة بانتظار التعليم حالياً.
                  </p>
                ) : unresolvedUnknown.map((u) => (
                  <div key={u.id} className={`rounded-xl border p-2.5 space-y-1.5 ${theme.secondaryBox}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-extrabold text-xs">«{u.term}»</span>
                      <span className="text-[10px] font-mono opacity-70">تكرر {u.occurrences}×</span>
                    </div>
                    {u.sample_snippet && (
                      <p className={`text-[10px] line-clamp-2 ${theme.textMuted}`}>{u.sample_snippet}</p>
                    )}
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => openTeach('product', u.term)}
                        className="flex-1 rounded-lg bg-[#C9A961] text-[#0B3D2E] py-1.5 text-[10px] font-extrabold flex items-center justify-center gap-1"
                      >
                        <BookOpenCheck className="h-3.5 w-3.5" />
                        <span>علّمني هذا المصطلح</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => { deleteUnknownTerm(storeId, u.id); notify('تم تجاهل الكلمة.'); }}
                        className="rounded-lg border px-2 py-1.5 text-[10px]"
                      >
                        تجاهل
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* 6. سجل التعلم */}
            {tab === 'log' && (
              <div className="space-y-1.5">
                {mem.learning_log.length === 0 ? (
                  <p className={`text-center py-6 text-[11px] ${theme.textMuted}`}>
                    سجل التعلم فارغ بعد.
                  </p>
                ) : mem.learning_log.map((entry) => (
                  <div key={entry.id} className={`rounded-xl border p-2.5 space-y-0.5 ${theme.secondaryBox}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[11px]">{entry.term}</span>
                      <span className="text-[9px] font-mono opacity-65">{entry.created_at.slice(0, 10)}</span>
                    </div>
                    <p className={`text-[10px] ${theme.textMuted}`}>{entry.meaning_ar}</p>
                    <p className="text-[9px] opacity-75">
                      المصدر: {entry.source} • مؤكد يدوياً: {entry.manually_confirmed ? 'نعم' : 'لا'} • صُحّح لاحقاً: {entry.corrected_later ? 'نعم' : 'لا'}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {/* 7. إعادة ضبط الذاكرة */}
            {tab === 'reset' && (
              <div className="rounded-2xl border border-red-400/60 bg-red-50/70 dark:bg-red-950/35 p-4 space-y-3">
                <div className="flex items-center gap-2 text-red-700 dark:text-red-300 font-extrabold text-xs">
                  <AlertTriangle className="h-5 w-5 shrink-0" />
                  <span>إعادة ضبط ذاكرة المساعد لهذا المتجر</span>
                </div>
                <p className="text-[11px] leading-relaxed">
                  سيؤدي هذا الإجراء إلى مسح الأسماء البديلة وقواعد التحويل والمصطلحات المتعلمة وسجل التعلم للمتجر #{storeId} فقط.
                  <strong className="block mt-1 text-emerald-800 dark:text-emerald-300">
                    لن تُحذف أي منتجات أو عملاء أو موردين أو مبيعات أو ديون أو تسجيلات صوتية!
                  </strong>
                </p>
                {!confirmReset ? (
                  <button
                    type="button"
                    onClick={() => setConfirmReset(true)}
                    className="w-full min-h-[42px] rounded-xl bg-red-600 text-white font-bold text-xs flex items-center justify-center gap-1.5"
                  >
                    <RotateCcw className="h-4 w-4" />
                    <span>إعادة ضبط الذاكرة فقط</span>
                  </button>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        resetStoreVoiceMemory(storeId);
                        setConfirmReset(false);
                        notify('تمت إعادة ضبط ذاكرة المساعد الذكي لهذا المتجر فقط بأمان.');
                      }}
                      className="min-h-[42px] rounded-xl bg-red-700 text-white font-bold text-xs"
                    >
                      تأكيد المسح النهائي
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmReset(false)}
                      className="min-h-[42px] rounded-xl border font-bold text-xs"
                    >
                      تراجع
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <VoiceTeachTermModal
        storeId={storeId}
        isOpen={teachOpen}
        initialTerm={teachTerm}
        initialTarget={teachTarget}
        onClose={() => setTeachOpen(false)}
        onSaved={(msg) => {
          reload();
          notify(msg);
        }}
      />
    </>
  );
};
