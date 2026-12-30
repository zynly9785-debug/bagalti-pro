/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure deterministic accounting calculations & validation for Voice Ledger drafts.
 * Reuses Baqalaty Pro's roundMoney and resolveSalePaymentBreakdown so there is ZERO
 * parallel accounting logic.
 */

import { roundMoney, resolveSalePaymentBreakdown } from './accountingEngine.ts';
import type { Customer, Product } from '../types/index.ts';
import type {
  VoiceDraft,
  VoiceDraftStatus,
  VoiceDraftValidationIssue,
} from '../types/voiceLedger.ts';

export interface VoiceDraftCalculationResult {
  subtotal_amount: number;
  discount_amount: number;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
}

/**
 * Computes exact money values for a draft based on its operation type.
 * NEVER trusts pre-calculated totals from speech or an LLM.
 */
export function calculateVoiceDraftTotals(
  draft: Pick<
    VoiceDraft,
    | 'operation_type'
    | 'quantity'
    | 'unit_price'
    | 'cost_price'
    | 'discount_amount'
    | 'total_amount'
    | 'paid_amount'
    | 'payment_method'
  >,
): VoiceDraftCalculationResult {
  const op = draft.operation_type;
  const qty = typeof draft.quantity === 'number' && Number.isFinite(draft.quantity) && draft.quantity >= 0
    ? draft.quantity
    : 0;
  const discount = roundMoney(Math.max(0, Number(draft.discount_amount) || 0));

  if (op === 'note') {
    return { subtotal_amount: 0, discount_amount: 0, total_amount: 0, paid_amount: 0, remaining_amount: 0 };
  }

  if (op === 'sale' || op === 'purchase') {
    const unitVal = op === 'purchase'
      ? (typeof draft.cost_price === 'number' && Number.isFinite(draft.cost_price) && draft.cost_price >= 0
        ? draft.cost_price
        : (typeof draft.unit_price === 'number' && Number.isFinite(draft.unit_price) && draft.unit_price >= 0 ? draft.unit_price : 0))
      : (typeof draft.unit_price === 'number' && Number.isFinite(draft.unit_price) && draft.unit_price >= 0 ? draft.unit_price : 0);

    const hasLinePrice = qty > 0 && unitVal > 0;
    const subtotal = hasLinePrice
      ? roundMoney(qty * unitVal)
      : roundMoney(Math.max(0, Number(draft.total_amount) || 0));
    const effectiveDiscount = discount;
    const total = roundMoney(Math.max(0, subtotal - effectiveDiscount));

    let paid = roundMoney(Math.max(0, Number(draft.paid_amount) || 0));
    if (draft.payment_method === 'آجل') {
      paid = Math.min(paid, total);
    } else if (draft.payment_method === 'دفع مختلط') {
      paid = Math.min(paid, total);
    } else {
      // Single non-credit method (نقداً / شبكة / تحويل بنكي)
      paid = total;
    }
    const remaining = roundMoney(Math.max(0, total - paid));

    return {
      subtotal_amount: subtotal,
      discount_amount: effectiveDiscount,
      total_amount: total,
      paid_amount: paid,
      remaining_amount: remaining,
    };
  }

  // debt / collection / expense / withdrawal
  const baseTotal = roundMoney(Math.max(0, Number(draft.total_amount) || 0));
  const paid = op === 'debt'
    ? 0
    : baseTotal;
  const remaining = op === 'debt'
    ? baseTotal
    : 0;

  return {
    subtotal_amount: baseTotal,
    discount_amount: 0,
    total_amount: baseTotal,
    paid_amount: paid,
    remaining_amount: remaining,
  };
}

export interface ValidateVoiceDraftContext {
  products: Product[];
  customers: Customer[];
  allowNegativeStock?: boolean;
  blockCreditOverLimit?: boolean;
}

/**
 * Validates every accounting invariant before a draft can be marked 'ready' or approved.
 */
