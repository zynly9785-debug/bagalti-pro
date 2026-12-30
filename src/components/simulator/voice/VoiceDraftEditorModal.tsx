/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Complete editable Draft Review & Atomic Approval modal.
 * Every single field is editable (zero locked fields for unapproved drafts).
 * Totals recalculate live via Baqalaty Pro's deterministic accounting math engine.
 * Inventory, sales, debts, and expenses are NEVER touched until explicit user approval.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  CheckCircle2,
  AlertTriangle,
  Save,
  Trash2,
  History,
  Quote,
  ShieldCheck,
  BookOpenCheck,
} from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { db } from '../../../db/sqlite-simulation.ts';
import { formatCurrency } from '../../../utils/pureLogic.ts';
import {
  calculateVoiceDraftTotals,
  validateVoiceDraft,
} from '../../../utils/voiceAccountingMath.ts';
import {
  approveVoiceDraftAtomically,
  cancelVoiceDraft,
  getVoiceAuditLog,
  updateVoiceDraftFields,
} from '../../../services/voiceLedgerStore.ts';
import {
  VOICE_DRAFT_STATUS_AR,
  VOICE_FIELD_CONFIDENCE_AR,
  VOICE_OPERATION_LABELS_AR,
  VOICE_OPERATION_SUBTYPE_AR,
  type VoiceDraft,
  type VoiceFieldConfidence,
  type VoiceOperationType,
} from '../../../types/voiceLedger.ts';
import { learnFromDraftCorrection } from '../../../services/voiceStoreMemory.ts';
import { VoiceTeachTermModal, type TeachTargetType } from './VoiceTeachTermModal.tsx';
import type { PaymentMethod, PaymentSplit } from '../../../types/index.ts';

interface VoiceDraftEditorModalProps {
  storeId: number;
  draft: VoiceDraft | null;
  onClose: () => void;
  onChanged: (messageAr: string) => void;
}

const CONFIDENCE_STYLE: Record<VoiceFieldConfidence, string> = {
  confirmed: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200',
  likely: 'bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200',
  unknown: 'bg-gray-200 text-gray-700 dark:bg-slate-700 dark:text-slate-200',
  needs_review: 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200',
};

const PAYMENT_METHODS: PaymentMethod[] = ['نقداً', 'آجل', 'شبكة', 'تحويل بنكي', 'دفع مختلط'];

