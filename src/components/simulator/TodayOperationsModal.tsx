/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Detailed Today's Operations and Sales Modal for Baqalaty Pro
 * Displays complete journal of today's sales, payment splits, returns, debt collections, and expenses.
 */

import React, { useState, useMemo } from 'react';
import {
  X,
  Share2,
  CalendarDays,
  Receipt,
  RotateCcw,
  Wallet,
  Coins,
  CreditCard,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  TrendingUp,
  ShoppingBag,
  ArrowDownLeft,
  ArrowUpRight,
  User,
  Filter,
} from 'lucide-react';
import { db } from '../../db/sqlite-simulation.ts';
import type { Sale, SaleItem, ReturnItem, Expense, CustomerPayment, Product, Customer } from '../../types/index.ts';
import { formatCurrency } from '../../utils/pureLogic.ts';
import { shareTextEverywhere, formatShareOutcomeToast } from '../../utils/nativeServices.ts';
import { useTheme } from '../../context/ThemeContext.tsx';

interface TodayOperationsModalProps {
  storeId: number;
  isOpen: boolean;
  onClose: () => void;
  onNavigateSale?: (saleId: number) => void;
}

type OperationTab = 'all' | 'sales' | 'payments' | 'returns' | 'expenses';

export const TodayOperationsModal: React.FC<TodayOperationsModalProps> = ({
  storeId,
  isOpen,
  onClose,
}) => {
  const { theme, isDarkMode } = useTheme();
  const [activeTab, setActiveTab] = useState<OperationTab>('all');
  const [expandedSaleIds, setExpandedSaleIds] = useState<Set<number>>(new Set());
  const [shareNotice, setShareNotice] = useState<string | null>(null);

  const todayStr = useMemo(() => new Date().toISOString().split('T')[0], []);
  const todayFormattedArabic = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('ar-YE', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }).format(new Date());
    } catch {
      return todayStr;
    }
  }, [todayStr]);

  // Load all operations for today
  const store = db.findUserById(storeId);
  const sales = useMemo(() => {
    return db
      .getActiveSales(storeId)
      .filter((s) => (s.created_at || '').startsWith(todayStr))
      .sort((a, b) => b.id - a.id);
  }, [storeId, todayStr]);

  const returns = useMemo(() => {
    return db
      .getReturns(storeId)
      .filter((r) => (r.created_at || '').startsWith(todayStr))
      .sort((a, b) => b.id - a.id);
  }, [storeId, todayStr]);

  const payments = useMemo(() => {
    return (db.getCustomerPayments(storeId) || [])
      .filter((p) => (p.created_at || '').startsWith(todayStr))
      .sort((a, b) => b.id - a.id);
  }, [storeId, todayStr]);

  const expenses = useMemo(() => {
    return (db.getExpenses(storeId) || [])
      .filter((e) => (e.date || e.created_at || '').startsWith(todayStr))
      .sort((a, b) => b.id - a.id);
  }, [storeId, todayStr]);

  const profitReport = useMemo(() => {
    return db.getProfitReport(storeId, todayStr, todayStr);
  }, [storeId, todayStr]);

  const customersMap = useMemo(() => {
    return new Map(db.getCustomers(storeId).map((c) => [c.id, c]));
  }, [storeId]);

  const productsMap = useMemo(() => {
    return new Map(db.getProducts(storeId).map((p) => [p.id, p]));
  }, [storeId]);

  // Map of sale items by sale ID
  const saleItemsMap = useMemo(() => {
    const map = new Map<number, SaleItem[]>();
    for (const sale of sales) {
      map.set(sale.id, db.getSaleItems(sale.id));
    }
    return map;
  }, [sales]);

  // Financial breakdown for today
  const breakdown = useMemo(() => {
    let totalCashFromSales = 0;
    let totalNetworkSales = 0;
    let totalBankSales = 0;
    let totalCreditSales = 0;
    let mixedSalesCount = 0;

    for (const s of sales) {
      if (s.payment_type === 'شبكة') {
        totalNetworkSales += s.paid_amount || 0;
      } else if (s.payment_type === 'تحويل بنكي') {
        totalBankSales += s.paid_amount || 0;
      } else if (s.payment_type === 'دفع مختلط' && s.payment_splits?.length) {
        mixedSalesCount += 1;
        for (const split of s.payment_splits) {
          const amt = Number(split.amount) || 0;
          if (split.method === 'نقداً') totalCashFromSales += amt;
          else if (split.method === 'شبكة') totalNetworkSales += amt;
          else if (split.method === 'تحويل بنكي') totalBankSales += amt;
        }
      } else {
        totalCashFromSales += s.paid_amount || 0;
      }
      totalCreditSales += s.remaining_amount || 0;
    }

    let cashDebtCollected = 0;
    let nonCashDebtCollected = 0;
    for (const p of payments) {
      if (p.method === 'نقداً') cashDebtCollected += p.amount || 0;
      else nonCashDebtCollected += p.amount || 0;
    }

    let cashReturns = 0;
    let nonCashReturns = 0;
    for (const r of returns) {
      cashReturns += r.cash_refund_amount || 0;
      nonCashReturns += (r.network_refund_amount || 0) + (r.bank_refund_amount || 0) + (r.debt_credit_amount || 0) + (r.customer_credit_added || 0);
    }

    let cashExpenses = 0;
    let nonCashExpenses = 0;
    for (const e of expenses) {
      if (e.payment_method === 'نقداً') cashExpenses += e.amount || 0;
      else nonCashExpenses += e.amount || 0;
    }

    return {
      grossSales: profitReport.grossSalesRevenue,
      netSales: profitReport.netSalesRevenue,
      totalCashFromSales,
      totalNetworkSales,
      totalBankSales,
      totalCreditSales,
      cashDebtCollected,
      nonCashDebtCollected,
      totalReturns: profitReport.returnsRevenue,
      cashReturns,
      nonCashReturns,
      totalExpenses: profitReport.operatingExpenses,
      cashExpenses,
      nonCashExpenses,
      grossProfit: profitReport.grossProfit,
      netProfit: profitReport.netProfit,
      mixedSalesCount,
    };
  }, [sales, payments, returns, expenses, profitReport]);

  const toggleExpandSale = (id: number) => {
    setExpandedSaleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Generate complete shareable text
  const generateTodayShareText = () => {
    const lines = [
      `📊 تقرير مبيعات وعمليات اليوم - ${store?.store_name || 'بقالتي برو'}`,
      `📅 التاريخ: ${todayFormattedArabic} (${todayStr})`,
      `──────────────────────────────`,
      `💰 إجمالي حجم المبيعات: ${formatCurrency(breakdown.grossSales)} (${sales.length} فاتورة)`,
      `💵 صافي المبيعات: ${formatCurrency(breakdown.netSales)}`,
      `• مقبوض نقداً من المبيعات: ${formatCurrency(breakdown.totalCashFromSales)}`,
      `• مبيعات شبكة: ${formatCurrency(breakdown.totalNetworkSales)}`,
      `• مبيعات تحويل بنكي: ${formatCurrency(breakdown.totalBankSales)}`,
      `• مبيعات آجلة (ديون جديدة): ${formatCurrency(breakdown.totalCreditSales)}`,
      `• تحصيل ديون نقدي: ${formatCurrency(breakdown.cashDebtCollected)} (${payments.length} سند)`,
      ...(breakdown.nonCashDebtCollected > 0 ? [`• تحصيل ديون غير نقدي: ${formatCurrency(breakdown.nonCashDebtCollected)}`] : []),
      `• إجمالي المرتجعات: ${formatCurrency(breakdown.totalReturns)} (${returns.length} مرتجع)`,
      `• إجمالي المصروفات: ${formatCurrency(breakdown.totalExpenses)} (${expenses.length} بند)`,
      `• مجمل الربح: ${formatCurrency(breakdown.grossProfit)}`,
      `• صافي الربح: ${formatCurrency(breakdown.netProfit)}`,
      `──────────────────────────────`,
      `📜 سجل العمليات المفصّل لليوم:`,
    ];

    if (sales.length > 0) {
      lines.push(`\n🧾 [فواتير المبيعات]:`);
      for (const s of sales) {
        const time = (s.created_at || '').slice(11, 16);
        const cust = s.customer_name || (s.customer_id ? customersMap.get(s.customer_id)?.name : 'عميل نقدي');
        let methodText = s.payment_type;
        if (s.payment_type === 'دفع مختلط' && s.payment_splits?.length) {
          methodText += ` (${s.payment_splits.map((sp) => `${sp.method}: ${sp.amount}`).join('، ')})`;
        }
        lines.push(`• فاتورة #${s.id} [${time}] - ${cust} - الإجمالي: ${formatCurrency(s.total_amount)} (${methodText})`);
        const items = saleItemsMap.get(s.id) || [];
        for (const it of items) {
          lines.push(`   - ${it.product_name || 'صنف'} (${it.qty} × ${it.price}) = ${it.qty * it.price}`);
        }
      }
    }

    if (payments.length > 0) {
      lines.push(`\n📥 [سندات قبض الديون]:`);
      for (const p of payments) {
        const time = (p.created_at || '').slice(11, 16);
        const cust = customersMap.get(p.customer_id)?.name || 'عميل';
        lines.push(`• سند #${p.id} [${time}] - ${cust} - مبلغ: ${formatCurrency(p.amount)} (${p.method})`);
      }
    }

    if (returns.length > 0) {
      lines.push(`\n🔄 [المرتجعات]:`);
      for (const r of returns) {
        const time = (r.created_at || '').slice(11, 16);
        const prod = productsMap.get(r.product_id)?.name || `صنف #${r.product_id}`;
        lines.push(`• مرتجع #${r.id} [${time}] - ${prod} (${r.qty}) - قيمة: ${formatCurrency(r.amount)} (${r.refund_method || 'نقداً'} - ${r.condition === 'damaged' ? 'تالف' : 'سليم'})`);
      }
    }

    if (expenses.length > 0) {
      lines.push(`\n💸 [المصروفات]:`);
      for (const e of expenses) {
        const time = (e.created_at || e.date || '').slice(11, 16);
        lines.push(`• مصروف #${e.id} [${time}] - ${e.category} - مبلغ: ${formatCurrency(e.amount)} (${e.payment_method})`);
      }
    }

    return lines.join('\n');
  };

  const handleShare = async () => {
    try {
      const outcome = await shareTextEverywhere(
        `تقرير عمليات اليوم - ${store?.store_name || 'بقالتي برو'}`,
        generateTodayShareText(),
      );
      const msg = formatShareOutcomeToast(outcome, 'تقرير عمليات اليوم');
      setShareNotice(msg);
      window.setTimeout(() => setShareNotice(null), 3500);
    } catch {
      setShareNotice('تم نسخ التقرير إلى الحافظة');
      window.setTimeout(() => setShareNotice(null), 3000);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-modal-overlay="true"
      className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 backdrop-blur-xs overflow-y-auto overscroll-contain"
    >
      <div
        className={`${theme.cardBg} rounded-t-3xl sm:rounded-3xl w-full max-w-2xl max-h-[92dvh] overflow-y-auto overscroll-contain p-4 sm:p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl border-2 border-[#C9A961] flex flex-col space-y-3.5`}
      >
        {/* Header */}
        <div className={`flex items-center justify-between border-b pb-3 ${theme.borderColor}`}>
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-[#0B3D2E] text-[#E5C878] flex items-center justify-center shrink-0 shadow-sm">
              <CalendarDays className="w-5 h-5" />
            </div>
            <div>
              <h2 className={`font-bold text-sm sm:text-base leading-tight ${theme.textPrimary}`}>
                سجل مبيعات وعمليات اليوم
              </h2>
              <p className={`text-[11px] font-semibold mt-0.5 ${theme.textSecondary}`}>
                {todayFormattedArabic} ({todayStr})
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleShare()}
              className="bg-[#1F9D55] hover:bg-[#198748] text-white p-2 sm:px-3 sm:py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm"
              title="مشاركة وطباعة تقرير اليوم"
            >
              <Share2 className="w-4 h-4" />
              <span className="hidden sm:inline">مشاركة التقرير</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className={`p-2 rounded-full hover:bg-gray-500/20 text-gray-400 hover:${theme.textPrimary}`}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {shareNotice && (
          <p role="status" className="text-xs font-bold text-emerald-700 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300 rounded-xl p-2.5 text-center">
            {shareNotice}
          </p>
        )}

        {/* Financial KPI Summary Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className={`p-2.5 rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'}`}>
            <span className={`block text-[10px] font-semibold ${theme.textSecondary}`}>إجمالي المبيعات</span>
            <span className="block text-sm font-extrabold text-[#0B3D2E] dark:text-emerald-300 mt-0.5">
              {formatCurrency(breakdown.grossSales)}
            </span>
            <span className="block text-[9px] text-gray-500">{sales.length} فواتير</span>
          </div>

          <div className={`p-2.5 rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'}`}>
            <span className={`block text-[10px] font-semibold ${theme.textSecondary}`}>المقبوض نقداً (مبيعات+ديون)</span>
            <span className="block text-sm font-extrabold text-emerald-600 dark:text-emerald-400 mt-0.5">
              {formatCurrency(breakdown.totalCashFromSales + breakdown.cashDebtCollected)}
            </span>
            <span className="block text-[9px] text-gray-500">مبيعات: {formatCurrency(breakdown.totalCashFromSales)}</span>
          </div>

          <div className={`p-2.5 rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'}`}>
            <span className={`block text-[10px] font-semibold ${theme.textSecondary}`}>شبكة + تحويل بنكي</span>
            <span className="block text-sm font-extrabold text-indigo-600 dark:text-indigo-300 mt-0.5">
              {formatCurrency(breakdown.totalNetworkSales + breakdown.totalBankSales)}
            </span>
            <span className="block text-[9px] text-gray-500">شبكة: {formatCurrency(breakdown.totalNetworkSales)}</span>
          </div>

          <div className={`p-2.5 rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'}`}>
            <span className={`block text-[10px] font-semibold ${theme.textSecondary}`}>ديون آجلة جديدة</span>
            <span className="block text-sm font-extrabold text-[#EF4444] mt-0.5">
              {formatCurrency(breakdown.totalCreditSales)}
            </span>
            <span className="block text-[9px] text-gray-500">متبقي آجل اليوم</span>
          </div>
        </div>

        {/* Second Row: Returns, Expenses, Profit */}
        <div className="grid grid-cols-3 gap-2 text-xs">
          <div className={`p-2 rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'}`}>
            <span className={`block text-[10px] font-semibold ${theme.textSecondary}`}>مرتجعات اليوم</span>
            <span className="block text-xs font-bold text-amber-600 dark:text-amber-400">
              {formatCurrency(breakdown.totalReturns)}
            </span>
            <span className="block text-[9px] text-gray-500">{returns.length} مرتجع (نقدي {formatCurrency(breakdown.cashReturns)})</span>
          </div>

          <div className={`p-2 rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'}`}>
            <span className={`block text-[10px] font-semibold ${theme.textSecondary}`}>مصروفات اليوم</span>
            <span className="block text-xs font-bold text-amber-700 dark:text-amber-300">
              {formatCurrency(breakdown.totalExpenses)}
            </span>
            <span className="block text-[9px] text-gray-500">{expenses.length} بند (نقدي {formatCurrency(breakdown.cashExpenses)})</span>
          </div>

          <div className={`p-2 rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'}`}>
            <span className={`block text-[10px] font-semibold ${theme.textSecondary}`}>صافي ربح اليوم</span>
            <span className={`block text-xs font-extrabold ${breakdown.netProfit < 0 ? 'text-red-500' : 'text-[#0B3D2E] dark:text-emerald-300'}`}>
              {formatCurrency(breakdown.netProfit)}
            </span>
            <span className="block text-[9px] text-gray-500">مجمل: {formatCurrency(breakdown.grossProfit)}</span>
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="flex gap-1 overflow-x-auto pb-1 border-b border-gray-700/20 text-xs font-bold">
          <button
            type="button"
            onClick={() => setActiveTab('all')}
            className={`px-3 py-1.5 rounded-xl transition shrink-0 ${
              activeTab === 'all'
                ? 'bg-[#0B3D2E] text-[#E5C878]'
                : `${theme.inputBg} ${theme.textSecondary}`
            }`}
          >
            الكل ({sales.length + payments.length + returns.length + expenses.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('sales')}
            className={`px-3 py-1.5 rounded-xl transition shrink-0 ${
              activeTab === 'sales'
                ? 'bg-[#0B3D2E] text-[#E5C878]'
                : `${theme.inputBg} ${theme.textSecondary}`
            }`}
          >
            فواتير المبيعات ({sales.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('payments')}
            className={`px-3 py-1.5 rounded-xl transition shrink-0 ${
              activeTab === 'payments'
                ? 'bg-[#0B3D2E] text-[#E5C878]'
                : `${theme.inputBg} ${theme.textSecondary}`
            }`}
          >
            تحصيل الديون ({payments.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('returns')}
            className={`px-3 py-1.5 rounded-xl transition shrink-0 ${
              activeTab === 'returns'
                ? 'bg-[#0B3D2E] text-[#E5C878]'
                : `${theme.inputBg} ${theme.textSecondary}`
            }`}
          >
            المرتجعات ({returns.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('expenses')}
            className={`px-3 py-1.5 rounded-xl transition shrink-0 ${
              activeTab === 'expenses'
                ? 'bg-[#0B3D2E] text-[#E5C878]'
                : `${theme.inputBg} ${theme.textSecondary}`
            }`}
          >
            المصروفات ({expenses.length})
          </button>
        </div>

        {/* Detailed Operations List */}
        <div className="space-y-2.5 max-h-[46dvh] overflow-y-auto overscroll-contain pr-1">
          {/* Sales Invoices */}
          {(activeTab === 'all' || activeTab === 'sales') && sales.map((sale) => {
            const isExpanded = expandedSaleIds.has(sale.id);
            const items = saleItemsMap.get(sale.id) || [];
            const time = (sale.created_at || '').slice(11, 16);
            const cust = sale.customer_name || (sale.customer_id ? customersMap.get(sale.customer_id)?.name : 'عميل نقدي');

            return (
              <div
                key={`sale-${sale.id}`}
                className={`rounded-2xl border p-3 text-xs transition ${theme.secondaryBox} ${theme.borderColor}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-extrabold font-mono text-[#0B3D2E] dark:text-[#E5C878]">
                      فاتورة #{sale.id}
                    </span>
                    <span className={`text-[10px] font-mono ${theme.textSecondary}`}>
                      ⏰ {time}
                    </span>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-lg ${
                      sale.payment_type === 'نقداً'
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : sale.payment_type === 'شبكة'
                        ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                        : sale.payment_type === 'تحويل بنكي'
                        ? 'bg-purple-500/15 text-purple-700 dark:text-purple-300'
                        : sale.payment_type === 'دفع مختلط'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'bg-red-500/15 text-red-700 dark:text-red-300'
                    }`}>
                      {sale.payment_type}
                    </span>
                  </div>
                  <span className="font-extrabold text-sm font-mono text-emerald-700 dark:text-emerald-300">
                    {formatCurrency(sale.total_amount)}
                  </span>
                </div>

                <div className="flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400 mt-1">
                  <span>العميل: <b className={theme.textPrimary}>{cust}</b></span>
                  <span>المدفوع: <b className="text-emerald-600 dark:text-emerald-400">{formatCurrency(sale.paid_amount)}</b> {sale.remaining_amount > 0 && <span className="text-red-500">(متبقي: {formatCurrency(sale.remaining_amount)})</span>}</span>
                </div>

                {sale.payment_type === 'دفع مختلط' && sale.payment_splits && sale.payment_splits.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1 text-[10px] bg-black/5 dark:bg-black/30 p-1.5 rounded-lg">
                    <span className="font-bold text-gray-500">تقسيم الدفع:</span>
                    {sale.payment_splits.map((sp, idx) => (
                      <span key={idx} className="font-mono bg-white/70 dark:bg-white/10 px-1.5 py-0.5 rounded">
                        {sp.method}: {formatCurrency(sp.amount)}
                      </span>
                    ))}
                  </div>
                )}

                <div className="mt-2 pt-1.5 border-t border-gray-700/10 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => toggleExpandSale(sale.id)}
                    className="text-[10px] font-bold text-[#C9A961] flex items-center gap-1 hover:underline"
                  >
                    <span>{items.length} أصناف في الفاتورة</span>
                    {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                  {sale.operator_name && (
                    <span className={`text-[10px] ${theme.textSecondary}`}>
                      المشغل: {sale.operator_name}
                    </span>
                  )}
                </div>

                {isExpanded && (
                  <div className="mt-2 pt-2 border-t border-gray-700/10 space-y-1 bg-black/5 dark:bg-black/25 p-2 rounded-xl text-[11px]">
                    {items.map((it) => (
                      <div key={it.id} className="flex justify-between items-center py-0.5">
                        <span>{it.product_name || `صنف #${it.product_id}`}</span>
                        <span className="font-mono text-gray-500">
                          {it.qty} × {formatCurrency(it.price)} = <b>{formatCurrency(it.qty * it.price)}</b>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {/* Customer Debt Payments */}
          {(activeTab === 'all' || activeTab === 'payments') && payments.map((pay) => {
            const time = (pay.created_at || '').slice(11, 16);
            const cust = customersMap.get(pay.customer_id)?.name || 'عميل';
            return (
              <div
                key={`pay-${pay.id}`}
                className={`rounded-2xl border p-3 text-xs transition ${theme.secondaryBox} ${theme.borderColor}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-extrabold font-mono text-emerald-700 dark:text-emerald-300">
                      سند قبض #{pay.id}
                    </span>
                    <span className={`text-[10px] font-mono ${theme.textSecondary}`}>
                      ⏰ {time}
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                      {pay.method || 'نقداً'}
                    </span>
                  </div>
                  <span className="font-extrabold text-sm font-mono text-emerald-700 dark:text-emerald-300">
                    + {formatCurrency(pay.amount)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400 mt-1">
                  <span>العميل: <b className={theme.textPrimary}>{cust}</b></span>
                  {pay.reference && <span>مرجع: {pay.reference}</span>}
                </div>
                {pay.notes && (
                  <p className="text-[10px] text-gray-500 mt-1">ملاحظة: {pay.notes}</p>
                )}
              </div>
            );
          })}

          {/* Returns */}
          {(activeTab === 'all' || activeTab === 'returns') && returns.map((ret) => {
            const time = (ret.created_at || '').slice(11, 16);
            const prod = productsMap.get(ret.product_id)?.name || `صنف #${ret.product_id}`;
            const cust = ret.customer_id ? customersMap.get(ret.customer_id)?.name : 'عميل نقدي';
            return (
              <div
                key={`ret-${ret.id}`}
                className={`rounded-2xl border p-3 text-xs transition ${theme.secondaryBox} ${theme.borderColor}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-extrabold font-mono text-amber-700 dark:text-amber-300">
                      مرتجع #{ret.id} {ret.sale_id ? `(فاتورة #${ret.sale_id})` : '(دائن)'}
                    </span>
                    <span className={`text-[10px] font-mono ${theme.textSecondary}`}>
                      ⏰ {time}
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300">
                      {ret.refund_method || 'نقداً'}
                    </span>
                    {ret.condition === 'damaged' && (
                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-red-500/15 text-red-600 dark:text-red-300">
                        تالف
                      </span>
                    )}
                  </div>
                  <span className="font-extrabold text-sm font-mono text-amber-700 dark:text-amber-300">
                    - {formatCurrency(ret.amount)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400 mt-1">
                  <span>الصنف: <b className={theme.textPrimary}>{prod}</b> (كمية: {ret.qty})</span>
                  <span>العميل: {cust}</span>
                </div>
                {ret.notes && (
                  <p className="text-[10px] text-gray-500 mt-1">ملاحظة: {ret.notes}</p>
                )}
              </div>
            );
          })}

          {/* Expenses */}
          {(activeTab === 'all' || activeTab === 'expenses') && expenses.map((exp) => {
            const time = (exp.created_at || exp.date || '').slice(11, 16);
            return (
              <div
                key={`exp-${exp.id}`}
                className={`rounded-2xl border p-3 text-xs transition ${theme.secondaryBox} ${theme.borderColor}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-extrabold font-mono text-amber-800 dark:text-amber-200">
                      مصروف: {exp.category}
                    </span>
                    <span className={`text-[10px] font-mono ${theme.textSecondary}`}>
                      ⏰ {time}
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-lg bg-gray-500/15 text-gray-700 dark:text-gray-300">
                      {exp.payment_method}
                    </span>
                  </div>
                  <span className="font-extrabold text-sm font-mono text-amber-800 dark:text-amber-200">
                    - {formatCurrency(exp.amount)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400 mt-1">
                  <span>المستفيد: {exp.payee || '-'}</span>
                  {exp.notes && <span>ملاحظة: {exp.notes}</span>}
                </div>
              </div>
            );
          })}

          {sales.length === 0 && payments.length === 0 && returns.length === 0 && expenses.length === 0 && (
            <div className="py-8 text-center text-xs text-gray-400">
              لا توجد عمليات مسجلة في هذا اليوم حتى الآن.
            </div>
          )}
        </div>

        {/* Footer */}
        <div className={`pt-2 border-t flex justify-end ${theme.borderColor}`}>
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-[#0B3D2E] text-white text-xs font-bold hover:bg-[#06231A]"
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
};
