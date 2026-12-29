/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unified accounting engine — single source of truth for:
 * - Profit (Gross Profit & Net Profit using historical cost_price_at_sale)
 * - Payment splits (cash, network, bank transfer, credit, mixed)
 * - Returns settlement (cash, network, bank, debt reduction, customer credit)
 * - Expected cash drawer calculation & shift closing report
 */

import type {
  CustomerPayment,
  Expense,
  PaymentMethod,
  PaymentSplit,
  Product,
  ReturnItem,
  Sale,
  SaleItem,
} from '../types/index.ts';

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function isCashPaymentMethod(method?: string | null): boolean {
  const m = (method || '').trim();
  return m === 'نقداً' || m === 'نقد' || m === 'cash';
}

export function isNetworkPaymentMethod(method?: string | null): boolean {
  const m = (method || '').trim();
  return m === 'شبكة' || m === 'card' || m === 'pos';
}

export function isBankTransferMethod(method?: string | null): boolean {
  const m = (method || '').trim();
  return m === 'تحويل بنكي' || m === 'تحويل' || m === 'حوالة' || m === 'bank';
}

export interface NormalizedPaymentBreakdown {
  cashPaid: number;
  networkPaid: number;
  bankPaid: number;
  creditRemaining: number;
  normalizedSplits?: PaymentSplit[];
}

/**
 * Validates explicit mixed payment splits if provided, or derives the exact
 * cash / network / bank / credit breakdown cleanly for legacy single-method sales.
 */
export function resolveSalePaymentBreakdown(params: {
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  payment_type?: PaymentMethod | string;
  payment_splits?: PaymentSplit[];
  validateStrict?: boolean;
}): NormalizedPaymentBreakdown {
  const total = roundMoney(Math.max(0, Number(params.total_amount) || 0));
  const paid = roundMoney(Math.max(0, Number(params.paid_amount) || 0));
  const remaining = roundMoney(Math.max(0, Number(params.remaining_amount) || 0));
  const paymentType = (params.payment_type || 'نقداً').trim();

  if (Array.isArray(params.payment_splits) && params.payment_splits.length > 0) {
    let cashPaid = 0;
    let networkPaid = 0;
    let bankPaid = 0;
    let creditRemaining = 0;
    const normalizedSplits: PaymentSplit[] = [];

    for (const split of params.payment_splits) {
      const amount = roundMoney(Number(split?.amount) || 0);
      if (amount < 0) {
        if (params.validateStrict) throw new Error('لا يمكن إدخال مبلغ سالب في تقسيم الدفع');
        continue;
      }
      if (amount === 0) continue;
      if (split.method === 'نقداً') cashPaid = roundMoney(cashPaid + amount);
      else if (split.method === 'شبكة') networkPaid = roundMoney(networkPaid + amount);
      else if (split.method === 'تحويل بنكي') bankPaid = roundMoney(bankPaid + amount);
      else if (split.method === 'آجل') creditRemaining = roundMoney(creditRemaining + amount);
      else if (params.validateStrict) throw new Error(`وسيلة دفع غير مدعومة في التقسيم: ${String(split.method)}`);
      normalizedSplits.push({ method: split.method, amount });
    }

    const splitSum = roundMoney(cashPaid + networkPaid + bankPaid + creditRemaining);
    if (params.validateStrict && Math.abs(splitSum - total) > 0.01) {
      throw new Error(`مجموع وسائل الدفع (${splitSum}) لا يساوي إجمالي الفاتورة (${total})`);
    }
    if (params.validateStrict && Math.abs(creditRemaining - remaining) > 0.01) {
      throw new Error('الجزء الآجل في الدفع المختلط لا يطابق المبلغ المتبقي');
    }
    return { cashPaid, networkPaid, bankPaid, creditRemaining, normalizedSplits };
  }

  // Legacy single-method derivation (100% backward compatible)
  if (isNetworkPaymentMethod(paymentType)) {
    return { cashPaid: 0, networkPaid: paid, bankPaid: 0, creditRemaining: remaining };
  }
  if (isBankTransferMethod(paymentType)) {
    return { cashPaid: 0, networkPaid: 0, bankPaid: paid, creditRemaining: remaining };
  }
  // For 'نقداً' and 'آجل' (down payment recorded in paid_amount), paid_amount entered the cash drawer.
  return { cashPaid: paid, networkPaid: 0, bankPaid: 0, creditRemaining: remaining };
}

export interface ResolvedReturnBreakdown {
  cashRefund: number;
  networkRefund: number;
  bankRefund: number;
  debtCredit: number;
  customerCreditAdded: number;
  totalAmount: number;
}

/**
 * Resolves exact cash vs non-cash impact of a return record.
 * Handles legacy records safely by checking parent sale payment_type when
 * explicit refund amount fields were absent.
 */