export const VoiceDraftEditorModal: React.FC<VoiceDraftEditorModalProps> = ({
  storeId,
  draft,
  onClose,
  onChanged,
}) => {
  const { theme, isDarkMode } = useTheme();
  const [form, setForm] = useState<VoiceDraft | null>(null);
  const [errorAr, setErrorAr] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [showAudit, setShowAudit] = useState(false);
  const [saveToMemory, setSaveToMemory] = useState(true);
  const [teachOpen, setTeachOpen] = useState(false);
  const [teachTerm, setTeachTerm] = useState('');
  const [teachTarget, setTeachTarget] = useState<TeachTargetType>('product');

  const products = useMemo(() => db.getProducts(storeId).filter((p) => p.is_active === 1), [storeId, draft?.id]);
  const customers = useMemo(() => db.getCustomers(storeId), [storeId, draft?.id]);

  useEffect(() => {
    if (draft) {
      setForm({ ...draft });
      setErrorAr(null);
      setApproving(false);
      setConfirmApprove(false);
      setConfirmCancel(false);
      setShowAudit(false);
    }
  }, [draft]);

  const auditEntries = useMemo(
    () => (draft && showAudit ? getVoiceAuditLog(storeId, draft.recording_id, draft.id) : []),
    [storeId, draft, showAudit],
  );

  const liveEval = useMemo(() => {
    if (!form) return null;
    const prefs = db.getSharedPreferences();
    const totals = calculateVoiceDraftTotals(form);
    const merged: VoiceDraft = { ...form, ...totals };
    const validation = validateVoiceDraft(merged, {
      products,
      customers,
      allowNegativeStock: Boolean(prefs.pos_allow_negative_stock),
      blockCreditOverLimit: prefs.customer_block_credit_over_limit !== false,
    });
    return { totals, validation, merged };
  }, [form, products, customers]);

  if (!draft || !form || !liveEval) return null;

  const isLocked = draft.status === 'approved' || draft.status === 'cancelled';

  const patch = (updates: Partial<VoiceDraft>) => {
    if (isLocked) return;
    setErrorAr(null);
    setConfirmApprove(false);
    setForm((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...updates };
      if (updates.payment_method === 'دفع مختلط' && (!next.payment_splits || !next.payment_splits.length)) {
        const half = Math.round(next.total_amount / 2);
        next.payment_splits = [
          { method: 'نقداً', amount: half },
          { method: 'آجل', amount: Math.max(0, next.total_amount - half) },
        ];
        next.paid_amount = half;
      }
      if (updates.payment_method === 'نقداً' || updates.payment_method === 'شبكة' || updates.payment_method === 'تحويل بنكي') {
        const t = calculateVoiceDraftTotals(next);
        next.paid_amount = t.total_amount;
      }
      if (updates.payment_method === 'آجل' && updates.paid_amount === undefined) {
        next.paid_amount = 0;
      }
      return next;
    });
  };

  const updateSplit = (index: number, nextSplit: Partial<PaymentSplit>) => {
    if (!form || isLocked) return;
    const current = [...(form.payment_splits || [])];
    current[index] = { ...current[index], ...nextSplit };
    const nonCreditPaid = current
      .filter((s) => s.method !== 'آجل')
      .reduce((acc, s) => acc + (Number(s.amount) || 0), 0);
    patch({ payment_splits: current, paid_amount: nonCreditPaid });
  };

  const ConfidenceChip: React.FC<{ field: keyof VoiceDraft['field_confidence'] }> = ({ field }) => {
    const level = draft.field_confidence?.[field];
    if (!level) return null;
    return (
      <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold ${CONFIDENCE_STYLE[level]}`}>
        {VOICE_FIELD_CONFIDENCE_AR[level]}
      </span>
    );
  };

  const maybeLearnCorrections = (confidence: 'first_confirm' | 'manual_confirmed') => {
    if (!saveToMemory) return;
    learnFromDraftCorrection(storeId, {
      rawProduct: form.product_name_raw && form.product_id && form.product_id !== draft.product_id ? form.product_name_raw : undefined,
      productId: form.product_id,
      productName: form.product_name_matched || products.find((p) => p.id === form.product_id)?.name,
      rawCustomer: form.customer_name_raw && form.customer_id && form.customer_id !== draft.customer_id ? form.customer_name_raw : undefined,
      customerId: form.customer_id,
      customerName: form.customer_name_matched || customers.find((c) => c.id === form.customer_id)?.name,
      rawSupplier: form.supplier_name && form.supplier_name !== draft.supplier_name ? form.supplier_name : undefined,
      supplierName: form.supplier_name || undefined,
      confidence,
    });
  };

  const handleSaveDraft = () => {
    setErrorAr(null);
    try {
      const updated = updateVoiceDraftFields(storeId, draft.id, {
        operation_type: form.operation_type,
        customer_id: form.customer_id,
        supplier_name: form.supplier_name,
        product_id: form.product_id,
        quantity: form.quantity,
        unit: form.unit,
        unit_price: form.unit_price,
        cost_price: form.cost_price,
        discount_amount: form.discount_amount,
        paid_amount: liveEval.totals.paid_amount,
        total_amount: liveEval.totals.total_amount,
        payment_method: form.payment_method,
        payment_splits: form.payment_method === 'دفع مختلط' ? form.payment_splits : undefined,
        category: form.category,
        description: form.description,
        date: form.date,
        notes: form.notes,
        unresolved_fields: [],
      });
      maybeLearnCorrections('first_confirm');
      setForm(updated);
      onChanged('تم حفظ التعديلات على المسودة فقط — لم تُسجل أي حركة محاسبية بعد.');
    } catch (err) {
      setErrorAr(err instanceof Error ? err.message : 'تعذر حفظ المسودة.');
    }
  };

  const handleApprove = async () => {
    if (approving || isLocked) return;
    setErrorAr(null);
    setApproving(true);
    try {
      updateVoiceDraftFields(storeId, draft.id, {
        operation_type: form.operation_type,
        customer_id: form.customer_id,
        supplier_name: form.supplier_name,
        product_id: form.product_id,
        quantity: form.quantity,
        unit: form.unit,
        unit_price: form.unit_price,
        cost_price: form.cost_price,
        discount_amount: form.discount_amount,
        paid_amount: liveEval.totals.paid_amount,
        total_amount: liveEval.totals.total_amount,
        payment_method: form.payment_method,
        payment_splits: form.payment_method === 'دفع مختلط' ? form.payment_splits : undefined,
        category: form.category,
        description: form.description,
        date: form.date,
        notes: form.notes,
        unresolved_fields: [],
      });
      const res = await approveVoiceDraftAtomically(storeId, draft.id);
      maybeLearnCorrections('manual_confirmed');
      onChanged(res.messageAr);
      onClose();
    } catch (err) {
      setErrorAr(err instanceof Error ? err.message : 'تعذر اعتماد العملية.');
      setConfirmApprove(false);
    } finally {
      setApproving(false);
    }
  };

  const handleCancelDraft = () => {
    try {
      cancelVoiceDraft(storeId, draft.id);
      onChanged('تم إلغاء المسودة دون التأثير على الحسابات.');
      onClose();
    } catch (err) {
      setErrorAr(err instanceof Error ? err.message : 'تعذر إلغاء المسودة.');
    }
  };

  const showProductFields = form.operation_type === 'sale' || form.operation_type === 'purchase';
  const showCustomerField = form.operation_type === 'sale' || form.operation_type === 'debt' || form.operation_type === 'collection';
  const showSupplierField = form.operation_type === 'purchase';
  const showDirectAmount = form.operation_type === 'debt' || form.operation_type === 'collection' || form.operation_type === 'expense' || form.operation_type === 'withdrawal';

  const errorIssues = liveEval.validation.issues.filter((i) => i.severity === 'error');
  const warnIssues = liveEval.validation.issues.filter((i) => i.severity === 'warning');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-2.5"
      role="dialog"
      aria-modal="true"
      aria-label="مراجعة وتعديل مسودة العملية"
      dir="rtl"
    >
      <div className={`w-full max-w-md max-h-[92vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden ${theme.cardBg}`}>
        {/* Header */}
        <div className="flex items-center justify-between bg-[#0B3D2E] px-4 py-3 text-white shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm font-bold flex items-center gap-2 flex-wrap">
              <span>مسودة: {form.operation_subtype ? VOICE_OPERATION_SUBTYPE_AR[form.operation_subtype] : VOICE_OPERATION_LABELS_AR[form.operation_type]}</span>
              <span className="rounded-full bg-[#C9A961]/25 px-2 py-0.5 text-[10px] text-[#f5e3b3]">
                {VOICE_DRAFT_STATUS_AR[isLocked ? draft.status : liveEval.validation.computedStatus]}
              </span>
            </h2>
            {draft.approved_record_id && (
              <p className="text-[10px] text-emerald-200 font-mono mt-0.5">
                مرتبطة بالسجل #{String(draft.approved_record_id)}
              </p>
            )}
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-white/80 hover:bg-white/15" aria-label="إغلاق">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-3.5 pb-5 space-y-3 overflow-y-auto flex-1 text-xs">
          {/* Source snippet */}
          <div className={`rounded-xl border p-2.5 text-[11px] flex items-start gap-2 ${isDarkMode ? 'bg-slate-900/50 border-slate-700' : 'bg-amber-50/60 border-[#C9A961]/40'}`}>
            <Quote className="h-4 w-4 shrink-0 text-[#C9A961] mt-0.5" />
            <div className="min-w-0">
              <p className="text-[10px] font-bold opacity-70">المقطع الأصلي من التسجيل:</p>
              <p className="leading-relaxed">{draft.source_snippet}</p>
            </div>
          </div>

          {draft.status === 'approved' && (
            <div className="rounded-xl border border-emerald-500/50 bg-emerald-50 dark:bg-emerald-950/40 p-2.5 text-[11px] font-bold text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>هذه المسودة معتمدة ومثبّتة في السجلات المحاسبية ولا يمكن تعديلها أو تكرارها.</span>
            </div>
          )}

          {errorAr && (
            <div role="alert" className="rounded-xl border border-red-400 bg-red-50 dark:bg-red-950/40 p-2.5 text-[11px] font-bold text-red-800 dark:text-red-200 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorAr}</span>
            </div>
          )}

          {/* Validation issues */}
          {!isLocked && (errorIssues.length > 0 || warnIssues.length > 0) && (
            <div className="space-y-1.5">
              {errorIssues.map((iss, idx) => (
                <div key={`err-${idx}`} className="rounded-lg border border-red-400/50 bg-red-50 dark:bg-red-950/35 px-2.5 py-1.5 text-[11px] text-red-800 dark:text-red-200 font-bold">
                  • {iss.message_ar}
                </div>
              ))}
              {warnIssues.map((iss, idx) => (
                <div key={`wrn-${idx}`} className="rounded-lg border border-amber-400/50 bg-amber-50 dark:bg-amber-950/35 px-2.5 py-1.5 text-[11px] text-amber-900 dark:text-amber-100">
                  • {iss.message_ar}
                </div>
              ))}
            </div>
          )}

          {/* Direct «علّمني هذا المصطلح» helper for detected unknown words */}
          {!isLocked && (draft.unknown_terms_detected?.length || 0) > 0 && (
            <div className="rounded-xl border border-[#C9A961]/60 bg-amber-50/60 dark:bg-amber-950/25 p-2.5 space-y-1.5">
              <p className="text-[10px] font-bold flex items-center gap-1">
                <BookOpenCheck className="h-3.5 w-3.5 text-[#C9A961]" />
                <span>مصطلحات لم يتأكد المساعد منها — علّمه معناها في متجرك:</span>
              </p>
              <div className="flex flex-wrap gap-1.5">
                {draft.unknown_terms_detected!.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      const isCust = form.customer_name_raw === t;
                      const isSup = form.supplier_name === t;
                      setTeachTarget(isCust ? 'customer' : isSup ? 'supplier' : 'product');
                      setTeachTerm(t);
                      setTeachOpen(true);
                    }}
                    className="rounded-full bg-[#C9A961] text-[#0B3D2E] px-2.5 py-1 text-[10px] font-extrabold"
                  >
                    علّمني «{t}»
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Per-product unit conversion info (when confirmed in memory/product) */}
          {form.applied_conversion_factor && form.original_unit && (
            <div className={`rounded-lg border px-2.5 py-1.5 text-[10px] font-mono ${theme.secondaryBox}`}>
              معامل التحويل المؤكد لهذا الصنف: 1 {form.original_unit} = {form.applied_conversion_factor} وحدة أساسية
            </div>
          )}

          {/* Operation type */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="font-bold">نوع العملية</label>
              <ConfidenceChip field="operation_type" />
            </div>
            <select
              disabled={isLocked}
              value={form.operation_type}
              onChange={(e) => patch({ operation_type: e.target.value as VoiceOperationType })}
              className={`w-full rounded-xl border px-3 py-2 text-xs disabled:opacity-60 ${theme.inputBg}`}
            >
              {(Object.keys(VOICE_OPERATION_LABELS_AR) as VoiceOperationType[]).map((op) => (
                <option key={op} value={op}>{VOICE_OPERATION_LABELS_AR[op]}</option>
              ))}
            </select>
          </div>

          {/* Customer picker + candidates */}
          {showCustomerField && (
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="font-bold">العميل {form.customer_name_raw && !form.customer_id ? `(ذُكر: "${form.customer_name_raw}")` : ''}</label>
                <ConfidenceChip field="customer" />
              </div>
              {form.customer_candidates.length > 0 && !isLocked && (
                <div className="flex flex-wrap gap-1.5 pb-1">
                  {form.customer_candidates.map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => patch({ customer_id: cand.id, customer_name_matched: cand.name })}
                      className={`rounded-full border px-2.5 py-1 text-[10px] font-bold transition ${form.customer_id === cand.id ? 'bg-[#0B3D2E] text-white border-[#0B3D2E]' : 'border-[#C9A961]/60 hover:bg-amber-50/60'}`}
                    >
                      {cand.name}
                    </button>
                  ))}
                </div>
              )}
              <select
                disabled={isLocked}
                value={form.customer_id ?? ''}
                onChange={(e) => {
                  const id = e.target.value ? Number(e.target.value) : null;
                  const found = customers.find((c) => c.id === id);
                  patch({ customer_id: id, customer_name_matched: found?.name || '' });
                }}
                className={`w-full rounded-xl border px-3 py-2 text-xs disabled:opacity-60 ${theme.inputBg}`}
              >
                <option value="">— عميل نقدي / غير محدد —</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.total_debt > 0 ? `(دين: ${formatCurrency(c.total_debt)})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Supplier field */}
          {showSupplierField && (
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="font-bold">المورد (اختياري)</label>
                <ConfidenceChip field="supplier" />
              </div>
              <input
                type="text"
                disabled={isLocked}
                value={form.supplier_name}
                onChange={(e) => patch({ supplier_name: e.target.value })}
                placeholder="اسم المورد إن وجد"
                className={`w-full rounded-xl border px-3 py-2 text-xs disabled:opacity-60 ${theme.inputBg}`}
              />
            </div>
          )}

          {/* Product picker + candidates */}
          {showProductFields && (
            <div className="space-y-2.5 rounded-xl border p-2.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="font-bold">الصنف {form.product_name_raw && !form.product_id ? `(ذُكر: "${form.product_name_raw}")` : ''}</label>
                  <ConfidenceChip field="product" />
                </div>
                {form.product_candidates.length > 0 && !isLocked && (
                  <div className="flex flex-wrap gap-1.5 pb-1">
                    {form.product_candidates.map((cand) => (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => {
                          const p = products.find((it) => it.id === cand.id);
                          patch({
                            product_id: cand.id,
                            product_name_matched: cand.name,
                            unit: form.unit || p?.unit_type || '',
                            unit_price: form.unit_price ?? (form.operation_type === 'purchase' ? p?.cost_price ?? null : p?.sale_price ?? null),
                          });
                        }}
                        className={`rounded-full border px-2.5 py-1 text-[10px] font-bold transition ${form.product_id === cand.id ? 'bg-[#0B3D2E] text-white border-[#0B3D2E]' : 'border-[#C9A961]/60 hover:bg-amber-50/60'}`}
                      >
                        {cand.name}
                      </button>
                    ))}
                  </div>
                )}
                <select
                  disabled={isLocked}
                  value={form.product_id ?? ''}
                  onChange={(e) => {
                    const id = e.target.value ? Number(e.target.value) : null;
                    const p = products.find((it) => it.id === id);
                    patch({
                      product_id: id,
                      product_name_matched: p?.name || '',
                      unit: p ? (form.unit || p.unit_type) : form.unit,
                      unit_price: p && (form.unit_price === null || form.unit_price === 0)
                        ? (form.operation_type === 'purchase' ? p.cost_price : p.sale_price)
                        : form.unit_price,
                      cost_price: p && form.operation_type === 'purchase' && (form.cost_price === null || form.cost_price === 0)
                        ? p.cost_price
                        : form.cost_price,
                    });
                  }}
                  className={`w-full rounded-xl border px-3 py-2 text-xs disabled:opacity-60 ${theme.inputBg}`}
                >
                  <option value="">— اختر الصنف من المخزون —</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} (متاح: {p.quantity} {p.unit_type} | بيع: {p.sale_price})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold">الكمية</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    disabled={isLocked}
                    value={form.quantity ?? ''}
                    onChange={(e) => patch({ quantity: e.target.value === '' ? null : Number(e.target.value) })}
                    className={`w-full rounded-xl border px-2.5 py-2 text-xs font-mono disabled:opacity-60 ${theme.inputBg}`}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold">الوحدة</label>
                  <input
                    type="text"
                    disabled={isLocked}
                    value={form.unit}
                    onChange={(e) => patch({ unit: e.target.value })}
                    placeholder="كرتون/كيس"
                    className={`w-full rounded-xl border px-2.5 py-2 text-xs disabled:opacity-60 ${theme.inputBg}`}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold">{form.operation_type === 'purchase' ? 'سعر الشراء' : 'سعر الوحدة'}</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    disabled={isLocked}
                    value={form.operation_type === 'purchase' ? (form.cost_price ?? form.unit_price ?? '') : (form.unit_price ?? '')}
                    onChange={(e) => {
                      const val = e.target.value === '' ? null : Number(e.target.value);
                      patch(form.operation_type === 'purchase' ? { cost_price: val, unit_price: val } : { unit_price: val });
                    }}
                    className={`w-full rounded-xl border px-2.5 py-2 text-xs font-mono disabled:opacity-60 ${theme.inputBg}`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold">الخصم</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    disabled={isLocked}
                    value={form.discount_amount || 0}
                    onChange={(e) => patch({ discount_amount: Math.max(0, Number(e.target.value) || 0) })}
                    className={`w-full rounded-xl border px-2.5 py-2 text-xs font-mono disabled:opacity-60 ${theme.inputBg}`}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold">المدفوع</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    disabled={isLocked || form.payment_method === 'دفع مختلط'}
                    value={liveEval.totals.paid_amount}
                    onChange={(e) => patch({ paid_amount: Math.max(0, Number(e.target.value) || 0) })}
                    className={`w-full rounded-xl border px-2.5 py-2 text-xs font-mono disabled:opacity-60 ${theme.inputBg}`}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Direct amount for debt/collection/expense/withdrawal */}
          {showDirectAmount && (
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="font-bold">المبلغ الإجمالي</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  disabled={isLocked}
                  value={form.total_amount || ''}
                  onChange={(e) => {
                    const amt = Math.max(0, Number(e.target.value) || 0);
                    patch({ total_amount: amt, paid_amount: form.operation_type === 'debt' ? 0 : amt });
                  }}
                  className={`w-full rounded-xl border px-3 py-2 text-xs font-mono disabled:opacity-60 ${theme.inputBg}`}
                />
              </div>
              <div className="space-y-1">
                <label className="font-bold">التصنيف / البند</label>
                <input
                  type="text"
                  disabled={isLocked}
                  value={form.category}
                  onChange={(e) => patch({ category: e.target.value })}
                  placeholder="مثال: مواصلات / كهرباء"
                  className={`w-full rounded-xl border px-3 py-2 text-xs disabled:opacity-60 ${theme.inputBg}`}
                />
              </div>
            </div>
          )}

          {/* Payment method */}
          {form.operation_type !== 'note' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="font-bold">طريقة الدفع</label>
                <ConfidenceChip field="payment_method" />
              </div>
              <select
                disabled={isLocked}
                value={form.payment_method}
                onChange={(e) => patch({ payment_method: e.target.value as PaymentMethod })}
                className={`w-full rounded-xl border px-3 py-2 text-xs disabled:opacity-60 ${theme.inputBg}`}
              >
                {PAYMENT_METHODS.map((pm) => (
                  <option key={pm} value={pm}>{pm}</option>
                ))}
              </select>

              {form.payment_method === 'دفع مختلط' && !isLocked && (
                <div className="rounded-xl border border-dashed p-2.5 space-y-2">
                  <p className="text-[11px] font-bold">تقسيم الدفع المختلط:</p>
                  {(form.payment_splits || []).map((sp, i) => (
                    <div key={i} className="grid grid-cols-2 gap-2">
                      <select
                        value={sp.method}
                        onChange={(e) => updateSplit(i, { method: e.target.value as PaymentSplit['method'] })}
                        className={`rounded-lg border px-2 py-1.5 text-[11px] ${theme.inputBg}`}
                      >
                        <option value="نقداً">نقداً</option>
                        <option value="شبكة">شبكة</option>
                        <option value="تحويل بنكي">تحويل بنكي</option>
                        <option value="آجل">آجل</option>
                      </select>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={sp.amount}
                        onChange={(e) => updateSplit(i, { amount: Math.max(0, Number(e.target.value) || 0) })}
                        className={`rounded-lg border px-2 py-1.5 text-[11px] font-mono ${theme.inputBg}`}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Description, date, notes */}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="font-bold">التاريخ</label>
              <input
                type="date"
                disabled={isLocked}
                value={form.date}
                onChange={(e) => patch({ date: e.target.value })}
                className={`w-full rounded-xl border px-2.5 py-2 text-xs font-mono disabled:opacity-60 ${theme.inputBg}`}
              />
            </div>
            <div className="space-y-1">
              <label className="font-bold">الوصف</label>
              <input
                type="text"
                disabled={isLocked}
                value={form.description}
                onChange={(e) => patch({ description: e.target.value })}
                className={`w-full rounded-xl border px-2.5 py-2 text-xs disabled:opacity-60 ${theme.inputBg}`}
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="font-bold">ملاحظات إضافية</label>
            <input
              type="text"
              disabled={isLocked}
              value={form.notes}
              onChange={(e) => patch({ notes: e.target.value })}
              placeholder="أي ملاحظة مرتبطة بهذه العملية"
              className={`w-full rounded-xl border px-3 py-2 text-xs disabled:opacity-60 ${theme.inputBg}`}
            />
          </div>

          {/* Live Financial Summary */}
          {form.operation_type !== 'note' && (
            <div className={`rounded-xl border p-3 grid grid-cols-3 gap-2 text-center ${isDarkMode ? 'bg-slate-900/60 border-emerald-700/40' : 'bg-emerald-50/70 border-emerald-200'}`}>
              <div>
                <p className={`text-[10px] ${theme.textMuted}`}>الإجمالي</p>
                <p className="font-mono text-xs font-extrabold text-[#0B3D2E] dark:text-[#C9A961]">
                  {formatCurrency(liveEval.totals.total_amount)}
                </p>
              </div>
              <div>
                <p className={`text-[10px] ${theme.textMuted}`}>المدفوع</p>
                <p className="font-mono text-xs font-extrabold text-emerald-700 dark:text-emerald-300">
                  {formatCurrency(liveEval.totals.paid_amount)}
                </p>
              </div>
              <div>
                <p className={`text-[10px] ${theme.textMuted}`}>المتبقي</p>
                <p className={`font-mono text-xs font-extrabold ${liveEval.totals.remaining_amount > 0 ? 'text-amber-700 dark:text-amber-300' : ''}`}>
                  {formatCurrency(liveEval.totals.remaining_amount)}
                </p>
              </div>
            </div>
          )}

          {/* Purchase accounting note */}
          {form.operation_type === 'purchase' && (
            <p className={`text-[10px] leading-relaxed ${theme.textMuted}`}>
              ملاحظة محاسبية: اعتماد الشراء يضيف الكمية للمخزون ويحدّث متوسط التكلفة تلقائياً دون تسجيله كمصروف تشغيلي (لمنع خصم التكلفة مرتين من صافي الربح).
            </p>
          )}

          {/* Audit log toggle */}
          <button
            type="button"
            onClick={() => setShowAudit((v) => !v)}
            className={`w-full rounded-lg border border-dashed py-1.5 text-[10px] font-bold flex items-center justify-center gap-1 ${theme.textMuted}`}
          >
            <History className="h-3.5 w-3.5" />
            <span>{showAudit ? 'إخفاء سجل التعديلات' : 'عرض سجل التعديلات والتدقيق'}</span>
          </button>

          {showAudit && (
            <div className={`rounded-xl border p-2.5 space-y-1.5 max-h-32 overflow-y-auto text-[10px] ${theme.secondaryBox}`}>
              {auditEntries.length === 0 ? (
                <p className={theme.textMuted}>لا توجد تعديلات مسجّلة على هذه المسودة بعد.</p>
              ) : (
                auditEntries.map((ev) => (
                  <div key={ev.id} className="border-b border-black/5 dark:border-white/5 pb-1 last:border-0">
                    <span className="font-bold">{ev.field}</span>: <span className="opacity-70">{ev.old_value}</span> ← <strong>{ev.new_value}</strong>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Approve confirmation banner */}
          {confirmApprove && (
            <div className="rounded-xl border border-[#C9A961] bg-amber-50 dark:bg-amber-950/40 p-3 space-y-2 text-xs">
              <p className="font-bold text-[#0B3D2E] dark:text-[#f5e3b3]">
                تأكيد اعتماد «{VOICE_OPERATION_LABELS_AR[form.operation_type]}» بمبلغ {formatCurrency(liveEval.totals.total_amount)}؟
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={approving}
                  onClick={handleApprove}
                  className="rounded-lg bg-[#0B3D2E] py-2 font-bold text-white disabled:opacity-50"
                >
                  {approving ? 'جارٍ الاعتماد...' : 'تأكيد الاعتماد النهائي'}
                </button>
                <button type="button" onClick={() => setConfirmApprove(false)} className="rounded-lg border py-2 font-bold">
                  تراجع
                </button>
              </div>
            </div>
          )}

          {/* Cancel confirmation banner */}
          {confirmCancel && (
            <div className="rounded-xl border border-red-400 bg-red-50 dark:bg-red-950/40 p-3 space-y-2 text-xs">
              <p className="font-bold text-red-800 dark:text-red-200">إلغاء هذه المسودة؟ لن تتأثر الحسابات.</p>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={handleCancelDraft} className="rounded-lg bg-red-600 py-2 font-bold text-white">
                  نعم، إلغاء
                </button>
                <button type="button" onClick={() => setConfirmCancel(false)} className="rounded-lg border py-2 font-bold">
                  تراجع
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        {!isLocked && (
          <div className={`p-3 border-t space-y-2 shrink-0 ${theme.borderColor}`}>
            <label className="flex items-center gap-2 text-[10px] font-bold cursor-pointer">
              <input
                type="checkbox"
                checked={saveToMemory}
                onChange={(e) => setSaveToMemory(e.target.checked)}
                className="accent-[#0B3D2E]"
              />
              <span>حفظ ربط المنتجات/العملاء/الموردين المصحّحة في ذاكرة متجري</span>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleSaveDraft}
                className="min-h-[42px] rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5"
              >
                <Save className="h-4 w-4" />
                <span>حفظ كمسودة</span>
              </button>
              <button
                type="button"
                disabled={!liveEval.validation.canApprove || approving}
                onClick={() => setConfirmApprove(true)}
                className="min-h-[42px] rounded-xl bg-[#0B3D2E] hover:bg-[#0e4d3a] text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-45"
              >
                <CheckCircle2 className="h-4 w-4 text-[#C9A961]" />
                <span>اعتماد العملية</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => setConfirmCancel(true)}
              className="w-full py-1.5 text-[11px] font-bold text-red-600 dark:text-red-400 flex items-center justify-center gap-1"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>إلغاء المسودة</span>
            </button>
          </div>
        )}
      </div>

      <VoiceTeachTermModal
        storeId={storeId}
        isOpen={teachOpen}
        initialTerm={teachTerm}
        initialTarget={teachTarget}
        onClose={() => setTeachOpen(false)}
        onSaved={(msg) => onChanged(msg)}
      />
    </div>
  );
};
