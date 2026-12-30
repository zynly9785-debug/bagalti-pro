/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * «علّمني هذا المصطلح» modal.
 * Allows the merchant to teach any unknown or shorthand Yemeni term directly
 * into THIS store's isolated voice memory (never shared across stores).
 */

import React, { useEffect, useMemo, useState } from 'react';
import { X, BookOpenCheck, AlertTriangle } from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { db } from '../../../db/sqlite-simulation.ts';
import {
  YEMENI_REGION_LABELS_AR,
  type YemeniRegion,
} from '../../../data/yemeniCommercialLexicon.ts';
import {
  upsertCustomTerm,
  upsertCustomerAlias,
  upsertProductAlias,
  upsertSupplierAlias,
} from '../../../services/voiceStoreMemory.ts';
import {
  VOICE_OPERATION_LABELS_AR,
  type VoiceOperationType,
} from '../../../types/voiceLedger.ts';

export type TeachTargetType = 'product' | 'customer' | 'supplier' | 'term';

interface VoiceTeachTermModalProps {
  storeId: number;
  isOpen: boolean;
  initialTerm?: string;
  initialTarget?: TeachTargetType;
  onClose: () => void;
  onSaved: (messageAr: string) => void;
}

export const VoiceTeachTermModal: React.FC<VoiceTeachTermModalProps> = ({
  storeId,
  isOpen,
  initialTerm = '',
  initialTarget = 'product',
  onClose,
  onSaved,
}) => {
  const { theme } = useTheme();
  const [term, setTerm] = useState(initialTerm);
  const [targetType, setTargetType] = useState<TeachTargetType>(initialTarget);
  const [selectedProductId, setSelectedProductId] = useState<number | ''>('');
  const [unitName, setUnitName] = useState('');
  const [factorToBase, setFactorToBase] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | ''>('');
  const [supplierName, setSupplierName] = useState('');
  const [meaningAr, setMeaningAr] = useState('');
  const [opType, setOpType] = useState<VoiceOperationType | ''>('');
  const [region, setRegion] = useState<YemeniRegion | ''>('');
  const [errorAr, setErrorAr] = useState<string | null>(null);

  const products = useMemo(
    () => (isOpen ? db.getProducts(storeId).filter((p) => p.is_active === 1) : []),
    [storeId, isOpen],
  );
  const customers = useMemo(
    () => (isOpen ? db.getCustomers(storeId).filter((c) => c.status !== 'archived') : []),
    [storeId, isOpen],
  );

  useEffect(() => {
    if (isOpen) {
      setTerm(initialTerm);
      setTargetType(initialTarget);
      setSelectedProductId('');
      setUnitName('');
      setFactorToBase('');
      setSelectedCustomerId('');
      setSupplierName('');
      setMeaningAr('');
      setOpType('');
      setRegion('');
      setErrorAr(null);
    }
  }, [isOpen, initialTerm, initialTarget]);

  if (!isOpen) return null;

  const handleSave = () => {
    setErrorAr(null);
    const cleanTerm = term.trim();
    if (!cleanTerm) {
      setErrorAr('اكتب الكلمة أو المصطلح المراد تعليمه.');
      return;
    }

    try {
      if (targetType === 'product') {
        const prod = products.find((p) => p.id === Number(selectedProductId));
        if (!prod) {
          setErrorAr('اختر المنتج المسجل المرتبط بهذا المصطلح.');
          return;
        }
        const parsedFactor = factorToBase.trim() ? Number(factorToBase) : undefined;
        if (parsedFactor !== undefined && (!Number.isFinite(parsedFactor) || parsedFactor <= 0)) {
          setErrorAr('معامل التحويل يجب أن يكون رقماً أكبر من صفر.');
          return;
        }
        upsertProductAlias(storeId, {
          alias: cleanTerm,
          product_id: prod.id,
          product_name: prod.name,
          unit_name: unitName.trim() || undefined,
          factor_to_base: parsedFactor,
          base_unit_name: prod.unit_type,
          confidence: 'manual_confirmed',
          source: 'manual_teach',
        });
        onSaved(`تم حفظ «${cleanTerm}» مرتبطاً بالمنتج «${prod.name}» في ذاكرة متجرك.`);
      } else if (targetType === 'customer') {
        const cust = customers.find((c) => c.id === Number(selectedCustomerId));
        if (!cust) {
          setErrorAr('اختر العميل المسجل المرتبط بهذا اللقب.');
          return;
        }
        upsertCustomerAlias(storeId, {
          alias: cleanTerm,
          customer_id: cust.id,
          customer_name: cust.name,
          confidence: 'manual_confirmed',
          source: 'manual_teach',
        });
        onSaved(`تم ربط اللقب «${cleanTerm}» بالعميل «${cust.name}» في ذاكرة متجرك.`);
      } else if (targetType === 'supplier') {
        if (!supplierName.trim()) {
          setErrorAr('اكتب اسم المورد.');
          return;
        }
        upsertSupplierAlias(storeId, {
          alias: cleanTerm,
          supplier_name: supplierName.trim(),
          confidence: 'manual_confirmed',
          source: 'manual_teach',
        });
        onSaved(`تم حفظ «${cleanTerm}» كمورد باسم «${supplierName.trim()}».`);
      } else {
        if (!meaningAr.trim()) {
          setErrorAr('اكتب معنى هذا المصطلح التجاري.');
          return;
        }
        upsertCustomTerm(storeId, {
          term: cleanTerm,
          meaning_ar: meaningAr.trim(),
          operation_type: opType || null,
          region: region || null,
          confidence: 'manual_confirmed',
          source: 'manual_teach',
        });
        onSaved(`تم حفظ المصطلح التجاري «${cleanTerm}» في ذاكرة متجرك.`);
      }
      onClose();
    } catch (err) {
      setErrorAr(err instanceof Error ? err.message : 'تعذر حفظ المصطلح.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="علّمني هذا المصطلح"
      dir="rtl"
    >
      <div className={`w-full max-w-sm rounded-2xl border shadow-2xl overflow-hidden ${theme.cardBg}`}>
        <div className="flex items-center justify-between bg-[#0B3D2E] px-4 py-3 text-white">
          <div className="flex items-center gap-2">
            <BookOpenCheck className="h-4 w-4 text-[#C9A961]" />
            <h2 className="text-sm font-extrabold">علّمني هذا المصطلح</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-white/80 hover:bg-white/15"
            aria-label="إغلاق"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs">
          <p className={`text-[11px] leading-relaxed ${theme.textMuted}`}>
            يُحفظ هذا التعليم داخل ذاكرة متجرك فقط (لا يُشارك مع متاجر أخرى، ولا يغيّر أسعارك أو أرصدتك تلقائياً).
          </p>

          {errorAr && (
            <div role="alert" className="rounded-xl border border-red-400 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-[11px] font-bold text-red-800 dark:text-red-200 flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{errorAr}</span>
            </div>
          )}

          <div className="space-y-1">
            <label className="font-bold">الكلمة أو المصطلح كما تنطقه:</label>
            <input
              type="text"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder="مثال: الزيت الأزرق، شدة، أبو محمد"
              className={`w-full rounded-xl border px-3 py-2 text-xs ${theme.inputBg}`}
            />
          </div>

          <div className="space-y-1">
            <label className="font-bold">ماذا يقصد بهذا المصطلح في متجرك؟</label>
            <div className="grid grid-cols-2 gap-1.5">
              {([
                ['product', 'منتج / وحدة'],
                ['customer', 'عميل / لقب'],
                ['supplier', 'مورد / تاجر'],
                ['term', 'مصطلح تجاري'],
              ] as Array<[TeachTargetType, string]>).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTargetType(key)}
                  className={`min-h-[36px] rounded-xl border text-[11px] font-bold transition ${
                    targetType === key
                      ? 'bg-[#0B3D2E] text-white border-[#0B3D2E]'
                      : theme.secondaryBox
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {targetType === 'product' && (
            <div className="space-y-2 rounded-xl border p-2.5">
              <div className="space-y-1">
                <label className="text-[11px] font-bold">اختر المنتج المسجل:</label>
                <select
                  value={selectedProductId}
                  onChange={(e) => setSelectedProductId(e.target.value ? Number(e.target.value) : '')}
                  className={`w-full rounded-xl border px-2.5 py-2 text-xs ${theme.inputBg}`}
                >
                  <option value="">— اختر المنتج —</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.unit_type})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold">اسم الوحدة (اختياري)</label>
                  <input
                    type="text"
                    value={unitName}
                    onChange={(e) => setUnitName(e.target.value)}
                    placeholder="كرتون / شدة"
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-[11px] ${theme.inputBg}`}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold">كم حبة/وحدة أساسية؟</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={factorToBase}
                    onChange={(e) => setFactorToBase(e.target.value)}
                    placeholder="مثال: 12"
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-[11px] font-mono ${theme.inputBg}`}
                  />
                </div>
              </div>
            </div>
          )}

          {targetType === 'customer' && (
            <div className="space-y-1">
              <label className="text-[11px] font-bold">اختر العميل المسجل:</label>
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value ? Number(e.target.value) : '')}
                className={`w-full rounded-xl border px-2.5 py-2 text-xs ${theme.inputBg}`}
              >
                <option value="">— اختر العميل —</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          )}

          {targetType === 'supplier' && (
            <div className="space-y-1">
              <label className="text-[11px] font-bold">اسم المورد الرسمي:</label>
              <input
                type="text"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                placeholder="مثال: مؤسسة الصنعاني للجملة"
                className={`w-full rounded-xl border px-3 py-2 text-xs ${theme.inputBg}`}
              />
            </div>
          )}

          {targetType === 'term' && (
            <div className="space-y-2">
              <div className="space-y-1">
                <label className="text-[11px] font-bold">المعنى في متجرك:</label>
                <input
                  type="text"
                  value={meaningAr}
                  onChange={(e) => setMeaningAr(e.target.value)}
                  placeholder="مثال: تحصيل دين سابق / بيع آجل"
                  className={`w-full rounded-xl border px-3 py-2 text-xs ${theme.inputBg}`}
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold">نوع العملية (اختياري)</label>
                  <select
                    value={opType}
                    onChange={(e) => setOpType(e.target.value as VoiceOperationType | '')}
                    className={`w-full rounded-lg border px-2 py-1.5 text-[11px] ${theme.inputBg}`}
                  >
                    <option value="">— عام —</option>
                    {(Object.keys(VOICE_OPERATION_LABELS_AR) as VoiceOperationType[]).map((op) => (
                      <option key={op} value={op}>{VOICE_OPERATION_LABELS_AR[op]}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold">المنطقة (اختياري)</label>
                  <select
                    value={region}
                    onChange={(e) => setRegion(e.target.value as YemeniRegion | '')}
                    className={`w-full rounded-lg border px-2 py-1.5 text-[11px] ${theme.inputBg}`}
                  >
                    <option value="">— الكل —</option>
                    {(Object.keys(YEMENI_REGION_LABELS_AR) as YemeniRegion[]).map((r) => (
                      <option key={r} value={r}>{YEMENI_REGION_LABELS_AR[r]}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={handleSave}
              className="min-h-[42px] rounded-xl bg-[#0B3D2E] text-white font-bold text-xs"
            >
              حفظ في ذاكرة المتجر
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] rounded-xl border font-bold text-xs"
            >
              إلغاء
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