export function resolveReturnSettlementBreakdown(
  ret: ReturnItem,
  parentSale?: Pick<Sale, 'payment_type' | 'payment_splits'>,
): ResolvedReturnBreakdown {
  const totalAmount = roundMoney(Math.max(0, Number(ret.amount) || 0));
  const hasExplicitFields =
    typeof ret.cash_refund_amount === 'number' ||
    typeof ret.network_refund_amount === 'number' ||
    typeof ret.bank_refund_amount === 'number' ||
    typeof ret.debt_credit_amount === 'number' ||
    typeof ret.customer_credit_added === 'number' ||
    typeof ret.credit_balance_restored === 'number';

  if (hasExplicitFields) {
    return {
      cashRefund: roundMoney(Math.max(0, ret.cash_refund_amount || 0)),
      networkRefund: roundMoney(Math.max(0, ret.network_refund_amount || 0)),
      bankRefund: roundMoney(Math.max(0, ret.bank_refund_amount || 0)),
      debtCredit: roundMoney(Math.max(0, ret.debt_credit_amount || 0)),
      customerCreditAdded: roundMoney(
        Math.max(0, (ret.customer_credit_added || 0) + (ret.credit_balance_restored || 0)),
      ),
      totalAmount,
    };
  }

  // Legacy record fallback
  if (ret.type === 'credit') {
    return { cashRefund: 0, networkRefund: 0, bankRefund: 0, debtCredit: totalAmount, customerCreditAdded: 0, totalAmount };
  }
  const parentType = parentSale?.payment_type;
  if (isNetworkPaymentMethod(parentType)) {
    return { cashRefund: 0, networkRefund: totalAmount, bankRefund: 0, debtCredit: 0, customerCreditAdded: 0, totalAmount };
  }
  if (isBankTransferMethod(parentType)) {
    return { cashRefund: 0, networkRefund: 0, bankRefund: totalAmount, debtCredit: 0, customerCreditAdded: 0, totalAmount };
  }
  return { cashRefund: totalAmount, networkRefund: 0, bankRefund: 0, debtCredit: 0, customerCreditAdded: 0, totalAmount };
}

export interface UnifiedProfitReport {
  grossSalesRevenue: number;
  discountsTotal: number;
  returnsRevenue: number;
  netSalesRevenue: number;
  salesCOGS: number;
  returnedCOGS: number;
  netCOGS: number;
  grossProfit: number;
  operatingExpenses: number;
  cashExpenses: number;
  nonCashExpenses: number;
  netProfit: number;
  invoiceCount: number;
  returnsCount: number;
  /** Number of sale lines missing historical cost_price_at_sale (fell back to current product cost). */
  legacyEstimatedCostItemsCount: number;
  /** Revenue from damaged returns that reduced sales without restoring sellable inventory cost. */
  damagedReturnsAmount: number;
}

/**
 * Single source of truth for Gross Profit & Net Profit across Dashboard, Reports, and Z-Report.
 *
 * Equations:
 *   Net Sales Revenue = sum(sale.total_amount [already net of discounts]) - sum(return.amount)
 *   Net COGS          = sum(sold_item_historical_cost) - sum(resellable_returned_item_historical_cost)
 *   Gross Profit      = Net Sales Revenue - Net COGS
 *   Net Profit        = Gross Profit - Operating Expenses
 *
 * Debt collections are NEVER counted as new sales revenue.
 */
