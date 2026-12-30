/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { DatabaseState } from '../db/sqlite-simulation.ts';
import type {
  AccountingAuditWarning,
  OrphanOperationRecord,
  ReportSnapshot,
  Sale,
  SaleItem,
} from '../types/index.ts';

/** Explicit financial corruption ceiling (policy S-A-رقم-1). */
export const MAX_VALID_FINANCIAL_ABS = 1_000_000_000;
/** Threshold above which values remain accepted but emit an informational warning. */
export const LARGE_FINANCIAL_WARNING_ABS = 10_000_000;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function isLegitimateFreeInvoice(sale: Partial<Sale>, hasItems: boolean): boolean {
  if (hasItems) return false;
  const total = Number(sale.total_amount ?? 0);
  if (!Number.isFinite(total) || total <= 0) return false;
  if (sale.is_free_invoice === true) return true;
  const notes = typeof sale.notes === 'string' ? sale.notes.trim() : '';
  return notes.length > 0;
}

export interface AccountingAuditResult {
  warnings: AccountingAuditWarning[];
  orphanOperations: OrphanOperationRecord[];
}

/**
 * Non-destructive accounting consistency audit (checks A-1 through A-11).
 * Never rejects a valid backup or mutates records — outputs structured warnings
 * and orphan operation records so merchants never lose financial history.
 */