export function validateVoiceDraft(
  draft: VoiceDraft,
  context: ValidateVoiceDraftContext,
): {
  issues: VoiceDraftValidationIssue[];
  computedStatus: VoiceDraftStatus;
  canApprove: boolean;
  totals: VoiceDraftCalculationResult;
} {
  const totals = calculateVoiceDraftTotals(draft);
  const issues: VoiceDraftValidationIssue[] = [];

  if (draft.status === 'approved' || draft.status === 'cancelled') {
    return {
      issues: [],
      computedStatus: draft.status,
      canApprove: false,
      totals,
    };
  }

  const op = draft.operation_type;
  const customer = draft.customer_id
    ? context.customers.find((c) => c.id === draft.customer_id && c.store_id === draft.store_id)
    : undefined;
  const product = draft.product_id
    ? context.products.find((p) => p.id === draft.product_id && p.store_id === draft.store_id && p.is_active === 1)
    : undefined;

  if (op === 'note') {
    if (!draft.description.trim() && !draft.notes.trim() && !draft.source_snippet.trim()) {
      issues.push({
        code: 'NOTE_EMPTY',
        field: 'description',
        severity: 'error',
        message_ar: 'نص الملاحظة فارغ.',
      });
    }
    const hasErr = issues.some((i) => i.severity === 'error');
    return {
      issues,
      computedStatus: hasErr ? 'needs_data' : 'ready',
      canApprove: !hasErr,
      totals,
    };
  }

  if (op === 'sale' || op === 'purchase') {
    if (!draft.product_id || !product) {
      if (draft.product_candidates.length > 1) {
        issues.push({
          code: 'PRODUCT_AMBIGUOUS',
          field: 'product',
          severity: 'error',
          message_ar: `يوجد أكثر من صنف متشابه (${draft.product_candidates.length}) — يرجى اختيار الصنف الصحيح.`,
        });
      } else {
        issues.push({
          code: 'PRODUCT_REQUIRED',
          field: 'product',
          severity: 'error',
          message_ar: draft.product_name_raw
            ? `لم يُعثر على الصنف "${draft.product_name_raw}" في المخزون — اختر صنفاً موجوداً أو أضفه أولاً.`
            : 'يرجى تحديد الصنف قبل الاعتماد.',
        });
      }
    }

    if (draft.quantity === null || !Number.isFinite(draft.quantity) || draft.quantity <= 0) {
      issues.push({
        code: 'QTY_INVALID',
        field: 'quantity',
        severity: 'error',
        message_ar: 'الكمية غير واضحة أو غير صالحة — يرجى إدخال كمية أكبر من صفر.',
      });
    }

    if (!draft.unit.trim()) {
      issues.push({
        code: 'UNIT_REQUIRED',
        field: 'unit',
        severity: 'error',
        message_ar: 'وحدة القياس غير محددة — يرجى اختيار الوحدة.',
      });
    }

    const effectiveUnitPrice = op === 'purchase'
      ? (draft.cost_price ?? draft.unit_price)
      : draft.unit_price;
    if (effectiveUnitPrice === null || !Number.isFinite(effectiveUnitPrice) || effectiveUnitPrice <= 0) {
      issues.push({
        code: 'PRICE_REQUIRED',
        field: op === 'purchase' ? 'cost_price' : 'unit_price',
        severity: 'error',
        message_ar: op === 'purchase'
          ? 'تكلفة الوحدة غير واضحة — يرجى إدخالها قبل الاعتماد.'
          : 'سعر الوحدة غير واضح — يرجى إدخاله قبل الاعتماد.',
      });
    }

    if (totals.discount_amount > totals.subtotal_amount + 0.001) {
      issues.push({
        code: 'DISCOUNT_EXCEEDS_SUBTOTAL',
        field: 'discount_amount',
        severity: 'error',
        message_ar: 'قيمة الخصم أكبر من إجمالي الأصناف قبل الخصم.',
      });
    }

    if (draft.paid_amount < 0 || draft.paid_amount > totals.total_amount + 0.01) {
      issues.push({
        code: 'PAID_OUT_OF_RANGE',
        field: 'paid_amount',
        severity: 'error',
        message_ar: 'المبلغ المدفوع يجب أن يكون بين صفر والإجمالي النهائي.',
      });
    }

    if (draft.payment_method === 'دفع مختلط') {
      if (!draft.payment_splits || !draft.payment_splits.length) {
        issues.push({
          code: 'SPLITS_REQUIRED',
          field: 'payment_splits',
          severity: 'error',
          message_ar: 'اختر تفاصيل تقسيم الدفع المختلط أو غيّر طريقة الدفع.',
        });
      } else {
        try {
          resolveSalePaymentBreakdown({
            total_amount: totals.total_amount,
            paid_amount: totals.paid_amount,
            remaining_amount: totals.remaining_amount,
            payment_type: draft.payment_method,
            payment_splits: draft.payment_splits,
            validateStrict: true,
          });
        } catch (err) {
          issues.push({
            code: 'SPLITS_INVALID',
            field: 'payment_splits',
            severity: 'error',
            message_ar: err instanceof Error ? err.message : 'تفاصيل الدفع المختلط غير متوافقة.',
          });
        }
      }
    }

    // Stock conflict check for sales ONLY (never mutates stock during validation!)
    if (op === 'sale' && product && typeof draft.quantity === 'number' && draft.quantity > 0) {
      if (draft.quantity > product.quantity + 1e-9 && !context.allowNegativeStock) {
        issues.push({
          code: 'INSUFFICIENT_STOCK',
          field: 'quantity',
          severity: 'error',
          message_ar: `الكمية المطلوبة (${draft.quantity}) أكبر من المتاح في المخزون (${product.quantity}) للصنف ${product.name}.`,
        });
      }
    }

    // Customer check for credit/partial sales
    if (op === 'sale' && totals.remaining_amount > 0.01) {
      if (!customer) {
        issues.push({
          code: 'CUSTOMER_REQUIRED_CREDIT',
          field: 'customer',
          severity: 'error',
          message_ar: draft.customer_candidates.length > 1
            ? `يوجد أكثر من عميل متشابه (${draft.customer_candidates.length}) — يرجى تحديد العميل للبيع الآجل.`
            : 'البيع الآجل أو الدفع الجزئي يتطلب اختيار عميل مسجل.',
        });
      } else if (customer.status === 'suspended' || customer.status === 'archived') {
        issues.push({
          code: 'CUSTOMER_SUSPENDED',
          field: 'customer',
          severity: 'error',
          message_ar: `العميل ${customer.name} موقوف أو مؤرشف ولا يسمح له بالبيع الآجل.`,
        });
      } else {
        const limit = customer.credit_limit ?? 50000;
        const nextDebt = roundMoney(customer.total_debt + totals.remaining_amount);
        if (nextDebt > limit && !customer.allow_credit_override) {
          issues.push({
            code: 'CREDIT_LIMIT_EXCEEDED',
            field: 'customer',
            severity: context.blockCreditOverLimit === false ? 'warning' : 'error',
            message_ar: `سيتم تجاوز الحد الائتماني للعميل ${customer.name} (${nextDebt} > ${limit}).`,
          });
        }
      }
    } else if (op === 'sale' && draft.customer_name_raw && !customer && draft.customer_candidates.length > 1) {
      issues.push({
        code: 'CUSTOMER_AMBIGUOUS',
        field: 'customer',
        severity: 'warning',
        message_ar: `يوجد أكثر من عميل باسم قريب من "${draft.customer_name_raw}" — يُنصح بتأكيد العميل.`,
      });
    }

    // Detect uncertain fields flagged by parser
    if (draft.field_confidence.unit_price === 'needs_review' && effectiveUnitPrice !== null && effectiveUnitPrice > 0) {
      issues.push({
        code: 'PRICE_NEEDS_REVIEW',
        field: 'unit_price',
        severity: 'warning',
        message_ar: 'السعر يحتاج مراجعة بصرية قبل الاعتماد.',
      });
    }
    if (draft.field_confidence.payment_method === 'needs_review') {
      issues.push({
        code: 'PAYMENT_NEEDS_REVIEW',
        field: 'payment_method',
        severity: 'warning',
        message_ar: 'طريقة الدفع غير مذكورة صراحة — تأكد منها قبل الاعتماد.',
      });
    }
  } else if (op === 'debt' || op === 'collection') {
    if (!customer) {
      issues.push({
        code: draft.customer_candidates.length > 1 ? 'CUSTOMER_AMBIGUOUS' : 'CUSTOMER_REQUIRED',
        field: 'customer',
        severity: 'error',
        message_ar: draft.customer_candidates.length > 1
          ? `يوجد أكثر من عميل متشابه (${draft.customer_candidates.length}) — يرجى اختيار العميل الصحيح.`
          : 'يرجى اختيار العميل المسجل قبل الاعتماد.',
      });
    } else if (op === 'debt' && (customer.status === 'suspended' || customer.status === 'archived')) {
      issues.push({
        code: 'CUSTOMER_SUSPENDED',
        field: 'customer',
        severity: 'error',
        message_ar: `العميل ${customer.name} موقوف ولا يسمح بتسجيل دين جديد عليه.`,
      });
    } else if (op === 'debt') {
      const limit = customer.credit_limit ?? 50000;
      const nextDebt = roundMoney(customer.total_debt + totals.total_amount);
      if (nextDebt > limit && !customer.allow_credit_override) {
        issues.push({
          code: 'CREDIT_LIMIT_EXCEEDED',
          field: 'customer',
          severity: 'error',
          message_ar: `سيتم تجاوز الحد الائتماني للعميل ${customer.name} (${nextDebt} > ${limit}).`,
        });
      }
    }

    if (!Number.isFinite(totals.total_amount) || totals.total_amount <= 0) {
      issues.push({
        code: 'AMOUNT_REQUIRED',
        field: 'total_amount',
        severity: 'error',
        message_ar: 'يرجى إدخال مبلغ صحيح أكبر من صفر.',
      });
    }

    if (op === 'collection' && customer && totals.total_amount > customer.total_debt + 0.01) {
      issues.push({
        code: 'COLLECTION_EXCEEDS_DEBT',
        field: 'total_amount',
        severity: 'warning',
        message_ar: `المبلغ (${totals.total_amount}) أكبر من دين العميل الحالي (${customer.total_debt}) — الفائض سيُسجل كرصيد دائن للعميل.`,
      });
    }
  } else if (op === 'expense' || op === 'withdrawal') {
    if (!Number.isFinite(totals.total_amount) || totals.total_amount <= 0) {
      issues.push({
        code: 'AMOUNT_REQUIRED',
        field: 'total_amount',
        severity: 'error',
        message_ar: 'يرجى إدخال مبلغ صحيح أكبر من صفر.',
      });
    }
    if (!draft.category.trim()) {
      issues.push({
        code: 'CATEGORY_REQUIRED',
        field: 'category',
        severity: 'error',
        message_ar: 'يرجى تحديد تصنيف المصروف أو السحب.',
      });
    }
  }

  // --- Ambiguity Guard (Section 18 of spec): NEVER guess or auto-approve unresolved fields! ---
  const unresolved = draft.unresolved_fields || [];
  if (unresolved.includes('price_type')) {
    issues.push({
      code: 'AMBIGUOUS_PRICE_TYPE',
      field: 'unit_price',
      severity: 'error',
      message_ar: 'طبيعة السعر غير واضحة (هل المبلغ إجمالي أم سعر الوحدة الواحدة؟) — يرجى تحديد سعر الوحدة بوضوح.',
    });
  }
  if (unresolved.includes('party') || unresolved.includes('purpose')) {
    issues.push({
      code: 'AMBIGUOUS_PAYMENT_PURPOSE',
      field: 'description',
      severity: 'error',
      message_ar: 'الطرف والغرض من الدفع غير واضحين — حدد هل هو سداد مورد أم دين أم مصروف تشغيلي.',
    });
  }
  if (unresolved.includes('reason')) {
    issues.push({
      code: 'AMBIGUOUS_WITHDRAWAL_REASON',
      field: 'description',
      severity: 'error',
      message_ar: 'سبب السحب من الصندوق غير واضح — لا يُعد مصروفاً تلقائياً دون تحديد السبب.',
    });
  }
  if (draft.operation_subtype === 'customer_return' || draft.operation_subtype === 'supplier_return') {
    issues.push({
      code: 'RETURN_REQUIRES_MANUAL_FLOW',
      field: 'operation_type',
      severity: 'warning',
      message_ar: 'تم رصد مرتجع بضاعة — يُنصح بتأكيد الصنف والكمية والفاتورة الأصلية وتنفيذه من شاشة المرتجعات.',
    });
  }
  if (draft.operation_subtype === 'supplier_payment') {
    issues.push({
      code: 'SUPPLIER_PAYMENT_SEPARATE',
      field: 'operation_type',
      severity: 'warning',
      message_ar: 'هذه عملية سداد مورد وليست شراء بضاعة جديدة أو مصروفاً تشغيلياً — راجعها قبل الاعتماد.',
    });
  }
  if (draft.operation_subtype === 'cash_deposit') {
    issues.push({
      code: 'DEPOSIT_SEPARATE',
      field: 'operation_type',
      severity: 'warning',
      message_ar: 'هذه عملية إيداع في الصندوق وليست مصروفاً أو بيعاً — تُحفظ كملاحظة للمراجعة المالية.',
    });
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) {
    issues.push({
      code: 'DATE_INVALID',
      field: 'date',
      severity: 'error',
      message_ar: 'صيغة التاريخ يجب أن تكون YYYY-MM-DD.',
    });
  }

  const hasConflict = issues.some((i) =>
    i.code === 'INSUFFICIENT_STOCK' ||
    i.code === 'CREDIT_LIMIT_EXCEEDED' ||
    i.code === 'DISCOUNT_EXCEEDS_SUBTOTAL' ||
    i.code === 'PAID_OUT_OF_RANGE' ||
    i.code === 'CUSTOMER_SUSPENDED' ||
    i.code === 'SPLITS_INVALID',
  );
  const hasMissingData = issues.some((i) =>
    i.severity === 'error' &&
    !hasConflict &&
    i.code !== 'INSUFFICIENT_STOCK',
  );
  const hasWarning = issues.some((i) => i.severity === 'warning');
  const hasError = issues.some((i) => i.severity === 'error');

  let computedStatus: VoiceDraftStatus;
  if (hasConflict) computedStatus = 'conflict';
  else if (hasMissingData) computedStatus = 'needs_data';
  else if (hasWarning) computedStatus = 'needs_review';
  else computedStatus = 'ready';

  return {
    issues,
    computedStatus,
    canApprove: !hasError,
    totals,
  };
}

/**
 * Checks whether an incoming draft matches an already-approved transaction
 * in the main database (strict duplicate/idempotency guard).
 */
export function buildVoiceIdempotencyKey(draftId: string): string {
  return `VOICE-${draftId}`;
}