export function calculateUnifiedProfitReport(params: {
  sales: Sale[];
  saleItems: SaleItem[];
  returns: ReturnItem[];
  expenses: Expense[];
  products: Product[];
}): UnifiedProfitReport {
  const { sales, saleItems, returns, expenses, products } = params;
  const saleIds = new Set(sales.map((s) => s.id));
  const productCostMap = new Map(products.map((p) => [p.id, Number(p.cost_price) || 0]));

  const grossSalesRevenue = roundMoney(sales.reduce((sum, s) => sum + (Number(s.total_amount) || 0), 0));
  const discountsTotal = roundMoney(sales.reduce((sum, s) => sum + (Number(s.discount_amount) || 0), 0));
  const returnsRevenue = roundMoney(returns.reduce((sum, r) => sum + (Number(r.amount) || 0), 0));
  const netSalesRevenue = roundMoney(grossSalesRevenue - returnsRevenue);

  let salesCOGS = 0;
  let legacyEstimatedCostItemsCount = 0;
  const itemsBySaleProduct = new Map<string, SaleItem[]>();

  for (const item of saleItems) {
    const key = `${item.sale_id}:${item.product_id}`;
    const existing = itemsBySaleProduct.get(key);
    if (existing) existing.push(item);
    else itemsBySaleProduct.set(key, [item]);

    if (!saleIds.has(item.sale_id)) continue;
    const hasHistoricalCost =
      typeof item.cost_price_at_sale === 'number' && Number.isFinite(item.cost_price_at_sale);
    const unitCost = hasHistoricalCost
      ? (item.cost_price_at_sale as number)
      : (productCostMap.get(item.product_id) ?? 0);
    if (!hasHistoricalCost) {
      legacyEstimatedCostItemsCount += 1;
    }
    salesCOGS += unitCost * (Number(item.qty) || 0);
  }
  salesCOGS = roundMoney(salesCOGS);

  let returnedCOGS = 0;
  let damagedReturnsAmount = 0;
  for (const ret of returns) {
    if (ret.condition === 'damaged') {
      // Damaged returned merchandise cannot be resold, so do not reverse COGS back into profit
      damagedReturnsAmount = roundMoney(damagedReturnsAmount + (Number(ret.amount) || 0));
      continue;
    }
    if (ret.type !== 'invoice' || ret.sale_id === null) continue;
    if (typeof ret.cost_at_return === 'number' && Number.isFinite(ret.cost_at_return)) {
      returnedCOGS += ret.cost_at_return * (Number(ret.qty) || 0);
      continue;
    }
    const lines = itemsBySaleProduct.get(`${ret.sale_id}:${ret.product_id}`) || [];
    const totalSoldQty = lines.reduce((sum, l) => sum + (Number(l.qty) || 0), 0);
    if (totalSoldQty > 0) {
      const totalLineCost = lines.reduce((sum, l) => {
        const hasHist = typeof l.cost_price_at_sale === 'number' && Number.isFinite(l.cost_price_at_sale);
        const unitCost = hasHist ? (l.cost_price_at_sale as number) : (productCostMap.get(l.product_id) ?? 0);
        return sum + unitCost * (Number(l.qty) || 0);
      }, 0);
      returnedCOGS += (totalLineCost * Math.min(Number(ret.qty) || 0, totalSoldQty)) / totalSoldQty;
    }
  }
  returnedCOGS = roundMoney(returnedCOGS);

  const netCOGS = roundMoney(Math.max(0, salesCOGS - returnedCOGS));
  const grossProfit = roundMoney(netSalesRevenue - netCOGS);

  let cashExpenses = 0;
  let nonCashExpenses = 0;
  for (const exp of expenses) {
    const amt = Number(exp.amount) || 0;
    if (isCashPaymentMethod(exp.payment_method)) cashExpenses += amt;
    else nonCashExpenses += amt;
  }
  cashExpenses = roundMoney(cashExpenses);
  nonCashExpenses = roundMoney(nonCashExpenses);
  const operatingExpenses = roundMoney(cashExpenses + nonCashExpenses);
  const netProfit = roundMoney(grossProfit - operatingExpenses);

  return {
    grossSalesRevenue,
    discountsTotal,
    returnsRevenue,
    netSalesRevenue,
    salesCOGS,
    returnedCOGS,
    netCOGS,
    grossProfit,
    operatingExpenses,
    cashExpenses,
    nonCashExpenses,
    netProfit,
    invoiceCount: sales.length,
    returnsCount: returns.length,
    legacyEstimatedCostItemsCount,
    damagedReturnsAmount,
  };
}

export interface UnifiedDrawerSummary {
  openingAmount: number;
  totalSalesVolume: number;
  totalCashSales: number;
  totalNetworkSales: number;
  totalBankSales: number;
  totalCreditSales: number;
  cashPayments: number;
  nonCashPayments: number;
  totalReturnsAmount: number;
  cashReturnsTotal: number;
  networkReturnsTotal: number;
  bankReturnsTotal: number;
  debtCreditReturnsTotal: number;
  customerCreditReturnsTotal: number;
  totalExpensesAmount: number;
  cashExpensesTotal: number;
  nonCashExpensesTotal: number;
  cashDeposits: number;
  cashWithdrawals: number;
  /** Cash sales minus cash returns (backwards-compatible field). */
  netCashInDrawer: number;
  /** Exact expected cash in physical drawer. */
  expectedCash: number;
}

/**
 * Exact cash drawer equation:
 *   expectedCash = openingAmount
 *                + cashSales
 *                + cashDebtCollections
 *                + cashDeposits
 *                - cashReturns
 *                - cashExpenses
 *                - cashWithdrawals
 *
 * Network sales, bank transfers, credit sales, non-cash debt collections,
 * non-cash refunds, and non-cash expenses NEVER alter expectedCash.
 */