export function runAccountingAuditChecks(
  state: Partial<DatabaseState>,
  options?: { nowIso?: string },
): AccountingAuditResult {
  const nowIso = options?.nowIso || new Date().toISOString();
  const warnings: AccountingAuditWarning[] = [];
  const orphanOperations: OrphanOperationRecord[] = [];

  const sales = Array.isArray(state.sales) ? state.sales : [];
  const saleItems = Array.isArray(state.sale_items) ? state.sale_items : [];
  const products = Array.isArray(state.products) ? state.products : [];
  const customers = Array.isArray(state.customers) ? state.customers : [];
  const customerLedger = Array.isArray(state.customer_ledger) ? state.customer_ledger : [];
  const returns = Array.isArray(state.returns) ? state.returns : [];
  const drawerCloseReports = Array.isArray(state.drawer_close_reports) ? state.drawer_close_reports : [];

  const itemsBySaleId = new Map<string, SaleItem[]>();
  for (const item of saleItems) {
    const key = String(item.sale_id);
    const list = itemsBySaleId.get(key);
    if (list) list.push(item);
    else itemsBySaleId.set(key, [item]);

    // A-3: non-positive item quantity -> warn & preserve in orphan_operations
    const qty = Number(item.qty);
    if (!Number.isFinite(qty) || qty <= 0) {
      warnings.push({
        code: 'A-3',
        entity: 'sale_items',
        record_id: String(item.id),
        severity: 'warning',
        messageAr: `بند بيع (${item.id}) بكمية غير موجبة (${String(item.qty)}) — تم حفظه للمراجعة دون حذف.`,
      });
      orphanOperations.push({
        id: `orphan:sale_items:qty:${String(item.id)}`,
        entity: 'sale_items',
        record_id: String(item.id),
        reason: `qty=${String(item.qty)} <= 0`,
        severity: 'warning',
        detected_at: nowIso,
        snapshot: { ...(item as unknown as Record<string, unknown>) },
      });
    }
  }

  const saleById = new Map<string, Sale>();
  const seenIdempotency = new Map<string, string>();

  for (const sale of sales) {
    const saleIdStr = String(sale.id);
    saleById.set(saleIdStr, sale);
    const total = Number(sale.total_amount ?? 0);
    const paid = Number(sale.paid_amount ?? 0);
    const remaining = Number(sale.remaining_amount ?? 0);
    const discount = Number(sale.discount_amount ?? 0);

    // A-1: total ≈ paid + remaining
    if (Math.abs(total - (paid + remaining)) > 0.05) {
      warnings.push({
        code: 'A-1',
        entity: 'sales',
        record_id: saleIdStr,
        severity: 'warning',
        messageAr: `الفاتورة #${saleIdStr}: عدم تطابق الإجمالي (${total}) مع المدفوع (${paid}) + المتبقي (${remaining}).`,
      });
    }

    // A-2: sale_items sum vs total OR free invoice policy (S-A-4-ملحق-3)
    const items = itemsBySaleId.get(saleIdStr) || [];
    if (items.length === 0) {
      if (isLegitimateFreeInvoice(sale, false)) {
        // Explicit free invoice or non-empty description + positive total: valid, no warning!
      } else if (Number.isFinite(total) && total > 0) {
        warnings.push({
          code: 'A-2',
          entity: 'sales',
          record_id: saleIdStr,
          severity: 'warning',
          messageAr: `الفاتورة #${saleIdStr} بمبلغ ${total} بدون بنود وبدون وصف فاتورة حرة — حُفظت في سجل العمليات للمراجعة.`,
        });
        orphanOperations.push({
          id: `orphan:sales:no_items:${saleIdStr}`,
          entity: 'sales',
          record_id: saleIdStr,
          reason: 'missing_sale_items_and_notes',
          severity: 'warning',
          detected_at: nowIso,
          snapshot: { ...(sale as unknown as Record<string, unknown>) },
        });
      }
    } else {
      const itemsSum = round2(items.reduce((acc, it) => acc + Number(it.qty || 0) * Number(it.price || 0), 0));
      const expectedTotal = round2(Math.max(0, itemsSum - discount));
      if (Math.abs(expectedTotal - total) > 0.5) {
        warnings.push({
          code: 'A-2',
          entity: 'sales',
          record_id: saleIdStr,
          severity: 'warning',
          messageAr: `الفاتورة #${saleIdStr}: مجموع البنود بعد الخصم (${expectedTotal}) يختلف عن إجمالي الفاتورة (${total}).`,
        });
      }
    }

    // A-5: credit remaining without customer
    if (remaining > 0.05 && (sale.customer_id === null || sale.customer_id === undefined)) {
      warnings.push({
        code: 'A-5',
        entity: 'sales',
        record_id: saleIdStr,
        severity: 'warning',
        messageAr: `الفاتورة #${saleIdStr} تحتوي على رصيد آجل (${remaining}) بدون عميل مرتبط.`,
      });
    }

    // A-6: paid exceeds total
    if (paid > total + 0.05) {
      warnings.push({
        code: 'A-6',
        entity: 'sales',
        record_id: saleIdStr,
        severity: 'warning',
        messageAr: `الفاتورة #${saleIdStr}: المبلغ المدفوع (${paid}) أكبر من إجمالي الفاتورة (${total}).`,
      });
    }

    // A-11: duplicate idempotency key within store
    if (typeof sale.idempotency_key === 'string' && sale.idempotency_key.trim()) {
      const idemKey = `${sale.store_id}:${sale.idempotency_key.trim()}`;
      if (seenIdempotency.has(idemKey)) {
        warnings.push({
          code: 'A-11',
          entity: 'sales',
          record_id: saleIdStr,
          severity: 'warning',
          messageAr: `مفتاح منع التكرار مكرر بين الفاتورتين #${seenIdempotency.get(idemKey)} و #${saleIdStr}.`,
        });
      } else {
        seenIdempotency.set(idemKey, saleIdStr);
      }
    }
  }

  // A-4: customer total_debt vs ledger entries (only when customer has ledger entries)
  const ledgerByCustomer = new Map<string, { debit: number; credit: number; hasOpening: boolean }>();
  for (const entry of customerLedger) {
    const key = `${entry.store_id}:${entry.customer_id}`;
    const acc = ledgerByCustomer.get(key) || { debit: 0, credit: 0, hasOpening: false };
    acc.debit += Number(entry.debit || 0);
    acc.credit += Number(entry.credit || 0);
    if (entry.kind === 'opening_balance') acc.hasOpening = true;
    ledgerByCustomer.set(key, acc);
  }
  for (const customer of customers) {
    const key = `${customer.store_id}:${customer.id}`;
    const stats = ledgerByCustomer.get(key);
    if (!stats) continue;
    const opening = stats.hasOpening ? 0 : Number(customer.opening_balance || 0);
    const computedDebt = round2(opening + stats.debit - stats.credit);
    const storedDebt = round2(Number(customer.total_debt || 0));
    if (Math.abs(computedDebt - storedDebt) > 1) {
      warnings.push({
        code: 'A-4',
        entity: 'customers',
        record_id: String(customer.id),
        severity: 'warning',
        messageAr: `العميل (${customer.name}): الرصيد المسجل (${storedDebt}) يختلف عن صافي كشف الحساب (${computedDebt}).`,
      });
    }
  }

  // A-7: return exceeds linked sale amount
  for (const ret of returns) {
    if (ret.sale_id !== undefined && ret.sale_id !== null) {
      const linked = saleById.get(String(ret.sale_id));
      if (linked && Number(ret.amount || 0) > Number(linked.total_amount || 0) + 0.05) {
        warnings.push({
          code: 'A-7',
          entity: 'returns',
          record_id: String(ret.id),
          severity: 'warning',
          messageAr: `المرتجع #${ret.id} (${ret.amount}) يتجاوز قيمة الفاتورة المرتبطة #${linked.id} (${linked.total_amount}).`,
        });
      }
    }
  }

  // A-8 & A-9: negative stock & price below cost
  for (const prod of products) {
    if (Number(prod.is_active ?? 1) === 1 && Number(prod.quantity || 0) < 0) {
      warnings.push({
        code: 'A-8',
        entity: 'products',
        record_id: String(prod.id),
        severity: 'warning',
        messageAr: `الصنف (${prod.name}) لديه كمية سالبة (${prod.quantity}).`,
      });
    }
    if (Number(prod.cost_price || 0) > 0 && Number(prod.sale_price || 0) < Number(prod.cost_price || 0)) {
      warnings.push({
        code: 'A-9',
        entity: 'products',
        record_id: String(prod.id),
        severity: 'info',
        messageAr: `الصنف (${prod.name}): سعر البيع (${prod.sale_price}) أقل من التكلفة (${prod.cost_price}).`,
      });
    }
  }

  // A-10: drawer close report variance
  for (const rep of drawerCloseReports) {
    const variance = Number(rep.cash_variance ?? 0);
    if (Math.abs(variance) > 0.5) {
      warnings.push({
        code: 'A-10',
        entity: 'drawer_close_reports',
        record_id: String(rep.id),
        severity: 'info',
        messageAr: `تقرير إغلاق الوردية #${rep.shift_id}: فرق الصندوق (${round2(variance)}).`,
      });
    }
  }

  return { warnings, orphanOperations };
}