export function calculateUnifiedDrawerSummary(params: {
  openingAmount: number;
  sales: Sale[];
  allSales?: Sale[];
  payments: CustomerPayment[];
  returns: ReturnItem[];
  expenses: Expense[];
  cashDeposits?: number;
  cashWithdrawals?: number;
}): UnifiedDrawerSummary {
  const openingAmount = roundMoney(Number(params.openingAmount) || 0);
  const cashDeposits = roundMoney(Math.max(0, Number(params.cashDeposits) || 0));
  const cashWithdrawals = roundMoney(Math.max(0, Number(params.cashWithdrawals) || 0));

  const salesById = new Map((params.allSales ?? params.sales).map((s) => [s.id, s]));

  let totalSalesVolume = 0;
  let totalCashSales = 0;
  let totalNetworkSales = 0;
  let totalBankSales = 0;
  let totalCreditSales = 0;

  for (const sale of params.sales) {
    totalSalesVolume += Number(sale.total_amount) || 0;
    const paidAtSaleTime = typeof sale.initial_paid_amount === 'number' && Number.isFinite(sale.initial_paid_amount)
      ? sale.initial_paid_amount
      : sale.paid_amount;
    const split = resolveSalePaymentBreakdown({
      total_amount: sale.total_amount,
      paid_amount: paidAtSaleTime,
      remaining_amount: sale.remaining_amount,
      payment_type: sale.payment_type,
      payment_splits: sale.payment_splits,
    });
    totalCashSales += split.cashPaid;
    totalNetworkSales += split.networkPaid;
    totalBankSales += split.bankPaid;
    totalCreditSales += split.creditRemaining;
  }

  let cashPayments = 0;
  let nonCashPayments = 0;
  for (const p of params.payments) {
    const amt = Number(p.amount) || 0;
    if (isCashPaymentMethod(p.method)) cashPayments += amt;
    else nonCashPayments += amt;
  }

  let totalReturnsAmount = 0;
  let cashReturnsTotal = 0;
  let networkReturnsTotal = 0;
  let bankReturnsTotal = 0;
  let debtCreditReturnsTotal = 0;
  let customerCreditReturnsTotal = 0;

  for (const r of params.returns) {
    const b = resolveReturnSettlementBreakdown(r, r.sale_id ? salesById.get(r.sale_id) : undefined);
    totalReturnsAmount += b.totalAmount;
    cashReturnsTotal += b.cashRefund;
    networkReturnsTotal += b.networkRefund;
    bankReturnsTotal += b.bankRefund;
    debtCreditReturnsTotal += b.debtCredit;
    customerCreditReturnsTotal += b.customerCreditAdded;
  }

  let cashExpensesTotal = 0;
  let nonCashExpensesTotal = 0;
  for (const e of params.expenses) {
    const amt = Number(e.amount) || 0;
    if (isCashPaymentMethod(e.payment_method)) cashExpensesTotal += amt;
    else nonCashExpensesTotal += amt;
  }

  totalSalesVolume = roundMoney(totalSalesVolume);
  totalCashSales = roundMoney(totalCashSales);
  totalNetworkSales = roundMoney(totalNetworkSales);
  totalBankSales = roundMoney(totalBankSales);
  totalCreditSales = roundMoney(totalCreditSales);
  cashPayments = roundMoney(cashPayments);
  nonCashPayments = roundMoney(nonCashPayments);
  totalReturnsAmount = roundMoney(totalReturnsAmount);
  cashReturnsTotal = roundMoney(cashReturnsTotal);
  networkReturnsTotal = roundMoney(networkReturnsTotal);
  bankReturnsTotal = roundMoney(bankReturnsTotal);
  debtCreditReturnsTotal = roundMoney(debtCreditReturnsTotal);
  customerCreditReturnsTotal = roundMoney(customerCreditReturnsTotal);
  cashExpensesTotal = roundMoney(cashExpensesTotal);
  nonCashExpensesTotal = roundMoney(nonCashExpensesTotal);
  const totalExpensesAmount = roundMoney(cashExpensesTotal + nonCashExpensesTotal);

  const netCashInDrawer = roundMoney(Math.max(0, totalCashSales - cashReturnsTotal));
  const expectedCash = roundMoney(
    openingAmount +
      totalCashSales +
      cashPayments +
      cashDeposits -
      cashReturnsTotal -
      cashExpensesTotal -
      cashWithdrawals,
  );

  return {
    openingAmount,
    totalSalesVolume,
    totalCashSales,
    totalNetworkSales,
    totalBankSales,
    totalCreditSales,
    cashPayments,
    nonCashPayments,
    totalReturnsAmount,
    cashReturnsTotal,
    networkReturnsTotal,
    bankReturnsTotal,
    debtCreditReturnsTotal,
    customerCreditReturnsTotal,
    totalExpensesAmount,
    cashExpensesTotal,
    nonCashExpensesTotal,
    cashDeposits,
    cashWithdrawals,
    netCashInDrawer,
    expectedCash,
  };
}