/**
 * Unified financial report snapshot for pre-/post-restore parity verification (S-H-4).
 */
export function snapshotReports(state: Partial<DatabaseState>, storeId = 1): ReportSnapshot {
  const inStore = <T extends { store_id?: number }>(rows: T[] | undefined): T[] =>
    (Array.isArray(rows) ? rows : []).filter((r) => r.store_id === undefined || r.store_id === storeId);

  const products = inStore(state.products);
  const customers = inStore(state.customers);
  const sales = inStore(state.sales);
  const saleIds = new Set(sales.map((s) => String(s.id)));
  const saleItems = (Array.isArray(state.sale_items) ? state.sale_items : []).filter((it) => saleIds.has(String(it.sale_id)));
  const returns = inStore(state.returns);
  const expenses = inStore(state.expenses);
  const payments = inStore(state.customer_payments);
  const shifts = inStore(state.drawer_shifts);

  const costByProductId = new Map<number, number>();
  for (const p of products) costByProductId.set(p.id, Number(p.cost_price || 0));

  let estimatedGrossProfit = 0;
  for (const it of saleItems) {
    const unitCost =
      typeof it.cost_price_at_sale === 'number' && Number.isFinite(it.cost_price_at_sale)
        ? it.cost_price_at_sale
        : costByProductId.get(it.product_id) ?? 0;
    estimatedGrossProfit += (Number(it.price || 0) - unitCost) * Number(it.qty || 0);
  }
  const totalDiscount = sales.reduce((acc, s) => acc + Number(s.discount_amount || 0), 0);
  estimatedGrossProfit = round2(estimatedGrossProfit - totalDiscount);

  return {
    capturedAt: new Date().toISOString(),
    storeId,
    salesCount: sales.length,
    totalSalesAmount: round2(sales.reduce((a, s) => a + Number(s.total_amount || 0), 0)),
    totalSalesPaid: round2(sales.reduce((a, s) => a + Number(s.paid_amount || 0), 0)),
    totalSalesRemaining: round2(sales.reduce((a, s) => a + Number(s.remaining_amount || 0), 0)),
    estimatedGrossProfit,
    totalReturnsAmount: round2(returns.reduce((a, r) => a + Number(r.amount || 0), 0)),
    totalExpensesAmount: round2(expenses.reduce((a, e) => a + Number(e.amount || 0), 0)),
    totalPaymentsAmount: round2(payments.reduce((a, p) => a + Number(p.amount || 0), 0)),
    totalCustomerDebt: round2(customers.reduce((a, c) => a + Number(c.total_debt || 0), 0)),
    totalInventoryQty: round2(products.reduce((a, p) => a + Number(p.quantity || 0), 0)),
    totalInventoryCostValue: round2(products.reduce((a, p) => a + Number(p.quantity || 0) * Number(p.cost_price || 0), 0)),
    totalInventorySaleValue: round2(products.reduce((a, p) => a + Number(p.quantity || 0) * Number(p.sale_price || 0), 0)),
    drawerShiftsCount: shifts.length,
    openShiftsCount: shifts.filter((sh) => sh.status === 'open').length,
  };
}

export function compareReportSnapshots(
  before: ReportSnapshot,
  after: ReportSnapshot,
  epsilon = 0.01,
): { equal: boolean; diffs: string[] } {
  const diffs: string[] = [];
  const keys: Array<Exclude<keyof ReportSnapshot, 'capturedAt' | 'storeId'>> = [
    'salesCount',
    'totalSalesAmount',
    'totalSalesPaid',
    'totalSalesRemaining',
    'estimatedGrossProfit',
    'totalReturnsAmount',
    'totalExpensesAmount',
    'totalPaymentsAmount',
    'totalCustomerDebt',
    'totalInventoryQty',
    'totalInventoryCostValue',
    'totalInventorySaleValue',
    'drawerShiftsCount',
    'openShiftsCount',
  ];
  for (const key of keys) {
    if (Math.abs(after[key] - before[key]) > epsilon) {
      diffs.push(`${key}: قبل=${before[key]} بعد=${after[key]}`);
    }
  }
  return { equal: diffs.length === 0, diffs };
}
